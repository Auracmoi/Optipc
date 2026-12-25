'use strict';

const { spawn } = require('node:child_process');
const { encodeScript } = require('./powershell');

/*
 * PowerShell gardé ouvert pour les lectures répétées (mesures en direct).
 * Démarrer PowerShell coûte bien plus cher que la lecture elle-même : un seul
 * processus répond donc à toutes les demandes.
 *
 * Le script est fixe : seules des données JSON passent par l'entrée standard,
 * une ligne par demande et une ligne par réponse. Quand l'entrée se ferme (fin
 * du moteur, même brutale), la boucle se termine et PowerShell s'arrête.
 */

/** Script de la session. `body` lit $q (la demande) et remplit $r (la réponse). */
function sessionScript(body) {
  return `
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $r = @{}; $q = $null
  try {
    $q = $line | ConvertFrom-Json
    ${body}
    $o = @{ id = $q.id; ok = $true; data = $r }
  } catch { $o = @{ id = $(if ($q) { $q.id }); ok = $false; error = $_.Exception.Message } }
  [Console]::Out.WriteLine((Out-Json $o))
  [Console]::Out.Flush()
}`;
}

function spawnPowerShell(script) {
  return spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodeScript(script)],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] },
  );
}

/**
 * @param {string} body  Corps du script (voir sessionScript).
 * @param {object} [opts]
 * @param {number} [opts.timeoutMs]  Sans réponse dans ce délai, PowerShell est arrêté.
 * @param {number} [opts.idleMs]     Fermeture après ce temps sans demande (libère la mémoire).
 * @param {number} [opts.retryMs]    Pause après un échec, pour ne pas relancer PowerShell en boucle.
 * @param {Function} [opts.launch]   Remplacé dans les tests.
 */
function createSession(body, { timeoutMs = 60_000, idleMs = 45_000, retryMs = 5_000, launch = spawnPowerShell } = {}) {
  const script = sessionScript(body);
  let current = null; // { child, pending: Map(id -> { resolve, reject, timer }) }
  let nextId = 1;
  let idleTimer = null;
  let retryAt = 0;

  /** Arrête cette session et refuse ses demandes en attente. Sans effet si elle est déjà arrêtée. */
  function end(session, err) {
    if (session.ended) return;
    session.ended = true;
    if (current === session) {
      current = null;
      clearTimeout(idleTimer);
      if (err) retryAt = Date.now() + retryMs;
    }
    for (const p of session.pending.values()) {
      clearTimeout(p.timer);
      p.reject(err || new Error('Session PowerShell fermée.'));
    }
    session.pending.clear();
    session.child.kill();
  }

  function onLine(session, line) {
    let msg;
    try {
      msg = JSON.parse(line.trim());
    } catch {
      return; // ligne parasite : la vraie réponse suit, ou le délai expire
    }
    const p = session.pending.get(msg?.id);
    if (!p) return;
    session.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.ok) p.resolve(msg.data);
    else p.reject(new Error(msg.error || 'La lecture PowerShell a échoué.'));
  }

  function start() {
    const child = launch(script);
    const session = { child, pending: new Map(), ended: false };
    let buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      buffer += d;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) onLine(session, line);
    });
    child.stdin.on('error', (err) => end(session, err));
    child.on('error', (err) => end(session, err));
    child.on('close', (code) => end(session, new Error(`PowerShell s'est arrêté (code ${code}).`)));
    // La session ne doit pas empêcher Node de se terminer ; une demande en cours garde son minuteur actif.
    child.unref();
    child.stdin.unref?.();
    child.stdout.unref?.();
    return session;
  }

  function request(payload = {}) {
    return new Promise((resolve, reject) => {
      if (!current) {
        if (Date.now() < retryAt) {
          reject(new Error('PowerShell vient d\'échouer : nouvel essai dans quelques secondes.'));
          return;
        }
        current = start();
      }
      const session = current;
      const id = nextId++;
      const timer = setTimeout(
        () => end(session, new Error(`PowerShell n'a pas répondu dans le délai imparti (${Math.round(timeoutMs / 1000)} s).`)),
        timeoutMs,
      );
      session.pending.set(id, { resolve, reject, timer });
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => { if (!session.pending.size) end(session); }, Math.max(idleMs, timeoutMs));
      idleTimer.unref();
      session.child.stdin.write(`${JSON.stringify({ ...payload, id })}\n`);
    });
  }

  return { request, close: () => { if (current) end(current); }, isOpen: () => Boolean(current) };
}

module.exports = { createSession, sessionScript };
