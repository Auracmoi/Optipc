'use strict';

/*
 * Analyse du démarrage à partir des mesures que Windows enregistre lui-même
 * (journal « Microsoft-Windows-Diagnostics-Performance/Operational ») :
 *   100 : durée d'un démarrage complet (ms)
 *   101 : application qui a ralenti le démarrage
 *   102 : pilote, 103 : service, 106 : optimisation en arrière-plan, 109 : périphérique
 * Lecture seule. Le journal n'est lisible qu'en administrateur.
 */

const { runPowerShell, asArray } = require('./powershell');

const BOOT_SCRIPT = `
$denied = $false
$events = @()
try {
  $events = @(Get-WinEvent -FilterHashtable @{ LogName = 'Microsoft-Windows-Diagnostics-Performance/Operational'; Id = 100,101,102,103,106,109 } -MaxEvents 400 -ErrorAction Stop)
} catch {
  if ($_.Exception -is [System.UnauthorizedAccessException] -or "$($_.Exception.Message)" -match 'unauthori|non autoris|denied|refus') { $denied = $true }
}
$keep = @('BootTime','MainPathBootTime','BootPostBootTime','Name','FriendlyName','TotalTime','DegradationTime')
$out = New-Object System.Collections.ArrayList
foreach ($e in $events) {
  $d = @{}
  foreach ($n in ([xml]$e.ToXml()).Event.EventData.Data) {
    if ($keep -contains $n.Name) { $d[$n.Name] = [string]$n.InnerText }
  }
  [void]$out.Add(@{ id = $e.Id; time = $e.TimeCreated.ToUniversalTime().ToString('o'); data = $d })
}
$fast = $null
try { $fast = [int](Get-ItemProperty -Path 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Power' -Name HiberbootEnabled -ErrorAction Stop).HiberbootEnabled } catch {}
Out-Json @{ denied = $denied; fastStartup = $fast; events = @($out) }
`;

const KIND = { 101: 'Application', 102: 'Pilote', 103: 'Service', 106: 'Optimisation en arrière-plan', 109: 'Périphérique' };
const CULPRIT_WINDOW_DAYS = 30;
const SEC = 1000;

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

