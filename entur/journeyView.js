// entur/journeyView.js — Find journey: time and filter buttons under the fields, walk and
// bike cards, the trip results, and the chosen trip on the map.
//
// As soon as From and To both hold a valid place (picked from the suggestions, or
// "My location"), the trips are listed:
//   - "Departure: Now" opens a time choice (departure or arrival, date and time);
//     "Filter" chooses the modes (metro, tram, bus, train, boat);
//   - two cards first: walking all the way, and cycling (at 18 km/h, see journey.js);
//   - then the trips: times (and the planned ones when they moved), the legs as chips
//     (grey walking minutes, line in its mode colour), duration;
//   - tapping a trip or a card draws it on the map (each leg in its mode colour, walking
//     dotted, boarding / change stops marked) above the sheet; tapping it again removes it;
//   - "Later trips" pages on.
// Changing a field hides the results. Wired by entur/sheetSearch.js (wireJourney).

import { findTrips, BIKE_SPEED } from './journey.js';
import { modeColour, modeGlyphUrl } from './mapIcons.js';
import { moveSheet } from './sheet.js';

const MID_VH = 52;                       // app.js snap stops: [20, 52, 86]
const SRC = 'rm-journey';
const LAYERS = ['rm-journey-casing', 'rm-journey-walk', 'rm-journey-line', 'rm-journey-pts'];
const IS_MAPLIBRE = typeof window !== 'undefined' && !!window.maplibregl && window.mapboxgl === window.maplibregl;   // test page
const FRESH_MS = 60000;                  // same search within a minute: keep the results
const SHOW_WALK_MAX = 2 * 3600;          // walk card only up to 2 h
const BIKE_COLOUR = '#8db4fc';
const FILTER_MODES = [['metro', 'Metro'], ['tram', 'Tram'], ['bus', 'Bus'], ['rail', 'Train'], ['water', 'Boat']];

const svg = (d, extra = '') => `<svg viewBox="0 0 24 24" aria-hidden="true" ${extra}>${d}</svg>`;
const ICON_WALK = svg('<path fill="currentColor" d="M13.5 5.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM9.8 8.9 7 23h2.1l1.8-8 2.1 2v6h2v-7.5l-2.1-2 .6-3A7.3 7.3 0 0 0 19 13v-2a5 5 0 0 1-4.3-2.4l-1-1.6a2 2 0 0 0-1.7-1c-.3 0-.5 0-.8.1L6 8.3V13h2V9.6l1.8-.7"/>');
const ICON_BIKE = svg('<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="5.5" cy="16.5" r="3.5"/><circle cx="18.5" cy="16.5" r="3.5"/><path d="M5.5 16.5 9 9h6l3.5 7.5M9 9l3 7.5h1.5M15 9l-1.2-3H11"/></g>');
const ICON_ARROW = svg('<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M5 12h14m-5-5 5 5-5 5"/>');
const ICON_CLOCK = svg('<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></g>');
const ICON_FILTER = svg('<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></g>');

