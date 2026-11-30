'use strict';
// Game FPS from MangoHud CSV logs. Linux has no system-wide FPS counter, so games run with
// MangoHud configured to log into FPS_DIR, and this module reads the newest log as it grows.
//
// MangoHud config (e.g. ~/.config/MangoHud/wine-StarCitizen.conf):
//   output_folder=~/.local/share/opendeck-fps
//   autostart_log=1
//   log_interval=100
//   alpha=0              # hide the overlay; don't use no_display (MangoHud 0.8.2 then never starts logging)
//   background_alpha=0
//
// Each data row: fps,frametime,cpu_load,...,elapsed  (frametime in ms, elapsed in ns since logging began)

const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const FPS_DIR = process.env.LMSENSORS_FPS_DIR || path.join(os.homedir(), '.local/share/opendeck-fps');
const STALE_MS = 3000;            // newest log not written for this long => no game running
const WINDOW_NS = 1e9;            // average over the last second of samples
const TAIL_BYTES = 16 * 1024;
const KEEP_MS = 24 * 3600 * 1000; // delete MangoHud logs older than a day
// Only files MangoHud itself names: <program>_YYYY-MM-DD_HH-MM-SS[_summary].csv
const LOG_RE = /^(.+)_(\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2})(_summary)?\.csv$/;

try { fsSync.mkdirSync(FPS_DIR, { recursive: true }); } catch (e) {
  console.error(`[lmsensors] cannot create ${FPS_DIR}: ${e.message}`);
}

let lastCleanup = 0;
async function cleanup(files) {
  if (Date.now() - lastCleanup < 3600_000) return;
  lastCleanup = Date.now();
  for (const f of files) {
    if (Date.now() - f.mtimeMs > KEEP_MS) {
      try { await fs.unlink(f.path); } catch { /* ignore */ }
    }
  }
}

async function listLogs() {
  let names;
  try { names = await fs.readdir(FPS_DIR); } catch { return []; }
  const out = [];
  for (const name of names) {
    const m = LOG_RE.exec(name);
    if (!m) continue;
    try {
      const st = await fs.stat(path.join(FPS_DIR, name));
      out.push({ name, path: path.join(FPS_DIR, name), game: m[1], summary: !!m[3], mtimeMs: st.mtimeMs, size: st.size });
    } catch { /* vanished */ }
  }
  return out;
}

async function readTail(file, size) {
  const fh = await fs.open(file, 'r');
  try {
    const len = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, size - len);
    return buf.toString('utf8');
  } finally {
    await fh.close();
  }
}

/** Parse data rows -> [{fps, frametime, elapsed}] (skips headers and partial lines). */
function parseRows(text) {
  const rows = [];
  for (const line of text.split('\n')) {
    const c = line.split(',');
    if (c.length < 16) continue;
    const fps = Number(c[0]), frametime = Number(c[1]), elapsed = Number(c[c.length - 1]);
    if (!Number.isFinite(fps) || !Number.isFinite(frametime) || frametime <= 0 || !Number.isFinite(elapsed)) continue;
    rows.push({ fps, frametime, elapsed });
  }
  return rows;
}

function prettyGame(name) {
  return name.replace(/([a-z])([A-Z])/g, '$1 $2'); // StarCitizen -> Star Citizen
}

/** @returns {Promise<import('./sensors').Reading[]>} */
async function readFps() {
  const logs = await listLogs();
  cleanup(logs);
  const live = logs.filter((l) => !l.summary).sort((a, b) => b.mtimeMs - a.mtimeMs)[0];

  const base = { chip: 'fps', adapter: 'MangoHud' };
  const idle = (status) => [
    { ...base, id: 'fps/FPS', label: 'FPS', kind: 'fps', unit: 'FPS', value: null, status },
    { ...base, id: 'fps/Frame time', label: 'Frame time', kind: 'frametime', unit: 'ms', value: null, status },
  ];
  if (!live || Date.now() - live.mtimeMs > STALE_MS) return idle('No game');

  let rows;
  try { rows = parseRows(await readTail(live.path, live.size)); } catch { return idle('No game'); }
  if (!rows.length) return idle('Starting…');

  const last = rows[rows.length - 1].elapsed;
  const recent = rows.filter((r) => last - r.elapsed < WINDOW_NS);
  const avgFrametime = recent.reduce((s, r) => s + r.frametime, 0) / recent.length;
  const adapter = prettyGame(live.game);
  return [
    { ...base, adapter, id: 'fps/FPS', label: 'FPS', kind: 'fps', unit: 'FPS', value: 1000 / avgFrametime },
    { ...base, adapter, id: 'fps/Frame time', label: 'Frame time', kind: 'frametime', unit: 'ms', value: avgFrametime },
  ];
}

module.exports = { readFps, parseRows, FPS_DIR };
