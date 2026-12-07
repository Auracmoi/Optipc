# Matériel et BIOS

[← Index](../INDEX.md)

Souvent le gain le plus spectaculaire, et presque jamais détecté par les logiciels grand public.

| Astuce | Comment la détecter | Gain réel | Risque | OptiPC |
| --- | --- | --- | --- | --- |
| Activer XMP / EXPO / DOCP dans le BIOS | `Win32_PhysicalMemory` : vitesse configurée (`ConfiguredClockSpeed`) inférieure à la vitesse nominale (`Speed`) | 5 à 20 % en jeu et en compression, selon le processeur | Faible ; si le PC devient instable (écrans bleus, erreurs WHEA), désactiver XMP | Lot 0.3 (Conseil) |
| Passer en double canal (2 barrettes identiques) | Une seule barrette installée alors que la carte mère a 2 emplacements ou plus | Bande passante mémoire ×2 ; très visible avec une carte graphique intégrée | Achat d'une barrette | Lot 0.3 (Conseil) |
| Barrettes de tailles ou vitesses différentes | Capacités ou vitesses différentes entre barrettes | Évite le mode asymétrique et la vitesse alignée sur la plus lente | Aucun | Lot 0.3 (Conseil) |
| Processeur bridé (chaleur, alimentation) | Test de charge de 5 s : fréquence relevée par `Win32_PerfFormattedData_Counters_ProcessorInformation` (pourcentage de la fréquence maximale) | Retrouver 20 à 50 % de puissance (dépoussiérage, pâte thermique, chargeur d'origine) | Aucun (lecture) | Lot 0.3 |
| Windows sur un disque dur mécanique | Type du disque qui porte la partition système (`Get-PhysicalDisk` + `Get-Partition`) | Démarrage et ouverture des programmes 3 à 5 fois plus rapides avec un SSD | Achat | Lot 0.3 (Conseil, précisé au disque système) |
| PC portable sur batterie | `Win32_Battery` | Windows bride volontairement le processeur sur batterie | Aucun | Lot 0.3 (contexte du test de bridage) |
| Mettre à jour le BIOS | Date du BIOS | Corrige parfois la gestion mémoire et l'alimentation | Moyen (coupure = carte mère hors service) | Conseil seulement, jamais automatique |
