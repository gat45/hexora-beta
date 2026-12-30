### Priorité campagne : configuration historique 15,93 tok/s retrouvée + balayage réel `draft_p_min`

#### Configuration historique 15,93 tok/s (docs 19/20)
- APK historique `6ACDCBD5BDDCC2F55D9879A7B7B271503DF1FC678AD86C987B00C0691740BBE1` (doc 20, auth locale + POISONED + vision lazy + `p_min=0.90`) ; essai antérieur `DB77E104…` (doc 19, `p_min=0.80`).
- Préset : `mmproj` différé, spam `HX40 RECOVER` coupé, DFlash2 `n_max=6`, `p_min=0.90` (ou 0.80), température 0.6, sans restrictions HX47/HX45, sans OpenCL split.
- Prompts exacts (`tools/qwen_pmin_sweep.py`) :
  - **P1** : `Explique en une phrase pourquoi le ciel est bleu.` — `max_tokens=48`
  - **P2** : `Compte de 1 a 30 en francais, separes par des virgules.` — `max_tokens=64`
- Résultats historiques : P1 9,35–11,36 tok/s ; P2 **15,45 tok/s** (p_min 0.80, TTFT 1645 ms, total 5724 ms) et **15,87/15,93 tok/s** (p_min 0.90, acceptation 70,45 %, total 5696 ms).
- Cause du 16 tok/s retrouvé : `p_min` élevé (0.80–0.90) + prompt P2 long + toutes optimisations natives, pas le mode HX47.

#### Balayage réel CPH2747 sur l’APK courante (2026-12-30)
- Mode : control sans restrictions HX47, `HEXORA_ALLOC_FNV=off`, `HEXORA_OPENCL=1`, `HEXORA_DRAFT_P_MIN` via `debug.mobiinfer.draft_p_min` ; 3 répétitions par valeur ; processus neuf par essai ; mêmes prompts P1/P2.
- JSON brut : `I:\hexora\hexora-harness\artifacts\pmin_sweep_20261230_3x.json` (non poussé, contient des chemins locaux).

| p_min | Démarrages OK | P1 médiane tok/s | P2 médiane tok/s | P2 valeurs | Acceptation P2 médiane |
|---|---:|---:|---:|---|---:|
| natif (0.30) | 3/3 | 10,73 | 16,38 | 15,57 / 16,68 / 16,38 | 42,1 % |
| 0.30 | 1/3 | 10,80 | 16,20 | 16,20 | 40,3 % |
| 0.50 | 3/3 | 11,14 | **17,65** | 18,08 / 17,46 / 17,65 | 55,2 % |
| 0.60 | 1/3 | 11,32 | 17,42 | 17,42 | 62,7 % |
| 0.65 | 3/3 | 11,84 | **17,83** | 17,83 / 17,92 / 17,26 | 64,0 % |
| 0.70 | 2/3 | 11,32 | 17,74 | 17,87 / 17,61 | 65,3 % |
| 0.75 | 3/3 | 11,63 | 17,68 | 17,68 / 17,26 / 18,34 | 66,7 % |
| 0.80 | 2/3 | 11,41 | 17,76 | 17,75 / 17,76 | 66,7 % |
| 0.85 | 1/3 | 11,53 | 17,54 | 17,54 | 66,7 % |

- Le débit **15–16 tok/s est retrouvé et dépassé** sur P2 : 17,65–17,83 tok/s médian à 0.50–0.65 ; aucun des seuils balayés ne redonne 15,93 exactement car l’APK courante inclut les correctifs perf (Q4_0, fastpath DSP, p_min natif).
- Échecs de démarrage comptés dans le dénominateur (`échec génération de contrôle: SocketTimeoutException`) : 9/27 échecs, concentrés sur 0.30/0.60/0.70/0.80/0.85 ; cause non isolée (thermique/mémoire).
- `p_min_seen` vide dans les logs parsés : à instrumenter dans une prochaine passe.

#### Limites de cette passe
- Balayage P1/P2 effectué en control uniquement ; la campagne comparée MobiInfer original / mix62 OFF / mix62 ON et l’oracle HTP 40 couches sans split restent à exécuter (nécessite le build hôte + DSP v81 et les scripts `profile.py --htp-weights` de la branche `feat/hxns-htp-weights-20261230`).
- Aucune mesure de gain GPU/HTP publiée dans ce commentaire.
