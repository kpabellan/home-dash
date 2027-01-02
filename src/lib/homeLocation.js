// Where home is: the place picked in Settings, sent in the query string, or the
// server's default from .env. Null if neither is set.
export function homeLocation(searchParams) {
  const lat = searchParams.get("lat") || process.env.WEATHER_LATITUDE || process.env.OPENWEATHER_LATITUDE;
  const lon = searchParams.get("lon") || process.env.WEATHER_LONGITUDE || process.env.OPENWEATHER_LONGITUDE;
  if (!lat || !lon || isNaN(Number(lat)) || isNaN(Number(lon))) return null;
  return { lat: Number(lat), lon: Number(lon) };
}
