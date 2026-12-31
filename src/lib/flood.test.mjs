// Run with `npm test`. All data here is made up.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_FLOOD,
  HISTORY_HOURS,
  HOUR,
  estimate,
  hourlyRain,
  outlook,
  parseAlerts,
  parseForecast,
  parseGauge,
  parseLocation,
  rainBetween,
  trackStatus,
  updateForecastLog,
} from "./flood.js";
import { TYPICAL_HOLLOW, findHollow, waterModel } from "./landscape.js";

const MINUTE = 60000;
const NOW = Date.UTC(2030, 0, 10, 12, 10);
const END = Date.UTC(2030, 0, 10, 11, 51); // the newest hourly report

// Hourly reports at :51, newest last. `hours[0]` is the most recent hour.
const gauge = (hours = []) =>
  Array.from({ length: HISTORY_HOURS + 2 }, (_, i) => ({ t: END - i * HOUR, rain: hours[i] ?? 0 })).reverse();
// Six-hour forecast blocks starting at 06:00 UTC, before now.
const forecast = (blocks = [], extra = {}) => ({
  issuedAt: NOW - 2 * HOUR,
  fetchedAt: NOW,
  blocks: Array.from({ length: 12 }, (_, i) => {
    const start = Date.UTC(2030, 0, 10, 6) + i * 6 * HOUR;
    return { start, end: start + 6 * HOUR, rain: blocks[i] ?? 0 };
  }),
  ...extra,
});
const run = (over = {}) =>
  estimate({ rows: gauge(), forecast: forecast(), flood: DEFAULT_FLOOD, now: NOW, checkedAt: NOW, ...over });
const randomizer = (seed) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const near = (a, b, by = 1e-6) => assert.ok(Math.abs(a - b) < by, `${a} is not ${b}`);

// ---- Each status -----------------------------------------------------------

test("dry with a dry forecast: unlikely", () => {
  const r = run();
  assert.equal(r.status, "unlikely");
  assert.equal(r.hoursReported, 12);
  assert.equal(r.reachesAt, null);
  assert.equal(r.clearsAt, null);
});

test("likely once enough rain has run in, watch from 70% of it", () => {
  assert.equal(run({ rows: gauge([0.35]) }).status, "likely");
  assert.equal(run({ rows: gauge([0.1, 0.1, 0.1, 0.1]) }).status, "likely");
  assert.equal(run({ rows: gauge([0.25]) }).status, "watch");
  assert.equal(run({ rows: gauge([0.15]) }).status, "unlikely");
});

test("the water stays after the rain stops, then clears", () => {
  const storm = Array(12).fill(0.16); // 1.92 in
  const after = (dry) => run({ rows: gauge([...Array(dry).fill(0), ...storm]) });
  for (const dry of [0, 6, 13, 24, 36, 46]) assert.equal(after(dry).status, "likely", `${dry} hours after`);
  assert.ok(after(13).rain12 < 0.01); // nothing left in the 12-hour total by then
  assert.equal(after(72).status, "unlikely");
  assert.ok(after(6).level > after(24).level);
});

test("a small flood is watched until the time to clear is over", () => {
  const after = (dry) => run({ rows: gauge([...Array(dry).fill(0), 0.4]) });
  for (const dry of [0, 6, 12, 18]) assert.equal(after(dry).status, "likely", `${dry} hours after`);
  for (const dry of [24, 30, 36, 40]) assert.notEqual(after(dry).status, "unlikely", `${dry} hours after`);
  assert.equal(after(36).because, "draining");
  assert.equal(after(60).status, "unlikely");
});

test("it says when the water should clear, counting rain still to come", () => {
  const dry = run({ rows: gauge([...Array(6).fill(0), ...Array(12).fill(0.16)]) });
  assert.ok(dry.clearsAt > NOW + 38 * HOUR && dry.clearsAt <= NOW + 43 * HOUR);
  const small = gauge([...Array(18).fill(0), 0.4]);
  const first = run({ rows: small }).clearsAt;
  const more = run({ rows: small, forecast: forecast([0, 0, 0.05]) }).clearsAt;
  assert.ok(first && (more == null || more > first));
  // No promise that it clears without the whole forecast.
  const short = forecast();
  short.blocks = short.blocks.slice(0, 5);
  assert.equal(run({ rows: small, forecast: short }).clearsAt, null);
  assert.equal(run({ rows: small, forecast: null }).clearsAt, null);
});

