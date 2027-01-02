# Reverse comparatif MobiInfer v0.5.17 vs v0.5.16.1 vs v0.5.15

Date 2027-01-02. Dossier dédié : `I:\hexora\reverse-0517-compare-20270102`. APK v0.5.17 officielle (release GitHub `v0.5.17`, publiée 2027-01-02T18:14:39Z), SHA-256 vérifié contre `SHA256SUMS` officiel. Comparaison binaire avec les reverses existants `I:\hexora\reverse-mobiinfer-0.5.16.1` et `I:\hexora\reverse-mobiinfer-0.5.15`, plus contrôle source du tag Git `v0.5.17`.

## 1. Identité et intégrité

| Version | Taille APK | SHA-256 APK | versionCode | versionName | Entrées | Décompressé | DEX | Libs arm64 |
|---|---:|---|---:|---|---:|---:|---|---:|
| 0.5.15 | 58 271 294 | `44d89bb1b0d99dc5436834f54ff6c9327749b0a09e7146a4fa401b958cf6e815` | 35 | 0.5.15 | 1066 | 150 324 408 | 2 (`classes.dex`, `classes2.dex`) | 36 |
| 0.5.16.1 | 59 230 350 | `b7ac688e9fa6844b9f130fe4d464f2f5796acc9324250ae0fbf84fbd446b5574` | 37 | 0.5.16.1 | 1074 | 152 513 056 | 2 | 36 |
| 0.5.17 | 65 797 036 | `dc7da5681d1c5ae9d930113476ba0917cbfee4c9b76cb4062fa17cb186a3c5f3` | 39 | 0.5.17 | 1065 | 170 610 820 | **3** (`classes.dex`, `classes2.dex`, `classes3.dex`) | **37** |

- Package `com.mobiinfer.demo`, minSdk 24, targetSdk 36 (identique aux 3).
- `SHA256SUMS` v0.5.17 : `dc7da5681d1c5ae9d930113476ba0917cbfee4c9b76cb4062fa17cb186a3c5f3  MobiInfer-Android-v0.5.17.apk` — concordance vérifiée.
- Signature (REA `inspect_apk_signature`, statique, non vérifiée cryptographiquement) : v1/v2/v3 présents, 1 signer, même certificat `01e0352b9f352035d9908de007a05901cdc48f69eafda8a67a894336a5ac7630` pour les 3 APK, `self_consistent=true`, pas de rotation ni source stamp. On n'observe pas de changement de clé de signature entre 0.5.15, 0.5.16.1 et 0.5.17.
- Evidence REA : `ev_e5327ff1e7595d2d87440771587a1224dddc1a4a2f051a49f96f755d676ddb32` (0.5.17), `ev_32c6a59bc429c1e5f292ca79d47e87688cedafa312f3931873149392f5039a68` (0.5.16.1), `ev_40fed0eddb590b3643ac5e84c27753c972f0a320efdebee31d14601206d88d89` (0.5.15).

## 2. Différence APK 0.5.16.1 → 0.5.17

- **565 entrées modifiées**, nouveau `classes3.dex` (13,29 Mio ; `classes.dex` 13,29 Mio, `classes2.dex` 8,46 Mio) → forte croissance DEX (+3e dex).
- 1 seule nouvelle bibliothèque native : **`libandroidx.graphics.path.so`** (utilitaire AndroidX, pas moteur).
- **34 bibliothèques `.so` modifiées sur 36 communes**, 2 identiques : `libmobilinux-loader.so`, `libomp.so`.
- 0.5.15 → 0.5.16.1 : 282 fichiers source changés (+29 130/-4 416) ; 0.5.16.1 → 0.5.17 : **486 fichiers source changés (+53 851/-11 910)** ; 0.5.15 → 0.5.17 : 634 fichiers (+81 537/-14 882).
- ABI HTP wire **reste 9** sur les trois versions (`HTP_IFACE_ABI_VERSION 9`), mêmes types HTP (dont TQ4_0/TQ3_0) ; les skels v81 changent néanmoins de taille et de hash.

## 3. Bibliothèques natives clés (taille / hash / évolution)

