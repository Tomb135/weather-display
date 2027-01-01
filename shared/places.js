// The rules for the shared list of saved places. Used by the Worker (worker/index.js).
//
// A device doesn't send its whole list, only what changed:
//   { op: 'put', place: { id, name, detail, lat, lon, savedAt } }   saved (or un-deleted)
//   { op: 'delete', id }                                            deleted
// The server applies the changes to its list and sends the new list back. That way two devices
// can each add a place without one overwriting the other.

export const MAX_PLACES = 200;
const MAX_CHANGES = 500;

/** Applies a device's changes. Returns the new list, oldest first. Bad entries are skipped. */
export function applyChanges(list, changes) {
  if (!Array.isArray(changes) || changes.length > MAX_CHANGES) throw new Error('Bad list of changes.');
  const places = new Map(list.map((p) => [p.id, p]));
  for (const change of changes) {
    if (change?.op === 'delete') {
      places.delete(change.id);
    } else if (change?.op === 'put') {
      const place = clean(change.place);
      // The same spot saved on two devices counts as one place: the first one stays.
      if (place && ![...places.values()].some((p) => p.id !== place.id && sameSpot(p, place))) places.set(place.id, place);
    }
  }
  if (places.size > MAX_PLACES) throw new Error(`The shared list is full (${MAX_PLACES} places).`);
  return [...places.values()].sort((a, b) => a.savedAt.localeCompare(b.savedAt) || a.id.localeCompare(b.id));
}

/** Within about half a kilometer (same rule as findSavedNear in public/js/locations.js). */
const sameSpot = (a, b) => Math.abs(a.lat - b.lat) < 0.005 && Math.abs(a.lon - b.lon) < 0.006;

/** Keeps only the fields we know, at sane sizes. Returns null if the place makes no sense. */
function clean(p) {
  if (!p || typeof p.id !== 'string' || !/^[\w-]{8,64}$/.test(p.id)) return null;
  if (typeof p.name !== 'string' || !p.name.trim()) return null;
  if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon) || Math.abs(p.lat) > 90 || Math.abs(p.lon) > 180) return null;
  const saved = new Date(p.savedAt);
  return {
    id: p.id,
    name: p.name.trim().slice(0, 120),
    detail: typeof p.detail === 'string' ? p.detail.slice(0, 200) : '',
    lat: p.lat,
    lon: p.lon,
    savedAt: Number.isNaN(saved.getTime()) ? '2026-01-01T00:00:00.000Z' : saved.toISOString(),
  };
}
