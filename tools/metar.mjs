// Airport reports (METARs) for the laptop's local server, with a 5-minute cache.
// The fetching itself is in shared/metar.js, which the Cloudflare Worker uses too.

import { fetchMetarsNear } from '../shared/metar.js';

const CACHE_MS = 5 * 60 * 1000; // METARs come once an hour (more often in bad weather)
const PAUSE_MS = 30 * 60 * 1000; // turned away? Don't keep knocking: try again in half an hour
const cache = new Map(); // "lat,lon" rounded → { data, at }
let refusedAt = 0;

/** METARs within ~80 miles of a spot, as AWC sends them (JSON). */
export async function getMetarsNear(lat, lon) {
  const key = `${lat?.toFixed?.(1)},${lon?.toFixed?.(1)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data;
  if (Date.now() - refusedAt < PAUSE_MS) throw new Error('Aviation Weather Center turned this computer away a short while ago.');
  let data;
  try {
    data = await fetchMetarsNear(lat, lon);
  } catch (err) {
    if (/HTTP 4\d\d/.test(err.message)) refusedAt = Date.now();
    throw err;
  }
  cache.set(key, { data, at: Date.now() });
  if (cache.size > 50) cache.delete(cache.keys().next().value); // keep memory small
  return data;
}
