# Démarrage

[← Index](../INDEX.md)

| Astuce | Pourquoi | Gain réel | Risque | OptiPC |
| --- | --- | --- | --- | --- |
| Désactiver les programmes inutiles au démarrage (registre, dossier Démarrage) | Chacun charge du disque et occupe la mémoire en permanence | 5 à 30 s d'ouverture de session sur un PC chargé | Nul, réversible | Fait |
| Nommer les coupables mesurés par Windows | Événements 101 (application), 102 (pilote), 103 (service), 106 (optimisation en arrière-plan), 109 (périphérique) : Windows indique **qui** a ralenti le démarrage et de combien de millisecondes | Cibler le vrai problème au lieu de tout désactiver | Aucun (lecture) | Lot 0.3 |
| Repérer les tâches planifiées lancées à l'ouverture de session | Beaucoup de logiciels (lanceurs de jeux, mises à jour d'éditeurs) s'y cachent : invisibles dans le Gestionnaire des tâches | Variable, souvent plusieurs secondes | Aucun (lecture) | Lot 0.3 (liste) ; désactivation : Prévu |
| Repérer les services tiers en démarrage automatique | Services d'éditeurs (mises à jour, télémétrie, RGB) toujours actifs | Mémoire et processeur libérés | Lecture : aucun. Désactiver un service peut casser son logiciel | Lot 0.3 (liste) ; action : Conseil |
| Mettre les services de mise à jour d'éditeurs en « Manuel » plutôt que « Désactivé » | Le logiciel peut encore le lancer quand il en a besoin | Petit | Faible | Conseil |
| Redémarrer au lieu d'Arrêter après une mise à jour | Avec le démarrage rapide, « Arrêter » met le noyau en veille prolongée : les fuites et pilotes bloqués persistent | Résout les « PC lent depuis des jours » | Nul | Fait (alerte après 7 jours) |
