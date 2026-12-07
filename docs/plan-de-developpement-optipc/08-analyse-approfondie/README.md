# Analyse approfondie et mesures (version 0.3)

[← Index](../INDEX.md)

Ajouté le 7 déc. 2026 à la demande du propriétaire, qui lève pour ce lot la règle « aucune nouvelle fonction avant le point de décision ». Toutes les fonctions de ce lot **lisent** l'état du PC ; aucune ne modifie Windows. Catalogue complet : [astuces de performance](../../astuces-performance/INDEX.md).

## Tâches

- [x] Carnet des astuces (fiables, à éviter), classé par catégorie
- [x] Analyse du démarrage : historique des temps (événement 100) et coupables (101 à 109)
- [x] Goulots matériels : RAM bridée (XMP), simple canal, barrettes différentes, disque système mécanique, santé SMART, TRIM, fichier d'échange, pilote graphique
- [x] Test de bridage du processeur (charge de 5 s)
- [x] Santé : écrans bleus, WHEA, arrêts inattendus, plantages par application, erreurs disque, redémarrage en attente, mémoire engagée, fuites de handles
- [x] Démarrage caché : tâches planifiées à l'ouverture de session, services tiers automatiques
- [x] Journal : mini-tests processeur/disque, changements datés, impact mesuré sur le démarrage, proposition d'annulation
- [x] Script autonome `outils/analyse-approfondie.ps1` (même code que l'appli) pour analyser un PC sans installer OptiPC
- [ ] Vérifier chaque script sur un vrai Windows 10 et 11 (français et anglais), avec et sans droits administrateur
- [ ] Remplir le journal des mesures avec le PC du propriétaire puis les testeurs

## Suite possible (après mesures réelles)

| Idée | Condition |
| --- | --- |
| Désactiver une tâche planifiée de démarrage en un clic | La liste s'avère utile sur des PC réels |
| Activer TRIM en un clic | TRIM trouvé désactivé sur au moins un PC testé |
| Annulation automatique des réglages sans effet | Mesures assez stables pour ne pas annuler à tort |
