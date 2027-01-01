# 146 ? HX76-RECOVERY : angles morts, TODO et reverse 0.5.16.1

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
