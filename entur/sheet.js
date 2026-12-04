// entur/sheet.js — the first tap on the map after the app opens lowers the Travel sheet
// ("Good morning / evening") to its lowest position, so the map gets the screen.
//
// app.js owns the sheet (snap positions 20 / 52 / 86 vh, it opens at 52) and keeps its
// move function private, so this does the same three things it does: set --sheet-offset,
// move the Layers / My location buttons with the sheet, and update the map's bottom
// padding. The map content does not jump: the tapped spot stays under the finger.

import { GREETING_NAME } from './config.js';

const LOWEST_VH = 86;   // app.js snap stops: [20, 52, 86]

const TOP_VH = 20;      // app.js snap stops: [20, 52, 86]

/**
 * Moves the sheet to `vh` (one of app.js's snap stops) the way app.js does: --sheet-offset,
 * the Layers / My location buttons, the map's bottom padding. Nothing on the map moves.
 */
export function moveSheet(vh, map = window.__travelMap) {
  const sheet = document.getElementById('travelSheet');
  if (!sheet) return;
  sheet.classList.add('sheet--anim');
  sheet.style.setProperty('--sheet-offset', vh + 'vh');

  const ctrl = document.getElementById('iosMapControls');   // as app.js: shown from 35 vh
  if (ctrl) { ctrl.style.display = vh >= 35 ? 'flex' : 'none'; ctrl.style.top = `calc(${vh}vh - 220px)`; }

  if (!map) return;
  const mapH = map.getContainer().clientHeight;
  const oldPad = (map.getPadding && map.getPadding().bottom) || 0;
  const newPad = Math.max(0, mapH - (vh / 100) * window.innerHeight);
  const c = map.project(map.getCenter());
  const center = map.unproject([c.x, c.y + (oldPad - newPad) / 2]);
  map.jumpTo({ center, padding: { bottom: newPad } });
}

export const sheetOffset = () => {
  const sheet = document.getElementById('travelSheet');
  return sheet ? parseFloat(getComputedStyle(sheet).getPropertyValue('--sheet-offset')) || 0 : 0;
};

export function lowerSheetOnFirstTap(map) {
  let done = false;
  const onClick = () => {
    if (done) return;
    done = true;
    map.off('click', onClick);
    if (sheetOffset() >= LOWEST_VH) return;   // already down (dragged there by hand)
    moveSheet(LOWEST_VH, map);
  };
  map.on('click', onClick);
  return () => map.off('click', onClick);
}

/** While typing in a field, the sheet goes to its top position (room above the keyboard). */
export const raiseSheet = () => { if (sheetOffset() > TOP_VH) moveSheet(TOP_VH); };

// ── Look of the sheet (styles in entur/sheet.css) ──────────────────────────
// app.js imports these (it is bundled with esbuild) and uses them in the sheet's HTML,
// so the sheet is drawn right from the start.

// The stylesheet: added once, as soon as this file is loaded (by app.js or entur/map.js).
if (typeof document !== 'undefined' && !document.getElementById('rm-sheet-css')) {
  const link = document.createElement('link');
  link.id = 'rm-sheet-css';
  link.rel = 'stylesheet';
  link.href = 'entur/sheet.css';   // relative to index.html
  document.head.appendChild(link);
}

/** "Good afternoon" → "Good afternoon, Yannis" (config GREETING_NAME; '' = no name). */
export const sheetGreeting = base => (GREETING_NAME ? `${base}, ${GREETING_NAME}` : base);

export const SHEET_TEXT = {
  departuresTab: 'View departures',
  fromPlaceholder: 'Starting point',
  favourites: 'Favourites',
};

/** Swap From / To button, right of the two fields. No action yet (comes later). */
export const SWAP_BUTTON_HTML = `<button type="button" class="finder-swap" aria-label="Swap from and to">
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M8 19V5M4 9l4-4 4 4"/><path d="M16 5v14M12 15l4 4 4-4"/></svg>
</button>`;
