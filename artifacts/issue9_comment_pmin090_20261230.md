### Vérification réelle `p_min=0.90` (CPH2747, APK courante, control sans HX47)

Suite au commentaire de diagnostic : test réel du seuil **0,90** avec les prompts historiques P1/P2, `max_tokens` 48 puis 64, température 0,6, processus neuf par essai, `HEXORA_ALLOC_FNV=off`, `HEXORA_OPENCL=1`, sans restriction HX47/GPU, propriété `debug.mobiinfer.draft_p_min` positionnée par le script.

Fichier brut : `I:\hexora\hexora-harness\artifacts\pmin_sweep_090_3x.json`.

| Essai 0.90 | Démarrage | P1 tok/s | P2 tok/s | Acceptation P1 / P2 |
|---|---|---:|---:|---|
| 1 | OK | 12,11 | 18,07 | 60,0 % / 72,1 % |
| 2 | OK | 11,52 | 17,39 | 46,9 % / 72,1 % |
| 3 | OK | 11,88 | 17,84 | 60,0 % / 72,1 % |
| 4 | échec génération de contrôle | — | — | — |
| 5 | échec génération de contrôle | — | — | — |

- Médianes sur essais réussis : P1 ≈ **11,88 tok/s**, P2 ≈ **17,84 tok/s** (3/5 démarrages réussis, 2 échecs `SocketTimeoutException`).
- Acceptation P2 : **72,1 %**, cohérente avec le 70,45 % historique à 0,90.
- Comparaison au défaut natif (0.30) mesuré dans la même campagne : natif P2 16,38 tok/s médian (15,57 / 16,68 / 16,38), acceptation 42,1 %, 3/3 démarrages.
- Le 0,90 retrouve/dépasse le 15,93 historique sur P2 ; le compteur du pont reste `decode_tps = (contentEvents - 1) * 1000 / decodeMs` (événements SSE visibles, pas nécessairement jetons natifs) et le total inclut le démarrage de réponse. Ces chiffres ne certifient donc pas des jetons natifs/s sans mesure du compteur de complétion et des acceptations par étape.
- Les champs `p_min_seen`, `n_min`, `n_max` par essai ne sont pas encore extraits des logs (`pmin_seen=[]`) ; validation oracle 40 couches et campagne mix62 OFF/ON restent à faire.
