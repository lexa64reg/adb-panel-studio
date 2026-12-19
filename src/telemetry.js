'use strict';
const fs = require('node:fs/promises');
const { quoteShell } = require('./adb');
const { catalogIssue } = require('./catalog-support');
const { setTimeout: delay } = require('node:timers/promises');
const round = x => Math.round(x * 10) / 10;
const metric = (s, re, scale = 1) => {
  const m = re.exec(s || '');
  return m ? round(Number(m[1]) / scale) : null;
};
function parseFrameStats(text) {
  const ticks = new Set();
  let vsyncColumn = 1;
  for (const l of (text || '').split('\n')) {
    if (/^Flags,/i.test(l)) {
      const index = l.split(',').findIndex(v => /^IntendedVsync$/i.test(v.trim()));
      if (index > 0) vsyncColumn = index;
      continue;
    }
    if (!/^0,\d+,/.test(l)) continue;
    const values = l.split(',');
    const vsync = +values[vsyncColumn];
    if (vsync > 0) ticks.add(vsync);
  }
  const sorted = [...ticks].sort((a, b) => a - b).slice(-120);
  if (sorted.length < 2) return null;
  const n = ((sorted.length - 1) * 1e9) / (sorted.at(-1) - sorted[0]);
  return n > 0 && n <= 300 ? round(n) : null;
}
function parseSample(raw, old, time = Date.now()) {
  const section = {};
  for (const block of raw.split('@@ADB_STUDIO_').slice(1)) {
    const [key, ...lines] = block.split(/\r?\n/);
    section[key] = lines.join('\n');
  }
  const m = section.MEM,
    b = section.BAT;
  const total = metric(m, /MemTotal:\s+(\d+)/, 1024);
  const free = metric(m, /MemAvailable:\s+(\d+)/, 1024);
  const cpu = /^cpu\s+([\d ]+)/m.exec(section.CPU)?.[1].trim().split(/\s+/).slice(0, 8).map(Number);
  const all = cpu?.reduce((a, v) => a + v, 0),
    idle = cpu?.length ? cpu[3] + (cpu[4] || 0) : null;
  const usage =
    old && old.all != null && all > old.all && idle >= old.idle
      ? round(100 * (1 - (idle - old.idle) / (all - old.all)))
      : metric(section.PROC, /([\d.]+)%\s+TOTAL/);
  const net = {};
  for (const match of (section.NET || '').matchAll(/^\s*([\w.-]+):\s+([\d \t]+)$/gm)) {
    const fields = match[2].trim().split(/\s+/).map(Number);
    if (match[1] !== 'lo' && fields.length >= 9) net[match[1]] = [fields[0], fields[8]];
  }
  if (!Object.keys(net).length) {
    for (const block of (section.NET || '').split(/(?=^\d+:\s)/m)) {
      const iface = /^\d+:\s+([\w.-]+)/.exec(block)?.[1];
      const rx = /RX:\s+bytes[^\n]*\n\s*(\d+)/i.exec(block);
      const tx = /TX:\s+bytes[^\n]*\n\s*(\d+)/i.exec(block);
      if (iface && iface !== 'lo' && rx && tx) net[iface] = [Number(rx[1]), Number(tx[1])];
    }
  }
  const diff = index => {
    const matching = Object.keys(net).filter(k => old?.net?.[k] && net[k][index] >= old.net[k][index]);
    if (!matching.length || old.time >= time) return null;
    return round(
      (matching.reduce((v, k) => v + net[k][index] - old.net[k][index], 0) * 1000) / (time - old.time) / 1024
    );
  };
  const temperatures = [...(section.TEMP || '').matchAll(/mValue=([-\d.]+).*?mName=([^,}]+)/g)]
    .slice(0, 22)
    .map(t => [t[2], Number(t[1])]);
  const battery = metric(b, /level:\s*(\d+)/),
    scale = metric(b, /scale:\s*(\d+)/);
  const current = metric(section.CURRENT, /^\s*(-?\d+)\s*$/, 1000);
  const stats = {
    cpu: usage,
    ram: total && free != null ? round(total - free) : null,
    free,
    battery: battery == null ? null : round((battery * 100) / (scale || 100)),
    voltage: metric(b, /voltage:\s*(\d+)/, 1000),
    current,
    temp: metric(b, /temperature:\s*(-?\d+)/, 10),
    download: diff(0),
    upload: diff(1),
    app: metric(section.APP, /(?:TOTAL PSS:|^ *TOTAL)\s+(\d+)/m, 1024),
    fps: parseFrameStats(section.FRAMES)
  };
  const rows = (section.PROC || '')
    .split('\n')
    .filter(l => /^\s*[\d.]+%\s+\d+\//.test(l))
    .sort((a, b) => parseFloat(b) - parseFloat(a))
    .slice(0, 24);
  return { stats, temperatures, processes: rows.join('\n'), time, all, idle, net };
}
async function sample(client, serial, pkg, old, signal) {
  const jobs = {
    CPU: 'head -n 1 /proc/stat',
    MEM: 'cat /proc/meminfo',
    BAT: 'dumpsys -t 3 battery',
    CURRENT: 'cat /sys/class/power_supply/battery/current_now',
    NET: '(cat /proc/net/dev || ip -s link)',
    TEMP: 'dumpsys -t 3 thermalservice',
    PROC: 'dumpsys -t 3 cpuinfo'
  };
  if (pkg && /^[\w.]+$/.test(pkg)) {
    jobs.APP = 'dumpsys -t 3 meminfo ' + quoteShell(pkg);
    jobs.FRAMES = 'dumpsys -t 3 gfxinfo ' + quoteShell(pkg) + ' framestats';
  }
  const script = Object.entries(jobs)
    .map(([k, cmd]) => 'echo @@ADB_STUDIO_' + k + '; ' + cmd + ' 2>/dev/null; echo')
    .join('; ');
  const result = await client.rawShell(serial, script, {
    quiet: true,
    signal,
    timeoutMs: 22000,
    captureLimit: 3500000
  });
  return parseSample(result.stdout, old);
}
function logLine(text) {
  const m = /^\s*(?:\d{2}-\d{2}\s+)?\d\d:\d\d:\d\d[.,]\d+\s+(\d+)\s+\d+\s+([VDIWEFA])\s+([^:]*):/.exec(text);
  return {
    text: text.slice(0, 8192),
    pid: m?.[1] || '',
    level: m?.[2] || '',
    tag: m?.[3]?.trim() || '',
    crash: /\b(?:FATAL EXCEPTION|ANR in|Fatal signal|AndroidRuntime: .*Exception)\b/i.test(text)
  };
}
function splitLog(emit) {
  let partial = '';
  return text => {
    const lines = (partial + text).split(/\r?\n/);
    partial = lines.pop().slice(-32768);
    for (const line of lines) if (line) emit(logLine(line));
  };
}
class RotatingLog {
  constructor(file, limit = 5 * 1024 * 1024) {
    this.file = file;
    this.limit = limit;
    this.bytes = 0;
    this.queue = Promise.resolve();
  }
  write(text) {
    this.queue = this.queue.then(async () => {
      const size = Buffer.byteLength(text);
      if (this.bytes + size > this.limit && this.bytes) {
        await fs.rename(this.file, this.file + '.1');
        this.bytes = 0;
      }
      await fs.appendFile(this.file, text, { flag: this.bytes ? 'a' : 'wx' });
      this.bytes += size;
    });
    return this.queue;
  }
}
async function followLog(client, serial, signal, emit, status) {
  while (!signal.aborted) {
    let output = false;
    const split = splitLog(emit);
    try {
      status('Подключение · ' + serial);
      const r = await client.run(['logcat', '-v', 'threadtime', '-T', '1'], {
        serial,
        timeoutMs: 0,
        signal,
        quiet: true,
        allowFailure: true,
        captureLimit: 2048,
        onChunk: (text, kind) => {
          if (kind !== 'stdout') return;
          if (!output) {
            output = true;
            status('Запись · ' + serial);
          }
          split(text);
        }
      });
      if (!output && /invalid option|unknown option|unrecognized option|permission denied/i.test(r.text))
        throw new Error(catalogIssue(r) || r.text);
    } catch (e) {
      if (signal.aborted) return;
      status(e.message);
    }
    if (signal.aborted) return;
    status('Нет потока · повтор через 3 с · ' + serial);
    await delay(3000, null, { signal }).catch(() => {});
  }
}
module.exports = { sample, parseSample, parseFrameStats, splitLog, logLine, RotatingLog, followLog };
