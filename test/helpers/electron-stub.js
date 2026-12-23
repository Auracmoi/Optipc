'use strict';

// Hors d'Electron, require('electron') télécharge et décompresse le binaire s'il manque (après un `npm ci`) :
// deux fichiers de test le font alors en même temps, et le moindre raté fait échouer le fichier entier.
// Les tests n'utilisent pas l'API d'Electron : à charger AVANT src/main/ipc.js.
const id = require.resolve('electron');
require.cache[id] = { id, filename: id, loaded: true, exports: {} };
