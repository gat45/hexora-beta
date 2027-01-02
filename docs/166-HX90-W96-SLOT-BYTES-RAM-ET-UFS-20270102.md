# 166 — HX90 : slot_bytes 67,5 MiB, budget W96 et lectures UFS (2027-01-02)

Contexte : moteur officiel **0.5.17** dans le harnais Hexora (`com.hexora.harness`, libs 0.5.17), modèle Qwen4-35B-A3B Q4_0 HTP-tiled. Aucun ancien APK réinstallé. Moteur et Hexora laissés **en cours d'exécution** (NPU_HEXAGON, W76/W84, runtime 3/0.70).

## 1. Ligne `MoE memory plan` retrouvée dans les logs

Même plan dans l'ancien log HX65 (`E:\temp\opencode\hx65_full_startup_logcat.txt`) et dans la mesure 0.5.17 du jour (`I:\temps\hx90_w76_20270102\logcat_startup.txt` et `I:\temps\hx88-phase0-v0517-backend-20270102\log_npu_base3.txt`) :

```text
MoE memory plan: budget=10000MB ctx=16384 kv=q8_0/q8_0 dkv=f16/f16 kv_paged=1(256/2) kv_stream=0 extra_ctx=77.2MiB layers=40 n_expert=256 slot=67.5MiB dense=1.75GiB fixed=3.60GiB pool=5.54GiB est=9.13GiB dec_est=8.51GiB shared_pf=1 -> W=84 (cache=76 + prefetch=8) ubatch=512 batch=1024 banks=2
MoE runtime: chunk_paging auto-geometry: W=84 (cache=76 + prefetch=8) rows=4 K=4 chunk_slots=21 base=2
MoE runtime: expert configuration: cache=76 prefetch=8 io_threads=8 dynamic_window=1 baseless=0 chunk_paging=1
```

- `slot = 67.5 MiB = 70 778 880 octets`.
- Vérification matérielle : 40 couches × 452 984 832 B/couche ÷ 256 experts = 1 769 472 B/expert/couche ; × 40 couches = 70 778 880 B = 67,5 MiB.
- `radio W = cache_slots (76) + prefetch (8)`. Le fichier `runtime.json` ne demande que 3/0.70 ; le moteur choisit seul cache 76 + prefetch 8.
- `chunk_slots=21`, `K=4`, `banks=2`. Pour W=96 avec `cache_slots=88`, `prefetch=8`, le runtime explicite remplace `impl->cache_slots` puis recalcule la géométrie chunk (`moe_runtime.cpp` 1412-1414 et 1751-1781). En chunk_paging, il n'y a **pas** de réduction/refus de budget (branche `dynamic_window && !chunk_paging_on` seulement) ; le warning « keeping explicit window » ne concerne que la branche statique low_vmem.

## 2. Coût mémoire de W96

| Grandeur | W84 (cache 76 + pf 8) | W96 (cache 88 + pf 8) | Delta |
|---|---:|---:|---:|
| Slots experts | 84 | 96 | +12 |
| Pool (`slot × W`) | 5 670 MiB = 5,537 GiB | 6 480 MiB = 6,328 GiB | **+810 MiB = 849 346 560 B** |
| `est` moteur | 9,13 GiB (log) | ~9,92 GiB (9,13 + 0,791) | +0,791 GiB |
| Budget décimal nécessaire | 10 000 MB (limite actuelle) | **≥ 10 650 MB** (~10,65 GB) | ~+650 MB mini |
| Marge sous budget 10 000 MB | ~198 MB (~189 MiB) | **dépassement ~650 MB** | — |
| Budget 10 200 MB | marge ~398 MB | **dépassement ~450 MB** | insuffisant |

Le budget 10 200 MB ne suffit donc pas pour W96 ; il faut au minimum ~10 650-10 660 MB (et davantage avec marge). En chunk_paging explicite, le moteur acceptera quand même W96 malgré le dépassement, mais il allouera réellement les 810 MiB en plus.

