// entur/vehicles.js — live vehicle positions from Entur's Vehicle Positions API.
//
// Flow: initial GraphQL query loads every vehicle matching the filter, then a graphql-ws
// subscription streams updates. On every (re)connect the full query runs again so
// nothing missed while disconnected stays wrong. The subscription is paused while the
// tab is hidden and resumed (with a fresh resync) when it becomes visible again.
//
// Positions are interpolated: each update starts a short glide from wherever the
// vehicle is currently drawn to the new position, so the map layer just asks
// `toGeoJSON(now)` every animation frame while `isAnimating(now)` is true.
//
// Data only: no Mapbox calls here.

import { ENDPOINTS, RUTER_CODESPACE } from './config.js';
import { gqlRequest } from './graphql.js';
import { createSubscription } from './graphqlWs.js';

const VEHICLE_FIELDS = `
  vehicleId
  mode
  bearing
  delay
  lastUpdatedEpochSecond
  destinationName
  monitored
  location { latitude longitude }
  line { lineRef publicCode lineName presentation { colour textColour } }
  serviceJourney { id date }
  codespace { codespaceId }
`;

// Filter keys accepted by both the query and the subscription, with their GraphQL types.
const FILTER_TYPES = {
  codespaceId: 'String',
  boundingBox: 'BoundingBox',
  mode: 'VehicleModeEnumeration',
  lineRef: 'String',
  maxDataAge: 'Duration',
};

function buildDocs(filter) {
  const keys = Object.keys(filter).filter(k => FILTER_TYPES[k] && filter[k] != null);
  const decl = keys.map(k => `$${k}: ${FILTER_TYPES[k]}`).join(', ');
  const args = keys.map(k => `${k}: $${k}`).join(', ');
  const vars = Object.fromEntries(keys.map(k => [k, filter[k]]));
  const sig = decl ? `(${decl})` : '';
  return {
    query: `query Vehicles${sig} { vehicles${args ? `(${args})` : ''} { ${VEHICLE_FIELDS} } }`,
    // bufferTime batches updates server-side (ms) so we get arrays, not a firehose.
    subscription: `subscription Vehicles${sig} { vehicles(${args ? args + ', ' : ''}bufferSize: 200, bufferTime: 1000) { ${VEHICLE_FIELDS} } }`,
    variables: vars,
  };
}

// ── interpolation helpers ──────────────────────────────────────────────────

const lerp = (a, b, t) => a + (b - a) * t;
const easeInOut = t => t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
function lerpAngle(a, b, t) {
  const d = ((((b - a) % 360) + 540) % 360) - 180;   // shortest way round
  return (a + d * t + 360) % 360;
}
/** Initial bearing in degrees from p to q ([lon, lat]). */
function bearingBetween(p, q) {
  const toRad = Math.PI / 180;
  const φ1 = p[1] * toRad, φ2 = q[1] * toRad, Δλ = (q[0] - p[0]) * toRad;
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return (Math.atan2(y, x) / toRad + 360) % 360;
}

// ── feed ───────────────────────────────────────────────────────────────────

/**
 * @param {object}   opts
 * @param {object}   [opts.filter]         e.g. { codespaceId: 'RUT' } or
 *                                         { boundingBox: {minLat,minLon,maxLat,maxLon} }
 * @param {number}   [opts.staleMs=120000] drop vehicles not updated for this long
 * @param {number}   [opts.animMs=2500]    max glide duration for a position change
 * @param {function} [opts.onChange]       () => void — vehicles added/updated/removed
 * @param {function} [opts.onStatus]       (status, detail) => void
 * @param {function} [opts.onError]
 * @param {boolean}  [opts.pauseWhenHidden=true]
 */