function median(values) {
  const v = values.filter((x) => typeof x === 'number').sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

const fmtSec = (ms) => `${Math.round(ms / SEC)} s`;

/**
 * Transforme les événements bruts en historique, coupables et constats. Fonction pure, testée.
 * @param {{events: Array, denied?: boolean, fastStartup?: number|null}} raw
 * @param {number} now  horodatage de référence (ms)
 */
function summarize(raw, now = Date.now()) {
  const events = asArray(raw?.events);
  const boots = events
    .filter((e) => e.id === 100 && num(e.data?.BootTime) !== null)
    .map((e) => ({
      at: e.time,
      totalMs: num(e.data.BootTime),
      mainMs: num(e.data.MainPathBootTime),
      postMs: num(e.data.BootPostBootTime),
    }))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

  const since = now - CULPRIT_WINDOW_DAYS * 86_400_000;
  const groups = new Map();
  for (const e of events) {
    if (!KIND[e.id] || Date.parse(e.time) < since) continue;
    const label = (e.data?.FriendlyName || e.data?.Name || 'Inconnu').trim();
    const key = `${e.id}|${label.toLowerCase()}`;
    const g = groups.get(key) || { kind: KIND[e.id], name: label, file: e.data?.Name || null, count: 0, totalDelayMs: 0, maxDelayMs: 0 };
    const delay = num(e.data?.DegradationTime) ?? 0;
    g.count += 1;
    g.totalDelayMs += delay;
    g.maxDelayMs = Math.max(g.maxDelayMs, delay);
    groups.set(key, g);
  }
  const culprits = [...groups.values()]
    .map((g) => ({ ...g, avgDelayMs: Math.round(g.totalDelayMs / g.count) }))
    .sort((a, b) => b.totalDelayMs - a.totalDelayMs)
    .slice(0, 15);

  const recent = boots.slice(0, 10);
  const stats = {
    count: boots.length,
    lastMs: boots[0]?.totalMs ?? null,
    lastAt: boots[0]?.at ?? null,
    medianMs: median(recent.map((b) => b.totalMs)),
    bestMs: recent.length ? Math.min(...recent.map((b) => b.totalMs)) : null,
  };

  const findings = [];
  const add = (severity, id, title, detail) => findings.push({ severity, id, title, detail });
  if (raw?.denied) {
    add('info', 'boot-denied', 'Temps de démarrage illisibles sans droits administrateur', 'Windows réserve ce journal aux administrateurs. Relancez OptiPC en administrateur.');
  } else if (!boots.length) {
    add('info', 'boot-none', 'Aucun démarrage mesuré par Windows pour l\'instant', raw?.fastStartup === 1
      ? 'Le démarrage rapide est actif : « Arrêter » puis rallumer ne crée pas de mesure. Utilisez « Redémarrer » pour en obtenir une.'
      : 'Redémarrez le PC une fois : Windows enregistrera la durée du démarrage.');
  } else if (stats.medianMs >= 120 * SEC) {
    add('critical', 'boot-slow', `Démarrage très lent (${fmtSec(stats.medianMs)} en temps habituel)`, 'Un PC récent démarre en 20 à 40 s. Voyez les coupables ci-dessous.');
  } else if (stats.medianMs >= 60 * SEC) {
    add('warning', 'boot-slow', `Démarrage lent (${fmtSec(stats.medianMs)} en temps habituel)`, 'Un PC récent démarre en 20 à 40 s. Voyez les coupables ci-dessous.');
  }
  for (const c of culprits.filter((x) => x.avgDelayMs >= 2 * SEC).slice(0, 5)) {
    add(c.avgDelayMs >= 10 * SEC ? 'warning' : 'info', `boot-culprit-${c.kind}-${c.name}`, `${c.kind} « ${c.name} » ralentit le démarrage`,
      `${fmtSec(c.avgDelayMs)} de retard en moyenne, ${c.count} fois en ${CULPRIT_WINDOW_DAYS} jours (mesuré par Windows).`);
  }

  return { supported: true, denied: Boolean(raw?.denied), fastStartup: raw?.fastStartup ?? null, boots, culprits, stats, findings };
}

async function analyze() {
  if (process.platform !== 'win32') return { supported: false, boots: [], culprits: [], findings: [], stats: { count: 0 } };
  const raw = await runPowerShell(BOOT_SCRIPT, { timeoutMs: 90_000 });
  return summarize(raw);
}

/**
 * Compare la médiane des démarrages avant et après chaque changement daté.
 * Il faut au moins 1 démarrage de chaque côté ; le résultat n'est « fiable » qu'à partir de 3.
 * Fonction pure, testée.
 */
function impactOf(changes, boots, { window = 5 } = {}) {
  const sorted = [...boots].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return changes.map((c) => {
    const t = Date.parse(c.at);
    const before = sorted.filter((b) => Date.parse(b.at) < t).slice(-window);
    const after = sorted.filter((b) => Date.parse(b.at) > t).slice(0, window);
    const b = median(before.map((x) => x.totalMs));
    const a = median(after.map((x) => x.totalMs));
    if (b === null || a === null) return { ...c, beforeMs: b, afterMs: a, deltaPct: null, verdict: 'attente', reliable: false };
    const deltaPct = Math.round(((a - b) / b) * 100);
    const reliable = before.length >= 3 && after.length >= 3;
    // Le temps de démarrage varie naturellement d'environ 10 % : en dessous, pas de conclusion.
    const verdict = deltaPct <= -10 ? 'gain' : deltaPct >= 10 ? 'perte' : 'neutre';
    return { ...c, beforeMs: b, afterMs: a, deltaPct, verdict, reliable, samples: { before: before.length, after: after.length } };
  });
}

module.exports = { analyze, summarize, impactOf, median, BOOT_SCRIPT, KIND };
