// Run with `npm test`. All launches here are made up; the sites are real places.
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";

// Dates are shown in the viewer's time zone, so pin one that's behind UTC.
process.env.TZ = "America/Los_Angeles";

const {
  buildSchedule,
  countdown,
  distanceKm,
  distanceLabel,
  freshFor,
  launchStage,
  launchesFor,
  parseLaunches,
  parseSites,
  rocketShape,
  sitesFor,
  webcastStage,
  whenLabel,
} = await import("./launches.js");

const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const NOW = new Date("2030-01-05T20:00:00Z"); // noon in Los Angeles

const PLACES = {
  vandenberg: { id: 11, name: "Vandenberg SFB, CA, USA", latitude: 34.75133, longitude: -120.52023 },
  edwards: { id: 162, name: "Edwards Air Force Base", latitude: 34.905556, longitude: -117.883611 },
  cape: { id: 12, name: "Cape Canaveral SFS, FL, USA", latitude: 28.488889, longitude: -80.577778 },
  kennedy: { id: 27, name: "Kennedy Space Center, FL, USA", latitude: 28.524167, longitude: -80.650833 },
  air: { id: 20, name: "Air launch to orbit", latitude: null, longitude: null },
  moon: { id: 172, name: "Taurus–Littrow, Moon", latitude: 20, longitude: 31, celestial_body: { id: 2, name: "Moon" } },
};
const LOS_ANGELES = { lat: 34.0522, lon: -118.2437 };
const ORLANDO = { lat: 28.54, lon: -81.38 };

let ids = 0;
const raw = (place, net, { precision = 1, status = 1, ...extra } = {}) => ({
  id: `launch-${++ids}`,
  slug: `launch-${ids}`,
  name: "Falcon 9 Block 5 | Test Mission",
  net,
  window_start: net,
  window_end: net,
  net_precision: { id: precision },
  status: { id: status },
  launch_service_provider: { name: "SpaceX" },
  rocket: { configuration: { name: "Falcon 9" } },
  mission: { name: "Test Mission" },
  pad: { name: "Pad 1", location: PLACES[place] },
  webcast_live: false,
  ...extra,
});
const parse = (...launches) => parseLaunches({ results: launches });
// The tests expect US English, whatever language this machine uses.
const when = (launch, now, options) => whenLabel(launch, now, { locale: "en-US", ...options });
const one = (...args) => parse(raw(...args)).launches[0];
const schedule = (launches, home, places = Object.values(PLACES)) => {
  const upcoming = parse(...launches);
  const sites = [...parseSites({ results: places }), ...upcoming.sites];
  return buildSchedule({ launches: upcoming.launches, sites }, home, NOW);
};

test("reads a launch and puts them in order", () => {
  const { launches } = parse(
    raw("cape", "2030-02-01T00:00:00Z"),
    raw("vandenberg", "2030-01-08T23:02:00Z", { window_end: "2030-01-09T03:02:00Z", status: 8 }),
  );
  assert.equal(launches[0].site, "11");
  assert.equal(launches[0].name, "Test Mission");
  assert.equal(launches[0].rocket, "Falcon 9");
  assert.equal(launches[0].status, "unconfirmed");
  assert.equal(launches[0].windowEnd, Date.parse("2030-01-09T03:02:00Z"));
  assert.equal(launches[1].windowEnd, null, "a window that ends at liftoff isn't one");
});

test("copes with missing details and skips what it can't place or date", () => {
  const { launches } = parse(
    raw("cape", "2030-01-09T00:00:00Z", { mission: null, rocket: null, launch_service_provider: null, slug: "../x?" }),
    raw("cape", "2030-01-10T00:00:00Z", { net_precision: null, status: { id: 99 } }),
    raw("cape", "not a date"),
    raw("moon", "2030-01-10T00:00:00Z"),
    { ...raw("cape", "2030-01-10T00:00:00Z"), pad: null },
    null,
  );
  assert.equal(launches.length, 2);
  assert.equal(launches[0].name, "Test Mission");
  assert.equal(launches[0].rocket, "Falcon 9 Block 5");
  assert.equal(launches[0].slug, null);
  assert.equal(launches[1].status, "undated");
  assert.equal(countdown(launches[1], NOW), null, "an unknown precision is never counted down to");
  assert.throws(() => parseLaunches({ detail: "Request was throttled." }));
});

