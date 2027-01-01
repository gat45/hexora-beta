# 118 — HX56 : DFlash2 sur GPUOpenCL, build et test sur CPH2747

Date : 2026-01-01. Statut : **validé en build fork expérimental**. Le brouillon DFlash2 est
réellement chargé et exécuté sur `GPUOpenCL` (Adreno 840) tandis que la cible Qwen4 reste sur
HTP0. Résultat mesuré sur trois prompts : **tokens identiques au HTP dans chaque campagne,
mais débit plus bas de 17 à 28 %**. Aucun changement pour les libs officielles 0.5.16.1.

## 1. Ce qui manquait dans les libs officielles

- `libmobiinfer.so` officielle 0.5.16.1 charge Qwen4 et DFlash2 sur HTP0/HTP1 ; elle ne contient
  ni `HEXORA_HX56_GPU_DRAFT` ni `GPUOpenCL` et n'embarque pas `libggml-opencl.so`.
- `debug.mobiinfer.force_backend=vulkan` échoue au chargement du bundle tiled Qwen4 :
  `HTP tiled expert bundle cannot run on backend GPU_VULKAN` (rc=3). Le backend Vulkan officiel
  n'est pas une solution pour le MoE Qwen4.
- Le branchement HX56 existe dans le fork `Mobiinfer-Fix`, commit `bac00852` :

```cpp
if (android_env_tribool("HEXORA_HX56_GPU_DRAFT") == 1) {
    auto * gpu = ggml_backend_dev_by_name("GPUOpenCL");
    if (!gpu || ggml_backend_dev_type(gpu) != GGML_BACKEND_DEVICE_TYPE_GPU)
        throw std::runtime_error("HX56 needs a registered GGML OpenCL GPU");
    p.speculative.draft.devices = {gpu, nullptr};
    LOGi("HX56 requested draft=%s target=HTP0", ggml_backend_dev_name(gpu));
}
```

## 2. Build fork qui fonctionne sur cette machine

Conditions trouvées dans l'environnement : SDK Hexagon `D:\oneplus\6.6.0.0`, outils
`HEXAGON_Tools\19.0.07`, en-têtes et stub OpenCL `D:\oneplus\opencl_sdk`, NDK 27.0.12077973,
CMake/Ninja du SDK Android. Les binaires Hexagon du SDK sont des ELF Linux : la compilation des
skels HTP n'est pas possible nativement sous Windows (elle n'a pas été tentée ici, WSL non
touché).

Build testé (cache `Mobiinfer-Fix-hx59/.tmp/b` du fork réutilisé, puis reconfiguré) :

```powershell
$repo = 'I:\hexora\Mobiinfer-Fix-hx59'
Set-Location $repo
git checkout --detach bac00852
$env:HEXAGON_SDK_ROOT  = 'D:\oneplus\6.6.0.0'
$env:HEXAGON_TOOLS_ROOT = 'D:\oneplus\6.6.0.0\tools\HEXAGON_Tools\19.0.07'
& 'C:\Users\videl\AppData\Local\Android\Sdk\cmake\4.1.2\bin\cmake.exe' `
  -S "$repo\Android-App\MobiInfer-Android\app\src\main\cpp" -B "$repo\.tmp\b" `
  -DGGML_OPENCL=ON `
  -DOpenCL_INCLUDE_DIR='D:/oneplus/opencl_sdk/include' `
  -DOpenCL_LIBRARY='D:/oneplus/opencl_sdk/lib/libOpenCL.so'
& 'C:\Users\videl\AppData\Local\Android\Sdk\cmake\4.1.2\bin\cmake.exe' `
  --build "$repo\.tmp\b" --target mobiinfer ggml-opencl -j 4
