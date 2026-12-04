// entur/routes.js — route geometry for a selected vehicle or line.
//
// - Vehicle selected → its service journey: the exact path it drives today (pointsOnLink)
//   plus the stops it calls at.
// - Line selected → the line's journey patterns. A line has many patterns (short turns,
//   depot runs); we keep the longest pattern per direction, which is the full route.
//
// Returns { line: FeatureCollection<LineString>, stops: FeatureCollection<Point>, meta }.
// Results are cached (route shapes don't change during a session).
// Data only: no Mapbox calls here.

import { ENDPOINTS } from './config.js';
import { gqlRequest } from './graphql.js';
import { decodePolyline } from './polyline.js';

const SERVICE_JOURNEY_QUERY = `
query ServiceJourneyRoute($id: String!) {
  serviceJourney(id: $id) {
    id
    line { id publicCode name transportMode presentation { colour textColour } }
    pointsOnLink { points }
    quays { id name latitude longitude stopPlace { id } }
  }
}`;

const LINE_QUERY = `
query LineRoute($id: ID!) {
  line(id: $id) {
    id publicCode name transportMode
    presentation { colour textColour }
    journeyPatterns {
      id directionType
      pointsOnLink { points length }
      quays { id name latitude longitude stopPlace { id } }
    }
  }
}`;

const cache = new Map();   // 'sj:<id>' | 'line:<id>' → Promise<result>

function lineMeta(line) {
  const p = line.presentation || {};
  return {
    lineId: line.id,
    publicCode: line.publicCode,
    name: line.name,
    mode: line.transportMode,
    colour: p.colour ? '#' + p.colour : '#86affe',
    textColour: p.textColour ? '#' + p.textColour : '#ffffff',
  };
}

function lineFeature(points, props) {
  const coords = decodePolyline(points);
  if (coords.length < 2) return null;
  return { type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, properties: props };
}

function stopFeatures(quays, props) {
  // Several quays of one stop place sit metres apart; one dot per stop place reads better.
  const seen = new Set();
  const out = [];
  quays.forEach((q, i) => {
    const key = (q.stopPlace && q.stopPlace.id) || q.id;
    if (seen.has(key) || q.latitude == null) return;
    seen.add(key);
    out.push({
      type: 'Feature',
      id: key,
      geometry: { type: 'Point', coordinates: [q.longitude, q.latitude] },
      properties: { ...props, id: key, name: q.name, order: i, terminal: i === 0 || i === quays.length - 1 },
    });
  });
  return out;
}

function memo(key, fn) {
  if (!cache.has(key)) {
    const p = fn().catch(e => { cache.delete(key); throw e; });
    cache.set(key, p);
  }
  return cache.get(key);
}

/** Route of one service journey (what a selected vehicle is driving). */
export function fetchServiceJourneyRoute(serviceJourneyId) {
  return memo('sj:' + serviceJourneyId, async () => {
    const data = await gqlRequest(ENDPOINTS.journeyPlanner, SERVICE_JOURNEY_QUERY, { id: serviceJourneyId });
    const sj = data.serviceJourney;
    if (!sj) return null;
    const meta = { ...lineMeta(sj.line), serviceJourneyId: sj.id };
    const props = { lineId: meta.lineId, colour: meta.colour };
    const f = sj.pointsOnLink && sj.pointsOnLink.points ? lineFeature(sj.pointsOnLink.points, props) : null;
    // No shape published → fall back to straight segments between the stops.
    const line = f || (sj.quays.length > 1 ? {
      type: 'Feature', properties: { ...props, approximate: true },
      geometry: { type: 'LineString', coordinates: sj.quays.map(q => [q.longitude, q.latitude]) },
    } : null);
    return {
      meta,
      line: { type: 'FeatureCollection', features: line ? [line] : [] },
      stops: { type: 'FeatureCollection', features: stopFeatures(sj.quays, props) },
    };
  });
}

/** Full route of a line: the longest journey pattern in each direction. */
export function fetchLineRoute(lineId) {
  return memo('line:' + lineId, async () => {
    const data = await gqlRequest(ENDPOINTS.journeyPlanner, LINE_QUERY, { id: lineId });
    const ln = data.line;
    if (!ln) return null;
    const meta = lineMeta(ln);
    const props = { lineId: meta.lineId, colour: meta.colour };

    const best = new Map();   // directionType → pattern
    for (const jp of ln.journeyPatterns || []) {
      if (!jp.pointsOnLink || !jp.pointsOnLink.points) continue;
      const dir = jp.directionType || 'unknown';
      const cur = best.get(dir);
      const score = jp.quays.length * 1e6 + (jp.pointsOnLink.length || 0);
      if (!cur || score > cur.score) best.set(dir, { jp, score });
    }

    const lines = [], stops = new Map();
    for (const [dir, { jp }] of best) {
      const f = lineFeature(jp.pointsOnLink.points, { ...props, direction: dir, patternId: jp.id });
      if (f) lines.push(f);
      for (const s of stopFeatures(jp.quays, props)) if (!stops.has(s.id)) stops.set(s.id, s);
    }
    return {
      meta,
      line: { type: 'FeatureCollection', features: lines },
      stops: { type: 'FeatureCollection', features: [...stops.values()] },
    };
  });
}

export function clearRouteCache() { cache.clear(); }
