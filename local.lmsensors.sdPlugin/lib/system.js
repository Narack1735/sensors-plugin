'use strict';
// Kernel statistics that are not hardware sensors (so lm-sensors doesn't have them).
//   CPU load: share of non-idle time across all cores since the previous poll (/proc/stat)
//   RAM:      MemTotal - MemAvailable, i.e. what `free` reports as "used" (/proc/meminfo)
// Both files are world-readable (mode 0444) on every Linux kernel; no special permissions needed.

const fs = require('node:fs/promises');

const PROC = process.env.LMSENSORS_PROC || '/proc';
const warned = new Set();
function warnOnce(what, e) {
  if (warned.has(what)) return;
  warned.add(what);
  console.error(`[lmsensors] cannot read ${PROC}/${what}: ${e.code || ''} ${e.message}`);
}

let prev = null; // { busy, total }

async function sampleCpu() {
  const text = await fs.readFile(`${PROC}/stat`, 'utf8');
  // "cpu  user nice system idle iowait irq softirq steal guest guest_nice"
  const f = text.slice(0, text.indexOf('\n')).trim().split(/\s+/).slice(1).map(Number);
  const [user, nice, system, idle, iowait = 0, irq = 0, softirq = 0, steal = 0] = f;
  const idleAll = idle + iowait;
  const total = user + nice + system + idleAll + irq + softirq + steal; // guest time is already inside user/nice
  return { busy: total - idleAll, total };
}

async function readCpu() {
  try {
    let cur = await sampleCpu();
    if (!prev) {
      // First call has nothing to compare against; take a short second sample.
      prev = cur;
      await new Promise((r) => setTimeout(r, 200));
      cur = await sampleCpu();
    }
    const dTotal = cur.total - prev.total;
    const dBusy = cur.busy - prev.busy;
    prev = cur;
    if (dTotal <= 0) return [];
    const load = Math.max(0, Math.min(100, (dBusy / dTotal) * 100));
    return [{ id: 'cpu/CPU Load', chip: 'cpu', adapter: 'all cores', label: 'CPU Load', kind: 'util', unit: '%', value: load, max: 100 }];
  } catch (e) {
    warnOnce('stat', e);
    return [];
  }
}

async function readMem() {
  try {
    const text = await fs.readFile(`${PROC}/meminfo`, 'utf8');
    const kb = {};
    for (const line of text.split('\n')) {
      const m = /^(\w+):\s+(\d+)/.exec(line);
      if (m) kb[m[1]] = Number(m[2]);
    }
    const out = [];
    const GiB = 1024 * 1024; // kB per GiB
    if (kb.MemTotal) {
      // MemAvailable exists since Linux 3.14; estimate it on anything older.
      const avail = kb.MemAvailable ?? (kb.MemFree + (kb.Buffers || 0) + (kb.Cached || 0));
      const used = Math.max(0, kb.MemTotal - avail);
      out.push(
        { id: 'memory/RAM Used', chip: 'memory', adapter: 'system RAM', label: 'RAM Used', kind: 'memory', unit: 'GiB', value: used / GiB, max: kb.MemTotal / GiB },
        { id: 'memory/RAM Usage', chip: 'memory', adapter: 'system RAM', label: 'RAM Usage', kind: 'util', unit: '%', value: (used / kb.MemTotal) * 100, max: 100 },
      );
    }
    if (kb.SwapTotal) {
      const used = Math.max(0, kb.SwapTotal - (kb.SwapFree || 0));
      out.push({ id: 'memory/Swap Used', chip: 'memory', adapter: 'system RAM', label: 'Swap Used', kind: 'memory', unit: 'GiB', value: used / GiB, max: kb.SwapTotal / GiB });
    }
    return out;
  } catch (e) {
    warnOnce('meminfo', e);
    return [];
  }
}

/** @returns {Promise<import('./sensors').Reading[]>} */
async function readSystem() {
  const [cpu, mem] = await Promise.all([readCpu(), readMem()]);
  return [...cpu, ...mem];
}

module.exports = { readSystem };