test("only places on Earth are sites, and a missing coordinate isn't zero", () => {
  const sites = parseSites({ results: Object.values(PLACES) });
  assert.ok(!sites.some((s) => s.id === "172"));
  assert.equal(sites.find((s) => s.id === "20").at, null);
  assert.equal(sites.find((s) => s.id === "11").name, "Vandenberg SFB");
});

test("measures distance, including across the date line", () => {
  assert.ok(Math.abs(distanceKm(LOS_ANGELES, { lat: 34.75133, lon: -120.52023 }) - 223) < 3);
  assert.ok(distanceKm({ lat: 0, lon: 179.5 }, { lat: 0, lon: -179.5 }) < 112);
  assert.equal(distanceLabel(220, false), "135 mi");
  assert.equal(distanceLabel(1600, true, "en-US"), "1,600 km");
  assert.equal(distanceLabel(0, false), "under 5 mi");
  assert.equal(distanceLabel(null, false), null);
});

test("nearest is the closest site that has a launch planned", () => {
  const s = schedule([raw("vandenberg", "2030-01-08T23:02:00Z"), raw("cape", "2030-01-07T00:00:00Z")], LOS_ANGELES);
  // Edwards is closer but has nothing planned.
  assert.equal(s.sites[0].name, "Edwards Air Force Base");
  assert.deepEqual(s.nearest, ["11"]);
  assert.equal(s.sites.find((x) => x.id === "11").km, 220);
  assert.equal(s.sites.at(-1).name, "Air launch to orbit");
  assert.equal(s.sites.at(-1).km, null);
  assert.equal(s.sites.filter((x) => x.id === "11").length, 1);
});

test("a site whose only launch has flown isn't nearest any more", () => {
  const flown = new Date(NOW - 2 * HOUR).toISOString();
  const s = schedule([raw("edwards", flown, { status: 3 }), raw("vandenberg", "2030-01-08T23:02:00Z")], LOS_ANGELES);
  assert.deepEqual(s.nearest, ["11"]);
  assert.equal(s.sites.find((x) => x.id === "162").planned, 0);
  assert.equal(s.launches.length, 1);
});

test("distances don't give away where home is", () => {
  const launches = [raw("vandenberg", "2030-01-08T23:02:00Z")];
  const distances = (home) => schedule(launches, home).sites.map((s) => s.km);
  // Anywhere in the same 0.1 degree square gets exactly the same answer.
  assert.deepEqual(distances(LOS_ANGELES), distances({ lat: 34.14, lon: -118.16 }));
});

test("neighbouring sites count as one place", () => {
  const s = schedule([raw("kennedy", "2030-01-08T00:00:00Z"), raw("cape", "2030-01-07T00:00:00Z")], ORLANDO);
  assert.deepEqual([...s.nearest].sort(), ["12", "27"]);
  assert.equal(launchesFor(s.launches, sitesFor(s).sites, NOW).length, 2);
});

test("a tile's setting decides which sites it covers", () => {
  const s = schedule([raw("vandenberg", "2030-01-08T23:02:00Z"), raw("air", "2030-01-09T00:00:00Z")], LOS_ANGELES);
  const names = (choice) => sitesFor(s, choice).sites.map((x) => x.name);
  assert.deepEqual(names(undefined), ["Vandenberg SFB"]);
  assert.deepEqual(names("within:400"), ["Edwards Air Force Base", "Vandenberg SFB"]);
  assert.deepEqual(names("site:12"), ["Cape Canaveral SFS"]);
  assert.ok(names("any").includes("Air launch to orbit"));
  assert.deepEqual(names("site:999"), []);
});

