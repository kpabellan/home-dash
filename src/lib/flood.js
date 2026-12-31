// The flood estimate. Everything here is a pure function with no network or
// file access, so each failure case can be tested on its own.
//
// It runs the last two weeks of rain, then the forecast, through the low spot
// the road sits in (see landscape.js) and asks when the water is over the road.
//
// The rule that shapes all of it: missing data can only hide rain. A partial
// record can still be enough for "watch" or "likely", but "unlikely" is only
// returned once every check has passed.

import { LINGER, TYPICAL_HOLLOW, waterModel } from "./landscape.js";

const MINUTE = 60 * 1000;
export const HOUR = 60 * MINUTE;

// Inches of rain that first put water on the road when the low spot is empty,
// and how many days the deepest flood takes to drain off it.
export const DEFAULT_FLOOD = { rain: 0.3, clearDays: 2 };
// Long enough for any flood to be gone at the slowest rate allowed.
export const HISTORY_HOURS = 14 * 24;
// "Watch the road" is where it would flood if the gauge caught only this share
// of the rain that fell there. Gauges a few miles apart often differ by more.
const WATCH_SHARE = 0.7;
// When in doubt, the last shallow water takes nearly all of the time to clear.
const SLOW_LINGER = 0.9;
// A missing hour might have been a cloudburst, so assume this many inches, or
// twice the rain that floods the road. After 12 hours it's let go if nothing
// around it points to rain; one lost reading in summer shouldn't cost two days.
const CLOUDBURST_IN = 2;
const QUIET_GAP_MS = 12 * HOUR;
const DRY = 0.01;
// Also "Watch the road" when that point is forecast this soon.
const WATCH_AHEAD_MS = 12 * HOUR;
const HORIZON_MS = 48 * HOUR;
const CHART_BACK_HOURS = 48;
// Past forecasts are kept for as long as a missing hour could matter.
const LOG_MS = HISTORY_HOURS * HOUR;

const GAUGE_MAX_AGE_MS = 2 * HOUR;
// An hourly report this late counts as a missing hour.
const HOURLY_LATE_MS = 95 * MINUTE;
const CHECK_MAX_AGE_MS = 30 * MINUTE;
const FORECAST_FETCH_MAX_AGE_MS = 3 * HOUR;
const FORECAST_ISSUE_MAX_AGE_MS = 18 * HOUR;

// A gauge that stays dry through this much forecast rain has probably failed.
const SUSPECT_FORECAST = 0.5;
const SUSPECT_DRY = 0.02;

// Hourly reports are sometimes filed a few minutes early.
const EARLY_MS = 10 * MINUTE;
const CLOCK_SLACK_MS = 5 * MINUTE;

export const REASONS = {
  setup: "No location is set yet.",
  settings: "The saved flood settings couldn't be read.",
  checking: "Checking the gauge and forecast…",
  "not-updating": "The server has stopped updating.",
  clock: "The server's clock is wrong.",
  unreachable: "Can't reach the rain gauge service.",
  "no-gauge": "No rain readings from the gauge.",
  "gauge-old": "The rain gauge has stopped reporting.",
  "gauge-suspect": "The gauge reads dry, but heavy rain was forecast. It may have failed.",
  "hours-missing": "Some hourly rain readings are missing.",
  "no-forecast": "The rain forecast isn't available.",
  reports: "The saved road reports couldn't be read. Report the road again.",
};

const GAUGE_REASONS = new Set(["clock", "not-updating", "no-gauge", "gauge-old", "gauge-suspect"]);

export const STATUS_LABELS = {
  unlikely: "Flooding unlikely",
  watch: "Watch the road",
  likely: "Flooding likely",
  unknown: "Status unknown",
};

// Reports close a few minutes before the hour; "around 5 AM" is as exact as
// the estimate gets.
export const nearestHour = (t) => new Date(Math.round(t / HOUR) * HOUR);
// For when water should be gone, where too early is the wrong way to be wrong.
export const nextHour = (t) => new Date(Math.ceil(t / HOUR) * HOUR);

