# 146 ? HX76-RECOVERY : angles morts, TODO et reverse 0.5.16.1

> **Erratum inventaire (2027-01-02)** : `llama-moe-adaptive-prefetch.h` (580 l. fork),
> `llama-moe-reclaim-policy.h` (182 l.) et `llama-moe-live-union.h` (88 l.) **existent
> d?j? dans le fork** ; ils sont plus anciens que l'amont (691/200/109 l. cibl?s) et
> doivent ?tre diff?renci?s/port?s, pas r?introduits ? l'aveugle. Le tag local
> `v0.5.16.1` est un tag annot? : objet tag `81189f8d`, commit `0cd6f2af`
> (identique au distant). Diff global v0.5.15..v0.5.16.1 : 161 commits, 368 fichiers,
> +55 392/?10 220 ; p?rim?tre moteur/Android : 264 fichiers, +26 783/?4 171.

Date : 2027-01-01. Branche `codex/hx65-integration-20270101`. Sorties temporaires
d?sormais dans `I:\temps` (pas `E:\temp\opencode`).

## 1. Mesure native imm?diate (CPH2747, APK fork HX65, 4 prompts [0,2,6,9], 128 jetons)

| Config runtime | W logique / K | M?diane valid?e | MemAvailable |
|---|---|---:|---:|
| `cache=76 prefetch=8` (d?faut) | 84 / 8 | **15,63** | 1,53 Go |
| `cache=84 prefetch=8` | 92 / 8 | 15,47 | 1,39 Go |
| `cache=68 prefetch=8` | 76 / 8 | 14,86 | 1,90 Go |
| `cache=76 prefetch=4` | 80 / 4 | 15,33 | 1,65 Go |
| `cache=76 prefetch=12` | 88 / 12 | 15,14 | 1,51 Go |
| `cache=84 prefetch=4` | 88 / 4 | 15,54 | 1,44 Go |

Sur 10 prompts, la configuration historique `prefetch=0 cache_slots=132` (W160, sans
lookahead) donne **13,19 tok/s valid?s** contre **13,97** pour le d?faut, tokens
identiques 10/10. Aucune g?om?trie test?e ne bat le d?faut hors bruit ; le d?faut est
conserv?. Valeurs de sous-ensemble non comparables aux m?dianes 10 prompts.

## 2. Reverse MobiInfer officiel 0.5.16.1 ? ?tat et d?couvertes

Artefacts : `I:\hexora\reverse-mobiinfer-0.5.16.1` (`MobiInfer-Android-v0.5.16.1.apk`,
`extracted/lib/arm64-v8a`, `native_hashes.json`, `strings_hits.json`).
Comparaison `llvm-nm -D --defined-only` + strings entre les libs officielles extraites et
le build fork `Mobiinfer-Fix-hx63/.tmp/b`.

### 2.1 R?glages pr?sents uniquement dans 0.5.16.1 (absents du source fork)

**Sp?culation adaptative (12 variables)** : `LLAMA_SPEC_DEPTH_MIN`, `_MAX` (`HIGH_HIT`),
`_HYST`, `_MISS_EXP`, `_WIN_CAP`, `_LONG_CTX_KV`, `_COOLDOWN` ; `LLAMA_SPEC_PRUNE_MODE`,
`_MIN_P`, `_MIN_KEEP`, `_MIN_CUM`, `_ROW_COST`, `_BYPASS_P_GEO`. Blind spot majeur :
la profondeur DFlash2 et l'?lagage des lignes ne sont pas pilot?s dynamiquement dans le fork.

