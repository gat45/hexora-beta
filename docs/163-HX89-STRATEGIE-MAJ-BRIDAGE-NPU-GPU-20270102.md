# 163 — HX89 : stratégie mise à jour (bridage NPU + assistance GPU, capteurs NPU)

Date 2027-01-02. Complète [161](161-HX88-TODO-PORTAGE-ABI9-BENCHMARKS-ET-GOUVERNEUR-20270102.md) et [162](162-HX88-PLAN-EXECUTION-20270102.md) après les résultats de bridage (docs/160). Aucun test phoné dans cette passe ; téléphone sur APK officielle.

## 1. Correction de stratégie

- **Bridage CPU abandonné comme levier principal** : aucun refroidissement significatif observé, gain nul ou négatif (-0,7 % léger, -8,1 % fort ; NPU max inchangé 89–92 °C). Le CPU n'est pas la source thermique dominante.
- **Capteur unique `cpullc`/zone0 rejeté** : les zones NPU `nsphvx`/`nsphmx` atteignent 87–92 °C en usage normal alors que zone0 est à 68–70 °C. Le contrôleur doit surveiller `cpullc`, `nsphvx`, `nsphmx`, GPU Adreno, fréquences effectives DVFS et limites HAL.
- **Bridage NPU modéré** : compromis retenu pour l'expérimentation (-11,7 % débit, NPU max 77,9 °C au lieu de 87,6–92,3 °C ; `nsphvx`/`nsphmx` baissés de ~10–14 °C). Bridage max = -51 % pour zone0 ~61 °C moyen (limite acceptable seulement comme protection d'urgence).
- **Objectif HX89** : récupérer les ~16,1 tok/s avec un NPU moins chaud via une assistance GPU ciblée, puis dépasser la référence ; le HAL OnePlus ne doit pas être combattu par réécriture continue des limites matérielles (le HAL a réécrit `scaling_max_freq` et `cdsp` 12→5 pendant les essais).

## 2. Matrice HX89

| Test | NPU | GPU | CPU | Faisabilité actuelle |
|---|---|---|---|---|
| HX89-A | normal | inactif | normal | Déjà mesuré (référence 16,0–16,3 tok/s) |
| HX89-B | modéré | inactif | normal | Déjà mesuré (14,24 tok/s, NPU 77,9 °C) |
| HX89-C | modéré | 10 % charge candidate | normal | **Bloqué** : pas de chemin GPU dans le moteur officiel ABI 9 ; sur le fork ABI 8 le GPU sérialisé tourne à ~3,7 tok/s |
| HX89-D | modéré | 20 % | normal | Idem |
| HX89-E | modéré | 30 % | normal | Idem |
| HX89-F | adaptatif | adaptatif | normal | Après C–E |
| HX89-G | adaptatif | adaptatif | OPPOLL adaptatif | Après F |

Les pourcentages = fraction mesurable du travail candidat réellement délégué au GPU (opérations/experts éligibles), pas une proportion de couches. Mesurer à chaque essai : températures HVX/HMX/GPU/zone0, débit validé, fréquences effectives CPU/CDSP/GPU, attentes DDR/DMA/UFS, tokens proposés/acceptés, identité des tokens.

## 3. Prérequis avant HX89-C+

1. **Portage ABI 9** (ou décision d'utiliser l'APK hybride comme base) : le moteur officiel n'a pas notre `PersistentGpu`/HX47/HX45. Le fork ABI 8 n'est pas une base crédible pour mesurer un gain GPU (déjà ~10 % sous l'officielle et GPU sérialisé lent).
2. **Instrumentation GPU** : `hx47_attempted/launches/collects`, `fallback_rows/shape/window`, `join_wait`, `kernel_ns`, octets DMA-BUF, copies `memcpy`, attentes `clFinish`/`CL_TRUE`.
3. **Coût de coopération** : mesurer préparation + max(NPU, GPU) + join + contention DDR ; n'activer le GPU que si le coût total est inférieur au NPU seul avec marge ≥ 3 %.
4. **Mémoire** : identité physique des experts HTP/GPU (0 duplication), synchronisations DMA/fences vérifiées.
5. **Thermique** : comparer à températures initiales égales ; ne pas réécrire en boucle les limites HAL ; capteurs NPU inclus.

## 4. Ordre de travail révisé

1. Finaliser Phase 0 (record officiel 38,6 vs 16,3 : prompts/interface/config effective/W96/DFlash2) — inchangé, aucune modification moteur avant ce tableau.
2. Valider l'hybride A/B/B/A (16 tok/s + harnais actuel) et la toolchain Hexagon / portage ABI 9.
3. Instrumenter le chemin GPU/NPU (compteurs ci-dessus) sur l'arbre retenu.
4. HX89-A/B déjà acquis ; C–E seulement après portage + instrumentation ; F–G ensuite.
5. Validation longue ABBA/BAAB 20 min, joules/token, RAM/DMA-BUF, tokens identiques.

## 5. Sources

- Résultats bridage : docs/160 (`b26d2964`, MemLLM `10d5e84`).
- Campagne HX87 : MemLLM `faddf381`.
- Rapports liés : docs/158, 159, 161, 162.
- **État : plan mis à jour, en attente de validation pour lancer Phase 0 ou le portage ABI 9.**