// ---- Reading the sources ---------------------------------------------------

// Iowa State CSV -> [{ t, rain, hourly }]. Blank, "M" and PNO ("rain amount not
// available") mean missing, not zero. `hourly` marks reports with a sea-level
// pressure, which most airports only put in the hourly one.
export function parseGauge(csv) {
  const [header, ...lines] = String(csv).trim().split(/\r?\n/);
  if (!header?.startsWith("station,valid,p01i")) throw new Error("Unexpected gauge data");
  const rows = [];
  for (const line of lines) {
    const [, valid, value, ...rest] = line.split(",");
    const metar = rest.join(",");
    // Times are UTC but carry no zone; without the Z they'd parse as local time.
    const t = Date.parse(`${valid?.trim().replace(" ", "T")}Z`);
    if (Number.isNaN(t)) continue;
    const text = value?.trim() ?? "";
    const rain = text === "" || /\bPNO\b/.test(metar) ? NaN : Number(text);
    rows.push({ t, rain: rain >= 0 && rain < 12 ? rain : null, hourly: /\bSLP/.test(metar) });
  }
  return rows.sort((a, b) => a.t - b.t);
}

function durationMs(text) {
  const m = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/.exec(text ?? "");
  if (!m) return NaN;
  const [w, d, h, min] = m.slice(1).map((v) => Number(v ?? 0));
  return ((w * 7 + d) * 24 + h) * HOUR + min * MINUTE;
}

// Weather Service grid data -> blocks of forecast rain in inches.
export function parseForecast(grid) {
  const series = grid?.properties?.quantitativePrecipitation;
  if (!Array.isArray(series?.values) || !series.uom?.endsWith(":mm")) throw new Error("Unexpected forecast data");
  const blocks = series.values
    .map(({ validTime, value }) => {
      const [from, duration] = String(validTime).split("/");
      const start = Date.parse(from);
      const rain = typeof value === "number" && value >= 0 ? value / 25.4 : null;
      return { start, end: start + durationMs(duration), rain };
    })
    .filter((b) => b.end > b.start);
  return { issuedAt: Date.parse(grid.properties.updateTime) || null, blocks };
}

// Forecast rain between two times, spreading each block evenly over its hours.
// Null if any part of the span isn't covered.
export function rainBetween(blocks, from, to) {
  if (to <= from) return 0;
  let covered = 0;
  let rain = 0;
  for (const b of blocks) {
    const overlap = Math.min(b.end, to) - Math.max(b.start, from);
    if (overlap <= 0) continue;
    if (b.rain == null) return null;
    covered += overlap;
    rain += b.rain * (overlap / (b.end - b.start));
  }
  return covered >= to - from - 1000 ? rain : null;
}

const SEVERITY = ["Extreme", "Severe", "Moderate", "Minor", "Unknown"];
const rank = (alert) => SEVERITY.indexOf(alert.severity);

// Flood, rain and storm alerts only. `ends` is when the event is over;
// `expires` is just when the message gets replaced, often days earlier, so it's
// never shown as the end.
export function parseAlerts(geojson, now) {
  if (!Array.isArray(geojson?.features)) throw new Error("Unexpected alert data");
  const alerts = new Map();
  for (const { properties: p } of geojson.features) {
    if (!p?.event || p.status !== "Actual" || p.messageType === "Cancel") continue;
    const relevant =
      p.event === "Special Weather Statement"
        ? /flood|rain|thunderstorm/i.test(`${p.headline} ${p.description}`)
        : /flood|rain|storm|hydrologic|hurricane|typhoon|tropical/i.test(p.event) && !/dust/i.test(p.event);
    const from = Date.parse(p.onset ?? p.effective) || null;
    const until = Date.parse(p.ends) || null;
    if (!relevant || (until ?? (Date.parse(p.expires) || Infinity)) <= now) continue;
    const alert = { event: p.event, severity: p.severity ?? "Unknown", from, until };
    const seen = alerts.get(p.event);
    // Several of one kind become one line covering all of them.
    if (seen) {
      if (rank(seen) < rank(alert)) alert.severity = seen.severity;
      alert.from = seen.from && from ? Math.min(seen.from, from) : null;
      alert.until = seen.until && until ? Math.max(seen.until, until) : null;
    }
    alerts.set(p.event, alert);
  }
  return [...alerts.values()].sort((a, b) => rank(a) - rank(b));
}