test("rain on a low spot that's still partly full floods sooner", () => {
  const before = [...Array(32).fill(0), 0.5];
  assert.equal(run({ rows: gauge([0.2]) }).status, "unlikely");
  assert.notEqual(run({ rows: gauge([0, ...before]) }).status, "likely");
  assert.equal(run({ rows: gauge([0.2, ...before]) }).status, "likely");
});

test("watch when the forecast floods it within 12 hours, not later", () => {
  assert.equal(run({ forecast: forecast([0, 0.6]) }).status, "watch");
  const later = run({ forecast: forecast([0, 0, 0, 0, 0.6]) });
  assert.equal(later.status, "unlikely");
  assert.ok(later.reachesAt > NOW + 12 * HOUR);
});

test("edited numbers and a different hollow are used", () => {
  assert.equal(run({ rows: gauge([0.5]), flood: { rain: 2, clearDays: 2 } }).status, "unlikely");
  const storm = gauge([...Array(24).fill(0), 1.5]);
  assert.equal(run({ rows: storm }).status, "likely");
  assert.equal(run({ rows: storm, flood: { rain: 0.3, clearDays: 0.5 } }).status, "unlikely");
  // This one is nearly full before it reaches the road, so it can't hold much more.
  const brim = { levels: [-3, 0, 0.3], volumes: [0, 1, 1.1] };
  assert.ok(run({ rows: gauge([1.5]), hollow: brim }).level <= 0.3);
});

// ---- What people report ----------------------------------------------------

test("water seen on the road counts at once, and drains like any flood", () => {
  const seen = (hoursAgo, kind = "water") => [{ at: NOW - hoursAgo * HOUR, kind }];
  assert.equal(run({ seen: seen(0) }).status, "likely");
  assert.equal(run({ seen: seen(24) }).status, "likely");
  for (const hours of [30, 36, 42])
    assert.notEqual(run({ seen: seen(hours) }).status, "unlikely", `${hours} hours ago`);
  assert.equal(run({ seen: seen(72) }).status, "unlikely");
  assert.equal(run({ seen: [{ at: NOW + HOUR, kind: "water" }] }).status, "unlikely");
});

test("water seen on the road counts even with the gauge down", () => {
  const seen = [{ at: NOW - HOUR, kind: "water" }];
  const old = run({ seen, rows: gauge().filter((r) => r.t < NOW - 3 * HOUR) });
  assert.deepEqual([old.status, old.reason, old.level, old.clearsAt], ["likely", "gauge-old", null, null]);
  assert.equal(run({ seen, rows: [] }).status, "likely");
  assert.equal(run({ seen, checkedAt: NOW - 40 * MINUTE }).status, "likely");
  // Not once it could have drained, after "Clear", or on a clock that's wrong.
  assert.equal(run({ seen: [{ at: NOW - 60 * HOUR, kind: "water" }], rows: [] }).status, "unknown");
  assert.equal(run({ seen: [...seen, { at: NOW, kind: "clear" }], rows: [] }).status, "unknown");
  assert.equal(run({ seen, clockWrong: true }).status, "unknown");
});

test("a clear road resets the estimate until it rains again", () => {
  const seen = [{ at: NOW - 5 * MINUTE, kind: "clear" }];
  const rows = gauge(Array(6).fill(0.2));
  assert.equal(run({ rows }).status, "likely");
  assert.equal(run({ rows, seen }).status, "unlikely");
  assert.equal(run({ rows, seen, forecast: forecast([0, 0.6]) }).status, "watch");
  // Rain after the report brings it back.
  assert.equal(run({ rows, seen: [{ at: NOW - 4 * HOUR, kind: "clear" }] }).status, "likely");
  // It also settles hours the gauge missed before it, but not a dead gauge.
  const gap = gauge().filter((r) => r.t !== END - 5 * HOUR);
  assert.equal(run({ rows: gap }).status, "unknown");
  assert.equal(run({ rows: gap, seen }).status, "unlikely");
  assert.equal(run({ rows: gauge().filter((r) => r.t < NOW - 3 * HOUR), seen }).reason, "gauge-old");
});

