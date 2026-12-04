// entur/map.js — entry point for the transit map features.
//
// Loaded by one <script type="module"> line in index.html. It needs no change in app.js:
// app.js already exposes the Travel map as window.__travelMap, so this file watches for
// that map, attaches the transit layers to it, and detaches them when the map goes away
// (page re-render or navigation).

import { attachTransitLayers } from './mapLayer.js';
import { lowerSheetOnFirstTap, restyleSheet } from './sheet.js';

// Styles for the popups live next to this file.
const css = document.createElement('link');
css.rel = 'stylesheet';
css.href = new URL('./map.css', import.meta.url).href;
document.head.appendChild(css);
const sheetCss = document.createElement('link');
sheetCss.rel = 'stylesheet';
sheetCss.href = new URL('./sheet.css', import.meta.url).href;
document.head.appendChild(sheetCss);

let current = null;
let detach = null;

function check() {
  restyleSheet();   // the Travel sheet's look (re-applied whenever app.js re-renders it)
  const map = window.__travelMap;
  const alive = !!(map && map.getContainer && map.getContainer().isConnected);
  if (current && (current !== map || !alive)) {
    try { detach(); } catch (e) { console.warn('[rmap] detach failed', e); }
    current = detach = null;
  }
  if (!current && alive && window.mapboxgl) {
    current = map;
    const detachLayers = attachTransitLayers(map);
    const detachSheet = lowerSheetOnFirstTap(map);
    detach = () => { detachSheet(); detachLayers(); };
  }
}

check();
setInterval(check, 500);
