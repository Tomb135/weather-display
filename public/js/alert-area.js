// "Show area on map": shades everywhere one alert applies, until you close it.
//
// Urgent warnings come with their own outline. Watches and advisories only come with a list of NWS
// forecast zones, so the shape of each zone is looked up first. Zones hardly ever change, and the
// browser keeps them for days.

import { getJson } from './nws.js';

const SOURCE = 'alert-area';
const COLOR = { warning: '#b3121f', watch: '#e07400', advisory: '#c79a00' };
export const AREA_LAYER = 'alert-area-fill'; // the lowest of the warning layers: radar and forecast go under it
const zones = new Map(); // zone address → shape
const NOTHING = { type: 'FeatureCollection', features: [] };

async function zoneShape(url) {
  if (!zones.has(url)) zones.set(url, (await getJson(url)).geometry);
  return zones.get(url);
}

/** { shapes, missing }: missing counts zones that couldn't be loaded. */
async function shapesOf(alert) {
  if (alert.outline) return { shapes: [alert.outline], missing: 0 };
  const results = await Promise.allSettled(alert.zones.map(zoneShape));
  const shapes = results.map((r) => r.value).filter(Boolean);
  return { shapes, missing: results.length - shapes.length };
}

/** The corners of the box around all shapes: [[west, south], [east, north]]. */
function boxAround(shapes) {
  const box = [[Infinity, Infinity], [-Infinity, -Infinity]];
  const visit = (c) => {
    if (typeof c[0] !== 'number') { c.forEach(visit); return; }
    for (const i of [0, 1]) {
      box[0][i] = Math.min(box[0][i], c[i]);
      box[1][i] = Math.max(box[1][i], c[i]);
    }
  };
  const add = (shape) => (shape.geometries ? shape.geometries.forEach(add) : visit(shape.coordinates));
  shapes.forEach(add);
  return box;
}

/** onChange({ text, level }) says what to put in the label on the map; null means nothing is shown. */
export function createArea(onChange) {
  let map = null;
  let current = null; // the alert being shown

  const area = {
    addTo(m, beforeId) {
      map = m;
      m.addSource(SOURCE, { type: 'geojson', data: NOTHING });
      m.addLayer({ id: AREA_LAYER, type: 'fill', source: SOURCE, paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.22 } }, beforeId);
      m.addLayer({ id: 'alert-area-line', type: 'line', source: SOURCE, paint: { 'line-color': ['get', 'color'], 'line-width': 1.5 } }, beforeId);
    },

    async show(alert) {
      current = alert;
      map.getSource(SOURCE).setData(NOTHING);
      onChange({ text: `Loading the ${alert.event} area…`, level: alert.level });
      const { shapes, missing } = await shapesOf(alert);
      if (current !== alert) return; // closed, or another one was picked meanwhile
      if (!shapes.length) {
        onChange({ text: `The ${alert.event} area isn’t loading right now`, level: alert.level });
        return;
      }
      map.getSource(SOURCE).setData({
        type: 'FeatureCollection',
        features: shapes.map((geometry) => ({ type: 'Feature', geometry, properties: { color: COLOR[alert.level] } })),
      });
      onChange({ text: `${alert.event} area${missing ? ' (part of it didn’t load)' : ''}`, level: alert.level });
      map.fitBounds(boxAround(shapes), { padding: { top: 60, bottom: 130, left: 30, right: 30 }, maxZoom: 9 });
    },

    close() {
      current = null;
      map?.getSource(SOURCE)?.setData(NOTHING);
      onChange(null);
    },

    /** Call now and then: takes the area away when its alert has ended. */
    tidy() { if (current?.ends && current.ends <= new Date()) area.close(); },
  };
  return area;
}
