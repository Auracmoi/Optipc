'use strict';

/*
 * Santé et stabilité (journaux Windows) et démarrage caché (tâches planifiées,
 * services tiers). Lecture seule.
 */

const { runPowerShell, asArray } = require('./powershell');

const HEALTH_SCRIPT = `
$since = (Get-Date).AddDays(-[int]$OptArgs.days)
function Get-Ev($f) { try { @(Get-WinEvent -FilterHashtable $f -MaxEvents 300 -ErrorAction Stop) } catch { @() } }
$r = @{ days = [int]$OptArgs.days }
$r.bsod = @(Get-Ev @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-WER-SystemErrorReporting'; Id = 1001; StartTime = $since }).Count
$r.unexpectedShutdowns = @(Get-Ev @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-Kernel-Power'; Id = 41; StartTime = $since }).Count
$r.whea = @(Get-Ev @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-WHEA-Logger'; StartTime = $since }).Count
$r.diskErrors = @(Get-Ev @{ LogName = 'System'; ProviderName = 'disk'; Id = 7,51,153; StartTime = $since }).Count
$apps = @{}
foreach ($e in @(Get-Ev @{ LogName = 'Application'; ProviderName = 'Application Error','Application Hang'; Id = 1000,1002; StartTime = $since })) {
  $n = [string]$e.Properties[0].Value
  if (-not $n) { continue }
  $k = $n.ToLower()
  if (-not $apps.ContainsKey($k)) { $apps[$k] = @{ name = $n; crashes = 0; hangs = 0 } }
  if ($e.Id -eq 1000) { $apps[$k].crashes++ } else { $apps[$k].hangs++ }
}
$r.apps = @($apps.Values)
$r.rebootPending = (Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending') -or (Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired')
$os = Get-CimInstance Win32_OperatingSystem
$r.commit = @{ totalKB = [double]$os.TotalVirtualMemorySize; freeKB = [double]$os.FreeVirtualMemory }
$skip = @('System','Idle','Registry','csrss','lsass','services','wininit','svchost','MsMpEng','dwm')
$r.handleHogs = @(Get-Process | Where-Object { $_.HandleCount -gt 10000 -and $skip -notcontains $_.ProcessName } | Sort-Object HandleCount -Descending | Select-Object -First 5 | ForEach-Object { @{ name = $_.ProcessName; pid = $_.Id; handles = $_.HandleCount; memMB = [math]::Round($_.WorkingSet64 / 1MB) } })
$tasks = New-Object System.Collections.ArrayList
try {
  foreach ($t in @(Get-ScheduledTask -ErrorAction Stop | Where-Object { [string]$_.State -ne 'Disabled' -and $_.TaskPath -notlike '\\Microsoft\\*' })) {
    $trig = @($t.Triggers | Where-Object { $_ -and @('MSFT_TaskLogonTrigger','MSFT_TaskBootTrigger') -contains $_.CimClass.CimClassName })
    if ($trig.Count -eq 0) { continue }
    $exe = $null
    if ($t.Actions) { $exe = [string](@($t.Actions)[0].Execute) }
    $boot = @($trig | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskBootTrigger' }).Count -gt 0
    [void]$tasks.Add(@{ name = [string]$t.TaskName; path = [string]$t.TaskPath; author = [string]$t.Author; exe = $exe; onBoot = $boot })
  }
} catch {}
$r.tasks = @($tasks)
$svc = New-Object System.Collections.ArrayList
foreach ($s in @(Get-CimInstance Win32_Service -Filter "StartMode='Auto'")) {
  $p = [string]$s.PathName
  if (-not $p -or $p -match '\\\\windows\\\\|\\\\microsoft|\\\\program files( \\(x86\\))?\\\\windows ') { continue }
  [void]$svc.Add(@{ name = [string]$s.Name; display = [string]$s.DisplayName; state = [string]$s.State; path = $p })
}
$r.services = @($svc)
Out-Json $r
`;

const DAYS = 14;

