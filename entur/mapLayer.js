// entur/mapLayer.js — draws stops, live vehicles and the selected route on a Mapbox map.
//
//   const detach = attachTransitLayers(map);   // … later: detach();
//
// Stops (Ruter lines + trains, from zoom 12):
//   zoom 12–13    metro stations only: a small, faded dark pill with mode glyphs
//   zoom 13–15.5  one dot per mode, side by side (tram + bus → blue + red); metro
//                 stations keep the small pill, growing and brightening with zoom
//   zoom 15.5+    a coloured tile per mode with the name underneath (metro stations
//                 keep the dark pill, now with the name)
// Vehicles: hidden on the general view. Once a line, departure or vehicle is selected,
//   that line's vehicles show as a disc in the mode colour with a pointer for the
//   direction of travel, line number on top, gliding between updates.
// Selecting a stop opens a popup (lines + next departures). A line or departure in it,
//   or a vehicle, draws that route in the mode colour; clicking empty map goes back (route off, previous view; then popup off).
//
// Colours: bus red, train dark blue, metro orange, boat purple, tram light blue.

import { ENTUR_ATTRIBUTION, SHOW_ZOOM, VEHICLE_FILTER } from './config.js';
import { createStopsService, fetchStopDetails } from './stops.js';
import { createVehicleFeed } from './vehicles.js';
import { fetchTripCalls, prepareTrip, estimatePosition, prepareLine, locate, splitLine } from './estimate.js';
import { fetchServiceJourneyRoute, fetchLineRoute } from './routes.js';
import {
  normalizeMode, modeColour, makeIcon, modeGlyphUrl, PIXEL_RATIO, MODE_ORDER, PILL_HALF_HEIGHT,
  PASSED_GREY,
} from './mapIcons.js';

