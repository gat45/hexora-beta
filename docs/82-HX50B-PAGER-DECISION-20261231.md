# 82 — HX50B : trace PAGER_DECISION (alloc/free/rebalance) — 2026-12-31

## 1. Instrumentation

Fork `exp/htp-warm10-audit-20261230`, commit **`6991bb21`** :
- nouvelle trace fichier `HEXORA_PAGER_TRACE` (désactivée si absente) ;
- événements émis dans `chunk_paging_trace_line()` (opérations réelles),
  `chunk_paging_tick()` (chaque décision `alloc`/`free` avec `reason_int`,
  `memavail_kb`, `floor_kb`, `resident`, `budget`, `tick_ops`),
  `take_cold_offer()` (transferts) et `chunk_paging_alloc_next()` ;
- activée dans `tools/cache_oracle.py` capture avec `LLAMA_MOE_CHUNK_TRACE=1`
  et fichier `files/pager_cap.log` (segmenté par requête en mode persistant).

## 2. Résultats du run persistant (10 prompts)

Capture : `artifacts/cache_oracle_20261230/routes_pager_persistent/`
(`p*.pagerlog`, `capture.json`) — 45 lignes seulement : le pager ne travaille
qu’au démarrage et sur les premiers prompts, puis le budget est stabilisé.

| Prompt | Lignes | Ops | Décisions | Budget début → fin |
|---:|---:|---|---:|---|
| p0 | 26 | 16 alloc (prealloc) + 10 free | 0 | 96 → 87 |
| p1 | 13 | 4 free + 3 alloc (rebalance) | 6 | 86 → 85 |
| p2 | 5 | 2 free + 1 alloc | 2 | 85 → 84 |
| p3–p6, p8, p9 | 0 | — | 0 | — |
| p7 | 1 | 1 free | 0 | 84 → 84 |

**Trajectoire de budget observée : 96 → 92 → 87 → 86 → 85 → 84 chunks.**
C’est la pagination qui explique directement l’écart entre le budget annoncé
`full=132` (et les `97` chunks mappés au démarrage) et les ~85–86 chunks
effectivement backed pendant le décodage. Les réductions commencent dès le
premier prompt (pressure/paging), avant même les rebalancements.

### Décisions de rebalancement
- p1 : `rebalance_free` L1 chunk2 (raison_int=7) → `rebalance_alloc` L39
  chunk3 (raison_int=8) : la couche 39 obtient un 3e chunk, cohérent avec son
  asymétrie 160 slots ;
- p1 : `rebalance_free` L2 chunk2 → `rebalance_alloc` L13 chunk2 ;
- p2/p7 : autres free/rebalance ; total 4 décisions `rebalance_free` /
  4 `rebalance_alloc` (raisons 7/8) ;
- **aucun transfert `take_cold_offer`** dans cette configuration (les
  transferts inter-couches ne sont pas le moteur des changements observés ici ;
  le chemin est instrumenté pour les runs shared-pool futurs).

### Limites du champ actuel
Le trace contient `kind`, `epoch`, `tick`, `layer`, `chunk`, `bytes`,
`class`, `age`, `live`, `resident_layer`, `absent`, `pending`, `reason`,
`memavail_kb`, `floor_kb`, `resident`, `budget`, `elapsed_us`.
Il manque encore `request_id`, `evicted_experts`, `pinned/protected`,
`stage2_rebuilt`, et le `reason` des `free` déclenchés par `k8_release_chunk`
(actuellement `reason=-` dans la ligne `op=free`); à ajouter pour une
attribution causale complète.

## 3. Suite : matrice à froid C0–C4

Configurations prévues (10 prompts × 6 répétitions, processus séparé, DFlash2,
tokens validés, oracle 40 couches) :
- C0 : référence (lookahead=0, momentum=0, shared pool=0, refresh=0) ;
- C1 : `LLAMA_MOE_LOOKAHEAD_PREFETCH=1` ;
- C2 : C1 + `LLAMA_MOE_LOOKAHEAD_MOMENTUM=1` ;
- C3 : `LLAMA_MOE_SHARED_PF_DEC_POOL=1` ;
- C4 : C1 + momentum + pool partagé.

Ces cinq configurations n’ont pas encore été exécutées dans ce tour ; le
prochain run doit réutiliser le même budget physique (~85–86 chunks) et
collecter également `HEXORA_PAGER_TRACE`.

## Artefacts
- `artifacts/cache_oracle_20261230/routes_pager_persistent/` : traces
  complètes + `p*.pagerlog` + `capture.json`.
- `artifacts/cache_oracle_20261230/pager_summary.json` : synthèse par prompt
  et compteurs de décisions/budget.
- `tools/cache_oracle.py` : capture pager (`HEXORA_PAGER_TRACE`).
- Fork : https://github.com/gat45/Mobiinfer-Fix/tree/exp/htp-warm10-audit-20261230
  (commit `6991bb21`).