/** Constats de santé. Fonction pure, testée. */
function analyze(f) {
  const findings = [];
  const add = (severity, id, title, detail) => findings.push({ severity, id, title, detail });
  const days = Number(f?.days) || DAYS;
  const n = (v) => Number(v) || 0;

  if (n(f?.bsod) > 0) add('critical', 'bsod', `${n(f.bsod)} écran(s) bleu(s) en ${days} jours`, 'Souvent un pilote défaillant ou un réglage mémoire (XMP, overclock) instable. Mettez à jour les pilotes ; si le problème persiste, désactivez XMP pour tester.');
  if (n(f?.whea) > 0) add('critical', 'whea', `${n(f.whea)} erreur(s) matérielle(s) signalée(s) par Windows (WHEA)`, 'Le processeur, la mémoire ou la carte mère signale des erreurs. Revenez aux réglages d\'usine du BIOS (XMP, overclock) et surveillez la température.');
  if (n(f?.diskErrors) > 0) add('critical', 'disk-events', `${n(f.diskErrors)} erreur(s) disque dans le journal Windows`, 'Secteurs défectueux ou délais d\'accès : sauvegardez vos fichiers importants maintenant.');
  if (n(f?.unexpectedShutdowns) >= 2) add('warning', 'shutdowns', `${n(f.unexpectedShutdowns)} arrêts inattendus en ${days} jours`, 'Coupures de courant, surchauffe ou alimentation insuffisante.');
  else if (n(f?.unexpectedShutdowns) === 1) add('info', 'shutdowns', `1 arrêt inattendu en ${days} jours`, 'Une coupure isolée n\'est pas inquiétante ; surveillez si elle se répète.');

  const apps = asArray(f?.apps)
    .map((a) => ({ ...a, total: n(a.crashes) + n(a.hangs) }))
    .filter((a) => a.total >= 3)
    .sort((a, b) => b.total - a.total)
    .slice(0, 3);
  for (const a of apps) {
    add('warning', `app-${String(a.name).toLowerCase()}`, `« ${a.name} » a planté ou gelé ${a.total} fois en ${days} jours`, 'Mettez ce programme à jour, ou réinstallez-le si le problème continue.');
  }

  if (f?.rebootPending) add('warning', 'reboot-pending', 'Redémarrage en attente', 'Des mises à jour attendent un redémarrage pour se terminer. Tant qu\'elles ne sont pas installées, Windows peut ralentir.');

  const total = n(f?.commit?.totalKB);
  if (total > 0) {
    const pct = Math.round(((total - n(f.commit.freeKB)) / total) * 100);
    if (pct >= 90) add('critical', 'commit', `Mémoire engagée à ${pct} % de la limite`, 'Windows va bientôt refuser de la mémoire aux programmes. Fermez des programmes ou laissez Windows agrandir le fichier d\'échange.');
    else if (pct >= 80) add('warning', 'commit', `Mémoire engagée à ${pct} % de la limite`, 'Fermez les programmes inutilisés.');
  }

  for (const h of asArray(f?.handleHogs).slice(0, 2)) {
    add('info', `handles-${h.name}`, `« ${h.name} » retient ${n(h.handles).toLocaleString('fr-FR')} ressources système`, 'Au-delà de 10 000, il s\'agit presque toujours d\'une fuite. Fermer puis rouvrir ce programme libère la mémoire.');
  }

  const tasks = asArray(f?.tasks);
  if (tasks.length) add('info', 'hidden-tasks', `${tasks.length} tâche(s) planifiée(s) se lancent au démarrage ou à l'ouverture de session`, 'Invisibles dans le Gestionnaire des tâches. Vérifiez la liste : les lanceurs et outils de mise à jour inutiles peuvent être désactivés dans le Planificateur de tâches.');
  const services = asArray(f?.services);
  if (services.length >= 15) add('info', 'third-party-services', `${services.length} services d'autres éditeurs démarrent automatiquement`, 'Chacun occupe un peu de mémoire. Ne désactivez que ceux des logiciels que vous n\'utilisez plus (ou désinstallez le logiciel).');

  return findings;
}

async function collect({ days = DAYS } = {}) {
  if (process.platform !== 'win32') return { supported: false, findings: [] };
  const facts = await runPowerShell(HEALTH_SCRIPT, { args: { days }, timeoutMs: 120_000 });
  return {
    supported: true,
    facts: { ...facts, apps: asArray(facts?.apps), tasks: asArray(facts?.tasks), services: asArray(facts?.services), handleHogs: asArray(facts?.handleHogs) },
    findings: analyze(facts),
  };
}

module.exports = { collect, analyze, HEALTH_SCRIPT, DAYS };
