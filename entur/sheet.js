// entur/sheet.js — the first tap on the map after the app opens lowers the Travel sheet
// ("Good morning / evening") to its lowest position, so the map gets the screen.
//
// app.js owns the sheet (snap positions 20 / 52 / 86 vh, it opens at 52) and keeps its
// move function private, so this does the same three things it does: set --sheet-offset,
// move the Layers / My location buttons with the sheet, and update the map's bottom
// padding. The map content does not jump: the tapped spot stays under the finger.

import { GREETING_NAME } from './config.js';

const LOWEST_VH = 86;   // app.js snap stops: [20, 52, 86]

export function lowerSheetOnFirstTap(map) {
  let done = false;
  const onClick = () => {
    if (done) return;
    done = true;
    map.off('click', onClick);
    const sheet = document.getElementById('travelSheet');
    if (!sheet) return;
    const cur = parseFloat(getComputedStyle(sheet).getPropertyValue('--sheet-offset')) || 0;
    if (cur >= LOWEST_VH) return;   // already down (dragged there by hand)

    sheet.classList.add('sheet--anim');
    sheet.style.setProperty('--sheet-offset', LOWEST_VH + 'vh');

    const ctrl = document.getElementById('iosMapControls');   // as app.js: shown from 35 vh
    if (ctrl) { ctrl.style.display = 'flex'; ctrl.style.top = `calc(${LOWEST_VH}vh - 220px)`; }

    // Same padding as app.js, with the centre moved so nothing on the map moves.
    const mapH = map.getContainer().clientHeight;
    const oldPad = (map.getPadding && map.getPadding().bottom) || 0;
    const newPad = Math.max(0, mapH - (LOWEST_VH / 100) * window.innerHeight);
    const c = map.project(map.getCenter());
    const center = map.unproject([c.x, c.y + (oldPad - newPad) / 2]);
    map.jumpTo({ center, padding: { bottom: newPad } });
  };
  map.on('click', onClick);
  return () => map.off('click', onClick);
}

// ── Look of the sheet (styles in entur/sheet.css) ──────────────────────────
// app.js renders the sheet; these are the text changes and the swap button, applied
// once each time it is rendered.

const SWAP_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"
  stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M8 19V5M4 9l4-4 4 4"/><path d="M16 5v14M12 15l4 4 4-4"/></svg>`;

export function restyleSheet() {
  const finder = document.getElementById('finder');
  if (!finder || finder.dataset.rmStyled) return;
  finder.dataset.rmStyled = '1';

  const greeting = document.querySelector('.sheet__greeting');
  if (greeting && GREETING_NAME && !greeting.textContent.includes(',')) {
    greeting.textContent = `${greeting.textContent}, ${GREETING_NAME}`;
  }
  const depTab = finder.querySelector('.finder__tab[data-tab="departures"]');
  if (depTab) depTab.textContent = 'View departures';
  const from = document.getElementById('fromInput');
  if (from) from.placeholder = 'Starting point';
  for (const h of document.querySelectorAll('.sheet .section-h')) {
    if (h.textContent.trim() === 'Favorites') h.textContent = 'Favourites';
  }
  // Swap From / To: the button only, its action comes later.
  const grid = finder.querySelector('.finder__panel[data-panel="journey"] .finder-grid');
  if (grid && !grid.querySelector('.finder-swap')) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'finder-swap';
    b.setAttribute('aria-label', 'Swap from and to');
    b.innerHTML = SWAP_SVG;
    grid.appendChild(b);
  }
}
