// R-Map — Oslo public transport map (Mapbox GL + Entur open data)
import { sheetGreeting, SHEET_TEXT, SWAP_BUTTON_HTML } from './entur/sheet.js'; // added
import { wireSheetSearch } from './entur/sheetSearch.js'; // added
import { createTravelMap } from './entur/travelMap.js'; // added

// ── PWA: register service worker (skipped inside Cordova) ──────────────────
if (!window.cordova && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
    .then(reg => console.log('[SW] registered, scope:', reg.scope))
    .catch(err => console.warn('[SW] registration failed:', err));
}

// ── iOS detection: adds 'ios' class to <html> for iOS-specific styling ────────
(function() {
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) ||
                (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!isIOS) return;
  document.documentElement.classList.add('ios');
})();

// Turn on crash-revealing logs
window.addEventListener('error', e => console.error('window.onerror:', e.error || e.message));
window.addEventListener('unhandledrejection', e => console.error('unhandledrejection:', e.reason));

// --- Mapbox token setup (works in Cordova + manual env.js) ---
if (window.mapboxgl && window.APP_CONFIG && window.APP_CONFIG.MAPBOX_TOKEN) {
  mapboxgl.accessToken = window.APP_CONFIG.MAPBOX_TOKEN;
  console.log('Mapbox token loaded:', mapboxgl.accessToken.slice(0, 6) + '...');
} else {
  console.warn('Mapbox disabled: missing mapboxgl or MAPBOX_TOKEN. Check env.js and Mapbox script.');
}

/** "Good morning/afternoon/evening" based on current hour */
function getGreeting() {
  const h = new Date().getHours();
  const period = (h >= 2 && h < 12) ? 'morning'
               : (h >= 12 && h < 17) ? 'afternoon'
               : 'evening';
  return `Good ${period}`;
}

// ─── ROUTER ───────────────────────────────────────────────────────────────────

const routes = {
  '#travel': renderTravel,
};

// Global setter: page code calls setBack(goBack) to define the back behavior
function setBack(action){
  window.__backAction = action || null;
}

function onReady(){
  if (!routes[location.hash]) location.hash = '#travel';
  render();
  window.addEventListener('hashchange', render);
  document.addEventListener('backbutton', (e) => {
    if (typeof window.__backAction === 'function') {
      e.preventDefault();
      window.__backAction();
    }
  }, false);
  const bg = getComputedStyle(document.body).getPropertyValue('--color-bg').trim();
  if (window.StatusBar) {
    StatusBar.overlaysWebView(false);
    StatusBar.backgroundColorByHexString(bg);
  }
}

async function render() {
  const hash = location.hash || '#travel';
  const view = document.getElementById('view');

  let res;
  try {
    const fn = routes[hash] || renderTravel;
    let r = fn();
    if (r && typeof r.then === 'function') r = await r;
    res = r;
  } catch(e) {
    console.error('[render] route failed:', e);
    res = {
      html: `<div style="padding:24px;color:#fffffe;font-size:15px;opacity:0.7">Failed to load page.<br><small>${e && e.message ? e.message : e}</small></div>`,
      tab: hash, disableOverscroll: false
    };
  }
  view.innerHTML = res.html;

  document.body.classList.toggle('page-travel', res.tab === '#travel');
  view.classList.toggle('no-overscroll', res.disableOverscroll === true);
  setBack(null);

  if (typeof res.afterRender === 'function') res.afterRender();

  // iOS: replace all chevron-right.svg with chevron-IOS.svg
  if (document.documentElement.classList.contains('ios')) {
    view.querySelectorAll('img[src*="chevron-right.svg"]').forEach(img => {
      img.src = 'icons/chevron-IOS.svg';
    });
  }
}

// ── Startup: Cordova fires 'deviceready'; in a browser/PWA we start on DOM ready ──
if (window.cordova) {
  document.addEventListener('deviceready', onReady, false);
} else if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', onReady);
} else {
  onReady();
}

// ─── TRAVEL (map) ─────────────────────────────────────────────────────────────

