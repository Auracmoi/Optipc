'use strict';

const os = require('node:os');
const si = require('systeminformation');
const { asArray } = require('./powershell');
const { createSession, sessionScript } = require('./ps-session');

// Processus dont l'arrêt planterait ou déstabiliserait Windows : on refuse de les terminer.
const PROTECTED_PROCESSES = new Set([
  'system', 'system idle process', 'idle', 'registry', 'secure system', 'memory compression',
  'smss.exe', 'csrss.exe', 'wininit.exe', 'winlogon.exe', 'services.exe', 'lsass.exe', 'lsaiso.exe',
  'svchost.exe', 'dwm.exe', 'fontdrvhost.exe', 'sihost.exe', 'ctfmon.exe', 'audiodg.exe',
  'msmpeng.exe', 'nissrv.exe', 'securityhealthservice.exe', 'wudfhost.exe', 'spoolsv.exe',
  // Linux / macOS (utile en développement)
  'systemd', 'init', 'kernel_task', 'launchd', 'windowserver',
]);

let lastProcessSnapshot = new Map(); // pid -> nom

async function getStaticInfo() {
  const [cpu, osInfo, mem, disks, graphics, time] = await Promise.all([
    si.cpu(),
    si.osInfo(),
    si.mem(),
    si.diskLayout().catch(() => []),
    si.graphics().catch(() => ({ controllers: [] })),
    Promise.resolve(si.time()),
  ]);
  return {
    cpu: {
      name: `${cpu.manufacturer} ${cpu.brand}`.trim(),
      cores: cpu.physicalCores,
      threads: cpu.cores,
      speedGHz: cpu.speed,
    },
    os: {
      name: osInfo.distro,
      release: osInfo.release,
      build: osInfo.build,
      arch: osInfo.arch,
    },
    memoryTotal: mem.total,
    disks: disks.map((d) => ({
      name: d.name,
      type: d.type, // 'SSD', 'HD', 'NVMe'…
      interfaceType: d.interfaceType,
      size: d.size,
    })),
    gpus: (graphics.controllers || []).map((g) => ({ model: g.model, vramMB: g.vram })),
    uptimeSeconds: time.uptime,
  };
}

// Lecture Windows en une seule demande : réseau à chaque fois, disques et température seulement si $q.slow.
const LIVE_SCRIPT = `
    $r.t = [Diagnostics.Stopwatch]::GetTimestamp() * 1000.0 / [Diagnostics.Stopwatch]::Frequency
    try { $r.net = @(Get-NetAdapterStatistics | ForEach-Object { @{ name = [string]$_.Name; rx = [double]$_.ReceivedBytes; tx = [double]$_.SentBytes } }) } catch {}
    if ($q.slow) {
      try { $r.disks = @(Get-CimInstance Win32_LogicalDisk | Where-Object { $_.Size -gt 0 } | ForEach-Object { @{ mount = [string]$_.Caption; fs = [string]$_.FileSystem; size = [double]$_.Size; free = [double]$_.FreeSpace } }) } catch {}
      try { $r.temps = @(Get-CimInstance MSAcpi_ThermalZoneTemperature -Namespace root/wmi | ForEach-Object { [double]$_.CurrentTemperature }) } catch {}
    }
`;

// Les disques et la température changent lentement : relus toutes les 30 secondes.
const SLOW_EVERY_MS = 30_000;

/** Débit total depuis le relevé précédent. Carte nouvelle ou compteur remis à zéro : comptée 0. */
function networkRate(previous, next) {
  const seconds = previous ? (next.t - previous.t) / 1000 : 0;
  if (!(seconds > 0)) return { rxPerSec: 0, txPerSec: 0 };
  const before = new Map(previous.net.map((n) => [n.name, n]));
  let rx = 0;
  let tx = 0;
  for (const n of next.net) {
    const old = before.get(n.name);
    if (!old) continue;
    rx += Math.max(0, n.rx - old.rx);
    tx += Math.max(0, n.tx - old.tx);
  }
  return { rxPerSec: rx / seconds, txPerSec: tx / seconds };
}

/** Température moyenne en °C à partir des dixièmes de kelvin de Windows, ou null. */
function averageTemperature(raw) {
  const values = asArray(raw).map((v) => (v - 2732) / 10);
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return mean > 0 ? round1(mean) : null;
}

/** Lecteur des mesures Windows. `request` interroge la session PowerShell (remplacé dans les tests). */
function createWindowsReader(request, now = Date.now) {
  let lastNet = null;
  let slowAt = -Infinity;
  let disks = [];
  let temperature = null;

  return async function read({ fresh = false } = {}) {
    const slow = fresh || now() - slowAt >= SLOW_EVERY_MS;
    let r;
    try {
      r = await request({ slow });
    } catch {
      if (slow) slowAt = now(); // un disque bloqué ne doit pas bloquer aussi les mesures suivantes
      // PowerShell indisponible : le processeur et la mémoire restent affichés, avec les derniers disques connus.
      return { disks, temperature, network: { rxPerSec: 0, txPerSec: 0 } };
    }
    if (slow) {
      const found = asArray(r.disks);
      if (found.length) {
        disks = found.map((d) => ({
          mount: d.mount,
          fs: d.mount,
          type: d.fs,
          size: d.size,
          used: d.size - d.free,
          free: d.free,
          percent: round1(((d.size - d.free) / d.size) * 100),
        }));
        slowAt = now();
      }
      temperature = averageTemperature(r.temps);
    }
    let network = { rxPerSec: 0, txPerSec: 0 };
    if (r.net) {
      const net = { t: r.t, net: asArray(r.net) };
      network = networkRate(lastNet, net);
      lastNet = net;
    }
    return { disks, temperature, network };
  };
}

