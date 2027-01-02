# 160 — HX87 : bridage CPU/NPU au-delà de 60 °C sur CPH2747

Date 2027-01-02. APK officielle v0.5.16.1, endpoint `/v1/chat/completions`, 5 prompts (0,2,4,6,8), 128 jetons, T=0, seed 42, `runtime.json` `draft_n_max=3`, `draft_p_min=0.70`, `debug_env.properties` absent. Boucle noyau Android (root) qui échantillonne `thermal_zone0` (cpullc-0-0) toutes les 0,4 s : si ≥ 60 °C applique le bridage, si ≤ 58 °C le relâche (hystérésis 2 °C). Retour à une température de départ ≤ 50 °C entre modes quand possible. Téléphone restauré sur APK officielle ; états thermiques remis au défaut OS (cooling 0), scripts temporaires supprimés.

## Résultats

| Mode | Bridage appliqué à >60 °C | Médiane tok/s | Moyenne | Zone0 min–max / moyenne | NPU zone max (nsphvx/nsphmx) |
|---|---|---:|---:|---|---:|
| none | aucun | **16,25** | 16,96 | 52,7–69,8 / 63,8 °C | 87,6 °C |
| none2 | aucun (répétition, départ plus chaud) | 16,01 | 16,72 | 57,4–73,6 / 68,0 °C | 92,3 °C |
| cpu léger | max p0 1 113 600 kHz, p6 1 132 800 kHz | 16,01 | 16,80 | 57,0–71,3 / 66,3 °C | 89,2 °C |
| cpu fort | max p0 787 200 kHz, p6 883 200 kHz | 14,83 | 15,03 | 59,7–76,0 / 69,9 °C | 92,3 °C |
| npu modéré | cdsp=6, hvx=6, hmx=5 | 14,24 | 15,53 | 59,7–74,4 / 67,2 °C | 77,9 °C |
| npu max | cdsp=12, hvx=11, hmx=12 | **7,88** | 8,12 | 57,4–65,1 / 61,1 °C | 66,7 °C |

## Lecture

- **Bridage CPU inefficace thermiquement** : le CPU n'est pas la source de chaleur (HTP domine). Le cap léger ne change presque pas le débit (-1 %) ni les températures ; le cap fort coûte -8 % de débit sans réduire les températures (zone0 76 °C, NPU 92 °C).
- **Le bridage NPU fonctionne mais coûte cher** : le cap modéré réduit le pic NPU de ~10–14 °C pour -11 % de débit ; le cap max divise le débit par deux (-51 %) et rapproche la zone0 de 60 °C (moyenne 61,1 °C, max 65,1 °C) avec NPU max 66,7 °C. Aucun bridage fixe ne maintient strictement ≤ 60 °C pendant une génération continue de 128 jetons, à cause de l'inertie thermique et de la température de départ.
- **L'OS bride déjà** : `scaling_max_freq` est passé de 1 785 600/1 497 600 à 1 324 800/1 267 200 kHz pendant les essais, et le governor thermique a réécrit `cdsp` (12 → 5) en cours de run. Le bridage manuel entre en conflit partiel avec le HAL thermique OnePlus.
- **Zones NPU bien plus chaudes que zone0** : jusqu'à 87–92 °C sur `nsphvx-0`/`nsphmx-0` quand zone0 n'est qu'à 68–70 °C. Un seuil de protection à 60 °C devrait donc surveiller aussi les zones NPU (nsphvx/nsphmx), pas seulement `thermal_zone0` ; avec un déclenchement sur ces zones, le bridage NPU s'activerait dès le début de la génération.
- Recommandation : ne pas bridger le CPU ; pour limiter la température, utiliser un bridage NPU (power mode / cooling `cdsp`/`cdsp_sw_hvx`/`cdsp_sw_hmx`) ou une régulation par pauses/duty-cycle, en acceptant la perte de débit correspondante (≈ -11 % pour le cap modéré, ≈ -51 % pour le cap max).

Script : `I:\temps\test_throttle_hx87.py`. Mesures : `I:\temps\hx87-throttle-60c-20270102\summary.json`, `I:\temps\hx87-throttle-60c-strong-20270102\summary.json`.
