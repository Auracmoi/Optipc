'use strict';

// Mesures en direct : session PowerShell gardée ouverte (faux processus) et calculs.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { createSession } = require('../src/main/lib/ps-session');
const { networkRate, averageTemperature, createWindowsReader } = require('../src/main/lib/monitor');

/** Faux PowerShell : `asked` reçoit les demandes, `say` écrit sur la sortie. */
function fakeLauncher() {
  const children = [];
  const launch = () => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), asked: [], killed: false, unref() {},
      kill() { child.killed = true; },
      say: (text) => child.stdout.write(text),
    });
    child.stdin.on('data', (d) => String(d).split('\n').filter(Boolean).forEach((l) => child.asked.push(JSON.parse(l))));
    children.push(child);
    return child;
  };
  return { launch, children };
}
const tick = () => new Promise((r) => setImmediate(r));
const answer = (id, data) => `${JSON.stringify({ id, ok: true, data })}\r\n`;

test('session : un seul PowerShell, réponses reliées à leur demande même coupées ou dans le désordre', async () => {
  const { launch, children } = fakeLauncher();
  const s = createSession('', { launch });
  const a = s.request({ slow: true });
  const b = s.request({ slow: false });
  await tick();
  assert.equal(children.length, 1);
  const [qa, qb] = children[0].asked;
  assert.equal(qa.slow, true);
  children[0].say(`\uFEFF${answer(qb.id, 'B')}`);
  const text = answer(qa.id, 'é');
  children[0].say(text.slice(0, 9));
  await tick();
  children[0].say(text.slice(9));
  assert.deepEqual(await Promise.all([a, b]), ['é', 'B']);
  const c = s.request();
  await tick();
  children[0].say(`${JSON.stringify({ id: children[0].asked[2].id, ok: false, error: 'refusé' })}\n`);
  await assert.rejects(c, /refusé/);
  assert.equal(s.isOpen(), true, 'une lecture en erreur ne ferme pas la session');
  s.close();
  assert.equal(children[0].killed, true);
});

test('session : sans réponse, PowerShell est arrêté puis relancé', async () => {
  const { launch, children } = fakeLauncher();
  const s = createSession('', { launch, timeoutMs: 20, retryMs: 0 });
  await assert.rejects(s.request(), /délai/);
  assert.equal(children[0].killed, true);
  const again = s.request();
  await tick();
  assert.equal(children.length, 2);
  children[0].emit('close', 1); // l'ancien processus ne doit pas toucher à la nouvelle session
  children[1].say(answer(children[1].asked[0].id, 'ok'));
  assert.equal(await again, 'ok');
  s.close();
});

test('session : arrêt inattendu, refus immédiat puis pause avant la relance', async () => {
  const { launch, children } = fakeLauncher();
  const s = createSession('', { launch, retryMs: 30 });
  const lost = s.request();
  children[0].emit('close', 1);
  await assert.rejects(lost, /arrêté/);
  await assert.rejects(s.request(), /nouvel essai/);
  assert.equal(children.length, 1, 'pas de relance en boucle');
  await new Promise((r) => setTimeout(r, 40));
  const ok = s.request();
  await tick();
  children[1].say(answer(children[1].asked[0].id, 1));
  assert.equal(await ok, 1);
  s.close();
});

test('session : fermée après un temps sans demande', async () => {
  const { launch, children } = fakeLauncher();
  const s = createSession('', { launch, timeoutMs: 10, idleMs: 20 });
  const r = s.request();
  await tick();
  children[0].say(answer(children[0].asked[0].id, 1));
  await r;
  await new Promise((done) => setTimeout(done, 60));
  assert.equal(s.isOpen(), false);
  assert.equal(children[0].killed, true);
});

test('débit réseau : somme des cartes, carte nouvelle et compteur remis à zéro ignorés', () => {
  const a = { t: 1000, net: [{ name: 'Wi-Fi', rx: 100, tx: 10 }, { name: 'VPN', rx: 9000, tx: 9000 }] };
  const b = { t: 3000, net: [{ name: 'Wi-Fi', rx: 2100, tx: 410 }, { name: 'VPN', rx: 5, tx: 5 }, { name: 'USB', rx: 1e9, tx: 1e9 }] };
  assert.deepEqual(networkRate(a, b), { rxPerSec: 1000, txPerSec: 200 });
  assert.deepEqual(networkRate(null, b), { rxPerSec: 0, txPerSec: 0 });
  assert.deepEqual(networkRate(b, b), { rxPerSec: 0, txPerSec: 0 });
});

test('température : dixièmes de kelvin convertis, null si absente', () => {
  assert.equal(averageTemperature([3232, 3252]), 51);
  assert.equal(averageTemperature(undefined), null);
  assert.equal(averageTemperature([]), null);
});

test('lecture Windows : disques relus toutes les 30 s, derniers disques gardés si PowerShell échoue', async () => {
  let clock = 0;
  let fail = false;
  const asked = [];
  const read = createWindowsReader(async (q) => {
    asked.push(q.slow);
    if (fail) throw new Error('panne');
    return { t: clock, net: { name: 'Wi-Fi', rx: clock, tx: 0 }, ...(q.slow ? { disks: { mount: 'C:', fs: 'NTFS', size: 200, free: 50 } } : {}) };
  }, () => clock);
  const disk = { mount: 'C:', fs: 'C:', type: 'NTFS', size: 200, used: 150, free: 50, percent: 75 };
  assert.deepEqual(await read(), { disks: [disk], temperature: null, network: { rxPerSec: 0, txPerSec: 0 } });
  clock = 2000;
  assert.deepEqual((await read()).network, { rxPerSec: 1000, txPerSec: 0 });
  clock = 31_000;
  fail = true;
  assert.deepEqual(await read(), { disks: [disk], temperature: null, network: { rxPerSec: 0, txPerSec: 0 } });
  assert.deepEqual(asked, [true, false, true]);
});

test('lecture Windows : une lecture lente en échec ne bloque pas les suivantes', async () => {
  let clock = 0;
  const asked = [];
  const read = createWindowsReader(async (q) => {
    asked.push(q.slow);
    if (q.slow) throw new Error('délai');
    return { t: clock, net: [] };
  }, () => clock);
  for (clock of [0, 1000, 29_000, 30_000]) await read();
  assert.deepEqual(asked, [true, false, false, true]);
});

test('lecture Windows : le diagnostic force la relecture des disques', async () => {
  let clock = 0;
  let free = 5;
  const read = createWindowsReader(async (q) => ({ t: clock, net: [], ...(q.slow ? { disks: [{ mount: 'C:', fs: 'NTFS', size: 100, free }] } : {}) }), () => clock);
  await read();
  free = 40;
  clock = 15_000;
  assert.equal((await read()).disks[0].free, 5);
  assert.equal((await read({ fresh: true })).disks[0].free, 40);
});
