'use strict';

/*
 * Détecteur de goulots matériels : RAM bridée ou en simple canal, disque système
 * mécanique, santé des disques (SMART), TRIM, fichier d'échange, pilote graphique,
 * et test de bridage du processeur sous charge. Lecture seule.
 */

const os = require('node:os');
const { Worker } = require('node:worker_threads');
const { runPowerShell, asArray } = require('./powershell');

const COLLECT_SCRIPT = `
$r = @{}
$mem = New-Object System.Collections.ArrayList
foreach ($m in @(Get-CimInstance Win32_PhysicalMemory)) {
  [void]$mem.Add(@{ capacity = [double]$m.Capacity; speed = [int]$m.Speed; configured = [int]$m.ConfiguredClockSpeed; slot = [string]$m.DeviceLocator; maker = ([string]$m.Manufacturer).Trim(); part = ([string]$m.PartNumber).Trim(); formFactor = [int]$m.FormFactor })
}
$r.memory = @($mem)
$r.memorySlots = (@(Get-CimInstance Win32_PhysicalMemoryArray | Where-Object { $_.Use -eq 3 }) | Measure-Object -Property MemoryDevices -Sum).Sum
$c = Get-CimInstance Win32_Processor | Select-Object -First 1
$r.cpu = @{ name = ([string]$c.Name).Trim(); maxMHz = [int]$c.MaxClockSpeed; cores = [int]$c.NumberOfCores; threads = [int]$c.NumberOfLogicalProcessors }
$cs = Get-CimInstance Win32_ComputerSystem
$r.mobile = ([int]$cs.PCSystemType -eq 2)
$b = @(Get-CimInstance Win32_Battery)
$r.battery = @{ present = ($b.Count -gt 0); onBattery = ($b.Count -gt 0 -and [int]$b[0].BatteryStatus -eq 1) }
$sys = $null
try { $sys = [string](Get-Partition -DriveLetter $env:SystemDrive.Substring(0,1) -ErrorAction Stop).DiskNumber } catch {}
$disks = New-Object System.Collections.ArrayList
try {
  foreach ($d in @(Get-PhysicalDisk -ErrorAction Stop)) {
    $rc = $null
    try { $rc = $d | Get-StorageReliabilityCounter -ErrorAction Stop } catch {}
    [void]$disks.Add(@{ id = [string]$d.DeviceId; name = [string]$d.FriendlyName; media = [string]$d.MediaType; bus = [string]$d.BusType; health = [string]$d.HealthStatus; size = [double]$d.Size; system = ($null -ne $sys -and [string]$d.DeviceId -eq $sys); wear = $rc.Wear; temperature = $rc.Temperature; readErrors = $rc.ReadErrorsUncorrected; writeErrors = $rc.WriteErrorsUncorrected; hours = $rc.PowerOnHours })
  }
} catch {}
$r.disks = @($disks)
$r.trimDisabled = $null
try {
  $t = (fsutil behavior query DisableDeleteNotify 2>$null) | Out-String
  if ($t -match 'NTFS\\s+DisableDeleteNotify\\s*=\\s*(\\d)') { $r.trimDisabled = [int]$Matches[1] }
  elseif ($t -match 'DisableDeleteNotify\\s*=\\s*(\\d)') { $r.trimDisabled = [int]$Matches[1] }
} catch {}
$pf = @(Get-CimInstance Win32_PageFileUsage)
$r.pagefile = @{ count = $pf.Count; autoManaged = [bool]$cs.AutomaticManagedPagefile; allocatedMB = [double](($pf | Measure-Object -Property AllocatedBaseSize -Sum).Sum) }
$gpus = New-Object System.Collections.ArrayList
foreach ($g in @(Get-CimInstance Win32_VideoController)) {
  $date = $null
  if ($g.DriverDate) { try { $date = ([datetime]$g.DriverDate).ToUniversalTime().ToString('o') } catch {} }
  [void]$gpus.Add(@{ name = [string]$g.Name; driver = [string]$g.DriverVersion; driverDate = $date })
}
$r.gpus = @($gpus)
Out-Json $r
`;

const THROTTLE_SCRIPT = `
$s = New-Object System.Collections.ArrayList
for ($i = 0; $i -lt [int]$OptArgs.samples; $i++) {
  Start-Sleep -Milliseconds ([int]$OptArgs.intervalMs)
  $p = Get-CimInstance Win32_PerfFormattedData_Counters_ProcessorInformation -Filter "Name='_Total'"
  [void]$s.Add(@{ pctMax = [double]$p.PercentofMaximumFrequency; perf = [double]$p.PercentProcessorPerformance; load = [double]$p.PercentProcessorTime })
}
$c = Get-CimInstance Win32_Processor | Select-Object -First 1
$b = @(Get-CimInstance Win32_Battery)
Out-Json @{ samples = @($s); maxMHz = [int]$c.MaxClockSpeed; onBattery = ($b.Count -gt 0 -and [int]$b[0].BatteryStatus -eq 1) }
`;

