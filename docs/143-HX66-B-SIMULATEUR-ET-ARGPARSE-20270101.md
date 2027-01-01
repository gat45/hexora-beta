# 143 ? HX66 : CLI argparse, simulateur B00?B09, audit DMA64 (HX68 partiel)

Date : 2027-01-01. Branche `codex/hx65-integration-20270101`.

## 1. CLI `hx66_shadow.py` : migration argparse

- `argparse` avec options typ?es et `choices` (`--phase verify|single|prompt|all`),
  rejet des options inconnues, `--kind` explicitement refus? avec message d?di?.
- Tests : `tools/test_hx66_shadow.py` **14/14 PASS** (dont options inconnue et phase invalide).

## 2. Simulateur hors ligne B00?B09 (nouveau `tools/hx66_b_predictors.py`)

Trace : `E:\temp\opencode\hx64_route_trace.txt` (RT2 r?el, 58 epochs VERIFY,
40 couches, 2 440 ?v?nements RT2, 933 ?v?nements d'?valuation, moiti? temporelle
de test). Identit? **`(layer, expert)`**, top-K = 32, pr?diction strictement causale
(sauf B09). Tests : `tools/test_hx66_b_predictors.py` **5/5 PASS** (identit?,
invariance au futur, oracle, Belady, capacit? ?gale).

| Mod?le | Pr?cision | Rappel | F1 |
|---|---:|---:|---:|
| B00 fr?quence globale/couche | 0,340 | 0,649 | 0,446 |
| B01 persistance | 0,471 | 0,469 | 0,470 |
| B02 fr?quence glissante | 0,358 | 0,681 | 0,470 |
| B03 Markov temporel | 0,371 | 0,661 | 0,475 |
| B04 Markov inter-couches | 0,373 | 0,663 | 0,477 |
| B05 correction r?siduelle | 0,362 | 0,691 | 0,475 |
| B06 combinaison adaptative | 0,362 | 0,680 | 0,472 |
| B07 rangement logistique en ligne (CPU) | 0,371 | 0,708 | 0,487 |
| B08 multi-horizon simul? (pas de GPU mesur?) | 0,371 | 0,709 | 0,487 |
| B09 Belady / oracle non causal | 1,000 | 1,000 | 1,000 |

**Lecture** : B07/B08 gagnent ~+0,040 F1 sur la fr?quence seule, mais restent tr?s
loin de l'oracle ; B08 n'est ici qu'une **simulation CPU** de features multi-horizon,
aucun temps GPU ni transfert DDR n'est mesur? ? ne pas conclure ? un gain GPU.
B05/B06 n'apportent pas de gain net sur B02?B04.

### Simulation de cache ? capacit? identique (15 625 acc?s `(layer, expert)`)

| Capacit? | Demande LRU | Prefetch na?ve | Probation | Belady |
|---:|---:|---:|---:|---:|
| 1 024 slots | 50,0 % | 68,6 % | **68,9 %** | 71,9 % |
| 2 048 slots | 73,3 % | 79,8 % | **78,3 %** | 80,3 % |

La zone de probation n'aide que sous forte pression (1 024) ; ? 2 048 la prefetch
na?ve fait mieux. Les pr?lectures gaspill?es restent ?lev?es (12 325 ?vinc?es en
probation ? 1 024). Les lectures UFS r?elles et le co?t en temps ne sont pas simul?s :
la simulation mesure des **hits**, pas des ms ni des tok/s.

## 3. Audit HX68 partiel : DMA64 v81

- `ggml-hexagon-config.h` : option `dma64` (`GGML_HEXAGON_DMA64`, d?faut `arch > 79`,
  donc actif par d?faut sur v81) ; `ggml-hexagon.cpp` journalise
  `Hexagon arch v81, DMA64 enabled/disabled` et g?re les buffers DMA64.
- Le fork `Mobiinfer-Fix` poss?de donc le code DMA64 (PR #29197) ; le logcat captur?
  ne contient pas la ligne de d?marrage `DMA64 enabled` : **confirmation runtime ?
  capturer** au prochain d?marrage complet, pas une preuve ? ce stade.
- Restent ? auditer : mappings/remappages FastRPC (`fastrpc_mmap`), IOVA, `dspqueue`.

## 4. Limites structurelles restantes (inchang?es, n?cessitent le natif)

| Limite | Cons?quence | Prochaine instrumentation |
|---|---|---|
| `request_id` absent de RT2 | isolation des requ?tes non garantie | sidecar serveur request_id/epoch |
| regroupement par epoch | fusion si epoch red?marre | cl? `(request_id, epoch, phase)` |
| pas de timestamps natifs | ?ch?ances de pr?lecture non mesurables | horodatage publish/consume HTP |
| largeur `tok` inf?r?e | disponibilit? avant calcul non prouv?e | log du plan DFlash2 avant soumission |
| ordre fichier RT2 ? ordre HTP | ordre physique non d?montr? | trace par ?v?nement + timestamp |

## 5. Prochaine ?tape

Instrumentation native B1 dans `Mobiinfer-Fix` : compteurs par `(layer, expert)`,
requ?te, phase, largeur DFlash2 (`les_predicted/requested/tp/fp/fn/already_resident`,
`pf_on_time/late/evicted_unused/demand_blocked_ns/bytes_wasted/saved_ns_est`,
`les_compute_ns/memory_bytes`), puis rebuild APK et campagne CPH2747. Audits HX68?HX75
et attribution RAM physique DMA-BUF ? mener en parall?le.