**DSpark / DFlashSpine** : `LLAMA_DSPINE_BATCH_MULTI_SEQ`, `_FALLBACK_MODE`, `_FALLBACK_WLOC`,
`_K_SEL`, `_CONF_CUTOFF`, `_CONF_HIT_ENABLE`, `_CONF_HIT_DISABLE`, `_CONF_HIT_MIN_UPDATES`,
`_CONF_LOW_RESIDENCY_RATIO`, `LLAMA_DFLASH_FUSED_INJECT_DENOISE`, `OMNI_DSPARK_CONF_THRESHOLD`.
Symboles associ?s : `llama_dspine_detail::dspine_select_quest_kv_cells`,
`dspine_select_block_mean_kv_cells`, `dspine_resolve_target_memory`,
`dspine_same_htp_dev`, `dspine_tensor_is_htp_dev`.

**MoE / cache / m?moire** : `LLAMA_MOE_DSP_STAGE2_FIXED_WINDOW`,
`LLAMA_MOE_LIVE_UNION_INDEXED`, `LLAMA_MOE_PF_DELTA_RETAIN`,
`LLAMA_MOE_PREFILL_DELTA_INTERLEAVED`, `LLAMA_MOE_TEST_FAIL_DEFER_ALLOC`,
`LLAMA_MOE_DSP_STAGE2_STREAK`, `LLAMA_MOE_DSP_STAGE2_WARM_PROMOTE` (via libmobiinfer),
`LLAMA_MOE_IO_CHUNK_STEAL`, `LLAMA_MOE_IO_SUBEXPERT_SPLIT`,
`LLAMA_MOE_CHUNK_GROW_FLOOR_MB`, `LLAMA_MOE_CHUNK_MAP_RESERVE`,
`LLAMA_KV_SNAPSHOT_RESAVE_DELTA`, `LLAMA_Q4_GREEDY_ARGMAX`,
`MOBI_HYPEROS_DMABUF_CAP`, `MOBI_MMPROJ_UNLOAD_AFTER_ENCODE`, `MOBI_OMNI_KV_TQ4`,
`OMNI_DSP_SLOT_MAP_STAGE2`, `OMNI_TTS_FIRST_BUNDLE_TOKENS`.
Total v?rifi? : **36 cl?s officielles absentes du source fork**.

### 2.2 Symboles officiels absents du binaire fork (? requalifier)

- Reclaim / prefill delta : `llama_context::moe_reclaim_growth`,
  `llama_moe_slot_runtime::reclaim_for_prefill`, `reclaim_growth_for_reset`,
  `rollback_deferred_layer`, `prefill_pf_submit`, `build_prefill_pf_request`,
  `k8_release_chunk`, `k8_release_pool_chunk`, `handle_custom_op_exception`,
  `record_step_error_cstr`.
- KV / DFlash : `llama_kv_cache::stream_begin_ubatch`, `apply_stream_copies`,
  `restore_flash_qsa_cache`, `llama_dflash_set_fused_inject_denoise`.
- HTP : `elastic_map_lookup/set/confirm/hasi/erase`, `g_o_direct_target_state`,
  `lookahead_expert_prefetch::reset`, `fuse_mul_mat_id_nx`, `fuse_dflash2_conv_add`,
  `fuse_ffn_swiglu_down`, `fuse_swiglu_mul_mat`, `fuse_gdn_*`, `fuse_rope_*`,
  `fuse_topk_*`, `fuse_*` (~197 symboles export?s officiels-only).
  Certains noms `fuse_*` existent dans le source fork mais ne sont pas export?s dans le
  binaire construit : v?rifier visibilit?/LTO ou code non compil?, ne pas conclure trop vite.
- H?te : `MoeRuntime::rebindLocalApi/acquireBorrowedLlm`, `server_kv_snapshot_*`,
  `debug.mobiinfer.*` / API locale.

### 2.3 ? retenir

