// The flood estimate. Everything here is a pure function with no network or
// file access, so each failure case can be tested on its own.
//
// The rule that shapes all of it: missing data can only hide rain. A partial
// total can still be high enough for "watch" or "likely", but "unlikely" is
// only returned once every check has passed.

const MINUTE = 60 * 1000;
export const HOUR = 60 * MINUTE;

export const DEFAULT_LEVELS = { rain12: 0.85, rain3: 0.6 };
// "Watch the road" starts at this share of either level.
export const WATCH_SHARE = 0.7;
// Also "Watch the road" when the forecast reaches flood level this soon.
const WATCH_AHEAD_MS = 12 * HOUR;
const HORIZON_MS = 48 * HOUR;
const CHART_BACK_HOURS = 24;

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

const EPSILON = 1e-6; // 0.85 added up from hundredths can come out as 0.8499…
export const reaches = (rain, level) => rain >= level - EPSILON;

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
    const hour = hours.get(end) ?? { rain: 0, complete: false };
    hour.rain = Math.max(hour.rain, r.rain);
    hour.complete ||= closes(r);
    hours.set(end, hour);
  }
  const last = usable.at(-1)?.t ?? null;
  if (last == null) return { hours, last, end: null, soFar: null };
  // `end` closes the newest finished hour; `soFar` is rain since then.
  const newest = endOf(last);
  return hours.get(newest).complete
    ? { hours, last, end: newest, soFar: null }
    : { hours, last, end: newest - HOUR, soFar: hours.get(newest).rain };
}

const sum = (values) => values.reduce((a, b) => a + b, 0);

// ---- Estimate --------------------------------------------------------------

/**
 * rows: gauge reports; forecast: { issuedAt, fetchedAt, blocks } or null;
 * forecastLog: { [hour start]: inches } as forecast before each hour began.
 */
export function estimate({ rows, forecast, forecastLog = {}, levels, now, checkedAt, clockWrong = false }) {
  const { hours, last, end, soFar } = hourlyRain(rows ?? [], now);
  const validLevels = [levels?.rain12, levels?.rain3].every((v) => Number.isFinite(v) && v > 0);

  const usableForecast =
    forecast &&
    now - forecast.fetchedAt <= FORECAST_FETCH_MAX_AGE_MS &&
    now - (forecast.issuedAt ?? 0) <= FORECAST_ISSUE_MAX_AGE_MS
      ? forecast
      : null;

  const result = {
    status: "unknown",
    reason: null,
    gaugeAt: last,
    rain12: null,
    rain3: null,
    hoursReported: 0,
    reachedNow: false,
    reachesAt: null,
    orEarlier: false,
    peak: null,
    forecastUntil: null,
    chart: [],
    // How long the browser may keep showing this result.
    validFor: Math.max(
      0,
      Math.min(checkedAt + CHECK_MAX_AGE_MS, last == null ? Infinity : last + GAUGE_MAX_AGE_MS) - now,
    ),
  };
  // When the gauge itself is in doubt, its totals are left blank rather than
  // shown as a reassuringly low number, and the chart doesn't build on them.
  const unknown = (reason) => ({
    ...result,
    status: "unknown",
    reason,
    ...(GAUGE_REASONS.has(reason) && {
      rain12: null,
      rain3: null,
      orEarlier: result.reachesAt != null,
      chart: result.chart.map((c) => ({ ...c, measured: reason === "gauge-old" ? c.measured : null, forecast: null })),
    }),
  });

  if (!validLevels) return unknown("settings");
  if (last == null) return unknown(clockWrong ? "clock" : "no-gauge");

  // ---- Measured so far ----
  const hourAt = (e) => hours.get(e);
  const rainAt = (e) => hourAt(e)?.rain ?? 0;
  const window = Array.from({ length: 12 }, (_, i) => rainAt(end - (11 - i) * HOUR));
  const recent = soFar == null ? window : [...window, soFar];
  // With an hour in progress, compare the 12 finished hours with the 11 newest
  // plus what has fallen since, so the window never spans more than 12 hours.
  result.rain12 = Math.max(sum(recent.slice(0, 12)), sum(recent.slice(-12)));
  result.rain3 = Math.max(...recent.slice(2).map((_, i) => sum(recent.slice(i, i + 3))));
  result.hoursReported = window.filter((_, i) => hourAt(end - i * HOUR)?.complete).length;
  result.reachedNow = reaches(result.rain12, levels.rain12);

  // ---- Step forward hour by hour ----
  // Forecast rain starts exactly where the last report stopped, so nothing is
  // counted twice or skipped.
  const ahead = new Map();
  if (usableForecast) {
    for (let e = end + HOUR; e <= now + HORIZON_MS + HOUR; e += HOUR) {
      const inProgress = e === end + HOUR && soFar != null;
      const rain = rainBetween(usableForecast.blocks, inProgress ? last : e - HOUR, e);
      if (rain == null) break;
      ahead.set(e, rain + (inProgress ? soFar : 0));
      result.forecastUntil = Math.min(e, now + HORIZON_MS);
    }
  }
  const totalAt = (e) => {
    const parts = Array.from({ length: 12 }, (_, i) => e - i * HOUR);
    return {
      rain: sum(parts.map((p) => ahead.get(p) ?? rainAt(p))),
      complete: parts.every((p) => ahead.has(p) || hourAt(p)?.complete),
    };
  };
  for (const e of ahead.keys()) {
    const { rain, complete } = totalAt(e);
    if (!result.peak || rain > result.peak.rain) result.peak = { at: e, rain };
    if (!result.reachedNow && !result.reachesAt && e <= now + HORIZON_MS && reaches(rain, levels.rain12)) {
      result.reachesAt = Math.max(e, now);
      result.orEarlier = !complete;
    }
  }

  // Null rather than a low number wherever a reading is missing, so the chart
  // shows a gap instead of a dip.
  for (let e = end - CHART_BACK_HOURS * HOUR; e <= Math.max(end, ...ahead.keys()); e += HOUR) {
    const { rain, complete } = totalAt(e);
    result.chart.push({
      t: e,
      measured: e <= end && complete ? rain : null,
      forecast: e >= end && ahead.size && complete ? rain : null,
    });
  }

  // ---- Status: "unlikely" is only reached once everything checks out ----
  if (clockWrong) return unknown("clock");
  if (!(now - checkedAt <= CHECK_MAX_AGE_MS)) return unknown("not-updating");
  if (now - last > GAUGE_MAX_AGE_MS) return unknown("gauge-old");

  // Rain already measured stands, whatever is missing around it.
  if (result.reachedNow && reaches(result.rain3, levels.rain3)) return { ...result, status: "likely" };
  if (reaches(result.rain12, levels.rain12 * WATCH_SHARE) || reaches(result.rain3, levels.rain3 * WATCH_SHARE)) {
    return { ...result, status: "watch" };
  }
  if (gaugeSuspect(hours, end, soFar, forecastLog)) return unknown("gauge-suspect");
  if (result.reachesAt && result.reachesAt <= now + WATCH_AHEAD_MS) return { ...result, status: "watch" };
  if (result.hoursReported < 12 || now - end > HOURLY_LATE_MS) return unknown("hours-missing");
  if (!(result.forecastUntil >= now + WATCH_AHEAD_MS)) return unknown("no-forecast");
  return { ...result, status: "unlikely" };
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
  for (const [hour, rain] of Object.entries(log ?? {})) if (Number(hour) > now - 36 * HOUR) next[hour] = rain;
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
