// Sunrise and sunset, calculated from latitude, longitude and date. No network needed.
//
// This is the standard "sunrise equation": find when the sun is highest (solar noon), how far
// north or south of the equator it is that day (declination), then how long before and after
// noon it crosses the horizon. Good to about a minute or two for a flat horizon; mountains
// will hide the sun earlier and reveal it later.

const DAY_MS = 86400000;
const J2000 = Date.UTC(2000, 0, 1, 12); // the astronomers' reference date
const rad = (deg) => (deg * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

// The sun counts as "up" when its top edge shows: half its width, plus the bending of light by the air.
const HORIZON_DEG = -0.833;

/**
 * Sunrise and sunset for the calendar day it currently is at that place.
 * Returns { rise: Date, set: Date }, or null where the sun doesn't rise or set that day.
 */
export function sunTimes(lat, lon, timeZone, now = new Date()) {
  // Today's date at the place, which may differ from the date where you are.
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(now);
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  const dayNumber = (Date.UTC(get('year'), get('month') - 1, get('day'), 12) - J2000) / DAY_MS;

  const noonGuess = dayNumber - lon / 360;
  const anomaly = rad(357.5291 + 0.98560028 * noonGuess); // where Earth is on its orbit
  const center = 1.9148 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly) + 0.0003 * Math.sin(3 * anomaly);
  const sunLon = rad(deg(anomaly) + center + 180 + 102.9372);
  const solarNoon = noonGuess + 0.0053 * Math.sin(anomaly) - 0.0069 * Math.sin(2 * sunLon);

  const declination = Math.asin(Math.sin(sunLon) * Math.sin(rad(23.4397)));
  const cosHour =
    (Math.sin(rad(HORIZON_DEG)) - Math.sin(rad(lat)) * Math.sin(declination)) /
    (Math.cos(rad(lat)) * Math.cos(declination));
  if (Math.abs(cosHour) > 1) return null; // polar day or night (northern Alaska)

  const halfDay = deg(Math.acos(cosHour)) / 360;
  return {
    rise: new Date(J2000 + (solarNoon - halfDay) * DAY_MS),
    set: new Date(J2000 + (solarNoon + halfDay) * DAY_MS),
  };
}