function renderTravel(){
  const html = `
    <section class="travel-root">
      <!-- Fullscreen interactive map -->
      <div id="travelMap" class="travel-map" aria-hidden="false" style="position:absolute; inset:0;"></div>

      <!-- Foreground draggable sheet -->
      <div id="travelSheet" class="sheet" aria-modal="true">
        <div class="sheet__grab"></div>

        <div class="sheet__content">
          <!-- <div class="sheet__greeting">${getGreeting()}</div> -->
          <div class="sheet__greeting">${sheetGreeting(getGreeting())}</div> <!-- added -->

          <div class="finder" id="finder">
            <div class="sheet-bkgd"></div>
            <div class="finder__tabs" role="tablist" aria-label="Travel options">
              <button class="finder__tab is-active" role="tab" aria-selected="true" data-tab="journey">Find journey</button>
              <!-- <button class="finder__tab" role="tab" aria-selected="false" data-tab="departures">See departures</button> -->
              <button class="finder__tab" role="tab" aria-selected="false" data-tab="departures">${SHEET_TEXT.departuresTab}</button> <!-- added -->
            </div>

            <!-- Panel: Find journey -->
            <div class="finder__panel is-active" role="tabpanel" data-panel="journey">
              <div class="finder-grid">
                <div class="finder-label">From</div>
                <!-- <input class="finder-input" id="fromInput" type="text" placeholder="Your location" autocomplete="off" inputmode="text"> -->
                <input class="finder-input" id="fromInput" type="text" placeholder="${SHEET_TEXT.fromPlaceholder}" autocomplete="off" inputmode="text"> <!-- added -->

                <div class="finder-sep"></div>

                <div class="finder-label">To</div>
                <input class="finder-input" id="toInput" type="text" placeholder="Destination" autocomplete="off" inputmode="text">
                ${SWAP_BUTTON_HTML} <!-- added -->
              </div>
            </div>

            <!-- Panel: See departures  -->
            <div class="finder__panel" role="tabpanel" aria-hidden="true" data-panel="departures">
              <div class="finder-grid">
                <div class="finder-label">From</div>
                <input class="finder-input" id="fromInput2" type="text" placeholder="Stop" autocomplete="off" inputmode="text">
              </div>
            </div>
          </div>


          <!-- <div class="section-h">Favorites</div> -->
          <div class="section-h">${SHEET_TEXT.favourites}</div> <!-- added -->
          <button class="tile" id="tileAddFav">
            <img class="tile__icon-left" src="icons/pick_up_houses.svg" alt="" decoding="async">
            <div class="tile__main">
              <div class="tile__title">Add new favourite</div>
              <div class="tile__sub">A shortcut to your most frequently used stops, lines and addresses</div>
            </div>
            <img src="icons/plus2.svg" class="icon-24 plus" alt="">
          </button>

          <div class="section-h">Other services</div>
          <button class="tile" id="tileScooter">
            <img class="tile__icon-left" src="icons/scooter.svg" alt="" decoding="async">
            <div class="tile__main">
              <div class="tile__title">Are you in Akershus?</div>
              <div class="tile__sub">Enable e-scooters and ride directly in the app</div>
            </div>
            <img src="icons/chevron-right.svg" class="icon-24 chev" alt="">
          </button>


          <div style="height:24vh"></div>
        </div>
      </div>
    </section>
  `;

  return {
    html,
    title: 'Travel',
    tab: '#travel',
    overflow: false,
    disableOverscroll: true,
    afterRender(){

        // // If mapboxgl is not available, do not try to create a map
        // if (!window.mapboxgl) {
          // console.error('Mapbox GL JS not available; skipping map init');
          // return;
        // }

        // const map = new mapboxgl.Map({
          // container: 'travelMap',
          // style: 'mapbox://styles/yannorth/cmhw4pl95004901sf7wvcf9gl',
          // center: [10.7397, 59.9036],
          // zoom: 12,
          // pitch: 0,
          // attributionControl: false
        // });

      // // Optional Geolocation control
      // const geo = new mapboxgl.GeolocateControl({
        // positionOptions: { enableHighAccuracy: true },
        // trackUserLocation: true,
        // showUserHeading: true,
        // showUserLocation: true
      // });
      // map.addControl(geo, 'top-right');

      // // Store map reference for padding updates, then set initial padding
      // window.__travelMap = map;
      // map.on('load', () => {
        // // Initial sheet offset is 52vh — center map in the visible top portion
        // updateMapPadding(52, false);
        // try { geo.trigger(); } catch (e) { /* ignore if permissions not granted yet */ }
      // });

      // // Inject custom map control buttons (Layers + Target) — all platforms
      // {
        // const travelRoot = document.querySelector('.travel-root');
        // if (travelRoot && !document.getElementById('iosMapControls')) {
          // const ctrl = document.createElement('div');
          // ctrl.id = 'iosMapControls';
          // ctrl.className = 'ios-map-controls';
          // ctrl.innerHTML = `
            // <button class="ios-map-btn" id="iosLayersBtn" aria-label="Layers">
              // <img src="icons/Layers_IOS.svg" width="20" height="20">
            // </button>
            // <button class="ios-map-btn" id="iosTargetBtn" aria-label="My location">
              // <img src="icons/target_IOS.svg" width="20" height="20">
            // </button>
          // `;
          // travelRoot.appendChild(ctrl);
          // document.getElementById('iosTargetBtn').addEventListener('click', () => {
            // try { geo.trigger(); } catch (e) {}
          // });
          // // Set initial position matching the default sheet offset (52vh)
          // ctrl.style.top = 'calc(52vh - 220px)';
          // ctrl.style.display = 'flex';
        // }
      // }
      createTravelMap({ onLoad: () => updateMapPadding(52, false) }); // added (the map now lives in entur/travelMap.js; opens on the last known position)


      // --- Android touch-only bottom-sheet drag with safe click threshold ---
      const sheet = document.getElementById('travelSheet');

      const DRAG_START_PX = 8;                            // movement before we treat as drag
      const INTERACTIVE_SEL = 'input, textarea, select, button, a, [contenteditable], .finder__tab';

      let startY = 0;
      let startOffset = 0;                                // current --sheet-offset (vh) at touchstart
      let dragging = false;
      let primed = false;

      const getOffset = () =>
        parseFloat(getComputedStyle(sheet).getPropertyValue('--sheet-offset')) || 0;

      // call your existing function; if you named it differently, use that
      // Re-center the map inside the visible (unobscured) portion above the sheet
      const updateMapPadding = (offsetVh, animate = false) => {
        const m = window.__travelMap;
        if (!m) return;
        const mapH   = m.getContainer().clientHeight;
        const sheetTopPx = offsetVh / 100 * window.innerHeight; // translateY amount
        const bottomPad  = Math.max(0, mapH - sheetTopPx);
        m.easeTo({ padding: { bottom: bottomPad }, duration: animate ? 220 : 0 });
      };

      const setOffsetVH = (vh, animate = false) => {
        sheet.style.setProperty('--sheet-offset', vh + 'vh');
        sheet.classList.toggle('sheet--anim', !!animate);
        updateMapPadding(vh, animate);
        // iOS map controls: follow the sheet top
        const iosCtrl = document.getElementById('iosMapControls');
        if (iosCtrl) {
          const visible = vh >= 35;
          iosCtrl.style.display = visible ? 'flex' : 'none';
          iosCtrl.style.top = `calc(${vh}vh - 220px)`;
        }
      };

      // optional: your snap logic, or call your existing snapTo('half'|'expanded'|'collapsed')
      const snapToNearest = () => {
        // Example: snap to 20 / 52 / 86 (vh) — replace with your STOPS and logic if you have it
        const stops = [20, 52, 86];
        const cur = getOffset();
        let best = stops[0], d = Math.abs(cur - best);
        for (let i = 1; i < stops.length; i++) {
          const di = Math.abs(cur - stops[i]);
          if (di < d) { d = di; best = stops[i]; }
        }
        setOffsetVH(best, true);
      };

      sheet.addEventListener('touchstart', (e) => {
        // If touch starts on an interactive element, let it click/focus normally
        if (e.target.closest(INTERACTIVE_SEL)) { dragging = false; primed = false; return; }

        primed = true;            // maybe a drag (we haven't decided yet)
        dragging = false;

        startY = e.touches[0].clientY;
        startOffset = getOffset();
      }, { passive: true });

      sheet.addEventListener('touchmove', (e) => {
        if (!primed && !dragging) return;

        const y = e.touches[0].clientY;

        if (!dragging) {
          // don’t block taps until the finger has clearly moved
          if (Math.abs(y - startY) < DRAG_START_PX) return;
          dragging = true;
        }

        // From here on it's a drag: take control of the gesture
        e.preventDefault();

        const dyPx = y - startY;
        const dyVh = (dyPx / window.innerHeight) * 100;  // px → vh
        let next = startOffset + dyVh;

        // clamp (adjust to your bounds)
        const MIN = 20, MAX = 86; // example values; use your real bounds
        if (next < MIN) next = MIN;
        if (next > MAX) next = MAX;

        setOffsetVH(next, false);
      }, { passive: false });

      sheet.addEventListener('touchend', () => {
        if (!primed) return;

        // If we never crossed the threshold, treat it as a tap
        if (!dragging) { primed = false; return; }

        dragging = false;
        primed = false;
        snapToNearest();          // or your existing snapTo(...)
      }, { passive: true });

      wireSheetSearch(); // added (suggestions under From / To / Stop)

      // --- Finder tabs wiring ---
      const finder = document.getElementById('finder');
      if (finder) {
        const tabs   = finder.querySelectorAll('.finder__tab');
        const panels = finder.querySelectorAll('.finder__panel');

        const activate = (name) => {
          tabs.forEach(t => {
            const on = t.dataset.tab === name;
            t.classList.toggle('is-active', on);
            t.setAttribute('aria-selected', on ? 'true' : 'false');
          });
          panels.forEach(p => {
            const on = p.dataset.panel === name;
            p.classList.toggle('is-active', on);
            p.toggleAttribute('aria-hidden', !on);
          });
        };

        tabs.forEach(t => {
          t.addEventListener('click', () => activate(t.dataset.tab));
        });
      }




    }
  };
}
