// entur/stops.js — Ruter stop places inside the map viewport.
//
// Data only: no Mapbox calls here. The map layer feeds bounds in and gets GeoJSON out.
//
// Caching: the world is cut into fixed grid tiles. A viewport request only fetches
// the tiles not yet cached (as ONE bbox request covering the missing ones), so panning
// back and forth costs nothing. Tiles expire after STOP_TTL_MS.
//
// Ruter filter: stopPlacesByBbox has an `authority` argument, but it returns nothing
// for every value tried (2026-11), so stops are filtered client-side: a stop is kept
// when at least one of its quays is served by a line whose authority is Ruter.

import { ENDPOINTS, RUTER_AUTHORITY_ID, RUTER_REGION } from './config.js';
import { gqlRequest } from './graphql.js';

const TILE_LAT = 0.02;   // ~2.2 km
const TILE_LON = 0.04;   // ~2.2 km at Oslo's latitude
const STOP_TTL_MS = 60 * 60 * 1000;
const MAX_TILES_PER_REQUEST = 120; // safety valve for very zoomed-out viewports

const STOPS_QUERY = `
query StopsInBbox($minLat: Float!, $minLon: Float!, $maxLat: Float!, $maxLon: Float!) {
  stopPlacesByBbox(
    minimumLatitude: $minLat, minimumLongitude: $minLon,
    maximumLatitude: $maxLat, maximumLongitude: $maxLon,
    filterByInUse: true
  ) {
    id
    name
    latitude
    longitude
    transportMode
    quays(filterByInUse: true) {
      id
      lines {
        id
        publicCode
        transportMode
        authority { id }
        presentation { colour textColour }
      }
    }
  }
}`;

const STOP_DETAILS_QUERY = `
query StopDetails($id: String!, $departures: Int!) {
  stopPlace(id: $id) {
    id
    name
    latitude
    longitude
    quays(filterByInUse: true) {
      id
      publicCode
      lines {
        id publicCode name transportMode
        authority { id }
        presentation { colour textColour }
      }
    }
    estimatedCalls(numberOfDepartures: $departures, timeRange: 7200, arrivalDeparture: departures,
                   numberOfDeparturesPerLineAndDestinationDisplay: 4) {
      realtime
      cancellation
      aimedDepartureTime
      expectedDepartureTime
      destinationDisplay { frontText }
      quay { id publicCode }
      serviceJourney {
        id
        line {
          id publicCode transportMode
          authority { id }
          presentation { colour textColour }
        }
      }
    }
  }
}`;

// ── helpers ────────────────────────────────────────────────────────────────

const tileKey = (ty, tx) => `${ty}:${tx}`;

function clampToRegion(b) {
  const c = {
    minLat: Math.max(b.minLat, RUTER_REGION.minLat),
    minLon: Math.max(b.minLon, RUTER_REGION.minLon),
    maxLat: Math.min(b.maxLat, RUTER_REGION.maxLat),
    maxLon: Math.min(b.maxLon, RUTER_REGION.maxLon),
  };
  return (c.minLat < c.maxLat && c.minLon < c.maxLon) ? c : null;
}

function uniqueLines(quays) {
  const byId = new Map();
  for (const q of quays || []) for (const l of q.lines || []) byId.set(l.id, l);
  return [...byId.values()];
}

const isRuterLine = l => l.authority && l.authority.id === RUTER_AUTHORITY_ID;
// Trains in the Ruter area are run by other operators (Vy, Flytoget…), but Ruter tickets
// are valid on most of them and the Ruter app shows them, so they are kept too.
const isShownLine = l => isRuterLine(l) || l.transportMode === 'rail';

/** Natural sort for line codes: 2, 5, 11, 31E, N12 … */
const byPublicCode = (a, b) =>
  String(a.publicCode).localeCompare(String(b.publicCode), 'nb', { numeric: true });

/** Primary mode for styling: rarest/most specific mode wins (metro > tram > rail > water > bus). */
const MODE_PRIORITY = ['metro', 'tram', 'rail', 'water', 'bus', 'coach'];
function primaryMode(modes) {
  for (const m of MODE_PRIORITY) if (modes.includes(m)) return m;
  return modes[0] || 'bus';
}

function stopToFeature(sp) {
  const lines = uniqueLines(sp.quays).filter(isShownLine).sort(byPublicCode);
  if (!lines.length || sp.latitude == null || sp.longitude == null) return null;
  const modes = [...new Set(lines.map(l => l.transportMode).filter(Boolean))];
  return {
    type: 'Feature',
    id: sp.id,
    geometry: { type: 'Point', coordinates: [sp.longitude, sp.latitude] },
    properties: {
      id: sp.id,
      name: sp.name,
      mode: primaryMode(modes),
      modes: modes.join(','),
      // Some public codes exist as two line ids (e.g. 31E); show each code once.
      lines: [...new Set(lines.map(l => l.publicCode))].join(' '),
      lineCount: lines.length,
    },
  };
}

// ── service ────────────────────────────────────────────────────────────────

/**
 * Create a stop service.
 * @param {object}   opts
 * @param {number}   [opts.minZoom=12]     below this zoom nothing is fetched
 * @param {number}   [opts.debounceMs=350] wait after the last moveend before fetching
 * @param {function} [opts.onData]         called with a GeoJSON FeatureCollection of the viewport
 * @param {function} [opts.onError]
 */
