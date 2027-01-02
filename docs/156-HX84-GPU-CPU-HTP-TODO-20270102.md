# 156 — HX84 : GPU/CPU/HTP, contrat DMA-BUF et mesures OPPOLL CPH2747

Date 2027-01-02. Branches dédiées : `codex/hx84-gpu-cpu-htp-20270102` (Hexora-Beta et Mobiinfer-Fix).

## 1. Analyse croisée `hexora-npu-gpu` / `Mobiinfer-Fix`

- `hexora-npu-gpu` est un moteur Rust CPU/NPU (HTP, tiled Q4_0) sans backend GPU actif ; aucun partage OpenCL/DMA-BUF n'y est implémenté aujourd'hui. Le TODO y est complété pour la piste GPU sans duplication RAM.
- `Mobiinfer-Fix` possède le chemin GPU le plus concret : OpenCL Adreno HX45/HX47, imports DMA-BUF des buffers HTP (`src/hx45.cpp`), et la politique d'attente HTP `GGML_HEXAGON_OPPOLL` (0=blocage, 1=spin, 2=auto) avec `flush_pending`/`dspqueue_read_noblock`.
- Défaut corrigé : dans l'import DMA-BUF non mis en cache (HX47/HX59), le fd dupliqué était fermé immédiatement après `clCreateBufferWithProperties`, alors que le `cl_mem` importé vit encore. Le fd est désormais détenu par `hx_dma::FdLease` et fermé seulement après `clReleaseMemObject`.
- Les modes OPPOLL 0/1/2 sont désormais sélectionnables par `debug.mobiinfer.htp_poll` (avant : seulement 0/1, `2` forcé à `1`), avec log de la valeur effective.

## 2. Preuves et tests

| Test | Résultat |
|---|---|
| `tests/test-hx84-dma-fd.cpp` (UBSan) | PASS `HX84_DMA_FD_OK` |
| `tests/test-hx82-reclaim.cpp` (UBSan) | PASS |
| `tests/test-oppoll-hint.cpp` | PASS |
| Build natif `libllama.so` + `libmobiinfer.so` | OK |
| APK testée | `I:\temps\app-debug-hx84-oppoll.apk` |

Commit moteur : https://github.com/gat45/Mobiinfer-Fix/commit/40810d697e9ce5b05cc08c2b9af5d3ca4aabe55e

## 3. Mesure réelle OPPOLL sur CPH2747

Protocole : K3 / p_min=0.70 / W=76, 10 prompts, 128 jetons, T=0, seed=42, `cache_prompt=false`, même APK, redémarrage entre modes. Logcat confirme `HTP response wait: blocking|poll|auto (GGML_HEXAGON_OPPOLL=...)`.

| Mode | Médiane validée tok/s | Cœurs CPU qwen moyens | CPU qwen s | Mur décode s | Temp zone0 avant→après |
|---:|---:|---:|---:|---:|---|
| 0 bloquant | 13,872 | 0,883 | 88,13 | 99,85 | 58,5 → 64,0 °C |
| 1 poll | 14,369 | 0,921 | 86,90 | 94,33 | 60,1 → 67,1 °C |
| 2 auto | 14,023 | 0,830 | 80,50 | 97,04 | 61,6 → 69,4 °C |

Hashes des tokens identiques dans les 3 modes (10/10 prompts). Une seule passe par mode : classement indicatif, à confirmer en A/B/B/A. Le mode 2 réduit le CPU qwen (~10 % vs 1) avec ~2,4 % de débit en moins sur cette passe ; le mode 1 reste le plus rapide mesuré ici.

## 4. TODO / recommandations

- [ ] OPPOLL 0/1/2 en A/B/B/A (10 prompts, profiler OFF, hashes tokens, températures) avant de choisir le défaut.
- [ ] Simpleperf comparatif OPPOLL=1 vs 2 : vérifier la baisse `flush_pending`/`dspqueue_read_noblock` et le temps DSP.
- [ ] GPU : déporter uniquement préparation tensorielle, déquantification/repacking et calculs d'experts résidents indépendants, sans dupliquer poids/KV.
- [ ] Mesurer le coût complet GPU : DMA-BUF, fences, DDR partagée avec HTP, thermique.
- [ ] Tester 100 cycles load/unload : stabilité des fd DMA-BUF et des `cl_mem`.
- [ ] Ne pas supprimer les synchronisations HTP nécessaires à la validité numérique ; ne pas ajouter de spin CPU.
- [ ] Intégrer la même règle de propriété fd pour tout futur import externe (Vulkan/OpenCL) dans `hexora-npu-gpu`.

## 5. Artefacts locaux

- Résumé OPPOLL : `tools/hx84/oppoll_summary.json`
- Résultats par mode : `tools/hx84/oppoll_{0,1,2}.json`
- Script : `tools/hx84/test_oppoll_phone.py`
