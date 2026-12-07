# Mémoire

[← Index](../INDEX.md)

| Astuce | Pourquoi | Gain réel | Risque | OptiPC |
| --- | --- | --- | --- | --- |
| Laisser Windows gérer le fichier d'échange | Sans fichier d'échange, des programmes plantent quand la mémoire est pleine | Stabilité | Le supprimer est risqué | Lot 0.3 (alerte s'il est absent) |
| Surveiller la mémoire engagée (*commit*) | Au-delà de 85 à 90 % de la limite, Windows refuse des allocations | Évite plantages et gels | Aucun | Lot 0.3 |
| Repérer les fuites de handles | Un programme avec plus de 10 000 handles fuit presque toujours | Le redémarrer libère mémoire et ressources | Aucun (lecture) | Lot 0.3 |
| Fermer les gros consommateurs | Navigateurs à 30 onglets, Teams… | Immédiat | Perte du travail non enregistré | Fait (avec confirmation) |
| Ajouter de la RAM si 8 Go ou moins | 16 Go est le confort actuel | Très visible en multitâche | Achat | Fait (conseil) |
