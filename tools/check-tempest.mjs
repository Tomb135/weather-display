// Checks that the Tempest settings in .tempest.json work. Never prints the token.
// Run:  node tools/check-tempest.mjs

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(await readFile(path.join(root, '.tempest.json'), 'utf8'));

if (!cfg.token || cfg.token.startsWith('PASTE')) {
  console.log('No token yet: paste the new token into .tempest.json and save it.');
  process.exit(1);
}

const url = `https://swd.weatherflow.com/swd/rest/observations/station/${cfg.stationId}`;
const res = await fetch(url, { headers: { Authorization: `Bearer ${cfg.token}` } });
console.log(`Tempest API answered HTTP ${res.status}`);
if (!res.ok) {
  console.log(res.status === 401 || res.status === 403 ? 'The token was refused. Check it was pasted completely.' : await res.text());
  process.exit(1);
}
const j = await res.json();
const o = j.obs?.[0];
console.log(`Station: ${j.station_name} (${j.station_id})`);
if (o) {
  const f = (c) => (c == null ? '—' : `${Math.round((c * 9) / 5 + 32)}°F`);
  console.log(`Latest reading ${new Date(o.timestamp * 1000).toLocaleString()}: ${f(o.air_temperature)}, dew point ${f(o.dew_point)}, humidity ${o.relative_humidity}%, wind ${o.wind_avg} m/s gusting ${o.wind_gust}`);
}
