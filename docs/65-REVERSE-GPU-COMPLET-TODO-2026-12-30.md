# 65 - Reverse GPU MobiInfer 0.5.15 : infos manquantes + TODO

Date : 2026-12-30. Sources : `I:\hexora\Mobiinfer-Android` tag `v0.5.15`,
APK release extrait `I:\hexora\reverse-mobiinfer-0.5.15\extracted`, fork
`I:\hexora\Mobiinfer-Fix`, harnais `I:\hexora\hexora-harness`.
Aucun fichier de code modifie dans cette passe (lecture seule).

## 1. Reponses aux lignes "Non identifie" du tableau

| Fonction GPU | MobiInfer officiel 0.5.15 (preuve) | Hexora-OEM / fork |
|---|---|---|
| Backend GPU | **Vulkan uniquement** : `ggml` compile avec `-DGGML_VULKAN=ON` (`app/build.gradle.kts:260`), APK contient `libggml-vulkan.so` ; `ggml/src/ggml-opencl` non compile, pas de `libggml-opencl.so` | OpenCL optionnel via `libhx39-opencl.so` (Hexora seulement) |
| Detection Adreno | Via **ggml-vulkan** : `find_vulkan_gpu_device()` cherche `Vulkan0` ou un device GPU/IGPU (`jni_device_probe.cpp:241`) | HX39 enumere OpenCL `QUALCOMM Adreno(TM) 840` |
| OpenCL personnalise Q4_0 | **Non** : aucune option `GGML_OPENCL` dans le build Android, aucun symbole `clCreateContext`/`clEnqueueNDRangeKernel` dans `libmobiinfer.so`, `libllama.so`, `libstable-diffusion.so` ; seules occurrences OpenCL = option CMake amont OFF + code Intel OpenVINO non embarque | Oui : `src/hx45_kernel.inc` (`hx_dot` Q4_0 tiled 32x32), `src/hx45.cpp` |
| Calcul simultane GPU/NPU des experts | **Non sur Qwen4 MoE** : `is_moe = !experts.empty()` force `backend_code="hexagon"` (`moe_runtime.cpp:189-193`), exige `HTP0` (`:993-996`), `p.devices={htp0,htp1,nullptr}` (`:1431-1432`) ; JNI refuse un bundle MoE sur un autre backend (`llama_jni.cpp` "HTP tiled expert bundle cannot run on backend ...") | HX47 `serial62/mix62` : 6 experts HTP + 2 GPU (couche 0 seulement) |
| Cache GPU dedie | **Non sur le chemin MoE** : pas de cache d'experts GPU (pas de 32 slots / 54 Mio) ; seuls buffers de tenseurs Vulkan generiques pour dense/vision/Omni | HX47 cache 32 slots (`R=3*M`, 54 Mio) |
| Partage DMA-BUF | **Deux espaces separes** : rpcmem/DMA-BUF seulement cote Hexagon (`ggml_hexagon_rpcmem_block`, `ggml_backend_chunk_fd` dans `ggml-hexagon-buffer.cpp`/`procs.cpp`) ; Vulkan utilise `libvulkan.so` + ses allocations (NEEDED `libggml-vulkan.so -> libvulkan.so`). Aucun chemin de partage Vulkan<->HTP d'experts | HX45 importe des DMA-BUF dans OpenCL (`g_imports`), HX47 alloue un slab rpcmem separe et relit le GGUF par pread (pas de partage du chunk HTP) |
| Verification GPU Shadow | **Non** : aucune trace de shadow GPU dans le source/APK officiel (pas de `HX45`, pas de comparaison GPU/CPU) | HX45 `HEXORA_HX45=shadow` (layer 0, rows=1/2) |
| Repartition 6 NPU + 2 GPU | **Non** : tous les experts restent sur HTP0 | Oui, couche 0 uniquement (`hx47_launch layer!=0` rejete) |
| DFlash2 sur GPU | **Non** : le draft recoit `p.devices` = `{htp0,htp1}` ou `{htp1}` si `should_pin_draft_to_upper_htp(...)` (`moe_runtime.cpp:1508-1517`, `moe_config.h:940-946`) ; jamais Vulkan | Non : DFlash2 sur HTP ; HX47 ne s'applique pas au draft |
| Activation GPU automatique pour Q4_0 | **Non** : Qwen4 MoE exige HTP0 ; Qwen4 Q4_0 est legacy/retire et absent du catalogue `GPU_VULKAN` (test `ModelInfoDualRepoTest` : `findModelFor("qwen4-35b-a3b-q40", GPU_VULKAN) == null`) | Non : `HEXORA_OPENCL`/`HEXORA_HX45` doivent etre poses a la main |

