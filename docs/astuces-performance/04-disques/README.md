# Disques

[← Index](../INDEX.md)

| Astuce | Pourquoi | Gain réel | Risque | OptiPC |
| --- | --- | --- | --- | --- |
| Garder 15 % d'espace libre sur le disque système | Windows, les mises à jour et les SSD en ont besoin | Évite les ralentissements brutaux | Nul | Fait |
| Nettoyer temporaires, caches, corbeille | Espace récupéré | Espace, rarement de la vitesse | Nul (fichiers de plus de 24 h) | Fait |
| Vérifier la santé du disque (SMART) | `Get-StorageReliabilityCounter` : usure, température, erreurs de lecture/écriture, heures de fonctionnement | Prévenir une panne avant la perte des données | Aucun (lecture, admin requis) | Lot 0.3 |
| Vérifier que TRIM est actif | `fsutil behavior query DisableDeleteNotify` (0 = actif) | Un SSD sans TRIM ralentit avec le temps | Aucun (lecture) | Lot 0.3 (Conseil) ; activation : Prévu |
| SSD trop chaud (plus de 70 °C) | Les SSD NVMe ralentissent pour se protéger | Débit stable | Aucun | Lot 0.3 (Conseil : dissipateur, aération) |
| Ne jamais défragmenter un SSD | Windows « optimise » les SSD par TRIM, ce qui est correct ; une défragmentation classique les use | — | — | Voir « À éviter » |
| Erreurs disque dans le journal (événements 7, 51, 153) | Secteurs défectueux, délais d'accès | Alerte : sauvegarder vite | Aucun | Lot 0.3 |