## 3. Mesure réelle CPH2747 — moteur 0.5.17 W76 en cours d'exécution

Session du 2027-01-02, `I:\temps\hx90_w76_20270102\result.json`, NPU_HEXAGON, runtime `{"draft_n_max":3,"draft_p_min":0.70}` :

| Instant | MemAvailable | Swap libre / utilisé | DMA-BUF | PSS / SwapPss `:qwen` (pid 7841) | Statut |
|---|---:|---:|---:|---:|---|
| Avant chargement | 8 707,8 MiB | 10 427,5 / 1 860,5 MiB | 434 MiB | — | — |
| Après chargement + warmup | **1 245,0 MiB** | 9 417,1 / **2 870,9 MiB** | **9 334,5 MiB** (mappé 8 930,5) | 160,4 / 161,9 MiB | `critical` |
| Après 1 requête (128 j, 9,73 s) | **1 548,8 MiB** | 9 516,6 / **2 771,4 MiB** | 8 722,4 MiB | 206,9 / 185,3 MiB | `moderate` |
| Pendant la requête (2 échantillons) | 1 441–1 659 MiB | utilisée ~2 771–3 013 MiB | ~8 722 MiB | PSS 106–221 MiB | `critical`/`low` |

- PSI mémoire après chargement : `some avg10=13,86 %`, `full avg10=12,84 %`.
- `SwapFree` baisse de **~1 010 MiB** au chargement W76 par rapport à l'état avant. Le swap n'est donc déjà pas à zéro en W76.
- Requête test : 37 tokens prompt en 1,23 s et 128 tokens en 8,42 s (15,20 tok/s, draft 91/45), sans prétendre à un benchmark thermique.

### Conclusion W96 sans swap

**Non, W96 ne peut pas être tenu sans swap dans l'état actuel.** Avec W76 déjà à 1,25–1,55 GiB de MemAvailable et +1 GiB de swap après chargement, les +810 MiB de W96 feraient tomber MemAvailable autour de **0,4–0,9 GiB** et ajouteraient ~0,8 GiB de swap/pression. Pour tenir W96 sans nouvelle pagination il faudrait libérer ≥0,8–1 GiB de RAM système (ou réduire une autre allocation) **et** relever le budget moteur à ≥10 650 MB. L'essai historique R03 W96 (fork HX65) donne 13,57 tok/s contre 13,88 pour W76 (-2,23 %), MemAvailable 1,45 GiB contre 1,70 GiB : il a tourné, mais plus lentement.

## 4. Gain potentiel sur les lectures UFS — simulation sur routes réelles

Rejeu LRU des 10 traces de routage réelles `artifacts/cache_oracle_20261230/routes/p0..p9.txt` (32 jetons/prompt, préremplissage chaud puis comptage des défauts de décodage). Le contrôle capacités reproduit le rapport 79 : 64→16,474 %, 96→12,191 %. Résultats complets : `I:\temps\hx90_route_sim.json`.

| Capacité cache | Défauts décodage froids | % décodage | Défauts séquentiels (cache partagé) | % séquentiel |
|---:|---:|---:|---:|---:|
| 76 | 13 972 / 97 400 | 14,345 % | 13 553 | 13,915 % |
| 80 | 13 437 | 13,796 % | 12 928 | 13,273 % |
| 84 | 12 944 | 13,290 % | 12 292 | 12,620 % |
| 88 | 12 516 | 12,850 % | 11 693 | 12,005 % |
| 92 | 12 159 | 12,484 % | 11 114 | 11,411 % |
| 96 | 11 874 | 12,191 % | 10 579 | 10,861 % |

