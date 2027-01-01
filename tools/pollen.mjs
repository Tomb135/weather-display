// Juniper pollen for the laptop's local server. The Atmospore key lives in .atmospore.json, a private
// file that git ignores and the web server never serves. The fetching itself is in shared/pollen.js.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchPollen } from '../shared/pollen.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The forecast, or null when no key has been saved on this computer. */
export async function getPollen(lat, lon) {
  const text = await readFile(path.join(root, '.atmospore.json'), 'utf8').catch(() => null);
  if (!text) return null;
  return fetchPollen(lat, lon, JSON.parse(text.replace(/^\uFEFF/, '')).key.trim());
}