// ---- Hourly rain -----------------------------------------------------------

// Each report carries the rain since the gauge's last hourly reset, which most
// airports do a few minutes before the hour. Work out that minute from the
// reports: it's the one that turns up every hour, blank readings included.
// Some gauges report three times an hour but put the rain in only one of them,
// and read 0.00 in the others even in a downpour. So a minute that carries rain
// wins, and dry ones are never preferred over it.
function hourlyMinute(rows) {
  const minutes = new Map();
  for (const { t, rain } of rows) {
    const minute = Math.floor(t / MINUTE) % 60;
    const m = minutes.get(minute) ?? { minute, count: 0, rain: 0 };
    m.count++;
    m.rain += rain ?? 0;
    minutes.set(minute, m);
  }
  const seen = [...minutes.values()].filter((m) => m.count >= 3);
  const most = Math.max(0, ...seen.map((m) => m.count));
  let regular = seen.filter((m) => m.count >= most * 0.8);
  if (!regular.some((m) => m.rain > 0)) regular = [...regular, ...seen.filter((m) => m.rain > 0)];
  regular.sort((a, b) => b.rain - a.rain || b.minute - a.minute);
  return { minute: regular[0]?.minute ?? 51, several: regular.length > 1 };
}

// Sorts reports into hours ending at the reset minute. An hour is complete
// only once its closing report is in; a mid-hour report is a lower bound.
export function hourlyRain(rows, now) {
  const past = rows.filter((r) => r.t <= now + CLOCK_SLACK_MS);
  const { minute, several } = hourlyMinute(past);
  const offset = minute * MINUTE;
  const endOf = (t) => Math.ceil((t - offset) / HOUR) * HOUR + offset;
  const early = (t) => endOf(t) - t;
  // A report filed early closes its hour only if it's marked as the hourly one,
  // and only where that means something: some airports mark every report.
  const marksAll = past.some((r) => r.hourly && early(r.t) > EARLY_MS);
  const closes = (r) => early(r.t) <= MINUTE || (r.hourly && !marksAll && early(r.t) <= EARLY_MS);
  const usable = past.filter((r) => r.rain != null && (!several || closes(r)));

  const hours = new Map();
  for (const r of usable) {
    const end = endOf(r.t);
    const hour = hours.get(end) ?? { rain: 0, complete: false, readings: [] };
    hour.rain = Math.max(hour.rain, r.rain);
    hour.complete ||= closes(r);
    hour.readings.push(r);
    hours.set(end, hour);
  }
  const last = usable.at(-1)?.t ?? null;
  if (last == null) return { hours, last, end: null, soFar: null };
  // `end` closes the newest finished hour; `soFar` is rain since then.
  const newest = endOf(last);
  // An hourly report that came in without its rain ends an hour too, but leaves
  // it incomplete. It isn't late, it's lost.
  const blank = past.findLast((r) => r.rain == null && closes(r));
  if (blank && endOf(blank.t) > newest - (hours.get(newest).complete ? 0 : 1)) {
    return { hours, last, end: endOf(blank.t), soFar: null };
  }
  return hours.get(newest).complete
    ? { hours, last, end: newest, soFar: null }
    : { hours, last, end: newest - HOUR, soFar: hours.get(newest).rain };
}

const sum = (values) => values.reduce((a, b) => a + b, 0);

// ---- Estimate --------------------------------------------------------------

/**
 * rows: gauge reports; forecast: { issuedAt, fetchedAt, blocks } or null;
 * forecastLog: { [hour start]: inches } as forecast before each hour began;
 * hollow: the land around the road; seen: [{ at, kind }], reports from people.
 */
