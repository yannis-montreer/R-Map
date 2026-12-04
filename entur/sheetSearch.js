// entur/sheetSearch.js — suggestions list under the sheet's From / To / Stop fields.
//
// Typing (2+ letters, after a short pause) lists stops, addresses and places (shops…)
// nearest first; tapping one fills the field and keeps its position (data-lat / data-lon /
// data-id / data-kind on the input) for the journey search to come. While a field is
// being typed in, the sheet rises to its top position so the list stays above the keyboard.
// The list stays open while it is scrolled; it closes on a tap elsewhere, the phone's
// back gesture, or a pick. From starts as "My location" (data-kind="here"); tapping it
// empties it for typing, and an empty From goes back to "My location". A filled field
// gets a cross on its right that empties it in one tap.
// Called by app.js once the sheet is rendered (wireSheetSearch).

import { searchPlaces, fmtDistance } from './search.js';
import { modeGlyphUrl, MODE_ORDER } from './mapIcons.js';
import { raiseSheet } from './sheet.js';

export const MY_LOCATION = 'My location';
const DEBOUNCE_MS = 300;   // wait for a pause in typing (Mapbox bills per request)
const MIN_CHARS = 2;

const ICON_PIN = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a7 7 0 0 0-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 0 0-7-7Zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5Z"/></svg>`;
const ICON_SHOP = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M7 7V6a5 5 0 0 1 10 0v1h3l-1 14H5L4 7h3Zm2 0h6V6a3 3 0 0 0-6 0v1Z"/></svg>`;

const ICON_CLEAR = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" d="M7 7l10 10M17 7 7 17"/></svg>`;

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
  const inputs = ['fromInput', 'toInput', 'fromInput2'].map(id => document.getElementById(id)).filter(Boolean);
  const from = document.getElementById('fromInput');

  const clearPlace = input => { for (const k of ['lat', 'lon', 'id', 'kind']) delete input.dataset[k]; };

  // From's default: where the phone is (position taken when the journey is searched)
  function setHere() {
    if (!from) return;
    from.value = MY_LOCATION;
    clearPlace(from);
    from.dataset.kind = 'here';
    from.classList.add('is-here');
    syncClear(from);
  }

  // Cross on the right of a filled field (not on "My location": tapping it empties it anyway)
  function syncClear(input) {
    const b = input.parentElement.querySelector('.rm-clear');
    if (b) b.hidden = !input.value || input.dataset.kind === 'here';
  }

  // Phone's back gesture closes the list: one history entry while it is open (same URL,
  // so app.js's hashchange routing does not react)
  const pushBack = () => { if (!(history.state && history.state.rmSug)) history.pushState({ rmSug: 1 }, '', location.href); };
  const popBack = () => { if (history.state && history.state.rmSug) history.back(); };
  window.addEventListener('popstate', () => { if (!list.hidden || active) close(false); });

  function close(fromCode = true) {
    clearTimeout(timer);
    if (ctrl) ctrl.abort();
    list.hidden = true; list.innerHTML = ''; results = [];
    const was = active;
    active = null;
    if (was && document.activeElement === was) was.blur();
    if (from && !from.value.trim()) setHere();   // an empty From is "My location" again
    if (fromCode) popBack();
  }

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
    if (active === input) { list.hidden = false; pushBack(); }
  }

  function query(input) {
    clearTimeout(timer);
    if (ctrl) ctrl.abort();
    const q = input.value.trim();
    clearPlace(input);
    input.classList.remove('is-here');
    syncClear(input);
    if (q.length < MIN_CHARS) { list.hidden = true; list.innerHTML = ''; results = []; return; }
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
    syncClear(input);
    close();
    input.dispatchEvent(new CustomEvent('rm-place', { bubbles: true, detail: x }));   // for later use
  }

  for (const input of inputs) {
    // field + cross in one box, in the input's grid cell
    const box = document.createElement('span');
    box.className = 'rm-field';
    input.before(box);
    box.appendChild(input);
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'rm-clear';
    clear.setAttribute('aria-label', 'Clear');
    clear.innerHTML = ICON_CLEAR;
    clear.hidden = true;
    box.appendChild(clear);
    clear.addEventListener('pointerdown', e => e.preventDefault());   // keep the keyboard
    clear.addEventListener('click', () => {
      input.value = '';
      clearPlace(input);
      input.classList.remove('is-here');
      syncClear(input);
      list.hidden = true; list.innerHTML = ''; results = [];
      input.focus();
    });

    input.addEventListener('focus', () => {
      if (active && active !== input) {
        // another field: hide its list, keep the back-gesture entry for this one
        // (close() would go back in history, and that back would close this field too)
        clearTimeout(timer);
        if (ctrl) ctrl.abort();
        list.hidden = true; list.innerHTML = ''; results = [];
        if (from && from !== input && !from.value.trim()) setHere();
      }
      active = input;
      raiseSheet();
      if (input.dataset.kind === 'here') { input.value = ''; clearPlace(input); input.classList.remove('is-here'); syncClear(input); }
      if (input.value.trim().length >= MIN_CHARS && !input.dataset.kind) query(input);
    });
    input.addEventListener('input', () => query(input));
    input.addEventListener('keydown', e => {
      if (e.key === 'Escape') close();
      if (e.key === 'Enter' && results.length) { e.preventDefault(); choose(0); }
    });
  }
  setHere();

  // A tap on an item picks it. click (not pointerdown): a finger that scrolls the list
  // picks nothing, and the list stays open while the keyboard goes away.
  list.addEventListener('click', e => {
    const li = e.target.closest('.rm-sug__item');
    if (li) choose(+li.dataset.i);
  });

  // A tap anywhere else (not the field being typed in, its cross, or the list) closes it
  document.addEventListener('pointerdown', e => {
    if (!active) return;
    const t = e.target;
    if (list.contains(t) || active.parentElement.contains(t)) return;
    if (inputs.some(i => i.parentElement.contains(t))) return;   // another field: its focus handles it
    close();
  }, true);
}
