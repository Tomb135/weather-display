// Unit conversions and number formatting.
// NWS observations arrive in metric (°C, km/h, meters, pascals); we show US/aviation units.

export const cToF = (c) => (c * 9) / 5 + 32;
export const kmhToMph = (kmh) => kmh / 1.609344;
export const kmhToKt = (kmh) => kmh / 1.852;
export const mToFt = (m) => m * 3.28084;
export const mToMiles = (m) => m / 1609.344;
export const paToInHg = (pa) => pa / 3386.389;
export const mmToIn = (mm) => mm / 25.4;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** °C → "57°" (Fahrenheit, rounded). Returns "—" when there is no value. */
export function fmtTempF(c) {
  return isNum(c) ? `${Math.round(cToF(c))}°` : '—';
}

/** km/h → "12 mph" or "10 kt". */
export function fmtSpeed(kmh, unit) {
  if (!isNum(kmh)) return '—';
  const v = unit === 'kt' ? kmhToKt(kmh) : kmhToMph(kmh);
  return `${Math.round(v)} ${unit}`;
}

const POINTS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];

/** 230 → "SW" */
export function compass(deg) {
  if (!isNum(deg)) return '';
  return POINTS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
}

/** 12500 → "12,500" */
export const fmtInt = (n) => Math.round(n).toLocaleString('en-US');

/** Great-circle distance in km between {lat, lon} points (haversine formula). */
export function distanceKm(a, b) {
  const R = 6371;
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export const kmToMiles = (km) => km / 1.609344;

/** Initial true bearing (0–360°) from point a to point b. */
export function bearingDeg(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const dLon = rad(b.lon - a.lon);
  const y = Math.sin(dLon) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(dLon);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

const POINTS_8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

/** 290 → "W" (8 points: plenty for "the station is 16 mi to the W"). */
export function compass8(deg) {
  return POINTS_8[Math.round(deg / 45) % 8];
}
