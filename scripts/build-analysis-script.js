'use strict';

/*
 * Génère outils/analyse-approfondie.ps1 : un script PowerShell autonome qui exécute
 * EXACTEMENT les mêmes lectures que l'application (mêmes scripts, copiés depuis
 * src/main/lib), pour analyser un PC sans installer OptiPC.
 *
 * Usage : node scripts/build-analysis-script.js   (un test vérifie que le fichier est à jour)
 */

const fs = require('node:fs');
const path = require('node:path');
const boot = require('../src/main/lib/boot');
const hardware = require('../src/main/lib/hardware');
const health = require('../src/main/lib/health');
const startup = require('../src/main/lib/startup');
const security = require('../src/main/lib/security');
const tweaks = require('../src/main/lib/tweaks');

const OUTPUT = path.join(__dirname, '..', 'outils', 'analyse-approfondie.ps1');
const VERSION = require('../package.json').version;

const SYSTEM_SCRIPT = `
$os = Get-CimInstance Win32_OperatingSystem
$c = Get-CimInstance Win32_Processor | Select-Object -First 1
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
Out-Json @{ os = [string]$os.Caption; build = [string]$os.BuildNumber; uptimeHours = [math]::Round(((Get-Date) - $os.LastBootUpTime).TotalHours, 1); ramGB = [math]::Round([double]$os.TotalVisibleMemorySize / 1MB, 1); freeRamGB = [math]::Round([double]$os.FreePhysicalMemory / 1MB, 1); cpuLoad = [int]$c.LoadPercentage; admin = $admin }
`;

const PARTS = [
  { key: 'system', label: 'Système', script: SYSTEM_SCRIPT, args: {} },
  { key: 'boot', label: 'Démarrage', script: boot.BOOT_SCRIPT, args: {} },
  { key: 'hardware', label: 'Matériel', script: hardware.COLLECT_SCRIPT, args: {} },
  { key: 'health', label: 'Santé et démarrage caché', script: health.HEALTH_SCRIPT, args: { days: health.DAYS } },
  { key: 'startup', label: 'Programmes au démarrage', script: startup.LIST_SCRIPT, args: {} },
  { key: 'security', label: 'Sécurité', script: security.SCRIPTS.STATUS_SCRIPT, args: {} },
  {
    key: 'tweaks',
    label: 'Réglages',
    script: tweaks.READ_SCRIPT,
    args: { values: tweaks.REGISTRY_TWEAKS.flatMap((t) => t.values.map(({ path: p, name }) => ({ path: p, name }))) },
  },
];

const HEADER = `# OptiPC ${VERSION} - analyse approfondie (LECTURE SEULE)
# -------------------------------------------------------------------------
# Ce script ne modifie rien sur le PC et n'envoie rien sur Internet.
# Il lit : temps de démarrage, matériel, santé du disque, journaux d'erreurs,
# programmes au démarrage, état de l'antivirus et des réglages.
# Il écrit le résultat dans le fichier « OptiPC-analyse.json » sur le Bureau.
# Ce fichier contient des noms de programmes et des chemins de fichiers
# (dont votre nom d'utilisateur Windows), aucun mot de passe.
#
# Lancement : clic droit sur Démarrer > « Terminal (administrateur) », puis :
#   powershell -ExecutionPolicy Bypass -File "$env:USERPROFILE\\Downloads\\analyse-approfondie.ps1"
# (adaptez le chemin si le fichier est ailleurs).
#
# Fichier généré par scripts/build-analysis-script.js : ne pas modifier à la main.
# -------------------------------------------------------------------------
param([string]$OutFile = '')
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
function Out-Json($Value) { ConvertTo-Json -InputObject $Value -Depth 6 -Compress }
$results = [ordered]@{ tool = 'OptiPC ${VERSION}'; createdAt = (Get-Date).ToUniversalTime().ToString('o') }
`;

/** Échappe une chaîne pour un littéral PowerShell entre apostrophes. */
const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;

function partBlock(p, index) {
  return `
# ===== ${index + 1}/${PARTS.length} : ${p.label} =====
Write-Host ${psQuote(`[${index + 1}/${PARTS.length}] ${p.label}...`)}
$OptArgs = ${psQuote(JSON.stringify(p.args))} | ConvertFrom-Json
try {
  $json = & {
${p.script.trim().split('\n').map((l) => (l ? `    ${l}` : l)).join('\n')}
  }
  $results[${psQuote(p.key)}] = ((@($json) -join '') | ConvertFrom-Json)
} catch {
  $results[${psQuote(p.key)}] = @{ error = [string]$_.Exception.Message }
  Write-Host ${psQuote(`    ${p.label} : lecture impossible (`)} $_.Exception.Message ')' -ForegroundColor Yellow
}
`;
}

const FOOTER = `
$out = $OutFile
if (-not $out) { $out = Join-Path ([Environment]::GetFolderPath('Desktop')) 'OptiPC-analyse.json' }
[System.IO.File]::WriteAllText($out, (ConvertTo-Json -InputObject $results -Depth 8), (New-Object System.Text.UTF8Encoding $false))
Write-Host ''
Write-Host "Analyse terminée. Résultat : $out" -ForegroundColor Green
if (-not $results['system'].admin) { Write-Host 'Astuce : relancez en administrateur pour lire les temps de démarrage et la santé des disques.' -ForegroundColor Yellow }
`;

function build() {
  const body = HEADER + PARTS.map(partBlock).join('') + FOOTER;
  // UTF-8 avec BOM : sans lui, Windows PowerShell 5.1 lit les accents de travers.
  return `﻿${body.replace(/\r?\n/g, '\r\n')}`;
}

if (require.main === module) {
  fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
  fs.writeFileSync(OUTPUT, build(), 'utf8');
  console.log(`Écrit : ${path.relative(process.cwd(), OUTPUT)}`);
}

module.exports = { build, OUTPUT, PARTS };