## 2. Ou le Vulkan officiel est reellement utilise
1. **LLM dense** (`is_moe=false`) :
   - `resolve_runtime_backend` (`jni_device_probe.cpp:354`) : `force_backend`
     (`debug.mobiinfer.force_backend`) puis ordre HTP0 -> Vulkan0 -> CPU ;
   - `moe_runtime.cpp:356-390` : dense HTP ou dense Vulkan (`find_vulkan_gpu_device`),
     `p.devices={htp0}` ou `{vk0}`, vision `MTMD_BACKEND_DEVICE=HTP0` ou nom Vulkan ;
   - **garde memoire** (`jni_dense_lifecycle.cpp:116-155`) : si Vulkan absent ou si
     `file_size >= 50 %` du budget effectif (VRAM libre ou RAM), bascule en CPU
     mmap pur pour eviter l'epuisement KGSL DMA-BUF. Un gros modele ne va donc pas
     sur Vulkan.
2. **Vision** : en mode HTP, `vision_use_gpu` signifie **HTP0** (`MTMD_BACKEND_DEVICE=HTP0`,
   `moe_runtime.cpp:1448-1452`) ; en mode dense Vulkan, vision sur Vulkan.
3. **Omni / voix** (`minicpmo_jni.cpp:952-965`) : 35B LLM + ViT sur HTP0,
   **APM Whisper + Token2Wav DiT/encoder sur Adreno Vulkan0** (`token2wav_device="vulkan"`,
   `audio_use_gpu=true`, fallback CPU), TTS LLM + CausalHiFT sur 4 threads ARM.
4. **Imagegen** : `libimagegen.so`/`libstable-diffusion.so` sont un chemin separe
   (`image_jni.cpp`, NEEDED sans Vulkan ni OpenCL ; skels HTP image
   `libggml-htp-img-v*.so`) -> pas un usage de l'Adreno Vulkan.
5. **Sonde capacites Vulkan** (`capability_probe_jni.cpp:247`) : `probe_vulkan()`
   teste `RMS_NORM_F32_64` + `MUL_MAT_VEC_Q4_K_256` (pas Q4_0) et remonte
   `api/driver/vendor/device/extension_count`.

## 3. APIs / fichiers utiles cote officiel (liens)
- `https://github.com/IPADS-SAI/Mobiinfer-Android/blob/v0.5.15/Android-App/MobiInfer-Android/app/src/main/cpp/moe_runtime.cpp` (lignes 189-193, 356-390, 993-996, 1431-1432, 1508-1517)
- `.../jni_device_probe.cpp` (`find_vulkan_gpu_device`, `resolve_runtime_backend`, ~241-420)
- `.../jni_dense_lifecycle.cpp` (garde 50 % budget Vulkan, ~116-155)
- `.../capability_probe_jni.cpp` (`probe_vulkan`, ~247-310)
- `.../minicpmo_jni.cpp` (offload 3 voies, ~952-965)
- `Android-App/MobiInfer-Android/app/build.gradle.kts` (`-DGGML_VULKAN=ON`, ~260)
- `Android-App/MobiInfer-Android/app/src/main/java/com/mobiinfer/demo/model/definitions/Qwen4Legacy.kt` (Q4_0 retire)
- `.../model/definitions/Qwen4.kt` (defaut IQ2_NL_G16 + DFlashSpine)

## 4. TODO (ordre propose)

