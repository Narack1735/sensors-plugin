'use strict';
// Reads hardware sensors. Primary source is `sensors -j` (lm-sensors), which
// applies the user's /etc/sensors3.conf labels and scaling. If the binary is
// missing or fails, falls back to reading /sys/class/hwmon directly.

const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { readNvidia } = require('./nvidia');
const { readSystem } = require('./system');
const { readFps } = require('./mangohud');

const SENSORS_BIN = process.env.LMSENSORS_BIN || 'sensors';

// lm-sensors subfeature prefix -> kind, unit, divisor for raw sysfs values
const KINDS = {
  temp:     { kind: 'temp',     unit: '°C',  div: 1000 },
  fan:      { kind: 'fan',      unit: 'RPM', div: 1 },
  in:       { kind: 'voltage',  unit: 'V',   div: 1000 },
  curr:     { kind: 'current',  unit: 'A',   div: 1000 },
  power:    { kind: 'power',    unit: 'W',   div: 1e6 },
  energy:   { kind: 'energy',   unit: 'J',   div: 1e6 },
  humidity: { kind: 'humidity', unit: '%',   div: 1000 },
  freq:     { kind: 'freq',     unit: 'MHz', div: 1e6 },
  pwm:      { kind: 'pwm',      unit: '%',   div: 2.55 },
};

function kindOf(subName) {
  const m = /^([a-z]+?)\d*_/.exec(subName);
  return m && KINDS[m[1]] ? KINDS[m[1]] : null;
}

/**
 * @typedef {Object} Reading
 * @property {string} id       stable id: "chip/feature"
 * @property {string} chip     e.g. "k10temp-pci-00c3"
 * @property {string} adapter  e.g. "PCI adapter"
 * @property {string} label    e.g. "Tctl"
 * @property {string} kind     temp | fan | voltage | ...
 * @property {string} unit
 * @property {number} value
 * @property {number=} max     sensor-reported max / high limit
 * @property {number=} crit    sensor-reported critical limit
 * @property {number=} min
 */

function parseSensorsJson(json) {
  /** @type {Reading[]} */
  const out = [];
  for (const [chip, chipData] of Object.entries(json)) {
    if (!chipData || typeof chipData !== 'object') continue;
    const adapter = chipData.Adapter || '';
    for (const [feature, subs] of Object.entries(chipData)) {
      if (feature === 'Adapter' || !subs || typeof subs !== 'object') continue;
      const inputKey = Object.keys(subs).find((k) => k.endsWith('_input'));
      if (!inputKey) continue;
      const k = kindOf(inputKey);
      if (!k) continue;
      const pick = (suffix) => {
        const key = Object.keys(subs).find((s) => s.endsWith(suffix));
        const v = key != null ? subs[key] : undefined;
        return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
      };
      const value = subs[inputKey];
      if (typeof value !== 'number' || !Number.isFinite(value)) continue;
      out.push({
        id: `${chip}/${feature}`,
        chip, adapter, label: feature,
        kind: k.kind, unit: k.unit, value,
        max: pick('_max') ?? pick('_high'),
        crit: pick('_crit'),
        min: pick('_min'),
      });
    }
  }
  return out;
}

function readViaSensorsBinary() {
  return new Promise((resolve, reject) => {
    execFile(SENSORS_BIN, ['-j'], { timeout: 4000, maxBuffer: 4 << 20 }, (err, stdout) => {
      // `sensors` may exit non-zero when one chip fails but still print good JSON.
      if (!stdout || !stdout.trim()) return reject(err || new Error('empty output from sensors'));
      try {
        resolve(parseSensorsJson(JSON.parse(stdout)));
      } catch (e) {
        reject(e);
      }
    });
  });
}

async function readFileTrim(p) {
  try { return (await fs.readFile(p, 'utf8')).trim(); } catch { return undefined; }
}

async function readViaHwmon(root = '/sys/class/hwmon') {
  /** @type {Reading[]} */
  const out = [];
  let dirs;
  try { dirs = await fs.readdir(root); } catch { return out; }
  for (const d of dirs) {
    const dir = path.join(root, d);
    const name = (await readFileTrim(path.join(dir, 'name'))) || d;
    let files;
    try { files = await fs.readdir(dir); } catch { continue; }
    const chip = `${name}-${d}`;
    for (const f of files) {
      const m = /^([a-z]+)(\d+)_input$/.exec(f);
      if (!m || !KINDS[m[1]]) continue;
      const k = KINDS[m[1]];
      const base = `${m[1]}${m[2]}`;
      const raw = Number(await readFileTrim(path.join(dir, f)));
      if (!Number.isFinite(raw)) continue;
      const num = async (suffix) => {
        const v = Number(await readFileTrim(path.join(dir, `${base}_${suffix}`)));
        return Number.isFinite(v) && v !== 0 ? v / k.div : undefined;
      };
      const label = (await readFileTrim(path.join(dir, `${base}_label`))) || base;
      out.push({
        id: `${chip}/${label}`,
        chip, adapter: 'hwmon', label,
        kind: k.kind, unit: k.unit, value: raw / k.div,
        max: await num('max'), crit: await num('crit'), min: await num('min'),
      });
    }
  }
  return out;
}

let warnedFallback = false;

async function readHwSensors() {
  try {
    return { source: 'lm-sensors', readings: await readViaSensorsBinary() };
  } catch (e) {
    if (!warnedFallback) {
      console.error(`[lmsensors] "${SENSORS_BIN} -j" failed (${e.message}); falling back to /sys/class/hwmon`);
      warnedFallback = true;
    }
    return { source: 'hwmon', readings: await readViaHwmon() };
  }
}

/** @returns {Promise<{source: string, readings: Reading[]}>} */
async function readAll() {
  const [hw, gpu, sys, fps] = await Promise.all([readHwSensors(), readNvidia(), readSystem(), readFps()]);
  return {
    source: gpu.length ? `${hw.source} + nvidia-smi` : hw.source,
    readings: [...fps, ...sys, ...gpu, ...hw.readings],
  };
}

module.exports = { readAll, parseSensorsJson, readViaHwmon };
