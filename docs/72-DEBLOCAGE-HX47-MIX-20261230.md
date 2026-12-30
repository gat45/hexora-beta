# 72 — Déblocage HX47 CPU+HTP (mix71 / mix62) — 2026-12-30

## 1. Cause du faux négatif « callbacks HX47 absents »

Les `HX47 graph` observés au démarrage étaient des **graphes de réservation**
(`graph_reserve`), jamais exécutés. Une vraie requête `POST /qwen/complete`
déclenche bien les six marqueurs en `serial62` :

- `HX47 graph` = 2
- `HX47 launch enter` = 18
- `HX47 kick` = 18
- `HX47 collect enter` = 18
- `HX47 joined` = 36
- `HX47 cache` = 36

P2 natif `serial62` avec DFlash2 : 15,49–15,8 tok/s. Le verdict précédent
« régression des callbacks » était un artefact de mesure (aucune génération
réelle envoyée / test sur état de démarrage).

## 2. Pourquoi mix71/mix62 ne s'activaient pas en prod

`hx47_launch()` refuse silencieusement `cpu_n && rows != 1`. Or le vrai
décodage avec DFlash2 utilise `rows=2` (vérification spéculative). En mode
`HEXORA_CPU_MOE`, le launch retourne `nullptr` sans log → repli HTP pur
(~17 tok/s), aucun marqueur HX47.

Avec `HEXORA_NO_DRAFT=1` (rows=1) :

- `serial62` : 12,25 tok/s (référence sans draft), 63 launches/join.
- `mix71` : 1er pas OK (`joined_n`, `job_us≈2,5–7,1 ms`), puis 2e pas
  `step-error: HXCPU stale resident slot`.
- `mix62` : idem (`job_us≈6,5–14,9 ms`), puis `stale resident slot`.

## 3. Correctif `8c285af5` (fork Mobiinfer-Fix, branche `exp/p0-timing-mix-20261230`)

Dans `hx47_launch()` :

- demander les **8 experts** à `build_slot_ids_tensor(ctx, logical, layer, false)`
  (transaction de chargement + résidence pour tout le pas) ;
- ne transmettre au matmul HTP que les `keep` premiers IDs mappés
  (`ggml_cont` d'une `view_2d` sur les `keep` premières colonnes).

Résultat : `mix71` et `mix62` exécutent une génération complète (63 pas,
0 `step-error`, texte correct « un, deux, trois, … »).

## 4. Mesure ABBA (sans draft, rows=1, `runtime.json {"prefetch":0,"cache_slots":132}`)

4 sessions/mode, 3 requêtes par session, ordre ABBA `A B C C B A` ×2,
médiane par session puis médiane inter-sessions. Artefact :
`artifacts/cpu_mix_abba_nodraft_20261230.json`.

| Mode | Médiane tok/s | Écart vs serial62 |
|---|---|---|
| `serial62` (HTP 6 + GPU 2) | 15,91 | — |
| `mix71` (HTP 7 + CPU 1) | 15,50 | −2,6 % |
| `mix62` (HTP 6 + CPU 2) | 14,61 | −8,2 % |

- `mix71` ≈ neutre ; `mix62` plus lent (kernel CPU scalaire, `job_us` jusqu'à
  ~15 ms pour 2 experts).
- Limite : mesure en `HEXORA_NO_DRAFT=1` (rows=1). Le chemin de production
  DFlash2 (rows=2) n'est pas encore supporté par le prototype ; il faut
  étendre `hx47_launch` à rows=2 avant toute conclusion sur le débit prod.

## 5. Reste ouvert

- Support rows=2 (DFlash2) pour mix71/mix62.
- Sélection dynamique des rangs CPU selon la résidence + protection des slots
  jusqu'au join (le demand des 8 experts résout la staleness mais charge aussi
  les experts CPU à chaque pas — coût I/O à mesurer).
- Repli 8+0 compté, compteurs dédiés (`mix71_attempted`, `cpu_resident_hit/miss`,
  `fallback_80`, `join_wait_us`, `cpu_compute_us`, `htp_compute_us`).
- Kernel CPU vectorisé, timings gate/up/down, suppression allocations par expert.
- Oracle numérique 40 couches, extension 40 couches, worker persistant.
- Microbench HTP v81 physique, thermique/énergie.