### P0 - Reverse / verite documentaire
- [x] Mettre a jour le tableau comparatif Hexora/OEM : officiel = **Vulkan**
      (pas OpenCL), Qwen4 MoE = **HTP0/HTP1 uniquement**, pas de split GPU,
      pas de cache GPU experts, pas de shadow, pas de DMA-BUF partage Vulkan/HTP.
- [x] Documenter explicitement les 3 usages Vulkan officiels (dense <50 % budget,
      vision dense Vulkan, APM/Token2Wav Omni) et l'absence d'imagegen Vulkan.
- [x] Verifier sur l'APK release les chaines/symbols et joindre les hashes :
      `libggml-vulkan.so` present, aucun `libggml-opencl.so`, aucun `clCreateContext`
      dans `libmobiinfer.so`/`libstable-diffusion.so` (deja verifie ici).
      Hashes APK 0.5.15 (`extracted/lib/arm64-v8a`) :
      - `libggml-vulkan.so` 51 392 296 o sha256 `2f669cac6cd4cf21ec2fe32e719e682dd1352e2360f084916eb8289aec319f1e` (vkCreateInstance=vrai, clCreateContext=faux)
      - `libggml-hexagon.so` 1 696 176 o sha256 `593a0b254a868110fc282b1b0cb15beae324866e7c4ba3a416f5708db75cb772`
      - `libmobiinfer.so` 4 192 384 o sha256 `ee7785eea03996df12e1340b0fade695cec7ba2e0f0eee4f6b51e6883eb976ad` (clCreateContext=faux)
      - `libllama.so` 5 566 976 o sha256 `7d96902984f97944141313b39bb31bb083d3f10cc2b660e126ce797f1a59285d`
      - `libstable-diffusion.so` 41 937 632 o sha256 `d060c29c0fd41ecc23b3f413a79a3c228333eed72fce0dd33cbc3ae966746a6d` (clCreateContext=faux)
      - `libimagegen.so` 144 544 o sha256 `1210e0617ebdbd112ac06fdf3fd2c88a61ca47bdd19086aa243f2c2fad4db43e`
- [x] Mettre a jour les liens Hexora vers le commit qui contient les libs
      (le fork local est `1158fb89`, le push `gat45/Mobiinfer-Fix` a
      `feat/hx31-moe-telemetry`). Liens docs corriges vers `1158fb89` /
      branche `fix/bugs-harnais-20261230`.

### P0 - Harnais Hexora (GPU/outils)
- [x] Corriger le libelle UI/telemetrie "OpenCL/GPU" pour distinguer
      **Vulkan** (officiel) vs **OpenCL HX39** (Hexora) ; ne pas annoncer
      "GPU actif" quand seul `HX39` fait `enumerate`.
      Ajoute dans `/qwen/telemetry` un objet `gpu` :
      `label` (`HTP seul (Vulkan officiel non cable)`, `OpenCL HX39 enumere
      seulement...`, `OpenCL HX39 experimental (HX45=...)`),
      `official_mobiiinfer_vulkan_wired=false`, `hx39_opencl_enabled`,
      `opencl_compute_active`, `hx45_mode`.
      `/api/engines` ajoute ce label au detail Qwen4 (et le premier
      avertissement eventuel).
- [x] Ajouter un mode explicite de test **restricted HTP seul** (les variables
      de restriction HX45 sont deja reproduites dans `tools/gpu_matrix_test.py`) et
      garder `control` sans aucune variable `HEXORA_*`.
- [x] Documenter que `HEXORA_HX45=control` avec `HEXORA_OPENCL=1` declenche
      encore `vpref=0` au resize (`moe_runtime.cpp:2693-2702`) : ne pas l'utiliser
      comme controle "GPU inactif propre".
- [x] Ajouter au harnais un check qui refuse/alerte si `HEXORA_OPENCL=1` est
      pose sans `HEXORA_HX45` (ou hors mode explicite) et si `debug.mobiinfer.*`
      stale est present (`draft_p_min`, `cache_slots`, etc.).
      Implemente dans `QwenEngineHost.validateGpuDebugEnv()` :
      avertissements logcat `HexoraQwen: debug config ...` +
      `debug_env_warnings` et `stale_debug_props` dans `/qwen/telemetry`.
      Verifie sur CPH2747 (APK installe, moteur pret, warnings=[] / stale=[]).
      Test du chemin d'alerte (`HEXORA_OPENCL=1` sans `HX45`) :
      `artifacts/harness_warning_test_20261230.json` ->
      `debug_env_warnings=["HEXORA_OPENCL=1 sans HEXORA_HX45 : HX39 enumere OpenCL seulement, aucun calcul GPU"]`,
      `stale_debug_props=[]`, `debug_env.properties` supprime, app arretee.

