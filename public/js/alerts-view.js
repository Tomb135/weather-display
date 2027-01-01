// Draws the warnings banner (under the top bar, on both screens) and the window with the full text.

import { h } from './render.js';

const $ = (id) => document.getElementById(id);
const ICON = { warning: '⛔', watch: '⚠️', advisory: '⚠️' };

/** "4:00 PM", or "Sat 4:00 PM" when it isn't today. */
function when(date, timeZone) {
  const show = (options, d = date) => new Intl.DateTimeFormat('en-US', { ...options, timeZone }).format(d);
  const sameDay = show({ dateStyle: 'short' }) === show({ dateStyle: 'short' }, new Date());
  const soon = Math.abs(date - Date.now()) < 6 * 86400000;
  const day = sameDay ? '' : `${show(soon ? { weekday: 'short' } : { month: 'short', day: 'numeric' })} `;
  return day + show({ hour: 'numeric', minute: '2-digit' });
}

function timesText({ starts, ends }, timeZone) {
  const from = starts > new Date() ? `from ${when(starts, timeZone)} ` : '';
  return from + (ends ? `until ${when(ends, timeZone)}` : 'until further notice');
}

const gustText = (mph, unit) => `gusts to ${unit === 'kt' ? `${Math.round(mph / 1.15078)} kt` : `${mph} mph`}`;

/**
 * trouble: '' when the last check worked; otherwise a short text. "Couldn't check" must never look
 * the same as "no warnings".
 */
export function renderAlerts(alerts, { timeZone, windUnit, trouble }) {
  const box = $('alerts');
  // Redrawn every minute: leave it alone if nothing changed, so a tap is never lost.
  const key = JSON.stringify([alerts.map((a) => [a.id, timesText(a, timeZone)]), timeZone, windUnit, trouble]);
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.replaceChildren(
    ...alerts.map((a) => h('button', { class: `alert ${a.level}`, type: 'button', onclick: () => showAlerts([a], timeZone) },
      h('span', { class: 'alert-icon', 'aria-hidden': 'true' }, ICON[a.level]),
      h('strong', {}, a.event),
      a.gustMph ? h('span', { class: 'alert-gust' }, gustText(a.gustMph, windUnit)) : null,
      h('span', { class: 'alert-time' }, timesText(a, timeZone)),
      h('span', { class: 'alert-more', 'aria-hidden': 'true' }, '›'))),
    trouble ? h('p', { class: 'alert-trouble' }, trouble) : '',
  );
  box.hidden = !alerts.length && !trouble;
}

let onShowArea = () => {};

/** Opens the window with the full NWS text of one or more alerts. */
export function showAlerts(alerts, timeZone) {
  const dialog = $('alertDialog');
  $('alertText').replaceChildren(...alerts.map((a) => h('article', { class: `alert-full ${a.level}` },
    h('h2', {}, a.event),
    h('p', { class: 'alert-when' }, timesText(a, timeZone)),
    a.outline || a.zones.length
      ? h('button', { class: 'btn', type: 'button', onclick: () => { dialog.close(); onShowArea(a); } }, '🗺 Show area on map')
      : null,
    ...paragraphs(a.description),
    a.instruction ? h('h3', {}, 'What to do') : null,
    ...paragraphs(a.instruction),
    h('h3', {}, 'Area'),
    h('p', { class: 'small' }, a.area),
    h('p', { class: 'small muted' }, `${a.office}${a.sent ? ` · issued ${when(a.sent, timeZone)}` : ''}`))));
  if (!dialog.open) dialog.showModal();
  $('alertText').scrollTop = 0;
}

/** NWS text comes with line breaks every 70 letters, and headings like "* WHAT...". */
function paragraphs(text) {
  return text.split(/\n\s*\n/).map((part) => part.replace(/\s+/g, ' ').trim()).filter(Boolean).map((part) => {
    const heading = part.match(/^\*? ?([A-Z][A-Z /]{2,30})\.\.\. ?(.*)$/);
    return heading ? h('p', {}, h('strong', {}, heading[1]), ` ${heading[2]}`) : h('p', {}, part);
  });
}

/** showArea(alert) is called for the "Show area on map" button. */
export function initAlertWindow(showArea) {
  onShowArea = showArea;
  const dialog = $('alertDialog');
  $('alertClose').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); }); // a tap outside it
}
