# 140 ? HX66-B0 : audit LES / Elastic Cache MobiInfer et correctifs A1

Date : 2027-01-01. Branche `codex/hx65-integration-20270101`.

## 1. Correctifs A1 compl?mentaires (suite audit)

- **CLI stricte** : `validate_args()` refuse les options inconnues ; `--kind` est rejet?
  avec le message ? use --phase verify (--kind is removed) ?. Tests : **9/9 PASS**.
- **LOPO robuste** : nouveau test prouvant que `--robust` modifie le train LOPO sans
  retirer les ?tapes de test ; chaque fold garde son propre seuil P90.
- **RT2 par couche** : identit?s `(layer, expert)` distinctes (d?j? corrig? en 139),
  test synth?tique 16 paires pour 2 couches au lieu de 8.

## 2. Ce que MobiInfer officiel poss?de d?j? (v0.5.16.1)

Sources lues dans le d?p?t officiel local (checkout `main` `af84a87c`, docs via tag
`v0.5.16.1`) :
- `docs/les/lookahead-expert-scheduling.md` : LES = pr?diction inter-couches du routage
  (`prefetch_router_logits` dans `src/llama-graph.cpp`), pr?lecture des experts de la
  couche suivante, optimisation acc?s poids, DSpark.
- `src/llama-graph.cpp` : `prefetch_router_logits` pr?sent.
- `src/llama-moe-slot-implementation` (fork/officiel) : `lookahead_expert_prefetch`,
  momentum/adaptive lookahead, `LLAMA_MOE_LOOKAHEAD_*`, `LLAMA_MOE_IO_*`, chunk paging
  et pools partag?s.
- `Android-App/.../moe_memory.h`, `moe_runtime.cpp`, `moe_pressure_bridge.h` :
  Elastic Expert Cache / chunk_paging / pression m?moire.

### Ce que le fork conserve
`src/llama-graph.cpp::prefetch_router_logits`, `lookahead_expert_prefetch`,
`adaptive_lookahead`, momentum, `decode_split`, chunk paging/shared pools sont pr?sents
dans `Mobiinfer-Fix` (`hx65-integration`, `df3f1993`). HX65 a ajout? un header
`hx65-ufs.h` (piece/transitions) et son branchement ; **HX66 ne doit pas dupliquer LES**
mais l'observer et le corriger.

## 3. Mesures existantes et limites

| M?trique r?elle | Valeur mesur?e | Ce que ce n'est pas |
|---|---:|---|
| `pf_pub / pf_used / pf_wasted` | 17 893 / 9 579 / 8 288 | pas le rappel des experts pr?dits |
| `pf_hit` | 53,5 % | = consommations / publications LES |
| Gaspillage pr?lecture | 46,0 % | pas la pr?cision par couche |
| `wait_b` / ?tape | 41,0 ms (33,5 % cumul?) | pas le temps ?vit? par pr?diction |
| DMA-BUF syst?me | 8,76 Go | co?t global non attribu? au seul moteur |
| PSS `:qwen` | 283 Mio | sous-estime les buffers DMA-BUF |

Manquent encore : rappel par couche des experts pr?dits par LES vs experts r?ellement
demand?s, taux de hits par couche, pr?lectures arriv?es avant ?ch?ance, temps d'attente
r?ellement ?vit?. Ce sont les m?triques HX66-B1 ? instrumenter (identit?
`(layer, expert)`).

## 4. Audit Elastic Expert Cache / gouverneur m?moire

- Fork : `chunk_paging=1`, `cache=76`, `prefetch=8`, `io_threads=8`, `elastic=1`,
  budget 10 000 Mo v?rifi? dans `[android-cfg]`.
- Le cache ?lastique et les pools existent ; aucune r?duction 7?8 Go n'est encore
  d?montr?e : DMA-BUF observ? 8,76 Go (limite 10 Go respect?e seulement en estimation
  globale, attribution par moteur manquante).
- HX66 devra redistribuer la capacit? entre couches (`(layer, expert)`) sans augmenter
  la RAM : zone de probation s?par?e ou comptage partag?, politiques LRU/ClassLRU/
  Least-Stale/Belady probabiliste ? comparer hors ligne.

## 5. Trois sources distinctes ? ne pas confondre

| Source | R?le |
|---|---|
| https://github.com/IPADS-SAI/Mobiinfer-Android | r?f?rence officielle LES/Elastic/DFlash2 |
| https://github.com/doulujiyao12/mobiinfer | autre d?p?t, **non audit? ici** |
| https://github.com/gat45/Mobiinfer-Fix | fork HX65/HX66, instrumentation et tests |

## 6. Suite recommand?e

1. Instrumenter LES et mesurer le rappel par couche `(layer, expert)` sur CPH2747
   (pr?dit vs demand?, hit/miss, ?ch?ance) ? HX66-B1.
2. Comparer B00?B09 hors ligne (fr?quence, persistance, Markov temporel/inter-couches,
   correction r?siduelle, SpecPrefetch rang 4?32, SeqMoE multi-horizon, Belady) ?
   capacit? m?moire identique sur prompts inconnus.
3. Tester zone de probation et budget de pr?lecture dynamique sans augmenter la RAM.
4. Auditer ensuite `doulujiyao12/mobiinfer` et les huit d?p?ts historiques.
5. GPU uniquement si gain net > transfert/sync/DDR ; validation finale 10?6 + oracle
   num?rique 40 couches + Blood v2.
