import { buildSchedule, freshFor, parseLaunches, parseSites } from "./launches.js";

// Launch Library 2, run by The Space Devs. Free and needs no key, but it allows
// 15 requests an hour from one address. So everything is fetched here once and
// shared by every tile and device, and asked for only while a dashboard is open.
// The location is never sent: this asks for every launch and measures here.
const API = "https://ll.thespacedevs.com/2.3.0";
const TIMEOUT_MS = 20000;

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
// Hourly caps, however many launches are near or requests fail. They leave a few
// for anything else on this network that uses the service.
const LAUNCHES_PER_HOUR = 12;
const SITES_PER_HOUR = 1;
const LAUNCHES_RETRY_MS = 5 * MINUTE;
const SITES_RETRY_MS = HOUR;
// How long to hold up a page for newer data when there's something to show.
const PATIENCE_MS = 2000;
// One failed refresh isn't worth mentioning; data this old is.
const STALE_MS = 45 * MINUTE;
// After "too many requests", when it doesn't say how long to wait.
const THROTTLED_MS = 15 * MINUTE;

const source = (options) => ({ ...options, data: null, at: 0, retryAt: 0, asked: [], failed: false, pending: null });

// Global because the server loads this module more than once.
const sources = (globalThis.__homeDashLaunches ??= {
  launches: source({
    // "detailed" is the only mode with links to the webcasts.
    path: "launches/upcoming/?limit=100&mode=detailed",
    read: parseLaunches,
    maxAge: ({ launches }, now) => freshFor(launches, now),
    retry: LAUNCHES_RETRY_MS,
    perHour: LAUNCHES_PER_HOUR,
  }),
  sites: source({
    path: "locations/?limit=100",
    read: parseSites,
    maxAge: () => 24 * HOUR,
    retry: SITES_RETRY_MS,
    perHour: SITES_PER_HOUR,
  }),
});

async function load(s) {
  let wait = s.retry;
  s.asked.push(Date.now());
  try {
    const res = await fetch(`${API}/${s.path}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { "User-Agent": "HomeDash/2.0 (self-hosted dashboard)", Accept: "application/json" },
    });
    if (res.status === 429) {
      const seconds = Number(res.headers.get("retry-after"));
      wait = seconds > 0 ? Math.min(seconds * 1000, HOUR) : THROTTLED_MS;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    s.data = s.read(await res.json());
    s.at = Date.now();
    s.failed = false;
  } catch {
    s.failed = true;
    s.retryAt = Date.now() + wait;
  }
}

function atMost(ms, promise) {
  let timer;
  const timeout = new Promise((r) => (timer = setTimeout(r, ms)));
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// The newest data there is, or null. Requests that arrive together share one
// fetch, and after a failure the last good data is used until it's time to retry.
async function latest(s, { optional = false } = {}) {
  const now = Date.now();
  const due = !s.data || now - s.at >= s.maxAge(s.data, now);
  s.asked = s.asked.filter((t) => now - t < HOUR);
  if (due && now >= s.retryAt && s.asked.length < s.perHour) {
    s.pending ??= load(s).finally(() => (s.pending = null));
  }
  if (s.pending) await (s.data || optional ? atMost(PATIENCE_MS, s.pending) : s.pending);
  return s.data;
}

// `home` is { lat, lon } or null. Returns null if nothing was ever fetched.
export async function launchSchedule(home) {
  const [upcoming, everySite] = await Promise.all([
    latest(sources.launches),
    latest(sources.sites, { optional: true }),
  ]);
  if (!upcoming) return null;
  // Launches name their own site, so the schedule works without the full list.
  const sites = [...(everySite ?? []), ...upcoming.sites];
  return {
    ...buildSchedule({ launches: upcoming.launches, sites }, home, Date.now()),
    updatedAt: sources.launches.at,
    stale: sources.launches.failed && Date.now() - sources.launches.at > STALE_MS,
  };
}
