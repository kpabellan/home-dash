// The launch schedule. Everything here is a pure function with no network
// access; launchSource.js fetches the data.
//
// Most planned launches have no real date yet. The source still gives each one
// a timestamp, such as June 30 at 00:00 for "first half of the year", along with
// how precise it is. Only a launch with a real time gets a countdown, and the
// rest are never shown as more certain than they are.

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

// A launch stays on the schedule this long after liftoff, so the result shows.
const KEEP_LAUNCHED_MS = HOUR;
// One whose time has passed with no result by now is gone, or the data is old.
const KEEP_OVERDUE_MS = 6 * HOUR;
// Sites this close together are one place to watch from, like Cape Canaveral
// and the Kennedy Space Center next door.
const SAME_PLACE_KM = 50;
// Distances are to the middle of a large base, so more detail means nothing.
const ROUND_KM = 10;
// Distances to many known places are enough to work out where home is, so
// they're measured from a point rounded to this: about 10 km.
const HOME_DEGREES = 0.1;

const STATUS = {
  1: "go",
  2: "undated",
  3: "success",
  4: "failure",
  5: "hold",
  6: "flying",
  7: "partial",
  8: "unconfirmed",
  9: "flying", // payload deployed, but not declared a success yet
};
const LAUNCHED = new Set(["success", "failure", "partial", "flying"]);
export const hasLaunched = (launch) => LAUNCHED.has(launch.status);

const PRECISION = {
  0: "time",
  1: "time",
  2: "hour",
  3: "morning",
  4: "afternoon",
  5: "day",
  6: "week",
  7: "month",
  8: "q1",
  9: "q2",
  10: "q3",
  11: "q4",
  12: "h1",
  13: "h2",
  14: "year",
  15: "fiscal",
  16: "decade",
};
const DATED = new Set(["time", "hour", "morning", "afternoon", "day"]);
const TIMED = new Set(["time", "hour"]);
const MONTHS = { q1: [0, 2], q2: [3, 5], q3: [6, 8], q4: [9, 11], h1: [0, 5], h2: [6, 11] };

// ---- Reading the source ----------------------------------------------------

const EARTH = 1;
const text = (v) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const coordinate = (v, limit) => (typeof v === "number" && Math.abs(v) <= limit ? v : null);

// Null for anywhere that isn't on Earth: the list includes Moon landing sites.
function parseSite(s) {
  const fullName = text(s?.name);
  if (s?.id == null || !fullName || (s.celestial_body && s.celestial_body.id !== EARTH)) return null;
  const lat = coordinate(s.latitude, 90);
  const lon = coordinate(s.longitude, 180);
  return {
    id: String(s.id),
    name: fullName.split(",")[0],
    fullName,
    // Air and sea launches have no fixed place.
    at: lat == null || lon == null ? null : { lat, lon },
  };
}