export function estimate({
  rows,
  forecast,
  forecastLog = {},
  flood,
  hollow,
  seen = [],
  now,
  checkedAt,
  clockWrong = false,
}) {
  const { hours, last, end: closed, soFar } = hourlyRain(rows ?? [], now);
  const silent = last == null || now - last > GAUGE_MAX_AGE_MS;
  // With no gauge to go by, keep counting hours up to now, all of them missing.
  const end = silent ? (closed ?? 0) + Math.floor((now - (closed ?? 0)) / HOUR) * HOUR : closed;
  const partial = silent ? null : soFar;
  const validFlood = [flood?.rain, flood?.clearDays].every((v) => Number.isFinite(v) && v > 0);

  const usableForecast =
    forecast &&
    now - forecast.fetchedAt <= FORECAST_FETCH_MAX_AGE_MS &&
    now - (forecast.issuedAt ?? 0) <= FORECAST_ISSUE_MAX_AGE_MS
      ? forecast
      : null;

  const result = {
    status: "unknown",
    reason: null,
    // For "watch", what it rests on: "draining", "margin" or "forecast".
    because: null,
    gaugeAt: last,
    rain12: null,
    hoursReported: 0,
    // Feet from the road surface (minus is below it), and how far up from the
    // bottom of the low spot, where 1 is the road. Both are rounded: together
    // with the public elevation map, exact ones could give the location away.
    level: null,
    fill: null,
    reachedNow: false,
    reachesAt: null,
    orEarlier: false,
    mayReachAt: null,
    clearsAt: null,
    forecastUntil: null,
    chart: [],
    // How long the browser may keep showing this result.
    validFor: Math.max(
      0,
      Math.min(checkedAt + CHECK_MAX_AGE_MS, last == null ? Infinity : last + GAUGE_MAX_AGE_MS) - now,
    ),
  };
  // Without a gauge to trust, its numbers are left blank rather than shown as
  // reassuringly low, and the chart doesn't build on them.
  const blankGauge = (reason) => ({
    rain12: null,
    level: null,
    fill: null,
    orEarlier: result.reachesAt != null,
    chart: result.chart.map((c) => ({ ...c, measured: reason === "gauge-old" ? c.measured : null, forecast: null })),
  });
  const unknown = (reason) => ({
    ...result,
    status: "unknown",
    reason,
    clearsAt: null,
    ...(reason === "hours-missing" && { level: null, fill: null }),
    ...(GAUGE_REASONS.has(reason) && blankGauge(reason)),
  });

  if (!validFlood) return unknown("settings");

  // ---- Rain, hour by hour ----
  const rainAt = (e) => hours.get(e)?.rain ?? 0;
  const isMissing = (e) => !hours.get(e)?.complete;
  const first = end - (HISTORY_HOURS - 1) * HOUR;
  const twelve = Array.from({ length: 12 }, (_, i) => end - (11 - i) * HOUR);
  const recent = [...twelve.map(rainAt), ...(partial == null ? [] : [partial])];
  // With an hour in progress, compare the 12 finished hours with the 11 newest
  // plus what has fallen since, so the window never spans more than 12 hours.
  result.rain12 = Math.max(sum(recent.slice(0, 12)), sum(recent.slice(-12)));
  result.hoursReported = twelve.filter((e) => !isMissing(e)).length;

  // Missing hours that could have held rain.
  const inDoubt = new Set();
  for (let e = first; e <= end; e += HOUR) {
    if (!isMissing(e)) continue;
    let before = e;
    let after = e;
    while (before >= first && isMissing(before)) before -= HOUR;
    while (after <= end && isMissing(after)) after += HOUR;
    // What was forecast for the three hours either side of it, too.
    const forecastRain = [-3, -2, -1, 0, 1, 2, 3].map((i) => forecastLog[Math.round((e - HOUR) / HOUR + i) * HOUR]);
    const quiet =
      before >= first &&
      after <= end &&
      [rainAt(before), rainAt(e), rainAt(after), ...forecastRain].every((r) => r < DRY);
    if (!quiet || now - e < QUIET_GAP_MS) inDoubt.add(e);
  }

  // Forecast rain starts exactly where the last report stopped, so nothing is
  // counted twice or skipped.
  const ahead = [];
  if (usableForecast) {
    for (let e = end + HOUR; e <= now + HORIZON_MS + HOUR; e += HOUR) {
      const from = e === end + HOUR && partial != null ? last : e - HOUR;
      const rain = rainBetween(usableForecast.blocks, from, e);
      if (rain == null) break;
      ahead.push({ e, rain });
      result.forecastUntil = Math.min(e, now + HORIZON_MS);
    }
  }

  // ---- Follow the water ----
  const reports = seen.filter((r) => r.at <= now + CLOCK_SLACK_MS).sort((a, b) => a.at - b.at);
  const run = ({ scale = 1, doubt = 0, startFull = false, careful = false }) => {
    const model = waterModel(hollow ?? TYPICAL_HOLLOW, flood, careful ? SLOW_LINGER : LINGER);
    // How much of an hour's rain had fallen by `t`, which decides what "Clear"
    // covers. Goes by the gauge, then by the clock; when being careful, only
    // rain the gauge had already reported counts.
    const fallenBy = (t, from, to, total, readings) => {
      const reading = readings.findLast((r) => r.t <= t) ?? { t: from, rain: 0 };
      const rest = careful || to <= reading.t ? 0 : Math.min(1, (t - reading.t) / (to - reading.t));
      return reading.rain + Math.max(0, total - reading.rain) * rest;
    };
    const rainHour = (water, { from, to, until = to, total, readings = [] }) => {
      let poured = 0;
      for (const r of reports) {
        if (r.at <= from || r.at > until) continue;
        const fallen = Math.min(total, Math.max(poured, fallenBy(r.at, from, to, total, readings)));
        water = model.see(model.pour(water, (fallen - poured) * scale), r.kind, careful ? 1 : undefined);
        poured = fallen;
      }
      return model.pour(water, (total - poured) * scale);
    };

    const at = new Map();
    let water = startFull ? model.full : model.empty;
    for (let e = first; e <= end; e += HOUR) {
      const total = inDoubt.has(e) ? Math.max(rainAt(e), doubt) : rainAt(e);
      water = rainHour(water, { from: e - HOUR, to: e, total, readings: hours.get(e)?.readings });
      water = model.drain(water, total * scale);
      at.set(e, water);
    }
    const readings = partial == null ? [] : hours.get(end + HOUR)?.readings;
    water = rainHour(water, { from: end, to: last ?? end, until: Infinity, total: partial ?? 0, readings });
    const current = water;
    at.set(end, current); // where things stand now, with any report counted
    for (const { e, rain } of ahead) {
      water = model.drain(model.pour(water, rain * scale), rain * scale);
      at.set(e, water);
    }
    const over = (e) => model.over(at.get(e));
    const firstOver = ahead.find(({ e }) => e <= now + HORIZON_MS && over(e))?.e ?? null;
    return { model, at, current, over, overNow: over(end), firstOver };
  };
  const base = run({});
  // The same, had more rain fallen at the road than at the gauge and the water
  // been slow to go.
  const wetter = run({ scale: 1 / WATCH_SHARE, careful: true });
  // The same, had there been a cloudburst in each hour in doubt, and had the low
  // spot been full before the record starts.
  const worst = run({ doubt: Math.max(CLOUDBURST_IN, 2 * flood.rain), startFull: true, careful: true });

  const { model } = base;
  const fillAt = (e) => {
    const share = Math.round((100 * (model.level(base.at.get(e)) - model.bottom)) / -model.bottom) / 100;
    return base.over(e) ? Math.max(1, share) : Math.min(0.99, share);
  };
  // False where a missing reading could have put water over the road unseen.
  const certain = (e) => base.over(e) || !inDoubt.size || !worst.over(e);
  if (certain(end)) {
    result.level = Math.round(model.level(base.current) * 10) / 10;
    result.fill = fillAt(end);
  }
  result.reachedNow = base.overNow;
  if (!base.overNow && base.firstOver) {
    result.reachesAt = Math.max(base.firstOver, now);
    result.orEarlier = inDoubt.size > 0 && (worst.overNow || worst.firstOver < base.firstOver);
  }
  if (!wetter.overNow && wetter.firstOver) result.mayReachAt = Math.max(wetter.firstOver, now);
  if (wetter.overNow && result.forecastUntil >= now + HORIZON_MS - HOUR) {
    // Clear only once it stays clear; more rain can bring the water back.
    const runs = inDoubt.size ? [base, wetter, worst] : [base, wetter];
    const lastOver = ahead.findLast(({ e }) => runs.some((r) => r.over(e)))?.e ?? end;
    const clear = ahead.find(({ e }) => e > lastOver)?.e;
    if (clear) result.clearsAt = Math.max(clear, now);
  }

  // ---- Chart ----
  // A gap rather than a low number wherever a missing reading could matter.
  const point = (e) => (certain(e) ? fillAt(e) : null);
  for (let e = end - CHART_BACK_HOURS * HOUR; e <= end; e += HOUR) {
    result.chart.push({ t: e, measured: point(e), forecast: e === end && ahead.length ? point(e) : null });
  }
  for (const { e } of ahead) result.chart.push({ t: e, measured: null, forecast: point(e) });

  // ---- Status: "unlikely" is only reached once everything checks out ----
  if (clockWrong) return unknown("clock");
  const gaugeDown = !(now - checkedAt <= CHECK_MAX_AGE_MS)
    ? "not-updating"
    : last == null
      ? "no-gauge"
      : silent
        ? "gauge-old"
        : null;
  if (gaugeDown) {
    // Someone saw water that can't have drained yet, gauge or no gauge.
    if (base.overNow && reports.at(-1)?.kind === "water") {
      return { ...result, ...blankGauge(gaugeDown), status: "likely", reason: gaugeDown, clearsAt: null };
    }
    return unknown(gaugeDown);
  }

  // Rain already measured stands, whatever is missing around it.
  if (base.overNow) return { ...result, status: "likely" };
  if (wetter.overNow) {
    let wasOver = end;
    while (wasOver >= first && !base.over(wasOver)) wasOver -= HOUR;
    const recentFlood = wasOver >= first && now - wasOver <= (flood.clearDays * 24 + 1) * HOUR;
    const cleared = reports.some((r) => r.kind === "clear" && r.at > wasOver);
    return { ...result, status: "watch", because: recentFlood && !cleared ? "draining" : "margin" };
  }
  if (gaugeSuspect(hours, end, partial, forecastLog)) return unknown("gauge-suspect");
  if (wetter.firstOver && wetter.firstOver <= now + WATCH_AHEAD_MS) {
    return { ...result, status: "watch", because: "forecast" };
  }
  const worstSoon = worst.overNow || (worst.firstOver && worst.firstOver <= now + WATCH_AHEAD_MS);
  if ((inDoubt.size && worstSoon) || now - end > HOURLY_LATE_MS) return unknown("hours-missing");
  // Two weeks wasn't long enough to be sure an earlier flood has gone.
  if (worst.overNow) return { ...result, status: "watch", because: "margin" };
  if (!(result.forecastUntil >= now + WATCH_AHEAD_MS)) return unknown("no-forecast");
  return { ...result, status: "unlikely" };
}

