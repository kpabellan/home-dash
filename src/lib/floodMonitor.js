import path from "path";
import { randomUUID } from "crypto";
import {
  DEFAULT_FLOOD,
  HISTORY_HOURS,
  HOUR,
  REASONS,
  STATUS_LABELS,
  estimate,
  outlook,
  parseLocation,
  trackStatus,
  updateForecastLog,
} from "./flood";
import { SourceError, fetchAlerts, fetchForecast, fetchGauge, fetchHollow, findPlace } from "./floodSources";
import { readJsonFile, writeJsonFile } from "./jsonFile";
import { ntfyStatus, sendNtfy } from "./ntfy";

// Watches one spot from the server, whether or not a dashboard is open. Every
// device reads the same result, so the sources are asked once per refresh.
//
// Settings, reports, the shape of the land and recent rain live in data/flood.
// The browser is never sent the location: Home Dash has no login, so anyone who
// can open the dashboard can read whatever its API returns.

const REFRESH_MS = 10 * 60 * 1000;
const RETRY_MS = 3 * 60 * 1000;
const PLACE_MAX_AGE_MS = 24 * HOUR;
// The whole record is fetched again daily, to pick up late corrections, or
// hourly for as long as it's incomplete.
const HISTORY_MAX_AGE_MS = 24 * HOUR;
const HISTORY_RETRY_MS = HOUR;
const RECENT_HOURS = 40;
const LAND_RETRY_MS = HOUR;
const ALERTS_MAX_AGE_MS = HOUR;
const CLOCK_TOLERANCE_MS = 5 * 60 * 1000;
const WATER_REPORT_MS = 24 * HOUR;
const MAX_REPORTS = 500;
const MAX_PAST_FLOODS = 50;

const DEFAULT_SETTINGS = {
  location: null,
  // Changes with the location, so reports about another road aren't counted.
  place: undefined,
  name: "",
  station: "",
  flood: DEFAULT_FLOOD,
  pastFloods: [],
};

// FLOOD_DIR overrides where the files live; mount it as a volume in Docker.
const fileFor = (name) =>
  path.join(path.resolve(process.env.FLOOD_DIR || path.join(process.cwd(), "data", "flood")), `${name}.json`);

// Checked by name: the server loads this module more than once, so an error
// thrown by the shared monitor isn't an `instanceof` the route's own copy.
class FloodInputError extends Error {
  name = "FloodInputError";
}

const number = (v, min, max) => {
  const n = typeof v === "string" && !v.trim() ? NaN : Number(v);
  return n >= min && n <= max ? Math.round(n * 100) / 100 : null;
};
const text = (v, max) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

function validLocation(l) {
  return Number.isFinite(l?.lat) && Number.isFinite(l?.lon) && Math.abs(l.lat) <= 90 && Math.abs(l.lon) <= 180;
}

// Checks settings from the form and from disk alike. A bad number must never
// get through: comparing water with NaN is always false, which reads as "safe".
function checkSettings(input, saved = DEFAULT_SETTINGS) {
  const out = { ...saved };
  if (typeof input.place === "string") out.place = input.place;
  if (input.location !== undefined) {
    out.location = typeof input.location === "string" ? parseLocation(input.location) : input.location;
    if (input.location !== null && !validLocation(out.location)) {
      throw new FloodInputError("Enter the location as “latitude, longitude”, for example 40.7128, -74.0060.");
    }
  }
  if (input.name !== undefined) out.name = text(input.name, 80);
  if (input.station !== undefined) {
    out.station = text(input.station, 8).toUpperCase();
    if (out.station && !/^[A-Z0-9]{3,4}$/.test(out.station)) {
      throw new FloodInputError("The gauge is a 3 or 4 letter airport code, or blank for the nearest one.");
    }
  }
  if (input.flood !== undefined) {
    // Either one can be sent alone.
    const wanted = input.flood?.constructor === Object ? { ...saved.flood, ...input.flood } : null;
    const rain = number(wanted?.rain, 0.1, 20);
    const clearDays = number(wanted?.clearDays, 0.25, 7);
    if (rain == null) throw new FloodInputError("The rain that floods the road must be between 0.1 and 20 inches.");
    if (clearDays == null) throw new FloodInputError("The time to clear must be between 0.25 and 7 days.");
    out.flood = { rain, clearDays };
  }
  if (input.pastFloods !== undefined) {
    if (!Array.isArray(input.pastFloods)) throw new FloodInputError("Past floods must be a list.");
    out.pastFloods = input.pastFloods.slice(0, MAX_PAST_FLOODS).map((f) => {
      const label = text(f?.label, 40);
      const rain12 = number(f?.rain12, 0, 40);
      if (!label || rain12 == null) throw new FloodInputError("Each past flood needs a date and its rain in inches.");
      return { id: text(f.id, 40) || randomUUID(), label, rain12 };
    });
  }
  return out;
}

