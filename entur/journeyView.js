// entur/journeyView.js — trip results under the Find journey card, and the chosen trip on
// the map.
//
// As soon as From and To both hold a valid place (picked from the suggestions, or
// "My location"), the trips leaving now are listed: times, duration, the legs as line
// badges with walking minutes, where and when to board. Tapping a trip draws it on the map
// (each leg in its mode colour, walking dotted, boarding / change stops marked), lowers
// the sheet and fits the trip in view; tapping it again removes it. "Later trips" pages on.
// Changing a field clears the results. Wired by entur/sheetSearch.js (wireJourney).

import { findTrips } from './journey.js';
import { modeColour } from './mapIcons.js';
import { moveSheet } from './sheet.js';

const MID_VH = 52;                       // app.js snap stops: [20, 52, 86]
const SRC = 'rm-journey';
const LAYERS = ['rm-journey-casing', 'rm-journey-walk', 'rm-journey-line', 'rm-journey-pts'];
const IS_MAPLIBRE = typeof window !== 'undefined' && !!window.maplibregl && window.mapboxgl === window.maplibregl;   // test page
const LATE_MS = 120000;                 // boarding time in orange from 2 min late
const FRESH_MS = 60000;                  // same From / To within a minute: keep the results

const ICON_WALK = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M13.5 5.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM9.8 8.9 7 23h2.1l1.8-8 2.1 2v6h2v-7.5l-2.1-2 .6-3A7.3 7.3 0 0 0 19 13v-2a5 5 0 0 1-4.3-2.4l-1-1.6a2 2 0 0 0-1.7-1c-.3 0-.5 0-.8.1L6 8.3V13h2V9.6l1.8-.7"/></svg>`;
const ICON_CHEVRON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" d="m9 6 6 6-6 6"/></svg>`;

const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hhmm = t => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const mins = s => Math.max(1, Math.round(s / 60));
function fmtDuration(s) {
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
}
function fmtIn(t) {
  const m = Math.round((t - Date.now()) / 60000);
  return m <= 0 ? 'now' : m < 60 ? `in ${m} min` : `at ${hhmm(t)}`;
}

/** The phone's position as [lon, lat] (for "My location"). */
function here() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) { reject(new Error('no geolocation')); return; }
    navigator.geolocation.getCurrentPosition(
      p => resolve([p.coords.longitude, p.coords.latitude]),
      reject, { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
  });
}

/** A field → { name, kind, id, lat, lon }, or null when it holds no valid place. */
function fieldPlace(input) {
  if (!input) return null;
  const d = input.dataset;
  if (d.kind === 'here') return { name: 'My location', kind: 'here' };
  if (!d.kind || d.lat == null || d.lon == null) return null;
  return { name: input.value, kind: d.kind, id: d.id, lat: +d.lat, lon: +d.lon };
}
const placeKey = p => (p.kind === 'here' ? 'here' : `${p.kind}|${p.id || ''}|${(+p.lat).toFixed(5)},${(+p.lon).toFixed(5)}`);

function legsHtml(trip) {
  const parts = [];
  trip.legs.forEach((l, i) => {
    if (l.mode === 'foot') {
      // a short walk in the middle of a trip (change on the same platform) is not shown
      if (l.duration < 60 && i > 0 && i < trip.legs.length - 1) return;
      parts.push(`<span class="rm-jr__walk">${ICON_WALK}${mins(l.duration)}</span>`);
    } else {
      parts.push(`<span class="rm-jr__badge" style="background:${modeColour(l.mode)}">${esc(l.code || '?')}</span>`);
    }
  });
  return parts.join(`<span class="rm-jr__sep">${ICON_CHEVRON}</span>`);
}

function rowHtml(trip, i, selected) {
  const first = trip.legs.find(l => l.mode !== 'foot');
  const late = first && first.realtime && first.start - first.aimedStart >= LATE_MS;
  const board = first
    ? `${esc(first.from)}${first.fromQuay ? ` <span class="rm-jr__quay">${esc(first.fromQuay)}</span>` : ''} · ` +
      `<span class="${late ? 'rm-jr__late' : ''}">${fmtIn(first.start)}</span>`
    : 'Walk all the way';
  const notice = trip.legs.some(l => l.notices.length) ? '<span class="rm-jr__notice" title="Disruption">!</span>' : '';
  return `
    <li class="rm-jr__item${selected ? ' is-selected' : ''}" data-i="${i}">
      <div class="rm-jr__top">
        <span class="rm-jr__times">${hhmm(trip.start)} – ${hhmm(trip.end)}</span>
        <span class="rm-jr__dur">${notice}${fmtDuration(trip.duration)}</span>
      </div>
      <div class="rm-jr__legs">${legsHtml(trip)}</div>
      <div class="rm-jr__board">${board}</div>
    </li>`;
}

// ── Map ────────────────────────────────────────────────────────────────────