test("without a location, only the choices that need one are unavailable", () => {
  const s = schedule([raw("vandenberg", "2030-01-08T23:02:00Z")], null);
  assert.equal(s.located, false);
  assert.deepEqual(s.nearest, []);
  assert.ok(sitesFor(s).needsHome);
  assert.ok(sitesFor(s, "within:400").needsHome);
  assert.equal(launchesFor(s.launches, sitesFor(s, "any").sites, NOW).length, 1);
  assert.equal(launchesFor(s.launches, sitesFor(s, "site:11").sites, NOW).length, 1);
});

test("the full site list is optional", () => {
  const s = schedule([raw("vandenberg", "2030-01-08T23:02:00Z")], LOS_ANGELES, []);
  assert.deepEqual(s.nearest, ["11"]);
});

test("exact times are shown in the viewer's time zone", () => {
  const launch = one("vandenberg", "2030-01-09T02:45:00Z");
  assert.deepEqual(when(launch, NOW), { date: "Tue, Jan 8", time: "6:45 PM" });
  assert.equal(when(launch, NOW, { hour12: false }).time, "18:45");
  assert.equal(when(launch, new Date("2030-01-07T20:00:00Z")).date, "Tomorrow");
  assert.equal(when(launch, new Date("2030-01-09T02:00:00Z")).date, "Today");
});

test("dates without a time never slip a day, month or year", () => {
  const label = (net, precision) => {
    const { date, time } = when(one("cape", net, { precision }), NOW);
    return [date, time].filter(Boolean).join(" / ");
  };
  assert.equal(label("2030-02-15T00:00:00Z", 5), "Fri, Feb 15 / No time yet");
  assert.equal(label("2030-02-01T00:00:00Z", 7), "February");
  assert.equal(label("2031-01-01T00:00:00Z", 7), "January / 2031");
  assert.equal(label("2030-03-31T00:00:00Z", 8), "Jan–Mar");
  assert.equal(label("2031-06-30T00:00:00Z", 12), "Jan–Jun / 2031");
  assert.equal(label("2031-01-01T00:00:00Z", 14), "2031");
  assert.equal(label("2030-06-30T00:00:00Z", 15), "2030 / Fiscal year");
  assert.equal(label("2030-01-16T00:00:00Z", 6), "Jan 16 / That week");
  assert.equal(label("2030-01-16T14:00:00Z", 2), "Wed, Jan 16 / About 6 AM");
  // Still January 5 here, though it's already the 6th in UTC.
  const evening = new Date("2030-01-06T02:00:00Z");
  assert.equal(when(one("cape", "2030-01-06T00:00:00Z", { precision: 5 }), evening).date, "Tomorrow");
});

test("adds the year to a date only when it could mean another one", () => {
  const december = new Date("2029-12-15T20:00:00Z");
  assert.equal(when(one("cape", "2030-02-15T00:00:00Z", { precision: 5 }), december).date, "Fri, Feb 15");
  assert.equal(when(one("cape", "2030-12-20T00:00:00Z", { precision: 5 }), december).date, "Dec 20, 2030");
});

test("counts down only to an exact time that's still ahead", () => {
  const at = (ms, extra) => one("vandenberg", new Date(NOW.getTime() + ms).toISOString(), extra);
  assert.equal(countdown(at(6 * 24 * HOUR + 3 * HOUR), NOW).text, "6d 3h");
  assert.equal(countdown(at(2 * HOUR + 5 * MINUTE + 9000), NOW).text, "02:05:09");
  assert.equal(countdown(at(HOUR + MINUTE), NOW).spoken, "1 hour 1 minute");
  assert.equal(countdown(at(0), NOW), null);
  for (const precision of [2, 5, 7, 12]) assert.equal(countdown(at(HOUR, { precision }), NOW), null);
  for (const status of [3, 4, 5, 6]) assert.equal(countdown(at(HOUR, { status }), NOW), null);
});

