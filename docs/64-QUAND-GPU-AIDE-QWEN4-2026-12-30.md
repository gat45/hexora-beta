# 64 - Quand et comment le GPU Adreno 840 peut aider Qwen4 Q4_0

Date : 2026-12-30 (14:38). Appareil CPH2747. Aucune modification du fork dans cette passe.

## 1. Constat direct sur HX47 actuel (control vs mix62, memes conditions)
Script `tools/check_gpu_opencl.py`, prompt P2 court (48 jetons), `p_min=0.65`,
`HEXORA_OPENCL=1`, `HEXORA_ALLOC_FNV=off`, 1 passage chacun :

| Mode | completion | TTFT ms | total ms | decode_tps_natif | end_to_end_tps |
|---|---:|---:|---:|---:|---:|
| `control` (HTP seul, OpenCL enumere) | 48 | 1455 | 4466 | **15,96** | 10,75 |
| `mix62` (GPU 2 experts, HTP 6, couche 0) | 48 | 1465 | 4746 | **14,64** | 10,11 |

`mix62` = **-8,3 %** de debit natif. Logs HX47 reels :
- `HX47 graph layer=0 policy=2 split=6+2 rows=2` (uniquement couche 0) ;
- `gpu_job_us` = 0,98-1,62 ms sur cache GPU hit (0 o pread), 3,94-6,23 ms sur miss
  (1,77-3,54 Mo pread) ; `wait_us` = 1,2-12 ms par etape ;
