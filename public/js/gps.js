// "My location": where you are, from the best source available.
//
// Sources, best first:
//   1. This device's own location, when it's accurate (phones and the tablet have real GPS).
//   2. The RV's GPS (router or Pi), read by our local server at /api/position.
//      Only exists when the app is served by tools/serve.mjs on the RV network.
//   3. This device's own location even when rough (a laptop guessing from Wi-Fi/internet).
//   4. The last good position remembered from before (the RV may not have moved).
//
// Browsers only allow device location on HTTPS pages or on http://localhost.

const RV_URL = '/api/position';
const RV_EVERY_MS = 60 * 1000;
const GOOD_ACCURACY_M = 500;
const ROUGH_WAIT_MS = 10000;
const LAST_KEY = 'wd.lastFix.v1';
const LAST_MAX_AGE_MS = 7 * 24 * 3600 * 1000;

/**
 * Calls onFix(position) whenever a better or newer position is known, starting right away with the
 * last good one from before, if there is one. onError(text) only if nothing is known at all.
 */
export function watchPosition(onFix, onError) {
  let device = null; // { lat, lon, accuracyM, time, source: 'device' }
  let rv = null; // { ..., source: 'rv', sourceName }
  let deviceError = '';
  let rvTried = false;
  let sent = null;
  const started = Date.now();
  const isGood = (fix) => fix.accuracyM == null || fix.accuracyM <= GOOD_ACCURACY_M;

  const best = () =>
    (device && device.accuracyM <= GOOD_ACCURACY_M && device) || rv || device || null;

  function update() {
    const fix = best();
    // A rough first guess could be miles off. Right after the start, the last good position is the
    // better bet: give the real GPS a few seconds to answer.
    if (fix && !isGood(fix) && sent?.source === 'saved' && Date.now() - started < ROUGH_WAIT_MS) return;
    if (fix) {
      sent = fix;
      if (isGood(fix)) remember(fix);
      onFix(fix);
    } else if (deviceError && rvTried && !sent) {
      onError(deviceError);
    }
  }

  // 4: start with the last good position; the sources below replace it as soon as they answer
  const last = recall();
  if (last) {
    sent = last;
    onFix(last);
  }

  // 1 + 3: the device's own location
  if ('geolocation' in navigator) {
    navigator.geolocation.watchPosition(
      (p) => {
        device = {
          lat: p.coords.latitude,
          lon: p.coords.longitude,
          accuracyM: p.coords.accuracy,
          time: new Date(p.timestamp),
          source: 'device',
        };
        update();
      },
      (err) => {
        deviceError = explain(err);
        update();
      },
      { enableHighAccuracy: true, maximumAge: 60000, timeout: 30000 },
    );
  } else {
    deviceError = 'This browser doesn’t support location.';
  }

  // 2: the RV's GPS through our local server
  async function pollRv() {
    try {
      const res = await fetch(RV_URL, { cache: 'no-store' });
      if (res.ok) {
        const j = await res.json();
        rv = {
          lat: j.lat,
          lon: j.lon,
          accuracyM: j.accuracyM,
          altitudeM: j.altM,
          time: new Date(j.time),
          source: 'rv',
          sourceName: j.source,
        };
      }
    } catch {
      // not served by our local server, or not on the RV network: that's fine
    }
    rvTried = true;
    update();
  }
  pollRv();
  setInterval(pollRv, RV_EVERY_MS);

  setTimeout(update, ROUGH_WAIT_MS); // by now a rough position is better than an old one
}

function remember(fix) {
  try {
    localStorage.setItem(LAST_KEY, JSON.stringify({ lat: fix.lat, lon: fix.lon, time: new Date().toISOString(), from: fix.source }));
  } catch { /* storage blocked: fine */ }
}

function recall() {
  try {
    const v = JSON.parse(localStorage.getItem(LAST_KEY));
    const age = Date.now() - new Date(v.time).getTime();
    if (!Number.isFinite(v.lat) || !(age < LAST_MAX_AGE_MS)) return null;
    return { lat: v.lat, lon: v.lon, accuracyM: null, time: new Date(v.time), source: 'saved' };
  } catch {
    return null;
  }
}

function explain(err) {
  switch (err.code) {
    case 1:
      return 'Location is blocked. Check the browser’s site settings and, on Windows, Settings › Privacy & security › Location (both “Location services” and “Let apps access your location” must be on). Or pick a saved location.';
    case 2:
      return 'This device can’t determine its location right now.';
    case 3:
      return 'Finding your location is taking too long. Still trying…';
    default:
      return 'Location error: ' + err.message;
  }
}
