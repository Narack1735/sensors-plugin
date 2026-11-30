'use strict';
// Draws key / dial images as SVG. OpenDeck rasterises SVG data URLs in its
// UI canvas and forwards a JPEG to the hardware, so no image library is needed.

const FONT = "'DejaVu Sans','Liberation Sans','Noto Sans',sans-serif";
const C = {
  bg: '#14161c',
  track: '#2a2f3a',
  text: '#eef0f5',
  sub: '#8f97aa',
  ok: '#3ecf8e',
  warn: '#f5b83d',
  crit: '#ef5350',
  grid: '#232833',
};

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const clamp01 = (t) => Math.max(0, Math.min(1, t));
const r1 = (n) => Math.round(n * 10) / 10;

/** Format a value for display. Returns {num, unit}. */
function formatValue(value, unit) {
  if (value == null || !Number.isFinite(value)) return { num: '--', unit };
  let num;
  switch (unit) {
    case 'RPM': case '%': case 'MHz': num = String(Math.round(value)); break;
    case 'FPS': num = value < 10 ? value.toFixed(1) : String(Math.round(value)); break;
    case 'V': case 'A': num = Math.abs(value) < 10 ? value.toFixed(2) : value.toFixed(1); break;
    case '°C': case '°F': num = Math.abs(value) < 100 ? value.toFixed(1) : String(Math.round(value)); break;
    default: num = Math.abs(value) < 10 ? value.toFixed(2) : Math.abs(value) < 100 ? value.toFixed(1) : String(Math.round(value));
  }
  return { num, unit };
}

function levelColor(v, warn, crit, color, invert) {
  const bad = (lim) => Number.isFinite(lim) && (invert ? v <= lim : v >= lim);
  if (bad(crit)) return C.crit;
  if (bad(warn)) return C.warn;
  return color || C.ok;
}

/** Shrink a font size so `text` fits in `width` (rough average glyph width). */
function fit(text, size, width, ratio = 0.6) {
  const w = text.length * size * ratio;
  return w > width ? Math.max(8, Math.floor(size * width / w)) : size;
}

function wrap(w, h, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    `<rect width="${w}" height="${h}" fill="${C.bg}"/>${body}</svg>`;
}

function polar(cx, cy, r, deg) {
  const a = (deg * Math.PI) / 180;
  return [r1(cx + r * Math.cos(a)), r1(cy + r * Math.sin(a))];
}

function arc(cx, cy, r, a0, a1) {
  const [x0, y0] = polar(cx, cy, r, a0);
  const [x1, y1] = polar(cx, cy, r, a1);
  const large = a1 - a0 > 180 ? 1 : 0;
  return `M${x0} ${y0} A${r} ${r} 0 ${large} 1 ${x1} ${y1}`;
}

/**
 * @param {object} s  view state
 * @param {string} s.label
 * @param {number|null} s.value
 * @param {string} s.unit
 * @param {number} s.min  scale min
 * @param {number} s.max  scale max
 * @param {number=} s.warn
 * @param {number=} s.crit
 * @param {number[]} s.history
 * @param {string=} s.color
 * @param {string=} s.error
 */