```

Options effectives dans le cache : `GGML_OPENCL=ON`, `GGML_OPENCL_EMBED_KERNELS=ON`,
`GGML_OPENCL_USE_ADRENO_KERNELS=ON`, `GGML_OPENCL_TARGET_VERSION=300`, `GGML_HEXAGON=ON`,
`ANDROID_ABI=arm64-v8a`, `ANDROID_PLATFORM=android-24`, `CMAKE_BUILD_TYPE=Release`.

La configuration complète depuis un dossier vide n'a pas été rejouée ; il faut conserver la
toolchain Android du fork (`android.toolchain.cmake`, générateur Ninja) si le cache est recréé.

### Assemblage APK : trois pièges

1. **Copier les bibliothèques fork** dans `android-app/app/src/main/jniLibs/arm64-v8a` :
   `libmobiinfer.so`, `libggml.so`, `libggml-base.so`, `libggml-cpu.so`, `libggml-opencl.so`,
   `libggml-hexagon.so`, `libllama.so`, `libllama-common.so`, `libmtmd.so`, `libomni.so`
   (construits dans `.tmp/b` et `.tmp/b/bin`, strippés). Les autres libs non fork
   (`libomp.so`, `libkleidiai.so`, `libc++_shared.so`, libs HTP des autres archs) restent.
2. **Ne pas embarquer `libOpenCL.so`** (ni `libcutils.so`, `libbase.so`, `libc++.so`). Avec le
   loader Qualcomm copié dans l'APK, le moteur voyait le backend mais échouait :
   `ggml_opencl: platform IDs not available` puis `HX56 needs a registered GGML OpenCL GPU`.
   En laissant Android charger `/vendor/lib64/libOpenCL.so` via le manifest
   (`<uses-native-library android:name="libOpenCL.so"/>`), on obtient :
   `selected platform: QUALCOMM Snapdragon(TM)`, `device: Adreno(TM) 840`.
3. **Skel HTP v81 compatible** : le host fork `bac00852` négocie l'ABI 8. Le skel officiel
   0.5.16.1 (ABI 9) échoue avec `host/skel wire ABI mismatch: host=8 skel=9`. Un skel ABI 8
   d'un autre arbre (`.tmp/htp-wsl`, sha256 `6d58d592…`, 1 646 824 o) chargeait puis lâchait
   `MoE expert id is out of range`. Le skel qui fonctionne fait **1 646 856 o**, sha256
   `b46ff4520f657fc56e71aba29add6dd9388ac2be0de20e4f6d59fc8281dc4f26` (copie présente dans
   `I:\hexora\hexora-hx54\android-app\app\src\main\jniLibs\arm64-v8a\libggml-htp-v81.so`,
   identique dans hx55-a) : `host/skel wire ABI negotiated: abi=8`.

Puis `.\gradlew.bat :app:assembleDebug` et installation de l'APK. Les `jniLibs` sont ignorés
par git : l'APK de test est archivé hors dépôt dans
`E:\temp\opencode\df-gpu-test\app-debug-dflash-gpu.apk` (132 082 704 o), avec les libs et leurs
sha256 dans `E:\temp\opencode\df-gpu-test\libs-working\`.

## 3. Ce que montrent les logs (preuve GPU)

`E:\temp\opencode\df-gpu-test\logcat-gpu-boot.txt`, au démarrage avec
`HEXORA_HX56_GPU_DRAFT=1` :

```text
HX56 requested draft=GPUOpenCL target=HTP0
llama_prepare_model_devices: using device HTP0 (Hexagon) (unknown id) - 4096 MiB free
llama_prepare_model_devices: using device GPUOpenCL (QUALCOMM Adreno(TM) 840) (unknown id) - 6532 MiB free
HX39 initial cache=76 lookahead=1 depth=8 refresh=1 opencl=off routed=0
MoE runtime: draft = .../Qwen4-35B-A3B-Dflash2-Q4_0.gguf (n_max=3 p_min=0.70 ddtree=0 rows=4 temp=1.30 top_k=4)
load_tensors: offloaded 6/6 layers to GPU
load_tensors:       OpenCL model buffer size =   234.13 MiB
load_tensors:          CPU model buffer size =    68.52 MiB
ggml-hex: HTP0 host/skel wire ABI negotiated: abi=8
MoE runtime: local OpenAI API listening on http://127.0.0.1:8080/v1
```

En mode HTP seul, le même modèle brouillon apparaît en `HTP0 model buffer size = 236.32 MiB`
et aucun `OpenCL model buffer` n'est alloué : le chargement OpenCL de 234 MiB est bien celui
du brouillon.

## 4. Résultats A/B sur CPH2747

Configuration : Qwen4-35B-A3B Q4_0 + DFlash2 Q4_0, `runtime.json` = `draft_n_max=3`,
`draft_p_min=0.70`, contexte 16 384, `temperature=0`, `max_tokens=96`, 3 prompts, 2 répétitions
par mode, un redémarrage entre GPU et HTP. Détail dans
`E:\temp\opencode\df-gpu-test\ab-results.json`.

| Prompt | Mode | tok/s (2 essais) | brouillon accepté | étapes | tokens vs HTP |
|---|---|---:|---:|---:|---|
| numbers (1→30) | GPUOpenCL | 23,84 ; 25,15 (méd. 24,50) | 60/60 | 20 | identiques |
| numbers | HTP0 | 33,16 ; 35,19 (méd. 34,18) | 60/60 | 20 | référence |
| sky (3 phrases) | GPUOpenCL | 11,53 ; 12,14 (méd. 11,84) | 44/75 | 51 | identiques |
| sky | HTP0 | 15,21 ; 15,87 (méd. 15,54) | 44/75 | 51 | référence |
| calc (17×23+19) | GPUOpenCL | 15,21 ; 15,29 (méd. 15,25) | 63/74 | 32 | identiques |
| calc | HTP0 | 19,28 ; 20,16 (méd. 19,72) | 63/75 | 32 | référence |

- Écart de débit GPU/HTP : **-28,3 %, -23,8 %, -22,7 %** (médianes). Le bras GPU est plus
  lent malgré un brouillon correctement exécuté sur Adreno.
- Mémoire observée après les runs : RSS processus Qwen ~294 Mo (GPU) vs ~308 Mo (HTP),
  `MemAvailable` ~1,54 Go vs ~1,49 Go (mesure grossière, bruit thermique non contrôlé).
- Un test de fumée avec `tools/hx56/test_dflash_gpu.py --reps 1` a retrouvé le même ordre
  (GPU 24,70 / 11,87 / 16,45 tok/s ; HTP 31,22 / 14,47 / 19,90 ; tokens identiques dans la
  campagne).
- **Limite de déterminisme** : les tokens GPU et HTP sont identiques appariés dans chaque
  campagne (6/6 et 3/3), mais la réponse `calc` a changé entre deux campagnes indépendantes
  (sha `e2e0521a…` puis `727618c4…`, même calcul correct, mise en forme différente). Ne pas
  conclure à un déterminisme inter-redémarrage sans campagne dédiée.

Interprétation : le brouillon DFlash2 ne représente qu'une petite fraction du pas
(quelques ms sur ~70 ms dans les mesures HX54). Le chemin OpenCL ajoute ici plus de coût
(synchronisations/soumissions par pas, contention LPDDR avec HTP) qu'il n'en retire ; HX56
n'est donc pas un gain de débit dans cet état, même s'il prouve que le placement GPU fonctionne.

## 5. Comment tester

### Test de fumée automatisé

```powershell
python -B -X utf8 tools\hx56\test_dflash_gpu.py `
  --adb C:\Android\adb.exe --serial 3B15BK0067A00000 `
  --out E:\temp\opencode\hx56-smoke
