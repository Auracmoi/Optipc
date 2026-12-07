'use strict';

// Analyse approfondie : démarrage, matériel, santé, journal (fonctions pures, sans Windows).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const boot = require('../src/main/lib/boot');
const hardware = require('../src/main/lib/hardware');
const health = require('../src/main/lib/health');
const journal = require('../src/main/lib/journal');
const { MAX_SCRIPT_CHARS } = require('../src/main/lib/powershell');

const NOW = Date.parse('2026-12-07T12:00:00Z');
const ago = (days) => new Date(NOW - days * 86_400_000).toISOString();
const GB = 1024 ** 3;
const ids = (findings) => findings.map((f) => f.id);

test('les scripts PowerShell tiennent dans la ligne de commande Windows', () => {
  for (const s of [boot.BOOT_SCRIPT, hardware.COLLECT_SCRIPT, hardware.THROTTLE_SCRIPT, health.HEALTH_SCRIPT]) {
    assert.ok(s.length < MAX_SCRIPT_CHARS, `script de ${s.length} caractères`);
  }
});

test('démarrage : historique trié, médiane et coupables regroupés', () => {
  const raw = {
    events: [
      { id: 100, time: ago(1), data: { BootTime: '95000', MainPathBootTime: '40000', BootPostBootTime: '55000' } },
      { id: 100, time: ago(3), data: { BootTime: '70000' } },
      { id: 100, time: ago(2), data: { BootTime: '80000' } },
      { id: 101, time: ago(1), data: { Name: 'teams.exe', FriendlyName: 'Microsoft Teams', DegradationTime: '12000' } },
      { id: 101, time: ago(2), data: { Name: 'teams.exe', FriendlyName: 'Microsoft Teams', DegradationTime: '14000' } },
      { id: 103, time: ago(1), data: { Name: 'Spooler', FriendlyName: 'Spouleur', DegradationTime: '3000' } },
      { id: 102, time: ago(60), data: { Name: 'old.sys', DegradationTime: '90000' } }, // trop ancien
    ],
  };
  const r = boot.summarize(raw, NOW);
  assert.deepEqual(r.boots.map((b) => b.totalMs), [95000, 80000, 70000]);
  assert.equal(r.stats.medianMs, 80000);
  assert.equal(r.stats.lastMs, 95000);
  assert.equal(r.culprits[0].name, 'Microsoft Teams');
  assert.equal(r.culprits[0].count, 2);
  assert.equal(r.culprits[0].avgDelayMs, 13000);
  assert.ok(!r.culprits.some((c) => c.name === 'old.sys'));
  assert.ok(ids(r.findings).includes('boot-slow'));
  assert.equal(r.findings.find((f) => f.id === 'boot-slow').severity, 'warning');
  assert.ok(r.findings.some((f) => /Teams/.test(f.title)));
});

test('démarrage : droits insuffisants et aucun démarrage mesuré', () => {
  assert.deepEqual(ids(boot.summarize({ denied: true, events: [] }, NOW).findings), ['boot-denied']);
  const none = boot.summarize({ events: [], fastStartup: 1 }, NOW).findings[0];
  assert.equal(none.id, 'boot-none');
  assert.match(none.detail, /Redémarrer/);
  // Un seul événement renvoyé par PowerShell arrive en objet, pas en tableau.
  assert.equal(boot.summarize({ events: { id: 100, time: ago(1), data: { BootTime: '30000' } } }, NOW).stats.count, 1);
});

test('impact d\'un changement sur le démarrage', () => {
  const boots = [40, 42, 41, 30, 29, 31].map((s, i) => ({ at: ago(10 - i), totalMs: s * 1000 }));
  const change = { at: ago(7.5), action: 'startup:toggle' };
  const [r] = boot.impactOf([change], boots);
  assert.equal(r.verdict, 'gain');
  assert.equal(r.reliable, true);
  assert.equal(r.beforeMs, 41000);
  assert.equal(r.afterMs, 30000);
  assert.equal(r.deltaPct, -27);
  const [wait] = boot.impactOf([{ at: ago(0) }], boots);
  assert.equal(wait.verdict, 'attente');
  const [neutral] = boot.impactOf([change], boots.map((b) => ({ ...b, totalMs: 40000 })));
  assert.equal(neutral.verdict, 'neutre');
});

