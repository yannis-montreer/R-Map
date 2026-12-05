// entur/travelMap.js — the Travel page's map, taken out of app.js.
//
// Creates the Mapbox map in #travelMap, the location control and the Layers / My location
// buttons (same code as app.js had). One change: the map opens on the last position the app
// recorded (kept on the phone), not on the centre of Oslo; Oslo stays the fallback.

const OSLO = [10.7397, 59.9036];
const LAST_KEY = 'rmap:lastPos';   // localStorage: { lon, lat, t }
const LAST_ZOOM = 14;

/** Last recorded position → [lon, lat], or null. */
function lastPosition() {
  try {
    const p = JSON.parse(localStorage.getItem(LAST_KEY) || 'null');
    if (p && isFinite(p.lon) && isFinite(p.lat)) return [+p.lon, +p.lat];
  } catch (e) { /* storage off or bad value */ }
  return null;
}

/** Keep the position for next time (not more than every 20 s). */
let savedAt = 0;
function savePosition(coords) {
  if (!coords || Date.now() - savedAt < 20000) return;
  savedAt = Date.now();
  try { localStorage.setItem(LAST_KEY, JSON.stringify({ lon: coords.longitude, lat: coords.latitude, t: savedAt })); } catch (e) { /* ignore */ }
}

/**
 * Builds the map. onLoad runs once the map has loaded (app.js sets the padding for the sheet).
 * → the map, or null when Mapbox isn't available.
 */
export function createTravelMap({ onLoad } = {}) {
  // If mapboxgl is not available, do not try to create a map
  if (!window.mapboxgl) {
    console.error('Mapbox GL JS not available; skipping map init');
    return null;
  }

  const last = lastPosition();
  const map = new mapboxgl.Map({
    container: 'travelMap',
    style: 'mapbox://styles/yannorth/cmhw4pl95004901sf7wvcf9gl',
    center: last || OSLO,
    zoom: last ? LAST_ZOOM : 12,
    pitch: 0,
    attributionControl: false
  });

  // Optional Geolocation control
  const geo = new mapboxgl.GeolocateControl({
    positionOptions: { enableHighAccuracy: true },
    trackUserLocation: true,
    showUserHeading: true,
    showUserLocation: true
  });
  map.addControl(geo, 'top-right');
  geo.on('geolocate', e => savePosition(e && e.coords));

  // Store map reference for padding updates, then set initial padding
  window.__travelMap = map;
  map.on('load', () => {
    if (onLoad) onLoad(map);
    try { geo.trigger(); } catch (e) { /* ignore if permissions not granted yet */ }
  });

  // Inject custom map control buttons (Layers + Target) — all platforms
  const travelRoot = document.querySelector('.travel-root');
  if (travelRoot && !document.getElementById('iosMapControls')) {
    const ctrl = document.createElement('div');
    ctrl.id = 'iosMapControls';
    ctrl.className = 'ios-map-controls';
    ctrl.innerHTML = `
      <button class="ios-map-btn" id="iosLayersBtn" aria-label="Layers">
        <img src="icons/Layers_IOS.svg" width="20" height="20">
      </button>
      <button class="ios-map-btn" id="iosTargetBtn" aria-label="My location">
        <img src="icons/target_IOS.svg" width="20" height="20">
      </button>
    `;
    travelRoot.appendChild(ctrl);
    document.getElementById('iosTargetBtn').addEventListener('click', () => {
      try { geo.trigger(); } catch (e) {}
    });
    // Set initial position matching the default sheet offset (52vh)
    ctrl.style.top = 'calc(52vh - 220px)';
    ctrl.style.display = 'flex';
  }

  return map;
}
