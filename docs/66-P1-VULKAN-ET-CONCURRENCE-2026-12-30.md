# 66 - P1 : Vulkan officiel sur CPH2747 et test decisif HTP vs charge Vulkan

Date : 2026-12-30. Appareil CPH2747 (Adreno 840, SM8850). Aucun fichier de code
moteur modifie dans cette passe.

## 1. Validation Vulkan officielle 0.5.16 sur CPH2747
Source : `I:\hexora\Mobiinfer-Android` tag `v0.5.16` extrait dans
`I:\hexora\reverse-mobiinfer-0.5.15\src-0516` et compile en ARM64 Android
(`GGML_VULKAN=ON`, `test-backend-ops`).

Resultats reels sur Adreno 840 :
- `RMS_NORM` : **21/21 OK** (`artifacts/p1_vulkan_rms_norm_0516.txt`)
- `MUL_MAT` Q4_K/F32 : **32/32 OK** (`artifacts/p1_vulkan_mul_mat_q4k_0516.txt`)
- `MUL_MAT_ID` Q4_0/F32 : **73/73 OK** (`artifacts/p1_vulkan_mul_mat_id_q40_0516.txt`)
- Perf Q4_0 (`m=4096,k=14336`) : n=1 **239 GFLOPS** (491 us/run), n=512
  **2,30 TFLOPS** (26,13 ms/run) (`artifacts/p1_vulkan_perf_q40_0516.txt`).
- Le build precedent depuis `E:\hexora\engine` (source 11/12) echouait sur
  MUL_MAT Q4_K multi-lignes (ERR ~1,4) ; la source officielle 0.5.16 passe
  tous les tests. Utiliser 0.5.16 comme reference.

## 2. Test decisif : la charge Vulkan aide-t-elle le HTP ?
### Premier test (trompeur)
P2 64 jetons, app fraiche puis 2e requete pendant une boucle Vulkan
`test-backend-ops perf MUL_MAT q4_0` :
- 1er P2 (froid, HTP seul) : decode_natif **17,57 tok/s**, total 5204 ms ;
- 2e P2 (chaud, charge Vulkan) : **20,53 tok/s**, total 4022 ms (+16,9 %).

### Test ABBA en etat chaud (meme processus, meme prompt P2)
Warmup (1er P2) : 17,64 tok/s. Puis 8 requetes ABBA :
- N = HTP seul, V = HTP + charge Vulkan concurrente.

| idx | mode | TTFT ms | total ms | decode natif | bout en bout |
|---:|---|---:|---:|---:|---:|
| 0 | N | 828 | 3369 | 25,19 | 19,00 |
| 1 | V | 846 | 3775 | 21,85 | 16,95 |
| 2 | V | 861 | 3800 | 21,76 | 16,84 |
| 3 | N | 938 | 3294 | 27,17 | 19,43 |
| 4 | N | 849 | 3172 | 27,56 | 20,18 |
| 5 | V | 894 | 3813 | 21,93 | 16,78 |
| 6 | V | 1044 | 3998 | 21,67 | 16,01 |
| 7 | N | 1159 | 3758 | 24,62 | 17,03 |

Moyennes : **N = 26,14 tok/s**, **V = 21,80 tok/s** → la charge Vulkan
**ralentit le HTP de 16,6 %** en etat chaud. Le gain initial de +16,9 % etait
donc du a **l'echauffement/cache entre la 1ere et la 2e requete P2**, pas au
GPU. Artefact : `artifacts/p1_vulkan_warm_abba_20261230.json`.
Confirmation etendue : test decisif 6 repetitions x 4 charges dans docs/68
(artefacts `p1_decisive_*`).

Limite : la charge Vulkan etait un bench MUL_MAT Q4_0 (pas Omni/vision) ;
frequences DDR/GPU/HTP, acceptation DFlash2 par requete, UFS et latence Omni
non mesurees ici. Aucune conclusion sur un eventuel effet indirect de
frequence n'est possible sans ces mesures.

## 3. Options disque / conflits GPU (verification code)
- O_DIRECT HTP : `LLAMA_MOE_O_DIRECT` (defaut on) reste actif ; confirme par
  logcat `[moe-ssd] O_DIRECT: on` sur CPH2747 (docs 63).
- HX45/HX47 (`hx45_serial`) desactivent : `LLAMA_MOE_SHARED_PF_DEC_POOL`,
  `LLAMA_MOE_GLOBAL_POOL`, `LLAMA_MOE_CHUNK_POOL_SHARE_SLOTS`,
  `LLAMA_MOE_GLOBAL_SPARE_SLOTS`, `LLAMA_MOE_MATMUL_SPLIT`,
  `LLAMA_MOE_DSP_SLOT_MAP_STAGE2`, `LLAMA_MOE_DECODE_SPLIT_OVERLAP`,
  prefetch et refresh (`moe_runtime.cpp:1789-1805, 2004-2007`).
- `hx47_launch` exige en plus `!prefetch_slots`, `!lookahead.enabled`,
  `!shared_decode_active`, `!pf_shared_routes_active`, `!global_slots`,
  `!chunk_pool_share_slots`, `dec_tiled.stride==R`, `dec_bindings==3`.
- HX47 ouvre son fichier expert avec `open(..., O_RDONLY|O_CLOEXEC|O_NOFOLLOW)`
  (`src/hx45.cpp` Device::init) : ses `read_record()` utilisent un **pread
  bufferise sans O_DIRECT**, et dupliquent les lectures des 2 experts de la
  couche 0 vers son slab rpcmem. Le HTP garde O_DIRECT mais le GPU ajoute des
  lectures bufferisees et un cache separe (54 Mio).
- Conclusion : activer HX47 ne conserve pas le chemin disque optimise unique ;
  un cache GPU partage/zero-copy est necessaire (cf. docs 64/65, hexqwen/MNN).
