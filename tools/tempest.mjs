// Reads the home Tempest station's latest reading from the Tempest (WeatherFlow) cloud.
//
// The station ID and access token live in .tempest.json, a private file that git ignores and
// the web server refuses to serve. The token never leaves this server: the page only ever sees
// the readings, already translated into the same shape our NWS code produces (metric units).
//
// Tempest sends a new reading every minute; we ask at most once a minute.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE_MS = 60 * 1000;

let cache = null; // { data, at }

async function settings() {
  const cfg = JSON.parse(await readFile(path.join(root, '.tempest.json'), 'utf8'));
  if (!cfg.stationId || !cfg.token || cfg.token.startsWith('PASTE')) throw new Error('Tempest settings are incomplete.');
  return cfg;
}

const num = (v) => (Number.isFinite(v) ? v : null);
const msToKmh = (v) => (Number.isFinite(v) ? v * 3.6 : null);

/** Latest Tempest reading, or throws with a plain-English reason. */
export async function getTempest() {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.data;

  const cfg = await settings();
  const res = await fetch(`https://swd.weatherflow.com/swd/rest/observations/station/${cfg.stationId}`, {
    headers: { Authorization: `Bearer ${cfg.token}` },
  });
  if (res.status === 401 || res.status === 403) throw new Error('Tempest refused the access token.');
  if (!res.ok) throw new Error(`Tempest answered HTTP ${res.status}.`);
  const j = await res.json();
  const o = j.obs?.[0];
  if (!o) throw new Error('The Tempest station has no recent reading.');

  const lastStrike = num(o.lightning_strike_last_epoch);
  const data = {
    // Where it is: used only for "N mi DIR of you". The real name (a street) stays out of the page.
    lat: num(j.latitude),
    lon: num(j.longitude),
    elevationM: num(j.elevation),
    time: new Date(o.timestamp * 1000).toISOString(),
    tempC: num(o.air_temperature),
    dewC: num(o.dew_point),
    feelsLikeC: num(o.feels_like),
    humidity: num(o.relative_humidity),
    windKmh: msToKmh(o.wind_avg),
    gustKmh: msToKmh(o.wind_gust),
    windDir: num(o.wind_direction),
    seaLevelMb: num(o.sea_level_pressure),
    pressureTrend: o.pressure_trend || null, // "rising" | "falling" | "steady"
    precip1hMm: num(o.precip_accum_last_1hr),
    precipTodayMm: num(o.precip_accum_local_day),
    precipYesterdayMm: num(o.precip_accum_local_yesterday),
    lightning1h: num(o.lightning_strike_count_last_1hr),
    lightning3h: num(o.lightning_strike_count_last_3hr),
    lastStrikeKm: num(o.lightning_strike_last_distance),
    lastStrikeTime: lastStrike ? new Date(lastStrike * 1000).toISOString() : null,
    uv: num(o.uv),
    solarWm2: num(o.solar_radiation),
  };
  cache = { data, at: Date.now() };
  return data;
}
