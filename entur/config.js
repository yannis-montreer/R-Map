// entur/config.js — Entur endpoints and client identification.
//
// Entur is free and keyless, but every request must carry an ET-Client-Name
// header of the form "<company>-<application>". The value can be overridden in
// env.js:   window.APP_CONFIG = { ..., ENTUR_CLIENT_NAME: 'yannis-rmap' }

const appConfig = (typeof window !== 'undefined' && window.APP_CONFIG) || {};

export const ET_CLIENT_NAME = appConfig.ENTUR_CLIENT_NAME || 'yannis-rmap';

export const ENDPOINTS = {
  journeyPlanner: 'https://api.entur.io/journey-planner/v3/graphql',
  vehiclesQuery: 'https://api.entur.io/realtime/v2/vehicles/graphql',
  vehiclesSubscription: 'wss://api.entur.io/realtime/v2/vehicles/subscriptions',
};

// Ruter's authority id in the national stop/line register.
export const RUTER_AUTHORITY_ID = 'RUT:Authority:RUT';

// Ruter's codespace in the realtime vehicle feed.
export const RUTER_CODESPACE = 'RUT';

// Rough Ruter service area (Oslo + former Akershus). Stop queries are clamped to it
// so a zoomed-out map never asks for half of Norway.
export const RUTER_REGION = { minLat: 59.45, minLon: 10.05, maxLat: 60.45, maxLon: 11.75 };

// Which vehicles the map shows. Entur carries no Ruter positions at the moment, so the
// default is every operator inside the Ruter region. Ruter only: { codespaceId: 'RUT' }.
export const VEHICLE_FILTER = { boundingBox: RUTER_REGION };

// Debug: show the current zoom level at the top right of the map. Set to false to hide it.
export const SHOW_ZOOM = true;

// Name added to the Travel greeting ("Good afternoon, Yannis"). '' = no name.
export const GREETING_NAME = 'Yannis';

// Shown in the map's attribution control.
export const ENTUR_ATTRIBUTION =
  'Transit data © <a href="https://entur.no" target="_blank" rel="noopener">Entur</a> / Ruter, ' +
  '<a href="https://data.norge.no/nlod/en/2.0" target="_blank" rel="noopener">NLOD</a>';
