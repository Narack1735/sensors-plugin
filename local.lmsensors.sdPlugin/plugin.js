#!/usr/bin/env node
'use strict';
// lm-sensors Monitor — OpenDeck / Stream Deck SDK plugin (Node.js >= 22, no npm deps).
// OpenDeck launches: node plugin.js -port N -pluginUUID U -registerEvent E -info JSON

const { readAll } = require('./lib/sensors');
const { render, toDataUrl, STYLES } = require('./lib/render');

const ACTION_UUID = 'local.lmsensors.sensor';
const HISTORY_MAX = 600;          // samples kept per sensor
const DEFAULT_INTERVAL = 1000;    // ms
const MIN_INTERVAL = 250;

// ---- self-test: `node plugin.js --check` -------------------------------------
if (process.argv.includes('--check')) {
  (async () => {
    const fs = require('node:fs');
    const ok = (b) => (b ? 'OK  ' : 'FAIL');
    console.log(`Node.js ${process.version} ${ok(Number(process.versions.node.split('.')[0]) >= 22)} (needs 22+)`);
    console.log(`WebSocket client      ${ok(typeof WebSocket !== 'undefined')}`);
    for (const f of ['/proc/stat', '/proc/meminfo']) {
      try { fs.accessSync(f, fs.constants.R_OK); console.log(`${f.padEnd(21)} OK   readable`); }
      catch (e) { console.log(`${f.padEnd(21)} FAIL ${e.code}`); }
    }
    const { readAll } = require('./lib/sensors');
    await readAll();                       // primes the CPU-load delta
    await new Promise((r) => setTimeout(r, 500));
    const { source, readings } = await readAll();
    console.log(`Sources: ${source}, /proc\n`);
    for (const r of readings) console.log(`  ${r.chip.padEnd(22)} ${r.label.padEnd(18)} ${String(+r.value.toFixed(2)).padStart(9)} ${r.unit}`);
    if (!readings.some((r) => r.chip !== 'cpu' && r.chip !== 'memory')) console.log('\n  No hardware sensors found: install lm-sensors and run `sudo sensors-detect`.');
  })();
  return;
}

// ---- args -------------------------------------------------------------------
const args = {};
for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^-+/, '')] = process.argv[i + 1];
if (!args.port || !args.pluginUUID) {
  console.error('Usage: node plugin.js -port <port> -pluginUUID <uuid> -registerEvent <event> -info <json>');
  process.exit(1);
}
if (typeof WebSocket === 'undefined') {
  console.error(`[lmsensors] Node ${process.version} has no global WebSocket; Node.js 22 or newer is required.`);
  process.exit(1);
}

// ---- state ------------------------------------------------------------------
/** context -> { action, controller, settings, lastImage } */
const instances = new Map();
/** sensor id -> { history: number[], peak: number } */
const series = new Map();
/** latest readings, by id */
let latest = new Map();
let latestList = [];
let source = 'lm-sensors';

let ws;
const send = (obj) => { if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj)); };
const log = (...a) => console.log('[lmsensors]', ...a);

// ---- helpers ----------------------------------------------------------------
const numOrU = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? undefined : Number(v));
const cToF = (c) => (c * 9) / 5 + 32;

function defaultSensorId() {
  const temps = latestList.filter((r) => r.kind === 'temp');
  const cpu = temps.find((r) => /^(k10temp|coretemp|zenpower|cpu_thermal)/.test(r.chip) && /tctl|tdie|package|cpu/i.test(r.label));
  return (cpu || temps[0] || latestList[0] || {}).id;
}

