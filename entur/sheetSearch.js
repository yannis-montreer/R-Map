// entur/sheetSearch.js — suggestions list under the sheet's From / To / Stop fields.
//
// Typing (2+ letters, after a short pause) lists stops, addresses and places (shops…)
// nearest first; tapping one fills the field and keeps its position (data-lat / data-lon /
// data-id / data-kind on the input) for the journey search to come. While a field is
// being typed in, the sheet rises to its top position so the list stays above the keyboard.
// The list stays open while it is scrolled; it closes on a tap elsewhere, the phone's
// back gesture, or a pick. From starts as "My location" (data-kind="here"); tapping it
// empties it for typing, and leaving it untouched brings "My location" back. A filled
// field gets a cross on its right that empties it in one tap (on "My location" it acts
// like tapping it: "My location" comes back if nothing is typed).
// Text that was not picked from the list turns red once the list is closed (not valid).
// The up/down button swaps From and To (moves one to the other if one is empty).
// Called by app.js once the sheet is rendered (wireSheetSearch).

import { searchPlaces, fmtDistance } from './search.js';
import { modeGlyphUrl, MODE_ORDER } from './mapIcons.js';
import { raiseSheet } from './sheet.js';
import { wireJourney } from './journeyView.js';

export const MY_LOCATION = 'My location';
const DEBOUNCE_MS = 300;   // wait for a pause in typing (Mapbox bills per request)
const MIN_CHARS = 2;

const ICON_PIN = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a7 7 0 0 0-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 0 0-7-7Zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5Z"/></svg>`;
const ICON_SHOP = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M7 7V6a5 5 0 0 1 10 0v1h3l-1 14H5L4 7h3Zm2 0h6V6a3 3 0 0 0-6 0v1Z"/></svg>`;

