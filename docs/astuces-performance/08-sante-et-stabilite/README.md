# Santé et stabilité

[← Index](../INDEX.md)

Un PC qui plante n'est pas « lent » : il est malade. Ces signaux sont dans les journaux Windows, rarement lus.

| Signal | Où le lire | Ce qu'il veut dire | OptiPC |
| --- | --- | --- | --- |
| Écrans bleus | Journal Système, `WER-SystemErrorReporting` 1001 | Pilote ou matériel défaillant | Lot 0.3 |
| Erreurs matérielles WHEA | Journal Système, `WHEA-Logger` | Processeur, RAM ou carte mère ; souvent XMP ou overclock instable | Lot 0.3 |
| Arrêts inattendus | Journal Système, `Kernel-Power` 41 | Coupure, surchauffe, alimentation faible | Lot 0.3 |
| Plantages et blocages d'applications | Journal Application, `Application Error` 1000 et `Application Hang` 1002 | Programme à mettre à jour ou réinstaller | Lot 0.3 (par application) |
| Erreurs disque | Journal Système, source `disk` 7, 51, 153 | Disque en fin de vie : sauvegarder | Lot 0.3 |
| Redémarrage en attente | Clés `RebootPending` et `RebootRequired` | Mises à jour non terminées | Lot 0.3 |
