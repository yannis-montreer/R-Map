// entur/sheetSearch.js — suggestions list under the sheet's From / To / Stop fields.
//
// Typing (2+ letters, after a short pause) lists stops, addresses and places (shops…)
// nearest first; tapping one fills the field and keeps its position (data-lat / data-lon /
// data-id / data-kind on the input) for the journey search to come. While a field is
// being typed in, the sheet rises to its top position so the list stays above the keyboard.
// Called by app.js once the sheet is rendered (wireSheetSearch).

import { searchPlaces, fmtDistance } from './search.js';
import { modeGlyphUrl, MODE_ORDER } from './mapIcons.js';
import { raiseSheet } from './sheet.js';

const DEBOUNCE_MS = 300;   // wait for a pause in typing (Mapbox bills per request)
const MIN_CHARS = 2;

const ICON_PIN = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a7 7 0 0 0-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 0 0-7-7Zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5Z"/></svg>`;
const ICON_SHOP = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M7 7V6a5 5 0 0 1 10 0v1h3l-1 14H5L4 7h3Zm2 0h6V6a3 3 0 0 0-6 0v1Z"/></svg>`;

const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Where "near" is: the user's position if the phone has one, else the map's centre. */
let lastFix = null;
function nearPoint() {
  if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(
      p => { lastFix = [p.coords.longitude, p.coords.latitude]; },
      () => {}, { maximumAge: 300000, timeout: 5000 });
  }
  if (lastFix) return lastFix;
  const m = window.__travelMap;
  const c = m ? m.getCenter() : { lng: 10.7522, lat: 59.9139 };   // Oslo S
  return [c.lng, c.lat];
}

function itemIcon(x) {
  if (x.kind === 'stop' && x.modes.length) {
    const modes = MODE_ORDER.filter(m => x.modes.includes(m)).slice(0, 3);
    return `<span class="rm-sug__modes">${modes.map(m => `<img src="${modeGlyphUrl(m)}" alt="${m}">`).join('')}</span>`;
  }
  return `<span class="rm-sug__icon">${x.kind === 'poi' ? ICON_SHOP : ICON_PIN}</span>`;
}

export function wireSheetSearch() {
  const finder = document.getElementById('finder');
  if (!finder || finder.dataset.rmSearch) return;
  finder.dataset.rmSearch = '1';

  const list = document.createElement('ul');
  list.className = 'rm-sug';
  list.hidden = true;
  finder.after(list);   // below the card, above Favourites

  let active = null, timer = 0, ctrl = null, results = [];

  const close = () => { list.hidden = true; list.innerHTML = ''; results = []; };

  function render(items, input) {
    results = items;
    if (!items.length) {
      list.innerHTML = `<li class="rm-sug__empty">No matches</li>`;
    } else {
      list.innerHTML = items.map((x, i) => `
        <li class="rm-sug__item" data-i="${i}">
          ${itemIcon(x)}
          <span class="rm-sug__text"><span class="rm-sug__name">${esc(x.name)}</span>
            <span class="rm-sug__sub">${esc(x.sub)}</span></span>
          <span class="rm-sug__dist">${fmtDistance(x.distance)}</span>
        </li>`).join('');
    }
    list.hidden = document.activeElement !== input;
  }

  function query(input) {
    clearTimeout(timer);
    if (ctrl) ctrl.abort();
    const q = input.value.trim();
    delete input.dataset.lat; delete input.dataset.lon; delete input.dataset.id; delete input.dataset.kind;
    if (q.length < MIN_CHARS) { close(); return; }
    timer = setTimeout(() => {
      ctrl = new AbortController();
      const stopsOnly = input.id === 'fromInput2';   // View departures: stops only
      searchPlaces(q, nearPoint(), { stopsOnly, signal: ctrl.signal })
        .then(items => { if (active === input && input.value.trim() === q) render(items, input); })
        .catch(e => { if (e.name !== 'AbortError') console.warn('[rmap] suggestions:', e.message || e); });
    }, DEBOUNCE_MS);
  }

  function choose(i) {
    const x = results[i];
    if (!x || !active) return;
    const input = active;
    input.value = x.name;
    input.dataset.lon = x.coords[0];
    input.dataset.lat = x.coords[1];
    input.dataset.id = x.id || '';
    input.dataset.kind = x.kind;
    close();
    input.blur();
    input.dispatchEvent(new CustomEvent('rm-place', { bubbles: true, detail: x }));   // for later use
  }

  for (const id of ['fromInput', 'toInput', 'fromInput2']) {
    const input = document.getElementById(id);
    if (!input) continue;
    input.addEventListener('focus', () => { active = input; raiseSheet(); if (input.value.trim().length >= MIN_CHARS) query(input); });
    input.addEventListener('input', () => query(input));
    input.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== input) { if (active === input) active = null; close(); } }, 150));
    input.addEventListener('keydown', e => {
      if (e.key === 'Escape') { close(); input.blur(); }
      if (e.key === 'Enter' && results.length) { e.preventDefault(); choose(0); }
    });
  }
  // pointerdown (not click): picks before the field loses focus and the list closes
  list.addEventListener('pointerdown', e => {
    const li = e.target.closest('.rm-sug__item');
    if (!li) return;
    e.preventDefault();
    choose(+li.dataset.i);
  });
}
