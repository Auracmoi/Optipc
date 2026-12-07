'use strict';

/*
 * Journal des mesures : mini-tests reproductibles (processeur, disque), changements
 * datés faits par OptiPC, et impact de chaque changement sur le temps de démarrage
 * mesuré par Windows. Stocké dans le dossier de données d'OptiPC (journal.json).
 */

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const boot = require('./boot');

const MAX_ENTRIES = 500;
const MB = 1024 ** 2;

let journalFile = null;
let queue = Promise.resolve(); // écritures en série : jamais deux à la fois

function init({ userDataDir }) {
  journalFile = path.join(userDataDir, 'journal.json');
}

async function read() {
  let text;
  try {
    text = await fs.readFile(journalFile, 'utf8');
  } catch {
    return []; // pas encore de journal
  }
  try {
    const data = JSON.parse(text);
    if (Array.isArray(data?.entries)) return data.entries;
  } catch {
    /* fichier abîmé : traité ci-dessous */
  }
  // Fichier abîmé : on le met de côté au lieu de l'écraser, pour ne pas perdre l'historique.
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  await fs.rename(journalFile, journalFile.replace(/\.json$/, `.corrupt-${stamp}.json`)).catch(() => {});
  return [];
}

function append(entry) {
  const job = queue.then(async () => {
    const entries = await read();
    entries.push({ at: new Date().toISOString(), ...entry });
    const kept = entries.slice(-MAX_ENTRIES);
    await fs.mkdir(path.dirname(journalFile), { recursive: true });
    const tmp = `${journalFile}.tmp`;
    await fs.writeFile(tmp, JSON.stringify({ version: 1, entries: kept }, null, 2), 'utf8');
    await fs.rename(tmp, journalFile);
    return kept[kept.length - 1];
  });
  queue = job.catch(() => {});
  return job;
}

/** Note un changement fait par OptiPC (réglage, démarrage, nettoyage). Ne fait jamais échouer l'action. */
async function recordChange(action, details = {}) {
  if (!journalFile) return null;
  try {
    return await append({ type: 'change', action, ...details });
  } catch {
    return null;
  }
}

/** Test processeur : nombre d'empreintes SHA-256 d'un bloc de 1 Mo calculées en 2 secondes (plus = mieux). */
function cpuBench(ms = 2000) {
  const buf = crypto.randomBytes(MB);
  const end = performance.now() + ms;
  let n = 0;
  while (performance.now() < end) {
    crypto.createHash('sha256').update(buf).digest();
    n++;
  }
  return Math.round((n * 1000) / ms); // Mo hachés par seconde
}

/** Test disque : écriture séquentielle de 128 Mo, forcée jusqu'au disque, dans le dossier temporaire. */
async function diskBench(sizeMB = 128) {
  const file = path.join(os.tmpdir(), `optipc-bench-${process.pid}-${Date.now()}.tmp`);
  const chunk = crypto.randomBytes(4 * MB);
  const handle = await fs.open(file, 'w');
  try {
    const start = performance.now();
    for (let written = 0; written < sizeMB; written += 4) await handle.write(chunk);
    await handle.sync();
    const sec = (performance.now() - start) / 1000;
    return Math.round(sizeMB / sec); // Mo/s
  } finally {
    await handle.close().catch(() => {});
    await fs.rm(file, { force: true }).catch(() => {});
  }
}

/** Mesure complète, enregistrée dans le journal. */
async function measure({ label = null } = {}) {
  const cpuMBs = cpuBench();
  let diskMBs = null;
  try {
    diskMBs = await diskBench();
  } catch {
    /* disque plein ou dossier temporaire inaccessible : mesure absente */
  }
  let lastBootMs = null;
  if (process.platform === 'win32') {
    try {
      lastBootMs = (await boot.analyze()).stats?.lastMs ?? null;
    } catch {
      /* journal de démarrage illisible */
    }
  }
  const values = {
    cpuMBs,
    diskMBs,
    freeMemMB: Math.round(os.freemem() / MB),
    lastBootMs,
  };
  return append({ type: 'measure', label, values });
}

/** Écart en % entre deux valeurs (null si incomparable). */
function deltaPct(before, after) {
  if (typeof before !== 'number' || typeof after !== 'number' || before <= 0) return null;
  return Math.round(((after - before) / before) * 100);
}

/**
 * Assemble le journal pour l'affichage : mesures comparées à la première (référence),
 * et changements avec leur impact sur le démarrage. Fonction pure, testée.
 */
function build(entries, boots = []) {
  const measures = entries.filter((e) => e.type === 'measure');
  const ref = measures[0]?.values || null;
  const withDelta = measures.map((m) => ({
    ...m,
    delta: ref
      ? { cpuMBs: deltaPct(ref.cpuMBs, m.values.cpuMBs), diskMBs: deltaPct(ref.diskMBs, m.values.diskMBs), lastBootMs: deltaPct(ref.lastBootMs, m.values.lastBootMs) }
      : null,
  }));
  const changes = entries
    .filter((e) => e.type === 'change')
    .map((c, i, all) => ({
      ...c,
      // Un réglage annulé ensuite ne peut plus être annulé une seconde fois.
      reverted: c.action === 'tweaks:apply' && all.slice(i + 1).some((x) => x.action === 'tweaks:revert' && x.id === c.id),
    }));
  return { measures: withDelta, changes: boot.impactOf(changes, boots), entries: entries.length };
}

async function get() {
  const entries = await read();
  let boots = [];
  if (process.platform === 'win32') {
    try {
      boots = (await boot.analyze()).boots || [];
    } catch {
      /* sans historique de démarrage, l'impact reste « en attente » */
    }
  }
  return { ...build(entries, boots), bootsKnown: boots.length };
}

module.exports = { init, recordChange, measure, get, build, deltaPct, read, cpuBench, diskBench };
