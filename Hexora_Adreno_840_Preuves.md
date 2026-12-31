# Quand Adreno aide-t-il le HTP sur le OnePlus 15 ?

30 décembre 2026 · CPH2747 · SM8850 v81 · Qwen4 35B-A3B Q4_0 · DFlash2

## A. Décision

Conserver HTP seul pour P2. Sur les données disponibles, **aucune des deux phases de P2 ne bénéficie de la charge Vulkan indépendante**. Le résultat le plus favorable au GPU dans les archives concerne un autre modèle, Marco-Nano, avec un grand graphe OpenCL et un placement GPU en premier. Il justifie un essai ciblé, sans prédire un gain sur Qwen4.

| Question | Ce que les mesures permettent de répondre |
|---|---|
| Quand la charge gêne-t-elle le moins ? | En proportion du temps natif de phase, au premier prefill (+11,7 %). En millisecondes de décodage ajoutées, au passage répété (+371 ms). |
| À quelle charge le GPU est-il gratuit ? | Inconnu. La série mesure une charge discontinue, sans balayage d’intensité ni test d’équivalence. |
| Le GPU bat-il le CPU sur un expert Q4_0 ? | Aucun duel à poids, lignes et sorties identiques dans les données examinées. |
| Est-il plus économe ? | Indéterminé sans énergie par requête et par jeton. Fréquences et températures ne donnent pas la puissance. |
| Peut-il limiter la chauffe ? | Aucune preuve sur ce modèle. Dans cette série il augmente fortement la température indiquée par la sonde GPU. |

## B. Audit des 48 réponses et correction de mesure

Source figée au commit 7da10de. Sur 26 tentatives, les indices 8 et 14 sont exclus pour échec, et les deux remplacements sont conservés. Les 24 sessions valides donnent six répétitions par charge, avec une première requête puis une répétition identique. Chaque requête comporte 43 jetons de prompt et 64 jetons générés. Le premier P2 suit un redémarrage du processus et une génération de contrôle. Aucun vidage du cache de pages du système n'est établi.

**Erreur reproductible dans le script.** La recherche de « eval time » rencontre d’abord la sous-chaîne de « prompt eval time ». Les 48 valeurs log.eval_ms reproduisent log.prompt_eval_ms. Les champs issus de la même capture (eval_tokens, eval_ms_per_tok, eval_tps) sont également à écarter. Dans la première session, la durée native du prefill est de 1 372,97 ms et le vrai décodage de 3 618,43 ms. Le débit natif publié est correct, 64 000 / 3 618,43 ≈ 17,69 jetons/s.

Le vérificateur joint distingue les deux lignes après le séparateur vertical, exige une seule occurrence de chaque ligne et recalcule les 48 débits à partir des temps. Il vérifie la concordance avec decode_tps_natif. Le dépôt original reste intact.

### Moyennes recalculées

| Charge de fond | P2 | Natif jetons/s | Prefill natif ms | Decode natif ms | Total client ms | Sonde GPU °C |
|---|---|---:|---:|---:|---:|---:|
| Aucune | Premier | 17,370 | 1 381 | 3 685 | 5 143 | 60,2 |
| Vulkan | Premier | 15,295 | 1 543 | 4 188 | 5 827 | 87,5 |
| CPU 4 threads | Premier | 17,198 | 1 474 | 3 728 | 5 284 | 64,2 |
| Copie mémoire 512 Mio | Premier | 13,335 | 1 660 | 4 818 | 6 626 | 69,6 |
| Aucune | Répété | 26,737 | 740 | 2 402 | 3 204 | 64,1 |
| Vulkan | Répété | 23,105 | 996 | 2 773 | 3 835 | 99,3 |
| CPU 4 threads | Répété | 25,282 | 892 | 2 535 | 3 495 | 69,6 |
| Copie mémoire 512 Mio | Répété | 19,822 | 1 032 | 3 237 | 4 348 | 75,3 |

Le total client comprend des coûts supplémentaires. Le TTFT ne remplace pas le temps de prefill. Les températures sont les moyennes des moyennes de session du capteur GPU, sans valeur de seuil de sécurité.

### Où les millisecondes sont-elles perdues ?