| Bibliothèque | 0.5.15 | 0.5.16.1 | 0.5.17 | 15→16.1 | 16.1→17 |
|---|---:|---:|---:|---|---|
| `libggml-hexagon.so` | 1 696 176 | 1 707 160 | 1 708 920 | changé | changé |
| `libggml-htp-v81.so` | 1 764 200 | 1 777 032 | 1 822 384 | changé | changé |
| `libggml-htp-v85.so` | 1 764 200 | 1 777 032 | 1 822 384 | changé | changé |
| `libggml-vulkan.so` | 51 392 296 | 51 591 960 | 51 761 040 | changé | changé |
| `libllama.so` | 5 566 976 | 5 588 112 | 5 717 728 | changé | changé |
| `libllama-common.so` | 3 891 928 | 3 892 296 | 4 046 952 | changé | changé |
| `libmobiinfer.so` | 4 192 384 | 4 432 312 | 3 881 760 | changé | changé (plus petit) |
| `libomni.so` | 1 796 824 | 2 026 096 | 2 242 992 | changé | changé |
| `libstable-diffusion.so` | 41 937 632 | 41 937 936 | 42 000 416 | changé | changé |
| `libmobi_cpu_probe.so` | 272 520 | 272 520 | 225 728 | identique taille | changé |
| `libkleidiai.so` | 569 096 | 569 096 | 569 096 | identique | identique taille mais hash changé |
| `libomp.so`, `libmobilinux-loader.so` | — | — | — | — | **identiques hash** |

Hashes complets : `analysis/apk_meta_and_libs.json`, `v0.5.17/native_hashes.json`.

## 4. Différences de symboles exportés (llvm-nm -D)

| Bibliothèque | Exports 0.5.15 | 0.5.16.1 | 0.5.17 | Δ 16.1→17 | Observation |
|---|---:|---:|---:|---:|---|
| `libllama.so` | 5 990 | 5 996 | 6 113 | **+140 / -23** | nouvelles API PLE Qwen4, cache experts chauds, KV unifié, Stage-2 |
| `libggml-vulkan.so` | 5 954 | 5 979 | 5 992 | **+13 / -0** | kernels Adreno Q4_0/Q4_K/Q5_K/Q6_K/F16 |
| `libllama-common.so` | 2 881 | 2 881 | 2 896 | +16 / -1 | io tracker settle_zero_step, jinja/format |
| `libggml-cpu.so` | 1 974 | 1 986 | 1 987 | +1 / -0 | `ggml_cpu_moe_run_exclusive` |
| `libmobiinfer.so` | 3 063 | 3 230 | 87 | **+2 / -3 145** | symboles internes retirés/strippés ; seuls 87 exports visibles |
| `libggml-hexagon.so` | 2 163 | 2 170 | 2 170 | 0 / 0 | même nombre d'exports, code modifié |
| `libggml-htp-v81.so` | 109 | 109 | 109 | 0 / 0 | même table d'exports |

Symboles notables ajoutés en 0.5.17 :
- `libggml-vulkan.so` : `mul_mm_adreno_q4_0_f32acc_{data,len}`, `mul_mm_adreno_q4_k_f32acc_*`, `q5_k`, `q6_k`, `f16_f32acc`, `vk_instance_t::destroy` → **kernels Vulkan/Adreno dédiés Q4_0/Q4_K/Q5_K/Q6_K**.
- `libllama.so` : `llama_qwen4_ple_indices`, `llama_context::save_moe_hot_cache`, `unified_begin_prompt`, `llama_kv_cache::set_unified_qsa_limit`, `reserve_unified_staging` ; noms de sources `src/models/dspine-*` présents dans les chaînes.
- `libggml-cpu.so` : `ggml_cpu_moe_run_exclusive`.
- `libllama-common.so` : `common_speculative_io_tracker::settle_zero_step` (signature modifiée), `common_speculative_set_test_fail_finish_count`.
- Chaînes nouvelles `libggml-hexagon.so` : `ggml_backend_hexagon_handoff`, `Stage-2` callbacks/trackers.

## 5. Chaînes et fonctionnalités nouvelles (0.5.17)