export function createStopsService({ minZoom = 12, debounceMs = 350, onData, onError } = {}) {
  const tiles = new Map();     // tileKey → { fetchedAt, ids: string[] }
  const stops = new Map();     // stopPlace id → Feature
  let timer = null;
  let inflight = null;         // AbortController of the running request

  function tilesFor(b) {
    const out = [];
    const y0 = Math.floor(b.minLat / TILE_LAT), y1 = Math.floor(b.maxLat / TILE_LAT);
    const x0 = Math.floor(b.minLon / TILE_LON), x1 = Math.floor(b.maxLon / TILE_LON);
    for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) out.push([ty, tx]);
    return out;
  }

  function isFresh(key) {
    const t = tiles.get(key);
    return t && Date.now() - t.fetchedAt < STOP_TTL_MS;
  }

  /** Features for every cached stop inside the bbox. */
  function collect(b) {
    const features = [];
    for (const [ty, tx] of tilesFor(b)) {
      const t = tiles.get(tileKey(ty, tx));
      if (!t) continue;
      for (const id of t.ids) {
        const f = stops.get(id);
        if (f) features.push(f);
      }
    }
    return { type: 'FeatureCollection', features };
  }

  /**
   * Load stops for a bbox {minLat, minLon, maxLat, maxLon}. Fetches only missing tiles.
   * Resolves with the FeatureCollection for that bbox.
   */
  async function load(bounds, { signal } = {}) {
    const b = clampToRegion(bounds);
    if (!b) return { type: 'FeatureCollection', features: [] };

    const all = tilesFor(b);
    if (all.length > MAX_TILES_PER_REQUEST) {
      throw new Error(`Viewport too large for stop loading (${all.length} tiles)`);
    }
    const missing = all.filter(([ty, tx]) => !isFresh(tileKey(ty, tx)));

    if (missing.length) {
      // One request covering the bounding rectangle of the missing tiles.
      const ys = missing.map(m => m[0]), xs = missing.map(m => m[1]);
      const rect = {
        minLat: Math.min(...ys) * TILE_LAT, maxLat: (Math.max(...ys) + 1) * TILE_LAT,
        minLon: Math.min(...xs) * TILE_LON, maxLon: (Math.max(...xs) + 1) * TILE_LON,
      };
      const data = await gqlRequest(ENDPOINTS.journeyPlanner, STOPS_QUERY, rect, { signal });

      // Every tile in the rectangle is now known (even if empty).
      const fetchedAt = Date.now();
      const y0 = Math.min(...ys), y1 = Math.max(...ys), x0 = Math.min(...xs), x1 = Math.max(...xs);
      for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) {
        tiles.set(tileKey(ty, tx), { fetchedAt, ids: [] });
      }
      for (const sp of data.stopPlacesByBbox || []) {
        const f = stopToFeature(sp);
        if (!f) continue;
        stops.set(f.id, f);
        const [lon, lat] = f.geometry.coordinates;
        const t = tiles.get(tileKey(Math.floor(lat / TILE_LAT), Math.floor(lon / TILE_LON)));
        if (t) t.ids.push(f.id);
      }
    }
    return collect(b);
  }

  /**
   * Call on every map 'moveend'. Debounced; cancels a superseded request.
   * @param {{minLat,minLon,maxLat,maxLon}} bounds
   * @param {number} zoom
   */
  function onViewportChange(bounds, zoom) {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (inflight) inflight.abort();
      if (zoom < minZoom) { onData && onData({ type: 'FeatureCollection', features: [] }); return; }
      const ctrl = new AbortController();
      inflight = ctrl;
      try {
        const fc = await load(bounds, { signal: ctrl.signal });
        if (!ctrl.signal.aborted && onData) onData(fc);
      } catch (e) {
        if (e.name !== 'AbortError' && onError) onError(e);
      } finally {
        if (inflight === ctrl) inflight = null;
      }
    }, debounceMs);
  }

  function dispose() {
    clearTimeout(timer);
    if (inflight) inflight.abort();
  }

  return { load, onViewportChange, dispose, _cache: { tiles, stops } };
}

/**
 * Details for a stop popup: name, lines serving it, next departures.
 * Departure times are ISO strings; delaySeconds = expected − aimed.
 */
export async function fetchStopDetails(stopPlaceId, { departures = 10, signal } = {}) {
  const data = await gqlRequest(ENDPOINTS.journeyPlanner, STOP_DETAILS_QUERY,
    { id: stopPlaceId, departures }, { signal });
  const sp = data.stopPlace;
  if (!sp) return null;

  const lines = uniqueLines(sp.quays).sort(byPublicCode).map(l => ({
    id: l.id,
    publicCode: l.publicCode,
    name: l.name,
    mode: l.transportMode,
    colour: l.presentation && l.presentation.colour ? '#' + l.presentation.colour : null,
    textColour: l.presentation && l.presentation.textColour ? '#' + l.presentation.textColour : null,
    ruter: isRuterLine(l),
  }));

  const deps = (sp.estimatedCalls || []).map(c => {
    const line = c.serviceJourney.line;
    return {
      lineId: line.id,
      publicCode: line.publicCode,
      mode: line.transportMode,
      colour: line.presentation && line.presentation.colour ? '#' + line.presentation.colour : null,
      destination: c.destinationDisplay ? c.destinationDisplay.frontText : '',
      platform: c.quay ? c.quay.publicCode : null,
      quayId: c.quay ? c.quay.id : null,
      aimed: c.aimedDepartureTime,
      expected: c.expectedDepartureTime,
      delaySeconds: Math.round((Date.parse(c.expectedDepartureTime) - Date.parse(c.aimedDepartureTime)) / 1000),
      realtime: c.realtime,
      cancelled: c.cancellation,
      serviceJourneyId: c.serviceJourney.id,
    };
  });

  return { id: sp.id, name: sp.name, lat: sp.latitude, lon: sp.longitude, lines, departures: deps };
}
