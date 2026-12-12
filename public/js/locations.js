// Saved locations and which one is selected.
//
// For now these live in the browser's own storage (localStorage) on each device.
// Syncing across devices will need a small backend (planned: a Cloudflare Worker).
// All storage goes through this one file, so switching to sync later only changes this file.

const LIST_KEY = 'wd.locations.v1';
const SELECTION_KEY = 'wd.selection.v1';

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
  return entry;
}

/** Delete a saved location. Returns what's needed to undo it. */
export function deleteLocation(id) {
  const list = listSaved();
  const index = list.findIndex((l) => l.id === id);
  if (index < 0) return null;
  const [removed] = list.splice(index, 1);
  write(LIST_KEY, list);
  return { entry: removed, index };
}

/** Put a deleted location back where it was. */
export function undoDelete({ entry, index }) {
  const list = listSaved();
  if (list.some((l) => l.id === entry.id)) return;
  list.splice(Math.min(index, list.length), 0, entry);
  write(LIST_KEY, list);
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