// Favourite lines per stop, kept on this device: { [stopId]: [entry, …] }, where an entry
// is a whole line ("RUT:Line:2", from its badge) or one direction of it, i.e. the line on
// one track ("RUT:Line:2@1", from a departure row).
// Small pill at the bottom of the screen that fades out after a few seconds (a "toast").
let toastEl = null, toastTimer = 0;
function toast(text, ms = 2500) {
  if (!toastEl) {
    toastEl = document.createElement('div');
    toastEl.className = 'rm-toast';
    toastEl.setAttribute('role', 'status');
    document.body.appendChild(toastEl);
  }
  toastEl.textContent = text;
  toastEl.classList.add('is-on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('is-on'), ms);
}

const FAV_KEY = 'rmap.favouriteLines.v2';
// Long press: on Android it fires with the system's own long-press (the "contextmenu"
// event, the moment the phone buzzes; its delay follows Settings > Accessibility >
// Touch & hold delay). iPhone sends no such event, so a timer stands in there.
const IS_MAPLIBRE = typeof window !== 'undefined' && !!window.maplibregl && window.mapboxgl === window.maplibregl;   // test page
// Tapping a line zooms out to show its route, but never further than this.
const ROUTE_MIN_ZOOM = 12.5;
const IS_ANDROID = /Android/i.test(navigator.userAgent);
const LONG_PRESS_MS = IS_ANDROID ? 1000 : 500;   // Android: only a backup for the event
const loadFavs = () => { try { return JSON.parse(localStorage.getItem(FAV_KEY)) || {}; } catch { return {}; } };
const favLines = stopId => loadFavs()[stopId] || [];
const favLineId = entry => entry.split('@')[0];
/** Adds or removes a favourite at a stop; returns true when it was added.
 *  A row press (entry with a track) also clears a whole-line favourite of that line, and a
 *  badge press clears every entry of the line, so a press always undoes what it shows. */
function toggleFavLine(stopId, entry) {
  const favs = loadFavs();
  const list = favs[stopId] || [];
  const lineId = favLineId(entry);
  const covered = list.includes(entry) || list.includes(lineId) ||
    (entry === lineId && list.some(e => favLineId(e) === lineId));
  const added = !covered;
  favs[stopId] = added ? [...list, entry]
    : list.filter(e => entry === lineId ? favLineId(e) !== lineId : e !== entry && e !== lineId);
  if (!favs[stopId].length) delete favs[stopId];
  try { localStorage.setItem(FAV_KEY, JSON.stringify(favs)); } catch { /* storage full or blocked */ }
  return added;
}
const STAR = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 2.8l2.8 5.7 6.3.9-4.55 4.43 1.07 6.27L12 17.13 6.38 20.1l1.07-6.27L2.9 9.4l6.3-.9z"/></svg>';

const EMPTY = () => ({ type: 'FeatureCollection', features: [] });

const SRC = {
  stops: 'rm-stops',            // clustered, one point per stop
  flat: 'rm-stops-flat',        // unclustered, one point per stop (pills)
  modes: 'rm-stop-modes',       // one point per stop × mode (side-by-side dots)
  vehicles: 'rm-vehicles',
  routeLine: 'rm-route-line',
  routeStops: 'rm-route-stops',
  pin: 'rm-pin',
};

const L = {
  routeLine: 'rm-route-line',
  routeStops: 'rm-route-stops',
  clusters: 'rm-stop-clusters',
  clusterCount: 'rm-stop-cluster-count',
  stopDot: 'rm-stop-dot',
  stopModes: 'rm-stop-modes',
  stopHub: 'rm-stop-hub',
  stopPill: 'rm-stop-pill',
  vehicles: 'rm-vehicles',
  vehicleCode: 'rm-vehicle-code',
  pin: 'rm-pin',
};

const VEHICLE_LAYERS = ['rm-vehicles', 'rm-vehicle-code'];
const STOP_LAYERS = [L.clusters, L.clusterCount, L.stopDot, L.stopModes, L.stopHub, L.stopPill];
const CLICKABLE = [L.vehicles, L.vehicleCode, L.pin, L.routeStops, L.stopPill, L.stopHub, L.stopModes, L.stopDot, L.clusters];

const DOT_SPACING = 15;      // px between side-by-side mode dots
const MAX_DOTS = 4;
const TILE_ZOOM = 15.5;      // from here stops are named tiles instead of dots
const DOT_ZOOM = 13;         // stop dots start here; below it only metro stations show

// icon-offset per "<count>-<index>" slot, so dots of one stop sit side by side.
const SLOT_OFFSETS = (() => {
  const expr = ['match', ['get', 'slot']];
  for (let n = 1; n <= MAX_DOTS; n++) for (let i = 0; i < n; i++) {
    expr.push(`${n}-${i}`, ['literal', [(i - (n - 1) / 2) * DOT_SPACING, 0]]);
  }
  expr.push(['literal', [0, 0]]);
  return expr;
})();

const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const sortModes = modes => [...new Set(modes.map(normalizeMode))]
  .sort((a, b) => MODE_ORDER.indexOf(a) - MODE_ORDER.indexOf(b));

function fmtClock(iso) {
  const d = new Date(iso);
  return d.toLocaleTimeString('nb-NO', { hour: '2-digit', minute: '2-digit' });
}
function fmtDeparture(iso) {
  const min = Math.round((Date.parse(iso) - Date.now()) / 60000);
  if (min <= 0) return 'Now';
  if (min < 15) return `${min} min`;
  return fmtClock(iso);
}
function fmtDelay(sec) {
  if (sec == null) return '';
  const min = Math.round(sec / 60);
  if (min === 0) return '<span class="rm-ok">On time</span>';
  return min > 0 ? `<span class="rm-late">${min} min late</span>` : `<span class="rm-early">${-min} min early</span>`;
}
function fmtAgo(ms) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s} s ago`;
  return `${Math.round(s / 60)} min ago`;
}
const badge = (mode, code, attrs = '') =>
  `<span class="rm-badge" style="background:${modeColour(mode)}" ${attrs}>${esc(code)}</span>`;

/**
 * @param {mapboxgl.Map} map
 * @param {object} [opts]
 * @param {object} [opts.vehicleFilter] filter for the vehicle feed (see config.js)
 * @param {number} [opts.minStopZoom=12]
 * @returns {() => void} detach
 */
export function attachTransitLayers(map, { vehicleFilter = VEHICLE_FILTER, minStopZoom = 12 } = {}) {
  const mapboxgl = window.mapboxgl;
  let disposed = false;
  let stopsFC = EMPTY();
  let selection = null;        // { kind: 'stop' | 'vehicle', id, … }
  let popup = null;
  let raf = 0;
  let routeToken = 0;
  let routeShown = false;
  let routeLineId = null;      // vehicles of this line are shown while its route is
  let routeMode = null;        // mode of the route shown
  let routeSjId = null;        // ...or only this trip's vehicle, for a tapped departure
  let est = null;              // estimated position of that trip when it has no live GPS
  let prog = null;             // that trip's route, to grey out what the vehicle has covered

  /** Greys out the route and the stops behind the vehicle at `pt` ([lon, lat]). */
  function showProgress(pt) {
    if (!prog) return;
    const s = Math.max(locate(prog.shape, pt), prog.s);   // never move backwards (GPS jitter)
    if (Math.abs(s - prog.s) < 1e-6 && prog.drawn) return;
    prog.s = s; prog.drawn = true;
    const [done, ahead] = splitLine(prog.shape, s);
    const feat = (coords, colour) => ({ type: 'Feature', properties: { ...prog.props, colour },
                                        geometry: { type: 'LineString', coordinates: coords } });
    setData(SRC.routeLine, { type: 'FeatureCollection', features: [
      ...(done ? [feat(done, PASSED_GREY)] : []), ...(ahead ? [feat(ahead, prog.props.colour)] : []),
    ] });
    setData(SRC.routeStops, { type: 'FeatureCollection', features: prog.stops.map(f => ({
      ...f, properties: { ...f.properties, passed: f.s < s - 2e-5 },   // ~2 m: not the stop it's at
    })) });
  }

  // Estimate: the trip's timetable with live delays, refreshed every 30 s; the map is
  // redrawn every second so the vehicle creeps along the route.
  function startEstimate(sjId, coords, mode, code) {
    stopEstimate();
    const e = est = { sjId, mode, code, trip: null, timers: [] };
    const load = () => fetchTripCalls(sjId).then(calls => {
      if (est !== e) return;
      e.trip = prepareTrip(calls, coords);
      kick();
    }).catch(err => console.warn('[rmap] estimate:', err.message || err));
    load();
    e.timers.push(setInterval(load, 30000), setInterval(kick, 1000));
  }
  function stopEstimate() {
    if (est) est.timers.forEach(clearInterval);
    est = null;
  }

  const stops = createStopsService({
    minZoom: minStopZoom,
    onData: fc => { stopsFC = fc; pushStops(); },
    onError: e => console.warn('[rmap] stops:', e.message || e),
  });

  const feed = createVehicleFeed({
    filter: vehicleFilter,
    onChange: kick,
    onError: e => console.warn('[rmap] vehicles:', e.message || e),
    onStatus: (s, d) => console.debug('[rmap] vehicle stream:', s, d || ''),
  });

  const attribution = new mapboxgl.AttributionControl({ compact: true, customAttribution: ENTUR_ATTRIBUTION });
  map.addControl(attribution, 'top-left');

  // Debug readout of the zoom level (config SHOW_ZOOM).
  const zoomBox = document.createElement('div');
  zoomBox.className = 'rm-zoom';
  const showZoom = () => { zoomBox.textContent = 'z ' + map.getZoom().toFixed(2); };
  const zoomControl = { onAdd: () => { showZoom(); return zoomBox; }, onRemove: () => zoomBox.remove() };
  if (SHOW_ZOOM) { map.addControl(zoomControl, 'top-right'); map.on('zoom', showZoom); }

  // ── sources & layers ────────────────────────────────────────────────────

  function setData(id, data) {
    const s = map.getSource(id);
    if (s) s.setData(data);
  }

  function addAll() {
    if (disposed || map.getSource(SRC.stops)) return;

    map.addSource(SRC.stops, { type: 'geojson', data: EMPTY(), cluster: false });
    map.addSource(SRC.flat, { type: 'geojson', data: EMPTY() });
    map.addSource(SRC.modes, { type: 'geojson', data: EMPTY() });
    map.addSource(SRC.vehicles, { type: 'geojson', data: EMPTY() });
    map.addSource(SRC.routeLine, { type: 'geojson', data: EMPTY() });
    map.addSource(SRC.routeStops, { type: 'geojson', data: EMPTY() });
    map.addSource(SRC.pin, { type: 'geojson', data: EMPTY() });

    const sym = (extra = {}) => ({
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      ...extra,
    });

    // Route (below everything else)
    map.addLayer({
      id: L.routeLine, type: 'line', source: SRC.routeLine,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': ['get', 'colour'],
        'line-width': ['interpolate', ['linear'], ['zoom'], 9, 1.5, 13, 2.5, 16, 4],
        'line-opacity': ['case', ['get', 'approximate'], 0.6, 0.95],
        // Mapbox Standard lights custom lines with its (dark) light preset, which turned the
        // route almost black; 1 = draw it in its own colour, like the stop dots.
        ...(IS_MAPLIBRE ? {} : { 'line-emissive-strength': 1 }),
      },
    });
    map.addLayer({
      id: L.routeStops, type: 'symbol', source: SRC.routeStops,
      layout: sym({
        'icon-image': ['concat',
          ['case', ['get', 'passed'],
            ['case', ['get', 'terminal'], 'rm-dotPL|', 'rm-dotP|'],
            ['case', ['get', 'terminal'], 'rm-dotL|', 'rm-dot|']],
          ['get', 'mode']],
      }),
    });

    // Stops
    map.addLayer({
      id: L.clusters, type: 'circle', source: SRC.stops, filter: ['has', 'point_count'],
      paint: {
        'circle-color': '#3a3a44',
        'circle-opacity': 0.92,
        'circle-radius': ['step', ['get', 'point_count'], 12, 10, 15, 50, 19],
        'circle-stroke-width': 1.5,
        'circle-stroke-color': 'rgba(255,255,255,0.85)',
      },
    });
    map.addLayer({
      id: L.clusterCount, type: 'symbol', source: SRC.stops, filter: ['has', 'point_count'],
      layout: sym({ 'icon-image': ['concat', 'rm-count|', ['get', 'point_count_abbreviated']] }),
    });
    map.addLayer({
      id: L.stopDot, type: 'symbol', source: SRC.stops, maxzoom: minStopZoom,
      filter: ['!', ['has', 'point_count']],
      layout: sym({ 'icon-image': ['concat', 'rm-dot|', ['get', 'dotMode']] }),
    });
    map.addLayer({
      id: L.stopModes, type: 'symbol', source: SRC.modes, minzoom: Math.max(minStopZoom, DOT_ZOOM), maxzoom: TILE_ZOOM,
      filter: ['!', ['get', 'hub']],
      layout: sym({
        'icon-image': ['concat', 'rm-dot|', ['get', 'mode']],
        'icon-offset': SLOT_OFFSETS,
        'icon-size': ['interpolate', ['linear'], ['zoom'], 13, 0.85, 15, 1],
      }),
    });
    map.addLayer({
      id: L.stopHub, type: 'symbol', source: SRC.flat, minzoom: minStopZoom, maxzoom: TILE_ZOOM,
      filter: ['get', 'hub'],
      // Small and faded when zoomed out (as in the Ruter app), full size near the tile zoom.
      layout: sym({
        'icon-image': ['get', 'pillIcon'],
        'icon-size': ['interpolate', ['linear'], ['zoom'], 12, 0.4, 14, 0.45, 15.5, 0.75],
      }),
      paint: { 'icon-opacity': ['interpolate', ['linear'], ['zoom'], 12, 0.5, 14.5, 0.7, 15.4, 1] },
    });
    map.addLayer({
      id: L.stopPill, type: 'symbol', source: SRC.flat, minzoom: TILE_ZOOM,
      layout: sym({
        'icon-image': ['get', 'pillNamedIcon'],
        'icon-anchor': 'top',
        'icon-offset': ['literal', [0, -PILL_HALF_HEIGHT - 2]],
        'symbol-sort-key': ['case', ['get', 'hub'], 0, 1],
      }),
    });

    // Vehicles
    map.addLayer({
      id: L.vehicles, type: 'symbol', source: SRC.vehicles, minzoom: 6,
      layout: sym({
        'icon-image': ['concat', 'rm-veh|', ['get', 'mode']],
        'icon-pitch-alignment': 'map',
        'icon-size': ['interpolate', ['linear'], ['zoom'], 9, 0.6, 13, 0.85, 16, 1],
      }),
      paint: { 'icon-opacity': ['case', ['==', ['get', 'estimated'], true], 0.75, 1] },   // estimate: a bit faded
    });
    map.addLayer({
      id: L.vehicleCode, type: 'symbol', source: SRC.vehicles, minzoom: 10,
      layout: sym({
        'icon-image': ['get', 'codeIcon'],
        'icon-size': ['interpolate', ['linear'], ['zoom'], 12, 0.85, 16, 1],
      }),
    });

    // Selected stop
    map.addLayer({
      id: L.pin, type: 'symbol', source: SRC.pin,
      layout: sym({ 'icon-image': ['concat', 'rm-pin|', ['get', 'mode']], 'icon-anchor': 'bottom', 'icon-offset': [0, -4] }),
    });

    pushStops();
    applyStopVisibility();
    kick();
    onMoveEnd();
  }

  function onImageMissing(e) {
    if (!e.id || !e.id.startsWith('rm-') || map.hasImage(e.id)) return;
    const img = makeIcon(e.id);
    if (img) map.addImage(e.id, img, { pixelRatio: PIXEL_RATIO });
  }

  // ── stops ───────────────────────────────────────────────────────────────

  function pushStops() {
    const flat = [], modes = [];
    for (const f of stopsFC.features) {
      const p = f.properties;
      const ms = sortModes(String(p.modes || p.mode).split(',')).slice(0, MAX_DOTS);
      const hub = ms.includes('metro');
      const props = {
        id: p.id, name: p.name, lines: p.lines, modes: ms.join(','), hub,
        dotMode: ms[0] || 'other',
        pillIcon: `rm-pill|${ms.join(',')}|0|`,
        pillNamedIcon: hub ? `rm-pill|${ms.join(',')}|0|${encodeURIComponent(p.name)}`
                     : `rm-tiles|${ms.join(',')}|${encodeURIComponent(p.name)}`,
      };
      flat.push({ type: 'Feature', id: f.id, geometry: f.geometry, properties: props });
      ms.forEach((m, i) => modes.push({
        type: 'Feature', geometry: f.geometry,
        properties: { id: p.id, name: p.name, mode: m, hub, slot: `${ms.length}-${i}` },
      }));
    }
    setData(SRC.stops, { type: 'FeatureCollection', features: flat });
    setData(SRC.flat, { type: 'FeatureCollection', features: flat });
    setData(SRC.modes, { type: 'FeatureCollection', features: modes });
  }

  function applyStopVisibility() {
    const v = routeShown ? 'none' : 'visible';
    for (const id of STOP_LAYERS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', v);
    // Vehicles only with a selection: the selected line's vehicles, plus the selected vehicle.
    const selectedId = selection && selection.kind === 'vehicle' ? selection.id : '';
    const onRoute = routeSjId ? ['==', ['get', 'serviceJourneyId'], routeSjId]
      : ['==', ['get', 'lineRef'], routeLineId || ''];
    const filter = ['any', onRoute, ['==', ['id'], selectedId]];
    for (const id of VEHICLE_LAYERS) {
      if (!map.getLayer(id)) continue;
      map.setLayoutProperty(id, 'visibility', routeShown || selectedId ? 'visible' : 'none');
      map.setFilter(id, filter);
    }
    if (routeShown || selectedId) kick();
  }

  function onMoveEnd() {
    const b = map.getBounds();
    stops.onViewportChange(
      { minLat: b.getSouth(), minLon: b.getWest(), maxLat: b.getNorth(), maxLon: b.getEast() },
      map.getZoom(),
    );
  }

  // ── vehicles (animation loop) ───────────────────────────────────────────

  function kick() {
    // Nothing to animate on the general view (vehicles are hidden).
    if (!routeShown && !(selection && selection.kind === 'vehicle')) return;
    if (!raf && !disposed) raf = requestAnimationFrame(frame);
  }

  function frame(now) {
    raf = 0;
    if (disposed) return;
    const fc = feed.toGeoJSON(now);
    // The chosen trip without live GPS: add its estimated position as a vehicle.
    const live = !!routeSjId && fc.features.some(f => f.properties.serviceJourneyId === routeSjId);
    const guess = !live && est && est.trip && est.sjId === routeSjId ? estimatePosition(est.trip) : null;
    if (guess) {
      fc.features.push({
        type: 'Feature', id: 'estimate', geometry: { type: 'Point', coordinates: [guess.lon, guess.lat] },
        properties: { id: 'estimate', mode: est.mode, bearing: guess.bearing, publicCode: est.code || '',
                      serviceJourneyId: routeSjId, estimated: true },
      });
    }
    const liveF = live && fc.features.find(f => f.properties.serviceJourneyId === routeSjId);
    if (liveF) showProgress(liveF.geometry.coordinates);
    else if (guess) showProgress([guess.lon, guess.lat]);
    let selected = null;
    for (const f of fc.features) {
      const p = f.properties;
      p.mode = normalizeMode(p.mode);
      p.codeIcon = `rm-vehcode|${encodeURIComponent(p.publicCode || '')}`;
      if (selection && selection.kind === 'vehicle' && f.id === selection.id) selected = f;
    }
    setData(SRC.vehicles, fc);


    if (selection && selection.kind === 'vehicle') {
      if (!selected) clearSelection();              // vehicle went stale and was dropped
      else if (popup) {
        popup.setLngLat(selected.geometry.coordinates);
        if (selected.properties.lastUpdated !== selection.lastUpdated) {
          selection.lastUpdated = selected.properties.lastUpdated;
          popup.setHTML(vehicleHtml(selected.properties));
        }
      }
    }
    if (feed.isAnimating(now)) kick();
  }

  // ── selection, popups, routes ───────────────────────────────────────────

  function openPopup(lngLat, html, offset) {
    closePopup();
    popup = new mapboxgl.Popup({ className: 'rm-popup', maxWidth: '340px', offset, anchor: 'bottom', focusAfterOpen: false, closeOnClick: false })
      .setLngLat(lngLat).setHTML(html).addTo(map);
    popup.on('close', onPopupClosed);
    const el = popup.getElement();
    el.addEventListener('click', onPopupClick);
    el.addEventListener('pointerdown', onPressStart);
    for (const ev of ['pointerup', 'pointerleave']) el.addEventListener(ev, cancelPress);
    // pointercancel can come just before Android's long-press event: stop the timer only.
    el.addEventListener('pointercancel', () => { if (pressTimer) clearTimeout(pressTimer); pressTimer = 0; });
    el.addEventListener('pointermove', onPressMove);
    el.addEventListener('contextmenu', onSystemLongPress);   // no long-press menu, fires the favourite
    el.addEventListener('pointerdown', onSwipeStart);
    el.addEventListener('pointermove', onSwipeMove);
    el.addEventListener('pointerup', onSwipeEnd);
    el.addEventListener('pointercancel', onSwipeEnd);
    keepPopupInView();
  }

  // The card always sits centred above its point (anchor 'bottom', fixed width in map.css).
  // If part of it is off-screen, slide the map just enough to show it all.
  const POPUP_MARGIN = 10, POPUP_TOP = 56;
  function keepPopupInView() {
    if (!popup || popup.getElement().classList.contains('is-docked')) return;
    if (map.isMoving()) { map.once('moveend', keepPopupInView); return; }
    requestAnimationFrame(() => {
      if (!popup) return;
      const p = popup.getElement().getBoundingClientRect();
      const m = map.getContainer().getBoundingClientRect();
      const dx = p.left < m.left + POPUP_MARGIN ? p.left - (m.left + POPUP_MARGIN)
        : p.right > m.right - POPUP_MARGIN ? p.right - (m.right - POPUP_MARGIN) : 0;
      const dy = p.top < m.top + POPUP_TOP ? p.top - (m.top + POPUP_TOP) : 0;   // below the top buttons
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1) map.panBy([dx, dy], { duration: 300 });
    });
  }

  function closePopup() {
    if (!popup) return;
    popup.off('close', onPopupClosed);
    popup.remove();
    popup = null;
  }

  function onPopupClosed() {   // user pressed × on the popup
    popup = null;
    clearSelection();
  }

  // The view before a route was shown, so a tap on empty map can go back to it.
  let routeCam = null;
  const camNow = () => ({ center: map.getCenter(), zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() });
  function restoreCam() {
    if (routeCam) map.easeTo({ ...routeCam, duration: 600 });
    routeCam = null;
  }

  // Tap on empty map = "back": hide the route and return to the view before it (the stop
  // popup stays open); with no route shown, close the popup.
  function goBack() {
    if (routeShown && selection && selection.kind === 'stop') { clearRoute(); restoreCam(); return; }
    restoreCam();
    clearSelection();
  }

  function clearSelection() {
    routeCam = null;
    selection = null;
    closePopup();
    clearRoute();
    setData(SRC.pin, EMPTY());
  }

  function clearRoute() {
    routeToken++;
    routeShown = false;
    routeLineId = null;
    routeSjId = null;
    routeMode = null;
    prog = null;
    stopEstimate();
    setData(SRC.routeLine, EMPTY());
    setData(SRC.routeStops, EMPTY());
    applyStopVisibility();
    if (selection && selection.compact) { selection.compact = null; renderStop(); }   // full card back
    updatePin();
  }

  async function showRoute(load, { fit = true } = {}) {
    const token = ++routeToken;
    const before = camNow();
    let r;
    try { r = await load(); } catch (e) { console.warn('[rmap] route:', e.message || e); return; }
    if (token !== routeToken || disposed || !r || !r.line.features.length) return;

    const mode = normalizeMode(r.meta.mode);
    const colour = modeColour(mode);
    const line = { type: 'FeatureCollection', features: r.line.features.map(f => ({
      ...f, properties: { ...f.properties, colour, approximate: !!f.properties.approximate },
    })) };
    const stopsOnRoute = { type: 'FeatureCollection', features: r.stops.features.map(f => ({
      ...f, properties: { ...f.properties, mode, terminal: !!f.properties.terminal },
    })) };
    setData(SRC.routeLine, line);
    setData(SRC.routeStops, stopsOnRoute);
    routeShown = true;
    routeLineId = r.meta.lineId || null;
    routeMode = mode;
    updatePin();
    routeSjId = r.meta.serviceJourneyId || null;   // set for a departure, not for a whole line
    if (routeSjId) {
      const shape = line.features.length === 1 ? line.features[0].geometry.coordinates : null;
      startEstimate(routeSjId, shape, mode, r.meta.publicCode);
      if (shape) {
        const sh = prepareLine(shape);
        prog = { shape: sh, props: line.features[0].properties, s: 0, drawn: false,
                 stops: stopsOnRoute.features.map(f => ({ ...f, s: locate(sh, f.geometry.coordinates) })) };
      }
    }
    applyStopVisibility();
    // The full card would hide the route: shrink it to the stop name + the line shown.
    if (selection && selection.kind === 'stop' && selection.details) {
      selection.compact = { mode, code: r.meta.publicCode, dest: selection.pendingDest || r.meta.name || '' };
      renderStop();
    }

    if (fit) {
      const b = new mapboxgl.LngLatBounds();
      for (const f of line.features) for (const c of f.geometry.coordinates) b.extend(c);
      const cam = !b.isEmpty() && map.cameraForBounds(b, { padding: 50, maxZoom: 15 });
      if (cam) {
        if (!routeCam) routeCam = before;
        // Long routes: stop at ROUTE_MIN_ZOOM, around the selected stop (or vehicle).
        const anchor = popup && popup.getLngLat();
        const clamped = cam.zoom < ROUTE_MIN_ZOOM;
        map.easeTo({
          center: clamped && anchor ? anchor : cam.center,
          zoom: Math.max(cam.zoom, ROUTE_MIN_ZOOM), bearing: map.getBearing(), duration: 700,
        });
      }
    }
  }

  function selectStop(props, coordinates) {
    selection = { kind: 'stop', id: props.id, name: props.name };
    clearRoute();
    routeCam = null;
    selection.coords = coordinates;
    selection.pinMode = props.dotMode || props.mode || (props.modes || '').split(',')[0] || 'other';
    updatePin();
    openPopup(coordinates, `<div class="rm-pop"><div class="rm-pop__title">${esc(props.name)}</div><div class="rm-muted">Loading departures…</div></div>`, [0, -62]);

    const sel = selection;
    // 200 = all of the next 2 h; up to 4 per line + destination (for swiping rows)
    fetchStopDetails(props.id, { departures: 200 }).then(d => {
      if (selection !== sel || !popup) return;
      sel.details = d || { id: props.id, name: props.name, lines: [], departures: [] };
      sel.fetchedAt = Date.now();
      renderStop();
    }).catch(e => {
      if (selection !== sel || !popup) return;
      popup.setHTML(`<div class="rm-pop"><div class="rm-pop__title">${esc(props.name)}</div><div class="rm-muted">Could not load departures.</div></div>`);
      console.warn('[rmap] stop details:', e.message || e);
    });
  }

  // Live times while a stop card is open, so it can be watched without touching the phone:
  // the minutes count down every 15 s, and the departures (live delays, gone ones) are
  // fetched again every 30 s. Paused while the app is in the background.
  const LIVE_TICK_MS = 15000, LIVE_FETCH_MS = 30000;
  setInterval(() => liveTick(false), LIVE_TICK_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) liveTick(true); });

  function liveTick(force) {
    if (document.hidden || !popup || !selection || selection.kind !== 'stop' || !selection.details) return;
    const sel = selection;
    // count down in place (no redraw: a scroll or swipe in progress is not disturbed)
    for (const li of popup.getElement().querySelectorAll('li[data-rk]')) {
      const list = sel.rows && sel.rows.get(li.dataset.rk);
      const t = li.querySelector('.rm-dep__time');
      if (!list || !t) continue;
      const x = list[Math.min((sel.rowIdx || {})[li.dataset.rk] || 0, list.length - 1)];
      t.innerHTML = `${x.realtime ? '<i class="rm-live"></i>' : ''}${fmtDeparture(x.expected)}`;
    }
    if (sel.fetching || (!force && Date.now() - (sel.fetchedAt || 0) < LIVE_FETCH_MS)) return;
    sel.fetching = true;
    fetchStopDetails(sel.id, { departures: 200 }).then(d => {
      sel.fetching = false;
      if (selection !== sel || !popup || !d) return;
      sel.details = d;
      sel.fetchedAt = Date.now();
      if (swipe || pressTimer || pressArmed) return;   // a finger on the card: next round
      const box = popup.getElement().querySelector('.rm-deps');
      const top = box ? box.scrollTop : 0;
      sel.quiet = true;
      renderStop();
      sel.quiet = false;
      const box2 = popup && popup.getElement().querySelector('.rm-deps');
      if (box2) box2.scrollTop = top;
    }).catch(e => { sel.fetching = false; console.warn('[rmap] stop refresh:', e.message || e); });
  }

  // A departure row's parts (also used to swap a row in place when it is swiped).
  const depKey = x => x.platform || x.quayId || '';
  const depClass = x => `rm-dep${x.cancelled ? ' is-cancelled' : ''}`;
  const depAttrs = x => `data-sj="${esc(x.serviceJourneyId)}" data-lid="${esc(`${x.lineId}@${depKey(x)}`)}"`;
  const depInner = x => `
        ${badge(x.mode, x.publicCode)}
        <span class="rm-dep__dest">${esc(x.destination)}</span>
        <span class="rm-dep__time">${x.realtime ? '<i class="rm-live"></i>' : ''}${fmtDeparture(x.expected)}</span>`;

  // The selected stop's pin shows the mode you are looking at: the route's when one is
  // shown (bus 20 → bus pin, even at a tram + bus stop), else the open tab's.
  function updatePin() {
    if (!selection || selection.kind !== 'stop' || !selection.coords) return;
    const tabMode = selection.tab && selection.tab !== 'fav' ? selection.tab : null;
    const mode = (routeShown && routeMode) || tabMode || selection.pinMode || 'other';
    if (selection.pinShown === mode) return;
    selection.pinShown = mode;
    setData(SRC.pin, { type: 'FeatureCollection', features: [
      { type: 'Feature', geometry: { type: 'Point', coordinates: selection.coords }, properties: { mode } },
    ] });
  }

  /** (Re)draws the stop popup for the current selection and its tab. */
  function renderStop() {
    if (!popup || !selection || selection.kind !== 'stop' || !selection.details) return;
    const d = selection.details;
    updatePin();
    // While a route shows, the small card is docked at the top of the map (CSS .is-docked)
    // instead of floating over the stop, so it never hides the route or the vehicle.
    if (selection.compact) popup.addClassName('is-docked'); else popup.removeClassName('is-docked');
    if (selection.compact) {
      const c = selection.compact;
      popup.setHTML(`<div class="rm-pop rm-pop--compact" data-expand="1" title="Show departures">
        <div class="rm-pop__title">${esc(d.name)}</div>
        <div class="rm-pop__route">${badge(c.mode, c.code)}<span>${esc(c.dest)}</span></div>
      </div>`);
      return;
    }
    const shown = l => l.ruter || normalizeMode(l.mode) === 'rail';   // Ruter lines + trains
    const lines = d.lines.filter(shown).length ? d.lines.filter(shown) : d.lines;
    const modes = sortModes(lines.map(l => l.mode));
    const favs = favLines(selection.id).filter(e => lines.some(l => l.id === favLineId(e)));
    // A departure's platform key: its public code ("1", "B"), else its quay (many bus and
    // tram quays in Oslo have no code), so each direction is its own group and favourite.
    const pkey = x => x.platform || x.quayId || '';
    const isFavDep = x => favs.includes(x.lineId) || favs.includes(`${x.lineId}@${pkey(x)}`);
    // Tabs: the star (only with favourite lines here), then one per mode.
    const tabs = [...(favs.length ? ['fav'] : []), ...modes];
    if (!tabs.includes(selection.tab)) selection.tab = tabs[0];
    const tab = selection.tab;
    const inTab = (lineId, mode) => tab === 'fav' ? favs.some(e => favLineId(e) === lineId) : normalizeMode(mode) === tab;

    const tabBtn = t => t === 'fav'
      ? `<button type="button" class="rm-fav" data-tab="fav" aria-pressed="${tab === 'fav'}" title="Favourites">${STAR}</button>`
      : `<button type="button" class="rm-mode" data-tab="${t}" aria-pressed="${tab === t}" title="${t}"><img src="${modeGlyphUrl(t)}" width="24" height="24" alt="${t}"></button>`;
    // Departures grouped by track/platform (1, 2, … then B, C …), soonest first in each,
    // and only the next departure of each line + destination.
    const groups = new Map();
    const sorted = d.departures.filter(x => tab === 'fav' ? isFavDep(x) : inTab(x.lineId, x.mode))
      .sort((a, b) => new Date(a.expected) - new Date(b.expected));
    for (const x of sorted) {
      const key = pkey(x);
      if (!groups.has(key)) groups.set(key, new Map());
      const g = groups.get(key), k = x.lineId + '|' + x.destination;
      if (!g.has(k)) g.set(k, []);
      g.get(k).push(x);   // the row shows one; swiping it shows the next ones
    }
    const coded = p => !!p && !p.includes(':');   // "1", "B" vs a quay id "NSR:Quay:8201"
    const order = [...groups.keys()].sort((a, b) =>
      (a === '') - (b === '') || coded(b) - coded(a) || a.localeCompare(b, 'nb', { numeric: true }));
    const track = (p, mode) => ['metro', 'rail'].includes(normalizeMode(mode)) ? `Track ${p}` : `Platform ${p}`;
    // One row per line + destination; selection.rowIdx says which of its departures it
    // shows (0 = the next one; swipe left/right moves it, see onSwipe*).
    selection.rows = new Map();
    selection.rowIdx = selection.rowIdx || {};
    const row = (list, rk) => {
      selection.rows.set(rk, list);
      const i = Math.min(selection.rowIdx[rk] || 0, list.length - 1);
      return `<li class="${depClass(list[i])}" data-rk="${esc(rk)}" ${depAttrs(list[i])} title="Show route">${depInner(list[i])}</li>`;
    };
    const deps = order.map(p => {
      const rows = [...groups.get(p).values()].map(list => list[0]);
      const lists = [...groups.get(p).entries()];
      const dests = [...new Set(rows.map(r => r.destination).filter(Boolean))].slice(0, 2).join(' / ');
      const head = coded(p) ? track(p, rows[0].mode)
        : p ? `${track('', rows[0].mode).trim()} → ${dests}`   // no code: name it by direction
        : (order.length > 1 ? 'Other' : '');
      return `${head ? `<li class="rm-track">${esc(head)}</li>` : ''}${lists.map(([k, list]) => row(list, `${p}|${k}`)).join('')}`;
    }).join('');
    const tabLines = lines.filter(l => inTab(l.id, l.mode));
    const lineBadges = tabLines.map(l =>
      badge(l.mode, l.publicCode, `data-line="${esc(l.id)}" data-lid="${esc(l.id)}" title="${esc(l.name || '')}"`)).join('');

    popup.setHTML(`<div class="rm-pop">
      <div class="rm-pop__title">${esc(d.name)}</div>
      <div class="rm-pop__modes">${tabs.map(tabBtn).join('')}</div>
      ${tab === 'fav' || tabLines.length < 2 ? '' : `<div class="rm-pop__lines">${lineBadges}</div>`}
      ${deps ? `<ul class="rm-deps">${deps}</ul>` : '<div class="rm-muted">No departures in the next 2 hours.</div>'}
    </div>`);
    updatePin();   // the tab may have been chosen just now
    if (!selection.quiet) keepPopupInView();   // not on a live refresh: the map stays where you put it
  }

  function vehicleHtml(p) {
    return `<div class="rm-pop">
      <div class="rm-pop__head">${badge(p.mode, p.publicCode || '?')}<span class="rm-pop__title">${esc(p.destination || p.lineName || 'Vehicle')}</span></div>
      ${p.lineName && p.lineName !== p.destination ? `<div class="rm-muted">${esc(p.lineName)}</div>` : ''}
      <div class="rm-pop__row">${fmtDelay(p.delaySeconds) || '<span class="rm-muted">No delay info</span>'}</div>
      <div class="rm-muted">Updated ${fmtAgo(p.lastUpdated)}${p.codespace ? ` · ${esc(p.codespace)}` : ''}</div>
    </div>`;
  }

  function selectVehicle(props, coordinates) {
    selection = { kind: 'vehicle', id: props.id, lastUpdated: props.lastUpdated };
    setData(SRC.pin, EMPTY());
    clearRoute();
    openPopup(coordinates, vehicleHtml(props), 18);
    if (props.serviceJourneyId) showRoute(() => fetchServiceJourneyRoute(props.serviceJourneyId));
  }

  function onPopupClick(e) {
    if (pressFired) { pressFired = false; e.preventDefault(); return; }   // end of a long press
    if (swipeFired) { swipeFired = false; e.preventDefault(); return; }   // end of a swipe
    const tabEl = e.target.closest('[data-tab]');
    if (tabEl && selection && selection.kind === 'stop') { selection.tab = tabEl.dataset.tab; selection.rowIdx = {}; renderStop(); return; }
    if (e.target.closest('[data-expand]') && selection) { selection.compact = null; renderStop(); return; }
    const lineEl = e.target.closest('[data-line]');
    if (selection) selection.pendingDest = '';
    const destEl = e.target.closest('[data-sj]');
    if (selection && destEl) selection.pendingDest = (destEl.querySelector('.rm-dep__dest') || {}).textContent || '';
    if (lineEl) { showRoute(() => fetchLineRoute(lineEl.dataset.line)); return; }
    const depEl = e.target.closest('[data-sj]');
    if (depEl && depEl.dataset.sj) showRoute(() => fetchServiceJourneyRoute(depEl.dataset.sj));
  }

  // Swipe a departure row left: the same line's next departure slides in; right: back.
  let swipe = null, swipeFired = false;
  const SWIPE_MIN = 50;   // px to commit a swipe

  function onSwipeStart(e) {
    swipeFired = false;
    const li = e.target.closest('.rm-dep[data-rk]');
    swipe = li && selection && selection.rows ? { li, x0: e.clientX, y0: e.clientY, active: false } : null;
  }

  function swipeTarget(rk, dir) {   // dir 1 = later departure, -1 = earlier; null if none
    const list = selection && selection.rows && selection.rows.get(rk);
    if (!list) return null;
    const i = (selection.rowIdx[rk] || 0) + dir;
    return i >= 0 && i < list.length ? i : null;
  }

  function onSwipeMove(e) {
    if (!swipe) return;
    const dx = e.clientX - swipe.x0, dy = e.clientY - swipe.y0;
    if (!swipe.active) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { swipe = null; return; }   // scrolling
      if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(dy) * 1.3) return;
      swipe.active = true;
      cancelPress();
      swipe.li.style.transition = 'none';
      try { swipe.li.setPointerCapture(e.pointerId); } catch (_) { /* not supported */ }
    }
    // follows the finger; resists when there is nothing more that way
    const free = swipeTarget(swipe.li.dataset.rk, dx < 0 ? 1 : -1) != null;
    swipe.li.style.transform = `translateX(${free ? dx : dx * 0.25}px)`;
  }

  function onSwipeEnd(e) {
    const s = swipe;
    swipe = null;
    if (!s || !s.active) return;
    swipeFired = true;
    const li = s.li, rk = li.dataset.rk, dx = e.clientX - s.x0, dir = dx < 0 ? 1 : -1;
    const i = e.type === 'pointerup' && Math.abs(dx) >= SWIPE_MIN ? swipeTarget(rk, dir) : null;
    if (i == null) {   // not far enough or nothing there: spring back
      li.style.transition = 'transform .2s ease-out';
      li.style.transform = '';
      return;
    }
    const w = li.offsetWidth;
    li.style.transition = 'transform .15s ease-in, opacity .15s ease-in';
    li.style.transform = `translateX(${-dir * w}px)`;
    li.style.opacity = '0';
    setTimeout(() => {
      if (!li.isConnected || !selection || !selection.rows) return;
      selection.rowIdx[rk] = i;
      const x = selection.rows.get(rk)[i];
      li.className = depClass(x);
      li.dataset.sj = x.serviceJourneyId || '';
      li.innerHTML = depInner(x);
      li.style.transition = 'none';
      li.style.transform = `translateX(${dir * w}px)`;
      void li.offsetWidth;   // apply the start position before animating in
      li.style.transition = 'transform .2s ease-out, opacity .2s ease-out';
      li.style.transform = '';
      li.style.opacity = '';
    }, 150);
  }

  // Long press on a line badge or a departure: add/remove that line as a favourite here.
  let pressTimer = 0, pressStart = null, pressFired = false, pressArmed = null;

  function onPressStart(e) {
    cancelPress();
    pressFired = false;
    const el = e.target.closest('[data-lid]');
    if (!el || !selection || selection.kind !== 'stop') return;
    pressStart = { x: e.clientX, y: e.clientY };
    pressArmed = { stopId: selection.id, lineId: el.dataset.lid };
    pressTimer = setTimeout(() => firePress(true), LONG_PRESS_MS);
  }

  function onSystemLongPress(e) {   // Android: the system long-press (it buzzes by itself)
    e.preventDefault();
    if (pressArmed) firePress(false);
  }

  function firePress(buzz) {
    const p = pressArmed;
    cancelPress();
    if (!p || pressFired) return;
    pressFired = true;
    const added = toggleFavLine(p.stopId, p.lineId);
    if (buzz && navigator.vibrate) navigator.vibrate(30);
    toast(added ? 'Added to favorites' : 'Removed from favorites');
    renderStop();
  }

  function onPressMove(e) {   // a scroll or drag is not a long press
    if (pressTimer && pressStart && Math.hypot(e.clientX - pressStart.x, e.clientY - pressStart.y) > 10) cancelPress();
  }

  function cancelPress() {
    if (pressTimer) clearTimeout(pressTimer);
    pressTimer = 0;
    pressArmed = null;
  }

  // ── input ───────────────────────────────────────────────────────────────

  function hitTest(point) {
    const layers = CLICKABLE.filter(id => map.getLayer(id));
    const r = 10;   // finger-friendly tolerance
    return map.queryRenderedFeatures([[point.x - r, point.y - r], [point.x + r, point.y + r]], { layers });
  }

  function onClick(e) {
    const hits = hitTest(e.point);
    if (!hits.length) { goBack(); return; }
    const f = hits[0];
    const coords = f.geometry.coordinates.slice();
    switch (f.layer.id) {
      case L.vehicles:
      case L.vehicleCode:
        if (f.properties.estimated) break;   // an estimate has no vehicle details to show
        selectVehicle(f.properties, coords);
        break;
      case L.clusters: {
        const src = map.getSource(SRC.stops);
        src.getClusterExpansionZoom(f.properties.cluster_id, (err, zoom) => {
          if (!err) map.easeTo({ center: coords, zoom: Math.max(zoom, 14) });
        });
        break;
      }
      case L.pin:
        break;   // already selected
      case L.routeStops:
        selectStop({ id: f.properties.id, name: f.properties.name, mode: f.properties.mode }, coords);
        break;
      default: {
        // stop layers: look the full stop up (the per-mode dots carry only a subset)
        const full = stopsFC.features.find(s => s.properties.id === f.properties.id);
        const p = full ? full.properties : f.properties;
        const ms = sortModes(String(p.modes || p.mode || '').split(','));
        selectStop({ id: p.id, name: p.name, dotMode: ms[0] }, full ? full.geometry.coordinates : coords);
      }
    }
  }

  function onMouseMove(e) {
    map.getCanvas().style.cursor = hitTest(e.point).length ? 'pointer' : '';
  }

  // ── wiring ──────────────────────────────────────────────────────────────

  map.on('styleimagemissing', onImageMissing);
  // The style can finish loading before this module attaches (slow phones), so the layers
  // are added at the first moment the style is ready: now, or on any later style/idle event.
  // This also re-adds everything after a style switch.
  const ensureLayers = () => { if (!map.getSource(SRC.stops) && map.isStyleLoaded()) addAll(); };
  map.on('style.load', ensureLayers);
  map.on('styledata', ensureLayers);
  map.on('idle', ensureLayers);
  map.on('moveend', onMoveEnd);
  map.on('click', onClick);
  map.on('mousemove', onMouseMove);
  ensureLayers();
  feed.start();

  return function detach() {
    disposed = true;
    cancelAnimationFrame(raf);
    feed.stop();
    stops.dispose();
    closePopup();
    map.off('styleimagemissing', onImageMissing);
    map.off('style.load', ensureLayers);
    map.off('styledata', ensureLayers);
    map.off('idle', ensureLayers);
    map.off('moveend', onMoveEnd);
    map.off('click', onClick);
    map.off('mousemove', onMouseMove);
    try {
      map.removeControl(attribution);
      if (SHOW_ZOOM) { map.off('zoom', showZoom); map.removeControl(zoomControl); }
      for (const id of Object.values(L)) if (map.getLayer(id)) map.removeLayer(id);
      for (const id of Object.values(SRC)) if (map.getSource(id)) map.removeSource(id);
    } catch { /* map already gone */ }
  };
}
