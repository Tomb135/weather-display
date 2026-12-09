// Airport weather reports (METARs) from the Aviation Weather Center, aviationweather.gov.
//
// Why: NWS only lists stations run by the forecast office that covers a spot, so it can miss a
// much better airport just across the office boundary (Mesquite, NV → St. George, UT, KSGU).
// AWC has every METAR in the country, free and without a key, but it doesn't allow web pages
// to ask it directly (no CORS). So this server asks on the page's behalf.
//
// Later this same job moves to the Cloudflare Worker, so phones and the tablet get it too.

const AWC = 'https://aviationweather.gov/api/data/metar';
const CACHE_MS = 5 * 60 * 1000; // METARs come once an hour (more often in bad weather)
const BOX_LAT = 1.2; // ~80 miles north and south
const BOX_LON = 1.5; // ~80 miles east and west at these latitudes

const cache = new Map(); // "lat,lon" rounded → { data, at }

/** METARs within ~80 miles of a spot, as AWC sends them (JSON). */
export async function getMetarsNear(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    throw new Error('Bad coordinates.');
  }
  const key = `${lat.toFixed(1)},${lon.toFixed(1)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data;

  const bbox = [lat - BOX_LAT, lon - BOX_LON, lat + BOX_LAT, lon + BOX_LON].map((n) => n.toFixed(2)).join(',');
  const res = await fetch(`${AWC}?bbox=${bbox}&format=json`, {
    headers: { 'User-Agent': 'weather-display (personal, non-commercial)' },
  });
  if (res.status === 204) return [];
  if (!res.ok) throw new Error(`Aviation Weather Center answered HTTP ${res.status}.`);
  const data = await res.json();
  cache.set(key, { data, at: Date.now() });
  if (cache.size > 50) cache.delete(cache.keys().next().value); // keep memory small
  return data;
}
