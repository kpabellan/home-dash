// Run with `npm test`. All data here is made up.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_LEVELS,
  HOUR,
  estimate,
  hourlyRain,
  parseAlerts,
  parseForecast,
  parseGauge,
  parseLocation,
  rainBetween,
  trackStatus,
  updateForecastLog,
} from "./flood.js";

const MINUTE = 60000;
const NOW = Date.UTC(2030, 0, 10, 12, 10);
const END = Date.UTC(2030, 0, 10, 11, 51); // the newest hourly report

// Hourly reports at :51, newest last. `hours[0]` is the most recent hour.
const gauge = (hours = []) =>
  Array.from({ length: 40 }, (_, i) => ({ t: END - i * HOUR, rain: hours[i] ?? 0 })).reverse();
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
  estimate({ rows: gauge(), forecast: forecast(), levels: DEFAULT_LEVELS, now: NOW, checkedAt: NOW, ...over });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);

// ---- Each status -----------------------------------------------------------

test("dry with a dry forecast: unlikely", () => {
  const r = run();
  assert.equal(r.status, "unlikely");
  assert.equal(r.hoursReported, 12);
  assert.equal(r.reachesAt, null);
});

test("likely needs both levels", () => {
  assert.equal(run({ rows: gauge([0.2, 0.2, 0.2, 0.25]) }).status, "likely");
  const steady = run({ rows: gauge(Array(12).fill(0.08)) });
  assert.equal(steady.status, "watch");
  assert.equal(steady.reachedNow, true);
  assert.equal(steady.reachesAt, null);
});

test("levels are reached exactly, whatever the rounding", () => {
  for (const hours of [
    [0.1, 0.2, 0.3, 0.25],
    [0.3, 0.2, 0.1, 0.07, 0.07, 0.11],
    [0.35, 0.15, 0.1, 0.05, 0.2],
  ])
    assert.equal(run({ rows: gauge(hours) }).status, "likely");
  assert.equal(run({ rows: gauge([0.2, 0.2, 0.2, 0.24]) }).status, "watch");
});

test("watch from 70% of either level", () => {
  assert.equal(run({ rows: gauge([0.42]) }).status, "watch");
  assert.equal(run({ rows: gauge([0.41]) }).status, "unlikely");
  assert.equal(run({ rows: gauge(Array(12).fill(0.05)) }).status, "watch");
  assert.equal(run({ rows: gauge(Array(12).fill(0.049)) }).status, "unlikely");
});

test("watch when the forecast reaches flood level within 12 hours, not later", () => {
  assert.equal(run({ forecast: forecast([0, 1.2]) }).status, "watch");
  const later = run({ forecast: forecast([0, 0, 0, 0, 1.2]) });
  assert.equal(later.status, "unlikely");
  assert.ok(later.reachesAt > NOW + 12 * HOUR);
});

test("edited levels are used", () => {
  const levels = { rain12: 2, rain3: 1.5 };
  assert.equal(run({ rows: gauge([0.2, 0.2, 0.2, 0.25]), levels }).status, "unlikely");
});

// ---- Predicted time --------------------------------------------------------

test("the predicted time is the first hour measured plus forecast rain reaches the level", () => {
  // 0.4 in measured in the last hour, then 0.1 in every hour from 12:00.
  const r = run({ rows: gauge([0.4]), forecast: forecast([0, 0.6]) });
  // 11:51-12:51 has 51 of its 60 minutes after 12:00: 0.4 + 0.085, then +0.1 an hour.
  assert.equal(r.reachesAt, END + 5 * HOUR);
  assert.equal(r.orEarlier, false);
});

test("rain between the last report and now is neither lost nor counted twice", () => {
  const rows = [...gauge(), { t: NOW - 5 * MINUTE, rain: 0.1 }]; // 12:05, so far this hour
  const r = run({ rows, forecast: forecast([0, 0.6]) });
  near(r.chart.find((c) => c.t === END + HOUR).forecast, 0.1 + 0.1 * (46 / 60));
});

test("a prediction with a missing hour says it could be earlier", () => {
  const rows = gauge([0.1, 0.1, 0.1]).filter((r) => r.t !== END - 4 * HOUR);
  const r = run({ rows, forecast: forecast([0, 1.8]) });
  assert.ok(r.reachesAt);
  assert.equal(r.orEarlier, true);
});

// ---- Missing or bad data never reads as "unlikely" -------------------------

test("losing any one of the last 12 hours blocks unlikely", () => {
  // The newest report is only missing once it's overdue; see the late report test.
  for (let i = 1; i < 12; i++) {
    const r = run({ rows: gauge().filter((x) => x.t !== END - i * HOUR) });
    assert.equal(r.status, "unknown", `hour ${i}`);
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
  assert.equal(run({ rows: gauge([0.45]), forecast: null }).status, "watch");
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

test("a stopped server, a wrong clock and broken levels are unknown", () => {
  assert.equal(run({ checkedAt: NOW - 31 * MINUTE }).reason, "not-updating");
  assert.equal(run({ checkedAt: null }).status, "unknown");
  assert.equal(run({ clockWrong: true }).reason, "clock");
  assert.equal(run({ now: NOW - 5 * HOUR, checkedAt: NOW - 5 * HOUR, rows: gauge().slice(-5) }).status, "unknown");
  for (const rain12 of [NaN, undefined, null, 0, "0.85"])
    assert.equal(run({ rows: gauge([1, 1, 1]), levels: { rain12, rain3: 0.6 } }).status, "unknown");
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
  assert.equal(r.status, "watch");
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
      ...change(r, 39 - i),
    ]);
  const blank = (r) => [{ ...r, rain: null }];
  assert.equal(run({ rows: three((r, i) => (i >= 20 && i <= 30 ? blank(r) : [r])) }).status, "likely");
  assert.equal(run({ rows: three((r, i) => (i >= 5 ? [] : [r])) }).status, "likely");
  for (const hours of [3, 9, 20, 40])
    assert.equal(run({ rows: three((r, i) => (i < hours ? blank(r) : [r])) }).status, "unknown", `${hours} blank`);
});

test("random readings match a plain sum, and never read lower than they are", () => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let n = 0; n < 400; n++) {
    const hours = Array.from({ length: 40 }, () => (random() < 0.5 ? 0 : Math.round(random() * 20) / 100));
    const specials = Array.from({ length: 6 }, () => {
      const i = Math.floor(random() * 11);
      const minutes = 1 + Math.floor(random() * 58);
      return { t: END - i * HOUR - minutes * MINUTE, rain: Math.round(hours[i] * (1 - minutes / 60) * 100) / 100 };
    });
    const r = run({ rows: sorted([...gauge(hours), ...specials]) });
    const total = hours.slice(0, 12).reduce((a, b) => a + b, 0);
    const most3 = Math.max(...Array.from({ length: 10 }, (_, i) => hours[i] + hours[i + 1] + hours[i + 2]));
    near(r.rain12, total);
    near(r.rain3, most3);
    const watch = total >= 0.595 - 1e-6 || most3 >= 0.42 - 1e-6;
    const likely = total >= 0.85 - 1e-6 && most3 >= 0.6 - 1e-6;
    assert.equal(r.status, likely ? "likely" : watch ? "watch" : "unlikely");
  }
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
