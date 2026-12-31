# 68 - P1 : test decisif 6 repetitions, P2 froid/repete sous charges Vulkan/CPU/memoire

Date : 2026-12-30. Appareil CPH2747 (SM8850, Adreno 840, 19 Go). Aucun code moteur
modifie. Test lance apres le resultat trompeur de docs/66 (1er P2 17,57 tok/s puis
2e P2 sous Vulkan 20,53 tok/s) pour departager cache/ordre, frequences, DFlash2 et
contention.

## 1. Protocole

- 4 conditions de charge, 6 sessions valides chacune (24 sessions valides, 26 tentees) :
  - `N` : HTP seul (A = P2 froid, B = P2 repete) ;
  - `V` : HTP + charge Vulkan officielle 0.5.16 (`test-backend-ops perf -b Vulkan0 -o MUL_MAT -p "type_a=q4_0,type_b=f32"` en boucle) (C = froid, D = repete) ;
  - `C` : HTP + charge CPU 4 threads (`hxload cpu 4`) (E = froid, E' = repete) ;
  - `M` : HTP + charge memoire `memcpy` 512 Mio (`hxload mem 512`) (F = froid, F' = repete).
- Chaque session : `am force-stop`, attente refroidissement jusqu'a <= 48 degC
  (temoins releves 44-47 degC), redemarrage app (~9-13 s), P2 froid (1re requete
  apres demarrage), puis P2 repete identique, charge maintenue pendant les deux.
- Prompt P2 : "Compte de 1 a 30 en francais, separes par des virgules.", 64 jetons.
  `debug.mobiinfer.draft_p_min` vide (defaut Harness 0.65), pas de
  `debug_env.properties`; DFlash2 actif.
- Ordres alternes : reps 0/2/4 `N,V,C,M`; reps 1/3/5 `M,C,V,N`.
- Releves : `/qwen/complete`, `/qwen/telemetry` avant/apres chaque requete
  (`moe_stats`), `runtime.log` par requete, echantillonnage sysfs toutes ~0,2 s
  (DDR, GPU, CPU, temperatures, RAM). Script : `tools/p1_decisive_test.py`; outil de
  charge/sampler : `I:\hexora\reverse-mobiinfer-0.5.15\analysis\p1_load_tools\`.
- 2 tentatives sur 26 ont echoue en ~200 ms (`ok:false`, sans detail) : session 8
  (`N`, rep 2) et session 14 (`V`, rep 3). Elles ont ete remplacees par 2 sessions
  supplementaires (indices 24 et 25) ; les 24 sessions valides sont comptees ci-dessous.
  Aucun processus externe n'a ete tue ; les charges sortent par fichier sentinelle.

## 2. Debit et timing (moyenne +/- ecart-type, 6 sessions)

| Config | Description | Debit natif tok/s | vs reference | TTFT ms | Total ms | step ms | Accept DFlash2 | jetons/passe |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| A | HTP seul, P2 froid | 17,37 +/- 0,24 | ref. | 1457 | 5143 | 118,8 | 0,64 | 2,08 |
| B | HTP seul, P2 repete | 26,74 +/- 1,68 | +54,0 % vs A | 802 | 3204 | 77,3 | 0,64 | 2,06 |
| C | HTP + Vulkan, froid | 15,29 +/- 0,48 | -11,9 % vs A | 1640 | 5827 | 134,1 | 0,63 | 2,06 |
| D | HTP + Vulkan, repete | 23,11 +/- 0,81 | -13,6 % vs B | 1062 | 3835 | 89,2 | 0,64 | 2,06 |
| E | HTP + CPU 4 threads, froid | 17,20 +/- 0,83 | -1,0 % vs A | 1554 | 5284 | 120,0 | 0,63 | 2,06 |
| E' | HTP + CPU 4 threads, repete | 25,28 +/- 1,03 | -5,4 % vs B | 960 | 3495 | 82,0 | 0,64 | 2,08 |
| F | HTP + memoire 512 Mio, froid | 13,34 +/- 0,89 | -23,2 % vs A | 1808 | 6626 | 155,0 | 0,63 | 2,06 |
| F' | HTP + memoire 512 Mio, repete | 19,82 +/- 1,08 | -25,9 % vs B | 1110 | 4348 | 103,9 | 0,64 | 2,06 |

Debit visible et bout en bout suivent : N froid 17,10 / 12,45 tok/s ; N repete
26,33 / 20,03 ; V froid 15,06 / 10,99 ; V repete 22,75 / 16,73 ; memoire repete
19,52 / 14,75.

## 3. DFlash2, cache experts, lectures UFS (delta par requete)

| Config | pread UFS MiB | expert_demand_miss | miss | wait expert ms | accept | steps | avg_verify_rows |
|---|---:|---:|---:|---:|---:|---:|---:|
| N froid | 1895 +/- 58 | 4203 +/- 47 | 1123 +/- 34 | 1941 +/- 79 | 0,64 | 30,8 | 1,63 |
| N repete | 147 +/- 100 | 3345 +/- 62 | 87 +/- 59 | 571 +/- 72 | 0,64 | 31,0 | 1,61 |
| V froid | 2002 +/- 19 | 4305 +/- 28 | 1186 +/- 12 | 2085 +/- 78 | 0,63 | 31,0 | 1,63 |
| V repete | 145 +/- 59 | 2206 +/- 1217 | 86 +/- 35 | 771 +/- 91 | 0,64 | 31,0 | 1,61 |
| C froid | 1944 +/- 39 | 4247 +/- 51 | 1152 +/- 23 | 2020 +/- 59 | 0,63 | 31,0 | 1,65 |
| C repete | 145 +/- 72 | 2965 +/- 896 | 86 +/- 43 | 686 +/- 126 | 0,64 | 30,8 | 1,62 |
| M froid | 2013 +/- 35 | 4317 +/- 36 | 1193 +/- 21 | 2196 +/- 195 | 0,63 | 31,0 | 1,63 |
| M repete | 135 +/- 59 | 3337 +/- 35 | 80 +/- 35 | 755 +/- 58 | 0,64 | 31,0 | 1,61 |

- Le passage froid -> repete divise les lectures expertes par ~13 (1895 -> 147 MiB)
  et l'attente expert par ~3,4 (1941 -> 571 ms) : c'est l'explication du +54 % de debit.
- Sous Vulkan, ni l'acceptation DFlash2 (0,64), ni les jetons par passe (2,06), ni
  les lectures expertes chaudes (145 vs 147 MiB) ne changent. Le ralentissement est
  dans le temps par pas : 77,3 -> 89,2 ms (+15,4 %) en chaud, 118,8 -> 134,1 ms
  (+12,9 %) en froid.
- Sous charge memoire, le pas chaud passe a 103,9 ms (+34,4 %) malgre des lectures
  expertes identiques (~135 MiB) : contention memoire/SoC.

## 4. Frequences, temperatures, RAM

| Config | DDR MHz | GPU MHz | GPU >=500 MHz | CPU0/4 MHz | CPU6/7 MHz | temp GPU | temp zone DDR | temp zone CPU | RAM dispo MiB |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| A N froid | 2800 | 194 | 0 % | 1706 / 1706 | 994 / 994 | 60,2 | 60,9 | 62,0 | 1269 |
| B N repete | 2269 | 195 | 0 % | 1967 / 1967 | 940 / 940 | 64,1 | 64,9 | 66,5 | 1309 |
| C V froid | 2770 | 790 | 63 % | 1959 / 1959 | 1276 / 1276 | 87,5 | 85,0 | 78,4 | 1273 |
| D V repete | 2501 | 697 | 66 % | 2031 / 2031 | 1203 / 1204 | 99,3 | 96,8 | 90,0 | 1350 |
| E C froid | 3084 | 175 | 0 % | 2044 / 2044 | 1826 / 1826 | 64,2 | 65,2 | 67,8 | 1344 |
| E' C repete | 2754 | 172 | 0 % | 2029 / 2029 | 1799 / 1799 | 69,6 | 70,9 | 74,2 | 1309 |
| F M froid | 3245 | 168 | 0 % | 2077 / 2077 | 1746 / 1750 | 69,6 | 71,2 | 73,8 | 1305 |
| F' M repete | 3642 | 168 | 0 % | 2109 / 2109 | 1713 / 1718 | 75,3 | 77,1 | 80,0 | 1269 |

- `gpu_busy_percentage` seul est trompeur : ~13-19 % meme sans charge Vulkan (UI,
  GPU a 160-222 MHz). Le seuil `gpuclk >= 500 MHz` distingue la charge de calcul :
  0 % hors V, 63-66 % dans les fenetres V. Le processus de charge couvre 100 % de la
  fenetre de requete, mais la boucle `test-backend-ops` redemarre entre invocations
  (init/relaunch), d'ou ~1/3 d'echantillons a basse frequence : le chevauchement
  GPU/HTP est donc reel mais partiel (pas 100 % du temps en calcul GPU).
- Frequence DDR : pas d'augmentation sous Vulkan (2770 MHz en V froid contre 2800 en
  N froid ; 2501 contre 2269 en chaud). La charge memoire pousse la DDR a 3245-3642
  MHz et ralentit pourtant le HTP de 23-26 % : la contention memoire nuit.
- Frequence HTP/CDSP : non accessible en lecture sur CPH2747 (pas de noeud devfreq
  HTP, debugfs non monte, pas de `clk_summary`). Impossible de verifier une baisse de
  frequence HTP. La temperature SoC/GPU monte a 87-99 degC en V (contre 60-64 en N) :
  un throttling thermique du HTP n'est donc pas exclu.
- RAM disponible stable pendant les requetes (1269-1350 MiB), pas de fuite visible.

## 5. Verdict sur les 4 hypotheses

1. **Reutilisation du cache / ordre des essais** : confirmee pour le gain initial
   +16,9 % (P2 froid -> P2 chaud, +54 % en moyenne). Le gain n'etait pas du au GPU.
2. **Hausse de frequence DDR sous charge GPU** : non observee ; la DDR n'est pas plus
   haute en V qu'en N, et une charge memoire qui monte la DDR ralentit le HTP.
3. **Frequences CPU/interconnexion ou thermique** : charge CPU 4 threads = -1 % a froid
   / -5,4 % a chaud seulement ; charge Vulkan = -11,9 % / -13,6 % avec GPU a 0,70-0,79
   GHz et 87-99 degC. Effet specifique GPU/memoire et/ou thermique, pas simple charge CPU.
   Frequence HTP non mesurable.
4. **Acceptation DFlash2** : non, identique (0,63-0,64 ; 31 pas ; ~2,06 jetons/passe).

Conclusion : dans le harnais actuel, une charge Vulkan generique **ne produit aucun
gain sur le HTP** ; elle le ralentit d'environ 12-14 % en froid comme en chaud, et
la charge memoire temoin le ralentit de 23-26 %. L'observation 17,57 -> 20,53 tok/s
etait un artefact d'echauffement/cache entre la 1re et la 2e requete. Il ne faut pas
modifier HX47 sur la base de ce gain. Confiance : elevee (~0,9) sur "la charge Vulkan
generique n'aide pas le HTP dans ce protocole" ; moyenne sur la part exacte
contention memoire vs thermique (pas de frequence HTP ni de trace materielle).

## 6. Limites

- Charge Vulkan = bench MUL_MAT Q4_0 officiel, pas Omni/vision ; latence Omni non
  mesurable dans le harnais.
- Chevauchement GPU effectif partiel (~63-66 % des echantillons >=500 MHz) du au
  redemarrage de `test-backend-ops` entre invocations.
- Pas de frequence HTP/CDSP ; pas de compteur energetique.
- 2 tentatives `ok:false` remplacees ; pas de benchmark modele dense complet
  (toujours pas de petit GGUF dense local) ; le point P1 "libggml-vulkan seul sur
  modele dense" reste partiel (perf op-level seulement).

## 7. Artefacts

- `artifacts/p1_decisive_abba6_20261230.json` (sessions, deltas, logs, resume)
- `artifacts/p1_decisive_freq_20261230.csv` (echantillons 0,2 s)
- `tools/p1_decisive_test.py`
- `I:\hexora\reverse-mobiinfer-0.5.15\analysis\p1_load_tools\hxload.c`, `p1_sampler.sh`
