// Tiny local web server for testing on this computer.
// Run it with:  npm start   (or: node tools/serve.mjs)
// Then open http://localhost:8080 in a browser.
//
// Why a server at all? Browsers only share GPS location with pages served
// over HTTPS or from "localhost". Opening index.html as a plain file won't do.
// This server has no dependencies: it only uses what comes with Node.js.
//
// It also answers one small question the page can't answer itself:
//   GET /api/position  → where is the RV? (from the router's or Pi's GPS, via gpsd)
//   GET /api/tempest   → the home Tempest station's latest reading (token stays here)
//   GET /api/metars?lat=..&lon=..  → airport reports within ~80 mi (aviationweather.gov, or the
//                                    online version if that site turns this computer away)
//   GET /api/pollen?lat=..&lon=..  → juniper pollen forecast (Atmospore; its key stays here)
//   /api/places, /api/unlock, /api/lock  → passed on to the online version (shared saved places)
// A web page can't reach these directly (gpsd isn't on the web; Tempest needs a private token;
// AWC blocks web pages), so this server asks on its behalf.

import http from 'node:http';
import { getPollen } from './pollen.mjs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getRvPosition } from './rv-position.mjs';
import { getTempest } from './tempest.mjs';
import { getMetarsNear } from './metar.mjs';
import { passToOnline } from './online.mjs';

// Only the public/ folder is served: the same files Cloudflare publishes. Server code, notes and
// the private .tempest.json live outside it, so they can never be served by mistake.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const port = Number(process.env.PORT) || 8080;

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

http
  .createServer(async (req, res) => {
    try {
      let urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);

      if (urlPath === '/api/position') {
        const fix = await getRvPosition();
        res.writeHead(fix ? 200 : 503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(fix || { error: 'No GPS fix from the RV router or Pi right now.' }));
        return;
      }

      if (urlPath === '/api/tempest') {
        try {
          const data = await getTempest();
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(data));
        } catch (err) {
          res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ error: err.message }));
        }
        return;
      }

      if (urlPath === '/api/metars') {
        const q = new URL(req.url, 'http://localhost').searchParams;
        try {
          const data = await getMetarsNear(Number(q.get('lat')), Number(q.get('lon')));
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(data));
        } catch {
          // aviationweather.gov often turns this computer away, but not the online version: ask there.
          // (Needs the laptop to be unlocked; if not, the page finds airports through NWS instead.)
          await passToOnline(req, res, `/api/metars?${q}`);
        }
        return;
      }

      if (urlPath === '/api/pollen') {
        const q = new URL(req.url, 'http://localhost').searchParams;
        const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
        try {
          const days = await getPollen(Number(q.get('lat')), Number(q.get('lon')));
          res.writeHead(days ? 200 : 404, headers).end(JSON.stringify(days ? { days } : { error: 'No Atmospore key saved.' }));
        } catch (err) {
          res.writeHead(503, headers).end(JSON.stringify({ error: err.message }));
        }
        return;
      }

      if (['/api/places', '/api/unlock', '/api/lock'].includes(urlPath)) {
        await passToOnline(req, res, urlPath);
        return;
      }

      if (urlPath.endsWith('/')) urlPath += 'index.html';

      // Don't serve hidden files (like the .git folder) or anything outside the project.
      const file = path.join(root, urlPath);
      if (!file.startsWith(root + path.sep) || urlPath.split('/').some((p) => p.startsWith('.'))) {
        res.writeHead(403, { 'Content-Type': 'text/plain' }).end('Forbidden');
        return;
      }

      const data = await readFile(file);
      res.writeHead(200, {
        'Content-Type': types[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-store', // always serve the latest edit
      });
      res.end(data);
    } catch (err) {
      const missing = err.code === 'ENOENT' || err.code === 'EISDIR';
      res.writeHead(missing ? 404 : 500, { 'Content-Type': 'text/plain' }).end(missing ? 'Not found' : 'Server error');
    }
  })
  .listen(port, '127.0.0.1', () => {
    console.log(`Weather Display running at http://localhost:${port}/  (press Ctrl+C to stop)`);
  });
