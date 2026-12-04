// entur/estimate.js — estimated position of one trip, for when Entur has no live GPS for it
// (no Ruter bus, tram or metro has one at the moment).
//
// Uses the trip's open real-time timetable (expected arrival/departure at every stop,
// delays included) and places the vehicle along the route shape: at a stop while it
// should be standing there, in between proportionally to the time between two stops.
// Accurate to about one stop; the map labels it "Estimated position".
// Data only: no Mapbox calls here.

import { ENDPOINTS } from './config.js';
import { gqlRequest } from './graphql.js';

const CALLS_QUERY = `
query TripCalls($id: String!) {
  serviceJourney(id: $id) {
    estimatedCalls {
      quay { latitude longitude }
      aimedArrivalTime expectedArrivalTime aimedDepartureTime expectedDepartureTime
    }
  }
}`;

/** The trip's stops with expected times (ms). */
export async function fetchTripCalls(serviceJourneyId) {
  const data = await gqlRequest(ENDPOINTS.journeyPlanner, CALLS_QUERY, { id: serviceJourneyId });
  const calls = (data.serviceJourney && data.serviceJourney.estimatedCalls) || [];
  return calls.filter(c => c.quay).map(c => {
    const arr = Date.parse(c.expectedArrivalTime || c.aimedArrivalTime || c.expectedDepartureTime);
    const dep = Date.parse(c.expectedDepartureTime || c.aimedDepartureTime || c.expectedArrivalTime);
    return { lon: c.quay.longitude, lat: c.quay.latitude, arr, dep: Math.max(dep, arr) };
  });
}

// ── geometry (small distances: an equirectangular projection is plenty) ──

const RAD = Math.PI / 180;
function dist(a, b) {
  const x = (b[0] - a[0]) * Math.cos(((a[1] + b[1]) / 2) * RAD), y = b[1] - a[1];
  return Math.hypot(x, y);
}
function bearing(a, b) {
  const x = (b[0] - a[0]) * Math.cos(((a[1] + b[1]) / 2) * RAD), y = b[1] - a[1];
  return (Math.atan2(x, y) / RAD + 360) % 360;
}

/**
 * Prepares a trip for estimates: distance along the shape of every point and every stop.
 * `coords` = the route LineString (or null: straight lines between the stops).
 */
export function prepareTrip(calls, coords) {
  const line = coords && coords.length > 1 ? coords : calls.map(c => [c.lon, c.lat]);
  const cum = [0];
  for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + dist(line[i - 1], line[i]));
  // Each stop's place on the shape: nearest vertex, searching forward only (loops).
  let from = 0;
  const at = calls.map(c => {
    let best = from, bestD = Infinity;
    for (let i = from; i < line.length; i++) {
      const d = dist(line[i], [c.lon, c.lat]);
      if (d < bestD) { bestD = d; best = i; }
    }
    from = best;
    return cum[best];
  });
  return { calls, line, cum, at };
}

function pointAt(trip, s) {
  const { line, cum } = trip;
  let i = 1;
  while (i < line.length - 1 && cum[i] < s) i++;
  const a = line[i - 1], b = line[i];
  const t = cum[i] > cum[i - 1] ? Math.min(1, Math.max(0, (s - cum[i - 1]) / (cum[i] - cum[i - 1]))) : 0;
  return { lon: a[0] + (b[0] - a[0]) * t, lat: a[1] + (b[1] - a[1]) * t, bearing: bearing(a, b) };
}

/**
 * Where the trip should be at `now` (ms).
 * → { lon, lat, bearing, state: 'waiting' | 'moving' | 'atStop' } or null after the last stop.
 */
export function estimatePosition(trip, now = Date.now()) {
  const { calls, at } = trip;
  if (!calls.length) return null;
  const last = calls.length - 1;
  if (now > calls[last].arr + 60000) return null;                    // trip is over
  if (now < calls[0].dep) return { ...pointAt(trip, at[0]), state: 'waiting' };
  for (let i = 0; i < last; i++) {
    const c = calls[i], n = calls[i + 1];
    if (now <= c.dep) return { ...pointAt(trip, at[i]), state: 'atStop' };
    if (now < n.arr) {
      const t = (now - c.dep) / Math.max(1, n.arr - c.dep);
      return { ...pointAt(trip, at[i] + (at[i + 1] - at[i]) * t), state: 'moving' };
    }
  }
  return { ...pointAt(trip, at[last]), state: 'atStop' };
}