test("a launch leaves the schedule once it's over", () => {
  const visible = (ms, extra) => {
    const s = schedule([raw("vandenberg", new Date(NOW.getTime() + ms).toISOString(), extra)], LOS_ANGELES);
    return launchesFor(s.launches, sitesFor(s).sites, NOW, extra).length === 1;
  };
  assert.ok(visible(-30 * MINUTE, { status: 3 }), "the result shows for an hour");
  assert.ok(!visible(-61 * MINUTE, { status: 3 }));
  assert.ok(visible(-2 * HOUR), "no result yet");
  assert.ok(visible(-2 * HOUR, { status: 5 }), "on hold");
  assert.ok(!visible(-7 * HOUR), "the data must be old");
  assert.ok(visible(-5 * 24 * HOUR, { precision: 7 }), "sometime this month");
});

test("each rocket gets the drawing that fits it", () => {
  const shapes = {
    "falcon-9": ["Falcon 9", "Falcon 9 Block 5"],
    "falcon-heavy": ["Falcon Heavy"],
    boosters: [
      "Angara A5/Briz-M",
      "Ariane 62",
      "Atlas V N22",
      "Atlas V 551",
      "GSLV Mk II",
      "H3-24",
      "Kinetica 2",
      "LVM-3 (GSLV Mk III)",
      "Long March 3B/E",
      "Long March 5B",
      "Long March 8A",
      "Long March 10",
      "PSLV-XL",
      "Soyuz 2.1b/Fregat-M",
      "Space Launch System (SLS)",
      "Vulcan VC6L",
    ],
    small: [
      "Ceres-2",
      "Electron",
      "Firefly Alpha Block 2",
      "Hyperbola-1",
      "Long March 6",
      "Minotaur IV",
      "Minotaur-C 3210",
      "Mir",
      "SL1",
      "SR75",
      "Vega-C",
      "Zéphyr",
    ],
    // Relatives of the ones above that fly without boosters or aren't small, and
    // names that are new, unclear or missing.
    plain: [
      "Angara 1.2",
      "Atlas V",
      "Atlas V 401",
      "H3",
      "H3-30",
      "Hyperbola-3",
      "Long March 10A",
      "Long March 12",
      "Long March 3A",
      "Long March 6C",
      "Long March 8 (Core Only)",
      "PSLV",
      "Soyuz-5",
      "Soyuz 2.1v",
      "Vulcan",
      "Vulcan VC0S",
      "New Glenn",
      "Starship",
      "Falcon 10",
      "Something new",
      "",
      null,
    ],
  };
  for (const [shape, names] of Object.entries(shapes)) {
    for (const name of names) assert.equal(rocketShape(name), shape, String(name));
  }
});

test("the rocket flies only once the source says so", () => {
  const stage = (ms, extra) =>
    launchStage(one("vandenberg", new Date(NOW.getTime() + ms).toISOString(), extra), NOW);
  assert.equal(stage(11 * MINUTE), null);
  assert.equal(stage(9 * MINUTE), "ready");
  assert.equal(stage(-MINUTE), "due");
  assert.equal(stage(-11 * MINUTE), null, "the update is late, so stop guessing");
  assert.equal(stage(-3 * MINUTE, { status: 6 }), "flying");
  for (const status of [3, 4, 5]) assert.equal(stage(-MINUTE, { status }), null);
  assert.equal(stage(MINUTE, { precision: 2 }), null, "no exact time");
});

