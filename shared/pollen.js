// Juniper pollen forecast from Atmospore (atmospore.com).
//
// Why through a server: Atmospore needs a private key and doesn't let web pages ask it directly.
// The laptop's local server (tools/pollen.mjs) and the Cloudflare Worker (worker/index.js) both
// use this code.
//
// Atmospore counts juniper under "cypress", the plant family it belongs to. Free plan: 100 requests
// a day, answers may be kept for up to 24 hours, and the app must show a link to atmospore.com.

const API = 'https://pollenapi.com/v1/pollen';
const KEEP_MS = 6 * 3600 * 1000;
const WAIT_MS = 15000;
const cache = new Map(); // spot → { days, at }: several devices asking about one spot cost one request

/** Returns [{ date: '2027-01-01', value: grains per m³, level: 'low'|'moderate'|'high'|'very high' }]. */
export async function fetchPollen(lat, lon, key) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    throw new Error('Bad coordinates.');
  }
  // Their forecast works in squares of about 15 miles, so they don't need to know your exact spot.
  const spot = [lat, lon].map((n) => (Math.round(n * 5) / 5).toFixed(1));
  const hit = cache.get(spot.join());
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.days;

  // Start a day early: in the evening it's already tomorrow in UTC, but not yet here.
  const from = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const res = await fetch(`${API}?lat=${spot[0]}&lon=${spot[1]}&dt=${from}&forecast_days=7&species=cypress`, {
    headers: { 'x-api-key': key },
    signal: AbortSignal.timeout(WAIT_MS),
  });
  if (!res.ok) throw new Error(`Atmospore answered HTTP ${res.status}.`);
  const days = ((await res.json()).data ?? [])
    .filter((d) => Number.isFinite(d.species?.cypress?.value))
    .map((d) => ({ date: d.date, value: d.species.cypress.value, level: d.species.cypress.risk_level }));
  if (!days.length) throw new Error('Atmospore sent no juniper forecast.');
  cache.set(spot.join(), { days, at: Date.now() });
  if (cache.size > 50) cache.delete(cache.keys().next().value); // keep memory small
  return days;
}
