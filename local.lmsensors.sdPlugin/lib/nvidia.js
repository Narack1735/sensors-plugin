'use strict';
// NVIDIA GPUs on the proprietary driver are invisible to lm-sensors / hwmon.
// This reads them through `nvidia-smi --query-gpu`, which ships with the driver.

const { execFile } = require('node:child_process');

const NVSMI_BIN = process.env.NVIDIA_SMI_BIN || 'nvidia-smi';
const RETRY_MS = 60_000; // when nvidia-smi is missing/broken, re-check this often

// [query field, label, kind, unit, transform]. Order matters: index and name come first.
const FULL = [
  ['index'], ['name'],
  ['temperature.gpu', 'GPU Temp', 'temp', '°C'],
  ['fan.speed', 'Fan', 'fanpct', '%'],
  ['power.draw', 'Power', 'power', 'W'],
  ['power.limit'],
  ['utilization.gpu', 'GPU Load', 'util', '%'],
  ['utilization.memory', 'Memory Ctrl Load', 'util', '%'],
  ['memory.used', 'VRAM Used', 'memory', 'GiB', (v) => v / 1024],
  ['memory.total'],
  ['clocks.gr', 'Core Clock', 'freq', 'MHz'],
  ['clocks.mem', 'Memory Clock', 'freq', 'MHz'],
  ['clocks.max.gr'],
  ['clocks.max.mem'],
];
// Used if the driver rejects a field in FULL (very old drivers).
const BASIC = FULL.filter(([f]) => ['index', 'name', 'temperature.gpu', 'fan.speed', 'power.draw', 'utilization.gpu', 'memory.used', 'memory.total'].includes(f));

let fields = FULL;
let disabledUntil = 0;
let warned = false;

function run(list) {
  return new Promise((resolve, reject) => {
    execFile(NVSMI_BIN, [`--query-gpu=${list.map((f) => f[0]).join(',')}`, '--format=csv,noheader,nounits'],
      { timeout: 4000 }, (err, stdout, stderr) => {
        if (err) return reject(Object.assign(err, { output: `${stdout}${stderr}` }));
        resolve(stdout);
      });
  });
}

const num = (s) => {
  const v = Number(String(s).trim());
  return s != null && String(s).trim() !== '' && Number.isFinite(v) ? v : undefined; // "[N/A]", "[Not Supported]" -> undefined
};

function parse(csv, list) {
  const out = [];
  for (const line of csv.split('\n')) {
    if (!line.trim()) continue;
    const cols = line.split(',').map((c) => c.trim());
    const row = Object.fromEntries(list.map(([f], i) => [f, cols[i]]));
    const chip = `nvidia-gpu${row.index}`;
    const adapter = row.name || 'NVIDIA GPU';
    const limits = {
      'power.draw': num(row['power.limit']),
      'memory.used': num(row['memory.total']) != null ? num(row['memory.total']) / 1024 : undefined,
      'clocks.gr': num(row['clocks.max.gr']),
      'clocks.mem': num(row['clocks.max.mem']),
      'fan.speed': 100, 'utilization.gpu': 100, 'utilization.memory': 100,
    };
    for (const [field, label, kind, unit, xf] of list) {
      if (!label) continue;
      const raw = num(row[field]);
      if (raw === undefined) continue;
      out.push({ id: `${chip}/${label}`, chip, adapter, label, kind, unit, value: xf ? xf(raw) : raw, max: limits[field] });
    }
  }
  return out;
}

/** @returns {Promise<import('./sensors').Reading[]>} [] when no NVIDIA GPU / driver */
async function readNvidia() {
  if (Date.now() < disabledUntil) return [];
  try {
    return parse(await run(fields), fields);
  } catch (e) {
    if (fields === FULL && /not a valid field|Invalid combination/i.test(e.output || '')) {
      console.error('[lmsensors] nvidia-smi rejected some fields; using the basic set');
      fields = BASIC;
      return readNvidia();
    }
    if (!warned) {
      console.error(`[lmsensors] nvidia-smi unavailable (${e.code === 'ENOENT' ? 'not installed' : (e.output || e.message).trim()}); retrying every ${RETRY_MS / 1000}s`);
      warned = true;
    }
    disabledUntil = Date.now() + RETRY_MS;
    return [];
  }
}

module.exports = { readNvidia, parse, FULL };