| Vulkan moins HTP seul | Différence moyenne | Surcoût | IC 95 % indicatif sur la différence |
|---|---:|---:|---:|
| Prefill premier | +162 ms | +11,7 % | +27 à +297 ms |
| Décodage premier | +502 ms | +13,6 % | +357 à +647 ms |
| Prefill répété | +257 ms | +34,7 % | +153 à +360 ms |
| Décodage répété | +371 ms | +15,4 % | +297 à +444 ms |

Les six écarts de débit natif, en jetons/s et par numéro de répétition, sont tous négatifs.

| P2 | 1 | 2 | 3 | 4 | 5 | 6 | Moyenne et IC 95 % |
|---|---:|---:|---:|---:|---:|---:|---|
| Premier | −1,67 | −2,12 | −1,72 | −3,05 | −1,80 | −2,09 | −2,08 [−2,61 à −1,54] |
| Répété | −4,58 | −3,32 | −3,73 | −1,95 | −4,22 | −3,99 | −3,63 [−4,61 à −2,66] |

Calcul par paire de même numéro, moyenne ± 2,5706 × écart-type des six différences / √6. Intervalles de Student descriptifs sous hypothèses d’indépendance des blocs et de différences approximativement normales. Deux sessions ont été remplacées plus tard. Le premier P2 et sa répétition ne sont pas indépendants. La charge couvre les deux phases, donc l’effet d’un déclenchement uniquement pendant le prefill ou uniquement pendant le décodage reste inconnu.

**Contre-exemple à une explication uniquement par les lectures.** Au second P2, HTP et Vulkan demandent respectivement 146,5 et 145,4 Mio par pread. L’attente experts passe pourtant de 571 à 771 ms. La sonde GPU monte de 35,1 °C en moyenne. La fréquence DDR n’est pas un compteur de bande passante. Ni la température ni l’attente ne permettent d’attribuer séparément les causes. Le delta expert_wait_ns inclut toute la requête et peut recouvrir d’autres compteurs.

## C. Cas où le GPU a déjà gagné

| Essai antérieur | Résultat publié | Portée |
|---|---|---|
| Qwen3-8B Q4_K_M | GPU seul 9,28 contre HTP 4,35–4,55 jetons/s | Autre modèle et autre format. Avantage du GPU sur ce banc précis. |
| Qwen3.5-9B D2-A | HTP froid 8,90 contre GPU ~6,5 | Le classement change avec le modèle. |
| Marco-Nano 8B, 0,6B actifs | HTP 29,93, GPU 22,96, OpenCL puis HTP 42,09, ordre inverse 22,5–22,6 | Deux essais publiés pour le meilleur mix. Le paramètre de répartition 80/20 ne représente pas un partage 6+2 par couche. |
| Qwen4 HX47 | HTP 16,465 contre 14,855 pour Mix62 | Perte de 9,78 % avec deux experts de la couche 0 et des restrictions moteur. |
| hexqwen S24 Ultra | CPU + NPU 7,2 contre environ 9 avec GPU | Experts IQ et autre SoC. Le résultat S26 Ultra n’a pas le même témoin publié. |

Les deux premières lignes viennent du README historique du runtime. Marco-Nano et HX47 viennent du rapport 64. Ces données ne sont pas agrégées avec la campagne 68. Le chiffre de 2,3 TFLOPS du microbenchmark Vulkan à 512 lignes ne mesure pas une génération complète. L’existence de MUL_MAT_ID Q4_0 ne démontre ni l’accès direct aux tuiles HTP ni le gain après synchronisation.

## D. Expérience qui départagera les options

