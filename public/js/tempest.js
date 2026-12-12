// The home Tempest station, as the page sees it.
//
// The page never talks to Tempest directly: that would need the private token in browser code.
// Instead it asks /api/tempest (the laptop's local server, or online the Cloudflare Worker for
// unlocked devices), which holds the token and passes back only the readings. This returns them in the same shape as nws.getCurrentConditions(), so the
// current-conditions card can show either one.

import { distanceKm, bearingDeg } from './units.js';

export async function getTempestConditions(from) {
  let res;
  try {
    res = await fetch('/api/tempest', { cache: 'no-store' });
  } catch {
    throw new Error('Can’t reach the server for Tempest.');
  }
  const j = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(j.error || 'Tempest is unavailable right now.');
    err.locked = Boolean(j.locked); // online: this device hasn't been unlocked yet
    throw err;
  }

  const time = new Date(j.time);
  const where = j.lat != null && j.lon != null ? { lat: j.lat, lon: j.lon } : from;
  return {
    ...j,
    time,
    lastStrikeTime: j.lastStrikeTime ? new Date(j.lastStrikeTime) : null,
    precise: true, // Tempest reports tenths of a degree
    station: {
      id: 'Tempest',
      name: 'Durango', // the station's real name is a street; keep it off the screen
      state: 'CO',
      type: 'Your home station',
      lat: where.lat,
      lon: where.lon,
      elevationM: j.elevationM,
      distKm: distanceKm(from, where),
      bearingDeg: bearingDeg(from, where),
    },
    text: '',
    icon: null,
    presentWx: [],
    clouds: [],
    visibilityM: null,
    altimeterInHg: j.seaLevelMb != null ? j.seaLevelMb * 0.0295300 : null,
    raw: null,
    // A reading is "old" if the station hasn't reported for 15 minutes (it normally reports every minute).
    stale: Date.now() - time.getTime() > 15 * 60 * 1000,
    source: 'tempest',
  };
}