// When the road might flood or clear, in one line, for the tile and the phone
// alerts. `at` turns a time into text. It only says "not forecast" when the
// forecast is there to back that up.
export function outlook(result, now, at) {
  const { status, reason, because, reachesAt, mayReachAt, clearsAt, forecastUntil, orEarlier, offline } = result;
  const twoDays = forecastUntil - now > 46 * HOUR;
  const until = clearsAt && at(nextHour(clearsAt));
  const reaches = reachesAt && at(nearestHour(reachesAt));
  if (status === "likely") {
    if (reason) return "Water was reported and may still be there";
    if (until) return `Water may stay until about ${until}`;
    return twoDays ? "Water may stay for two days or more" : "Water is probably on the road";
  }
  if (because === "draining" && status === "watch") {
    if (reaches) return `Water may still be there, with more around ${reaches}`;
    return `Water may still be there${until ? ` until about ${until}` : ""}`;
  }
  if (reachesAt) {
    // Without the server, the last prediction can be long past.
    if (offline && reachesAt < now) return "Water may have reached the road since";
    if (reachesAt - now < HOUR) return "Water could reach the road within the hour";
    return `Water could reach the road around ${reaches}${orEarlier ? " or earlier" : ""}`;
  }
  if (status === "unknown" || !status) return null;
  if (because === "margin") return "A little more rain than the gauge measured would flood it";
  if (mayReachAt) return `Could flood around ${at(nearestHour(mayReachAt))} if it rains more than forecast`;
  if (!forecastUntil) return null;
  return twoDays
    ? "Not forecast to flood in the next 48 hours"
    : `Not forecast to flood through ${at(nearestHour(forecastUntil))}`;
}