test("rain later in the same hour isn't wiped by an earlier clear", () => {
  const seen = (minutes) => [{ at: END - minutes * MINUTE, kind: "clear" }];
  const rows = gauge([1]);
  assert.equal(run({ rows, seen: seen(50) }).status, "likely");
  // Pressed late in the hour it covers most of the rain, but not for certain.
  assert.equal(run({ rows, seen: seen(2) }).status, "watch");
  // A reading at that moment settles it.
  const special = { t: END - 3 * MINUTE, rain: 1 };
  assert.equal(run({ rows: [...rows.slice(0, -1), special, rows.at(-1)], seen: seen(2) }).status, "unlikely");
  // The same goes for the hour in progress.
  const now = [...gauge(), { t: NOW - MINUTE, rain: 0.9 }];
  assert.equal(run({ rows: now, seen: [{ at: NOW - 17 * MINUTE, kind: "clear" }] }).status, "likely");
});

// ---- Predicted time --------------------------------------------------------

test("the predicted time is the first hour the water is over the road", () => {
  const r = run({ forecast: forecast([0, 0.6]) }); // 0.1 in every hour from 12:00
  assert.equal(r.reachesAt, END + 4 * HOUR);
  assert.ok(r.mayReachAt < r.reachesAt); // with more rain than forecast
  assert.equal(r.orEarlier, false);
  assert.ok(run({ rows: gauge([0.2]), forecast: forecast([0, 0.6]) }).reachesAt < r.reachesAt);
});

test("rain between the last report and now is neither lost nor counted twice", () => {
  const next = (over) => run({ forecast: forecast([0, 0.6]), ...over }).chart.find((c) => c.t === END + HOUR).forecast;
  const partial = [...gauge(), { t: NOW - 5 * MINUTE, rain: 0.1 }]; // 12:05, so far this hour
  // 0.1 so far plus 46 minutes at 0.1 an hour is the same as this much at once.
  const flat = forecast([0, 0.6]);
  flat.blocks.push({ start: END, end: END + HOUR, rain: 0.1 + 0.1 * (46 / 60) });
  const rest = flat.blocks[1];
  flat.blocks[0].end = END;
  rest.rain *= (rest.end - END - HOUR) / (rest.end - rest.start);
  rest.start = END + HOUR;
  near(next({ rows: partial }), next({ forecast: flat }), 0.002);
});

test("a prediction with a missing hour says it could be earlier", () => {
  const rows = gauge([0.1]).filter((r) => r.t !== END - 4 * HOUR);
  const r = run({ rows, forecast: forecast([0, 1.8]) });
  assert.ok(r.reachesAt);
  assert.equal(r.orEarlier, true);
});

test("the outlook fits the status, and only says not forecast when it's unlikely", () => {
  const say = (over) => {
    const r = run(over);
    return `${r.status}: ${outlook(r, NOW, (t) => t.toISOString().slice(11, 16))}`;
  };
  assert.equal(say(), "unlikely: Not forecast to flood in the next 48 hours");
  assert.equal(say({ rows: gauge([0.25]) }), "watch: A little more rain than the gauge measured would flood it");
  assert.match(say({ forecast: forecast([0, 0.6]) }), /^watch: Water could reach the road around 16:00$/);
  assert.match(say({ forecast: forecast([0, 0.28]) }), /^watch: Could flood around .* if it rains more than forecast$/);
  assert.match(say({ forecast: forecast([0, 0, 0, 0, 0.28]) }), /^unlikely: Could flood around/);
  assert.match(say({ rows: gauge([...Array(12).fill(0), 1]) }), /^likely: Water may stay until about/);
  assert.match(say({ rows: gauge([...Array(36).fill(0), 0.4]) }), /^watch: Water may still be there until about/);
  assert.equal(say({ rows: gauge([1]), forecast: null }), "likely: Water is probably on the road");
  assert.equal(say({ rows: [] }), "unknown: null");
  assert.match(say({ rows: [], seen: [{ at: NOW, kind: "water" }] }), /^likely: Water was reported/);
});

// ---- Missing or bad data never reads as "unlikely" -------------------------

test("losing any one of the last 12 hours blocks unlikely", () => {
  // The newest report is only missing once it's overdue; see the late report test.
  for (let i = 1; i < 12; i++) {
    const r = run({ rows: gauge().filter((x) => x.t !== END - i * HOUR) });
    assert.equal(r.status, "unknown", `hour ${i}`);
  }
});

