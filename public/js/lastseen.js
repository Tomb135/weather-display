// Remembers the last weather shown on this device, so the app has something to show the moment it
// opens, while fresh data loads. Kept in the browser's storage (localStorage), for one place only:
// the one that was on screen last.
//
// Two time limits:
//   - weather older than 3 hours is never shown, so old wind can't be mistaken for the current wind
//   - the NWS "point" (which forecast area a spot is in) hardly ever changes, so it's reused for a
//     day; that saves one question to NWS at every start

import { distanceKm } from './units.js';

const KEY = 'wd.last.v1';
const WEATHER_MAX_MS = 3 * 3600 * 1000;
const POINT_MAX_MS = 24 * 3600 * 1000;

/** Call after fresh data arrived. Does nothing until both parts are fresh. */
export function rememberWeather({ place, point, obs, grid, taf, forecast, obsAt, forecastAt }) {
  if (!place || !point || !obs || !forecast || !obsAt || !forecastAt) return;
  const { kind, lat, lon, detail } = place;
  try {
    localStorage.setItem(KEY, JSON.stringify({ place: { kind, lat, lon, detail }, point, obs, grid, taf, forecast, obsAt, forecastAt }));
  } catch { /* storage full or blocked: the app just starts the slower way */ }
}

/**
 * What we still know about this place: null, { point }, or { point, obs, grid, taf, forecast, at, detail }.
 * movedKm: how far My location may have moved and still count as the same place.
 */
export function recallWeather(place, movedKm) {
  let last;
  try {
    last = JSON.parse(localStorage.getItem(KEY), reviveDates);
  } catch {
    return null;
  }
  if (!last?.place || !last.point || !last.obs?.station || !last.forecast?.periods) return null;
  if ((place.kind === 'home') !== (last.place.kind === 'home')) return null; // Home shows the Tempest
  const bothGps = place.kind === 'gps' && last.place.kind === 'gps';
  if (!(distanceKm(place, last.place) <= (bothGps ? movedKm : 0.1))) return null;

  const at = Math.min(last.obsAt, last.forecastAt);
  const age = Date.now() - at;
  if (!(age >= 0 && age <= POINT_MAX_MS)) return null;
  if (age > WEATHER_MAX_MS) return { point: last.point };
  const taf = last.taf?.ends > new Date() ? last.taf : null;
  return { point: last.point, obs: last.obs, grid: last.grid, taf, forecast: last.forecast, at: new Date(at), detail: last.place.detail };
}

/** JSON has no dates, only text. Turns "2027-01-01T05:20:00.000Z" back into a real date. */
function reviveDates(key, value) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) ? new Date(value) : value;
}