async function readOther() {
  const [fs, net, temp] = await Promise.all([
    si.fsSize().catch(() => []),
    si.networkStats('*').catch(() => []),
    si.cpuTemperature().catch(() => ({ main: null })),
  ]);
  return {
    temperature: typeof temp.main === 'number' && temp.main > 0 ? round1(temp.main) : null,
    network: {
      rxPerSec: net.reduce((s, n) => s + (n.rx_sec > 0 ? n.rx_sec : 0), 0),
      txPerSec: net.reduce((s, n) => s + (n.tx_sec > 0 ? n.tx_sec : 0), 0),
    },
    disks: fs
      .filter((d) => d.size > 0)
      .map((d) => ({
        mount: d.mount,
        fs: d.fs,
        type: d.type,
        size: d.size,
        used: d.used,
        free: d.available,
        percent: round1(d.use),
      })),
  };
}

async function readMemory() {
  if (process.platform === 'win32') {
    // si.mem() lancerait un PowerShell à chaque fois, seulement pour le fichier d'échange (non affiché).
    const total = os.totalmem();
    return { total, used: total - os.freemem() };
  }
  const mem = await si.mem();
  return { total: mem.total, used: mem.active || mem.used };
}

const readWindows = createWindowsReader(createSession(LIVE_SCRIPT).request);

async function measureLive(options) {
  const [load, mem, rest] = await Promise.all([
    si.currentLoad(),
    readMemory(),
    process.platform === 'win32' ? readWindows(options) : readOther(),
  ]);
  return {
    timestamp: Date.now(),
    cpu: {
      load: round1(load.currentLoad),
      perCore: (load.cpus || []).map((c) => round1(c.load)),
      temperature: rest.temperature,
    },
    memory: {
      total: mem.total,
      used: mem.used,
      percent: mem.total ? round1((mem.used / mem.total) * 100) : 0,
    },
    disks: rest.disks,
    network: rest.network,
  };
}

let liveInFlight = null;

/**
 * Mesures en direct. Une demande faite pendant une mesure en cours reçoit le même résultat.
 * `fresh` : relit aussi les disques et la température (diagnostic lancé juste après un nettoyage).
 */
function getLiveMetrics({ fresh = false } = {}) {
  if (fresh) return measureLive({ fresh });
  liveInFlight ??= measureLive().finally(() => { liveInFlight = null; });
  return liveInFlight;
}

async function getProcesses() {
  const data = await si.processes();
  const list = data.list
    .filter((p) => p.pid > 0)
    .map((p) => ({
      pid: p.pid,
      name: p.name,
      cpu: round1(p.cpu),
      memPercent: round1(p.mem),
      memBytes: (p.memRss || 0) * 1024,
      path: p.path || '',
      protected: isProtected(p.name),
    }));
  lastProcessSnapshot = new Map(list.map((p) => [p.pid, p.name]));
  return { total: data.all, list };
}

function isProtected(name) {
  return PROTECTED_PROCESSES.has(String(name || '').toLowerCase());
}

/**
 * Termine un processus. Le nom doit correspondre au dernier relevé pour éviter
 * de tuer un autre programme ayant récupéré le même PID entre-temps.
 */
function killProcess(pid, expectedName, { selfPids = [] } = {}) {
  if (!Number.isInteger(pid) || pid <= 4) {
    throw new Error('Identifiant de processus invalide.');
  }
  if (selfPids.includes(pid)) {
    throw new Error("Impossible de fermer l'optimiseur lui-même.");
  }
  const known = lastProcessSnapshot.get(pid);
  if (!known || known !== expectedName) {
    throw new Error('Ce processus a changé ou n\'existe plus. Actualisez la liste.');
  }
  if (isProtected(known)) {
    throw new Error(`« ${known} » est un processus système essentiel : il ne peut pas être fermé.`);
  }
  try {
    process.kill(pid);
  } catch (err) {
    if (err.code === 'EPERM') throw new Error('Droits insuffisants pour fermer ce processus (relancez en administrateur).');
    if (err.code === 'ESRCH') throw new Error('Le processus est déjà fermé.');
    throw err;
  }
  lastProcessSnapshot.delete(pid);
  return { ok: true };
}

function round1(n) {
  return typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 10) / 10 : 0;
}

// Exposé pour les tests.
function _setSnapshot(entries) {
  lastProcessSnapshot = new Map(entries);
}

module.exports = { getStaticInfo, getLiveMetrics, getProcesses, killProcess, isProtected, _setSnapshot, networkRate, averageTemperature, createWindowsReader, SCRIPTS: { LIVE_SCRIPT: sessionScript(LIVE_SCRIPT) } };
