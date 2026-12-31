import { parseAlerts, parseForecast, parseGauge } from "./flood";
import { findHollow } from "./landscape";

const NWS = "https://api.weather.gov";
const ARCHIVE = "https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py";
const ELEVATION = "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage";
const TIMEOUT_MS = 20000;
const ELEVATION_TIMEOUT_MS = 60000;
const RETRY_DELAY_MS = 2000;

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

async function request(url, what, { binary = false, timeout = TIMEOUT_MS } = {}) {
  try {
    const res = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(timeout),
      headers: { "User-Agent": "HomeDash/2.0 (self-hosted dashboard)", Accept: "application/geo+json, text/csv, */*" },
    });
    const date = Date.parse(res.headers.get("date")) || null;
    if (res.ok) return { body: await (binary ? res.arrayBuffer() : res.text()), date };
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
async function get(url, what, read, options) {
  const { body, date } = await request(url, what, options).catch(async (e) => {
    if (e.status && e.status < 500) throw e;
    await sleep(RETRY_DELAY_MS);
    return request(url, what, options);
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
export async function fetchGauge(station, now, hours) {
  const params = new URLSearchParams([
    ["station", /^K[A-Z0-9]{3}$/.test(station) ? station.slice(1) : station],
    ["data", "p01i"],
    ["data", "metar"],
    ["sts", utc(now - hours * 3600000)],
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

const AREA_DEGREES = 0.03; // about 3 km
const AREA_CELLS = 1000; // about 3 m each

// Measures the low ground around a point from US Geological Survey elevation
// data. Asks for a whole block of the map, lined up to hundredths of a degree,
// so the request doesn't give away the exact spot.
export async function fetchHollow({ lat, lon }) {
  const west = Math.floor(lon * 100) / 100 - 0.01;
  const south = Math.floor(lat * 100) / 100 - 0.01;
  const params = new URLSearchParams({
    bbox: [west, south, west + AREA_DEGREES, south + AREA_DEGREES].map((v) => v.toFixed(2)).join(","),
    bboxSR: "4326",
    imageSR: "4326",
    // Square, like the area. Otherwise the service quietly widens the area to fit.
    size: `${AREA_CELLS},${AREA_CELLS}`,
    format: "bsq",
    pixelType: "F32",
    interpolation: "RSP_BilinearInterpolation",
    f: "image",
  });
  const read = (body) => {
    const count = AREA_CELLS * AREA_CELLS;
    // Little-endian floats, then one bit per cell for whether it's valid.
    if (body.byteLength !== count * 4 + count / 8) throw new Error("Unexpected elevation data");
    const view = new DataView(body);
    const ground = Float32Array.from({ length: count }, (_, i) => {
      const valid = (view.getUint8(count * 4 + (i >> 3)) >> (7 - (i & 7))) & 1;
      const metres = view.getFloat32(i * 4, true);
      return valid && metres > -500 && metres < 9000 ? metres : NaN;
    });
    const degree = 111320 / (AREA_CELLS / AREA_DEGREES);
    return findHollow({
      ground,
      width: AREA_CELLS,
      height: AREA_CELLS,
      cellWidth: degree * Math.cos((lat * Math.PI) / 180),
      cellHeight: degree,
      column: Math.floor(((lon - west) / AREA_DEGREES) * AREA_CELLS),
      row: Math.floor(((south + AREA_DEGREES - lat) / AREA_DEGREES) * AREA_CELLS),
    });
  };
  const options = { binary: true, timeout: ELEVATION_TIMEOUT_MS };
  return (await get(`${ELEVATION}?${params}`, "Elevation", read, options)).data;
}
