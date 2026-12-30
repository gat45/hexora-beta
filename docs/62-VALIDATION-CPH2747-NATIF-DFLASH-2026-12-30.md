# 62 - Validation CPH2747 : compteurs natifs, DFlash2 par etape, resolve_effective_verify_rows, O_DIRECT

Date : 2026-12-30 (apres 14:00). Appareil CPH2747, app `com.hexora.harness`.
La session externe `qwen_server_bench.py` (PID 32572/40200) a ete tuee apres son
dernier resultat (`spine_1345.json`, 4 configs DFLASH2/SPINE, mtime 13:55:24).

## 1. Fork natif (I:\hexora\Mobiinfer-Fix)
Commit `1158fb89` :
- porte `resolve_effective_verify_rows(draft_n_max, ddtree_enabled, ddtree_effective_max_rows)`
  de v0.5.15 dans `moe_config.h` (clamp 1..8, max avec DDTree) et l'utilise dans
  `moe_runtime.cpp` pour le bump `n_ubatch` et `verify_rows` / `LLAMA_MOE_WINDOW_MAX_ROWS`.
- instrumentation par etape dans `common/speculative.cpp` (base impl) :
  `steps`, `avg_verify_rows`, `max_verify_rows`, `zero`, `partial`, `full`,
  `rollback_rows` (log `statistics draft-dflash: steps=...`).
- instrumentation par requete dans `tools/server/server-context.cpp` +
  `server-task.h/.cpp` : `draft_steps`, `draft_verify_rows`, `draft_rollback_rows`,
  `draft_zero_steps`, `draft_partial_steps`, `draft_full_steps`,
  `draft_verify_rows_max`, `draft_step_ms_avg` (champs `timings` JSON + ligne
  `draft steps = ...` dans `print_timings`).
- test hote `test-ddtree-config.cpp` etendu (10 cas resolve_effective_verify_rows) :
  `test-ddtree-config: all checks passed` sous WSL g++.

## 2. Bibliotheques natives rebuild et embarquees
Build incremental ninja (target `mobiinfer`) OK, puis `llvm-strip --strip-unneeded` :
- `libmobiinfer.so` : 3 830 208 o, SHA-256 `4814E074A49CCBC222B9539E2D32DD808B5D097E077B9078BB173978E9255706`
  (contient `HXQ40`, `draft_steps`, `HEXORA_DRAFT_P_MIN`).
- `libllama-common.so` : 3 886 000 o, SHA-256 `0CEADC0574CE1621972EDC0513DE9A78F605B6936CADBDC9209B5FF4742A56E8`.
- Anciennes libs sauvegardees dans `artifacts/libs_before_20261230_1357/`.
- APK debug Harness : `android-app/app/build/outputs/apk/debug/app-debug.apk`,
  SHA-256 `128DB1CE3025E2EB57F389977A014F3C38A6CE48CAA97E519FB16D6287A283E3`,
  installe sur CPH2747 (`lastUpdateTime=2026-12-30 13:58:55`).

## 3. Propriete systeme stale corrigee
`getprop debug.mobiinfer.draft_p_min` valait encore `0.90` (sweep precedent) et
primait sur `HEXORA_DRAFT_P_MIN`. Propriete effacee (`''`) avant validation.
Le fork applique alors bien le defaut Harness `0.65` :
`common_speculative_impl_draft_dflash: - n_max=6, n_min=0, p_min=0.65`,
`adaptive spec enabled: n_min=3, n_base=5, n_max_cap=6, p_min_base=0.65, p_min_low=0.65, p_min_ext=0.25`.

## 4. Mesures reelles via /qwen/complete (p_min=0.65)
| Prompt | tokens | TTFT ms | decode ms | total ms | decode_tps (visible) | decode_tps_natif | prefill_tps / natif | end_to_end_tps |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| P2 (compter 1..30) | 64 | 1501 | 3832 | 5334 | 16,44 | 16,70 | 28,65 / 30,08 | 12,00 |
| P1 (ciel bleu) | 48 | 1066 | 3599 | 4666 | 13,06 | 13,34 | 31,89 / 34,64 | 10,29 |

Les champs natifs (`natif_predicted_n=64/48`, `natif_prompt_n=43/34`) confirment
que le pont lit bien `timings` du moteur et distingue debit natif / evenements visibles.

## 5. Compteurs DFlash2 par etape (runtime.log)
- P2 : `draft acceptance = 0.61538 (32 accepted / 52 generated)`,
  `draft steps = 31, avg_verify_rows = 1.68 (max 6), zero = 10, partial = 3, full = 18,
  rollback_rows = 6, avg_step_ms = 123.42`.
  `statistics draft-dflash: steps=31 avg_verify_rows=1.68 max_verify_rows=6 zero=10 partial=3 full=18 rollback_rows=6`.
- P1 : `draft acceptance = 0.57576 (19 accepted / 33 generated)`,
  `draft steps = 28, avg_verify_rows = 1.18 (max 3), zero = 10, partial = 3, full = 15,
  rollback_rows = 4, avg_step_ms = 128.27`.
- io-adaptive : P2 `avg_k=3.52 hit=95.8% miss1=11.2 t_miss=1.08ms t_base=70.5ms t_dft=6.2ms p_geo=0.66` ;
  P1 `avg_k=3.82 hit=92.9% miss1=18.0 t_miss=1.10ms t_base=66.1ms t_dft=7.9ms p_geo=0.54`.
Lecture : beaucoup de pas a `verify_rows=1` et 10 pas a 0 accepte sur 31/28
expliquent la marge entre 16-17 tok/s et la cible 20 tok/s malgre un p_min eleve.

## 6. O_DIRECT sur CPH2747 (logcat reel)
- `[moe-ssd] O_DIRECT: on（对齐探测通过；读进 4 KiB 对齐 scratch 再 memcpy 到 slot）`
- `[moe-ssd] O_DIRECT direct-to-target: off (errno=14 Bad address, e.g. VM_PFNMAP/ION); using aligned scratch bounce`
- Stats prefill/decode : `zerocopy=100%` (runs fusionnes) ; ex. prefill #48
  `io=1475MiB/s`, `realio=724MiB/s`, `bytes=44MiB`, `pread_wall=30ms`, `pread_sum=112ms`.
Donc O_DIRECT est actif via scratch aligne ; le zero-copy direct vers le slot MoE reste
desactive par le noyau (errno 14) sur ce device.

## 7. Note de stabilite
Au premier redemarrage apres effacement de la propriete, la generation de controle
a echoue (`SocketTimeoutException: Read timed out`, tache 0 annulee apres prefill
24 tokens). Un second redemarrage a reussi (controle OK). Phenomene intermittent
deja observe dans les sweeps precedents, non isole.

## 8. Artefacts
- `artifacts/native_fields_validation_20261230.json`
- `tools/validate_native_fields.py`
- backups libs : `artifacts/libs_before_20261230_1357/`
