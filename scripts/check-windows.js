'use strict';

/*
 * Contrôle sur un vrai Windows, en LECTURE SEULE : exécute chaque lecture
 * système d'OptiPC (mesures, scripts PowerShell) et vérifie la forme des
 * réponses. Rien n'est supprimé, désactivé ni modifié.
 *
 *   npm run check:windows            (de préférence dans un terminal administrateur)
 *
 * Code de sortie 0 si tout passe, 1 sinon. Utilisé aussi par l'intégration
 * continue GitHub Actions (machine Windows).
 */

const monitor = require('../src/main/lib/monitor');
const cleaner = require('../src/main/lib/cleaner');
const startup = require('../src/main/lib/startup');
const tweaks = require('../src/main/lib/tweaks');
const security = require('../src/main/lib/security');
const diagnostics = require('../src/main/lib/diagnostics');
const system = require('../src/main/lib/system');
const boot = require('../src/main/lib/boot');
const hardware = require('../src/main/lib/hardware');
const health = require('../src/main/lib/health');
const journal = require('../src/main/lib/journal');
const analysisScript = require('./build-analysis-script');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');
const { encodeScript } = require('../src/main/lib/powershell');

if (process.platform !== 'win32') {
  console.error('Ce contrôle se lance sur Windows uniquement.');
  process.exit(2);
}

const checks = [];
const check = (name, fn) => checks.push({ name, fn });
const must = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

check('Droits administrateur (information)', async () => {
  const admin = await system.isAdmin();
  return admin ? 'oui' : 'non : certaines lectures seront limitées';
});

check('Configuration matérielle', async () => {
  const s = await monitor.getStaticInfo();
  must(s.cpu.name && s.memoryTotal > 0, 'processeur ou mémoire introuvable');
  return `${s.os.name} ${s.os.build} · ${s.cpu.name} · ${(s.memoryTotal / 1024 ** 3).toFixed(1)} Go`;
});

check('Mesures en direct', async () => {
  const l = await monitor.getLiveMetrics();
  must(l.cpu.load >= 0 && l.cpu.load <= 100, `charge processeur incohérente : ${l.cpu.load}`);
  must(l.disks.some((d) => /^c:?\\?$/i.test(d.mount)), 'disque C: introuvable');
  // Une panne réseau s'afficherait comme un débit de 0 : on vérifie la réponse brute.
  const raw = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodeScript(monitor.SCRIPTS.LIVE_SCRIPT)], { input: '{"id":1,"slow":false}\n', encoding: 'utf8', timeout: 60_000, windowsHide: true });
  must(JSON.parse(raw.trim()).data?.net, 'compteurs réseau illisibles');
  return `CPU ${l.cpu.load} %, RAM ${l.memory.percent} %, ${l.disks.length} disque(s)`;
});

check('Liste des processus', async () => {
  const p = await monitor.getProcesses();
  must(p.list.some((x) => /^explorer\.exe$|^svchost\.exe$/i.test(x.name)), 'processus Windows attendus absents');
  return `${p.list.length} processus`;
});

check('Nettoyage : mesure (aucune suppression)', async () => {
  const s = await cleaner.scan({ isAdmin: await system.isAdmin() });
  must(s.supported && s.categories.length >= 5, 'catégories manquantes');
  must(s.categories.every((c) => Number.isFinite(c.bytes) && c.bytes >= 0), 'taille invalide');
  return s.categories.map((c) => `${c.id}=${c.blocked ? 'admin requis' : `${(c.bytes / 1024 ** 2).toFixed(0)} Mo`}`).join(', ');
});

check('Programmes au démarrage (lecture)', async () => {
  const s = await startup.list();
  must(s.supported, 'non pris en charge');
  must(s.items.every((i) => i.id && i.name && typeof i.enabled === 'boolean'), 'entrée mal formée');
  return `${s.items.length} programme(s), ${s.items.filter((i) => i.enabled).length} actif(s)`;
});

check("Réglages et mode d'alimentation (lecture)", async () => {
  const t = await tweaks.list();
  must(t.supported && t.tweaks.length === 5, `5 réglages attendus, ${t.tweaks.length} reçus`);
  const p = await tweaks.getPowerScheme();
  must(p && /^[0-9a-f-]{36}$/.test(p.guid), "mode d'alimentation illisible");
  return `mode actuel : ${p.name}`;
});

check('Sécurité : état de la protection', async () => {
  const s = await security.getStatus();
  must(s.supported, 'non pris en charge');
  const d = s.defender;
  return d.available
    ? `Defender ${d.antivirusEnabled ? 'actif' : 'inactif'}, définitions de ${d.signatureAgeDays ?? '?'} j, pare-feu ${s.firewallAllEnabled ? 'actif' : 'incomplet'}`
    : `Defender indisponible (${d.error || 'raison inconnue'}), ${s.products.length} antivirus déclaré(s)`;
});