| Passage | Δ défauts décodage | Δ % des défauts | Octets économisés (1 769 472 B/défaut) |
|---|---:|---:|---:|
| cache 76→88 (W84→W96), froid | -1 456 | **-10,42 %** | 2,576 GB (2,40 GiB) sur 24,72 GB |
| cache 76→88, séquentiel chaud | -1 860 | **-13,72 %** | 3,291 GB (3,07 GiB) sur 23,98 GB |
| fenêtre 84→96, froid | -1 070 | -8,27 % | 1,893 GB |
| fenêtre 84→96, séquentiel | -1 713 | -13,94 % | 3,031 GB |

Projection sur la session HX65 mesurée (10 prompts, 106,67 GB lus, `wait_b` exposé 29,86 s sur 89,05 s prédites) :

| Hypothèse | Lecture UFS économisée | `wait_b` économisé | Débit projeté depuis 16,3 tok/s |
|---|---:|---:|---:|
| -10,4 % des lectures décodage (froid) | ~2,1–2,6 GB | 3,1 s | +3,6 % → **16,89** |
| -13,7 % (chaud séquentiel) | ~2,7–3,3 GB | 4,1 s | +4,8 % → **17,08** |
| -2,5 % seulement de toutes les lectures | ~2,6 GB | ~0,7 s | +0,8 % → 16,43 |

Ces chiffres sont une **borne optimiste** : le simulateur est logique (LRU uniforme, sans prélecture ni pagination par chunks), les traces font 32 jetons et pas 128, et les temps HX65 ne se somment pas. Le gain réel doit être mesuré par `read_bytes`, défauts, `wait_b` et débit. L'essai réel W96 historique étant **-2,2 %**, le gain UFS théorique de ~10–14 % des défauts de décodage n'a pas été converti en gain de débit à ce jour.

## 5. État final

- Téléphone : `com.hexora.harness` + libs 0.5.17, **allumé et en cours d'exécution** (PID UI 29303, PID moteur `:qwen` 7841), `GET /health` = `{"status":"ok"}`, backend `NPU_HEXAGON`, `runtime.json` `{"draft_n_max":3,"draft_p_min":0.70}`, `debug.mobiinfer.force_backend` vide, `debug_env.properties` absent, `inference_backend.pref` absent.
- Port ADB : forward 18080→8080 actif.
- Preuves : `I:\temps\hx90_w76_20270102\result.json`, `logcat_startup.txt`, `I:\temps\hx90_route_sim.json`, `E:\temp\opencode\hx65_hx65_logcat.txt`, `E:\temp\opencode\hx65_full_startup_logcat.txt`.

## 6. Blocage natif 0.5.17 : redistribution par couche impossible avec `chunk_paging`

Source `moe_config.h` 112-128 : `apply_layer_windows(widths, chunk_paging)` fait `unset("LLAMA_MOE_LAYER_WINDOWS")` et retourne `false` d?s que `chunk_paging` est actif. Appel? dans `moe_runtime.cpp` 1928-1938 avec `chunk_paging_on`. Cons?quence : `runtime.json {"layer_windows": ...}` est ignor? sous chunk_paging (le profil par d?faut `kQwen4Q2k16gDefaultLayerWindows` aussi).

Deuxi?me verrou : `moe_select_nonuniform_chunk_geometry` (`moe_memory.h` 817-856) exige `112 <= phys_avg_w <= 200`. ? W84 (`phys_avg_w=84`), aucune g?om?trie non uniforme native n'est choisie ; le moteur reste en K=4 / chunk_slots=21 uniforme. Les poids `kQwen4ChunkEvictWeights` (property `debug.mobiinfer.chunk_evict_weights`) ne changent que l'?viction/pr?allocation, pas la largeur par couche.

Pour tester la redistribution LRU par couche il faut donc soit d?sactiver chunk_paging (autre r?gime m?moire, ? ne pas confondre), soit modifier le code natif pour autoriser `LLAMA_MOE_LAYER_WINDOWS` avec chunk_paging (recompilation). La valeur exacte reste `slot=67.5MiB = 70 778 880 o`.