test("an older missing hour matters only while its water could still be there", () => {
  const without = (i) => run({ rows: gauge().filter((x) => x.t !== END - i * HOUR) }).status;
  assert.equal(without(5), "unknown");
  for (const days of [3, 7, 13]) assert.equal(without(days * 24), "unlikely", `${days} days ago`);
  // Several in a row could have held a lot more.
  const outage = gauge().filter((x) => x.t > END - 30 * HOUR || x.t < END - 50 * HOUR);
  assert.equal(run({ rows: outage }).status, "unknown");
  assert.ok(run({ rows: outage }).chart.some((c) => c.t <= END && c.measured == null));
  // A record that only goes back a day says nothing about yesterday's flood.
  assert.equal(run({ rows: gauge().slice(-24) }).reason, "hours-missing");
});

test("a lone missing hour is let go after half a day only if all around it was dry", () => {
  const log = {};
  for (let i = -48; i < 60; i++) log[Date.UTC(2030, 0, 10, 11) - i * HOUR] = 0;
  const without = (i, hours, forecastLog = log) =>
    run({ rows: gauge(hours).filter((x) => x.t !== END - i * HOUR), forecastLog }).status;
  assert.equal(without(11), "unknown");
  assert.equal(without(13), "unlikely");
  assert.equal(without(13, [], {}), "unknown"); // nothing says what was forecast
  for (const hour of [19, 22, 24]) {
    assert.equal(
      without(13, [], { ...log, [Date.UTC(2030, 0, 9, hour)]: 0.05 }),
      "unknown",
      `rain forecast at ${hour}`,
    );
  }
  assert.equal(without(13, [...Array(12).fill(0), 0.02]), "unknown");
  assert.equal(without(13, [...Array(14).fill(0), 0.02]), "unknown");
});

test("no missing hour can hide a cloudburst for as long as its water would stay", () => {
  for (let i = 0; i <= 40; i++) {
    const hours = Array(i + 1).fill(0);
    hours[i] = 2;
    const rows = gauge(hours);
    if (i <= 36) assert.equal(run({ rows }).status, "likely", `${i} hours ago`);
    const r = run({ rows: rows.map((x) => (x.t === END - i * HOUR ? { ...x, rain: null } : x)) });
    assert.equal(r.status, "unknown", `${i} hours ago, blank`);
    assert.equal(r.level, null);
  }
});

test("a missing hour doesn't hide a flood that the rest already shows", () => {
  const rows = gauge([0.3, 0.3, 0.3]).filter((r) => r.t !== END - 6 * HOUR);
  assert.equal(run({ rows }).status, "likely");
});

test("blank, M and PNO readings are missing, not zero", () => {
  const csv =
    "station,valid,p01i,metar\nXYZ,2030-01-10 09:51,M,A\nXYZ,2030-01-10 10:51,,B\nXYZ,2030-01-10 11:51,0.00,KXYZ RMK AO2 PNO\nXYZ,2030-01-10 12:51,0.0001,C";
  assert.deepEqual(
    parseGauge(csv).map((r) => r.rain),
    [null, null, null, 0.0001],
  );
  assert.equal(parseGauge(csv)[0].t, Date.UTC(2030, 0, 10, 9, 51)); // UTC in any time zone
  assert.equal(run({ rows: gauge().map((r) => ({ ...r, rain: null })) }).reason, "no-gauge");
  assert.throws(() => parseGauge("<html>Too many requests</html>"));
});

test("a dead gauge is unknown, even after heavy rain, and shows no totals", () => {
  const rows = gauge([0.4, 0.4, 0.4]).map((r) => ({ ...r, t: r.t - 3 * HOUR }));
  const r = run({ rows });
  assert.equal(r.status, "unknown");
  assert.equal(r.reason, "gauge-old");
  assert.equal(r.rain12, null);
  assert.equal(r.level, null);
  assert.equal(run({ rows: [] }).reason, "no-gauge");
});

test("a late hourly report blocks unlikely before the two-hour limit", () => {
  const rows = gauge().map((r) => ({ ...r, t: r.t - HOUR })); // 79 minutes old
  assert.equal(run({ rows }).status, "unlikely");
  assert.equal(run({ rows, now: NOW + 20 * MINUTE, checkedAt: NOW + 20 * MINUTE }).status, "unknown");
});

test("a failed, old, short or gappy forecast is unknown", () => {
  assert.equal(run({ forecast: null }).reason, "no-forecast");
  assert.equal(run({ forecast: forecast([], { fetchedAt: NOW - 4 * HOUR }) }).reason, "no-forecast");
  assert.equal(run({ forecast: forecast([], { issuedAt: NOW - 20 * HOUR }) }).reason, "no-forecast");
  const short = forecast();
  short.blocks = short.blocks.slice(0, 2);
  assert.equal(run({ forecast: short }).reason, "no-forecast");
  const gap = forecast();
  gap.blocks[2].rain = null;
  assert.equal(run({ forecast: gap }).reason, "no-forecast");
});

