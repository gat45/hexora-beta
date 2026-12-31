# 80 — HX50A-2 : trace physique des slots et oracle sous pagination — 2026-12-31

## 1. Instrumentation RT2 + snapshots physiques

Fork `exp/htp-warm10-audit-20261230`, commit **`c9786e69`** :
- routes `RT2 epoch layer rows n_used window phase ids...` avec phase explicite
  (`PREFILL_CHAINED`, `PREFILL_TAIL`, `DECODE`, `VERIFY`, `BANK`) ;
- snapshot `S epoch layer phase rows window width backed resident pinned protected miss8 bits`
  émis après chaque opération de cache (préremplissage `warm_from_prefill` et
  décodage `process_record_and_log_layer`) ; le bitmap 256 bits donne l'ensemble
  exact des experts résidents par couche/époque ;
- `tools/cache_oracle.py` parse `RT`, `RT2`, `S` et capture en **processus
  persistant** (`--persistent`, traces segmentées par requête).

Validation de sémantique : sur les 10 prompts persistants, les défauts recalculés
à partir du seul bitmap de pré-état donnent **13 161** défauts décodage contre
**13 123** mesurés `HX47W` (écart 0,04 pt, 1 à 6 événements par prompt dus à
l'ordre asynchrone des warm workers) ; sur p0 isolé, correspondance exacte
705/705.

## 2. Découverte physique : 80 slots backed pour 36 couches sur 40

Snapshots du run persistant (10 prompts, même processus) :
- largeur nominale `window_width=160`, 4 chunks de 40 slots ;
- au démarrage : 28 couches à **80** slots backed (2 chunks), 11 à **120**
  (3 chunks), 1 à **160** (4 chunks) — total ~91 chunks ;
- après les premiers prompts : **36 couches à 80**, 3 à 120, 1 à 160
  (prompt 3+ : 3400 slots = 85 chunks, au lieu de 6400 slots nominaux) ;
- `pinned/protected` observés à 0 sur ce run, `miss8` = 8/12 (1 ou 2 chunks
  absents) ; la pagination invalide des chunks entiers de 40 slots.

Distribution agrégée des snapshots fenêtre (tous prompts) : 6848 à 80 slots,
797 à 120, 206 à 160.

## 3. Run persistant : 10 prompts dans le même processus

| Prompt | HX47W miss % | Défauts | Snapshots miss % | Évictions | Rechargements | Slots backed |
|---|---:|---:|---:|---:|---:|---:|
| p0 | 8,88 | 705 / 7939 | 8,83 | 489 | 701 | 3720 |
| p1 | 12,58 | 1272 / 10112 | 12,47 | 1357 | 1311 | 3560 |
| p2 | 14,51 | 1352 / 9321 | 14,53 | 1388 | 1436 | 3480 |
| p3 | 13,98 | 1616 / 11562 | 14,03 | 1630 | 1724 | 3400 |
| p4 | 11,21 | 1210 / 10799 | 11,27 | 1206 | 1345 | 3400 |
| p5 | 12,03 | 1230 / 10225 | 12,10 | 1221 | 1369 | 3400 |
| p6 | 12,71 | 1080 / 8497 | 12,81 | 1075 | 1228 | 3400 |
| p7 | 20,45 | 1650 / 8069 | 20,55 | 1643 | 1803 | 3400 |
| p8 | 15,41 | 1709 / 11093 | 15,47 | 1708 | 1868 | 3400 |
| p9 | 12,86 | 1299 / 10099 | 12,94 | 1299 | 1459 | 3400 |
| **Total** | **13,43** | **13123 / 97716** | **13,47** | **13016** | **14244** | — |

- 23,22 Go lus sur les 10 prompts (moyenne 2,32 Go/requête).
- Le cache persistant ne reste pas à 160 : les chunks sont repris/évincés sous
  pression mémoire (3400 slots dès p3), et le taux de défauts reste 11–20 %.
- Les enchaînements windows → decode snapshot → réutilisation montrent
  13 016 experts perdus par libération de chunks, soit un ordre de grandeur
  comparable aux 13 123 défauts : **l'éviction par chunk est un moteur
  important des défauts**, pas seulement la politique LRU.

## 4. Matrice demandée (10 prompts, séquence persistante)

| Simulation | Miss décodage |
|---|---:|
| LRU(132) logique (routes) | 6,33 % |
| LRU(160) logique (routes) | 4,30 % |
| LRU(160) + prefill warm (routes) | 4,30 % |
| **LRU(160) + pagination physique réelle (snapshots)** | **13,47 %** (mesuré 13,43 %) |
| LRU avec capacité backed par couche (moyenne ~125/84/156…) | 11,47 % |
| LRU avec capacité moyenne arrondie au chunk (120/80/160) | 11,87 % |
| Belady(160) logique | 3,19 % |
| Belady(256) logique | 3,10 % |
| Belady avec capacité backed par couche (moyenne) | 6,31 % |
| Belady avec capacité arrondie au chunk | 6,58 % |
| Belady + allocation dynamique par chunks (budget 86 chunks) | 6,29 % |
| Oracle temporel | non calculé (nécessite un modèle de coût par couche/époque) |

Lecture :
1. L'écart historique de 2 points était bien un artefact de capacité : le cache
   physique n'a que 80 slots backed sur 36 couches, pas 160. Le LRU logique à
   160 sous-estime donc structurellement les défauts (4,30 % vs 13,47 %).
2. Même à capacité backed égale, le LRU simulé (11,47–11,87 %) reste sous le
   mesuré (13,47 %) : la perte vient de l'invalidation par chunk et de la
   réduction dynamique de capacité (évictions globales par blocs de 40 slots),
   pas seulement du choix de la victime.
3. Sous contrainte de chunks réels (budget 86 chunks), Belady + allocation
   dynamique donne **6,29 %** (allocation optimale : 30 couches ×2 chunks,
   8 ×3, 2 ×1), soit ~7,1 pt de mieux que le mesuré 13,43 %, mais toujours
   **loin de 1 %**. La borne logique Belady(160) à 3,19 % reste aussi >1 %.
4. Conclusion : il faut (a) éviter l'invalidation de chunks entiers /
   préserver le cache decode, et (b) réduire les lectures par préchargement
   (SpecPrefetch/BigMoMo) et recouvrement, plus que raffiner LRU/LFU.

## 5. Limites

- Phases observées dans ce run : `PREFILL_CHAINED`, `PREFILL_TAIL`, `DECODE`,
  `VERIFY` ; `PREFILL_SPLIT`, `DRAFT`, `REPLAY` n'ont pas été émis séparément
  par ce chemin/config — l'extension devra couvrir le chemin split/replay si
  activé.
- `pinned/protected` = 0 pour ce run sans préchargement ; les compteurs sont
  instrumentés et prêts pour les runs prefetch/HX50B.
- Les snapshots sont post-opération ; le bitmap pré-opération est le snapshot
  précédent, d'où le très faible écart avec `HX47W` dû aux warm workers
  asynchrones.
- `pinned/protected` et `chunk_evicted_experts` sont observés au niveau
  agrégé/bitmap ; les événements `LOAD_BEGIN/LOAD_END/EVICT/PIN` individuels
  restent à ajouter si un audit juridique des transitions slot par slot est
  requis.
- Les chiffres de tok/s du run persistant (10–15,6 tok/s) sont des observations
  de capture, pas un benchmark apparié.

## Artefacts

- `artifacts/cache_oracle_20261230/routes_persistent/` : 10 prompts
  `p*.txt` (RT2 + S), `p*.hx47log`, `p*.json`, `capture.json` (processus
  persistant).
- `artifacts/cache_oracle_20261230/physical_summary.json` : tableau par prompt
  (défauts natifs/snapshots, évictions, rechargements, slots backed).
- `artifacts/cache_oracle_20261230/persistent_physical.json` : défauts et
  capacités par couche/prompt.
- `artifacts/cache_oracle_20261230/physical_oracle.json` : LRU/Belady avec
  capacités backed et allocation dynamique par chunks.
- `artifacts/cache_oracle_20261230/routes/` : run froid (RT sans snapshots)
  conservé pour l'oracle logique du doc 79.
- Fork : https://github.com/gat45/Mobiinfer-Fix/tree/exp/htp-warm10-audit-20261230
  (commit `c9786e69`).
