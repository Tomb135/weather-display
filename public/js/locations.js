// Saved locations and which one is selected.
//
// Every device keeps its own copy in the browser's storage (localStorage), so the list works
// offline. On unlocked devices the copies are kept the same through the online version:
//   - each save or delete is also noted as a "change" that still has to be sent,
//   - syncPlaces() sends those changes and gets the shared list back.
// If sending fails (offline, or not unlocked), the changes simply wait for the next time.

const LIST_KEY = 'wd.locations.v1';
const SELECTION_KEY = 'wd.selection.v1';
const CHANGES_KEY = 'wd.locationChanges.v1'; // not sent yet; missing = this device never joined

// localStorage can be missing or blocked (private windows, some kiosk settings),
// so every read and write is wrapped and falls back gracefully.
function read(key, fallback) {
  try {
    const text = localStorage.getItem(key);
    return text ? JSON.parse(text) : fallback;
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

const isValid = (l) =>
  l && typeof l.id === 'string' && typeof l.name === 'string' && Number.isFinite(l.lat) && Number.isFinite(l.lon);

/** All saved locations, in the order they were saved. */
export function listSaved() {
  const list = read(LIST_KEY, []);
  return Array.isArray(list) ? list.filter(isValid) : [];
}

export function getSaved(id) {
  return listSaved().find((l) => l.id === id) || null;
}

/** A saved location within half a kilometer of this spot, if any. */
export function findSavedNear(lat, lon) {
  const near = (l) => Math.abs(l.lat - lat) < 0.005 && Math.abs(l.lon - lon) < 0.006;
  return listSaved().find(near) || null;
}

/** Save a place. Returns the saved entry (the existing one if it's already saved). */
export function saveLocation({ name, detail = '', lat, lon }) {
  const existing = findSavedNear(lat, lon);
  if (existing) return existing;
  const entry = {
    id: crypto.randomUUID(),
    name,
    detail,
    lat: Number(lat.toFixed(4)),
    lon: Number(lon.toFixed(4)),
    savedAt: new Date().toISOString(),
  };
  const list = listSaved();
  list.push(entry);
  if (!write(LIST_KEY, list)) throw new Error('This browser is blocking storage, so locations can’t be saved.');
  noteChange({ op: 'put', place: entry });
  return entry;
}

/** Delete a saved location. Returns what's needed to undo it. */
export function deleteLocation(id) {
  const list = listSaved();
  const index = list.findIndex((l) => l.id === id);
  if (index < 0) return null;
  const [removed] = list.splice(index, 1);
  write(LIST_KEY, list);
  noteChange({ op: 'delete', id });
  return { entry: removed, index };
}

/** Put a deleted location back where it was. */
export function undoDelete({ entry, index }) {
  const list = listSaved();
  if (list.some((l) => l.id === entry.id)) return;
  list.splice(Math.min(index, list.length), 0, entry);
  write(LIST_KEY, list);
  noteChange({ op: 'put', place: entry });
}

// ---------- Sharing between devices ----------

const changeId = (c) => (c.op === 'put' ? c.place.id : c.id);

/** Changes still to be sent. The first time, that's every place this device already had. */
function pendingChanges() {
  const saved = read(CHANGES_KEY, null);
  return Array.isArray(saved) ? saved : listSaved().map((place) => ({ op: 'put', place }));
}

function noteChange(change) {
  // Only the latest change to a place matters. "n" tells two changes to the same place apart.
  const others = pendingChanges().filter((c) => changeId(c) !== changeId(change));
  write(CHANGES_KEY, [...others, { ...change, n: crypto.randomUUID() }]);
}

let syncing = null;

/**
 * Sends this device's changes and takes over the shared list.
 * Returns 'changed', 'same', 'locked' (not unlocked, or no sharing here) or 'offline'.
 */
export function syncPlaces() {
  syncing ??= runSync().finally(() => { syncing = null; });
  return syncing;
}

async function runSync() {
  const sent = pendingChanges();
  let shared;
  try {
    const res = await fetch('/api/places', sent.length
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ changes: sent }) }
      : { cache: 'no-store' });
    if (res.status === 401 || res.status === 404) return 'locked';
    if (!res.ok) return 'offline';
    shared = (await res.json()).places;
  } catch {
    return 'offline';
  }
  if (!Array.isArray(shared)) return 'offline';

  // Something saved or deleted here while we were waiting isn't in the answer yet: keep it.
  const sentAlready = new Set(sent.map((c) => JSON.stringify(c)));
  const waiting = pendingChanges().filter((c) => !sentAlready.has(JSON.stringify(c)));
  let list = shared.filter(isValid);
  for (const c of waiting) {
    list = list.filter((l) => l.id !== changeId(c));
    if (c.op === 'put') list.push(c.place);
  }
  const before = JSON.stringify(listSaved());
  if (!write(LIST_KEY, list)) return 'offline';
  write(CHANGES_KEY, waiting);
  if (waiting.length) setTimeout(syncPlaces, 1000);
  return JSON.stringify(list) === before ? 'same' : 'changed';
}

/** Selection is { kind: "gps" }, { kind: "home" } or { kind: "saved", id }. */
export function getSelection() {
  const sel = read(SELECTION_KEY, null);
  if (sel?.kind === 'saved' && getSaved(sel.id)) return sel;
  if (sel?.kind === 'home') return sel;
  return { kind: 'gps' };
}

export function setSelection(sel) {
  write(SELECTION_KEY, sel);
}