const GB = 1024 ** 3;
const DAY = 86_400_000;

function median(values) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/** Constats à partir des informations matérielles. Fonction pure, testée. */
function analyze(f, now = Date.now()) {
  const findings = [];
  const add = (severity, id, title, detail) => findings.push({ severity, id, title, detail });
  const mem = asArray(f?.memory).filter((m) => m && m.capacity > 0);

  // --- Mémoire vive ---
  const slow = mem.filter((m) => m.speed > 0 && m.configured > 0 && m.speed - m.configured >= 200);
  if (slow.length) {
    const m = slow[0];
    if (f?.mobile) {
      add('info', 'ram-xmp', `Mémoire à ${m.configured} MHz au lieu de ${m.speed} MHz`,
        'Sur un portable, c\'est en général le processeur qui fixe cette vitesse et le BIOS ne permet pas de la changer. Rien à faire, sauf si le fabricant propose un réglage.');
    } else {
      add('warning', 'ram-xmp', `Mémoire bridée : ${m.configured} MHz au lieu de ${m.speed} MHz`,
        'Vos barrettes sont prévues pour aller plus vite. Activez le profil XMP (Intel), EXPO ou DOCP (AMD) dans le BIOS, si votre processeur et votre carte mère acceptent cette vitesse. Si le PC devient instable, désactivez-le.');
    }
  }
  const slots = Number(f?.memorySlots) || 0;
  const soldered = mem.some((m) => m.formFactor === 0 || m.formFactor === 7); // inconnu ou « rangée de puces » : mémoire soudée
  if (mem.length === 1 && slots >= 2 && !soldered) {
    add('warning', 'ram-single', 'Une seule barrette de mémoire : mode simple canal',
      `La mémoire fonctionne à moitié de sa bande passante. Ajouter une seconde barrette identique (${Math.round(mem[0].capacity / GB)} Go) active le double canal, très visible en jeu et avec une carte graphique intégrée.`);
  }
  if (mem.length >= 2) {
    const caps = new Set(mem.map((m) => m.capacity));
    const speeds = new Set(mem.map((m) => m.speed).filter(Boolean));
    if (caps.size > 1 || speeds.size > 1) {
      add('info', 'ram-mixed', 'Barrettes de mémoire différentes',
        'Des barrettes de tailles ou de vitesses différentes peuvent empêcher le double canal complet et s\'alignent sur la plus lente.');
    }
  }

  // --- Disques ---
  const disks = asArray(f?.disks);
  const sys = disks.find((d) => d.system);
  if (sys && /^HDD$/i.test(sys.media)) {
    add('warning', 'system-hdd', 'Windows est installé sur un disque dur mécanique',
      'C\'est la cause n°1 de lenteur sur les PC de plus de 5 ans. Passer à un SSD rend le démarrage et l\'ouverture des programmes 3 à 5 fois plus rapides.');
  }
  for (const d of disks) {
    const name = d.name || `Disque ${d.id}`;
    if (d.health && !/^healthy$/i.test(d.health)) {
      add('critical', `disk-health-${d.id}`, `Disque « ${name} » en mauvaise santé (${d.health})`, 'Sauvegardez vos fichiers importants dès maintenant, puis remplacez ce disque.');
    }
    if (Number(d.wear) >= 80) add('critical', `disk-wear-${d.id}`, `SSD « ${name} » usé à ${d.wear} %`, 'Il approche de sa fin de vie : sauvegardez et prévoyez son remplacement.');
    else if (Number(d.wear) >= 50) add('warning', `disk-wear-${d.id}`, `SSD « ${name} » usé à ${d.wear} %`, 'Pensez à vérifier vos sauvegardes.');
    if (Number(d.temperature) >= 70) add('warning', `disk-temp-${d.id}`, `Disque « ${name} » très chaud (${d.temperature} °C)`, 'Au-delà de 70 °C, un SSD ralentit pour se protéger. Un dissipateur ou une meilleure aération règle le problème.');
    const errors = (Number(d.readErrors) || 0) + (Number(d.writeErrors) || 0);
    if (errors > 0) add('critical', `disk-errors-${d.id}`, `Disque « ${name} » : ${errors} erreur(s) de lecture/écriture non corrigées`, 'Signe de secteurs défectueux. Sauvegardez vos fichiers.');
  }
  const hasSsd = disks.some((d) => /^SSD$/i.test(d.media));
  if (f?.trimDisabled === 1 && hasSsd) {
    add('warning', 'trim-off', 'TRIM désactivé alors que vous avez un SSD',
      'Sans TRIM, un SSD ralentit avec le temps. Pour le réactiver : commande « fsutil behavior set DisableDeleteNotify 0 » en administrateur.');
  }

  // --- Fichier d'échange ---
  if (f?.pagefile && f.pagefile.count === 0 && !f.pagefile.autoManaged) {
    add('warning', 'no-pagefile', 'Aucun fichier d\'échange',
      'Quand la mémoire est pleine, des programmes plantent. Réactivez « Gestion automatique » dans Paramètres système avancés > Performances > Mémoire virtuelle.');
  }

  // --- Carte graphique ---
  for (const g of asArray(f?.gpus)) {
    if (/basic display|affichage de base|base de microsoft/i.test(g.name || '')) {
      add('critical', 'gpu-basic', 'Pilote graphique de base de Microsoft',
        'Aucune accélération 3D : jeux et vidéos sont très lents. Installez le pilote du fabricant (NVIDIA, AMD ou Intel).');
      continue;
    }
    const t = Date.parse(g.driverDate || '');
    if (Number.isFinite(t) && now - t > 365 * DAY && /nvidia|geforce|radeon|amd|intel.*(arc|iris|uhd)/i.test(g.name || '')) {
      add('info', `gpu-old-${g.name}`, `Pilote graphique de plus d'un an (${g.name})`,
        'Les pilotes récents améliorent souvent les performances des jeux récents. Mettez-le à jour depuis le site du fabricant.');
    }
  }

  return findings;
}

