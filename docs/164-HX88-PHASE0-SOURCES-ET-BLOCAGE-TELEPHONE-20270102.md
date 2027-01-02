# 164 — HX88 Phase 0 : sources officielles, configuration record et blocage téléphone

Date 2027-01-02. Aucun test device dans cette passe : **le CPH2747 n'est plus détecté par `adb devices`** (déconnecté/éteint côté USB ; aucun périphérique Android/OnePlus présent dans le gestionnaire Windows). Aucun redémarrage adb ni modification forcée effectués. Téléphone hors ligne ; ne pas conclure d'un résultat device tant qu'il n'est pas reconnecté.

## 1. Preuves sources collectées (local, sans téléphone)

### APK officielle v0.5.7 récupérée

- Release GitHub vérifiée : https://github.com/IPADS-SAI/Mobiinfer-Android/releases/tag/v0.5.7
- Fichier local : `I:\temps\MobiInfer-Android-v0.5.7.apk` (53 530 907 o)
- SHA-256 : `a9c0b3bf401fee56b6d4213066e733efed7b8e55132206372afb8385c24d3583` — identique à `SHA256SUMS` officiel.
- Package : `com.mobiinfer.demo`, versionName `0.5.7`, versionCode 25.
- Libs HTP v81 présentes : `libggml-hexagon.so` 1 447 224 o ; `libggml-htp-v81.so` 1 439 400 o ; `libmobiinfer.so` 3 306 280 o.

### Différence importante : l'APK « officielle » utilisée jusqu'ici n'est pas l'app officielle MobiInfer

- `E:\temp\opencode\hexora-current-official.apk` : package **`com.hexora.harness`**, versionName `1.0`, 131 252 732 o. Elle embarque les libs moteur officielles 0.5.16.1 mais le **harnais Hexora** (logs `HX34 warmup`, budget mémoire `10000` Mo), pas l'application officielle MobiInfer ni ses réglages par défaut.
- Les mesures « officielle 16,3 tok/s » sont donc des mesures **harnais Hexora + libs officielles 0.5.16.1 + `runtime.json` forcé `draft_n_max=3, draft_p_min=0.70`**, pas les défauts de l'app officielle.

### Défauts de l'app officielle v0.5.7 (source tag `v0.5.7`)

- `ModelPrefsStore.kt` : `DEFAULT_MEMORY_BUDGET_MB = 10200` (harnais Hexora : 10 000).
- `minicpm47_moe_config.h` :
  - Qwen4 DFlash2 : `n_max=5` sur Q2_K, `n_max=3` sur Q3_K/Q4_K/Q4_0 ;
  - mais `default_adaptive_draft_enabled` = vrai pour Qwen4 DFlash2 non-Q2_K → démarre à **n_base=5**, plafond **n_max_cap=6**, p_min auto **0,30** (cache_slots ≤ 140), extension p_min 0,25 ;
  - DDTree désactivé par défaut (`default_spec_ddtree_enabled = false`) ; activable via `runtime.json` `spec_ddtree`.
- `tools/server/run-android-qwen4-server.sh` (CLI, défauts) : `SPEC_DRAFT_N_MAX=5`, `GGML_HEXAGON_MOE_HMX_PIPELINE=1`, `GGML_HEXAGON_GRAPH_CACHE_ENTRIES=256`, `LLAMA_MOE_LOOKAHEAD_PREFETCH=1`, `LLAMA_MOE_PREFETCH_REFRESH=1`, `LLAMA_MOE_IO_THREADS=8`, `LLAMA_MOE_LOOKAHEAD_PREFETCH_DEPTH=4`, `LLAMA_MOE_WINDOW_MAX_ROWS` adapté au draft, `GGML_HEXAGON_OPPOLL=1`, etc.
- README v0.5.7 : record Q4_0 = `W=96`, `O_DIRECT=1`, 0 SSR, 38,6 tok/s « interactive spec » / 35,8 « greedy spec », sur 16 Go v81.
- README v0.5.16.1 conserve ces chiffres comme référence historique.

### Conséquence méthodologique

Nos benchmarks « officielle » ne testaient ni le budget 10200, ni le draft adaptatif 5→6/p_min 0,30, ni les défauts CLI/env de l'app officielle. Le `runtime.json=3/0.70` forcé par le harnais Hexora peut sous-estimer fortement les prompts structurés/code où l'adaptatif 5→6 accepte davantage de tokens par cycle. La mesure `adaptive {}` prévue dans `test_phase0_bench.py` n'a pas pu s'exécuter (téléphone hors ligne).

## 2. Script Phase 0 prêt (à lancer au retour du téléphone)

- `I:\temps\test_phase0_bench.py` : installe l'APK, applique 3 modes (`base3`, `adaptive {}`, `n7`), 3 familles de prompts (~512 tokens de contexte : structuré tableau Markdown, code Python commenté, prose), 128 jetons, chat T=0 seed 42 ; enregistre `prompt_tokens`, `predicted_ms`, `draft_n`, `draft_n_accepted`, débit, hash contenu, lignes logcat de config (window/draft).
- Échec actuel : `ADB shell failed (rc=4294967295)` car `adb devices` ne liste plus le CPH2747.
- À compléter après reconnexion :
  - tester l'APK officielle v0.5.7 (`com.mobiinfer.demo`) avec les mêmes poids (nécessite de rendre accessibles les fichiers modèles au package officiel ou de copier/lier le bundle avec root) ;
  - comparer harnais Hexora + libs 0.5.16.1 avec `runtime.json={}` (adaptatif) vs `3/0.70` sur prompts structurés/code/prose ;
  - vérifier W effectif (76 vs 96) et budget mémoire 10200 vs 10000.

## 3. État

- Téléphone : **hors ligne** (`adb devices` vide). Dernière action device : restauration APK officielle après tests de bridage ; aucun processus de test en cours.
- Aucune conclusion de performance supplémentaire dans cette passe.
- Prochaine action : rebrancher/rallumer le CPH2747, confirmer `adb devices`, puis lancer `test_phase0_bench.py` et l'APK v0.5.7.