// Dry for the last 6 or 12 hours while the forecast had called for heavy rain.
function gaugeSuspect(hours, end, soFar, forecastLog) {
  return [6, 12].some((n) => {
    const ends = Array.from({ length: n }, (_, i) => end - i * HOUR);
    const measured = (soFar ?? 0) + sum(ends.map((e) => hours.get(e)?.rain ?? 0));
    const forecast = sum(ends.map((e) => forecastLog[Math.round((e - HOUR) / HOUR) * HOUR] ?? 0));
    return measured <= SUSPECT_DRY && forecast >= SUSPECT_FORECAST;
  });
}

// Remembers what was forecast for each hour before it began, for the check
// above. The service only reports the present and future.
export function updateForecastLog(log, blocks, now) {
  const next = {};
  for (const [hour, rain] of Object.entries(log ?? {})) if (Number(hour) > now - LOG_MS) next[hour] = rain;
  const thisHour = Math.floor(now / HOUR) * HOUR;
  for (let h = thisHour - 12 * HOUR; h <= thisHour + 48 * HOUR; h += HOUR) {
    if (h <= now && next[h] != null) continue;
    const rain = rainBetween(blocks, h, h + HOUR);
    if (rain != null) next[h] = Math.round(rain * 10000) / 10000;
  }
  return next;
}

