// entur/mapIcons.js — mode colours and the map's icons, drawn on a canvas.
//
// Every icon (stop dots, stop pills with names, vehicles, the selected-stop pin) is
// generated on demand from its id when Mapbox asks for it (styleimagemissing).
// Text is drawn into the icons too, so the layers need no font/glyph setup and work
// with any Mapbox style.
//
// Icon ids:
//   rm-dot|<mode>                     small stop dot (white centre)
//   rm-dotL|<mode>                    larger dot, route terminus
//   rm-dotP|<mode>, rm-dotPL|<mode>   same, for a stop the vehicle has passed (grey, coloured centre)
//   rm-pill|<modes,>|<sel 0/1>|<name> dark pill with a glyph per mode (+ name below)
//   rm-tiles|<modes,>|<name>          a coloured tile per mode, side by side, name below
//   rm-veh|<mode>                     vehicle disc in the mode colour
//   rm-vehcode|<publicCode>           line number drawn on top of the vehicle disc (not rotated)
//   rm-pin|<mode>                     big pin over the selected stop
//   rm-count|<n>                      number for a stop cluster

export const MODE_COLOURS = {
  bus:   '#E60000',   // red
  rail:  '#003087',   // dark blue
  metro: '#EC700C',   // orange
  water: '#682C88',   // purple
  tram:  '#0B91EF',   // light blue
  other: '#7A7A85',
};

/** Display order of modes in a stop pill (screenshot: metro, tram, bus). */
export const MODE_ORDER = ['metro', 'rail', 'tram', 'bus', 'water', 'other'];

/** Map Entur's mode names (JourneyPlanner and Vehicles API) onto the five display modes. */
export function normalizeMode(m) {
  switch (String(m || '').toLowerCase()) {
    case 'bus': case 'coach': case 'trolleybus': return 'bus';
    case 'rail': case 'train': return 'rail';
    case 'metro': case 'subway': return 'metro';
    case 'tram': return 'tram';
    case 'water': case 'ferry': case 'boat': return 'water';
    default: return 'other';
  }
}

export const modeColour = m => MODE_COLOURS[normalizeMode(m)] || MODE_COLOURS.other;

export const PIXEL_RATIO = 2;
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
const PILL_BG = '#2b2b33';

// ── drawing helpers ────────────────────────────────────────────────────────

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.ceil(w * PIXEL_RATIO);
  c.height = Math.ceil(h * PIXEL_RATIO);
  const ctx = c.getContext('2d');
  ctx.scale(PIXEL_RATIO, PIXEL_RATIO);
  return { c, ctx, w, h };
}