const ICON_LOCATE = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M21 3 3 10.5l7.5 2.9L13.4 21 21 3Z"/></svg>`;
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

  // The list scrolls by itself: app.js reads any vertical finger move on the sheet as a
  // sheet drag (and the sheet's content does not scroll), so touches on the list stay here,
  // and the list ends just above the keyboard / the bottom of the screen.
  list.addEventListener('touchstart', e => e.stopPropagation(), { passive: true });
  list.addEventListener('touchmove', e => e.stopPropagation(), { passive: true });
  // Bottom = the higher of: the screen / keyboard top, and the sheet's content box
  // (it does not scroll and cuts off anything below it, above the bottom bar).
  function fitList() {
    if (list.hidden) return;
    const vv = window.visualViewport;
    let bottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
    const box = list.closest('.sheet__content');
    if (box) bottom = Math.min(bottom, box.getBoundingClientRect().bottom);
    const top = list.getBoundingClientRect().top;
    list.style.maxHeight = Math.max(140, bottom - top - 12) + 'px';
  }
  // Measure again on every frame for a moment: the sheet may still be sliding up
  function fitSoon(ms = 800) {
    const end = performance.now() + ms;
    const step = () => { fitList(); if (performance.now() < end && !list.hidden) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }
  if (window.visualViewport) window.visualViewport.addEventListener('resize', () => fitSoon());   // keyboard up / down
  window.addEventListener('resize', () => fitSoon());
  const sheetEl = document.getElementById('travelSheet');
  if (sheetEl) sheetEl.addEventListener('transitionend', fitList);   // the sheet rising

  let active = null, timer = 0, ctrl = null, results = [];
  const inputs = ['fromInput', 'toInput', 'fromInput2'].map(id => document.getElementById(id)).filter(Boolean);
  const from = document.getElementById('fromInput');

  const clearPlace = input => { for (const k of ['lat', 'lon', 'id', 'kind']) delete input.dataset[k]; };

  // From's default: where the phone is (position taken when the journey is searched)
  function setHere(input = from) {
    if (!input) return;
    input.value = MY_LOCATION;
    clearPlace(input);
    input.dataset.kind = 'here';
    input.classList.add('is-here');
    delete input.dataset.wasHere;
    syncClear(input);
    validate(input);
  }

  // Button on the right of each field: a cross when it holds something; in an empty From / To
  // a location arrow that fills in "My location" (only if the other one is not already
  // "My location"). Fields depend on each other, so all are updated together.
  const journey = inputs.filter(i => i.id === 'fromInput' || i.id === 'toInput');
  function syncClear() {
    finder.dispatchEvent(new CustomEvent('rm-fields'));   // the trip search listens (journeyView.js)
    for (const i of inputs) {
      const b = i.parentElement.querySelector('.rm-clear');
      if (!b) continue;
      let mode = i.value ? 'clear' : '';
      if (!mode && journey.includes(i) && !journey.some(o => o !== i && o.dataset.kind === 'here')) mode = 'locate';
      b.hidden = !mode;
      if (b.dataset.mode !== mode) {
        b.dataset.mode = mode;
        b.classList.toggle('is-locate', mode === 'locate');
        b.innerHTML = mode === 'locate' ? ICON_LOCATE : ICON_CLEAR;
        b.setAttribute('aria-label', mode === 'locate' ? MY_LOCATION : 'Clear');
      }
    }
  }

  // Red text: something typed but not picked from the list (shown once the list is closed)
  function validate(input) {
    input.classList.toggle('is-invalid', !!input.value.trim() && !input.dataset.kind);
  }

  // Leaving a field: "My location" that was only tapped (nothing typed) comes back; then check it
  function leave(input) {
    if (input.dataset.wasHere && !input.value.trim()) setHere(input);
    delete input.dataset.wasHere;
    validate(input);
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
    if (was) leave(was);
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
    if (active === input) { list.hidden = false; list.scrollTop = 0; fitSoon(); pushBack(); }
  }

  function query(input) {
    clearTimeout(timer);
    if (ctrl) ctrl.abort();
    const q = input.value.trim();
    clearPlace(input);
    delete input.dataset.wasHere;   // typed: no going back to "My location"
    input.classList.remove('is-here', 'is-invalid');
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
    input.classList.remove('is-here', 'is-invalid');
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
      if (clear.dataset.mode === 'locate') {   // fill in "My location"
        for (const o of journey) if (o !== input) delete o.dataset.wasHere;   // only one "My location"
        setHere(input);
        if (active) close();
        return;
      }
      const wasHere = input.dataset.kind === 'here';
      input.value = '';
      clearPlace(input);
      // like tapping "My location": it comes back if nothing is typed
      if (wasHere) input.dataset.wasHere = '1'; else delete input.dataset.wasHere;
      input.classList.remove('is-here', 'is-invalid');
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
        leave(active);
      }
      active = input;
      raiseSheet();
      input.classList.remove('is-invalid');
      if (input.dataset.kind === 'here') {   // tapping "My location" empties it for typing
        input.value = ''; clearPlace(input); input.dataset.wasHere = '1';
        input.classList.remove('is-here'); syncClear(input);
      }
      if (input.value.trim().length >= MIN_CHARS && !input.dataset.kind) query(input);
    });
    input.addEventListener('input', () => query(input));
    input.addEventListener('keydown', e => {
      if (e.key === 'Escape') close();
      if (e.key === 'Enter' && results.length) { e.preventDefault(); choose(0); }
    });
  }
  setHere();

  // Up/down button: From and To change places. One empty: the other moves into it and its
  // own field empties. Both empty: nothing.
  const to = document.getElementById('toInput');
  const swap = document.querySelector('.finder-swap');
  const take = i => ({ value: i.value, data: { ...i.dataset }, here: i.classList.contains('is-here') });
  function put(i, v) {
    i.value = v.value;
    for (const k of ['lat', 'lon', 'id', 'kind', 'wasHere']) delete i.dataset[k];
    for (const k of ['lat', 'lon', 'id', 'kind']) if (v.data[k] != null) i.dataset[k] = v.data[k];
    i.classList.toggle('is-here', v.here);
    syncClear(i);
    validate(i);
  }
  if (swap && from && to) swap.addEventListener('click', () => {
    if (active) close();
    const a = take(from), b = take(to);
    if (!a.value.trim() && !b.value.trim()) return;
    put(from, b);
    put(to, a);
  });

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

  wireJourney();   // trips under the card once From and To are both set
}