// The stream to open: one that's running if any is, then an official one, then
// the launch provider's own when several are called official.
const OFFICIAL = 1;
const UNOFFICIAL = 3; // other coverage; the rest are mostly re-streams
function parseStream(videos, provider) {
  const score = (v) =>
    (v.live === true ? 8 : 0) +
    (v.type?.id === OFFICIAL ? 4 : v.type?.id === UNOFFICIAL ? 2 : 0) +
    (text(v.publisher) === provider ? 1 : 0);
  const [best] = (Array.isArray(videos) ? videos : [])
    .filter((v) => /^https?:\/\//i.test(v?.url))
    .sort((a, b) => score(b) - score(a));
  return best ? { url: best.url, by: text(best.publisher) } : null;
}

function parseLaunch(l) {
  const site = parseSite(l?.pad?.location);
  const net = Date.parse(l?.net);
  if (!l?.id || !site || Number.isNaN(net)) return null;
  // "Falcon 9 Block 5 | USSF-494"
  const [vehicle, payload] = text(l.name).split(" | ");
  const windowEnd = Date.parse(l.window_end);
  const provider = text(l.launch_service_provider?.name);
  return {
    site,
    launch: {
      id: String(l.id),
      site: site.id,
      name: text(l.mission?.name) || payload || vehicle || "Unnamed launch",
      rocket: text(l.rocket?.configuration?.name) || vehicle,
      provider,
      pad: text(l.pad.name),
      slug: /^[\w-]+$/.test(l.slug) ? l.slug : null,
      net,
      windowEnd: windowEnd > net ? windowEnd : null,
      // Anything new or missing counts as the vaguest, never as a real time.
      precision: PRECISION[l.net_precision?.id] ?? "year",
      status: STATUS[l.status?.id] ?? "undated",
      webcast: l.webcast_live === true,
      stream: parseStream(l.vid_urls, provider),
    },
  };
}

export function parseLaunches(body) {
  const found = body.results.map(parseLaunch).filter(Boolean);
  return {
    launches: found.map((f) => f.launch).sort((a, b) => a.net - b.net),
    sites: found.map((f) => f.site),
  };
}

export const parseSites = (body) => body.results.map(parseSite).filter(Boolean);

// ---- Distance --------------------------------------------------------------

const radians = (degrees) => (degrees * Math.PI) / 180;

export function distanceKm(a, b) {
  const h =
    Math.sin(radians(b.lat - a.lat) / 2) ** 2 +
    Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(radians(b.lon - a.lon) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function distanceLabel(km, metric, locale = []) {
  if (km == null) return null;
  if (km < ROUND_KM) return metric ? "under 10 km" : "under 5 mi";
  const value = metric ? km : Math.round(km / 1.609344 / 5) * 5;
  return `${value.toLocaleString(locale)} ${metric ? "km" : "mi"}`;
}

const roundHome = (degrees) => Math.round(degrees / HOME_DEGREES) * HOME_DEGREES;

// What the browser gets: every launch, and every site from nearest to farthest.
// `nearest` holds the closest site with a launch planned, plus any next to it.
// Without a location there are no distances and nothing is nearest.
export function buildSchedule({ launches: all, sites }, location, now) {
  const home = location && { lat: roundHome(location.lat), lon: roundHome(location.lon) };
  // The source keeps a launch for a day after it flew.
  const launches = all.filter((l) => isCurrent(l, now));
  const byId = new Map(sites.map((s) => [s.id, { ...s, exact: home && s.at ? distanceKm(home, s.at) : null }]));
  const planned = new Map();
  for (const l of launches) planned.set(l.site, (planned.get(l.site) ?? 0) + 1);

  const ordered = [...byId.values()].sort(
    (a, b) => (a.exact ?? Infinity) - (b.exact ?? Infinity) || a.fullName.localeCompare(b.fullName),
  );
  const active = ordered.filter((s) => s.exact != null && planned.has(s.id));
  const nearest = active.filter((s) => distanceKm(active[0].at, s.at) <= SAME_PLACE_KM).map((s) => s.id);
  return {
    located: Boolean(home),
    nearest,
    sites: ordered.map(({ id, name, fullName, exact }) => ({
      id,
      name,
      fullName,
      km: exact == null ? null : Math.round(exact / ROUND_KM) * ROUND_KM,
      planned: planned.get(id) ?? 0,
    })),
    launches,
  };
}

// ---- Choosing what a tile shows --------------------------------------------

// Round numbers in both units, since a tile's setting outlives a change of units.
export const RANGES = [
  { value: "within:400", km: 400, metric: "400 km", imperial: "250 mi" },
  { value: "within:800", km: 800, metric: "800 km", imperial: "500 mi" },
  { value: "within:1600", km: 1600, metric: "1,600 km", imperial: "1,000 mi" },
];

// The sites a tile covers. `needsHome` means it can't tell without a location.
export function sitesFor({ located, nearest, sites }, choice = "nearest") {
  if (choice === "any") return { sites };
  if (choice.startsWith("site:")) return { sites: sites.filter((s) => s.id === choice.slice(5)) };
  if (!located) return { sites: [], needsHome: true };
  const range = RANGES.find((r) => r.value === choice);
  if (range) return { sites: sites.filter((s) => s.km != null && s.km <= range.km), range };
  return { sites: sites.filter((s) => nearest.includes(s.id)) };
}

function isCurrent({ precision, status, net }, now) {
  // A vague date has passed only when the source says so and drops it.
  if (precision !== "time" && !LAUNCHED.has(status)) return true;
  return now - net < (LAUNCHED.has(status) ? KEEP_LAUNCHED_MS : KEEP_OVERDUE_MS);
}

export function launchesFor(launches, sites, now, { datedOnly = false } = {}) {
  const ids = new Set(sites.map((s) => s.id));
  return launches.filter(
    (l) => ids.has(l.site) && isCurrent(l, now) && (!datedOnly || DATED.has(l.precision)),
  );
}

// ---- Saying when -----------------------------------------------------------

export const hasDate = (launch) => DATED.has(launch.precision);

// A launch with a real time is shown in the viewer's time zone. Everything else
// is a calendar date at midnight UTC, which would slip to the day before (and
// January to December) if it were converted.
export function whenLabel(launch, now, { hour12 = true, locale = [] } = {}) {
  const { precision } = launch;
  const at = new Date(launch.net);
  const timed = TIMED.has(precision);
  const timeZone = timed ? undefined : "UTC";
  const year = String(timed ? at.getFullYear() : at.getUTCFullYear());
  const otherYear = year === String(now.getFullYear()) ? "" : year;
  const format = (options) => at.toLocaleDateString(locale, { ...options, timeZone });

  if (DATED.has(precision)) {
    // The calendar day to compare with today's, whichever zone it's read in.
    const day = timed
      ? new Date(at.getFullYear(), at.getMonth(), at.getDate())
      : new Date(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const away = Math.round((day - today) / DAY);
    const date =
      away === 0
        ? "Today"
        : away === 1
          ? "Tomorrow"
          : // In December, "Jan 12" can only be the next one.
            format({
              month: "short",
              day: "numeric",
              ...(otherYear && away > 180 ? { year: "numeric" } : { weekday: "short" }),
            });
    const clock = at.toLocaleTimeString(locale, {
      hour: "numeric",
      ...(precision === "time" || !hour12 ? { minute: "2-digit" } : {}),
      hour12,
    });
    const time = { time: clock, hour: `About ${clock}`, morning: "Morning", afternoon: "Afternoon" }[precision];
    return { date, time: time ?? "No time yet" };
  }
  if (precision === "week") {
    const time = otherYear ? `That week, ${otherYear}` : "That week";
    return { date: format({ month: "short", day: "numeric" }), time };
  }
  if (precision === "month") return { date: format({ month: "long" }), time: otherYear };
  if (MONTHS[precision]) {
    const [from, to] = MONTHS[precision].map((month) =>
      new Date(Date.UTC(2000, month, 15)).toLocaleDateString(locale, { month: "short", timeZone: "UTC" }),
    );
    return { date: `${from}–${to}`, time: otherYear };
  }
  if (precision === "decade") return { date: `${year.slice(0, 3)}0s`, time: "" };
  return { date: year, time: precision === "fiscal" ? "Fiscal year" : "" };
}

const two = (n) => String(n).padStart(2, "0");
const count = (n, unit) => `${n} ${unit}${n === 1 ? "" : "s"}`;

// Time left until liftoff, or null when there's no exact time to count to, the
// time has come, or the clock is stopped. `spoken` is for screen readers.
export function countdown({ precision, status, net }, now) {
  const left = net - now;
  if (precision !== "time" || left <= 0 || status === "hold" || LAUNCHED.has(status)) return null;
  const seconds = Math.floor(left / 1000);
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return { text: `${d}d ${h}h`, spoken: `${count(d, "day")} ${count(h, "hour")}` };
  return {
    text: `${two(h)}:${two(m)}:${two(seconds % 60)}`,
    spoken: h > 0 ? `${count(h, "hour")} ${count(m, "minute")}` : count(m, "minute"),
  };
}

// Which of the drawings fits a rocket, going by the source's name for it. The ones
// with boosters strapped to the sides are spelled out, because close relatives fly
// without them: H3-30, Soyuz-5, Long March 12, or an Atlas V or Vulcan with a 0.
// Anything else, or a name that doesn't say, is a plain rocket.
const SHAPES = [
  ["falcon-heavy", /^falcon heavy/],
  ["falcon-9", /^falcon 9/],
  [
    "boosters",
    /^(angara a5|ariane [56]|atlas v [45n][1-5]|gslv|h3-\d[24]|kinetica 2$|long march (2f|3[bc]|5|6a|7|8(?! \(core)|10$)|lvm-?3|pslv-(dl|ql|xl)|soyuz( 2\.1[ab]|$)|space launch system|vulcan vc[246])/,
  ],
  [
    "small",
    /^(astra|ceres-[12]|electron|epsilon|eris|firefly alpha|hanbit|hyperbola-1|kairos|kinetica 1$|kuaizhou|long march (6|11)$|minotaur|mir$|miura|pegasus|sl1$|smart dragon|spectrum|sr75|sslv|vega|vikram|zéphyr)/,
  ],
];
export function rocketShape(name) {
  const key = text(name).toLowerCase();
  return SHAPES.find(([, pattern]) => pattern.test(key))?.[0] ?? "plain";
}

// What the rocket in the tile is doing, or null when there isn't one. It only
// flies once the source says so: the scheduled time passing isn't a liftoff.
const SCENE_MS = 10 * MINUTE;
export function launchStage({ precision, status, net }, now) {
  if (status === "flying") return "flying";
  if (precision !== "time" || status === "hold" || LAUNCHED.has(status)) return null;
  const left = net - now;
  if (Math.abs(left) > SCENE_MS) return null;
  return left > 0 ? "ready" : "due";
}

// "live" while a webcast runs. "soon" when there's a link to open early, from an
// hour before liftoff until there's a result. Otherwise null.
export function webcastStage({ webcast, stream, precision, status, net }, now) {
  if (webcast) return "live";
  const finished = LAUNCHED.has(status) && status !== "flying";
  return stream && precision === "time" && !finished && net - now < HOUR ? "soon" : null;
}

// ---- How often to ask ------------------------------------------------------

// How long a schedule is good for. Shortest right at liftoff, until the source
// says it flew, then the hour around it, when holds and results come in.
export function freshFor(launches, now) {
  const around = (before, after, test = () => true) =>
    launches.some((l) => l.precision === "time" && l.net - now < before && now - l.net < after && test(l));
  if (around(MINUTE, 12 * MINUTE, (l) => !LAUNCHED.has(l.status))) return 2 * MINUTE;
  return around(HOUR, HOUR / 2) ? 10 * MINUTE : 15 * MINUTE;
}