test("a failed forecast still lets measured rain count", () => {
  assert.equal(run({ rows: gauge([0.3, 0.3, 0.3]), forecast: null }).status, "likely");
  assert.equal(run({ rows: gauge([0.25]), forecast: null }).status, "watch");
});

test("a gauge that stays dry through heavy forecast rain is suspect", () => {
  const log = {};
  for (let i = 0; i < 6; i++) log[Date.UTC(2030, 0, 10, 11) - i * HOUR] = 0.1;
  assert.equal(run({ forecastLog: log }).reason, "gauge-suspect");
  assert.equal(run({ forecastLog: log }).rain12, null);
  assert.ok(run({ forecastLog: log }).chart.every((c) => c.measured == null && c.forecast == null));
  assert.equal(run({ forecastLog: log, rows: gauge([0.05]) }).status, "unlikely");
  // Rain so far this hour clears it, and rain measured earlier still counts.
  assert.equal(run({ forecastLog: log, rows: [...gauge(), { t: NOW, rain: 0.9 }] }).status, "likely");
  assert.equal(run({ forecastLog: log, rows: gauge([0, 0, 0, 0, 0, 0, 0.3, 0.3, 0.35]) }).status, "likely");
});

test("a stopped server, a wrong clock and broken settings are unknown", () => {
  assert.equal(run({ checkedAt: NOW - 31 * MINUTE }).reason, "not-updating");
  assert.equal(run({ checkedAt: null }).status, "unknown");
  assert.equal(run({ clockWrong: true }).reason, "clock");
  assert.equal(run({ now: NOW - 5 * HOUR, checkedAt: NOW - 5 * HOUR, rows: gauge().slice(-5) }).status, "unknown");
  for (const bad of [NaN, undefined, null, 0, "0.3"]) {
    assert.equal(run({ flood: { rain: bad, clearDays: 2 } }).status, "unknown");
    assert.equal(run({ flood: { rain: 0.3, clearDays: bad } }).status, "unknown");
  }
});

test("the result expires in the browser", () => {
  assert.equal(run().validFor, 30 * MINUTE);
  const old = gauge().map((r) => ({ ...r, t: NOW - (NOW - r.t) - 85 * MINUTE }));
  assert.equal(run({ rows: old }).validFor, 120 * MINUTE - (19 + 85) * MINUTE);
});

// ---- How gauges report -----------------------------------------------------

const marked = (hours) => gauge(hours).map((r) => ({ ...r, hourly: true }));
const sorted = (rows) => rows.sort((a, b) => a.t - b.t);

test("an hourly report filed a few minutes early still closes its hour", () => {
  const rows = marked([0.1, 0.2]).map((r) => (r.t === END - HOUR ? { ...r, t: r.t - 5 * MINUTE } : r));
  const r = run({ rows });
  assert.equal(r.hoursReported, 12);
  near(r.rain12, 0.3);
});

test("an ordinary report just before a missing hourly one doesn't close the hour", () => {
  const rows = marked().map((r) => (r.t === END - HOUR ? { t: r.t - 9 * MINUTE, rain: 0.1, hourly: false } : r));
  assert.equal(run({ rows }).status, "unknown");
  // Nor does a mark that this airport puts on every report.
  const all = [...marked(), { t: END - 3 * HOUR - 30 * MINUTE, rain: 0, hourly: true }];
  const same = all.map((r) => (r.t === END - HOUR ? { ...r, t: r.t - 9 * MINUTE } : r));
  assert.equal(run({ rows: sorted(same) }).status, "unknown");
});

test("a report just after the hourly one belongs to the next hour", () => {
  const after = (i, minutes, rain) => ({ t: END - i * HOUR + minutes * MINUTE, rain });
  // The hourly reading is blank; the next report doesn't stand in for it.
  for (const i of [0, 5]) {
    const rows = gauge().map((r) => (r.t === END - i * HOUR ? { ...r, rain: null } : r));
    const later = NOW + (i ? 0 : 20 * MINUTE);
    assert.equal(run({ rows: sorted([...rows, after(i, 3, 0)]), now: later, checkedAt: later }).status, "unknown");
  }
  near(run({ rows: sorted([...gauge([0.6, 0.05]), after(1, 5, 0.3)]) }).rain12, 0.65);
  const r = run({ rows: [...gauge([0.1]), after(0, 5, 0.35)] });
  near(r.rain12, 0.45);
  assert.equal(r.status, "likely");
});