Le fork est bas? sur une base ant?rieure (proche 0.5.15) et n'a ni la sp?culation adaptative
0.5.16.1, ni DFlashSpine/DSpark, ni le reclaim/prefill delta, ni les fusions HTP les plus
r?centes. Le reverse 0.5.15 ne couvre donc pas 0.5.16.1 : le reverse 0.5.16.1 est un chantier
? part enti?re (defaults, call-sites, conditions d'activation).

## 3. TODO HX76-RECOVERY (angles morts natifs)

### P0 ? mesurer et r?cup?rer
- [ ] Baseline **APK officielle 0.5.16.1** sur les 10 prompts HX64 (m?me seed/temp/128)
  et comparaison A/B avec le fork HX65 ; s?parer protocole, version et configuration.
- [ ] Tester W105/W96 (`cache_slots=97/88` + `prefetch=8`) avec suivi M?moire (pic
  MemAvailable, DMA-BUF) ; W132/W160 d?j? connus limites ; profiler OFF.
- [ ] Reverse 0.5.16.1 : extraire les defaults et call-sites des 12 `LLAMA_SPEC_DEPTH_*` /
  `LLAMA_SPEC_PRUNE_*` ; reproduire la profondeur adaptative DFlash2 dans le fork.
- [ ] Reverse DFlashSpine/DSpark (env + symboles + logique de s?lection KV) et ?valuer
  s'il explique les gains ? chaud (28?34 tok/s) ou s'il ne vise que des cas interactifs.
- [ ] Instrumentation minimale native (compteurs agr?g?s, pas de trace par expert) pour
  LES : rappel par couche, pr?lecture consomm?e/gaspill?e, ?ch?ances, `wait_b`.
- [ ] HX68 : capturer au d?marrage `Hexagon arch v81, DMA64 enabled`, v?rifier FastRPC
  mappings/IOVA, appels mmap/munmap, DSPQueue, `g_o_direct_target_state`.
- [ ] HX71 : attribution RAM par allocation (arr?t/charg?/inf?rence/d?charg?), PSS vs
  DMA-BUF, zRAM/PSI ; v?rifier `MOBI_HYPEROS_DMABUF_CAP`.
- [ ] HX73 : co?t du travail DFlash2 perdu (v?rifications rejet?es/rollback) et comparer
  p_min 0,65/0,70/0,90 avec K2/K3 ; K1/K2/K3.
- [ ] Corriger le double comptage `copy_bytes` et mesurer s?par?ment read/copy/sync/calc ;
  comprendre l'?chec `O_DIRECT direct-to-target` (errno 14 EFAULT) au lieu du bounce.
- [ ] R?duire les 46 % de pr?lectures gaspill?es sans casser les 53 % utiles : seuil de
  confiance/rank, abandon si file satur?e, pas de pr?lecture des couches ? faible rappel ;
  mesure A/B/B/A profiler OFF.
- [ ] Oracle num?rique 40 couches et Blood v2 (Linux/WSL sans toucher WSL2), puis campagne
  10 prompts ? 6 profiler OFF.

### P1 ? exploiter les acquis reverse
- [ ] `elastic_map_*` et `k8_release_*` vs impl?mentation fork ; v?rifier ?quivalence.
- [ ] `LLAMA_MOE_PF_DELTA_RETAIN`, `PREFILL_DELTA_INTERLEAVED`, `LIVE_UNION_INDEXED`,
  `DSP_STAGE2_FIXED_WINDOW/STREAK/WARM_PROMOTE`, `IO_CHUNK_STEAL`, `IO_SUBEXPERT_SPLIT`.
- [ ] `LLAMA_KV_SNAPSHOT_RESAVE_DELTA`, `MOBI_MMPROJ_UNLOAD_AFTER_ENCODE`.
- [ ] HX69 : inspecter les kernels v81 compil?s (`ggml-hexagon-inspect.py`), spill HVX,
  tuiles HMX, VTCM, barri?res ; HX70 virtualisation experts ; HX72 files UFS ; HX74 DDR ;
  HX75 chemin critique global.
- [ ] HX67 : GPU uniquement si gain net > co?t transfert/sync/DDR (HX56 draft GPU n?gatif).
- [ ] V?rifier export/visibilit? des fusions HTP du fork (`fuse_*`) et comparer les ops.

### P2 ? dette
- [ ] HX66 reste hors ligne (A1/B2) ; ne pas porter B07/B08 dans le moteur sans d?lai UFS
  r?el ni gain mesur?.
- [ ] Nettoyer/mettre ? jour tests et docs ; garder un seul compteur de copies.

## 4. HX77-CLEAN-NATIVE ? TODO ajout?e

Matrice native HX76 (m?mes 10 prompts, 128 jetons, graine 42, temp?rature 0, profiler OFF,
APK fork HX65, runtime.json temporaire, `I:\temps\hx76_matrix.json`) :

| Test | Cache | Prefetch | Lookahead | Statut |
|---|---:|---:|---|---|
| R00 | 76 | 8 | ON | r?f?rence d?faut |
| R01 | 76 | 0 | OFF | ? mesurer |
| R02 | 84 | 0 | OFF | ? mesurer |
| R03 | 88 | 8 | ON | ? mesurer |
| R04 | 96 | 8 | ON | ? mesurer (surveiller RAM) |
| R05 | 105 | 8 | ON | ? mesurer (surveiller RAM) |
| R06 | 132 | 8 | ON | probable d?passement 10 Go |
| R07 | 132 | 0 | OFF | mesur? 13,19 (?5,58 % vs 13,97) |
| R08 | 76 | 8 | OFF | non r?glable par runtime.json (env r??crit par l'app) |
| R09 | 76 | 4 | ON | ? mesurer |
| R10 | 76 | 16 | ON | ? mesurer |
| R11 | 76 | 32 | ON | invalide (prefetch max 16 dans moe_runtime.cpp) |

? relever pour chaque test : g?om?trie physique r?ellement appliqu?e (slots/layer,
chunks), MemAvailable/DMA-BUF, octets lus/token, attente expos?e, recouvrement,
acceptation/largeur DFlash2, identit? des tokens.

### HX77-CLEAN-NATIVE ? audit et nettoyage C++ (aucun nouveau simulateur Python)

- [ ] Auditer `src/llama-moe-slot-*.cpp`, `src/models/qwen4exp.cpp`,
  `ggml/src/ggml-hexagon/htp-*` : chemins morts, doublons, allocations inutiles,
  copies m?moire, synchronisations redondantes, reconstructions de graphe, mappings
  FastRPC r?p?t?s, param?tres contradictoires, flags obsol?tes, optimisations qui
  s'annulent.
- [ ] Unifier la configuration effective (runtime.json, propri?t?s `debug.mobiinfer.*`,
  env `LLAMA_MOE_*`/`HEXORA_*`) et v?rifier la g?om?trie au d?marrage.
- [ ] Corriger le double comptage `copy_bytes` (source : deux `fetch_add` aux chemins
  slice/chunk-steal) et v?rifier `copy_bytes == bytes` sur une capture `LLAMA_Q4_IO_TIMING=1`.
- [ ] Isoler les chemins GPU d?ficitaires et l'instrumentation lourde (d?sactiver par d?faut).
- [ ] Appliquer chaque optimisation s?par?ment, compiler l'APK, mesurer sur CPH2747 avec
  les m?mes 10 prompts ; comparer tok/s valid?s, ms/token, RAM physique, lectures UFS,
  attente expos?e, acceptation et pr?cision ; ne conserver que les gains reproductibles.
- [ ] Oracle num?rique 40 couches s?par? des benchmarks ; Blood v2 ; campagne 10?6.
- [ ] Reverse 0.5.16.1 ? poursuivre : defaults/call-sites `LLAMA_SPEC_DEPTH_*`,
  `LLAMA_SPEC_PRUNE_*`, DFlashSpine/DSpark, `MOBI_HYPEROS_DMABUF_CAP`.

Objectif : 18 tok/s durables sur les 10 prompts, puis 24, 30 et 40 tok/s ; RAM nominale
7?8 Go, plafond 10 Go, aucune perte de pr?cision, sauvegardes intouchables.

## 5. BASE C retrouv?e : source officielle v0.5.16.1 disponible localement

Contrairement ? l'hypoth?se d'un simple reverse binaire, le d?p?t local
`I:\hexora\Mobiinfer-Android` contient le tag **`v0.5.16.1`** (`81189f8d1c184f604544de5a8b07cd5152a77ab7`).
La comparaison source devient donc possible (en plus du binaire).

- `v0.5.15..v0.5.16.1` : **264 fichiers, +26 783 / ?4 171 lignes** c?t? moteur/Android.
- Fichiers MoE refactoris?s/absents du fork : d?coupage officiel `llama-moe-slot-cache.cpp`, `llama-moe-slot-lookahead.cpp`, `llama-moe-slot-dsp.cpp`, `llama-moe-slot-process.cpp`, `llama-moe-slot-prefill-exec.cpp`, `llama-moe-slot-pool-pager.cpp` ; **absents** : `llama-moe-slot-pf-delta.cpp`, `llama-moe-portable/*`, `speculative-dspine*.h/.cpp`, `speculative-adaptive-core.h`, `speculative-io-adaptive.h`, `models/dspine-bm-sparse.cpp`. **Pr?sents mais versions plus anciennes dans le fork** : `llama-moe-adaptive-prefetch.h` (580 vs 691 l.), `llama-moe-reclaim-policy.h` (182 vs 200 l.), `llama-moe-live-union.h` (88 vs 109 l.), `common/speculative-adaptive.h` (monolithe 1451 l. vs ?clat?).
- D?fauts officiels confirm?s dans le source :
  - `LLAMA_SPEC_DEPTH_MODE` : adaptatif **actif par d?faut** pour MoE decode
    (`enabled=true`, `min_draft=1`, `hysteresis=0.04`, `cooldown=2`, `high_hit_bypass=0.94`,
    `long_ctx_kv=4096`, `miss_exp=0.85`, `win_cap=true`) ;
  - `LLAMA_SPEC_PRUNE_MODE` : **OFF par d?faut** (`enabled=false`), activable par env ou
    `LLAMA_SPEC_ADAPTIVE_LEN=1` ; d?fauts prune `p_min=0.25`, `p_min_cum=0.15`,
    `min_keep=2`, `bypass_p_geo=0.78` ;
  - `LLAMA_MOE_LIVE_UNION_INDEXED` : **true par d?faut** en 0.5.16.1 ;
  - `LLAMA_MOE_PF_DELTA_RETAIN` : **false par d?faut** ;
  - `LLAMA_MOE_DSP_STAGE2_WARM_PROMOTE` : **false par d?faut** (opt-in) ;
  - `LLAMA_MOE_PREFILL_DELTA_INTERLEAVED` : false par d?faut ;
  - `LLAMA_MOE_PREFILL_ADAPTIVE_IO=true`, `PREFILL_DEC_RAM_HIT=true`,
    `PREFILL_DELTA_PREALLOC=true`, `DECODE_SPLIT_DEFER_LOOKAHEAD=true`,
    `IO_POOL=true`, `IO_DEMAND_PRIORITY=true`, `PREFETCH_CANCEL_STALE=true`.
- Autres leviers source 0.5.16.1 rep?r?s : `LLAMA_MOE_PF_PROBATION`,
  `LLAMA_MOE_PREFETCH_H1_FRONT`, `LLAMA_MOE_EXPERT_IO_BUDGET`, `LLAMA_MOE_MERGE_READS`,
  `LLAMA_MOE_MERGE_PREFETCH`, `LLAMA_MOE_SPEC_DEMOTE`, `LLAMA_MOE_SHRUNK_PF_CAP`,
  `LLAMA_MOE_PARK_WINDOW`, `LLAMA_MOE_CHUNK_POOL_CHURN`, `LLAMA_MOE_GLOBAL_POOL`.

Cons?quence : HX77 doit tester trois bases ? APK officielle 0.5.16.1, fork HX65, et
source officielle 0.5.16.1 compil?e si faisable ? puis r?int?grer s?lectivement les
m?canismes utiles, en commen?ant par la sp?culation adaptative et la r?tention des deltas.

## 6. R?sultats natifs HX76 / HX77 (CPH2747, 10 prompts, 128 jetons, seed 42, T=0)

Matrice runtime fork HX65 (`I:\temps\hx76_matrix.json`, profiler OFF, m?mes 10 prompts) :

| Test | Cache/Prefetch | M?diane valid?e | MemAvailable | Remarque |
|---|---|---:|---:|---|
| R00 | 76/8 (d?faut) | **13,88** | 1,70 Go | r?f?rence (10 prompts) |
| R01 | 76/0 | 12,83 | 1,87 Go | lookahead OFF, ?7,6 % |
| R02 | 84/0 | 13,14 | 1,62 Go | lookahead OFF, ?5,3 % |
| R03 | 88/8 | 13,57 | 1,45 Go | W96, ?2,2 % vs R00 |
| R09 | 76/4 | 13,38 | 1,83 Go | ?3,6 % |
| R10 | 76/16 | interrompu | ? | connexion ferm?e apr?s 4 prompts (pression/limite) |
| R07 | 132/0 | 13,19 | ? | mesure pr?c?dente, tokens 10/10 identiques |
| R04/R05/R06 | 96/8, 97/8, 132/8 | non mesur?s | ? | budget m?moire ? risque (R10 d?j? instable) |
| R08 | 76/8 lookahead OFF | non r?glable via runtime.json | ? | env r??crit par l'app |
| R11 | 76/32 | invalide | ? | prefetch max 16 |

Le d?faut cache76/prefetch8 reste la meilleure configuration test?e sur les 10 prompts.
Aucune g?om?trie ne d?passe R00 ; le prefetch actif reste indispensable.

### Baseline APK officielle 0.5.16.1 (m?me protocole)

APK officielle install?e, 10 prompts demand?s ; prompts 0..8 captur?s puis la connexion
s'est ferm?e au prompt 9 (moteur arr?t?) ; le d?marrage frais du prompt 9 a expir?.

| Prompt | Officiel valid? | Fork R00 valid? |
|---:|---:|---:|
| 0 | 14,23 | 16,49 |
| 1 | 15,28 | 14,10 |
| 2 | 14,11 | 13,67 |
| 3 | 12,95 | 11,77 |
| 4 | 15,75 | 13,50 |
| 5 | 14,96 | 12,63 |
| 6 | 19,83 | 18,65 |
| 7 | 16,59 | 15,70 |
| 8 | 14,80 | 12,74 |
| **M?diane 0..8** | **14,96** | **13,67** |

Sur les 9 prompts communs, l'APK officielle 0.5.16.1 est **+9,4 %** au-dessus du fork
R00 (m?diane 14,96 vs 13,67 ; +1,29 tok/s). Le fork perd donc du terrain face ? la base
officielle r?cente : le rattrapage 0.5.16.1 et l'audit des r?gressions fork sont
prioritaires sur l'augmentation de la fen?tre. Limites : prompt 9 officiel manquant,
configuration effective de l'APK officielle non logu?e ici, pas encore d'oracle num?rique.

R?sultats : `I:\temps\hx76_matrix.json`, `I:\temps\hx77_official.json`.
Appareil remis sur l'APK officielle, `runtime.json` d?faut restaur?, `debug_env.properties`
absent, moteur arr?t?, forwards retir?s.

## 7. Reverse source 0.5.16.1 : diff cibl? fork vs tag officiel

Comparaison directe `git show v0.5.16.1:<fichier>` vs `Mobiinfer-Fix-hx63 HEAD:<fichier>`.

### Fichiers pr?sents dans les deux mais divergents

| Fichier | Fork | Officiel | ?cart / contenu |
|---|---:|---:|---|
| `src/llama-moe-adaptive-prefetch.h` | 580 l. | 691 l. | +181/?70 : m?trique `pf_saved_share` = `pf_used/(pf_used+demand_misses)` au lieu de `pf_used/unique` (fausse ? 0 d?s self_hit ?95 %), seuils 93,5?95 / 8?10, cooldowns dwell 0?4 + backoff exponentiel anti-flip graphe HTP, wake froid rapide ?22 % miss |
| `src/llama-moe-live-union.h` | 88 l. | 109 l. | +21 : `visit_backed_window_slots` (fen?tre pagin?e, chunks partiels) et chemin `LIVE_UNION_INDEXED` |
| `src/llama-moe-reclaim-policy.h` | 182 l. | 200 l. | +23/?5 : `pressure_should_bypass_release_cooldown` (cooldown 0 urgent), deadlines monotones (ne pas reculer `next_release/next_restore`) |
| `src/llama-moe-env.cpp/.h` | 1133/332 l. | 1185/336 l. | +167/?115 et +10/?6 : nouveaux flags live-union-indexed, pf-delta-retain, dsp-stage2-*, chunk-*, IO_CHUNK_STEAL, PF_PROBATION, etc. |
| `common/speculative-adaptive.h` | 1451 l. | retir? | l'officiel ?clate en `speculative-io-adaptive.h` (983 l.), `speculative-adaptive-core.h` (585 l.), `speculative-dspine-conf.h` (501 l.) |
| `src/llama-moe-slot-io.cpp` | 4495 l. | 1863 l. | refactor officiel massif, d?coupage en `slot-io-wave`, `slot-cache`, `slot-decode`, etc. |
| `src/llama-moe-slot-prefill.cpp` | 3325 l. | 2114 l. | refactor prefill/delta, `reclaim_for_prefill`, `rollback_deferred_layer` |

### Fichiers r?ellement absents du fork

- `src/llama-moe-slot-pf-delta.cpp` (1258 l. officiel) : pool delta prefill/d?code, `LLAMA_MOE_PF_DELTA_RETAIN`, `PREFILL_DELTA_INTERLEAVED`.
- `src/llama-moe-portable/` (12 fichiers : cache, expert_index, placement, provider, Vulkan portable, etc.).
- `common/speculative-io-adaptive.h`, `common/speculative-adaptive-core.h`, `common/speculative-dspine-conf.h`, `common/speculative-dspine.cpp`, `src/models/dspine-bm-sparse.cpp`.
- `src/llama-moe-slot-lookahead.cpp`, `slot-cache.cpp`, `slot-dsp.cpp`, `slot-prefill-exec.cpp`, `slot-pool-pager.cpp`, `slot-pfd-*` (d?coupage officiel absent du monolithe fork).

### D?couvertes sur les leviers prioritaires

- **Sp?culation adaptative** : le fork poss?de d?j? le contr?leur legacy `LLAMA_SPEC_IO_ADAPTIVE*`, mais l'app fork a
  `cfg_spec_io_adaptive` **false par d?faut** (runtime `spec_io_adaptive`) alors que l'app 0.5.16.1 a **true par d?faut**.
  Test natif fork avec `runtime.json {"draft_n_max":3,"draft_p_min":0.7,"spec_io_adaptive":1}` :
  m?diane **13,77 tok/s** (10 prompts) contre 13,88 par d?faut ? **aucun gain isol?** ; l'?cart avec l'officiel
  (14,96) vient donc d'autre chose (prune, live union, reclaim, prefetch, protocole/config officielle).
- **Prune** (`LLAMA_SPEC_PRUNE_*`, `speculative-adaptive-core.h`) : totalement absent du fork ; OFF par d?faut
  dans l'officiel (activable), donc pas la cause du gain officiel par d?faut mais piste ? tester.
- **DMA64 / zero-copy** : `g_o_direct_target_state` existe dans le source officiel avec le **m?me** fallback
  `errno=14 EFAULT ? scratch bounce` (?tats 1=RAM zerocopy, 2=ION bounce). L'officiel n'a pas de magie
  direct-to-target sur ION ; il ne faut pas l'attendre de ce seul symbole.
- **R?el ?cart de version** : le fork n'a pas le pool delta prefill, ni le `visit_backed_window_slots`/indexed
  live union, ni le reclaim urgent/rollback diff?r?, ni les fusions/reparations HTP r?centes (dont
  `htp_repack/unpack_*_tiled`, `htp_fusion_try_fuse_fa_qsa_gather`, quarantine RPCMEM).
- **Priorit? de portage** (petits diffs d'abord, compilation + test isol?) :
  1. `adaptive-prefetch.h` (corrige la m?trique saved_share et les flips 0?4) ;
  2. `live-union.h` + `visit_backed_window_slots` + flag indexed ;
  3. `reclaim-policy.h` (bypass cooldown, deadlines monotones) ;
  4. `PF_DELTA_RETAIN` / `reclaim_for_prefill` / `rollback_deferred_layer` (fichier delta ? importer) ;
  5. prune + unification `LLAMA_SPEC_DEPTH_*` ;
  6. DSpine/DSpark et fusions HTP (plus lourd, ? ?valuer s?par?ment).

## 8. Corrections apr?s revue externe (2027-01-02)

- **Inventaire** : ne pas dire que `adaptive-prefetch.h`, `reclaim-policy.h`,
  `live-union.h` sont absents ; ils existent (580/182/88 l.) et sont actifs via
  `adaptive_lookahead` dans `llama-moe-slot-impl.h` et `llama-moe-slot.cpp`.
  Le portage doit pr?server les adaptations HX65 (`hx65::Transitions`, splits UFS).
- **Tag** : objet tag local `81189f8d`, commit `0cd6f2af` (comme le distant) ;
  diff global 368 fichiers/161 commits ; diff moteur+Android 264 fichiers.
- **Angles morts ajout?s ? la TODO** :
  - P0 : arr?t pr?matur? de la pr?lecture adaptative ; interaction des deux
    contr?leurs sp?culatifs (legacy `LLAMA_SPEC_IO_ADAPTIVE*` vs
    `LLAMA_SPEC_DEPTH_*`/prune) ; surcharge des param?tres par l'app Android
    (`runtime.json`/`moe_runtime.cpp`) ; ordre des horizons HX65 (H1 proche
    reclass?, transfert principal sur horizon ?loign? -> ? mesurer) ; cause r?elle
    de l'arr?t R10 et du prompt 9 officiel.
  - P1 : double comptage `copy_bytes` ; reconstructions excessives de graphes HTP ;
    r?utilisation d'un slot pendant un transfert DMA ; attribution physique
    DMA-BUF ; r?gressions num?riques des v?rifications sp?culatives ; contention
    DDR GPU/CPU/HTP.
- **Rep?res externes ? exploiter** (yydhYYDH) : PowerServe (sp?culation NPU
  Qualcomm), mobiinfer-devices (bancs ADB/temp?rature/RAM), mobiinfer (QNN/NPU),
  mnn-qnn, mobi-autoround, llama.cpp-omni. URL : https://github.com/yydhYYDH?tab=repositories
  Le fork Android de cet auteur annonce 0.5.12 : ne pas le prendre pour plus r?cent
  que l'amont officiel.
- **M?thode** : conserver cache76/prefetch8 ; HX66 B07/B08 restent hors ligne ;
  chaque optimisation native est compil?e et mesur?e isol?ment (10 prompts, seed 42,
  T=0, profiler OFF), avec oracle 40 couches et Blood v2 s?par?s. Sch?mas en ASCII,
  r?sultats en tableaux Markdown, URLs compl?tes.

