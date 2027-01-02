# HX90 — fenêtre Q4 du CPH2747, #10 et #11
## Résultats
Le parseur a relu HX65 et les lignes de démarrage 0.5.17. Les deux donnent cache 76, prélecture 8, total 84. La capture 0.5.17 indique K=4, chunk_slots=21. À K constant W96 demanderait 24 par chunk. La capacité physique reste à relever.
https://github.com/gat45/hexora-beta/commit/c1f32c21322870c53f05638ba7c29b705b77756c

Le rapport 146 et #6 documentent le même essai historique. R00 13,88 tok/s et 1,70 Go disponibles. R03 cache 88 + 8 donne 13,57 tok/s et 1,45 Go. Écart −2,23 %, −0,25 Go disponibles. Cette différence système ne mesure pas un slot. Ne pas répéter ce balayage sans instrumentation. Aucun gain UFS quantifiable par bras. Le swap HX65 déjà présent interdit de conclure à zéro swap.
https://github.com/gat45/hexora-beta/issues/6

## Calcul
Chaque banque de chaque couche contribue align_up(max(raw, packed), alignment). Le plan additionne ces contributions. Sans layout, le repli utilise la division entière du total experts par leur nombre, minimum 1. Le pool nominal uniforme augmente de 12 × slot_bytes pour W96 total. Ne pas déduire la résidence physique de cette estimation.
https://github.com/IPADS-SAI/Mobiinfer-Android/blob/v0.5.17/src/llama-moe-layout.h#L48-L85
https://github.com/IPADS-SAI/Mobiinfer-Android/blob/v0.5.17/Android-App/MobiInfer-Android/app/src/main/cpp/moe_memory.h#L998-L1016

## Reproduction hors appareil
```sh
python tools/test_hx90.py
python tools/hx90.py startup.log
python tools/hx90.py startup.log --banks banks.json --trace decode.txt
```
Exporter une ligne JSON [layer,raw,packed,alignment] par appel add, dans un tableau unique. Fournir tous les groupes des 40 couches. Fournir les lignes RT/RT2 de cache_oracle dans une seule session de décodage, fenêtre active, époques consécutives communes aux 40 couches. Vérifier les bornes et le nombre attendu avant utilisation.
LRU part à froid. La première moitié choisit un transfert 76/76 vers 96/56 si bénéfique et sans hausse nominale. La suite évalue le choix. Les essais uniformes ne changent pas le téléphone. Les défauts logiques ne représentent pas des lectures physiques. Le simulateur ignore la prélecture, les chunks et les contraintes de placement natif.
Trois tests hôte réussis sur données synthétiques. Aucun rejeu complet réel possible sans banques ni routes. Avant toute activation vérifier les défauts contre le témoin natif, mesurer par jeton read_bytes, wait_b, PSS, DMA-BUF dédupliqués, MemAvailable, SwapPss et pswpin/out sur les mêmes périodes. Exiger parité des sorties et absence de hausse RAM et swap. Aucun changement de backend.

https://github.com/gat45/hexora-beta/blob/codex/hx59b-qf32-20270101/docs/126-HX65-UFS-ODIRECT-20270101.md

https://github.com/gat45/hexora-beta/blob/codex/hx59b-qf32-20270101/docs/128-HX65-MESURE-PF-REEL-20270101.md

https://github.com/gat45/hexora-beta/blob/codex/hx88-local-android-20270102/docs/134-HX65-CONFIG-COUT-MEMOIRE-HX66SHADOW-20270101.md