function gauge(s) {
  const W = 144, cx = 72, cy = 76, r = 50, a0 = 150, a1 = 390;
  const t = s.value == null ? 0 : clamp01((s.value - s.min) / (s.max - s.min || 1));
  const col = s.value == null ? C.sub : levelColor(s.value, s.warn, s.crit, s.color, s.invert);
  const { num, unit } = formatValue(s.value, s.unit);
  let ticks = '';
  for (const lim of [s.warn, s.crit]) {
    if (!Number.isFinite(lim)) continue;
    const tl = clamp01((lim - s.min) / (s.max - s.min || 1));
    const [x0, y0] = polar(cx, cy, r - 9, a0 + 240 * tl);
    const [x1, y1] = polar(cx, cy, r + 9, a0 + 240 * tl);
    ticks += `<line x1="${x0}" y1="${y0}" x2="${x1}" y2="${y1}" stroke="${lim === s.crit ? C.crit : C.warn}" stroke-width="2.5"/>`;
  }
  const fg = t > 0.002 ? `<path d="${arc(cx, cy, r, a0, a0 + 240 * t)}" fill="none" stroke="${col}" stroke-width="13" stroke-linecap="round"/>` : '';
  const numSize = fit(num, 30, 70);
  return wrap(W, W,
    `<path d="${arc(cx, cy, r, a0, a1)}" fill="none" stroke="${C.track}" stroke-width="13" stroke-linecap="round"/>` +
    fg + ticks +
    `<text x="${cx}" y="${cy + 8}" font-family="${FONT}" font-size="${numSize}" font-weight="700" fill="${C.text}" text-anchor="middle">${esc(num)}</text>` +
    `<text x="${cx}" y="${cy + 28}" font-family="${FONT}" font-size="15" fill="${C.sub}" text-anchor="middle">${esc(unit)}</text>` +
    `<text x="${cx}" y="136" font-family="${FONT}" font-size="${fit(s.label, 17, 132)}" font-weight="600" fill="${C.text}" text-anchor="middle">${esc(s.error || s.label)}</text>`);
}

function sparkPath(history, x, y, w, h, lo, hi) {
  if (history.length < 2) return null;
  const n = history.length;
  const pts = history.map((v, i) => {
    const px = x + (w * i) / (n - 1);
    const py = y + h - h * clamp01((v - lo) / (hi - lo || 1));
    return [r1(px), r1(py)];
  });
  const line = 'M' + pts.map((p) => p.join(' ')).join(' L');
  const area = `${line} L${pts[n - 1][0]} ${y + h} L${pts[0][0]} ${y + h} Z`;
  return { line, area };
}

/** Graph scale: fixed if user set min/max, otherwise fit history with padding. */
function graphScale(s) {
  if (s.fixedScale) return [s.min, s.max];
  const vals = s.history.filter(Number.isFinite);
  if (!vals.length) return [s.min, s.max];
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const pad = Math.max((hi - lo) * 0.15, Math.abs(hi) * 0.02, 0.5);
  return [lo - pad, hi + pad];
}

function graph(s, W = 144, H = 144) {
  const col = s.value == null ? C.sub : levelColor(s.value, s.warn, s.crit, s.color, s.invert);
  const { num, unit } = formatValue(s.value, s.unit);
  const wide = W > H;
  const gx = wide ? 92 : 6, gy = wide ? 10 : 58, gw = wide ? W - 98 : W - 12, gh = wide ? H - 20 : 56;
  const [lo, hi] = graphScale(s);
  const sp = sparkPath(s.history, gx, gy, gw, gh, lo, hi);
  let grid = '';
  for (let i = 0; i <= 2; i++) {
    const yy = r1(gy + (gh * i) / 2);
    grid += `<line x1="${gx}" y1="${yy}" x2="${gx + gw}" y2="${yy}" stroke="${C.grid}" stroke-width="1"/>`;
  }
  let warnLine = '';
  if (Number.isFinite(s.warn) && s.warn > lo && s.warn < hi) {
    const yy = r1(gy + gh - gh * ((s.warn - lo) / (hi - lo)));
    warnLine = `<line x1="${gx}" y1="${yy}" x2="${gx + gw}" y2="${yy}" stroke="${C.warn}" stroke-width="1.5" stroke-dasharray="4 3"/>`;
  }
  const gradId = 'g';
  const body =
    `<defs><linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity="0.55"/><stop offset="1" stop-color="${col}" stop-opacity="0.05"/></linearGradient></defs>` +
    grid + warnLine +
    (sp ? `<path d="${sp.area}" fill="url(#${gradId})"/><path d="${sp.line}" fill="none" stroke="${col}" stroke-width="2.5" stroke-linejoin="round"/>` : '');
  if (wide) {
    return wrap(W, H, body +
      `<text x="8" y="26" font-family="${FONT}" font-size="${fit(s.label, 15, 82)}" font-weight="600" fill="${C.sub}">${esc(s.error || s.label)}</text>` +
      `<text x="8" y="66" font-family="${FONT}" font-size="${fit(num, 30, 82)}" font-weight="700" fill="${C.text}">${esc(num)}</text>` +
      `<text x="8" y="88" font-family="${FONT}" font-size="14" fill="${C.sub}">${esc(unit)}</text>`);
  }
  const numSize = fit(num + unit, 32, 132);
  return wrap(W, H, body +
    `<text x="8" y="40" font-family="${FONT}" font-size="${numSize}" font-weight="700" fill="${C.text}">${esc(num)}<tspan font-size="${Math.round(numSize * 0.5)}" fill="${C.sub}" dx="3">${esc(unit)}</tspan></text>` +
    `<text x="72" y="137" font-family="${FONT}" font-size="${fit(s.label, 16, 132)}" font-weight="600" fill="${C.text}" text-anchor="middle">${esc(s.error || s.label)}</text>`);
}

