'use strict';
// Kernel statistics that are not hardware sensors (so lm-sensors doesn't have them).
// CPU load = share of non-idle time across all cores since the previous poll, from /proc/stat.

const fs = require('node:fs/promises');

let prev = null; // { busy, total }

async function sampleCpu() {
  const text = await fs.readFile('/proc/stat', 'utf8');
  // "cpu  user nice system idle iowait irq softirq steal guest guest_nice"
  const f = text.slice(0, text.indexOf('\n')).trim().split(/\s+/).slice(1).map(Number);
  const [user, nice, system, idle, iowait = 0, irq = 0, softirq = 0, steal = 0] = f;
  const idleAll = idle + iowait;
  const total = user + nice + system + idleAll + irq + softirq + steal; // guest time is already inside user/nice
  return { busy: total - idleAll, total };
}

/** @returns {Promise<import('./sensors').Reading[]>} */
async function readSystem() {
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
    return [];
  }
}

module.exports = { readSystem };
