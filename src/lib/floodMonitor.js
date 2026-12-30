import path from "path";
import { randomUUID } from "crypto";
import {
  DEFAULT_LEVELS,
  HOUR,
  REASONS,
  STATUS_LABELS,
  WATCH_SHARE,
  estimate,
  nearestHour,
  parseLocation,
  trackStatus,
  updateForecastLog,
} from "./flood";
import { SourceError, fetchAlerts, fetchForecast, fetchGauge, findPlace } from "./floodSources";
import { readJsonFile, writeJsonFile } from "./jsonFile";
import { ntfyStatus, sendNtfy } from "./ntfy";

// Watches one spot from the server, whether or not a dashboard is open. Every
// device reads the same result, so the sources are asked once per refresh.
//
// Settings, reports and the latest readings live in data/flood. The browser is
// never sent the location: Home Dash has no login, so anyone who can open the
// dashboard can read whatever its API returns.

const REFRESH_MS = 10 * 60 * 1000;
const RETRY_MS = 3 * 60 * 1000;
const PLACE_MAX_AGE_MS = 24 * HOUR;
const ALERTS_MAX_AGE_MS = HOUR;
const CLOCK_TOLERANCE_MS = 5 * 60 * 1000;
const WATER_REPORT_MS = 24 * HOUR;
const MAX_REPORTS = 500;
const MAX_PAST_FLOODS = 50;