check('Sécurité : historique des menaces', async () => {
  const t = await security.getThreats();
  must(t.supported, 'non pris en charge');
  return `${t.threats.length} menace(s) connue(s)`;
});

check('Sécurité : analyse avancée (lecture seule)', async () => {
  const a = await security.runAudit();
  must(a.supported, 'non pris en charge');
  must(a.findings.every((f) => ['high', 'medium', 'low'].includes(f.severity) && f.title), 'résultat mal formé');
  return `${a.findings.length} élément(s) signalé(s)`;
});

check('Diagnostic complet', async () => {
  const d = await diagnostics.run({ isAdmin: await system.isAdmin() });
  must(d.score >= 0 && d.score <= 100, `score invalide : ${d.score}`);
  return `score ${d.score}/100, ${d.issues.length} problème(s)`;
});

check('Analyse approfondie : démarrage', async () => {
  const b = await boot.analyze();
  must(b.supported && Array.isArray(b.boots) && Array.isArray(b.culprits), 'réponse mal formée');
  if (b.denied) return 'journal réservé aux administrateurs (attendu sans droits)';
  return `${b.stats.count} démarrage(s) mesuré(s), médiane ${b.stats.medianMs ?? '?'} ms, ${b.culprits.length} coupable(s)`;
});

check('Analyse approfondie : matériel', async () => {
  const h = await hardware.collect();
  must(h.supported && h.facts && h.facts.cpu && h.facts.cpu.name, 'processeur introuvable');
  must(Array.isArray(h.facts.memory) && Array.isArray(h.facts.disks) && Array.isArray(h.facts.gpus), 'listes attendues');
  must(h.findings.every((f) => f.id && f.title && ['critical', 'warning', 'info'].includes(f.severity)), 'constat mal formé');
  return `${h.facts.memory.length} barrette(s), ${h.facts.disks.length} disque(s) (système : ${h.facts.disks.find((d) => d.system)?.media || '?'}), TRIM ${h.facts.trimDisabled ?? '?'}, ${h.findings.length} constat(s)`;
});

check('Analyse approfondie : test de bridage (5 s de charge)', async () => {
  const t = await hardware.throttleTest();
  must(t.supported && typeof t.verdict === 'string', 'réponse mal formée');
  return `verdict ${t.verdict}, charge ${t.loadPct ?? '?'} %, vitesse ${t.perfPct ?? '?'} %`;
});

check('Analyse approfondie : santé et démarrage caché', async () => {
  const h = await health.collect();
  must(h.supported && h.facts.days === health.DAYS, 'réponse mal formée');
  must(Array.isArray(h.facts.tasks) && Array.isArray(h.facts.services), 'listes attendues');
  return `${h.facts.tasks.length} tâche(s) au démarrage, ${h.facts.services.length} service(s) tiers, ${h.findings.length} constat(s)`;
});

check('Journal : mini-tests processeur et disque', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'optipc-check-'));
  try {
    journal.init({ userDataDir: dir });
    const m = await journal.measure({ label: 'contrôle' });
    must(m.values.cpuMBs > 0 && m.values.diskMBs > 0, 'mesure vide');
    return `processeur ${m.values.cpuMBs} Mo/s, disque ${m.values.diskMBs} Mo/s, dernier démarrage ${m.values.lastBootMs ?? '?'} ms`;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

check('Script autonome outils/analyse-approfondie.ps1', async () => {
  const out = path.join(os.tmpdir(), `optipc-analyse-${process.pid}.json`);
  fs.rmSync(out, { force: true });
  await new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', analysisScript.OUTPUT, '-OutFile', out], { timeout: 5 * 60_000, windowsHide: true }, (err, stdout, stderr) =>
      err ? reject(new Error(`${err.message} ${stderr}`.trim())) : resolve(stdout));
  });
  must(fs.existsSync(out), `fichier absent : ${out}`);
  const r = JSON.parse(fs.readFileSync(out, 'utf8').replace(/^\uFEFF/, ''));
  const failedParts = analysisScript.PARTS.filter((p) => !r[p.key] || r[p.key].error).map((p) => `${p.key} (${r[p.key]?.error || 'absent'})`);
  must(!failedParts.length, `parties en échec : ${failedParts.join(', ')}`);
  fs.rmSync(out, { force: true });
  return `${analysisScript.PARTS.length} parties lues sans erreur`;
});

(async () => {
  let failed = 0;
  for (const { name, fn } of checks) {
    const t0 = Date.now();
    try {
      const detail = await fn();
      console.log(`OK     ${name} (${((Date.now() - t0) / 1000).toFixed(1)} s) : ${detail}`);
    } catch (err) {
      failed += 1;
      console.log(`ÉCHEC  ${name} (${((Date.now() - t0) / 1000).toFixed(1)} s) : ${err.message}`);
    }
  }
  console.log(failed ? `\n${failed} contrôle(s) en échec sur ${checks.length}.` : `\nLes ${checks.length} contrôles sont passés.`);
  process.exit(failed ? 1 : 0);
})();