test("a mid-hour report doesn't stand in for the hourly one", () => {
  const rows = gauge().map((r) => (r.t === END - 2 * HOUR ? { t: r.t - 46 * MINUTE, rain: 0.02 } : r));
  const r = run({ rows });
  assert.equal(r.hoursReported, 11);
  assert.equal(r.status, "unknown");
});

test("special reports within an hour aren't added on top of it", () => {
  const rows = [...gauge([0.5]), { t: END - 20 * MINUTE, rain: 0.3 }, { t: END - 40 * MINUTE, rain: 0.1 }];
  near(run({ rows: rows.sort((a, b) => a.t - b.t) }).rain12, 0.5);
});

test("rain so far this hour counts at once", () => {
  const r = run({ rows: [...gauge([0.3, 0.2]), { t: NOW - 3 * MINUTE, rain: 0.4 }] });
  near(r.rain12, 0.9);
  assert.equal(r.status, "likely");
});

test("gauges on another minute, and ones that report three times an hour", () => {
  const at56 = gauge([0.3, 0.2]).map((r) => ({ ...r, t: r.t + 5 * MINUTE }));
  near(run({ rows: at56 }).rain12, 0.5);
  // Only the last of the three carries rain; the others read 0.00 in a downpour.
  const three = gauge([0.3, 0.2]).flatMap((r) => [
    { t: r.t - 40 * MINUTE, rain: 0 },
    { t: r.t - 20 * MINUTE, rain: 0 },
    r,
  ]);
  three.push({ t: NOW - 2 * MINUTE, rain: 0 });
  const r = run({ rows: three });
  near(r.rain12, 0.5);
  assert.equal(r.gaugeAt, END);
  assert.equal(hourlyRain(three, NOW).soFar, null);
});

test("blank readings never hand over to a report that can't show rain", () => {
  const three = (change) =>
    gauge([0.4, 0.4, 0.4]).flatMap((r, i) => [
      { t: r.t - 40 * MINUTE, rain: 0 },
      { t: r.t - 20 * MINUTE, rain: 0 },
      ...change(r, HISTORY_HOURS + 1 - i),
    ]);
  const blank = (r) => [{ ...r, rain: null }];
  assert.equal(run({ rows: three((r, i) => (i >= 20 && i <= 30 ? blank(r) : [r])) }).status, "likely");
  assert.equal(run({ rows: three((r, i) => (i >= 5 ? [] : [r])) }).status, "likely");
  for (const hours of [3, 9, 20, 40])
    assert.equal(run({ rows: three((r, i) => (i < hours ? blank(r) : [r])) }).status, "unknown", `${hours} blank`);
});

test("random readings match a plain sum, and more rain never means less water", () => {
  const random = randomizer(7);
  for (let n = 0; n < 150; n++) {
    const hours = Array.from({ length: 200 }, () => (random() < 0.9 ? 0 : Math.round(random() * 20) / 100));
    const specials = Array.from({ length: 6 }, () => {
      const i = Math.floor(random() * 11);
      const minutes = 1 + Math.floor(random() * 58);
      return { t: END - i * HOUR - minutes * MINUTE, rain: Math.round(hours[i] * (1 - minutes / 60) * 100) / 100 };
    });
    const r = run({ rows: sorted([...gauge(hours), ...specials]) });
    near(
      r.rain12,
      hours.slice(0, 12).reduce((a, b) => a + b, 0),
    );
    const extra = Math.floor(random() * 48);
    const wetter = run({ rows: gauge(hours.map((h, i) => (i === extra ? h + 0.2 : h))) });
    assert.ok(wetter.level >= r.level - 1e-9);
    // Losing readings can hide water, but never turns a flood into "unlikely".
    const lost = run({ rows: gauge(hours).filter((row) => row.t === END || random() > 0.05) });
    assert.ok(lost.level == null || lost.level <= r.level + 1e-9);
    if (r.status === "likely") assert.notEqual(lost.status, "unlikely");
  }
});

// ---- The land --------------------------------------------------------------

// A map sloping gently south, with a bowl 60 cells wide and `depth` metres deep.
const land = ({ depth = 1, notch = null, size = 200 } = {}) => {
  const ground = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const r = Math.hypot(x - 100, y - 100) / 30;
      ground[y * size + x] = 50 + (r < 1 ? -depth * (1 - r * r) : 0) - (y > 130 ? (y - 130) * 0.05 : 0);
    }
  }
  if (notch != null) for (let y = 100; y < 145; y++) ground[y * size + 100] = Math.min(ground[y * size + 100], notch);
  return { ground, width: size, height: size, cellWidth: 3, cellHeight: 3 };
};