function tripGeoJson(trip) {
  const features = [];
  trip.legs.forEach((l, i) => {
    features.push({
      type: 'Feature',
      properties: { walk: l.mode === 'foot', colour: l.mode === 'foot' ? '#ffffff' : modeColour(l.mode) },
      geometry: { type: 'LineString', coordinates: l.coords },
    });
    if (l.mode !== 'foot') {
      for (const [pt, end] of [[l.fromPt, false], [l.toPt, true]]) {
        features.push({
          type: 'Feature',
          properties: { point: true, colour: modeColour(l.mode), end },
          geometry: { type: 'Point', coordinates: pt },
        });
      }
    }
    if (i === 0 || i === trip.legs.length - 1) {   // start and destination
      features.push({
        type: 'Feature',
        properties: { point: true, colour: '#ffffff', terminal: true },
        geometry: { type: 'Point', coordinates: i === 0 ? l.fromPt : l.toPt },
      });
    }
  });
  return { type: 'FeatureCollection', features };
}

function ensureLayers(map) {
  if (map.getSource(SRC)) return;
  const lit = IS_MAPLIBRE ? {} : { 'line-emissive-strength': 1 };
  map.addSource(SRC, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  const lines = ['all', ['==', ['geometry-type'], 'LineString']];
  map.addLayer({
    id: 'rm-journey-casing', type: 'line', source: SRC,
    filter: [...lines, ['!', ['get', 'walk']]],
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': '#1b1a21', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 5, 16, 10], ...lit },
  });
  map.addLayer({
    id: 'rm-journey-walk', type: 'line', source: SRC,
    filter: [...lines, ['get', 'walk']],
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: {
      'line-color': '#ffffff', 'line-opacity': 0.9,
      'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2, 16, 4],
      'line-dasharray': [0.1, 2], ...lit,
    },
  });
  map.addLayer({
    id: 'rm-journey-line', type: 'line', source: SRC,
    filter: [...lines, ['!', ['get', 'walk']]],
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': ['get', 'colour'], 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 3, 16, 6], ...lit },
  });
  map.addLayer({
    id: 'rm-journey-pts', type: 'circle', source: SRC,
    filter: ['==', ['geometry-type'], 'Point'],
    paint: {
      'circle-radius': ['case', ['get', 'terminal'], 7, 5],
      'circle-color': ['case', ['get', 'terminal'], ['get', 'colour'], '#ffffff'],
      'circle-stroke-color': ['case', ['get', 'terminal'], '#1b1a21', ['get', 'colour']],
      'circle-stroke-width': ['case', ['get', 'terminal'], 3, 2.5],
      ...(IS_MAPLIBRE ? {} : { 'circle-emissive-strength': 1 }),
    },
  });
}

function drawTrip(map, trip) {
  if (!map) return;
  const run = () => {
    ensureLayers(map);
    map.getSource(SRC).setData(trip ? tripGeoJson(trip) : { type: 'FeatureCollection', features: [] });
    if (!trip) return;
    for (const id of LAYERS) if (map.getLayer(id)) map.moveLayer(id);   // on top of the transit layers
    moveSheet(MID_VH, map);
    let w = 180, s = 90, e = -180, n = -90;
    for (const l of trip.legs) for (const [x, y] of l.coords) {
      if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y;
    }
    // fitBounds' padding replaces the map's own (which keeps things above the sheet), so the
    // part of the map under the sheet goes into the bottom margin
    const cover = Math.max(0, map.getContainer().clientHeight - (MID_VH / 100) * window.innerHeight);
    map.fitBounds([[w, s], [e, n]], { padding: { top: 70, bottom: cover + 40, left: 40, right: 40 }, maxZoom: 16, duration: 700 });
  };
  if (map.isStyleLoaded()) run(); else map.once('idle', run);
}

// ── Wiring ─────────────────────────────────────────────────────────────────

export function wireJourney() {
  const finder = document.getElementById('finder');
  const fromEl = document.getElementById('fromInput');
  const toEl = document.getElementById('toInput');
  if (!finder || !fromEl || !toEl || finder.dataset.rmJourney) return;
  finder.dataset.rmJourney = '1';

  const box = document.createElement('div');
  box.className = 'rm-jr';
  box.hidden = true;
  const sug = finder.nextElementSibling && finder.nextElementSibling.classList.contains('rm-sug') ? finder.nextElementSibling : finder;
  sug.after(box);   // below the suggestions list (only one of the two shows at a time)

  // like the suggestions: the list scrolls by itself, touches do not drag the sheet
  box.addEventListener('touchstart', e => e.stopPropagation(), { passive: true });
  box.addEventListener('touchmove', e => e.stopPropagation(), { passive: true });
  function fit() {
    if (box.hidden) return;
    const vv = window.visualViewport;
    let bottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
    const content = box.closest('.sheet__content');
    if (content) bottom = Math.min(bottom, content.getBoundingClientRect().bottom);
    box.style.maxHeight = Math.max(160, bottom - box.getBoundingClientRect().top - 12) + 'px';
  }
  function fitSoon(ms = 800) {
    const end = performance.now() + ms;
    const step = () => { fit(); if (performance.now() < end && !box.hidden) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }
  if (window.visualViewport) window.visualViewport.addEventListener('resize', () => fitSoon());
  window.addEventListener('resize', () => fitSoon());
  const sheetEl = document.getElementById('travelSheet');
  if (sheetEl) sheetEl.addEventListener('transitionend', () => fitSoon(100));

  let key = '', at = 0, trips = [], cursor = null, sel = -1, ctrl = null, from = null, to = null;
  let onJourneyTab = true;

  const map = () => window.__travelMap;
  const show = html => { box.innerHTML = html; box.hidden = !onJourneyTab; fitSoon(); };

  // A field is being edited: hide the results (kept, in case the same places come back)
  function hide() {
    if (ctrl) ctrl.abort();
    if (sel >= 0) drawTrip(map(), null);
    sel = -1;
    box.hidden = true;
  }

  function clear() {
    if (ctrl) ctrl.abort();
    key = ''; trips = []; cursor = null;
    if (sel >= 0) drawTrip(map(), null);
    sel = -1;
    box.hidden = true; box.innerHTML = '';
  }

  function render() {
    if (!trips.length) { show(`<div class="rm-jr__msg">No trips found</div>`); return; }
    show(`<ul class="rm-jr__list">${trips.map((t, i) => rowHtml(t, i, i === sel)).join('')}</ul>` +
      (cursor ? `<button type="button" class="rm-jr__more">Later trips</button>` : ''));
  }

  async function resolve(p) {
    if (p.kind !== 'here') return p;
    const [lon, lat] = await here();
    return { ...p, lat, lon };
  }

  async function search() {
    const f = fieldPlace(fromEl), t = fieldPlace(toEl);
    if (!f || !t) { hide(); return; }
    const k = placeKey(f) + '>' + placeKey(t);
    if (k === key && trips.length && Date.now() - at < FRESH_MS) { render(); return; }
    clear();
    key = k;
    ctrl = new AbortController();
    const signal = ctrl.signal;
    show(`<div class="rm-jr__msg">Finding trips…</div>`);
    try {
      [from, to] = await Promise.all([resolve(f), resolve(t)]);
    } catch (e) {
      if (key === k) show(`<div class="rm-jr__msg">Can't get your location. Turn on location for this app, or pick a place instead of "My location".</div>`);
      key = '';
      return;
    }
    try {
      const res = await findTrips(from, to, { signal });
      if (key !== k) return;
      trips = res.trips; cursor = res.nextCursor; at = Date.now();
      if (!trips.length && res.error) { show(`<div class="rm-jr__msg">${esc(res.error)}</div>`); return; }
      render();
    } catch (e) {
      if (e.name === 'AbortError' || key !== k) return;
      console.warn('[rmap] trips:', e.message || e);
      show(`<div class="rm-jr__msg">Couldn't get trips. Check the connection and try again.</div>`);
      key = '';
    }
  }

  async function more() {
    if (!cursor || !from || !to) return;
    const k = key, btn = box.querySelector('.rm-jr__more');
    if (btn) { btn.disabled = true; btn.textContent = 'Loading…'; }
    try {
      const res = await findTrips(from, to, { cursor });
      if (key !== k) return;
      const seen = new Set(trips.map(t => t.start + '|' + t.legs.map(l => l.code).join()));
      trips = trips.concat(res.trips.filter(t => !seen.has(t.start + '|' + t.legs.map(l => l.code).join())));
      cursor = res.nextCursor;
      render();
    } catch (e) {
      console.warn('[rmap] trips:', e.message || e);
      if (btn) { btn.disabled = false; btn.textContent = 'Later trips'; }
    }
  }

  box.addEventListener('click', e => {
    if (e.target.closest('.rm-jr__more')) { more(); return; }
    const li = e.target.closest('.rm-jr__item');
    if (!li) return;
    const i = +li.dataset.i;
    sel = sel === i ? -1 : i;   // tap again: off the map
    for (const el of box.querySelectorAll('.rm-jr__item')) el.classList.toggle('is-selected', +el.dataset.i === sel);
    drawTrip(map(), sel >= 0 ? trips[sel] : null);
  });

  // The fields tell when they change (entur/sheetSearch.js); wait for typing to settle
  let t = 0;
  finder.addEventListener('rm-fields', () => { clearTimeout(t); t = setTimeout(search, 120); });

  // Only on the Find journey tab
  finder.addEventListener('click', e => {
    const tab = e.target.closest('.finder__tab');
    if (!tab) return;
    onJourneyTab = tab.dataset.tab === 'journey';
    if (!onJourneyTab) box.hidden = true;
    else if (box.innerHTML) { box.hidden = false; fitSoon(); }
  });

  // The style can be reloaded (layer switch): put the chosen trip back
  const m = map();
  if (m) m.on('style.load', () => { if (sel >= 0 && trips[sel]) { const tr = trips[sel]; const run = () => { ensureLayers(m); m.getSource(SRC).setData(tripGeoJson(tr)); }; m.once('idle', run); } });

  search();
}