- **Vulkan GPU MoE** : chaînes `mul_mm_adreno_q4_0_f32acc_data/len` etc. ; fichier de préférence `/inference_backend.pref` ; `no Vulkan adapters` ; `N12portable_moe13VulkanExperts10AllocProxyE`.
- **Backend 3 modes** (source v0.5.17) : `InferenceBackendPreference { AUTO, NPU, VULKAN }` ; AUTO → NPU si SoC vérifié (SM8850 oui, V81, whitelist `SOC_SPECS`), sinon Vulkan ; `debug.mobiinfer.force_backend` prioritaire.
- **Qwen4 PLE / KV / Stage-2 / hot experts** : indices PLE, `save_moe_hot_cache`, DFlashSpine (`dspine-bm-sparse.cpp`, `dspine-graph.cpp`, `dspine-shortlist.cpp`), hot-expert prewarm, Stage-2 lookahead drain.
- **TurboQuant KV draft** : chaînes `MoE runtime: draft TurboQuant KV cache requires 128-aligned...`, `tq4_0_tq3_0`, `draft_kv_type` ; nouveaux types HTP TQ4_0/TQ3_0 déjà présents en 0.5.15/0.5.16.1 dans l'en-tête ABI.
- **FlashAttention HTP** : `2e1e1a8c perf(hexagon,htp-core): bit-exact FA exp2, post-scale epilogue fold, and KV prefetch pipeline`.
- **Vulkan Adreno** : `0773a783 perf(moe,vulkan): add Q3_K/Q4_K/Q5_K/Q6_K/Q4_0 kernels, UMA zero-copy BDA, and non-pow2 layout fix` ; `d8b19867 eagerly initialize UMA BDA allocator before prefill cache allocation`.

## 6. Enseignements pour HX88 / Phase 0