const placeKey = (s) => (s.location ? `${s.location.lat},${s.location.lon}` : null);
const sourceKey = (s) => (s.location ? `${s.location.lat},${s.location.lon}|${s.station}` : null);
const emptyState = (key) => ({
  key,
  place: null,
  gauge: null,
  forecast: null,
  alerts: null,
  forecastLog: {},
  checkedAt: null,
  notice: null,
});

function createFloodMonitor() {
  let settings = DEFAULT_SETTINGS;
  let reports = [];
  let reportsBroken = false;
  let state = emptyState(null);
  // { key, hollow }, where a null hollow means the road isn't in a low spot.
  let land = null;
  let landError = null;
  let landTriedAt = 0;
  let surveying = null;
  let settingsBroken = false;
  let errors = {};
  let clockWrong = false;
  let noticeError = null;
  let loaded = null;
  let attempted = false;
  let clockChecked = false;
  let timer = null;
  let refreshing = null;
  let writes = Promise.resolve();

  // Changes run one at a time, each starting from the last one's result, so two
  // devices can't overwrite each other. Nothing counts until it's on disk.
  const inTurn = (change) => {
    const job = writes.then(change);
    writes = job.catch(() => {});
    return job;
  };
  const save = (name, value) => writeJsonFile(fileFor(name), value);

  const loadReports = async () => {
    reportsBroken = true;
    const saved = await readJsonFile(fileFor("reports"));
    if (saved && !Array.isArray(saved)) throw new Error("Unexpected reports");
    reports = saved ?? [];
    reportsBroken = false;
  };

  const load = () =>
    (loaded ??= (async () => {
      try {
        const saved = await readJsonFile(fileFor("settings"));
        if (saved) settings = checkSettings(saved);
      } catch {
        settingsBroken = true;
        console.error("Flood watch: the saved settings couldn't be read.");
      }
      try {
        await loadReports();
      } catch {
        console.error("Flood watch: the saved reports couldn't be read.");
      }
      // The rest are only caches, so a damaged one is simply fetched again.
      land = await readJsonFile(fileFor("landscape")).catch(() => null);
      const saved = await readJsonFile(fileFor("state")).catch(() => null);
      const key = sourceKey(settings);
      state = saved?.key === key ? { ...emptyState(key), ...saved } : emptyState(key);
    })());

  const reportsHere = () => reports.filter((r) => r.place === settings.place);

  const surveyed = () => land?.key === placeKey(settings);
  const hollow = () => (surveyed() ? land.hollow : null);

  // The land doesn't change, so this is needed once per location. Until it's
  // done, or if it can't be, the estimate uses a typical low spot.
  const survey = () => {
    if (surveyed() || Math.abs(Date.now() - landTriedAt) < LAND_RETRY_MS) return;
    surveying ??= (async () => {
      const key = placeKey(settings);
      landTriedAt = Date.now();
      try {
        const found = { key, hollow: await fetchHollow(settings.location) };
        if (key !== placeKey(settings)) return;
        land = found;
        landError = null;
        await inTurn(() => save("landscape", found));
      } catch (e) {
        if (key !== placeKey(settings)) return;
        landError = e instanceof SourceError ? e.message : "Elevation: something went wrong";
        console.warn(`Flood watch: ${landError}`);
      } finally {
        surveying = null;
        // The location was changed meanwhile, so start on the new one.
        if (settings.location && key !== placeKey(settings)) {
          landTriedAt = 0;
          survey();
        }
      }
    })();
  };

  // Readings saved before a restart are only as fresh as this machine's clock
  // says. Some boards have no clock battery and wake up in the past, so nothing
  // is trusted until the gauge service has confirmed the time.
  const current = (now = Date.now()) => {
    const result = estimate({
      rows: state.gauge?.rows,
      forecast: state.forecast,
      forecastLog: state.forecastLog,
      flood: settings.flood,
      hollow: hollow(),
      seen: reportsHere(),
      now,
      checkedAt: state.checkedAt,
      clockWrong: clockWrong || !clockChecked,
    });
    if (!attempted || !state.checkedAt) result.reason = "checking";
    else if (!clockChecked) result.reason = "unreachable";
    // One of them may say there's water on the road.
    if (reportsBroken && result.status === "unlikely") return { ...result, status: "unknown", reason: "reports" };
    return result;
  };

  const collect = async (key) => {
    const next = { ...state };
    const failed = {};
    const attempt = async (name, fn) => {
      try {
        await fn();
      } catch (e) {
        failed[name] = e instanceof SourceError ? e.message : "Something went wrong";
        return e;
      }
    };
    const now = Date.now();

    if (!next.place || now - next.place.at > PLACE_MAX_AGE_MS) {
      await attempt("place", async () => {
        next.place = { ...(await findPlace(settings.location, settings.station)), at: now };
      });
    }
    let skew = null;
    const compareClock = (date) => date && (skew = Math.abs(date - Date.now()));
    await Promise.all([
      next.place &&
        attempt("gauge", async () => {
          const { id } = next.place.gauge;
          const known = next.gauge?.id === id ? next.gauge : null;
          const age = now - (known?.wholeAt ?? 0);
          const due = age > HISTORY_MAX_AGE_MS || age < 0;
          const whole =
            due &&
            (await fetchGauge(id, now, HISTORY_HOURS + 2).catch((e) => {
              // Too much to ask for? Then the last day or two will do for now.
              if (e.status === 429) throw e;
              return null;
            }));
          const { rows, serverTime } = whole || (await fetchGauge(id, now, RECENT_HOURS));
          compareClock(serverTime);
          const goesBack = whole && rows[0]?.t < now - (HISTORY_HOURS - 12) * HOUR;
          const wholeAt = goesBack ? now : now - HISTORY_MAX_AGE_MS + HISTORY_RETRY_MS;
          // Keep readings the archive has dropped since; newer versions win.
          const kept = known?.rows ?? [];
          const merged = new Map([...kept, ...rows].map((r) => [r.t, r]));
          next.gauge = {
            id,
            at: now,
            wholeAt: due ? wholeAt : known.wholeAt,
            rows: [...merged.values()].filter((r) => r.t > now - (HISTORY_HOURS + 2) * HOUR).sort((a, b) => a.t - b.t),
          };
        }).then((e) => compareClock(e?.date)),
      next.place &&
        attempt("forecast", async () => {
          const forecast = await fetchForecast(next.place.gridUrl);
          next.forecast = { ...forecast, fetchedAt: now };
          next.forecastLog = updateForecastLog(next.forecastLog, forecast.blocks, now);
        }).then((e) => {
          // The Weather Service sometimes redraws its grids.
          if (e?.status === 404) next.place = { ...next.place, at: 0 };
        }),
      attempt("alerts", async () => {
        next.alerts = { items: await fetchAlerts(settings.location, now), at: now };
      }),
    ]);

    // Drop everything if the location or gauge was changed while fetching.
    if (sourceKey(settings) !== key) return false;
    next.checkedAt = Date.now();
    state = next;
    attempted = true;
    if (skew != null) {
      clockChecked = true;
      clockWrong = skew > CLOCK_TOLERANCE_MS;
    }
    const summary = Object.values(failed).join("; ");
    if (summary && summary !== Object.values(errors).join("; ")) console.warn(`Flood watch: ${summary}`);
    errors = failed;
    return true;
  };

  const notify = async () => {
    if (!ntfyStatus().configured) return;
    // `next dev` can share this folder with a running container.
    if (process.env.NODE_ENV !== "production") return;
    const checked = state; // the location may be changed while sending
    const result = current();
    const { memo, send } = trackStatus(checked.notice, result.status, Date.now());
    if (send) {
      noticeError = await sendNtfy({
        title: STATUS_LABELS[result.status],
        message: noticeText(result, checked.place?.timeZone),
        urgent: result.status === "likely",
      });
      // Only a delivered message counts as sent; otherwise try again next time.
      if (!noticeError) memo.sent = result.status;
      else console.warn(`Flood watch: phone alert not sent. ${noticeError}`);
    }
    checked.notice = memo;
  };

  const refresh = () =>
    (refreshing ??= (async () => {
      clearTimeout(timer);
      let ok = true;
      let key = null;
      try {
        await load();
        key = sourceKey(settings);
        if (key) {
          survey();
          ok = (await collect(key)) && !Object.keys(errors).length;
          if (sourceKey(settings) === key) await notify();
          await inTurn(() => save("state", state));
        }
      } catch (e) {
        ok = false;
        console.error(`Flood watch: refresh failed (${e?.code ?? e?.name}).`);
      } finally {
        refreshing = null;
        // Settings saved while this was running still need their first check.
        const outdated = sourceKey(settings) !== key;
        timer = setTimeout(refresh, outdated ? 1000 : ok ? REFRESH_MS : RETRY_MS);
      }
    })());

  // Whole miles, and only to the gauge picked here: exact distances to several
  // gauges would be enough to work out the location.
  const publicGauge = () => {
    const gauge = state.place?.gauge;
    if (!gauge) return null;
    const miles = settings.station || gauge.meters == null ? null : Math.max(1, Math.round(gauge.meters / 1609.34));
    return { id: gauge.id, name: gauge.name, miles };
  };

  // Rough on purpose, for the same reason.
  const publicLand = () => {
    if (!surveyed() || !land.hollow) return null;
    const { acres, roadShare } = land.hollow;
    return { acres: acres < 1 ? 0 : Number(acres.toPrecision(1)), roadPercent: Math.round(roadShare * 20) * 5 };
  };

  const publicSettings = () => ({
    locationSet: Boolean(settings.location),
    name: settings.name,
    station: settings.station,
    flood: settings.flood,
    pastFloods: settings.pastFloods,
    gauge: publicGauge(),
    land: publicLand(),
    surveyed: surveyed(),
    errors: [...Object.values(errors), ...(landError && !surveyed() ? [landError] : [])],
    reports: reports.slice(-20).reverse(),
    ntfy: { ...ntfyStatus(), error: ntfyStatus().error ?? noticeError },
  });

  return {
    start() {
      // Never during `next build`, which also loads server code.
      if (timer || refreshing || process.env.NEXT_PHASE === "phase-production-build") return;
      refresh();
    },

    async snapshot() {
      await load();
      this.start();
      const now = Date.now();
      const base = { configured: Boolean(settings.location) || settingsBroken, name: settings.name, now };
      if (!settings.location) {
        const reason = settingsBroken ? "settings" : "setup";
        return { ...base, status: "unknown", reason, message: REASONS[reason], validFor: REFRESH_MS };
      }
      const result = current(now);
      const { reason } = result;
      const last = reportsHere().at(-1);
      const alertsFresh = state.alerts && now - state.alerts.at < ALERTS_MAX_AGE_MS;
      return {
        ...base,
        ...result,
        message: reason ? REASONS[reason] : null,
        validFor: reason === "checking" ? REFRESH_MS : result.validFor,
        checkedAt: state.checkedAt,
        gauge: state.place?.gauge.id ?? null,
        flood: settings.flood,
        // Null means "couldn't check", which isn't the same as no alerts.
        alerts: alertsFresh ? state.alerts.items.filter((a) => !a.until || a.until > now) : null,
        pastFloods: settings.pastFloods,
        waterReportedAt: last?.kind === "water" && last.at > now - WATER_REPORT_MS ? last.at : null,
      };
    },

    async settings() {
      await load();
      return publicSettings();
    },

    async saveSettings(input) {
      await load();
      return inTurn(async () => {
        const before = sourceKey(settings);
        const { place, ...changes } = input; // set here, not by the form
        const next = checkSettings(changes, settings);
        const moved = JSON.stringify(next.location) !== JSON.stringify(settings.location);
        if (moved) next.place = randomUUID();
        await save("settings", next);
        settings = next;
        settingsBroken = false;
        const key = sourceKey(settings);
        if (key !== before) {
          // Readings from the old spot must never be shown for the new one.
          state = emptyState(key);
          errors = {};
          if (moved) {
            landError = null;
            landTriedAt = 0;
          }
          refresh();
        }
        return publicSettings();
      });
    },

    // Saves what the road is doing next to the rain at that moment.
    async addReport(kind) {
      await load();
      if (kind !== "water" && kind !== "clear") throw new FloodInputError("Unknown report.");
      if (!settings.location) throw new FloodInputError(REASONS.setup);
      const { rain12, level, hoursReported, gaugeAt, status } = current();
      const round = (v) => (v == null ? null : Math.round(v * 100) / 100);
      const report = {
        id: randomUUID(),
        place: settings.place,
        kind,
        at: Date.now(),
        rain12: round(rain12),
        level,
        hoursReported,
        gaugeAt,
        gauge: state.place?.gauge.id ?? null,
        status,
      };
      return inTurn(async () => {
        // Never write over reports that couldn't be read.
        if (reportsBroken) await loadReports();
        const next = [...reports, report].slice(-MAX_REPORTS);
        await save("reports", next);
        reports = next;
        return report;
      });
    },

    async removeReport(id) {
      await load();
      return inTurn(async () => {
        const next = reports.filter((r) => r.id !== id);
        if (next.length === reports.length) return false;
        await save("reports", next);
        reports = next;
        return true;
      });
    },
  };
}

// The road's name is left out: a public ntfy topic can be read by anyone who
// guesses it.
function noticeText(result, timeZone) {
  const time = (hour) =>
    hour.toLocaleString("en-US", {
      weekday: "short",
      hour: "numeric",
      minute: "2-digit",
      timeZone: timeZone ?? undefined,
    });
  const lines = [];
  if (result.reason) lines.push(REASONS[result.reason]);
  if (result.rain12 != null) lines.push(`${result.rain12.toFixed(2)} in of rain in the last 12 hours.`);
  const next = outlook(result, Date.now(), time);
  if (next) lines.push(`${next}.`);
  lines.push("This is an estimate and can't see the road. Never drive through water.");
  return lines.join("\n");
}

// One monitor per server process, even if route bundles load this module twice.
export const floodMonitor = (globalThis.__homeDashFlood ??= createFloodMonitor());
