import { parseAlerts, parseForecast, parseGauge } from "./flood";

const NWS = "https://api.weather.gov";
const ARCHIVE = "https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py";
const TIMEOUT_MS = 20000;
const RETRY_DELAY_MS = 2000;
const GAUGE_HOURS = 40;

// Messages are fixed text, never the underlying error: that can contain the
// request URL, and with it the location.
export class SourceError extends Error {
  constructor(message, status = null, date = null) {
    super(message);
    this.status = status;
    this.date = date;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function request(url, what) {
  try {
    const res = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { "User-Agent": "HomeDash/2.0 (self-hosted dashboard)", Accept: "application/geo+json, text/csv, */*" },
    });
    const date = Date.parse(res.headers.get("date")) || null;
    if (res.ok) return { body: await res.text(), date };
    throw new SourceError(`${what}: HTTP ${res.status}`, res.status, date);
  } catch (e) {
    if (e instanceof SourceError) throw e;
    // A code like ECONNRESET is safe to show; the full message isn't.
    const code = e?.name === "TimeoutError" ? "timed out" : `couldn't connect (${e?.cause?.code ?? e?.name})`;
    throw new SourceError(`${what}: ${code}`);
  }
}

// One retry for a dropped connection or a server error, but not for a refusal
// such as 404 or 429, which asking again won't fix.
async function get(url, what, read) {
  const { body, date } = await request(url, what).catch(async (e) => {
    if (e.status && e.status < 500) throw e;
    await sleep(RETRY_DELAY_MS);
    return request(url, what);
  });
  try {
    return { data: read(body), date };
  } catch {
    throw new SourceError(`${what}: unexpected reply`);
  }
}

const isAirport = (id) => /^[KPT][A-Z]{3}$/.test(id);

// Everything the Weather Service knows about a point that rarely changes:
// its forecast grid, time zone and nearest airport gauge.
export async function findPlace({ lat, lon }, station) {
  const { data: point } = await get(`${NWS}/points/${lat},${lon}`, "Location", (b) => JSON.parse(b).properties).catch(
    (e) => {
      throw e.status === 404 ? new SourceError("Location: not covered by the US National Weather Service", 404) : e;
    },
  );
  if (!point?.forecastGridData || !point.observationStations) throw new SourceError("Location: unexpected reply");

  const { data: stations } = await get(point.observationStations, "Nearby gauges", (b) =>
    JSON.parse(b).features.map(({ properties: p }) => ({
      id: p.stationIdentifier,
      name: p.name,
      meters: p.distance?.value ?? null,
      automated: Boolean(p.dataProviders?.includes("ASOS")),
    })),
  );
  // The list is sorted by distance. Full airport stations (ASOS) always have a
  // rain gauge; smaller ones may not, so they're only a fallback.
  const airports = stations.filter((s) => isAirport(s.id));
  const gauge = station
    ? (stations.find((s) => s.id === station) ?? { id: station, name: null, meters: null })
    : (airports.find((s) => s.automated) ?? airports[0]);
  if (!gauge) throw new SourceError("Nearby gauges: no airport found");

  return {
    gridUrl: point.forecastGridData,
    timeZone: point.timeZone ?? null,
    gauge: { id: gauge.id, name: gauge.name, meters: gauge.meters },
  };
}

const utc = (ms) => `${new Date(ms).toISOString().slice(0, 16)}Z`;

// Asks for special reports (4) as well as routine ones (3): an hourly report
// sent a few minutes early is filed as a special, and would look missing.
export async function fetchGauge(station, now) {
  const params = new URLSearchParams([
    ["station", /^K[A-Z0-9]{3}$/.test(station) ? station.slice(1) : station],
    ["data", "p01i"],
    ["data", "metar"],
    ["sts", utc(now - GAUGE_HOURS * 3600000)],
    ["ets", utc(now + 3600000)],
    ["tz", "UTC"],
    ["format", "onlycomma"],
    ["report_type", "3"],
    ["report_type", "4"],
  ]);
  const { data, date } = await get(`${ARCHIVE}?${params}`, "Rain gauge", parseGauge);
  return { rows: data, serverTime: date };
}

export async function fetchForecast(gridUrl) {
  return (await get(gridUrl, "Forecast", (b) => parseForecast(JSON.parse(b)))).data;
}

export async function fetchAlerts({ lat, lon }, now) {
  return (await get(`${NWS}/alerts/active?point=${lat},${lon}`, "Alerts", (b) => parseAlerts(JSON.parse(b), now))).data;
}
