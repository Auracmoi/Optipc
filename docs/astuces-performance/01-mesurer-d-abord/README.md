# Mesurer d'abord

[← Index](../INDEX.md)

Sans mesure, « mon PC va plus vite » n'est qu'une impression. OptiPC mesure tout ce qu'il change.

| Astuce | Pourquoi | Gain réel | Risque | OptiPC |
| --- | --- | --- | --- | --- |
| Lire le temps de démarrage enregistré par Windows | Windows note la durée de chaque démarrage complet (journal *Diagnostics-Performance*, événement 100). Aucune mesure à faire soi-même, et un historique déjà disponible | Permet de chiffrer chaque optimisation du démarrage | Aucun (lecture) | Lot 0.3 |
| Comparer la médiane des démarrages avant/après un changement | Un démarrage isolé varie de ±20 % (mises à jour, réseau). La médiane de plusieurs démarrages est fiable | Évite de croire à un faux gain | Aucun | Lot 0.3 |
| Mini-test processeur et disque | Même calcul et même écriture de fichier à chaque fois : comparable dans le temps | Détecte un PC qui ralentit (chaleur, disque usé) | Aucun (fichier temporaire supprimé) | Lot 0.3 |
| Journal des changements | Chaque réglage appliqué, programme désactivé ou nettoyage est daté | Relier une amélioration (ou une dégradation) à sa cause | Aucun | Lot 0.3 |
| Proposer l'annulation d'un réglage sans effet | Un réglage qui ne fait rien n'a pas à rester | Système plus proche de l'origine | Aucun : on revient à la valeur sauvegardée | Lot 0.3 (proposé, pas automatique : un seul démarrage lent ne prouve rien) |

Limite connue : l'événement 100 n'est écrit qu'après un **démarrage complet**. Avec le « démarrage rapide » de Windows, « Arrêter » puis rallumer n'en produit pas ; seul « Redémarrer » en produit un.
