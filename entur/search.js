// entur/search.js — place suggestions for the sheet's From / To / Stop fields.
//
// Two sources, merged into one list sorted by distance (nearest first):
//   - Entur Geocoder (free, no key): stops, addresses, some places.
//   - Mapbox Search Box /forward (the app's Mapbox token): shops and other places.
//     Billed per request; the free tier is 50,000 requests a month (Mapbox's
//     "introductory" pricing, 2026-12), so the field waits for a pause in typing.
// Data only: no DOM here.

import { ET_CLIENT_NAME } from './config.js';

const ENTUR_URL = 'https://api.entur.io/geocoder/v1/autocomplete';
const MAPBOX_URL = 'https://api.mapbox.com/search/searchbox/v1/forward';

const RAD = Math.PI / 180;
/** Metres between two [lon, lat] points. */
export function distanceM(a, b) {
  const dLat = (b[1] - a[1]) * RAD, dLon = (b[0] - a[0]) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

/** Entur stop categories → the map's modes (metro, rail, tram, bus, water). */
function stopModes(categories) {
  const out = new Set();
  for (const c of categories || []) {
    const k = String(c).toLowerCase();
    if (k.includes('metro')) out.add('metro');
    else if (k.includes('rail') || k.includes('train')) out.add('rail');
    else if (k.includes('tram')) out.add('tram');
    else if (k.includes('ferry') || k.includes('harbour') || k.includes('boat')) out.add('water');
    else if (k.includes('bus') || k.includes('coach')) out.add('bus');
  }
  return [...out];
}

async function fromEntur(q, near, { stopsOnly, signal }) {
  const p = new URLSearchParams({
    text: q, size: '10', lang: 'en',
    'focus.point.lat': near[1], 'focus.point.lon': near[0],
    layers: stopsOnly ? 'venue' : 'venue,address',
  });
  const res = await fetch(`${ENTUR_URL}?${p}`, { headers: { 'ET-Client-Name': ET_CLIENT_NAME }, signal });
  if (!res.ok) throw new Error(`Entur geocoder HTTP ${res.status}`);
  const body = await res.json();
  return (body.features || []).map(f => {
    const pr = f.properties || {};
    const isStop = String(pr.id || '').startsWith('NSR:StopPlace');
    const cats = pr.category || [];
    const kind = isStop ? 'stop' : cats.includes('poi') ? 'poi' : 'address';
    return {
      id: pr.id, kind, name: pr.name || pr.label,
      sub: [pr.locality || pr.county].filter(Boolean).join(', '),
      modes: isStop ? stopModes(cats) : [],
      coords: f.geometry.coordinates,
      source: 'entur',
    };
  }).filter(x => !stopsOnly || x.kind === 'stop');
}

async function fromMapbox(q, near, { signal }) {
  const token = typeof window !== 'undefined' && window.mapboxgl && window.mapboxgl.accessToken;
  if (!token) return [];
  const p = new URLSearchParams({
    q, proximity: `${near[0]},${near[1]}`, country: 'no', language: 'en', types: 'poi', limit: '8',
    access_token: token,
  });
  const res = await fetch(`${MAPBOX_URL}?${p}`, { signal });
  if (!res.ok) throw new Error(`Mapbox search HTTP ${res.status}`);
  const body = await res.json();
  return (body.features || [])
    // stations come from Entur (with their modes); skip Mapbox's copies
    .filter(f => !((f.properties.poi_category || []).some(c => /transport|station|bus stop/i.test(c))))
    .map(f => {
      const pr = f.properties;
      return {
        id: pr.mapbox_id, kind: 'poi', name: pr.name,
        sub: [(pr.poi_category || [])[0], pr.place_formatted].filter(Boolean).join(' · ')
          .replace(/, Norway$/, '')
          .replace(/\b\d{4} /g, ''),   // no postcodes ("0184 Oslo" → "Oslo")
        modes: [], coords: f.geometry.coordinates, source: 'mapbox',
      };
    });
}

/**
 * Suggestions for `q` near `near` ([lon, lat]), nearest first.
 * stopsOnly: stops only (the View departures field), Entur only.
 * → [{ id, kind: 'stop'|'address'|'poi', name, sub, modes, coords, distance }]
 */
export async function searchPlaces(q, near, { stopsOnly = false, limit = 8, signal } = {}) {
  const [entur, mapbox] = await Promise.all([
    fromEntur(q, near, { stopsOnly, signal }).catch(e => { if (e.name === 'AbortError') throw e; console.warn('[rmap] search:', e.message); return []; }),
    stopsOnly ? [] : fromMapbox(q, near, { signal }).catch(e => { if (e.name === 'AbortError') throw e; console.warn('[rmap] search:', e.message); return []; }),
  ]);
  const all = [...entur];
  // The same place from both sources (same name, < 150 m apart): keep one.
  for (const m of mapbox) {
    const dup = all.some(e => e.name.toLowerCase() === m.name.toLowerCase() && distanceM(e.coords, m.coords) < 150);
    if (!dup) all.push(m);
  }
  for (const x of all) x.distance = distanceM(near, x.coords);
  return all.sort((a, b) => a.distance - b.distance).slice(0, limit);
}

/** "350 m", "2.4 km", "24 km". */
export function fmtDistance(m) {
  if (m < 1000) return `${Math.max(10, Math.round(m / 10) * 10)} m`;
  return m < 10000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m / 1000)} km`;
}
