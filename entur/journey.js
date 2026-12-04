// entur/journey.js — trip search (From → To) with Entur's Journey Planner.
//
// The Journey Planner (OpenTripPlanner, run by Entur, free, no key) knows every timetable
// in Norway with live delays, the walking paths and the transfer times. One `trip` query
// returns several trip options ("patterns"), already optimised on arrival time, number of
// changes and walking; each option is a list of legs (walk, bus 20, metro 3…), each leg
// with live times and its shape on the map.
// Data only: no DOM here.

import { ENDPOINTS } from './config.js';
import { gqlRequest } from './graphql.js';
import { decodePolyline } from './polyline.js';
import { normalizeMode } from './mapIcons.js';

const TRIP_QUERY = `
query Trip($from: Location!, $to: Location!, $dateTime: DateTime, $arriveBy: Boolean, $n: Int, $cursor: String, $modes: Modes) {
  trip(from: $from, to: $to, dateTime: $dateTime, arriveBy: $arriveBy, numTripPatterns: $n, pageCursor: $cursor, modes: $modes) {
    nextPageCursor
    routingErrors { code description }
    tripPatterns {
      aimedStartTime aimedEndTime expectedStartTime expectedEndTime duration walkDistance
      legs {
        mode distance duration realtime
        aimedStartTime expectedStartTime expectedEndTime
        line { id publicCode name transportMode }
        fromPlace { name latitude longitude quay { id publicCode } }
        toPlace { name latitude longitude }
        fromEstimatedCall { destinationDisplay { frontText } }
        serviceJourney { id }
        pointsOnLink { points }
        intermediateQuays { latitude longitude }
        situations { summary { value } }
      }
    }
  }
}`;

/**
 * A field's place → the planner's Location.
 * Stops go by their id (the planner then picks the right platform), anything else by its
 * position. `place` = { name, kind, id, lat, lon }.
 */
function toLocation(place) {
  if (place.kind === 'stop' && /^NSR:StopPlace:/.test(place.id || '')) return { place: place.id, name: place.name };
  return { coordinates: { latitude: +place.lat, longitude: +place.lon }, name: place.name };
}

/** Filter modes (the map's) → the planner's transport modes. */
const PLANNER_MODES = {
  metro: ['metro'], tram: ['tram'], bus: ['bus', 'coach', 'trolleybus'], rail: ['rail'], water: ['water'],
};

/** City cycling speed for the bike time (m/s, 18 km/h): the planner's own bike times are
 *  slow in town (it walks the bike through pedestrian streets and adds safety detours). */
export const BIKE_SPEED = 5;

/**
 * Trips from `from` to `to`, leaving now (or at / arriving by `dateTime`).
 * modes: the map modes allowed (metro, tram, bus, rail, water); omit for all.
 * direct: 'foot' or 'bicycle' for one walk / ride all the way (no public transport).
 * → { trips: [{ start, end, aimedStart, duration, walkDistance, legs: [...] }], nextCursor, error }
 * Leg: { mode ('foot' or a map mode), code, lineName, lineId, from, to, fromQuay, destination,
 *        start, end, aimedStart, realtime, duration, distance, coords [[lon, lat]...],
 *        serviceJourneyId, stops [[lon, lat]...] (passed on the way), notices [] }
 */
export async function findTrips(from, to, { dateTime, arriveBy = false, n = 6, cursor, modes, direct, signal } = {}) {
  let m;
  if (direct) m = { directMode: direct, transportModes: [] };
  else if (modes) m = {
    accessMode: 'foot', egressMode: 'foot',
    transportModes: modes.flatMap(x => PLANNER_MODES[x] || []).map(transportMode => ({ transportMode })),
  };
  const data = await gqlRequest(ENDPOINTS.journeyPlanner, TRIP_QUERY, {
    from: toLocation(from), to: toLocation(to),
    dateTime: dateTime ? new Date(dateTime).toISOString() : undefined,
    arriveBy, n: direct ? 1 : n, cursor, modes: m,
  }, { signal });
  const t = data.trip || {};
  const trips = (t.tripPatterns || []).map(p => ({
    start: Date.parse(p.expectedStartTime),
    aimedStart: Date.parse(p.aimedStartTime),
    end: Date.parse(p.expectedEndTime),
    aimedEnd: Date.parse(p.aimedEndTime),
    duration: p.duration,
    walkDistance: p.walkDistance,
    legs: p.legs.map(l => {
      const walk = l.mode === 'foot', bike = l.mode === 'bicycle';
      const pts = l.pointsOnLink && l.pointsOnLink.points;
      return {
        mode: walk ? 'foot' : bike ? 'bicycle' : normalizeMode(l.mode),
        code: l.line ? l.line.publicCode || '' : '',
        lineName: l.line ? l.line.name || '' : '',
        lineId: l.line ? l.line.id : null,
        from: l.fromPlace.name, to: l.toPlace.name,
        fromQuay: l.fromPlace.quay ? l.fromPlace.quay.publicCode || '' : '',
        fromPt: [l.fromPlace.longitude, l.fromPlace.latitude],
        toPt: [l.toPlace.longitude, l.toPlace.latitude],
        destination: l.fromEstimatedCall && l.fromEstimatedCall.destinationDisplay
          ? l.fromEstimatedCall.destinationDisplay.frontText : '',
        start: Date.parse(l.expectedStartTime), end: Date.parse(l.expectedEndTime),
        aimedStart: Date.parse(l.aimedStartTime),
        realtime: !!l.realtime, duration: l.duration, distance: l.distance,
        coords: pts ? decodePolyline(pts) : [[l.fromPlace.longitude, l.fromPlace.latitude], [l.toPlace.longitude, l.toPlace.latitude]],
        serviceJourneyId: l.serviceJourney ? l.serviceJourney.id : null,
        stops: (l.intermediateQuays || []).map(q => [q.longitude, q.latitude]),   // stops passed on the way
        notices: (l.situations || []).map(s => (s.summary && s.summary[0] && s.summary[0].value) || '').filter(Boolean),
      };
    }),
  }));
  const err = (t.routingErrors || [])[0];
  return { trips, nextCursor: t.nextPageCursor || null, error: err ? err.description || err.code : null };
}