// ---- Phone alerts ----------------------------------------------------------

const RANK = { unlikely: 0, watch: 1, likely: 2 };
const UNKNOWN_FOR_MS = HOUR;

// Decides whether a status is worth a message. Getting worse is sent at once.
// Getting better has to hold for two checks, and unknown for an hour, so a
// total hovering at a level or one failed request doesn't send a stream.
export function trackStatus(memo, status, now) {
  const same = memo?.status === status;
  const next = {
    sent: memo?.sent ?? null,
    status,
    since: same ? memo.since : now,
    checks: same ? memo.checks + 1 : 1,
  };
  if (status === next.sent) return { memo: next, send: false };
  if (status === "unknown") return { memo: next, send: now - next.since >= UNKNOWN_FOR_MS };
  // Nothing sent yet: a quiet start isn't news.
  if (next.sent == null && status === "unlikely") return { memo: { ...next, sent: status }, send: false };
  const worse = RANK[status] > (RANK[next.sent] ?? 0);
  return { memo: next, send: worse || next.checks >= 2 };
}

// ---- Settings --------------------------------------------------------------

export function parseLocation(text) {
  const m = /^\s*\(?\s*(-?\d{1,2}(?:\.\d+)?)\s*°?\s*[,\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*°?\s*\)?\s*$/.exec(text ?? "");
  if (!m) return null;
  // Four decimals is about 11 m, and the most the Weather Service accepts.
  const [lat, lon] = m.slice(1).map((v) => Number(Number(v).toFixed(4)));
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}