test('matériel : RAM bridée, simple canal, disque système mécanique, SMART, TRIM', () => {
  const f = {
    memory: [{ capacity: 8 * GB, speed: 3200, configured: 2133, formFactor: 8 }],
    memorySlots: 4,
    mobile: false,
    disks: [
      { id: '0', name: 'ST1000', media: 'HDD', health: 'Healthy', system: true },
      { id: '1', name: 'Samsung 970', media: 'SSD', health: 'Healthy', wear: 85, temperature: 74, readErrors: 2 },
    ],
    trimDisabled: 1,
    pagefile: { count: 0, autoManaged: false },
    gpus: [{ name: 'Microsoft Basic Display Adapter' }, { name: 'NVIDIA GeForce GTX 1660', driverDate: ago(500) }],
  };
  const found = ids(hardware.analyze(f, NOW));
  for (const id of ['ram-xmp', 'ram-single', 'system-hdd', 'disk-wear-1', 'disk-temp-1', 'disk-errors-1', 'trim-off', 'no-pagefile', 'gpu-basic', 'gpu-old-NVIDIA GeForce GTX 1660']) {
    assert.ok(found.includes(id), `constat attendu : ${id}`);
  }
  assert.equal(hardware.analyze(f, NOW).find((x) => x.id === 'ram-xmp').severity, 'warning');
});

test('matériel : PC sain sans constat, portable sans conseil XMP agressif', () => {
  const healthy = {
    memory: [{ capacity: 8 * GB, speed: 3200, configured: 3200, formFactor: 8 }, { capacity: 8 * GB, speed: 3200, configured: 3200, formFactor: 8 }],
    memorySlots: 2,
    disks: [{ id: '0', media: 'SSD', health: 'Healthy', system: true, wear: 3, temperature: 40, readErrors: 0 }],
    trimDisabled: 0,
    pagefile: { count: 1, autoManaged: true },
    gpus: [{ name: 'NVIDIA GeForce RTX 4070', driverDate: ago(30) }],
  };
  assert.deepEqual(hardware.analyze(healthy, NOW), []);
  const laptop = hardware.analyze({ mobile: true, memory: [{ capacity: 8 * GB, speed: 3200, configured: 2666, formFactor: 12 }], memorySlots: 1 }, NOW);
  assert.equal(laptop.find((x) => x.id === 'ram-xmp').severity, 'info');
  // Mémoire soudée (format inconnu) : pas de conseil « ajoutez une barrette ».
  assert.ok(!ids(hardware.analyze({ memory: [{ capacity: 16 * GB, formFactor: 0 }], memorySlots: 2 }, NOW)).includes('ram-single'));
  assert.deepEqual(hardware.analyze(null, NOW), []);
});

test('test de bridage : verdicts', () => {
  const run = (perf, load, onBattery = false) =>
    hardware.analyzeThrottle({ maxMHz: 3000, onBattery, samples: [{ perf: 0, load: 0 }, ...Array.from({ length: 5 }, () => ({ perf, pctMax: Math.min(perf, 100), load }))] });
  assert.equal(run(110, 100).verdict, 'ok');
  assert.equal(run(110, 100).effectiveMHz, 3300);
  assert.equal(run(60, 100).verdict, 'bride');
  assert.equal(run(60, 100).finding.severity, 'warning');
  assert.equal(run(40, 100).finding.severity, 'critical');
  assert.equal(run(60, 100, true).verdict, 'batterie');
  assert.equal(run(60, 30).verdict, 'non-concluant');
  assert.equal(hardware.analyzeThrottle({}).verdict, 'inconnu');
});

test('santé : constats et seuils', () => {
  const f = {
    days: 14, bsod: 1, whea: 3, diskErrors: 1, unexpectedShutdowns: 2, rebootPending: true,
    apps: [{ name: 'Game.exe', crashes: 4, hangs: 1 }, { name: 'Rare.exe', crashes: 1, hangs: 0 }],
    commit: { totalKB: 100, freeKB: 8 },
    handleHogs: [{ name: 'leaky', handles: 25000 }],
    tasks: [{ name: 'Updater' }],
    services: Array.from({ length: 16 }, (_, i) => ({ name: `s${i}` })),
  };
  const found = ids(health.analyze(f));
  for (const id of ['bsod', 'whea', 'disk-events', 'shutdowns', 'app-game.exe', 'reboot-pending', 'commit', 'handles-leaky', 'hidden-tasks', 'third-party-services']) {
    assert.ok(found.includes(id), `constat attendu : ${id}`);
  }
  assert.ok(!found.includes('app-rare.exe'));
  assert.equal(health.analyze(f).find((x) => x.id === 'commit').severity, 'critical');
  assert.deepEqual(health.analyze({ days: 14, commit: { totalKB: 100, freeKB: 60 } }), []);
});