test("the hollow around a road is measured from the ground", () => {
  // Halfway up the side: 1 - r² = 0.5 at r = 0.707, so 21 cells from the middle.
  const h = findHollow({ ...land(), column: 121, row: 100 });
  near(h.levels.at(-1), 0.5 * 3.28084, 0.15);
  near(h.levels.at(-1) - h.levels[0], 3.28084, 0.6);
  near(h.acres, 6.25, 0.1); // 60 cells of 3 m across
  near(h.roadShare, 0.25, 0.03); // a round bowl holds a quarter at half depth
  assert.equal(h.volumes[0], 0);
  for (const list of [h.levels, h.volumes]) list.slice(1).forEach((v, i) => assert.ok(v > list[i]));
  assert.equal(h.volumes[h.levels.indexOf(0)], 1);
});

test("heavy rain floods the road for a day or more wherever it sits in the hollow", () => {
  for (const column of [101, 104, 108, 112, 118, 124]) {
    const hollow = findHollow({ ...land(), column, row: 100 });
    for (const rain of [1.5, 3]) {
      for (const dry of [0, 12, 24]) {
        const r = run({ hollow, rows: gauge([...Array(dry).fill(0), rain / 2, rain / 2]) });
        assert.equal(r.status, "likely", `${rain} in, ${dry} hours ago, ${hollow.roadShare} full`);
      }
    }
    assert.equal(run({ hollow, rows: gauge([0.3]) }).status, "likely");
    assert.equal(run({ hollow, rows: gauge([...Array(60).fill(0), 3]) }).status, "unlikely");
  }
});

test("a way out lowers the water, and level ground isn't a hollow", () => {
  const drained = findHollow({ ...land({ notch: 49.7 }), column: 121, row: 100 });
  assert.ok(drained.levels.at(-1) < 0.75);
  assert.equal(findHollow({ ...land(), column: 20, row: 20 }), null);
  assert.equal(findHollow({ ...land({ depth: 0.05 }), column: 100, row: 100 }), null);
  const hole = land();
  hole.ground.fill(NaN);
  assert.throws(() => findHollow({ ...hole, column: 100, row: 100 }));
  hole.ground.fill(0); // a blank picture isn't proof of level ground
  assert.throws(() => findHollow({ ...hole, column: 100, row: 100 }));
});

test("water rises with rain, holds while it rains and falls once it's dry", () => {
  const model = waterModel(TYPICAL_HOLLOW, DEFAULT_FLOOD);
  assert.equal(model.over(model.pour(model.empty, 0.3)), true);
  assert.equal(model.over(model.pour(model.empty, 0.29)), false);
  let water = model.pour(model.empty, 5);
  near(model.level(water), model.top);
  let hours = 0;
  for (; model.over(water); hours++) water = model.drain(water);
  near(hours, DEFAULT_FLOOD.clearDays * 24, 1.5);
  const deep = model.pour(model.empty, 1);
  assert.equal(model.drain(deep, 0.02), deep);
  for (let i = 0; i < 200; i++) water = model.drain(water);
  assert.equal(water.volume, 0);
  // Drizzle that only wets the ground never adds up to a flood.
  for (let i = 0; i < 300; i++) water = model.drain(model.pour(water, 0.004));
  assert.equal(water.volume, 0);
});

// ---- Forecast and alerts ---------------------------------------------------

test("forecast blocks become inches spread evenly over their hours", () => {
  const { blocks, issuedAt } = parseForecast({
    properties: {
      updateTime: "2030-01-10T10:00:00+00:00",
      quantitativePrecipitation: {
        uom: "wmoUnit:mm",
        values: [
          { validTime: "2030-01-10T06:00:00+00:00/PT6H", value: 25.4 },
          { validTime: "2030-01-10T12:00:00+00:00/P1DT6H", value: 0 },
        ],
      },
    },
  });
  assert.equal(issuedAt, Date.UTC(2030, 0, 10, 10));
  const at = (h) => Date.UTC(2030, 0, 10, h);
  near(rainBetween(blocks, at(6), at(12)), 1);
  near(rainBetween(blocks, at(11), at(13)), 1 / 6);
  assert.equal(rainBetween(blocks, at(5), at(7)), null);
  assert.equal(blocks[1].end, at(42));
  assert.throws(() => parseForecast({}));
});