export function createVehicleFeed({
  filter = { codespaceId: RUTER_CODESPACE },
  staleMs = 120000,
  animMs = 2500,
  onChange, onStatus, onError,
  pauseWhenHidden = true,
} = {}) {
  const vehicles = new Map();   // vehicleId → state
  const docs = buildDocs(filter);
  let pruneTimer = null;
  let running = false;
  let resyncCtrl = null;

  const changed = () => onChange && onChange();

  /** Where the vehicle is drawn at time `now`. */
  function drawnPosition(v, now) {
    const t = v.animDuration > 0 ? Math.min(1, (now - v.animStart) / v.animDuration) : 1;
    const e = easeInOut(t);
    return {
      lon: lerp(v.from[0], v.to[0], e),
      lat: lerp(v.from[1], v.to[1], e),
      bearing: lerpAngle(v.fromBearing, v.toBearing, e),
    };
  }

  function ingest(list, now = performance.now()) {
    let n = 0;
    for (const u of list || []) {
      if (!u || !u.vehicleId || !u.location) continue;
      const pos = [u.location.longitude, u.location.latitude];
      const updatedMs = (u.lastUpdatedEpochSecond || 0) * 1000;
      const prev = vehicles.get(u.vehicleId);
      if (prev && updatedMs && updatedMs < prev.updatedMs) continue;   // out-of-order

      let bearing = typeof u.bearing === 'number' ? u.bearing : null;
      if (prev) {
        const cur = drawnPosition(prev, now);
        const moved = cur.lon !== pos[0] || cur.lat !== pos[1];
        if (bearing == null) bearing = moved ? bearingBetween([cur.lon, cur.lat], pos) : prev.toBearing;
        // Glide over the time since the last update, capped, so slow feeds still look smooth.
        const sinceLast = updatedMs && prev.updatedMs ? updatedMs - prev.updatedMs : animMs;
        Object.assign(prev, {
          from: [cur.lon, cur.lat], to: pos,
          fromBearing: cur.bearing, toBearing: bearing,
          animStart: now, animDuration: moved ? Math.max(300, Math.min(animMs, sinceLast)) : 0,
          updatedMs: updatedMs || Date.now(),
          data: u,
        });
      } else {
        bearing = bearing == null ? 0 : bearing;
        vehicles.set(u.vehicleId, {
          from: pos, to: pos, fromBearing: bearing, toBearing: bearing,
          animStart: now, animDuration: 0,
          updatedMs: updatedMs || Date.now(),
          data: u,
        });
      }
      n++;
    }
    if (n) changed();
    return n;
  }

  function prune() {
    const cutoff = Date.now() - staleMs;
    let removed = 0;
    for (const [id, v] of vehicles) if (v.updatedMs < cutoff) { vehicles.delete(id); removed++; }
    if (removed) changed();
    return removed;
  }

  async function resync() {
    if (resyncCtrl) resyncCtrl.abort();
    const ctrl = new AbortController();
    resyncCtrl = ctrl;
    try {
      const data = await gqlRequest(ENDPOINTS.vehiclesQuery, docs.query, docs.variables, { signal: ctrl.signal });
      ingest(data.vehicles);
      prune();
    } catch (e) {
      if (e.name !== 'AbortError' && onError) onError(e);
    }
  }

  const sub = createSubscription({
    url: ENDPOINTS.vehiclesSubscription,
    query: docs.subscription,
    variables: docs.variables,
    onNext: data => ingest(data.vehicles),
    onStatus,
    onConnected: resync,           // full resync after every (re)connect
  });

  function onVisibility() {
    if (!running) return;
    if (document.hidden) sub.stop('paused');
    else sub.start();
  }

  function start() {
    if (running) return;
    running = true;
    if (pauseWhenHidden) document.addEventListener('visibilitychange', onVisibility);
    pruneTimer = setInterval(prune, 15000);
    if (!(pauseWhenHidden && document.hidden)) sub.start();
  }

  function stop() {
    running = false;
    document.removeEventListener('visibilitychange', onVisibility);
    clearInterval(pruneTimer);
    if (resyncCtrl) resyncCtrl.abort();
    sub.stop('disposed');
  }

  /** True while at least one vehicle is mid-glide (keep requesting animation frames). */
  function isAnimating(now = performance.now()) {
    for (const v of vehicles.values()) if (v.animDuration && now - v.animStart < v.animDuration) return true;
    return false;
  }

  /** GeoJSON of all vehicles at their interpolated position for `now`. */
  function toGeoJSON(now = performance.now()) {
    const features = [];
    for (const [id, v] of vehicles) {
      const p = drawnPosition(v, now);
      const d = v.data;
      const line = d.line || {};
      const pres = line.presentation || {};
      features.push({
        type: 'Feature',
        id,
        geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
        properties: {
          id,
          mode: (d.mode || 'BUS').toLowerCase(),
          bearing: p.bearing,
          lineRef: line.lineRef || null,
          publicCode: line.publicCode || '',
          lineName: line.lineName || '',
          colour: pres.colour ? '#' + pres.colour : null,
          textColour: pres.textColour ? '#' + pres.textColour : null,
          destination: d.destinationName || '',
          delaySeconds: typeof d.delay === 'number' ? Math.round(d.delay) : null,
          lastUpdated: v.updatedMs,
          serviceJourneyId: d.serviceJourney ? d.serviceJourney.id : null,
          serviceJourneyDate: d.serviceJourney ? d.serviceJourney.date : null,
          codespace: d.codespace ? d.codespace.codespaceId : null,
        },
      });
    }
    return { type: 'FeatureCollection', features };
  }

  return {
    start, stop, resync, prune, isAnimating, toGeoJSON,
    get size() { return vehicles.size; },
    get(id) { return vehicles.get(id); },
    _ingest: ingest,          // exposed for tests
  };
}