test('journal : mesures comparées à la référence, changements avec impact, écritures en série', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'optipc-journal-'));
  try {
    journal.init({ userDataDir: dir });
    await Promise.all([
      journal.recordChange('tweaks:apply', { id: 'transparency', label: 'Désactiver la transparence' }),
      journal.recordChange('startup:toggle', { id: 'HKCU_RUN|Spotify', enabled: false }),
    ]);
    const entries = await journal.read();
    assert.equal(entries.length, 2, 'aucune écriture perdue');
    assert.ok(entries.every((e) => e.type === 'change' && e.at));

    const built = journal.build([
      { type: 'measure', at: ago(5), values: { cpuMBs: 1000, diskMBs: 500, lastBootMs: 40000 } },
      { type: 'change', at: ago(4), action: 'tweaks:apply', id: 'animations' },
      { type: 'measure', at: ago(1), values: { cpuMBs: 1100, diskMBs: 250, lastBootMs: 30000 } },
    ]);
    assert.equal(built.measures[1].delta.cpuMBs, 10);
    assert.equal(built.measures[1].delta.diskMBs, -50);
    assert.equal(built.measures[1].delta.lastBootMs, -25);
    assert.equal(built.changes[0].verdict, 'attente');
    assert.equal(journal.deltaPct(0, 5), null);
    const reverted = journal.build([
      { type: 'change', at: ago(3), action: 'tweaks:apply', id: 'animations' },
      { type: 'change', at: ago(2), action: 'tweaks:revert', id: 'animations' },
      { type: 'change', at: ago(1), action: 'tweaks:apply', id: 'transparency' },
    ]);
    assert.deepEqual(reverted.changes.map((c) => c.reverted), [true, false, false]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('journal : mini-tests processeur et disque', async () => {
  assert.ok(journal.cpuBench(200) > 0);
  assert.ok((await journal.diskBench(8)) > 0);
});

test('script autonome à jour, lecture seule, encodé pour Windows PowerShell 5.1', () => {
  const gen = require('../scripts/build-analysis-script');
  const onDisk = fs.readFileSync(gen.OUTPUT, 'utf8');
  assert.equal(onDisk, gen.build(), 'relancez : npm run build:analysis');
  assert.ok(onDisk.startsWith('﻿'), 'BOM UTF-8 présent');
  assert.ok(!/\r(?!\n)|[^\r]\n/.test(onDisk), 'fins de ligne Windows (CRLF)');
  // Aucune commande d'écriture n'est embarquée.
  for (const forbidden of [/Set-ItemProperty/i, /New-ItemProperty/i, /Remove-Item/i, /powercfg\s+\/setactive/i, /Checkpoint-Computer/i, /Disable-ScheduledTask/i, /Stop-Process/i, /Invoke-WebRequest|Invoke-RestMethod/i]) {
    assert.ok(!forbidden.test(onDisk), `commande interdite : ${forbidden}`);
  }
  assert.equal(gen.PARTS.length, 7);
});

test("impact : l'effet d'un changement n'est pas attribué à son voisin", () => {
  // 3 démarrages à 40 s, changement A, 3 à 40 s, changement B, 3 à 28 s.
  const secs = [40, 40, 40, 40, 40, 40, 28, 28, 28];
  const boots = secs.map((s, i) => ({ at: ago(20 - i), totalMs: s * 1000 }));
  const a = { at: ago(16.5), action: 'tweaks:apply', id: 'transparency' };
  const b = { at: ago(13.5), action: 'startup:toggle', id: 'x' };
  const [ra, rb] = boot.impactOf([a, b], boots);
  assert.equal(ra.verdict, 'neutre', 'A seul : aucun effet');
  assert.equal(ra.reliable, true);
  assert.equal(rb.verdict, 'gain');
  // Deux changements sans redémarrage entre eux : mesurés ensemble, jamais « fiables » seuls.
  const c = { at: ago(13.4), action: 'tweaks:apply', id: 'animations' };
  const [, g1, g2] = boot.impactOf([a, b, c], boots);
  assert.equal(g1.grouped && g2.grouped, true);
  assert.equal(g1.reliable || g2.reliable, false);
  assert.equal(g1.verdict, 'gain');
});

test('journal abîmé : mis de côté, jamais écrasé', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'optipc-journal-'));
  try {
    journal.init({ userDataDir: dir });
    fs.writeFileSync(path.join(dir, 'journal.json'), '{"entries": [ tronqué');
    await journal.recordChange('cleaner:clean', {});
    const files = fs.readdirSync(dir);
    assert.ok(files.some((f) => /^journal\.corrupt-.*\.json$/.test(f)), files.join(', '));
    assert.equal((await journal.read()).length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('la mesure du journal est refusée en lecture seule (elle écrit un fichier de test)', () => {
  const ipc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'ipc.js'), 'utf8');
  const block = ipc.slice(ipc.indexOf('const WRITE_CHANNELS'), ipc.indexOf(']);', ipc.indexOf('const WRITE_CHANNELS')));
  assert.match(block, /'journal:measure'/);
  assert.doesNotMatch(block, /'deep:/, "l'analyse approfondie reste disponible en lecture seule");
});
