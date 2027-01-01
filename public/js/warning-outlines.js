// The outlines of urgent warnings on the map (tornado, severe thunderstorm, flash flood).
// Tap one to read it.

import { getUrgentWarnings, inEffect, URGENT } from './alerts.js';
import { showAlerts } from './alerts-view.js';

const CHECK_MS = 2 * 60 * 1000;
const SOURCE = 'warnings';
const FILL = 'warnings-fill';

export function createOutlines({ timeZone, onTrouble }) {
  let map = null;
  let list = [];
  let checkedAt = 0;
  let goodAt = 0;
  let at = null; // the time on the slider, when it's in the future

  function draw() {
    // On the forecast side, drop warnings that will be over by then.
    const then = Math.max(at ?? 0, Date.now());
    map?.getSource(SOURCE)?.setData({
      type: 'FeatureCollection',
      features: list.filter((a) => inEffect(a) && (!a.ends || a.ends > then))
        .map((a) => ({ type: 'Feature', geometry: a.outline, properties: { id: a.id, color: URGENT[a.event], rank: -a.rank } })),
    });
  }

  return {
    addTo(m, beforeId) {
      map = m;
      const shape = { source: SOURCE, layout: { 'line-join': 'round', 'line-sort-key': ['get', 'rank'] } };
      m.addSource(SOURCE, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      m.addLayer({ id: FILL, type: 'fill', source: SOURCE, paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.08 } }, beforeId);
      m.addLayer({ ...shape, id: 'warnings-edge', type: 'line', paint: { 'line-color': '#fff', 'line-width': 5, 'line-opacity': 0.85 } }, beforeId);
      m.addLayer({ ...shape, id: 'warnings-line', type: 'line', paint: { 'line-color': ['get', 'color'], 'line-width': 2.5 } }, beforeId);
      m.on('click', FILL, (e) => {
        const ids = new Set(e.features.map((f) => f.properties.id));
        const tapped = list.filter((a) => ids.has(a.id));
        if (tapped.length) showAlerts(tapped, timeZone());
      });
      m.on('mouseenter', FILL, () => { m.getCanvas().style.cursor = 'pointer'; });
      m.on('mouseleave', FILL, () => { m.getCanvas().style.cursor = ''; });
      draw();
    },

    /** Call every minute; asks NWS every other one. */
    async refresh() {
      if (Date.now() - checkedAt < CHECK_MS - 5000) { draw(); return; }
      checkedAt = Date.now();
      try {
        list = await getUrgentWarnings();
        goodAt = Date.now();
        onTrouble(false);
      } catch {
        checkedAt = 0; // again in a minute
        if (Date.now() - goodAt > 2 * CHECK_MS) onTrouble(true);
      }
      draw();
    },

    /** The slider moved. time: UTC ms of a forecast hour, or null for radar. */
    showAt(time) { if (time !== at) { at = time; draw(); } },
  };
}