function bar(s) {
  const W = 144;
  const t = s.value == null ? 0 : clamp01((s.value - s.min) / (s.max - s.min || 1));
  const col = s.value == null ? C.sub : levelColor(s.value, s.warn, s.crit, s.color, s.invert);
  const { num, unit } = formatValue(s.value, s.unit);
  const bx = 12, by = 74, bw = 120, bh = 20;
  let marks = '';
  for (const lim of [s.warn, s.crit]) {
    if (!Number.isFinite(lim)) continue;
    const x = r1(bx + bw * clamp01((lim - s.min) / (s.max - s.min || 1)));
    marks += `<line x1="${x}" y1="${by - 4}" x2="${x}" y2="${by + bh + 4}" stroke="${lim === s.crit ? C.crit : C.warn}" stroke-width="2.5"/>`;
  }
  const fmtLim = (v) => (Number.isInteger(v) ? String(v) : formatValue(v, s.unit).num);
  const numSize = fit(num + unit, 36, 128);
  return wrap(W, W,
    `<text x="72" y="56" font-family="${FONT}" font-size="${numSize}" font-weight="700" fill="${C.text}" text-anchor="middle">${esc(num)}<tspan font-size="${Math.round(numSize * 0.45)}" fill="${C.sub}" dx="3">${esc(unit)}</tspan></text>` +
    `<rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="6" fill="${C.track}"/>` +
    (t > 0.002 ? `<rect x="${bx}" y="${by}" width="${r1(Math.max(bw * t, 8))}" height="${bh}" rx="6" fill="${col}"/>` : '') +
    marks +
    `<text x="${bx}" y="112" font-family="${FONT}" font-size="11" fill="${C.sub}">${esc(fmtLim(s.min))}</text>` +
    `<text x="${bx + bw}" y="112" font-family="${FONT}" font-size="11" fill="${C.sub}" text-anchor="end">${esc(fmtLim(s.max))}</text>` +
    `<text x="72" y="136" font-family="${FONT}" font-size="${fit(s.label, 17, 132)}" font-weight="600" fill="${C.text}" text-anchor="middle">${esc(s.error || s.label)}</text>`);
}

const STYLES = ['gauge', 'graph', 'bar'];

/** @returns {string} SVG markup */
function render(style, state, controller) {
  if (controller === 'Encoder') return graph(state, 200, 100);
  if (style === 'graph') return graph(state);
  if (style === 'bar') return bar(state);
  return gauge(state);
}

const toDataUrl = (svg) => 'data:image/svg+xml;base64,' + Buffer.from(svg, 'utf8').toString('base64');

module.exports = { render, toDataUrl, formatValue, STYLES };
