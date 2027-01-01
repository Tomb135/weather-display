// The Cloudflare Worker: the online version's small server.
//
// Cloudflare serves the app's files (public/) by itself. This code only runs for addresses that
// start with /api/ (see "run_worker_first" in wrangler.jsonc). It does what the laptop's local
// server does, plus a lock, because this one is on the open internet:
//
//   GET  /api/unlock                 → { unlocked: true/false } for this device
//   POST /api/unlock   {passphrase}  → if right, gives this device a key (a cookie) for a year
//   POST /api/lock                   → removes this device's key
//   GET  /api/tempest                → home Tempest reading            (needs the key)
//   GET  /api/metars?lat=..&lon=..   → airport reports within ~80 mi    (needs the key)
//   GET  /api/pollen?lat=..&lon=..   → juniper pollen forecast          (needs the key)
//   GET  /api/places                 → the shared list of saved places  (needs the key)
//   POST /api/places   {changes}     → changes the list, returns it     (needs the key)
//
// Secrets (entered by the owner in the Cloudflare dashboard, never in this code or on GitHub):
//   UNLOCK_PASSPHRASE    the passphrase you type once per device
//   TEMPEST_TOKEN        Tempest access token
//   TEMPEST_STATION_ID   Tempest station number
//   ATMOSPORE_KEY        Atmospore (pollen) key
//
// How the key works: it's "expiry time + signature". The signature is made with the passphrase
// itself, so nobody can make a key without knowing it, and changing the passphrase makes every
// existing key invalid (all devices must unlock again). The cookie is HttpOnly (page scripts
// can't read it), Secure (HTTPS only) and SameSite=Strict (other websites can't use it).

import { fetchTempest } from '../shared/tempest.js';
import { fetchMetarsNear } from '../shared/metar.js';
import { fetchPollen } from '../shared/pollen.js';
import { applyChanges } from '../shared/places.js';

const COOKIE = 'wd_key';
const KEY_DAYS = 365;
const WRONG_DELAY_MS = 2000; // each wrong passphrase waits 2 s: slows down guessing

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      switch (url.pathname) {
        case '/api/unlock':
          // GET: "is this device unlocked?" (the app asks when the menu opens). POST: unlock it.
          if (request.method === 'GET') return json({ unlocked: await hasKey(request, env) });
          return request.method === 'POST' ? unlock(request, env) : json({ error: 'Use GET or POST.' }, 405);
        case '/api/lock':
          return json({ locked: true }, 200, { 'Set-Cookie': cookie('', 0) });
        case '/api/tempest':
          if (!(await hasKey(request, env))) return locked();
          return json(await getTempest(env));
        case '/api/metars':
          if (!(await hasKey(request, env))) return locked();
          return json(await fetchMetarsNear(Number(url.searchParams.get('lat')), Number(url.searchParams.get('lon'))));
        case '/api/pollen':
          if (!(await hasKey(request, env))) return locked();
          if (!env.ATMOSPORE_KEY) return json({ error: 'No Atmospore key saved.' }, 404);
          return json({ days: await fetchPollen(Number(url.searchParams.get('lat')), Number(url.searchParams.get('lon')), env.ATMOSPORE_KEY.trim()) });
        case '/api/places':
          if (!(await hasKey(request, env))) return locked();
          if (!['GET', 'POST'].includes(request.method)) return json({ error: 'Use GET or POST.' }, 405);
          // There's exactly one list, so one storage object, always called 'main'.
          return await env.PLACES.get(env.PLACES.idFromName('main')).fetch(request);
        default:
          return json({ error: 'Not found.' }, 404);
      }
    } catch (err) {
      return json({ error: err.message || 'Server error.' }, 503);
    }
  },
};

// ---------- The lock ----------

async function unlock(request, env) {
  if (!env.UNLOCK_PASSPHRASE) return json({ error: 'The lock isn’t set up yet (no passphrase saved in Cloudflare).' }, 503);
  const body = await request.json().catch(() => ({}));
  const given = typeof body.passphrase === 'string' ? body.passphrase.trim() : '';
  if (!(await sameText(given, env.UNLOCK_PASSPHRASE.trim()))) {
    await new Promise((r) => setTimeout(r, WRONG_DELAY_MS));
    return json({ error: 'Wrong passphrase.' }, 401);
  }
  const expires = Math.floor(Date.now() / 1000) + KEY_DAYS * 86400;
  const key = `v1.${expires}.${await sign(`v1.${expires}`, env.UNLOCK_PASSPHRASE)}`;
  return json({ unlocked: true }, 200, { 'Set-Cookie': cookie(key, KEY_DAYS * 86400) });
}

async function hasKey(request, env) {
  if (!env.UNLOCK_PASSPHRASE) return false;
  const match = (request.headers.get('Cookie') || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  if (!match) return false;
  const [v, expires, sig] = match[1].split('.');
  if (v !== 'v1' || !(Number(expires) > Date.now() / 1000) || !sig) return false;
  return sameText(sig, await sign(`v1.${expires}`, env.UNLOCK_PASSPHRASE));
}

const locked = () => json({ error: 'This device isn’t unlocked.', locked: true }, 401);

function cookie(value, maxAgeSeconds) {
  return `${COOKIE}=${value}; Path=/api; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Strict`;
}

/** HMAC-SHA256 signature of text, as URL-safe base64. */
async function sign(text, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(text)));
  return btoa(String.fromCharCode(...mac)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Compares two strings in constant time, so the answer time gives nothing away. */
async function sameText(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(a)), crypto.subtle.digest('SHA-256', enc.encode(b))]);
  return crypto.subtle.timingSafeEqual(ha, hb);
}

// ---------- Shared saved places ----------

/**
 * Keeps the list of saved places. This is a Cloudflare "Durable Object": a tiny program with its
 * own permanent storage that handles one request at a time, so two devices saving at the same
 * moment can't overwrite each other. Only the code above can reach it, after checking the key.
 */
export class PlacesStore {
  constructor(state) {
    this.storage = state.storage;
  }

  async fetch(request) {
    let list = (await this.storage.get('places')) || [];
    if (request.method === 'POST') {
      const text = await request.text();
      if (text.length > 200_000) return json({ error: 'Too much data.' }, 413);
      // Read the list again: another request may have changed it while this one was arriving.
      list = (await this.storage.get('places')) || [];
      try {
        list = applyChanges(list, JSON.parse(text).changes);
      } catch (err) {
        return json({ error: err.message }, 400);
      }
      await this.storage.put('places', list);
    }
    return json({ places: list });
  }
}

// ---------- Tempest, cached for a minute ----------

let tempestCache = null; // { data, at }: kept while Cloudflare keeps this copy of the Worker warm

async function getTempest(env) {
  if (tempestCache && Date.now() - tempestCache.at < 60_000) return tempestCache.data;
  const data = await fetchTempest(env.TEMPEST_STATION_ID, env.TEMPEST_TOKEN);
  tempestCache = { data, at: Date.now() };
  return data;
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
  });
}