1. **Tester l’effet du moment.** Même travail Vulkan court et calibré, lancé séparément avant la demande, pendant le prefill, pendant le décodage, puis pendant les lectures encore en vol. Ajouter un témoin sans charge. Journaliser les événements GPU réellement exécutés et les intervalles des phases sur une horloge commune. Un processus actif n’implique pas que le GPU calcule.
2. **Tester l’effet du travail retiré.** Comparer les mêmes projections Q4_0 sur CPU optimisé, HTP et Adreno. Mesurer les lignes 1 à 6 puis les lots de prefill. Séparer temps résident et coût complet. Un premier seuil de bascule exige plusieurs tailles successives gagnantes, avec le même oracle. Aucune charge GPU en pourcentage ne correspond automatiquement à un nombre d’experts.
3. **Vérifier le chemin critique.** En cas de défaut UFS, vérifier si le HTP travaille déjà sur les experts prêts. Si sa phase A se termine avant les lectures, la raccourcir davantage peut ne rien rapporter. Le GPU doit réduire la fin de couche, coûts de fusion compris. Lancer d’abord un test de l’expert partagé si ses entrées sont disponibles, puis 7+1 GPU, 7+1 CPU, 6+2 et enfin 6+1+1. Aucun pread supplémentaire, aucune copie des poids. Vérifier la libération effective de travail HTP.
4. **Mesurer la tenue thermique.** Comparer à débit égal les joules par jeton, température batterie et SoC, fréquence DDR et puissance moyenne. Maintenir les protections système. Séparer les essais courts du régime stabilisé. L’API thermique Android ne remplace pas un compteur d’énergie.
5. **Décider.** Pour chaque duel faire au moins trois blocs ABBA, avec six passages par variante, en alternant la variante initiale. Conserver les échecs. Sur 40 couches contrôler IDs, poids, rangs et logits. Exemple de critère proposé pour une tâche secondaire, tolérer au plus 2 % de perte de débit texte et vérifier que l’intervalle d’incertitude reste dans cette marge. Pour un déport du modèle, exiger un gain reproductible de bout en bout ou une baisse d’énergie à débit égal.

## E. Reproduction et preuves

Depuis le JSON original du dépôt, exécuter avec Python 3.8 ou supérieur, sans option -O.

    python Verifier_Hexora_68.py p1_decisive_abba6_20261230.json

SHA-256 du texte JSON UTF-8 analysé, sensible aux fins de lignes
e090a6e167dbb5f92c5b9b8cb5316980d2e7a865133f890461724528c90b1b0b

Les indices delta du script désignent 0 pour le débit natif, 1 pour le prefill, 2 pour le décodage et 4 pour le total client. Les charges N, V, C et M correspondent au témoin, à Vulkan, au CPU et aux copies mémoire.

### Données primaires

- JSON — <https://github.com/gat45/hexora-oem/blob/7da10de/artifacts/p1_decisive_abba6_20261230.json>
- Script et erreur de capture — <https://github.com/gat45/hexora-oem/blob/7da10de/tools/p1_decisive_test.py#L116-L127>
- Portée des mesures par requête — <https://github.com/gat45/hexora-oem/blob/7da10de/tools/p1_decisive_test.py#L329-L344>
- Rapport 68 — <https://github.com/gat45/hexora-oem/blob/7da10de/docs/68-P1-TEST-DECISIF-6-REPETITIONS-2026-12-30.md>
- Fréquences — <https://github.com/gat45/hexora-oem/blob/7da10de/artifacts/p1_decisive_freq_20261230.csv>
- Rapport 64 — <https://github.com/gat45/hexora-oem/blob/7da10de/docs/64-QUAND-GPU-AIDE-QWEN4-2026-12-30.md>
- Runtime historique — <https://github.com/gat45/htp-npu-runtime/blob/main/README.md#L20-L48>
- HTP et attente UFS résiduelle — <https://github.com/gat45/Mobiinfer-Fix/blob/72f411a9/src/llama-moe-slot-decode.cpp#L685-L705>
- Restriction du mix — <https://github.com/gat45/Mobiinfer-Fix/blob/72f411a9/src/llama-graph.cpp#L2048-L2082>

### Références externes et périmètre

- hexqwen, résultats des auteurs — <https://github.com/MrOplus/hexqwen/blob/main/README.md>
- Support des opérations OpenCL et modèles testés — <https://github.com/ggml-org/llama.cpp/blob/master/docs/backend/OPENCL.md>
- Mesures CPU et NPU sur une autre génération Snapdragon — <https://arxiv.org/abs/2605.27435>
- Traces S26 Ultra et importance des intervalles entre lectures — <https://huggingface.co/datasets/woongkk/s26-moe-expert-io-trace>
- Préremplissage Vulkan et décodage HTP sur un autre format — <https://huggingface.co/AegonInfer/Qwen4-35B-A3B-aegon/blob/main/README.md>
- Suivi thermique Android — <https://developer.android.com/games/optimize/adpf/thermal>

Conclusion limitée à la campagne fournie. Aucun nouvel essai physique, aucune modification du moteur ou des sauvegardes.
