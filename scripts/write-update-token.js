'use strict';

/*
 * Utilisé UNIQUEMENT par la construction officielle (GitHub Actions) :
 * écrit le token de lecture des mises à jour (secret OPTIPC_UPDATE_TOKEN)
 * dans src/main/update-token.json, fichier ignoré par git.
 * Le token n'est jamais affiché.
 */

const fs = require('node:fs');
const path = require('node:path');

const token = (process.env.OPTIPC_UPDATE_TOKEN || '').trim();
if (!token) {
  console.error(
    'Secret OPTIPC_UPDATE_TOKEN absent : ajoutez-le dans GitHub > Settings > Secrets and variables > Actions.',
  );
  process.exit(1);
}
const file = path.join(__dirname, '..', 'src', 'main', 'update-token.json');
fs.writeFileSync(file, JSON.stringify({ token }), { encoding: 'utf8', mode: 0o600 });
console.log('Token de mise à jour écrit (valeur masquée).');