- cache 32 slots rempli (jusqu'a 26 slots utilises), mais seuls 2 experts de la
  couche 0 sur 8 sont traites par le GPU.

### Pourquoi le gain est impossible dans cette configuration
- Couverture actuelle : 1 couche / 40 x 2 experts / 8 = **0,625 %** du travail
  experts MoE. Gain theorique maximal meme avec un GPU infiniment rapide :
  `1/(1-0,00625)` = **+0,63 %**.
- Or chaque etape offload ajoute un join/merge et parfois une lecture UFS
  dupliquee vers le slab rpcmem, donc le cout depasse le gain maximal.
- `rows` limite a 1 ou 2 : avec DFlash2 (verify rows moyens 1,2-1,7, max 6),
  une partie des etapes n'est pas eligible (`reason=rows`).

## 2. Ce que montrent les campagnes historiques (deps/htp-npu-runtime, 2026-09-02)
Rapports locaux : `E:\hexora\deps\htp-npu-runtime\reports\`.

### Modele dense Qwen3.5-9B (MTP1, HTP0 vs GPUOpenCL)
| Config | tok/s | vs HTP pur |
|---|---:|---:|
| HTP0 pur | **11,26** | reference |
| HTP0 -> GPU 80/20 | 8,35 | -26 % |
| HTP0 -> GPU 50/50 | 6,11 | -46 % |
| GPUOpenCL seul | 4,92 | -56 % |
| GPU -> HTP 80/20 | 4,46 | -60 % |

Conclusion dense : HTP imbattable ; toute part GPU degrade, l'ordre HTP->GPU est
moins mauvais que GPU->HTP mais reste negatif.

### MoE ultra-sparse Marco-Nano 8B / 0,6B actifs Q4_0, 256 experts top-8
| Config | tok/s | vs HTP pur |
|---|---:|---:|
| HTP0 pur | 29,93 (30,26 / 29,61) | reference |
| GPUOpenCL -> HTP0, `-ts 0.8,0.2` | **42,09** (39,18 / 45,00) | **+40 %** |
| GPUOpenCL seul | 22,96 | -23 % |
| HTP0 -> GPUOpenCL (tous ratios) | 22,5-22,6 | -25 % |

Mecanisme mesure :
- HTP a un cout **fixe par op** : ARGSORT = 215,5 us/op (35,7 % du DSP, identique
  en pur et en mixte) ; le MoE est decoupe en micro-splits de 58 noeuds.
- OpenCL recoit un **mega-graphe** de 1416 noeuds (RMS_NORM + attention +
  SOFT_MAX + ARGSORT + MUL_MAT_ID + GLU) : 202 appels OpenCL contre 1010 HTP.
- Sur MoE sparse, le goulot est l'orchestration/le routing, pas le compute actif ;
  le mega-kernel GPU evite les frais fixes FastRPC.
- **L'ordre des devices compte** : GPU en premier gagne, HTP en premier perd.

## 3. Application a Qwen4 35B-A3B Q4_0
Qwen4 est un MoE sparse (35B total, ~3B actifs, 256 experts top-8, 40 couches) :
profil conceptuellement proche de Marco-Nano, donc **le GPU peut aider**, mais
pas par le chemin HX47 actuel.

### Conditions ou le GPU aide (mesurees historiquement)
1. Modele MoE sparse / orchestration-bound (pas dense compute-bound).
2. Offload d'un **grand graphe contigu** (plusieurs couches / MoE entier) vers
   OpenCL, pas 2 experts d'une seule couche.
3. **GPU declare en premier** dans le scheduler (`GPUOpenCL,HTP0`, ratio ~80/20).
4. Poids accessibles au GPU sans recopie UFS supplementaire (sinon la bande
   passante partagee et les lectures dupliquees annulent le gain).
5. Assez de VRAM GPU : Adreno 840 ~7,5 Go au total (~6,5 Go libres) ; Qwen4
   Q4_0 fait 13,4 Go dense + experts tuiles -> offload partiel/chunk obligatoire.

### Conditions ou il ne peut pas aider
- Dense / compute-bound (cas Qwen3.5-9B : -26 a -63 %).
- Offload minuscule (cas HX47 actuel : borne +0,63 %, mesure -8,3 %).
- HTP en premier dans l'ordre du scheduler (-25 % meme sur Marco-Nano).
- Ajout de lectures UFS ou de synchronisations par token.

## 4. Chemins concrets pour rendre le GPU utile sur Qwen4
1. **Voie scheduler OpenCL (la plus prometteuse, deja validee partiellement)** :
   - `MUL_MAT_ID` Q4_0 valide sur Adreno 840 : 112/112 tests (`docs/31`),
     `MUL_MAT` Q4_0 122/122 ; layout tuile HTP 32x32 (576 o) lu directement par
     OpenCL teste en hote (HX44, `docs/40`) ;
   - enregistrer `libhx39-opencl.so`/OpenCL comme backend du scheduler dans `:qwen`
     (aujourd'hui HX39 fait seulement `enumerate`, Backend count reste 2) ;
   - commencer par assigner un sous-ensemble de couches MoE a `GPUOpenCL` en
     premier + HTP pour le reste, mesurer decode/prefill et la RAM DMA/ION.
2. **Voie HX47 etendue (si on garde le split explicite)** :
   - retirer la limite `layer==0` et traiter les 40 couches ;
   - accepter `rows` 1..6 (verify DFlash2) et batcher les rows dans le kernel ;
   - supprimer les pread dupliques en lisant directement les chunks HTP residentes
     via DMA-BUF importe (HX44/HX45) ou en partageant le cache ;
   - budget memoire : 1 slot = 1,77 Mo ; 32 slots = 56,6 Mo par couche, soit
     2,26 Go pour 40 couches -> cache global plus petit ou fenetre partagee.
3. **Prefill** : le kernel HX45 actuel (`hx_dot`) traite un work-item par ligne de
   sortie et relit les poids pour chaque row ; inefficace des que rows > 2.
   Pour le prefill il faut un GEMM Q4_0 tuile (layout HX44) et mesurer GPU vs HTP
   par nombre de rows.
4. **Microbenchmark prealable indispensable** : temps OpenCL par expert
   Q4_0 (gate/up/down) vs temps HTP par expert, a rows 1/2/4/8 et avec/sans
   lecture UFS ; sans ce chiffre, on ne sait pas si le GPU peut tenir la charge
   des 2/8 experts sur 40 couches (borne theorique ~+33 % si totalement masque).

## 5. Verdict operationnel
- Garder **HTP seul + DFlash2** comme configuration par defaut ; ne pas activer
  `mix62` (mesure -8,3 %, coherent avec la borne +0,6 %).
- GPU utile seulement si on deplace une part significative du MoE (plusieurs
  couches ou mega-graphe OpenCL, GPU en premier) sans UFS supplementaire.
- Priorite suivante : brancher le backend OpenCL dans le scheduler sur un
  sous-ensemble de couches, mesurer puis etendre ; en parallele mesurer le
  temps/expert GPU vs HTP.

## 6. Artefacts
- `artifacts/gpu_opencl_check_control_20261230.json`
- `artifacts/gpu_opencl_check_mix62_20261230.json`
- `artifacts/gpu_opencl_check_20261230.json` (shadow)
- `artifacts/gpu_matrix_20261230.json` (matrice complete 8 runs, ci-dessous)
- rapports de reference : `E:\hexora\deps\htp-npu-runtime\reports\RAPPORT_MOE_PLACEMENT_REVERSEMENT_20260902.md`,
  `RAPPORT_CAMPAGNE_RATIOS_NPU_GPU_20260902.md`, `RAPPORT_PROFIL_MIXTE_MOE_GPU_HTP_20260902.md`

## 7. Matrice complete GPU/HTP (8/8 runs termines, aucun kill externe)
Script `tools/gpu_matrix_test.py` : ordre ABBA sur 2 repetitions
(`control, restricted, shadow, mix62, mix62, shadow, restricted, control`),
prompt P2 64 jetons, `p_min=0.65`, PID neuf par run.

- `control` : HTP seul, optimisations natives.
- `restricted` : HTP seul + memes variables que les modes HX45
  (`GLOBAL_POOL=0`, `CHUNK_POOL_SHARE_SLOTS=0`, `GLOBAL_SPARE_SLOTS=0`,
  `MATMUL_SPLIT=0`, `DSP_SLOT_MAP_STAGE2=0`, `DECODE_SPLIT_OVERLAP=0`,
  `SHARED_PF_DEC_POOL=0`, `LOOKAHEAD_PREFETCH=0`, `PREFETCH_REFRESH=0`).
- `shadow` : `HEXORA_OPENCL=1`, `HEXORA_HX45=shadow` (+ restrictions).
- `mix62` : `HEXORA_OPENCL=1`, `HEXORA_HX45=mix62` (+ restrictions).

| Mode | runs | decode_tps_natif | moyenne | total_ms moyen | callbacks/joins |
|---|---|---:|---:|---:|---|
| control | 16,45 / 16,48 | | **16,47** | 5361,5 | 0 |
| restricted | 15,99 / 16,45 | | **16,22** | 5417,5 | 0 |
| shadow | 14,26 / 15,07 | | **14,67** | 5890,5 | 34-35 shadow rows |
| mix62 | 15,12 / 14,59 | | **14,86** | 5782,0 | 34-36 joins |

Lecture :
- Desactiver les optimisations HTP coute ~**1,5 %** (16,47 -> 16,22) : ce
  n'est donc pas la cause principale.
- `shadow` (GPU calcule en plus, sans remplacer HTP) coute **-9,6 %** vs
  `restricted` (16,22 -> 14,67), ~+473 ms sur 64 jetons pour 17 callbacks
  (~28 ms/callback aller-retour OpenCL + verification CPU) : **le cout de
  synchronisation GPU par etape est enorme**.
- `mix62` ne recupere presque rien vs `shadow` (+0,19 tok/s, +1,3 %) alors qu'il
  remplace 2 experts sur 8 de la couche 0 : le gain maximal theorique de cette
  substitution est ~0,6 %, noye dans le cout de join/sync (~8-16 ms/etape).
- Bilan : **le GPU n'aide pas parce que (1) il ne couvre que 0,625 % du MoE,
  (2) chaque etape GPU coute 10-28 ms de synchronisation/merge, (3) les modes
  GPU desactivent en plus shared_pf/pools/stage2/overlap (~1,5 %)**. Pour aider,
  il faut un seul mega-graphe OpenCL GPU-first (comme Marco-Nano, +40 %) ou
  amortir la synchro sur des dizaines de couches, pas un callback/join par step.

Note : un `llama-server` orphelin (PID 17128, `fork-0515`, port 18080) laisse
par le bench coupe precedemment monopolisait ~10 Go de RAM ; il a ete arrete
proprement par `kill -TERM` (pas un test actif) avant la matrice.
