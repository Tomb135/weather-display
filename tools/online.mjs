// Passes a few requests from the laptop's local server on to the online version, so that
// http://localhost:8080 shares the same saved places as the phone and tablets, and gets airport
// reports even when aviationweather.gov turns this computer away.
//
// The online address is private (kept out of GitHub): it's read from .online.json in the project
// folder, which git ignores:   { "url": "https://....workers.dev" }
// Without that file, the local version simply keeps its own list.
//
// The key you get by typing the passphrase is stored by the browser as a cookie, just like on the
// online version. This file only passes it along and never stores it.

import { readFile } from 'node:fs/promises';

const MAX_BODY = 200_000;

async function onlineUrl() {
  if (process.env.WD_ONLINE_URL) return process.env.WD_ONLINE_URL; // for tests
  try {
    return JSON.parse(await readFile(new URL('../.online.json', import.meta.url), 'utf8')).url || null;
  } catch {
    return null;
  }
}

/** Forwards req to the same address online and copies the answer back. */
export async function passToOnline(req, res, urlPath) {
  const send = (status, data) => res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(data));
  const base = await onlineUrl();
  if (!base) return send(404, { error: 'Not connected to the online version.' });

  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > MAX_BODY) return send(413, { error: 'Too much data.' });
  }
  const key = (req.headers.cookie || '').match(/(?:^|;\s*)(wd_key=[^;]+)/)?.[1];
  try {
    const answer = await fetch(new URL(urlPath, base), {
      method: req.method,
      headers: { ...(body && { 'Content-Type': 'application/json' }), ...(key && { Cookie: key }) },
      body: body || undefined,
      signal: AbortSignal.timeout(15000),
    });
    const data = await answer.json();
    const cookies = answer.headers.getSetCookie();
    if (cookies.length) res.setHeader('Set-Cookie', cookies);
    // "local" lets the menu explain that only the places need unlocking here.
    send(answer.status, urlPath === '/api/unlock' ? { ...data, local: true } : data);
  } catch {
    send(503, { error: 'Can’t reach the online version right now.' });
  }
}
