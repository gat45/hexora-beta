# 81 — HX50A-3 : réconciliation exacte au lookup + budgets de chunks — 2026-12-31

## 1. Réconciliation exacte des défauts (événement `L`)

Point d'instrumentation ajouté dans `process_build_demand_request()` (fork
`exp/htp-warm10-audit-20261230`, commit **`6069840e`**), sous le verrou de
couche, au moment exact où le moteur calcule `resident_at_lookup` :

```
L epoch layer rows n_used window managed unique hits misses phase
  resident_bitmap256 hit_bitmap256 miss_bitmap256
```

Capture persistante des 10 prompts avec ce format :
`artifacts/cache_oracle_20261230/routes_persistent_L/` (RT2 + S + L).

Résultat : **0 mismatch** sur les 10 prompts, **12 781 défauts / 12 781**
comptés par `HX47W` (window=1), **0 bitmap incohérent**, 0 doublon :

| Prompt | Défauts L = HX47W | Défauts | Uniques | Taux |
|---|---:|---:|---:|---:|
| p0 | 0 mismatch | 704 | 7939 | 8,87 % |
| p1 | 0 | 1227 | 10112 | 12,13 % |
| p2 | 0 | 1321 | 9321 | 14,17 % |
| p3 | 0 | 1516 | 11562 | 13,11 % |
| p4 | 0 | 1171 | 10799 | 10,84 % |
| p5 | 0 | 1211 | 10225 | 11,84 % |
| p6 | 0 | 1055 | 8502 | 12,41 % |
| p7 | 0 | 1641 | 8458 | 19,40 % |
| p8 | 0 | 1669 | 11093 | 15,05 % |
| p9 | 0 | 1266 | 10099 | 12,54 % |
| **Total** | **0 mismatch** | **12781** | **98110** | **13,03 %** |

Réconciliation : `artifacts/cache_oracle_20261230/lookup_reconciliation.json`.
L'écart précédent snapshots post-opération / `HX47W` (quelques unités par
prompt) venait bien de l'ordre asynchrone des warm workers et des transitions
entre le snapshot post-événement et le lookup suivant ; l'événement `L` le
supprime totalement. Le total varie entre deux runs (12 781 vs 13 123) car les
lots DFlash2/époques changent selon l'acceptation et le timing ; il faut
toujours comparer à configuration et run appariés.

## 2. Budget de chunks : balayage 92 → 132

Optimisation hors ligne par programmation dynamique (Inkling-like) sur les
routes persistantes, capacités autorisées **2, 3 ou 4 chunks de 40 slots**
(80/120/160), minimisation des défauts décodage (`window=1`) :

| Budget chunks | Utilisé | LRU optimal | Belady optimal | Allocation Belady (2/3/4 chunks) |
|---:|---:|---:|---:|---|
| 92 | 92 | 10,30 % | **5,72 %** | 29 / 10 / 1 |
| 97 | 97 | 9,51 % | **5,32 %** | 25 / 13 / 2 |
| 104 | 104 | 8,57 % | **4,85 %** | 19 / 18 / 3 |
| 112 | 112 | 7,67 % | **4,38 %** | 12 / 24 / 4 |
| 120 | 120 | 6,89 % | **3,97 %** | 5 / 30 / 5 |
| 132 | 132 | 5,89 % | **3,55 %** | 1 / 26 / 13 |

Rappel : le run persistant mesuré réel est **13,43 %** avec pagination
réelle. À budget constant ~92 chunks, la répartition optimale + Belady
donnerait **5,72 %** (borne simulée), contre **10,30 %** pour LRU avec la même
allocation. Le gain vient donc principalement du remplacement (Belady/LRU),
pas de la redistribution des chunks (écart allocation native → optimale faible
à capacité comparable).

Balayage froid par prompt (processus séparés, cache vierge à chaque prompt) :
- LRU : 12,12 % (92) → 11,81 % (97) → 11,55 % (104) → 11,34 % (112) →
  11,24 % (120) → **11,20 %** (132).
- Belady : **11,20 %** dès 92 chunks (plancher de première apparition en
  décodage : les chunks supplémentaires n'éliminent pas les experts jamais
  vus au préremplissage).

Détail JSON : `artifacts/cache_oracle_20261230/chunk_budget_sweep.json`.

## 3. Pourquoi 86/92/97 chunks ?

- logs de démarrage : `physical RAM init cap 97 chunks (full 132)` ;
- premier prompt mesuré (snapshots) : 93 chunks backed (3720 slots) ;
- moyenne pondérée des snapshots persistants : **86,16 slots/layer**
  (~86,2 chunks), soit 53,85 % de W160 ;
- dès p3 : 85 chunks (3400 slots) : 36 couches à 80 slots, 3 à 120, 1 à 160.

L'écart 97 → 86 est donc une **réduction dynamique sous pression mémoire**
(`pressure-shrink`) et non un budget annoncé différent. Il reste à instrumenter
`PAGER_DECISION` (`chunk_paging_tick`, `k8_release_chunk`,
`chunk_paging_alloc_next`, `take_cold_offer`, `release_or_quiesce_pf_delta...`)
pour attribuer chaque chunk libéré à sa branche exacte et expliquer la
persistance asymétrique de la couche 39 (160 slots) vs 36 couches à 80.

## 4. Note sur Belady(256) vs Belady préfixe(256)

L'écart 3,07 % vs 2,00 % n'est pas un bug de simulation : les enregistrements
`window=1` d'epochs 1–2 de la couche 39 (préremplissage gated) sont comptés
comme défauts décodage dans le modèle préfixe (qui ne précharge que les
records `window=0`), alors que dans le modèle complet ils sont déjà servis
avant le décodage. Il faut donc soit classer ces records en phase
`PREFILL_TAIL`, soit les exclure des deux compteurs pour comparer à
`HX47W` (qui les inclut aussi).

## 5. Prochaines étapes

1. Instrumenter les décisions du pager (`PAGER_DECISION`) et réconcilier
   chaque éviction de chunk avec les 13 016 disparitions observées.
2. Réduire la pression mémoire/le `cache_slots` chunk budget et vérifier les
   budgets 92→132 physiquement (pas seulement en simulation).
3. Tester à froid les mécanismes natifs désactivés en référence (`C0`–`C4`) :
   lookahead, momentum, pool partagé, refresh, puis combiner avec le
   remplacement prédictif (score de rétention) et SpecPrefetch.
4. Garder la cible de défauts à la demande : 8 % puis 5 %, avec mesure du
   temps bloquant UFS réel, du TTFT et des tokens validés DFlash2.

## Artefacts

- Fork : `exp/htp-warm10-audit-20261230` → **`6069840e`** (et `c9786e69` RT2/S).
- `artifacts/cache_oracle_20261230/routes_persistent_L/` : 10 prompts avec
  L/RT2/S.
- `artifacts/cache_oracle_20261230/lookup_reconciliation.json`.
- `artifacts/cache_oracle_20261230/chunk_budget_sweep.json`.
- `tools/cache_oracle.py` : parseurs RT/RT2/S/L + capture persistante.
