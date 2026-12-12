// The home Tempest station, for the laptop's local server.
//
// The station ID and access token live in .tempest.json, a private file that git ignores and
// the web server never serves. The actual reading and translating is in shared/tempest.js,
// which the Cloudflare Worker uses too.
//
// Tempest sends a new reading every minute; we ask at most once a minute.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchTempest } from '../shared/tempest.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE_MS = 60 * 1000;

let cache = null; // { data, at }

/** Latest Tempest reading, or throws with a plain-English reason. */
export async function getTempest() {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.data;
  const cfg = JSON.parse(await readFile(path.join(root, '.tempest.json'), 'utf8'));
  const data = await fetchTempest(cfg.stationId, cfg.token);
  cache = { data, at: Date.now() };
  return data;
}
