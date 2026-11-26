'use strict';

/*
 * Mise à jour automatique depuis les versions (Releases) du dépôt GitHub privé.
 *
 * Le token de LECTURE SEULE n'est jamais dans le code : la construction officielle
 * (GitHub Actions) l'écrit dans update-token.json à partir du secret OPTIPC_UPDATE_TOKEN.
 * Sans ce fichier (développement, construction locale), la mise à jour est désactivée.
 */

const fs = require('node:fs');
const path = require('node:path');
const log = require('./log');

const REPO = Object.freeze({ owner: 'Auracmoi', repo: 'Optipc' });
const TOKEN_FILE = path.join(__dirname, 'update-token.json');
const FIRST_CHECK_DELAY = 15_000;
const CHECK_INTERVAL = 6 * 60 * 60_000; // toutes les 6 heures

let status = { state: 'disabled', version: null, percent: 0, error: null };
let quitAndInstall = null; // fourni par electron-updater une fois démarré
const listeners = new Set();

function readToken(file = TOKEN_FILE) {
  try {
    const { token } = JSON.parse(fs.readFileSync(file, 'utf8'));
    return typeof token === 'string' && token.trim() ? token.trim() : null;
  } catch {
    return null;
  }
}

function setStatus(patch) {
  status = { ...status, ...patch };
  for (const l of listeners) l({ ...status });
}

function onStatus(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function getStatus() {
  return { ...status };
}

/** Démarre la vérification périodique. Ne fait rien hors d'une construction Windows officielle. */
function start({ app }) {
  if (!app.isPackaged || process.platform !== 'win32') return getStatus();
  const token = readToken();
  if (!token) {
    log.write('Mise à jour automatique désactivée : aucun token de lecture dans cette construction.');
    return getStatus();
  }

  // Chargé seulement ici : inutile (et absent du chemin critique) en développement.
  const { autoUpdater } = require('electron-updater');
  autoUpdater.logger = { info: () => {}, warn: (m) => log.write(`[mise à jour] ${m}`), error: (m) => log.write(`[mise à jour] ${m}`), debug: () => {} };
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.setFeedURL({ provider: 'github', owner: REPO.owner, repo: REPO.repo, private: true, token });

  autoUpdater.on('checking-for-update', () => setStatus({ state: 'checking', error: null }));
  autoUpdater.on('update-not-available', () => setStatus({ state: 'up-to-date' }));
  autoUpdater.on('update-available', (info) => setStatus({ state: 'downloading', version: info.version, percent: 0 }));
  autoUpdater.on('download-progress', (p) => setStatus({ state: 'downloading', percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', (info) => setStatus({ state: 'ready', version: info.version, percent: 100 }));
  autoUpdater.on('error', (err) => {
    // Le message ne contient jamais le token ; on le journalise sans la pile.
    log.write(`[mise à jour] échec : ${err?.message || err}`);
    setStatus({ state: 'error', error: 'La vérification des mises à jour a échoué. Nouvel essai plus tard.' });
  });

  const check = () => autoUpdater.checkForUpdates().catch(() => {}); // l'erreur passe par l'événement 'error'
  setTimeout(check, FIRST_CHECK_DELAY);
  setInterval(check, CHECK_INTERVAL);
  setStatus({ state: 'idle' });

  quitAndInstall = () => autoUpdater.quitAndInstall(false, true);
  return getStatus();
}

/** Redémarre l'application pour installer la mise à jour téléchargée. */
function install() {
  if (status.state !== 'ready' || !quitAndInstall) throw new Error('Aucune mise à jour prête à installer.');
  setImmediate(quitAndInstall);
  return true;
}

module.exports = { start, getStatus, onStatus, install, readToken, REPO };