/** Interprète un test de bridage. Fonction pure, testée. */
function analyzeThrottle(raw) {
  const samples = asArray(raw?.samples).slice(1); // la première mesure sert d'amorce
  const load = median(samples.map((s) => s.load));
  const perfValues = samples.map((s) => (s.perf > 0 ? s.perf : s.pctMax));
  const perf = median(perfValues);
  const maxMHz = Number(raw?.maxMHz) || null;
  const result = {
    loadPct: load === null ? null : Math.round(load),
    perfPct: perf === null ? null : Math.round(perf),
    effectiveMHz: perf !== null && maxMHz ? Math.round((maxMHz * perf) / 100) : null,
    maxMHz,
    onBattery: Boolean(raw?.onBattery),
    verdict: 'inconnu',
    finding: null,
  };
  if (load === null || perf === null) return result;
  if (load < 70) {
    result.verdict = 'non-concluant';
    return result;
  }
  if (perf >= 85) {
    result.verdict = 'ok';
  } else if (result.onBattery) {
    result.verdict = 'batterie';
    result.finding = { severity: 'info', id: 'cpu-battery', title: `Processeur limité à ${result.perfPct} % sur batterie`, detail: 'Normal sur batterie. Branchez le chargeur d\'origine pour retrouver toute la puissance.' };
  } else {
    result.verdict = 'bride';
    result.finding = {
      severity: perf < 50 ? 'critical' : 'warning',
      id: 'cpu-throttled',
      title: `Processeur bridé : ${result.perfPct} % de sa vitesse sous charge`,
      detail: 'Causes habituelles : poussière dans les ventilateurs, pâte thermique sèche, chargeur trop faible (portable) ou mode d\'alimentation « économie ». Un dépoussiérage suffit souvent.',
    };
  }
  return result;
}

async function collect() {
  if (process.platform !== 'win32') return { supported: false, findings: [] };
  const facts = await runPowerShell(COLLECT_SCRIPT, { timeoutMs: 90_000 });
  return { supported: true, facts, findings: analyze(facts) };
}

/** Charge tous les cœurs pendant quelques secondes et mesure la vitesse réelle du processeur. */
async function throttleTest({ seconds = 5 } = {}) {
  if (process.platform !== 'win32') return { supported: false };
  const ms = Math.min(Math.max(seconds, 3), 10) * 1000;
  // Les tâches tournent jusqu'à terminate() (bloc finally) ; la limite de 2 min n'est qu'une sécurité.
  const code = `const end = Date.now() + 120000; let x = 0; while (Date.now() < end) { x += Math.sqrt(x + 1); if (x > 1e12) x = 0; }`;
  const workers = Array.from({ length: Math.max(1, os.cpus().length) }, () => new Worker(code, { eval: true }));
  try {
    await new Promise((r) => setTimeout(r, 500));
    const samples = Math.round(ms / 800) + 1;
    const raw = await runPowerShell(THROTTLE_SCRIPT, { args: { samples, intervalMs: 800 }, timeoutMs: ms + 60_000 });
    return { supported: true, ...analyzeThrottle(raw) };
  } finally {
    await Promise.all(workers.map((w) => w.terminate()));
  }
}

module.exports = { collect, analyze, analyzeThrottle, throttleTest, COLLECT_SCRIPT, THROTTLE_SCRIPT };