### P0 - Decision architecture GPU
- [x] Garder Qwen4 MoE (Q4_0 actuel) sur **HTP seul + DFlash2** ; ne pas activer
      HX45 shadow/mix62/serial62 par defaut (mesure 8 runs : control 16,47 vs
      mix62 14,86 tok/s natif, -9,8 % ; shadow -10,9 % ; restrictions seules -1,5 %).
      Defaut inchange (env HEXORA_OPENCL/HX45 unset a chaque load) + label
      `HTP seul (Vulkan officiel non cable)` et avertissement si mode GPU experimental.
- [ ] Si objectif = gain MoE par GPU : prototyper la voie **mega-graphe OpenCL
      GPU-first** (cf. campagnes Marco-Nano +40 %) ou etendre HX47 (toutes couches,
      rows 1..6, sans pread duplique) ; precondition : microbench GPU/expert vs
      HTP/expert a rows 1/2/4/8 et sync par step amortie.
- [ ] Si objectif = parite fonctionnelle MobiInfer : brancher **Vulkan** pour
      dense/vision/Omni (les libs `libggml-vulkan.so` ne sont pas dans
      `android-app/app/src/main/jniLibs` du harnais) et garder HTP pour Qwen4.

### P1 - Mesures / validations
- [x] Reproduire la sonde officielle `probe_vulkan` (RMS_NORM + MUL_MAT Q4_K)
      sur CPH2747 pour connaitre l'etat reel du chemin Vulkan.
      Build source officielle v0.5.16 : RMS_NORM 21/21 OK, MUL_MAT Q4_K 32/32 OK,
      MUL_MAT_ID Q4_0 73/73 OK. Voir docs/66 + artefacts p1_vulkan_*.
- [ ] Mesurer `libggml-vulkan.so` seul sur un petit modele dense Q4_0/Q4_K pour
      obtenir un debit GPU de reference (aucun chiffre actuel). Partiel : perf
      op-level MUL_MAT Q4_0 mesuree (239 GFLOPS n=1, 2,30 TFLOPS n=512) mais
      pas de modele dense complet (aucun petit GGUF local).
- [ ] Mesurer une concurrence reelle Vulkan (Omni/vision) + HTP (Qwen4) :
      RAM, temperature, contention DDR/UFS, latence Omni. Partiel : test decisif
      6 repetitions x 4 charges (docs/68, artifacts/p1_decisive_*) -> Vulkan
      ralentit le HTP de 12-14 %, memoire de 23-26 %, CPU de 1-5 % ; DFlash2 et
      lectures expertes chaudes inchanges ; DDR/GPU/CPU/temperatures/RAM releves.
      Pas de test Omni/vision (latence Omni indisponible) ni frequence HTP.
- [x] Verifier que les optimisations disque (O_DIRECT, prefetch, chunk paging)
      restent actives quand un mode GPU est choisi ; documenter les conflits
      HX47 (`!prefetch_slots`, `!lookahead.enabled`, `st.global_slots` etc.).
      Voir docs/66 section 3 : HX47 desactive les pools/stage2/overlap/prefetch
      et utilise un pread bufferise sans O_DIRECT vers son slab rpcmem.

### P2 - Documentation / publication
- [ ] Completer le rapport reverse 0.5.15 avec ce tableau et les chemins exacts.
- [ ] Publier sur issue #11 les resultats de la matrice 8 runs et le constat
      "GPU inactif sur Qwen4 MoE officiel".
- [ ] Nettoyer/archiver les fichiers d'analyse temporaires (`moe_runtime_v0515.cpp`
      est dans `reverse-mobiinfer-0.5.15/analysis/`).