function toImage({ c, ctx }) {
  return ctx.getImageData(0, 0, c.width, c.height);
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * Pictogram of a mode, centred on (cx, cy), fitting a box of size s.
 * fg = pictogram colour, hole = colour of windows/gaps.
 */
function drawPicto(ctx, mode, cx, cy, s, fg, hole) {
  const u = s / 24;   // drawn on a 24-unit grid
  const R = (x, y, w, h, r, col) => { roundRect(ctx, cx + x * u, cy + y * u, w * u, h * u, r * u); ctx.fillStyle = col; ctx.fill(); };
  const C = (x, y, r, col) => { ctx.beginPath(); ctx.arc(cx + x * u, cy + y * u, r * u, 0, Math.PI * 2); ctx.fillStyle = col; ctx.fill(); };
  switch (mode) {
    case 'metro': {
      ctx.fillStyle = fg;
      ctx.font = `800 ${Math.round(17 * u)}px ${FONT}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('T', cx, cy + 1 * u);
      break;
    }
    case 'bus': {
      R(-9, -6, 18, 11, 2.5, fg);          // body
      R(-7, -4, 4, 4, 1, hole);            // windows
      R(-2, -4, 4, 4, 1, hole);
      R(3, -4, 4, 4, 1, hole);
      C(-5, 6, 2.2, fg); C(5, 6, 2.2, fg); // wheels
      break;
    }
    case 'tram': {
      ctx.strokeStyle = fg; ctx.lineWidth = 1.6 * u; ctx.lineCap = 'round';
      ctx.beginPath();                      // pantograph
      ctx.moveTo(cx - 4 * u, cy - 9 * u); ctx.lineTo(cx + 4 * u, cy - 9 * u);
      ctx.moveTo(cx, cy - 9 * u); ctx.lineTo(cx, cy - 5 * u);
      ctx.stroke();
      R(-10, -5, 20, 10, 2.5, fg);          // body
      R(-8, -3, 4.5, 4, 1, hole);
      R(-2.25, -3, 4.5, 4, 1, hole);
      R(3.5, -3, 4.5, 4, 1, hole);
      R(-10, 6.5, 20, 1.6, 0.8, fg);        // rail
      break;
    }
    case 'rail': {
      R(-6.5, -9, 13, 15, 3.5, fg);         // train front
      R(-4.5, -6.5, 9, 5, 1, hole);         // windscreen
      C(-3.2, 2.5, 1.3, hole); C(3.2, 2.5, 1.3, hole);   // lights
      ctx.strokeStyle = fg; ctx.lineWidth = 1.6 * u; ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(cx - 4 * u, cy + 7 * u); ctx.lineTo(cx - 6.5 * u, cy + 10 * u);
      ctx.moveTo(cx + 4 * u, cy + 7 * u); ctx.lineTo(cx + 6.5 * u, cy + 10 * u);
      ctx.stroke();
      break;
    }
    case 'water': {
      R(-4, -8, 8, 6, 1.2, fg);             // cabin
      ctx.beginPath();                      // hull
      ctx.moveTo(cx - 10 * u, cy - 1 * u); ctx.lineTo(cx + 10 * u, cy - 1 * u);
      ctx.lineTo(cx + 7 * u, cy + 6 * u); ctx.lineTo(cx - 7 * u, cy + 6 * u);
      ctx.closePath(); ctx.fillStyle = fg; ctx.fill();
      R(-11, 8, 22, 1.6, 0.8, fg);          // water line
      break;
    }
    default:
      C(0, 0, 4, fg);
  }
}

/** Mode glyph as in the stop pills: metro is a round "T", others a rounded square. */
function drawGlyph(ctx, mode, x, y, s) {
  const col = MODE_COLOURS[mode] || MODE_COLOURS.other;
  ctx.fillStyle = col;
  if (mode === 'metro') { ctx.beginPath(); ctx.arc(x + s / 2, y + s / 2, s / 2, 0, Math.PI * 2); ctx.fill(); }
  else { roundRect(ctx, x, y, s, s, s * 0.22); ctx.fill(); }
  drawPicto(ctx, mode, x + s / 2, y + s / 2, s * 0.8, '#ffffff', col);
}

function haloText(ctx, text, x, y, size, weight = 600) {
  ctx.font = `${weight} ${size}px ${FONT}`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 3.5; ctx.strokeStyle = 'rgba(20,20,26,0.9)';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(text, x, y);
}

function measure(text, size, weight = 600) {
  const { ctx } = canvas(1, 1);
  ctx.font = `${weight} ${size}px ${FONT}`;
  return ctx.measureText(text).width;
}

// ── icon factories ─────────────────────────────────────────────────────────

/** Grey of the part of a route the vehicle has already covered. */
export const PASSED_GREY = '#6f6f78';

function dot(mode, d, passed = false) {
  const k = canvas(d + 4, d + 4);
  const { ctx } = k, c = (d + 4) / 2;
  const col = MODE_COLOURS[mode] || MODE_COLOURS.other;
  ctx.beginPath(); ctx.arc(c, c, d / 2, 0, Math.PI * 2);
  ctx.fillStyle = passed ? PASSED_GREY : col; ctx.fill();
  // passed stop: grey with a centre in the line colour (the reverse of a stop ahead)
  ctx.beginPath(); ctx.arc(c, c, d * (passed ? 0.22 : 0.17), 0, Math.PI * 2);
  ctx.fillStyle = passed ? col : '#ffffff'; ctx.fill();
  return toImage(k);
}

const PILL_H = 32, GLYPH = 22, GAP = 4, PAD = 7;
export const PILL_HALF_HEIGHT = PILL_H / 2;

function pill(modes, selected, name) {
  const pillW = PAD * 2 + modes.length * GLYPH + (modes.length - 1) * GAP;
  const nameW = name ? measure(name, 13) + 8 : 0;
  const w = Math.max(pillW, nameW) + 4;
  const h = PILL_H + 4 + (name ? 20 : 0);
  const k = canvas(w, h);
  const { ctx } = k;
  const px = (w - pillW) / 2, py = 2;
  roundRect(ctx, px, py, pillW, PILL_H, PILL_H / 2);
  ctx.fillStyle = PILL_BG; ctx.fill();
  if (selected) { ctx.lineWidth = 2.5; ctx.strokeStyle = '#ffffff'; ctx.stroke(); }
  modes.forEach((m, i) => drawGlyph(ctx, m, px + PAD + i * (GLYPH + GAP), py + (PILL_H - GLYPH) / 2, GLYPH));
  if (name) haloText(ctx, name, w / 2, py + PILL_H + 12, 13);
  return toImage(k);
}

const TILE = 28, TILE_GAP = 4;

/** Close-up stop: one coloured tile per mode, the name underneath. Same height as the pill,
 *  so both share the layer's anchor offset. */
function tiles(modes, name) {
  const rowW = modes.length * TILE + (modes.length - 1) * TILE_GAP;
  const nameW = name ? measure(name, 13) + 8 : 0;
  const w = Math.max(rowW, nameW) + 4;
  const h = PILL_H + 4 + (name ? 20 : 0);
  const k = canvas(w, h);
  const { ctx } = k;
  const x0 = (w - rowW) / 2, y0 = 2 + (PILL_H - TILE) / 2;
  modes.forEach((m, i) => drawGlyph(ctx, m, x0 + i * (TILE + TILE_GAP), y0, TILE));
  if (name) haloText(ctx, name, w / 2, 2 + PILL_H + 12, 13);
  return toImage(k);
}

function vehicle(mode) {
  const S = 34, c = S / 2, r = 11;
  const k = canvas(S, S);
  const { ctx } = k;
  const col = MODE_COLOURS[mode] || MODE_COLOURS.other;
  ctx.beginPath(); ctx.arc(c, c, r, 0, Math.PI * 2);
  ctx.fillStyle = col; ctx.fill();
  ctx.lineWidth = 2.5; ctx.strokeStyle = '#ffffff'; ctx.stroke();
  return toImage(k);
}

function vehicleCode(code) {
  const size = code.length <= 2 ? 11 : code.length === 3 ? 10 : 8;
  const w = Math.max(20, measure(code, size, 800) + 4);
  const k = canvas(w, 16);
  const { ctx } = k;
  ctx.font = `800 ${size}px ${FONT}`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  ctx.fillText(code, w / 2, 8.5);
  return toImage(k);
}

function pin(mode) {
  const W = 52, H = 64, c = W / 2, r = 23;
  const k = canvas(W, H);
  const { ctx } = k;
  const col = MODE_COLOURS[mode] || MODE_COLOURS.other;
  ctx.beginPath();   // tail
  ctx.moveTo(c - 9, c + r - 4); ctx.lineTo(c, H - 2); ctx.lineTo(c + 9, c + r - 4); ctx.closePath();
  ctx.fillStyle = col; ctx.fill();
  ctx.beginPath(); ctx.arc(c, c, r, 0, Math.PI * 2);
  ctx.fillStyle = col; ctx.fill();
  drawPicto(ctx, mode, c, c, 30, '#ffffff', col);
  return toImage(k);
}

function count(n) {
  const k = canvas(36, 20);
  haloText(k.ctx, n, 18, 10.5, 12, 700);
  return toImage(k);
}

const glyphUrls = new Map();
/** Mode glyph (as in the stop tiles) as an image URL, for use in popups. */
export function modeGlyphUrl(mode, size = 24) {
  const key = mode + '|' + size;
  if (!glyphUrls.has(key)) {
    const { c, ctx } = canvas(size, size);
    drawGlyph(ctx, MODE_COLOURS[mode] ? mode : 'other', 0, 0, size);
    glyphUrls.set(key, c.toDataURL());
  }
  return glyphUrls.get(key);
}

/** Build the image for an `rm-…` id, or null if the id is not ours. */
export function makeIcon(id) {
  const [kind, a = '', b = '', c = ''] = id.split('|');
  switch (kind) {
    case 'rm-dot':     return dot(a, 12);
    case 'rm-dotL':    return dot(a, 18);
    case 'rm-dotP':    return dot(a, 12, true);
    case 'rm-dotPL':   return dot(a, 18, true);
    case 'rm-pill':    return pill(a.split(',').filter(Boolean), b === '1', decodeURIComponent(c));
    case 'rm-tiles':   return tiles(a.split(',').filter(Boolean), decodeURIComponent(b));
    case 'rm-veh':     return vehicle(a);
    case 'rm-vehcode': return vehicleCode(decodeURIComponent(a));
    case 'rm-pin':     return pin(a);
    case 'rm-count':   return count(a);
    default:           return null;
  }
}
