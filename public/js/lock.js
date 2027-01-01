// "This device" box in the menu: unlock or lock this device for the private data.
//
// Online, the Cloudflare Worker only hands out Tempest readings, airport reports and the
// shared saved places (later also the RV position) to devices that were unlocked once with the passphrase. The
// Worker then stores a key on the device as a cookie that page scripts can't read, so this file
// never sees or stores the key: it only asks the Worker "am I unlocked?" (GET /api/unlock).
//
// On the laptop's local server, Tempest needs no lock (it only answers this computer). There,
// unlocking is for the shared places and airport reports; those requests are passed on to the online
// version (tools/online.mjs). If that isn't set up or can't be reached, the box stays hidden.

import { h } from './render.js';

const box = () => document.getElementById('lockBox');
let onChange = () => {};
let local = false; // on the laptop's local server?

/** Call once at start-up. changed() runs after unlocking or locking, to reload the data. */
export function initLock(changed) {
  onChange = changed;
}

/** Ask the Worker whether this device is unlocked, then draw the box. Called when the menu opens. */
export async function drawLock() {
  let status;
  try {
    const res = await fetch('/api/unlock', { cache: 'no-store' });
    if (!res.ok) return hide(); // local server without a connection to the online version
    status = await res.json();
    local = Boolean(status.local);
  } catch {
    return hide();
  }
  if (status.unlocked) showUnlocked();
  else showLocked();
}

function hide() {
  box().hidden = true;
  document.getElementById('lockTitle').hidden = true;
}

function show(...children) {
  box().replaceChildren(...children.filter(Boolean)); // (skip the empty error-message slot)
  box().hidden = false;
  document.getElementById('lockTitle').hidden = false;
}

function showUnlocked() {
  show(
    h('p', { class: 'lock-text' }, local
      ? '🔓 Unlocked: shared places and airport reports are on.'
      : '🔓 Unlocked: Tempest, airport reports and shared places are on.'),
    h('button', { class: 'btn', type: 'button', onclick: lock }, 'Lock this device'));
}

function showLocked(message = '') {
  const input = h('input', {
    type: 'password', name: 'passphrase', placeholder: 'Passphrase', required: true,
    autocomplete: 'current-password', 'aria-label': 'Passphrase',
  });
  const button = h('button', { class: 'btn primary', type: 'submit' }, 'Unlock');
  const form = h('form', { class: 'search', onsubmit: (e) => { e.preventDefault(); unlock(input, button); } }, input, button);
  show(
    h('p', { class: 'lock-text' }, local
      ? '🔒 Locked: unlock once to share your saved places with your other devices and get airport reports.'
      : '🔒 Locked: unlock once to get your Tempest, airport reports and shared places on this device.'),
    form,
    message ? h('p', { class: 'lock-error', role: 'alert' }, message) : null);
}

async function unlock(input, button) {
  button.disabled = true;
  button.textContent = 'Checking…';
  try {
    const res = await fetch('/api/unlock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passphrase: input.value }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) return showLocked(j.error || 'Couldn’t unlock right now.');
    showUnlocked();
    onChange();
  } catch {
    showLocked('Can’t reach the server. Check the internet connection.');
  }
}

async function lock() {
  await fetch('/api/lock', { method: 'POST' }).catch(() => {});
  showLocked();
  onChange();
}
