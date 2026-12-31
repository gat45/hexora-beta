# 79 — HX50A : oracle de cache sur routes réelles (10 prompts variés) — 2026-12-30

## 1. Objectif et méthode

Enregistrer les routes MoE réelles des **10 prompts variés** (mêmes textes que
warm10, 32 tokens générés, greedy, seed 42, DFlash2, HTP natif, un processus
par prompt) puis simuler hors ligne les politiques de cache par couche :
LRU, LFU, LFU-aging, ARC, TinyLFU, Belady MIN (séquence complète) et Belady
préfixe (état LRU après préremplissage, remplacement optimal sur le décodage).

Instrumentation fork (`exp/htp-warm10-audit-20261230`, commit `0a42dfa7`) :
- `HEXORA_ROUTE_TRACE` : lignes `RT epoch layer rows n_used window ids...`
  émises à la lecture des IDs experts (`read_i32_ids`, chemin
  préremplissage/bank, `window=0`) et dans `process_record_and_log_layer`
  (chemin fenêtre décodage/vérification, `window=1`). Aucun changement du
  routage, du cache ni des poids.
- Outil : `tools/cache_oracle.py` (`capture` / `simulate`), copié dans ce dépôt.
- Traces brutes et réponses `/completion` (avec `tokens` réels) :
  `artifacts/cache_oracle_20261230/routes/` (10 × p0..p9 `.txt`/`.hx47log`/`.json`,
  + `capture.json`).

## 2. Découverte physique : W=160, pagination par chunks

Logs de démarrage réels (`artifacts/cache_oracle_20261230/window_probe_moe_lines.txt`) :
- `decode-cache: on cache=160 + prefetch=0 slots/layer × 40 = 6400 slots (10800 MiB)`
- `decode-cache: effective max window 160 slot (c=160 K=0)`
- `evict-policy: 全局 lru`
- `chunk-paging: physical RAM init cap 97 chunks (full 132, avail=2515.8 MiB...)`
- `chunk-paging: ... slots/chunk=40 chunks/layer=4 ... full=8910.00 MiB budget_chunks=97`
- `prefill-warm: layer=0 rows=24 experts=93 ...` puis `rows=20 experts=72 ...`
  (les experts déjà résidents ne sont pas recopiés : ex. layer 4, 67 puis 35).

Conséquence : la fenêtre logique est **160 slots/layer**, mais la pagination
physique par chunks de 40 slots et le budget `full=132` chunks (97 mappés au
démarrage) rendent la résidence effective non uniforme. Le réglage
`runtime.json cache_slots=132` n'est donc pas la largeur de fenêtre ; il
correspond ici au budget de pagination. Les captures précédentes d'analyse
devaient être corrigées : le simulateur uniforme à 160 reste une **borne de
politique**, pas encore une reproduction exacte du cache physique.

## 3. Comparaison natif vs simulateur (décalage à expliquer)

| Prompt | HX47W natif miss % | LRU(160) simulé miss % | Écart |
|---|---:|---:|---:|
| p0 | 9,60 | 7,77 | +1,83 |
| p1 | 12,32 | 11,20 | +1,12 |
| p2 | 13,27 | 11,53 | +1,74 |
| p3 | 12,67 | 10,71 | +1,96 |
| p4 | 13,42 | 11,71 | +1,71 |
| p5 | 12,82 | 11,00 | +1,82 |
| p6 | 13,40 | 11,84 | +1,56 |
| p7 | 14,79 | 10,34 | +4,45 |
| p8 | 14,51 | 11,51 | +3,00 |
| p9 | 15,44 | 13,60 | +1,84 |
| **Total** | **13,29** (12 943 / 97 400) | **11,20** (10 909 / 97 400) | **+2,09** |

Natif total : 22,90 Go lus, 222 époques, `wall_ns` cumulé 14,25 s,
`pread_ns` cumulé 63,08 s (sommes concurrentes, non temps bloquant).
L'écart est cohérent avec la pagination par chunks (capacité physique
inférieure/variable) et non avec la politique LRU seule ; les événements
physiques HIT/MISS/EVICT/LOAD par chunk restent à tracer pour un jumelage
exact (prochaine étape HX50A-2).

## 4. Oracle logique uniforme (10 prompts, capacité par couche)

### 4.1 Froid par prompt (somme des 10 prompts indépendants)

| Politique | 8 | 16 | 32 | 64 | 96 | 128 | 132 | 160 | 256 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| LRU | 70,28 % | 46,45 % | 28,82 % | 16,47 % | 12,19 % | 11,29 % | 11,26 % | 11,20 % | 11,20 % |
| LFU | 61,13 % | 43,58 % | 29,15 % | 16,54 % | 12,17 % | 11,28 % | 11,26 % | 11,20 % | 11,20 % |
| LFU aging | 61,13 % | 43,58 % | 29,15 % | 16,54 % | 12,17 % | 11,28 % | 11,26 % | 11,20 % | 11,20 % |
| ARC | 78,02 % | 50,82 % | 30,68 % | 16,83 % | 12,25 % | 11,29 % | 11,26 % | 11,20 % | 11,20 % |
| TinyLFU | 67,51 % | 51,52 % | 37,04 % | 23,47 % | 14,15 % | 11,43 % | 11,36 % | 11,20 % | 11,20 % |
| Belady MIN | 50,85 % | 35,81 % | 18,47 % | 11,84 % | 11,22 % | 11,20 % | 11,20 % | 11,20 % | 11,20 % |
| Belady préfixe | 53,20 % | 38,65 % | 20,56 % | 13,39 % | 11,43 % | 11,21 % | 11,21 % | 11,20 % | 11,20 % |

