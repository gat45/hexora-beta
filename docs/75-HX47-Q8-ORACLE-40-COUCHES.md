# 75 — HX47 oracle Q8 / SwiGLU 40 couches — CPH2747 — 2026-12-30

## 1. Branches et commits testés

- Fork `gat45/Mobiinfer-Fix` :
  - base `f8012f893f9995a5a18c7c4c907c66f7cfac4157` (`exp/hx47-swiglu40-d9965c5a`), qui contient
    le correctif Q8 OpenCL et l'oracle étendu (ULP, nrel, HX47S, capture TOP8) ;
  - branche d'audit `exp/hx47-swiglu40-audit-20261230`, commit
    `a009d239` (gate préfill/rows, `/completion`, HX47_CACHE_SLOTS 2..320, trace
    fichier générique). Ce commit est décrit localement (le SHA exact dépend du
    worktree) ; il est poussé sur le fork.
  - URL comparaison : https://github.com/gat45/Mobiinfer-Fix/compare/e3adcb74...f8012f89
- Harnais `gat45/hexora-oem` :
  - branche `fix/bugs-harnais-20261230` (commit courant) ;
  - skills OpenCode intégrés depuis `a09c9e033640ab28c9d5f557bcacf689784652e0`
    (branche `exp/hx47-swiglu40-0eaccea5`, 13 skills + `AGENTS.md`).

## 2. Modification d'infrastructure nécessaire à la mesure

La branche `exp/hx47-swiglu40-d9965c5a` ne contenait pas la route `/completion`
du serveur Android embarqué (`moe_runtime.cpp` n'enregistre que `/health`,
`/v1/models`, `/v1/status`, `/v1/chat/completions`), ni la trace fichier, ni
les slots 80/160 dans le CMake. Le commit d'audit `a009d239` ajoute :

- `POST /completion` (route legacy de `server-context`) pour obtenir
  `response.tokens` avec `return_tokens=true` et `timings` ;
- `HEXORA_HX47_TRACE_FILE` : duplication fichier de tous les logs `HX47*` et
  `step-error` (le quota propriétaire Oplus `LOG_FLOWCTRL ... OVER PROC
  QUOTA(300) DROPPED` supprimait des lignes HX47S en rafale) ;
- `HX47_CACHE_SLOTS` accepté dans [2, 320] (32/80/160).

Le fichier d'oracle principal reste la capture native `HEXORA_HX47_TOP8`
(format `HX47T1`/`BEGIN`/`HX47P`/`HX47S`/`HX47O`/`ROUTE`/`END`), écrite par
`RouteTrace` (création exclusive, chemin absolu neuf par essai).

## 3. Build et déploiement

```text
cmake -G Ninja -S Android-App/MobiInfer-Android/app/src/main/cpp \
  -B Android-App/MobiInfer-Android/app/.cxx/Release/k2f2o5x4/arm64-v8a \
  ... -DHEXAGON_SDK_ROOT=D:/oneplus/6.6.0.0 -DGGML_HEXAGON=ON \
  -DHEXORA_HX45=ON -DHEXORA_HX47=ON -DHX47_CACHE_SLOTS=32
ninja -C <build> -j 8 mobiinfer
```

Libs copiées dans `hexora-harness/android-app/app/src/main/jniLibs/arm64-v8a`
(stripées) puis APK debug installé sur CPH2747 (`3B15BK0067A00000`).
SHA256 des libs déployées (`I:\hexora\reverse-mobiinfer-0.5.15\analysis\p0_swiglu40_32`) :

- `libllama.so` : `04389fe22aeb6250c01d856e35d87202a4dcdca9e99269083d689d13d6789d52`
- `libmobiinfer.so` : `78295981b38b388a2a89bf9f97b2ce0a45bbb0e84e44d9897b4a94dca7b4afc8`
- `libllama-common.so` : `a4c470b7c4c94eb53bda61cb3da6733ddbab995c868597de5be47fa57031b6b0`
- `libomni.so` : `307f68f70dfea2373012a7762fcd6132b321d1d2204a6d67379e582b77a37c05`
- `libmtmd.so` : `8d99cdc77ff3d903ae73675844e0d058c6eea248d06db41924fc2f9e42b99254`