test("opens the best webcast there is", () => {
  const video = (url, type, publisher, live = false) => ({ url, type: { id: type }, publisher, live });
  const stream = (...vid_urls) => one("vandenberg", "2030-01-08T23:02:00Z", { vid_urls }).stream;
  const restream = video("https://youtube.example/restream", 4, "A fan");
  const news = video("https://youtube.example/news", 3, "News");
  const copy = video("https://youtube.example/copy", 1, "A fan");
  const official = video("https://x.example/official", 1, "SpaceX");
  assert.deepEqual(stream(restream, news, copy, official), { url: official.url, by: "SpaceX" });
  assert.equal(stream(restream, news).url, news.url);
  assert.equal(stream({ ...news, live: true }, official).url, news.url, "one that's running beats one that isn't");
  assert.equal(stream(video("javascript:alert(1)", 1, "SpaceX"), restream).url, restream.url);
  assert.equal(stream(video("javascript:alert(1)", 1, "SpaceX"), null), null);
  assert.equal(one("vandenberg", "2030-01-08T23:02:00Z").stream, null);
});

test("offers the webcast from an hour before until there's a result", () => {
  const vid_urls = [{ url: "https://x.example/official", type: { id: 1 }, publisher: "SpaceX" }];
  const stage = (ms, extra) =>
    webcastStage(one("vandenberg", new Date(NOW.getTime() + ms).toISOString(), { vid_urls, ...extra }), NOW);
  assert.equal(stage(61 * MINUTE), null);
  assert.equal(stage(59 * MINUTE), "soon");
  assert.equal(stage(59 * MINUTE, { vid_urls: [] }), null, "nothing to open");
  assert.equal(stage(59 * MINUTE, { precision: 5 }), null);
  assert.equal(stage(10 * MINUTE, { webcast_live: true }), "live");
  assert.equal(stage(10 * MINUTE, { webcast_live: true, vid_urls: [] }), "live", "still worth saying");
  assert.equal(stage(-5 * MINUTE, { status: 6 }), "soon");
  assert.equal(stage(-5 * MINUTE, { status: 3 }), null);
});

test("can leave out launches with no date", () => {
  const s = schedule(
    [raw("cape", "2030-01-08T00:00:00Z", { precision: 5 }), raw("cape", "2030-01-31T00:00:00Z", { precision: 7 })],
    ORLANDO,
  );
  assert.equal(launchesFor(s.launches, sitesFor(s).sites, NOW).length, 2);
  assert.equal(launchesFor(s.launches, sitesFor(s).sites, NOW, { datedOnly: true }).length, 1);
});

// ---- Asking the source -----------------------------------------------------

const reply = (body, init) => new Response(JSON.stringify(body), init);
let calls;
let answer;
let load = 0;

beforeEach(() => {
  calls = [];
  answer = (url) =>
    reply({
      results: url.includes("/locations/") ? Object.values(PLACES) : [raw("vandenberg", "2030-01-08T23:02:00Z")],
    });
  mock.timers.enable({ apis: ["Date"], now: NOW });
  mock.method(globalThis, "fetch", async (url) => {
    calls.push(url);
    return answer(url);
  });
  delete globalThis.__homeDashLaunches;
});
afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
});
const freshSource = async () => (await import(`./launchSource.js?${++load}`)).launchSchedule;
const launchCalls = () => calls.filter((u) => u.includes("/launches/")).length;

test("every tile and device shares one request, and the location isn't in it", async () => {
  const launchSchedule = await freshSource();
  const [a, b] = await Promise.all([launchSchedule(LOS_ANGELES), launchSchedule(ORLANDO)]);
  assert.equal(calls.length, 2);
  assert.ok(!calls.some((u) => /34\.0|34\.1|118\.2|28\.5|81\.[34]/.test(u)));
  assert.equal(a.sites.find((s) => s.id === "11").km, 220);
  assert.ok(b.sites.find((s) => s.id === "11").km > 3000);

  mock.timers.tick(14 * MINUTE);
  await launchSchedule(LOS_ANGELES);
  assert.equal(calls.length, 2);
  mock.timers.tick(2 * MINUTE);
  await launchSchedule(LOS_ANGELES);
  assert.equal(launchCalls(), 2);
  assert.equal(calls.length, 3, "sites are asked for once a day");
});