```

Le script :

1. lit `files/debug_env.properties` et `runtime.json` (dans
   `files/models/qwen4-35b-a3b-q40/models/`) ;
2. lance le mode GPU (`HEXORA_HX56_GPU_DRAFT=1`) puis HTP (variable retirée), avec un
   redémarrage complet et une requête d'échauffement à chaque mode ;
3. envoie les trois prompts, collecte tokens, `timings` (`tok_s`, `draft_n`,
   `draft_n_accepted`, `draft_steps`…), les logs `minicpm-v` et les indices de preuve GPU/HTP
   dans `results.json` et `logcat-<mode>.txt` ;
4. restaure `debug_env.properties`, redémarre le moteur dans le mode d'origine et vérifie
   qu'il est sain (sauf `--keep-mode`).

Options utiles : `--reps N`, `--max-tokens N`, `--modes gpu` ou `--modes gpu,htp`,
`--keep-mode`.

### Vérification manuelle des logs

```powershell
adb -s 3B15BK0067A00000 logcat -d -s minicpm-v:* |
  Select-String -Pattern 'HX56 requested|using device|OpenCL model buffer|HTP0 model buffer|wire ABI|worker failed'
```

En mode GPU on doit lire `HX56 requested draft=GPUOpenCL target=HTP0`, `using device
GPUOpenCL`, `OpenCL model buffer size` et **pas** de `HTP0 model buffer size` pour le
brouillon. En mode HTP, `HX56 requested` disparaît et `HTP0 model buffer size` revient.

### Protocole complet (non exécuté ici)

Pour une conclusion HX56 publiable, reprendre le protocole de `docs/88` : processus neuf ou
redémarrages complets, ordre alterné A B B A, au moins 6 répétitions par prompt et 10 prompts,
arrêt immédiat au premier écart de tokens entre modes, relevé de l'acceptation (écart ≤ 2
points), des durées `predicted_ms`/`draft_step_ms_avg`, de la mémoire et de la température.
Comparer aussi un mode sans brouillon pour borner le gain maximal théorique.

## 6. Restauration de l'APK de référence

Les libs officielles 0.5.16.1 sont sauvegardées dans
`E:\temp\opencode\jniLibs-official-backup-20270101`. Après le test :

1. recopier ces 37 libs dans `android-app/app/src/main/jniLibs/arm64-v8a` (supprimer
   `libggml-opencl.so` et remettre la `libOpenCL.so` officielle si elle y était) ;
2. reconstruire l'APK et l'installer ;
3. retirer `HEXORA_HX56_GPU_DRAFT` de `files/debug_env.properties`, forcer l'arrêt et relancer ;
4. vérifier `GET /health` et les logs (`HTP0`, absence de `HX56 requested`).

Le build fork reste un banc d'essai isolé ; l'APK officielle ne contient toujours pas HX56.