const DEFAULT_SETTINGS = {
  location: null,
  movedAt: 0, // when the location was last changed
  name: "",
  station: "",
  levels: DEFAULT_LEVELS,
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

const inches = (v, min, max) => {
  const n = typeof v === "string" && !v.trim() ? NaN : Number(v);
  return n >= min && n <= max ? Math.round(n * 100) / 100 : null;
};
const text = (v, max) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

function validLocation(l) {
  return Number.isFinite(l?.lat) && Number.isFinite(l?.lon) && Math.abs(l.lat) <= 90 && Math.abs(l.lon) <= 180;
}

// Checks settings from the form and from disk alike. A bad level must never
// get through: comparing rain with NaN is always false, which reads as "safe".
function checkSettings(input, saved = DEFAULT_SETTINGS) {
  const out = { ...saved };
  if (Number.isFinite(input.movedAt)) out.movedAt = input.movedAt;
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
  if (input.levels !== undefined) {
    const rain12 = inches(input.levels?.rain12, 0.1, 20);
    const rain3 = inches(input.levels?.rain3, 0.1, 20);
    if (rain12 == null || rain3 == null) throw new FloodInputError("Flood levels must be between 0.1 and 20 inches.");
    if (rain3 > rain12) throw new FloodInputError("The 3-hour level can't be higher than the 12-hour level.");
    out.levels = { rain12, rain3 };
  }
  if (input.pastFloods !== undefined) {
    if (!Array.isArray(input.pastFloods)) throw new FloodInputError("Past floods must be a list.");
    out.pastFloods = input.pastFloods.slice(0, MAX_PAST_FLOODS).map((f) => {
      const label = text(f?.label, 40);
      const rain12 = inches(f?.rain12, 0, 40);
      if (!label || rain12 == null) throw new FloodInputError("Each past flood needs a date and its rain in inches.");
      return { id: text(f.id, 40) || randomUUID(), label, rain12 };
    });
  }
  return out;
}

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
  let state = emptyState(null);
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
        const saved = await readJsonFile(fileFor("reports"));
        if (Array.isArray(saved)) reports = saved;
      } catch {
        console.error("Flood watch: the saved reports couldn't be read.");
      }
      // Only a cache, so a damaged one is simply fetched again.
      const saved = await readJsonFile(fileFor("state")).catch(() => null);
      const key = sourceKey(settings);
      state = saved?.key === key ? { ...emptyState(key), ...saved } : emptyState(key);
    })());

  // Readings saved before a restart are only as fresh as this machine's clock
  // says. Some boards have no clock battery and wake up in the past, so nothing
  // is trusted until the gauge service has confirmed the time.
  const current = (now = Date.now()) => {
    const result = estimate({
      rows: state.gauge?.rows,
      forecast: state.forecast,
      forecastLog: state.forecastLog,
      levels: settings.levels,
      now,
      checkedAt: state.checkedAt,
      clockWrong: clockWrong || !clockChecked,
    });
    if (!attempted || !state.checkedAt) result.reason = "checking";
    else if (!clockChecked) result.reason = "unreachable";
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
          const { rows, serverTime } = await fetchGauge(id, now);
          compareClock(serverTime);
          // Keep readings the archive has dropped since; newer versions win.
          const kept = next.gauge?.id === id ? next.gauge.rows : [];
          const merged = new Map([...kept, ...rows].map((r) => [r.t, r]));
          next.gauge = {
            id,
            at: now,
            rows: [...merged.values()].filter((r) => r.t > now - 48 * HOUR).sort((a, b) => a.t - b.t),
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
        message: noticeText(result, settings.levels, checked.place?.timeZone),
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

  const publicSettings = () => ({
    locationSet: Boolean(settings.location),
    name: settings.name,
    station: settings.station,
    levels: settings.levels,
    pastFloods: settings.pastFloods,
    gauge: publicGauge(),
    errors: Object.values(errors),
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
      const last = reports.at(-1);
      const alertsFresh = state.alerts && now - state.alerts.at < ALERTS_MAX_AGE_MS;
      return {
        ...base,
        ...result,
        message: reason ? REASONS[reason] : null,
        validFor: reason === "checking" ? REFRESH_MS : result.validFor,
        checkedAt: state.checkedAt,
        gauge: state.place?.gauge.id ?? null,
        levels: { ...settings.levels, watchShare: WATCH_SHARE },
        // Null means "couldn't check", which isn't the same as no alerts.
        alerts: alertsFresh ? state.alerts.items.filter((a) => !a.until || a.until > now) : null,
        pastFloods: settings.pastFloods,
        waterReportedAt:
          last?.kind === "water" && last.at > Math.max(settings.movedAt, now - WATER_REPORT_MS) ? last.at : null,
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
        const { movedAt, ...changes } = input; // set here, not by the form
        const next = checkSettings(changes, settings);
        const moved = JSON.stringify(next.location) !== JSON.stringify(settings.location);
        if (moved) next.movedAt = Date.now();
        await save("settings", next);
        settings = next;
        settingsBroken = false;
        const key = sourceKey(settings);
        if (key !== before) {
          // Readings from the old spot must never be shown for the new one.
          state = emptyState(key);
          errors = {};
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
      const { rain12, rain3, hoursReported, gaugeAt, status } = current();
      const round = (v) => (v == null ? null : Math.round(v * 100) / 100);
      const report = {
        id: randomUUID(),
        kind,
        at: Date.now(),
        rain12: round(rain12),
        rain3: round(rain3),
        hoursReported,
        gaugeAt,
        gauge: state.place?.gauge.id ?? null,
        status,
      };
      return inTurn(async () => {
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
function noticeText(result, levels, timeZone) {
  const lines = [];
  if (result.reason) lines.push(REASONS[result.reason]);
  if (result.rain12 != null) {
    lines.push(
      `${result.rain12.toFixed(2)} in of rain in 12 hours (flood level ${levels.rain12.toFixed(2)}), ` +
        `heaviest 3 hours ${result.rain3.toFixed(2)} in.`,
    );
  }
  if (result.reachesAt) {
    const at = nearestHour(result.reachesAt).toLocaleString("en-US", {
      weekday: "short",
      hour: "numeric",
      minute: "2-digit",
      timeZone: timeZone ?? undefined,
    });
    lines.push(`Forecast to reach flood level around ${at}${result.orEarlier ? " or earlier" : ""}.`);
  }
  lines.push("This is an estimate and can't see the road. Never drive through water.");
  return lines.join("\n");
}

// One monitor per server process, even if route bundles load this module twice.
export const floodMonitor = (globalThis.__homeDashFlood ??= createFloodMonitor());
