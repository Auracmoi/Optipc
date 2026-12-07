'use strict';

/*
 * Processus « moteur » (Electron utilityProcess).
 *
 * Toutes les opérations système (mesures, PowerShell, nettoyage…) s'exécutent ici,
 * jamais dans le processus principal. Certaines bibliothèques lancent des commandes
 * Windows bloquantes (execSync) : dans le processus principal, elles gèleraient la
 * fenêtre (fenêtre grise « Ne répond pas »). Ici, elles ne bloquent que le moteur.
 */

const system = require('./lib/system');
const monitor = require('./lib/monitor');
const cleaner = require('./lib/cleaner');
const startup = require('./lib/startup');
const tweaks = require('./lib/tweaks');
const security = require('./lib/security');
const diagnostics = require('./lib/diagnostics');
const boot = require('./lib/boot');
const hardware = require('./lib/hardware');
const health = require('./lib/health');
const journal = require('./lib/journal');

const port = process.parentPort;
if (!port) {
  throw new Error('backend.js doit être lancé par utilityProcess.fork().');
}

// Dossier de données transmis en argument de lancement par backend-client.js.
const USER_DATA_ARG = '--optipc-user-data=';
const userDataArg = process.argv.find((a) => a.startsWith(USER_DATA_ARG));
if (!userDataArg) throw new Error('Dossier de données manquant au lancement du moteur.');
const userDataDir = userDataArg.slice(USER_DATA_ARG.length);
tweaks.init({ userDataDir });
journal.init({ userDataDir });

const admin = () => system.isAdmin();
const emit = (event, payload) => port.postMessage({ event, payload });

/** Exécute une action qui modifie le PC, puis la note dans le journal (pour mesurer son effet). */
async function recorded(action, details, fn) {
  const result = await fn();
  await journal.recordChange(action, details);
  return result;
}

function tweakLabel(id) {
  if (id === 'power-plan') return 'Mode d\'alimentation « Performances élevées »';
  return tweaks.REGISTRY_TWEAKS.find((t) => t.id === id)?.title || id;
}

// Liste fermée des opérations disponibles.
const HANDLERS = {
  'app:info': () => system.getAppInfo(),

  'monitor:static': () => monitor.getStaticInfo(),
  'monitor:live': () => monitor.getLiveMetrics(),
  'monitor:processes': () => monitor.getProcesses(),
  'monitor:kill': (pid, name, selfPids) => monitor.killProcess(pid, name, { selfPids }),

  'cleaner:scan': async () => cleaner.scan({ isAdmin: await admin() }),
  'cleaner:clean': async (ids) => recorded('cleaner:clean', { label: 'Nettoyage du disque', ids }, async () => cleaner.clean(ids, { isAdmin: await admin() })),

  'startup:list': () => startup.list(),
  'startup:toggle': async (id, enabled, name) =>
    recorded('startup:toggle', { id, enabled: Boolean(enabled), label: `${typeof name === 'string' && name.trim() ? name.trim().slice(0, 80) : String(id).split('|').pop()} ${enabled ? 'activé' : 'désactivé'} au démarrage` }, async () =>
      startup.setEnabled(id, enabled, { isAdmin: await admin() })),

  'tweaks:list': () => tweaks.list(),
  'tweaks:apply': (id) => recorded('tweaks:apply', { id, label: tweakLabel(id) }, () => tweaks.apply(id)),
  'tweaks:revert': (id) => recorded('tweaks:revert', { id, label: `Annulé : ${tweakLabel(id)}` }, () => tweaks.revert(id)),
  'tweaks:restorePoint': () => tweaks.createRestorePoint(),

  'security:status': () => security.getStatus(),
  'security:update': () => security.updateSignatures(),
  'security:scan': (opts) => security.startScan(opts || {}, (state) => emit('security:scan-finished', state)),
  'security:scanState': () => security.getScanState(),
  'security:threats': () => security.getThreats(),
  'security:removeThreats': () => security.removeThreats(),
  'security:audit': () => security.runAudit(),

  'diagnostics:run': async () => diagnostics.run({ isAdmin: await admin() }),

  'deep:boot': () => boot.analyze(),
  'deep:hardware': () => hardware.collect(),
  'deep:throttle': () => hardware.throttleTest(),
  'deep:health': () => health.collect(),

  'journal:get': () => journal.get(),
  'journal:measure': (label) => journal.measure({ label: typeof label === 'string' ? label.slice(0, 80) : null }),
};

port.on('message', async (msg) => {
  const { id } = msg.data || {};
  const fn = HANDLERS[msg.data?.channel];
  if (!fn) {
    port.postMessage({ id, ok: false, error: `Opération inconnue : ${msg.data?.channel}` });
    return;
  }
  try {
    const data = await fn(...(msg.data.args || []));
    port.postMessage({ id, ok: true, data });
  } catch (err) {
    port.postMessage({ id, ok: false, error: err?.message || String(err), code: err?.code });
  }
});

process.on('uncaughtException', (err) => emit('log', `Erreur non gérée dans le moteur : ${err?.stack || err}`));
process.on('unhandledRejection', (err) => emit('log', `Promesse rejetée dans le moteur : ${err?.stack || err}`));

module.exports = { CHANNELS: Object.keys(HANDLERS) };
