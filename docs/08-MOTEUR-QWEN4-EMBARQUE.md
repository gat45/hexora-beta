# Moteur Qwen4 embarqué dans Hexora Harness — 27/12/2026

## Résultat

Le moteur d’inférence cloné de MobiInfer tourne maintenant **dans le processus de notre app**
`com.hexora.harness` (pas dans l’app clone), sur le **Hexagon NPU v81 (HTP0)**, avec le modèle
Qwen4 déplacé dans nos données :

- modèle : `/data/user/0/com.hexora.harness/files/models/qwen4-35b-a3b-q40`
- API locale OpenAI-compatible : `http://127.0.0.1:8080/v1` (démarrée par notre app)
- backend Hexora : fournisseur `qwen4` → `http://127.0.0.1:8080/v1`, `stream: true`
- UI : onglet Moteurs & IA → `qwen4` **actif**, `modèle qwen4-les-hexagon.gguf`

## Problèmes rencontrés et solutions

1. **Modèle inaccessible au processus app (UID 10454)** : `/sdcard/HexoraModels` créé par root
   appartient à `media_rw` (mode 770), refusé par FUSE/scoped storage même après `chmod`.
   → Déplacé dans les données internes de l’app (`files/models`) ; `HEXORA_MODELS_DIR` passé au
   backend Node et racine `/data/user/0/com.hexora.harness/files/models` ajoutée à `shared-models`.
2. **Bibliothèques natives manquantes** : 19 `.so` du moteur MobiInfer copiés du clone APK vers
   `android-app/app/src/main/jniLibs/arm64-v8a/` : `libmobiinfer.so`, `libllama*.so`,
   `libggml*.so` (dont `libggml-hexagon.so` et `libggml-htp-v81.so`), `libmtmd.so`, `libomni.so`,
   `libomp.so`, `libkleidiai.so`, `libggml-cpu-v86.so`.
3. **JNI `com.mobiinfer.demo.LlamaEngine`** : ajout du wrapper Kotlin
   `android-app/app/src/main/java/com/mobiinfer/demo/LlamaEngine.kt` avec les signatures natives
   exactes (`init`, `load`, `loadMmproj`, `prepare`, `startLocalApiWithHostNative`,
   `setElasticResizeEnabledNative`, `setImageTokenLimitsNative`, `setResidualProjectionNative`,
   `setMinicpmvVersionNative`, callback `onPrefillProgressFromNative(IIIJ)V`…), préchargement
   `libggml-cpu-v86.so` puis `libmobiinfer.so`.
4. **Backend HTP non chargé (fallback CPU)** : `ggml-hex: failed to load libcdsprpc.so` →
   ajout dans `AndroidManifest.xml` de
   `<uses-native-library android:name="libcdsprpc.so" android:required="false" />`.
   Le backend devient `NPU_HEXAGON (Hexagon NPU (v81))`.
5. **`libggml-htp-v81.so` strippée par AGP** : `dynsym` 337 → 162 symboles, HTP inutilisable →
   `packaging.jniLibs.keepDebugSymbols` pour tous les `.so` du moteur (`libmobiinfer`, `libggml*`,
   `libllama*`, `libmtmd`, `libomni`, `libomp`, `libkleidiai`, `libnode`) ; la lib extraite retrouve
   sa taille/ses symboles d’origine (1 646 824 octets).
6. **Paramètres moteur** (alignés sur `model_prefs.xml` du clone + budget élastique réel) :
   `elasticResize=true`, `memoryBudgetMb=12600` (budget effectif 16 Go : 15 846 Mo − réserve
   max(3072, total/5) arrondi), `contextSize=16384`, température 0.6, `enableThinking=false`,
   `residualProjection` désactivée, mmproj Q8 chargé (`loadMmproj`), draft DFlash2 auto-détecté.
7. **Requêtes non-streaming bloquées / worker tué** : `POST /v1/chat/completions` avec
   `stream:false` ne répond pas et finit en `Inference worker stopped; reload the model`
   (worker fail). En **streaming SSE (`stream:true`)** tout fonctionne.
   → `backend/src/providers.mjs` : `qwen4.stream = true`.
8. **Téléversement / statut** : `QwenEngineHost.kt` charge le moteur au démarrage de
   `BridgeService` (thread dédié, ~7 s load/prepare sur appareil), expose `GET /qwen/status`
   (état + backend + infos système) et s’arrête dans `onDestroy`.

## Preuves sur CPH2747

- `/qwen/status` : `prêt (port 8080) — backend=NPU_HEXAGON desc=Hexagon NPU (v81)`.
- `/v1/models` : `qwen4-les-hexagon.gguf`, `n_ctx 16384`, `capabilities: completion, multimodal`.
- Requête streaming directe : réponse `OK` en 3,27 s (2 tokens, prompt 30 tokens).
- Chat via le backend Hexora (`/api/sessions/<id>/messages`, fournisseur `qwen4`) :
  événements `text: OK` puis `done: OK` en 17,8 s (prefill froid), sans crash LMK.
- `/api/engines` : `qwen4 True — modèle qwen4-les-hexagon.gguf`.
- Intégrité des fichiers vérifiée : dense GGUF SHA-256 `944068e3…` (attendu), manifest experts
  `47746d3d…`, layer_000 `c946d462…`, mmproj Q8 `9fefdcf7…`, draft DFlash2 `ba43e1c6…`.

## Points restants / limites

- Le moteur consomme ~6–7 Go de RAM (MemAvailable ~1 Go après chargement) ; risque de LMK si
  beaucoup d’autres apps sont ouvertes. Le serveur Node tourne toujours en root séparé.
- Vision réelle dans notre app (image via UI/API) pas encore re-testée après embarquement
  (mmproj chargé, à valider avec une petite image).
- Pas encore de bouton Démarrer/Arrêter/Recharger le moteur dans l’UI (démarrage automatique ;
  état visible via Moteurs & IA et `/qwen/status`).
- Les `.so` du moteur (~19 Mo) restent uniquement dans l’APK local (non poussés sur GitHub,
  dépôt `hexora-oem` = code Kotlin seulement).
- Si l’app est tuée par LMK, le backend Node root peut rester orphelin jusqu’au prochain
  démarrage (nettoyé par `pkill` dans `ensureBackend`).
- Reste de l’audit : Gmail OAuth réel, extraction traduction OEM, re-test photo, wake lock/
  notification de téléchargement, `android_ui` WebView, découpage/tests.
