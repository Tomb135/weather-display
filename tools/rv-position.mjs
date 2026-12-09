// Reads the RV's position from gpsd, the standard Linux GPS service, over the RV network.
//
// The GL-X3000 router runs gpsd on port 2947 (see docs/spitz-gps-setup.md); the ADS-B Pi
// can too. We try each host in order and use the first one with a 2D or 3D fix.
// Hosts can be changed without editing code:  $env:GPSD_HOSTS = '192.168.8.1,192.168.8.50'
//
// gpsd speaks a simple text protocol: send ?WATCH={"enable":true,"json":true}
// and it answers with one JSON message per line. "TPV" messages carry the position.

import net from 'node:net';

const HOSTS = (process.env.GPSD_HOSTS || '192.168.8.1,192.168.8.50')
  .split(',')
  .map((h) => h.trim())
  .filter(Boolean);
const LABELS = { '192.168.8.1': 'RV router GPS', '192.168.8.50': 'RV Pi GPS' };
const WAIT_MS = 8000; // a running gpsd answers within a second or two
const CACHE_MS = 30000; // the RV doesn't move fast while parked; don't ask more often than this

/** Ask one gpsd host for a fix. Resolves with a position, or rejects after WAIT_MS. */
function readGpsd(host) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(2947, host);
    let buffer = '';
    const finish = (err, fix) => {
      clearTimeout(timer);
      socket.destroy();
      err ? reject(err) : resolve(fix);
    };
    const timer = setTimeout(() => finish(new Error(`${host}: no fix within ${WAIT_MS / 1000} s`)), WAIT_MS);

    socket.on('connect', () => socket.write('?WATCH={"enable":true,"json":true}\n'));
    socket.on('error', (err) => finish(new Error(`${host}: ${err.message}`)));
    socket.on('data', (chunk) => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        // mode: 1 = no fix yet, 2 = 2D fix, 3 = 3D fix (with altitude)
        if (msg.class === 'TPV' && msg.mode >= 2 && Number.isFinite(msg.lat) && Number.isFinite(msg.lon)) {
          finish(null, {
            lat: msg.lat,
            lon: msg.lon,
            altM: msg.altMSL ?? msg.alt ?? null,
            accuracyM: Number.isFinite(msg.epx) && Number.isFinite(msg.epy) ? Math.max(msg.epx, msg.epy) : null,
            time: msg.time || new Date().toISOString(),
            source: LABELS[host] || `GPS at ${host}`,
          });
        }
      }
    });
  });
}

let cache = null; // { fix, at }
let inFlight = null; // share one lookup between requests that arrive together

/** The RV's current position, or null if no host has a fix. */
export async function getRvPosition() {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.fix;
  if (!inFlight) {
    inFlight = (async () => {
      for (const host of HOSTS) {
        try {
          const fix = await readGpsd(host);
          cache = { fix, at: Date.now() };
          return fix;
        } catch {
          // this host is off or has no fix: try the next one
        }
      }
      return null;
    })().finally(() => { inFlight = null; });
  }
  return inFlight;
}