test("the forecast log keeps what was forecast before each hour began", () => {
  const { blocks } = forecast([0.6, 0.6]);
  const first = updateForecastLog({}, blocks, NOW);
  const dry = forecast([0, 0]).blocks;
  const second = updateForecastLog(first, dry, NOW);
  assert.equal(second[Date.UTC(2030, 0, 10, 11)], 0.1);
  assert.equal(second[Date.UTC(2030, 0, 10, 13)], 0);
});

test("only current flood, rain and storm alerts are kept, with when they end", () => {
  const alert = (event, extra = {}) => ({
    properties: { event, status: "Actual", messageType: "Alert", severity: "Moderate", ends: null, ...extra },
  });
  const soon = new Date(NOW + HOUR).toISOString();
  const days = new Date(NOW + 48 * HOUR).toISOString();
  const alerts = parseAlerts(
    {
      features: [
        alert("Wind Advisory", { ends: days }),
        alert("Flood Watch", { expires: soon, ends: days }),
        alert("Flash Flood Warning", { severity: "Severe", expires: soon }),
        alert("Flood Advisory", { ends: new Date(NOW - HOUR).toISOString() }),
        alert("Severe Thunderstorm Warning", { status: "Test", expires: soon }),
        alert("Special Weather Statement", { expires: soon, headline: "Heavy rain moving in", description: "" }),
        alert("Special Weather Statement", { expires: soon, headline: "Patchy fog", description: "" }),
      ],
    },
    NOW,
  );
  assert.equal(alerts[0].until, null); // no end given, so none is claimed
  assert.deepEqual(
    alerts.map((a) => a.event),
    ["Flash Flood Warning", "Flood Watch", "Special Weather Statement"],
  );
  assert.equal(alerts[1].until, NOW + 48 * HOUR);
});

test("several alerts of one kind cover the whole time, at the highest severity", () => {
  const at = (h) => new Date(NOW + h * HOUR).toISOString();
  const properties = { event: "Flood Watch", status: "Actual", messageType: "Alert" };
  const [merged, ...rest] = parseAlerts(
    {
      features: [
        { properties: { ...properties, severity: "Moderate", onset: at(20), ends: at(40) } },
        { properties: { ...properties, severity: "Severe", onset: at(-2), ends: at(5) } },
      ],
    },
    NOW,
  );
  assert.deepEqual(merged, { event: "Flood Watch", severity: "Severe", from: NOW - 2 * HOUR, until: NOW + 40 * HOUR });
  assert.equal(rest.length, 0);
  const hurricane = { properties: { event: "Hurricane Warning", status: "Actual", messageType: "Alert" } };
  assert.equal(parseAlerts({ features: [hurricane] }, NOW).length, 1);
});

// ---- Phone alerts and settings ---------------------------------------------

test("phone alerts: worse at once, better after two checks, unknown after an hour", () => {
  let memo = null;
  let now = 0;
  const step = (status, delivered = true) => {
    now += 10 * MINUTE;
    const r = trackStatus(memo, status, now);
    memo = r.memo;
    if (r.send && delivered) memo.sent = status;
    return r.send;
  };
  assert.equal(step("unlikely"), false);
  assert.equal(step("watch"), true);
  assert.equal(step("watch"), false);
  assert.equal(step("unlikely"), false); // hovering at the level
  assert.equal(step("watch"), false);
  assert.equal(step("likely", false), true); // not delivered, so tried again
  assert.equal(step("likely"), true);
  assert.equal(step("unknown"), false); // one failed check
  assert.equal(step("likely"), false);
  assert.deepEqual(
    Array.from({ length: 8 }, () => step("unknown")),
    [0, 0, 0, 0, 0, 0, 1, 0].map(Boolean),
  );
  assert.equal(step("likely"), true);
  assert.equal(step("unlikely"), false);
  assert.equal(step("unlikely"), true);
});

test("locations are pasted as latitude, longitude", () => {
  assert.deepEqual(parseLocation("40.712812, -74.006012"), { lat: 40.7128, lon: -74.006 });
  assert.deepEqual(parseLocation("(40.7, -74)"), { lat: 40.7, lon: -74 });
  for (const bad of ["", "somewhere", "91, 10", "40.7", "40.7, -190", null]) assert.equal(parseLocation(bad), null);
});