1. **v0.5.17 est une mise à jour majeure (+53 851 lignes source, +53 851/-11 910 sur 486 fichiers, 349 commits depuis 0.5.16.1)**, pas un simple correctif : nouveaux kernels Vulkan Q4_0/Q4_K/Q5_K/Q6_K pour Adreno, BDA UMA zéro-copie, backend switch NPU/Vulkan, hot-experts MoE, FlashAttention HTP, DFlashSpine.
2. **ABI HTP reste 9** : notre blocage ABI 8 du fork reste valable ; les skels v81 v0.5.17 ne sont pas compatibles avec notre hôte fork (mêmes raisons kparams/ABI 8→9).
3. **Sur OnePlus 15 (SM8850)** : SM8850 est dans la whitelist NPU vérifiée (`SOC_SPECS("SM8850", V81, ...)`) → AUTO continue d'utiliser le NPU HTP ; le mode Vulkan devient sélectionnable manuellement et couvre maintenant Q4_0 nativement (nouvelle possibilité de test GPU Q4_0 sans notre fork OpenCL).
4. Pour notre Phase 0, l'APK de référence « 0.5.16.1 » que nous testions est toujours le harnais Hexora + libs 0.5.16.1 ; l'APK officielle 0.5.17 (`com.mobiinfer.demo`, versionCode 39) est désormais disponible dans `I:\temps\MobiInfer-Android-v0.5.17.apk` et pourrait être testée comme référence officielle à jour (avec les mêmes limites d'accès aux modèles privés du package `com.hexora.harness`).

## 7. Limites et fichiers d'analyse

- REA sur Windows n'admet pas l'analyse ELF (Ghidra P0 Windows refuse ELF ; Hopper/Kuna indisponibles ; IDA non configuré) : seules les inspections APK/signature REA ont été utilisées ; les symboles/chaînes ELF viennent de `llvm-nm` et de l'extraction binaire directe du NDK.
- L'inspection de signature REA est structurelle (non cryptographique) ; l'authenticité n'est pas évaluée.
- Fichiers dans le dossier :
  - `MobiInfer-Android-v0.5.17.apk`, `SHA256SUMS`, `update.json`
  - `v0.5.17/extracted/`, `v0.5.17/native_hashes.json`
  - `analysis/apk_meta_and_libs.json`
  - `analysis/symbol_string_diffs.json`
  - `release_v0.5.17.json`
  - `REVERSE_REPORT.md` (ce fichier)


## 8. Compl?ments reverse (manifest, DEX, permissions, classes)

### AndroidManifest

- Composants : 19 (0.5.15), 19 (0.5.16.1), **20 (0.5.17)**.
- Ajout 0.5.17 : service **`com.mobiinfer.demo.GenerationForegroundService`** (aucun composant supprim?).
- Permission ajout?e 0.5.17 : **`android.permission.MANAGE_EXTERNAL_STORAGE`** (aucune permission retir?e) ? correspond au stockage mod?le personnalis?.
- `AndroidManifest.xml` / arbres complets : `analysis/<version>/manifest_xmltree.txt`, `aapt_badging.txt`, `permissions.txt`.

### DEX (compteurs structurels extraits des en-t?tes DEX)

| Version | Fichiers DEX | Classes | M?thodes | Cha?nes |
|---|---:|---:|---:|---:|
| 0.5.15 | 2 | 10 652 | 89 517 | 103 454 |
| 0.5.16.1 | 2 | 11 454 | 96 181 | 110 096 |
| 0.5.17 | **3** | **23 168** | **180 674** | **205 091** |

- 0.5.16.1 ? 0.5.17 : **+12 234 classes / -520** ; classes applicatives `com.mobiinfer.*` ajout?es : **1 136** (dont `InferenceBackendPolicy`, `InferenceBackendPreference`, `GenerationForegroundService`, `GenerationForegroundServicePolicy`, `GenerationWakeLockController`, `BatteryOptimizationHelper`, `ModelStoragePathResolver`, `ModelStoragePicker`, `ChatReadAloudController`, `SystemTtsSpeaker`, `H3PreviewSession`, etc.).
- Cha?nes DEX nouvelles notables : `inference_backend.pref`, `KEY_INFERENCE_BACKEND_PREFERENCE`, `card_inference_backend`, `btn_backend_vulkan`, `debug.mobiinfer.force_backend`, `moe_hot_experts.v1.prewarm`, `shared/Qwen4-35B-A3B-DFlashSpine-v36.gguf`.
- Les gros ajouts Compose/AndroidX expliquent la majeure partie de la croissance des classes (nouvelle version Compose/AndroidX), pas seulement le moteur.
- D?tail : `analysis/dex_classes_strings_diff.json`, `analysis/<version>/classes*.dex.classes.txt`, `classes*.dex.strings.txt`.

## 9. Ce qui n'a pas pu ?tre reverse-engineer? ici (limites)

- Pas de d?sassemblage/d?compilation ELF par REA sur cette machine Windows (ELF refus? par Ghidra P0 Windows ; Hopper/Kuna absents ; IDA non configur?). Les diffs de symboles/cha?nes ELF sont disponibles, pas le pseudo-code des nouvelles fonctions Vulkan/HTP.
- Pas de JADX/Java decompilation compl?te des 3 DEX ; analyse structurelle (classes, m?thodes, cha?nes) et diff source Git `v0.5.15/v0.5.16.1/v0.5.17` utilis?s ? la place.
- Les shaders Vulkan compil?s dans `libggml-vulkan.so` n'ont pas ?t? extraits/d?sassembl?s ; seuls les symboles et cha?nes `mul_mm_adreno_*` et le diff source (shaders `mul_mm_adreno.comp`, `vulkan-shaders-gen.cpp`) l'ont ?t?.
- Aucun test d'ex?cution de l'APK 0.5.17 sur le t?l?phone dans cette passe (pas d'installation, pas de benchmark) ; l'APK et ses analyses sont dans le dossier d?di?.


## 10. Comparaison d'ex?cution : harnais + libs officielles 0.5.17 vs 0.5.16.1 (NPU), et test Vulkan 0.5.17

Build test? : `I:\temps\app-debug-hx88-v0517libs.apk` = harnais Hexora actuel (`com.hexora.harness`, versionName 1.0) + les **37 biblioth?ques natives v0.5.17** extraites de l'APK officielle (remplace les libs 0.5.16.1). Aucune ancienne version r?install?e sur le t?l?phone depuis ce test.

### 10.1 Phase 0 ? m?mes 3 prompts (~430 j contexte, 128 j sortie), greedy T=0, seed 42

| Mode (runtime.json) | Libs 0.5.16.1 m?diane tok/s | Libs 0.5.17 m?diane tok/s | ? | Temp. apr?s 0.5.16.1 | Temp. apr?s 0.5.17 |
|---|---:|---:|---:|---:|---:|
| base3 `{draft_n_max:3, draft_p_min:0.70}` | 14,623 | 13,9925 | -4,3 % | 46,1 ?C | 50,8 ?C |
| adaptive `{}` | 14,1539 | 13,4717 | -4,8 % | 51,5 ?C | 54,3 ?C |
| n7 `{draft_n_max:7, draft_p_min:0.70}` | 14,5715 | 13,7782 | -5,5 % | 48,4 ?C | 55,0 ?C |

- **Comparaison non appari?e** : les passes 0.5.17 ont d?marr?/termin? plus chaudes (pas d'ABBA crois?, pas de r?installation de 0.5.16.1). On conclut seulement : **aucun gain de d?bit NPU apport? par les libs 0.5.17 dans ce harnais**, pas une r?gression prouv?e.
- D?tail 3 familles (libs 0.5.17, base3) : structur? 18,168 / code 13,832 / prose 13,993 tok/s ; draft propos?/accept? : structur? 103/77, code 97/54, prose 89/35. En 0.5.16.1 : structur? 19,344, code 13,468, prose 14,623 ; draft 104/77, 100/55, 91/43.
- Nouvelle g?om?trie automatique 0.5.17 dans les logs : `chunk_paging auto-geometry: W=84 (cache=76 + prefetch=8)` (fen?tre effective 76 comme avant), `draft = ... (n_max=3 p_min=0.70 ddtree=0 ...)` inchang?, budget harnais 10000 Mo.
- **Hashes de tokens T=0** : `structured` identique (`bc2a8a7d...394336`) ; `code` et `prose` diff?rent entre 0.5.16.1 et 0.5.17 alors que les t?tes de contenu sont identiques (divergence en fin de g?n?ration, ou changement de tokens accept?s). ? investiguer si l'exigence d'identit? bit-?-bit inter-versions est requise ; les acceptations draft prose baissent (43?35) et pourraient expliquer une partie de l'?cart.

### 10.2 Test backend Vulkan 0.5.17 (`debug.mobiinfer.force_backend=vulkan`)

- Le commutateur 0.5.17 est bien pris en compte : le moteur r?sout `backend=GPU_VULKAN desc=Vulkan GPU (Adreno (TM) 840)`, d?tecte `Vulkan0` (19223 MiB), avec `Active runtime backend: GPU_VULKAN`.
- **?chec de chargement** : le mod?le install? est le paquet **HTP tiled** (`qwen4-les-hexagon.gguf` = tronc seul 12,49 Gio sans tenseurs experts + dossier `experts-htp-tiled` 16,88 Gio, 40 fichiers layer_000..039.bin). Le runtime 0.5.17 refuse : `HTP tiled expert bundle cannot run on backend GPU_VULKAN; switch to standard un-tiled GGUF` (`?chec load rc=3`).
- Le harnais ne d?marre donc pas son endpoint `/health` en Vulkan (timeout) ; ce n'est pas un crash. Le test Vulkan est **bloqu? par le format de mod?le**, pas par le harnais ni par le backend. Pour benchmarker Vulkan/Q4_0 il faudrait t?l?charger le GGUF standard untiled Qwen4-35B-A3B Q4_0 contenant les experts (~20 Gio), non pr?sent sur le t?l?phone.
- Le backend Vulkan/Adreno Q4_0 reste donc **non mesur?** ; les symboles/kernels `mul_mm_adreno_q4_0_f32acc_*` sont bien pr?sents dans `libggml-vulkan.so` 0.5.17 (section 4).

### 10.3 ?tat t?l?phone apr?s test

- APK install?e : harnais + libs 0.5.17 (`app-debug-hx88-v0517libs.apk`, SHA-256 base.apk install? `012dd918843d63359a31d6989fc99ecd7a586dc1267e8f9b631362f7f506adc8`), processus arr?t?.
- `runtime.json` : `{"draft_n_max":3,"draft_p_min":0.70}` ; `debug_env.properties` absent ; `debug.mobiinfer.force_backend` supprim? (`resetprop --delete`), aucun `inference_backend.pref`.
- Preuves : `analysis/v0517_runtime_comparison.json`, `analysis/v0517_runtime_evidence.txt`, logs complets dans `I:\temps\hx88-phase0-v0517-backend-20270102\` et `I:\temps\hx88-phase0-v0517-20270102\`.

## 11. Preuves incluses dans hexora-beta

- `docs/165-v0517-runtime-comparison.json` : comparaison Phase 0 0.5.16.1/0.5.17 et resume backend.
- `docs/165-v0517-runtime-evidence.txt` : lignes de logs cles (NPU 0.5.17 et refus Vulkan tiled).