test("asks more often around a launch", () => {
  const fresh = (ms, extra) => freshFor([one("cape", new Date(NOW.getTime() + ms).toISOString(), extra)], NOW) / MINUTE;
  assert.equal(fresh(61 * MINUTE), 15);
  assert.equal(fresh(59 * MINUTE), 10);
  assert.equal(fresh(30000), 2);
  assert.equal(fresh(-5 * MINUTE), 2, "waiting to hear that it flew");
  assert.equal(fresh(-5 * MINUTE, { status: 6 }), 10);
  assert.equal(fresh(-31 * MINUTE), 15);
  assert.equal(fresh(30000, { precision: 5 }), 15);
});

test("never goes near the hourly limit", async () => {
  const launchSchedule = await freshSource();
  const asked = [];
  const run = async (minutes) => {
    for (let i = 0; i < minutes; i++) {
      calls = [];
      await launchSchedule(LOS_ANGELES);
      calls.forEach(() => asked.push(Date.now()));
      mock.timers.tick(MINUTE);
    }
  };
  // Four launches in a row, none of which is ever reported as flown.
  const times = [20, 32, 45, 58].map((m) => new Date(Date.now() + m * MINUTE).toISOString());
  answer = () => reply({ results: times.map((t) => raw("vandenberg", t)) });
  await run(120);
  answer = () => reply({}, { status: 500 });
  await run(120);
  const busiest = Math.max(...asked.map((t) => asked.filter((u) => u >= t && u < t + HOUR).length));
  assert.ok(busiest >= 12 && busiest <= 13, `${busiest} requests in an hour`);
});

test("doesn't hold up the page for a slow refresh, or for the list of sites", { timeout: 9000 }, async () => {
  const works = answer;
  const hangs = () => new Promise(() => {});
  answer = (url) => (url.includes("/locations/") ? hangs() : works(url));
  const launchSchedule = await freshSource();
  assert.deepEqual((await launchSchedule(LOS_ANGELES)).nearest, ["11"]);
  answer = hangs;
  mock.timers.tick(16 * MINUTE);
  assert.equal((await launchSchedule(LOS_ANGELES)).launches.length, 1);
});

test("keeps the last schedule when the source fails, and says when it's old", async () => {
  const launchSchedule = await freshSource();
  const { updatedAt } = await launchSchedule(LOS_ANGELES);
  answer = () => reply({ detail: "Request was throttled." }, { status: 429, headers: { "Retry-After": "1800" } });
  mock.timers.tick(16 * MINUTE);
  let s = await launchSchedule(LOS_ANGELES);
  assert.equal(s.launches.length, 1);
  assert.equal(s.stale, false);
  mock.timers.tick(29 * MINUTE);
  await launchSchedule(LOS_ANGELES);
  assert.equal(launchCalls(), 2, "waits as long as it was told to");
  mock.timers.tick(2 * MINUTE);
  s = await launchSchedule(LOS_ANGELES);
  assert.equal(launchCalls(), 3);
  assert.equal(s.stale, true);
  assert.equal(s.updatedAt, updatedAt);
});

test("has nothing to show if the source never answered, and recovers", async () => {
  const works = answer;
  answer = () => Promise.reject(new TypeError("fetch failed"));
  const launchSchedule = await freshSource();
  assert.equal(await launchSchedule(LOS_ANGELES), null);
  answer = (url) => (url.includes("/locations/") ? reply({}, { status: 500 }) : works(url));
  mock.timers.tick(5 * MINUTE);
  const s = await launchSchedule(LOS_ANGELES);
  assert.deepEqual(s.nearest, ["11"], "works without the list of sites");
});