function niceCeil(v) {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

/** Build the view model for one key. */
function viewFor(inst) {
  const st = inst.settings || {};
  const style = STYLES.includes(st.style) ? st.style : 'gauge';
  const r = st.sensorId ? latest.get(st.sensorId) : undefined;
  const histLen = Math.max(10, Math.min(HISTORY_MAX, Number(st.historyLength) || 60));

  if (!st.sensorId) return { style, state: { label: 'Select sensor', value: null, unit: '', min: 0, max: 1, history: [] } };
  if (!r) return { style, state: { label: st.label || 'Not found', value: null, unit: '', min: 0, max: 1, history: [], error: latest.size ? 'Not found' : 'No sensors' } };

  const ser = series.get(r.id) || { history: [], peak: Number.isFinite(r.value) ? r.value : 0 };
  const fahrenheit = r.kind === 'temp' && !!st.fahrenheit;
  const conv = fahrenheit ? cToF : (x) => x;

  // scale: user value > sensor limits > sensible per-kind default
  let min = numOrU(st.min), max = numOrU(st.max);
  // Percentages graph on a fixed 0-100 scale unless the user sets one; others auto-fit to recent history.
  const fixedScale = (min !== undefined && max !== undefined) || ((r.kind === 'util' || r.kind === 'fanpct') && min === undefined && max === undefined);
  if (min === undefined) min = r.kind === 'temp' ? conv(20) : 0;
  if (max === undefined) {
    switch (r.kind) {
      case 'temp': max = conv(r.crit ?? r.max ?? 100); break;
      case 'humidity': case 'pwm': max = 100; break;
      case 'voltage': max = r.max ?? niceCeil(Math.abs(ser.peak) * 1.25); break;
      case 'fps': max = niceCeil(Math.max(ser.peak * 1.1, 60)); break;
      default: max = r.max ?? niceCeil(Math.max(ser.peak * 1.1, r.kind === 'fan' ? 1000 : 1));
    }
  }
  if (max <= min) max = min + 1;

  let warn = numOrU(st.warn), crit = numOrU(st.crit);
  if (warn === undefined && r.kind === 'temp' && r.max !== undefined) warn = conv(r.max);
  if (crit === undefined && r.kind === 'temp' && r.crit !== undefined) crit = conv(r.crit);

  return {
    style,
    state: {
      label: st.label || r.label,
      value: Number.isFinite(r.value) ? conv(r.value) : null,
      error: Number.isFinite(r.value) ? undefined : r.status,
      invert: r.kind === 'fps', // for FPS, warn/crit mean at-or-below
      unit: fahrenheit ? '°F' : r.unit,
      min, max, warn, crit, fixedScale,
      color: st.color || undefined,
      history: Number.isFinite(r.value) ? ser.history.slice(-histLen).map(conv) : [],
    },
  };
}

function draw(context, force = false) {
  const inst = instances.get(context);
  if (!inst) return;
  const { style, state } = viewFor(inst);
  const img = toDataUrl(render(style, state, inst.controller));
  if (!force && img === inst.lastImage) return;
  inst.lastImage = img;
  send({ event: 'setImage', context, payload: { image: img, target: 0 } });
}

function sendSensorList(context) {
  send({
    event: 'sendToPropertyInspector',
    action: ACTION_UUID,
    context,
    payload: {
      type: 'sensors',
      source,
      sensors: latestList.map(({ id, chip, adapter, label, kind, unit, value, max, crit, status }) => ({ id, chip, adapter, label, kind, unit, value, max, crit, status })),
    },
  });
}

function saveSettings(context, patch) {
  const inst = instances.get(context);
  if (!inst) return;
  inst.settings = { ...inst.settings, ...patch };
  send({ event: 'setSettings', context, payload: inst.settings });
}

// ---- polling ----------------------------------------------------------------
let timer = null;
let polling = false;
let piContext = null;

function pollInterval() {
  let ms = Infinity;
  for (const i of instances.values()) ms = Math.min(ms, Number(i.settings?.interval) || DEFAULT_INTERVAL);
  return Math.max(MIN_INTERVAL, Number.isFinite(ms) ? ms : DEFAULT_INTERVAL);
}

async function poll() {
  if (polling) return;
  polling = true;
  try {
    const res = await readAll();
    source = res.source;
    latestList = res.readings;
    latest = new Map(res.readings.map((r) => [r.id, r]));
    for (const r of res.readings) {
      if (!Number.isFinite(r.value)) continue; // e.g. FPS while no game is running
      let s = series.get(r.id);
      if (!s) series.set(r.id, (s = { history: [], peak: r.value }));
      s.history.push(r.value);
      if (s.history.length > HISTORY_MAX) s.history.splice(0, s.history.length - HISTORY_MAX);
      s.peak = Math.max(s.peak, r.value);
    }
    for (const [ctx, inst] of instances) {
      if (!inst.settings?.sensorId && latestList.length) {
        const id = defaultSensorId();
        if (id) saveSettings(ctx, { sensorId: id });
      }
      draw(ctx);
    }
  } catch (e) {
    console.error('[lmsensors] poll failed:', e);
  } finally {
    polling = false;
  }
}

function schedule() {
  clearTimeout(timer);
  timer = null;
  if (!instances.size) return;
  const tick = async () => {
    await poll();
    if (instances.size) timer = setTimeout(tick, pollInterval());
  };
  timer = setTimeout(tick, 0);
}

// ---- events -----------------------------------------------------------------
function onMessage(msg) {
  const { event, context, payload = {} } = msg;
  switch (event) {
    case 'willAppear':
      instances.set(context, { action: msg.action, controller: payload.controller || 'Keypad', settings: payload.settings || {}, lastImage: null });
      if (instances.size === 1) schedule(); else draw(context, true);
      break;

    case 'willDisappear':
      instances.delete(context);
      if (!instances.size) schedule(); // stops the loop
      break;

    case 'didReceiveSettings': {
      const inst = instances.get(context);
      if (inst) { inst.settings = payload.settings || {}; draw(context, true); }
      break;
    }

    case 'keyDown':
    case 'keyUp': {
      if (event === 'keyUp') break;
      const inst = instances.get(context);
      if (!inst) break;
      const cur = STYLES.indexOf(inst.settings.style || 'gauge');
      saveSettings(context, { style: STYLES[(cur + 1) % STYLES.length] });
      draw(context, true);
      break;
    }

    case 'dialRotate': {
      // Rotate the dial to step through all sensors.
      const inst = instances.get(context);
      if (!inst || !latestList.length) break;
      const idx = latestList.findIndex((r) => r.id === inst.settings.sensorId);
      const n = latestList.length;
      const next = latestList[(((idx < 0 ? 0 : idx) + Math.sign(payload.ticks || 1)) % n + n) % n];
      saveSettings(context, { sensorId: next.id, label: '' });
      draw(context, true);
      break;
    }

    case 'dialDown':
    case 'dialPress': {
      if (event === 'dialPress' && payload.pressed === false) break;
      const inst = instances.get(context);
      if (!inst) break;
      saveSettings(context, { fahrenheit: !inst.settings.fahrenheit });
      draw(context, true);
      break;
    }

    case 'propertyInspectorDidAppear':
      piContext = context;
      sendSensorList(context);
      break;

    case 'propertyInspectorDidDisappear':
      if (piContext === context) piContext = null;
      break;

    case 'sendToPlugin':
      if (payload.type === 'getSensors') sendSensorList(context);
      break;

    default:
      break;
  }
}

// Keep the PI's live values fresh while it is open.
setInterval(() => { if (piContext && instances.has(piContext)) sendSensorList(piContext); }, 2000).unref();

// ---- connection -------------------------------------------------------------
function connect() {
  ws = new WebSocket(`ws://127.0.0.1:${args.port}`);
  ws.addEventListener('open', () => {
    send({ event: args.registerEvent || 'registerPlugin', uuid: args.pluginUUID });
    log('registered with', args.pluginUUID);
  });
  ws.addEventListener('message', (ev) => {
    let msg;
    try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString()); } catch { return; }
    try { onMessage(msg); } catch (e) { console.error('[lmsensors] handler error:', e); }
  });
  ws.addEventListener('close', () => { log('socket closed, exiting'); process.exit(0); });
  ws.addEventListener('error', (e) => console.error('[lmsensors] socket error:', e.message || e));
}

connect();