Tests hôte exécutés sous WSL (g++ C++17) :
- `python3 tests/test_hx47_q8.py` : OK (arithmétique Q8 par blocs de 32) ;
- `python3 tests/test_hx47_swiglu40.py` (via unittest discover) : OK ;
- `test_hx47_compare.py`, `test_hx47_replay.py`, `test_hx47_resident.py`,
  `test_hx47_sizes.py` : OK.

## 4. Matrice physique Q8 / STAGES

Processus `:qwen` neuf par essai, `HEXORA_OPENCL=1`, `HEXORA_HX45=serial62`,
`HEXORA_HX47_BENCH` selon essai, `HEXORA_HX47_CACHE=multi`,
`GGML_HEXAGON_PROFILE=1`, DFlash2 actif, restrictions MoE habituelles
(pool 0, share 0, spare 0, matmul_split 0, stage2 0, overlap 0, shared pf 0,
lookahead 0, prefetch refresh 0, ALLOC_FNV off), `runtime.json
{"prefetch":0,"cache_slots":132}` temporaire (créé puis supprimé).

Requête réelle : `POST http://127.0.0.1:8080/completion` avec clé interne,
`prompt="Compte de 1 a 20 en francais, separes par des virgules."`,
`n_predict=32`, `temperature=0`, `seed=42`, `stream=false`,
`return_tokens=true`, `cache_prompt=false`.

| Essai | Mode | Q8 | STAGES | tokens | HX47P | HX47S | HX47O | draft_rollback | tok/s natif | ms |
|---|---|---:|---:|---|---:|---:|---:|---:|---:|---:|
| A | HTP 8+0 (`htp`) | 0 | 0 | 32 | 400 | 0 | 0 | 5 | 14,445 | 2215,3 |
| B | oracle | 0 | 1 | 32 | 400 | 3800 | 760 | 4 | 1,414 | 22633,1 |
| C | oracle | 1 | 1 | 32 | 400 | 3800 | 760 | 4 | 1,365 | 23445,6 |
| D | oracle | 0 | 0 | 32 | 400 | 0 | 760 | 5 | 1,452 | 22043,9 |
| E | oracle | 1 | 0 | 32 | 400 | 0 | 760 | 5 | 1,322 | 24211,6 |

- Couverture : 10 epochs (9 × `rows=2` + 1 × `rows=1`), 40 couches par epoch,
  400 HX47P, 760 HX47O, 3800 HX47S (B/C), 0 `step-error`.
- Les 32 IDs `tokens` sont **identiques** dans les 5 essais :
  `[271, 354, 11, 24739, 11, 53367, 11, 94821, 11, 178687, 11, 4590, 11,
  33190, 11, 206991, 11, 183044, 11, 184853, 11, 53934, 11, 23800, 2891, 11,
  4118, 537, 11, 893, 824, 2891]`.
- Les variables `HEXORA_HX47_Q8/STAGES/BENCH/CACHE/TOP8/TRACE_FILE` sont
  effectivement transmises (vérifié dans `debug env` de logcat).

## 5. Oracle étapes (`hx47_swiglu40.py`) — B vs C

Analyseur : `python3 tools/hx47_swiglu40.py <capture.hxt>` ; sortie complète
dans `artifacts/hx47_q8_20261230/analysis_B_oracle_q8off_stages.json` et
`analysis_C_oracle_q8on_stages.json` (JSON UTF-8).

