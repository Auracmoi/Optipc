'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const updater = require('../src/main/updater');

const ROOT = path.join(__dirname, '..');

test('lecture du token : fichier valide, absent ou mal formé', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'optipc-upd-'));
  try {
    const f = path.join(dir, 't.json');
    assert.equal(updater.readToken(f), null, 'absent');
    fs.writeFileSync(f, '{pas du json');
    assert.equal(updater.readToken(f), null, 'mal formé');
    fs.writeFileSync(f, JSON.stringify({ token: '   ' }));
    assert.equal(updater.readToken(f), null, 'vide');
    fs.writeFileSync(f, JSON.stringify({ token: ' github_pat_EXEMPLE ' }));
    assert.equal(updater.readToken(f), 'github_pat_EXEMPLE');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hors construction Windows officielle : mise à jour désactivée', () => {
  assert.equal(updater.start({ app: { isPackaged: false } }).state, 'disabled');
  assert.throws(() => updater.install(), /Aucune mise à jour/);
});

test("le fichier du token n'est jamais suivi par git", () => {
  const out = execFileSync('git', ['check-ignore', 'src/main/update-token.json'], { cwd: ROOT, encoding: 'utf8' });
  assert.match(out, /update-token\.json/);
  const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' });
  assert.ok(!/update-token\.json/.test(tracked));
});

test('le script de construction exige le secret et ne l\'affiche pas', () => {
  const script = path.join(ROOT, 'scripts', 'write-update-token.js');
  const env = { ...process.env, OPTIPC_UPDATE_TOKEN: '' };
  assert.throws(() => execFileSync(process.execPath, [script], { env, stdio: 'pipe' }));
  const target = path.join(ROOT, 'src', 'main', 'update-token.json');
  try {
    const out = execFileSync(process.execPath, [script], { env: { ...process.env, OPTIPC_UPDATE_TOKEN: 'github_pat_SECRET_TEST' }, encoding: 'utf8' });
    assert.ok(!out.includes('SECRET_TEST'), 'valeur jamais affichée');
    assert.equal(updater.readToken(target), 'github_pat_SECRET_TEST');
  } finally {
    fs.rmSync(target, { force: true });
  }
});