- Plancher froid 11,20 % = experts demandés en décodage jamais apparus dans
  les routes de préremplissage du même prompt (incompressible par politique
  ou capacité ≥ nombre d'experts uniques ; il faut prédiction/prefill plus
  couvrant ou préchargement).
- À faible capacité (8–32), Belady et LFU battent LRU de plusieurs points
  (ex. 16 slots : Belady 35,8 % vs LRU 46,5 % ; LFU 43,6 %). À 64+ l'écart se
  resserre ; à 132/160 la politique ne change presque plus rien.

### 4.2 Cache partagé séquentiel (les 10 prompts s'enchaînent, cache conservé)

| Politique | 8 | 16 | 32 | 64 | 96 | 128 | 132 | 160 | 192 | 256 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| LRU | 70,28 | 46,43 | 28,73 | 16,22 | 10,86 | 6,93 | 6,53 | 4,40 | 3,23 | 3,07 |
| LFU | 61,68 | 43,68 | 30,39 | 18,25 | 11,88 | 7,42 | 6,94 | 4,46 | 3,21 | 3,07 |
| ARC | 77,18 | 50,87 | 30,75 | 17,69 | 11,54 | 7,22 | 6,79 | 4,46 | 3,23 | 3,07 |
| TinyLFU | 67,51 | 55,48 | 45,95 | 36,04 | 22,43 | 11,66 | 10,70 | 5,50 | 3,44 | 3,07 |
| Belady MIN | 50,85 | 35,75 | 18,26 | 10,58 | 6,54 | 4,27 | 4,05 | 3,23 | 3,07 | 3,07 |
| Belady préfixe | 53,13 | 38,35 | 20,43 | 10,50 | 6,21 | 3,66 | 3,41 | 2,24 | 2,00 | 2,00 |

- À W=160 : LRU 4,40 %, Belady 3,23 %, Belady préfixe 2,24 %.
- Belady **ne descend pas sous 1 %** avec la capacité actuelle (ni même avec
  256 slots) : plancher 3,07 % (2,00 % en Belady préfixe), dû aux experts
  apparaissant pour la première fois en décodage. La question « algorithme
  ou capacité » est donc tranchée : **ni LRU ni Belady à capacité ≤256 ne
  donnent <1 %** ; il faut prédiction/prefetch (HX50D) ou préchargement de
  tous les experts, pas seulement une meilleure éviction.
- TinyLFU (implémentation W-TinyLFU simplifiée, admission fréquence) est
  contre-productif ici aux faibles capacités ; LFU aide surtout à 8–16 slots.

### 4.3 Analyse des routes

- Distance de réutilisation (experts distincts entre deux accès, 10 prompts
  concaténés) : médiane **12**, moyenne 31,3, p90 **94**, p99 **167**, max 219.
- Coût pondéré Q4_K (`1 769 472` o/expert) vs Q6_K-down (`2 039 808` o) :
  écart faible, ex. froid W=132 LRU 11,31 % vs non pondéré 11,26 % (+0,05 pt) ;
  le surcoût Q6_K n'explique pas le goulot.
- Capacité minimale par couche pour ≤5 % (sur séquence 10 prompts) :
  LRU 39/40 couches satisfaites, médiane **160**, min 80, max 192 ;
  Belady 39/40, médiane **128**, min 56, max 160.
- Pour ≤2 % : LRU 1/40 (176), Belady 1/40 (128). Pour ≤1 % : **0/40** dans
  les deux cas (plancher de première apparition en décodage).

## 5. Limites et prochaine étape

1. L'oracle actuel est **logique uniforme** (suite de routes) et le LRU
   uniforme à 160 sous-estime le natif de 2,09 pt ; il faut tracer les phases
   (`PrefillSplit/Chained`, `Decode`, `Draft`, `Verify`, `Replay`) et les
   événements physiques (`HIT/MISS/LOAD_BEGIN/LOAD_END/EVICT/PIN/PREFETCH`)
   avec une image d'occupation par couche/époque, puis revalider jusqu'à
   idéalement 0 écart avant toute optimisation de politique.
2. Les 10 prompts ont été capturés en processus séparés (froid) ; la
   persistance inter-requêtes (même processus) reste à capturer avec le
   cache de chunks chaud et à comparer à `HX47W` chaud.
3. Belady minimise les défauts, pas encore les octets/latence ; la version
   pondérée coût/latence et l'allocation dynamique par couche (MILP) sont à
   faire sur ces routes, après fidélité du modèle physique.
4. Aucun gain de débit n'est revendiqué ici : c'est une campagne d'oracle et
   de comptage ; aucune modification du routeur top-8.

## Artefacts

- `artifacts/cache_oracle_20261230/routes/` : 10 prompts `p*.txt`
  (routes RT), `p*.hx47log` (HX47W), `p*.json` (réponses réelles avec tokens),
  `capture.json`.
- `artifacts/cache_oracle_20261230/native_hx47w.json` : agrégats natifs.
- `artifacts/cache_oracle_20261230/oracle_matrix.json` : matrice complète
  politiques × capacités × prompts.
- `artifacts/cache_oracle_20261230/oracle_analysis.json` : courbes par couche,
  capacités minimales 5/2/1 %, stats de réutilisation, coût pondéré.
- `artifacts/cache_oracle_20261230/window_probe_moe_lines.txt` : preuves logs
  W=160 / chunk-paging 132 / prefill-warm.
- Fork : https://github.com/gat45/Mobiinfer-Fix/tree/exp/htp-warm10-audit-20261230
  (commit `0a42dfa7`).