### Première divergence
- **B (Q8=0)** : `gate`, epoch 3, layer 0, row 0, rank 0, index 0,
  ref `0.535866857`, GPU `0.536002994` (écart `1,36e-4`), `unequal=4096`
  (tout le vecteur du rang 0), `rel_l2=0,005513827`, `nrel=0,0049141`
  (`ulp=1 972 239 616` avec l'encodage ULP global).
- **C (Q8=1)** : `gate` et `up` sont **bit-à-bit identiques** au premier
  enregistrement ; première divergence à `silu_probe`, même localisation,
  ref `0.338052034`, GPU `0.338051826`, écart `7,45e-7`, **34 ULP**,
  `unequal=3985`, `rel_l2=1,044e-6`, `nrel=4,326e-7`.

### Agrégats par étape (max sur 760 enregistrements de 40 couches × 2 lignes)

| Étape | B Q8=0 unequal | B max_abs | B nrel | C Q8=1 unequal | C max_abs | C nrel |
|---|---:|---:|---:|---:|---:|---:|
| gate | 3 112 936 | 0,039958 | 7,887e-3 | 3 655 (1 rec.) | 6,692e-4 | 3,160e-4 |
| up | 3 112 934 | 0,052461 | 9,397e-3 | 3 637 (1 rec.) | 6,470e-4 | 3,365e-4 |
| silu_probe | 3 112 825 | 0,031009 | 1,019e-2 | 3 032 642 (760 rec.) | 5,038e-4 | 2,665e-4 |
| swiglu | 3 112 955 | 0,209862 | 1,737e-2 | 3 045 301 | 5,800e-4 | 2,135e-4 |
| down | 12 451 805 | 0,116494 | 2,060e-2 | 427 242 | 2,140e-3 | 1,460e-3 |

Conclusion numérique : l'alignement Q8 supprime la divergence dominante
Gate/Up (facteur ~850 sur `max_abs`, ~25 sur `nrel`) et fait apparaître la
divergence résiduelle attendue : **approximation SiLU/SwiGLU HVX vs `exp()`
OpenCL**, puis propagation dans Down. Gate/Up Q8=1 ne divergent que dans
1 enregistrement sur 760 (3655/3637 valeurs) — à examiner séparément (cas
limite d'arrondi Q8/scale).

## 6. Oracle final HX47O

| Essai | Q8 | STAGES | lignes | lignes divergentes | valeurs différentes | max_abs | rel_l2 max |
|---|---:|---:|---:|---:|---:|---:|---:|
| B | 0 | 1 | 760 | 760 | 12 451 805 | 0,116494 | 1,4927 % |
| C | 1 | 1 | 760 | 188 | 427 242 | 0,002140 | 0,2757 % |
| D | 0 | 0 | 760 | 760 | 12 451 818 | 0,123729 | 1,5400 % |
| E | 1 | 0 | 760 | 170 | 381 229 | 0,007733 | 0,2474 % |

- Q8=1 réduit les valeurs divergentes d'un facteur ~33 (STAGES=1) et ~33
  (STAGES=0) ; lignes divergentes 760 → 188/170 ; max_abs 0,117/0,124 →
  0,0021/0,0077 ; rel_l2 1,49/1,54 % → 0,276/0,247 %.
- **La parité stricte n'est pas encore atteinte** : 170–188 lignes / 760
  restent non bit-exactes. Q8=1 améliore, mais ne valide pas le chemin GPU en
  production.
- `STAGES=1` modifie légèrement les chiffres finaux (C vs E : max_abs
  0,00214 vs 0,00773, rel_l2 0,276 % vs 0,247 %) : la sonde SiLU
  indépendante change le graphe/la fusion, comme redouté ; un contrôle final
  sans instrumentation reste nécessaire.

## 7. Profiler HX47P (somme sur 10 epochs / 40 couches, 400 événements)

| Essai | window_us | wait_us | gpu_us | bytes | kernel_ns | hits | cross | evictions |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| A HTP | 174 979 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| B Q8=0 STAGES=1 | 265 430 | 18 658 102 | 18 819 531 | 8 075 870 208 | 2 635 370 000 | 1516 | 19 | 4532 |
| C Q8=1 STAGES=1 | 269 603 | 19 291 035 | 19 449 884 | 8 075 870 208 | 3 766 702 400 | 1516 | 19 | 4532 |
| D Q8=0 STAGES=0 | 245 091 | 18 555 370 | 18 695 184 | 8 123 645 952 | 2 646 170 200 | 1489 | 18 | 4559 |
| E Q8=1 STAGES=0 | 250 909 | 20 482 742 | 20 625 654 | 8 123 645 952 | 3 778 014 900 | 1489 | 18 | 4559 |

- Q8=1 ne change pas bytes/cache mais augmente `kernel_ns` de 2,64 s à 3,77 s
  (+43 %) : la quantification Q8 est recalculée pour chaque ligne de sortie
  (Gate/Up/Down), comme signalé. Le coût kernel reste ≪ attente join (~19 s)
  et lectures (~8,1 Go pour 32 tokens).
- `GGML_HEXAGON_PROFILE=1` : toujours aucun fichier de profilage exploitable
  produit dans le processus Android ; seuls les compteurs HX47P/S/O et la
  capture TOP8 sont disponibles. Les compteurs FARF/DSP n'arrivent pas via
  logcat (cohérent avec le guide MobiInfer).

## 8. Limites / benchmark

- **Pas de benchmark de performance 6 répétitions** dans cette étape. Les
  débits ci-dessus sont des essais uniques à froid avec oracle instrumenté
  (1,32–1,45 tok/s GPU/oracle vs 14,445 tok/s HTP), non comparables à la
  production. `artifacts/hx47_q8_benchmark.json` est marqué
  `partial_not_production_benchmark`.
- Les bras `resident`/`resident_oracle` dynamiques, les caches 80/160 et la
  validation logits/tokens après correction SiLU ne sont pas encore mesurés
  avec Q8=1 ; à faire après réduction de la divergence résiduelle.
- `mean_abs` et RMSE ne sont pas exposés par les marqueurs HX47S actuels ;
  les métriques disponibles sont `unequal`, `max_abs`, `rel_l2`, `ulp`,
  `nrel`, premier rang/index et valeurs ref/GPU.
- Aucun fichier sauvegarde/GGUF modifié ; réglages temporaires supprimés après
  campagne.

## 9. Prochaines étapes prioritaires

1. Corriger/aligner l'approximation SiLU (HVX vs OpenCL) et vérifier les
   quelques divergences Gate/Up Q8=1 (1 enregistrement chacune).
2. Rejouer B/C/D/E puis un contrôle STAGES=0 final jusqu'à oracle bit-exact.
3. Optimiser la quantification Q8 (prequantification partagée Gate/Up/Down,
   pas d'allocation par expert) et mesurer le gain kernel.
4. Seulement après parité : tester `resident`/`resident_oracle` 32/80/160 et
   lancer la campagne 6 répétitions P1/P2 (HTP/GPU/serial/parallel),
   puis logits/tokens validés et profiler matériel.

## 10. Artefacts et URLs

- `artifacts/hx47_q8_off.json`, `artifacts/hx47_q8_on.json`,
  `artifacts/hx47_q8_first_divergence.json`, `artifacts/hx47_q8_profiler.json`,
  `artifacts/hx47_q8_benchmark.json`.
- Captures brutes + traces + `raw_matrix.json` :
  `artifacts/hx47_q8_20261230/`.
- Fork : https://github.com/gat45/Mobiinfer-Fix/tree/exp/hx47-swiglu40-audit-20261230
  (base https://github.com/gat45/Mobiinfer-Fix/commit/f8012f893f9995a5a18c7c4c907c66f7cfac4157).
- Harnais : https://github.com/gat45/hexora-oem/tree/fix/bugs-harnais-20261230
  (skills OpenCode : https://github.com/gat45/hexora-oem/commit/a09c9e033640ab28c9d5f557bcacf689784652e0).