const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hhmm = t => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const mins = s => Math.max(1, Math.round(s / 60));
const legColour = m => (m === 'foot' ? '#ffffff' : m === 'bicycle' ? BIKE_COLOUR : modeColour(m));
function fmtDuration(s) {
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}
/** "22:30", "Tomorrow 22:30", "Mon 8 Dec 22:30" */
function fmtWhen(t) {
  const d = new Date(t), now = new Date();
  const day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(now)) / 86400000);
  if (diff === 0) return hhmm(t);
  if (diff === 1) return `Tomorrow ${hhmm(t)}`;
  return `${d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })} ${hhmm(t)}`;
}
/** Date → the value of an <input type="datetime-local"> (local time) */
function toLocalInput(t) {
  const d = new Date(t), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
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
const walkOnly = t => t.legs.every(l => l.mode === 'foot');

// ── Rows ───────────────────────────────────────────────────────────────────

function chipsHtml(trip) {
  const parts = [];
  trip.legs.forEach((l, i) => {
    if (l.mode === 'foot') {
      // a short walk in the middle of a trip (change on the same platform) is not shown
      if (l.duration < 60 && i > 0 && i < trip.legs.length - 1) return;
      parts.push(`<span class="rm-chip rm-chip--walk">${ICON_WALK}<sup>${mins(l.duration)}</sup></span>`);
    } else {
      parts.push(`<span class="rm-chip" style="background:${modeColour(l.mode)}">` +
        `<img src="${modeGlyphUrl(l.mode, 40)}" alt="">${esc(l.code || '')}</span>`);
    }
  });
  return parts.join('');
}

function rowHtml(trip, i, selected) {
  const moved = Math.abs(trip.start - trip.aimedStart) >= 60000 || Math.abs(trip.end - trip.aimedEnd) >= 60000;
  const notice = trip.legs.some(l => l.notices.length) ? '<span class="rm-jr__notice" title="Disruption">!</span>' : '';
  return `
    <li class="rm-jr__item${selected ? ' is-selected' : ''}" data-i="${i}">
      <div class="rm-jr__main">
        <div class="rm-jr__times">${hhmm(trip.start)}–${hhmm(trip.end)}</div>
        ${moved ? `<div class="rm-jr__planned">Planned ${hhmm(trip.aimedStart)}–${hhmm(trip.aimedEnd)}</div>` : ''}
        <div class="rm-jr__legs">${chipsHtml(trip)}</div>
      </div>
      <div class="rm-jr__dur">${notice}${fmtDuration(trip.duration)}${ICON_ARROW}</div>
    </li>`;
}

function cardHtml(kind, trip, selected) {
  const icon = kind === 'walk' ? ICON_WALK : ICON_BIKE;
  const secs = kind === 'bike' ? trip.bikeSecs : trip.duration;
  return `<button type="button" class="rm-jcard rm-jcard--${kind}${selected ? ' is-selected' : ''}" data-card="${kind}"
      aria-label="${kind === 'walk' ? 'Walk' : 'Cycle'} ${fmtDuration(secs)}">
    <span class="rm-jcard__icon">${icon}</span>
    <span class="rm-jcard__name">${kind === 'walk' ? 'Walk' : 'Cycle'}</span>
    <span class="rm-jcard__dur">${fmtDuration(secs)}${ICON_ARROW}</span>
  </button>`;
}

// ── Map ────────────────────────────────────────────────────────────────────

function tripGeoJson(trip) {
  const features = [];
  trip.legs.forEach((l, i) => {
    features.push({
      type: 'Feature',
      properties: { walk: l.mode === 'foot', colour: legColour(l.mode) },
      geometry: { type: 'LineString', coordinates: l.coords },
    });
    if (l.mode !== 'foot' && l.mode !== 'bicycle') {
      // stops passed on the way (small), then where you get on and off (bigger)
      for (const pt of l.stops || []) {
        features.push({
          type: 'Feature',
          properties: { point: true, colour: modeColour(l.mode), kind: 'stop' },
          geometry: { type: 'Point', coordinates: pt },
        });
      }
      for (const pt of [l.fromPt, l.toPt]) {
        features.push({
          type: 'Feature',
          properties: { point: true, colour: modeColour(l.mode), kind: 'board' },
          geometry: { type: 'Point', coordinates: pt },
        });
      }
    }
    // start and destination (a one-leg trip — walk or bike — has both)
    const ends = [i === 0 && l.fromPt, i === trip.legs.length - 1 && l.toPt].filter(Boolean);
    for (const pt of ends) {
      features.push({
        type: 'Feature',
        properties: { point: true, colour: '#ffffff', kind: 'terminal' },
        geometry: { type: 'Point', coordinates: pt },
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
    // (an absent property in a 'case' test made Mapbox fall back to plain black dots)
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'],   // zoom must be the top level in Mapbox
        11, ['match', ['get', 'kind'], 'terminal', 7, 'board', 5, 2.5],
        15, ['match', ['get', 'kind'], 'terminal', 7, 'board', 5, 4]],
      'circle-color': '#ffffff',
      'circle-stroke-color': ['match', ['get', 'kind'], 'terminal', '#1b1a21', ['get', 'colour']],
      'circle-stroke-width': ['match', ['get', 'kind'], 'terminal', 3, 'board', 2.5, 2],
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
    map.fitBounds([[w, s], [e, n]], { padding: { top: 70, bottom: cover + 40, left: 40, right: 64 }, maxZoom: 16, duration: 700 });
  };
  if (map.isStyleLoaded()) run(); else map.once('idle', run);
}

// ── Wiring ─────────────────────────────────────────────────────────────────

export function wireJourney() {
  const finder = document.getElementById('finder');
  const fromEl = document.getElementById('fromInput');
  const toEl = document.getElementById('toInput');
  const panel = finder && finder.querySelector('.finder__panel[data-panel="journey"]');
  if (!finder || !fromEl || !toEl || !panel || finder.dataset.rmJourney) return;
  finder.dataset.rmJourney = '1';

  // ── Departure / Filter buttons (inside the card, under the fields) ─────
  const opts = document.createElement('div');
  opts.className = 'rm-jopts';
  opts.innerHTML = `
    <div class="rm-jopts__row">
      <button type="button" class="rm-jopt rm-jopt--time">${ICON_CLOCK}<span class="rm-jopt__label">Departure: Now</span></button>
      <button type="button" class="rm-jopt rm-jopt--filter">${ICON_FILTER}<span>Filter</span><span class="rm-jopt__dot" hidden></span></button>
    </div>
    <div class="rm-jpanel rm-jpanel--time" hidden>
      <div class="rm-seg" role="radiogroup">
        <button type="button" data-v="dep" class="is-on">Departure</button>
        <button type="button" data-v="arr">Arrival</button>
      </div>
      <input type="datetime-local" class="rm-jdt">
      <div class="rm-jpanel__row">
        <button type="button" class="rm-jbtn" data-act="now">Now</button>
        <button type="button" class="rm-jbtn rm-jbtn--primary" data-act="done">Done</button>
      </div>
    </div>
    <div class="rm-jpanel rm-jpanel--filter" hidden>
      <div class="rm-jmodes">${FILTER_MODES.map(([m, label]) =>
        `<button type="button" class="rm-jmode is-on" data-mode="${m}"><img src="${modeGlyphUrl(m, 40)}" alt="">${label}</button>`).join('')}</div>
      <div class="rm-jpanel__row">
        <button type="button" class="rm-jbtn" data-act="all">All</button>
        <button type="button" class="rm-jbtn rm-jbtn--primary" data-act="close">Done</button>
      </div>
    </div>`;
  panel.querySelector('.finder-grid').after(opts);

  const timeBtn = opts.querySelector('.rm-jopt--time');
  const filterBtn = opts.querySelector('.rm-jopt--filter');
  const timePanel = opts.querySelector('.rm-jpanel--time');
  const filterPanel = opts.querySelector('.rm-jpanel--filter');
  const dtInput = opts.querySelector('.rm-jdt');

  let when = { arriveBy: false, at: null };          // at: ms, null = now
  const modes = new Set(FILTER_MODES.map(([m]) => m));

  function labelTime() {
    opts.querySelector('.rm-jopt__label').textContent =
      !when.at ? `${when.arriveBy ? 'Arrival' : 'Departure'}: Now` : `${when.arriveBy ? 'Arr.' : 'Dep.'} ${fmtWhen(when.at)}`;   // short: must fit beside Filter
  }
  function setSeg(v) { for (const b of timePanel.querySelectorAll('.rm-seg button')) b.classList.toggle('is-on', b.dataset.v === v); }

  timeBtn.addEventListener('click', () => {
    const open = timePanel.hidden;
    filterPanel.hidden = true;
    timePanel.hidden = !open;
    if (open) { setSeg(when.arriveBy ? 'arr' : 'dep'); dtInput.value = toLocalInput(when.at || Date.now()); }
    fitSoon();
  });
  timePanel.addEventListener('click', e => {
    const seg = e.target.closest('.rm-seg button');
    if (seg) { setSeg(seg.dataset.v); return; }
    const act = e.target.closest('[data-act]');
    if (!act) return;
    if (act.dataset.act === 'now') when = { arriveBy: false, at: null };
    else {
      const arr = timePanel.querySelector('.rm-seg .is-on').dataset.v === 'arr';
      const t = dtInput.value ? new Date(dtInput.value).getTime() : NaN;
      when = { arriveBy: arr, at: Number.isFinite(t) && (arr || Math.abs(t - Date.now()) > 60000) ? t : null };
    }
    timePanel.hidden = true;
    labelTime();
    search(true);
  });

  filterBtn.addEventListener('click', () => {
    const open = filterPanel.hidden;
    timePanel.hidden = true;
    filterPanel.hidden = !open;
    fitSoon();
  });
  function syncModes() {
    for (const b of filterPanel.querySelectorAll('.rm-jmode')) b.classList.toggle('is-on', modes.has(b.dataset.mode));
    opts.querySelector('.rm-jopt__dot').hidden = modes.size === FILTER_MODES.length;
  }
  let modeTimer = 0;
  filterPanel.addEventListener('click', e => {
    const b = e.target.closest('.rm-jmode');
    const act = e.target.closest('[data-act]');
    if (b) {
      const m = b.dataset.mode;
      if (modes.has(m)) { if (modes.size > 1) modes.delete(m); } else modes.add(m);   // at least one mode
    } else if (act && act.dataset.act === 'all') FILTER_MODES.forEach(([m]) => modes.add(m));
    else if (act && act.dataset.act === 'close') { filterPanel.hidden = true; fitSoon(); return; }
    else return;
    syncModes();
    clearTimeout(modeTimer);
    modeTimer = setTimeout(() => search(true), 400);   // a few taps in a row: one search
  });

  // ── Results box (below the card) ───────────────────────────────────────
  const box = document.createElement('div');
  box.className = 'rm-jr';
  box.hidden = true;
  const sug = finder.nextElementSibling && finder.nextElementSibling.classList.contains('rm-sug') ? finder.nextElementSibling : finder;
  sug.after(box);   // below the suggestions list (only one of the two shows at a time)

  // like the suggestions: the box scrolls by itself, touches do not drag the sheet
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

  let key = '', at = 0, trips = [], walk = null, bike = null, cursor = null, sel = null, ctrl = null, from = null, to = null;
  let onJourneyTab = true;

  const map = () => window.__travelMap;
  // Trips listed: the greeting and the Find journey / View departures tabs fold away (entur/sheet.css)
  // until a field is emptied or the other tab is open
  let resultsOn = false;
  const syncResults = () => document.body.classList.toggle('rm-results-on', resultsOn && onJourneyTab);
  const show = html => { box.innerHTML = html; box.hidden = !onJourneyTab; resultsOn = true; syncResults(); fitSoon(); };
  const selTrip = () => (sel === 'walk' ? walk : sel === 'bike' ? bike : sel != null ? trips[sel] : null);

  // A field is being edited: hide the results (kept, in case the same search comes back)
  function hide() {
    if (ctrl) ctrl.abort();
    if (sel != null) drawTrip(map(), null);
    sel = null;
    opts.hidden = false;
    document.body.classList.remove('rm-trip-on');
    box.hidden = true;
  }
  function clear() {
    hide();
    key = ''; trips = []; walk = null; bike = null; cursor = null;
    box.innerHTML = '';
  }

  const moreLabel = () => (when.arriveBy ? 'Earlier trips' : 'Later trips');   // arrival: the planner pages back

  function render() {
    trips.sort((a, b) => a.start - b.start || a.end - b.end);   // arrive-by answers come latest first
    const cards = [walk && cardHtml('walk', walk, sel === 'walk')].filter(Boolean);   // no bike card (not wanted)
    const list = trips.length
      ? `<ul class="rm-jr__list">${trips.map((t, i) => rowHtml(t, i, i === sel)).join('')}</ul>` +
        (cursor ? `<button type="button" class="rm-jr__more">${moreLabel()}</button>` : '')
      : `<div class="rm-jr__msg">No trips with public transport${modes.size < FILTER_MODES.length ? ' for the chosen modes' : ''}</div>`;
    show((cards.length ? `<div class="rm-jcards">${cards.join('')}</div>` : '') + list);
  }

  async function resolve(p) {
    if (p.kind !== 'here') return p;
    const [lon, lat] = await here();
    return { ...p, lat, lon };
  }

  const searchOpts = () => ({
    dateTime: when.at || undefined, arriveBy: when.arriveBy,
    modes: modes.size < FILTER_MODES.length ? [...modes] : undefined,
  });

  async function search(force = false) {
    const f = fieldPlace(fromEl), t = fieldPlace(toEl);
    if (!f || !t) {
      hide();
      if (!fromEl.value.trim() || !toEl.value.trim()) { resultsOn = false; syncResults(); }   // not while typing
      return;
    }
    const k = [placeKey(f), placeKey(t), when.arriveBy, when.at, [...modes].join()].join('>');
    if (!force && k === key && (trips.length || walk) && Date.now() - at < FRESH_MS) { render(); return; }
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
    const o = { ...searchOpts(), signal };
    const quiet = p => p.catch(e => { if (e.name === 'AbortError') throw e; console.warn('[rmap] trips:', e.message || e); return null; });
    try {
      const [main, w] = await Promise.all([
        findTrips(from, to, o),
        quiet(findTrips(from, to, { ...o, modes: undefined, direct: 'foot' })),
      ]);
      if (key !== k) return;
      trips = main.trips.filter(x => !walkOnly(x));   // walking all the way has its own card
      cursor = main.nextCursor; at = Date.now();
      walk = w && w.trips[0] && w.trips[0].duration <= SHOW_WALK_MAX ? w.trips[0] : null;
      if (!trips.length && !walk && main.error) { show(`<div class="rm-jr__msg">${esc(main.error)}</div>`); return; }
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
      const res = await findTrips(from, to, { ...searchOpts(), cursor });
      if (key !== k) return;
      const id = x => x.start + '|' + x.legs.map(l => l.code).join();
      const seen = new Set(trips.map(id));
      trips = trips.concat(res.trips.filter(x => !walkOnly(x) && !seen.has(id(x))));
      cursor = res.nextCursor;
      render();
    } catch (e) {
      console.warn('[rmap] trips:', e.message || e);
      if (btn) { btn.disabled = false; btn.textContent = moreLabel(); }
    }
  }

  box.addEventListener('click', e => {
    if (e.target.closest('.rm-jr__more')) { more(); return; }
    const card = e.target.closest('.rm-jcard');
    const li = e.target.closest('.rm-jr__item');
    if (!card && !li) return;
    const id = card ? card.dataset.card : +li.dataset.i;
    sel = sel === id ? null : id;   // tap again: off the map
    // a trip on the map: fold away Departure / Filter (and their panels) to give the list room
    opts.hidden = sel != null;
    document.body.classList.toggle('rm-trip-on', sel != null);   // the greeting folds away too (entur/sheet.css)
    if (sel != null) { timePanel.hidden = true; filterPanel.hidden = true; }
    fitSoon();
    for (const el of box.querySelectorAll('.rm-jr__item')) el.classList.toggle('is-selected', +el.dataset.i === sel);
    for (const el of box.querySelectorAll('.rm-jcard')) el.classList.toggle('is-selected', el.dataset.card === sel);
    drawTrip(map(), selTrip());
  });

  // The fields tell when they change (entur/sheetSearch.js); wait for typing to settle
  let t = 0;
  finder.addEventListener('rm-fields', () => { clearTimeout(t); t = setTimeout(() => search(), 120); });

  // Only on the Find journey tab
  finder.addEventListener('click', e => {
    const tab = e.target.closest('.finder__tab');
    if (!tab) return;
    onJourneyTab = tab.dataset.tab === 'journey';
    document.body.classList.toggle('rm-trip-on', onJourneyTab && sel != null);   // greeting back on View departures
    syncResults();
    if (!onJourneyTab) box.hidden = true;
    else if (box.innerHTML) { box.hidden = false; fitSoon(); }
  });

  // The style can be reloaded (layer switch): put the chosen trip back
  const m = map();
  if (m) m.on('style.load', () => {
    const tr = selTrip();
    if (tr) m.once('idle', () => { ensureLayers(m); m.getSource(SRC).setData(tripGeoJson(tr)); });
  });

  search();
}
