# 162 — HX88 : plan d'exécution (référence officielle, ABI 9, GPU et thermique)

Date 2027-01-02. Complète la TODO [161](161-HX88-TODO-PORTAGE-ABI9-BENCHMARKS-ET-GOUVERNEUR-20270102.md). Aucun test exécuté dans cette passe ; téléphone restauré sur APK officielle.

## 1. Faits nouveaux à intégrer

- Le README officiel v0.5.7 indique pour le record Q4_0 v81 16 Go : `Q4_0 + DFlash2 Q4_0`, `W=96`, `O_DIRECT=1`, `0 SSR`, **38,6 tok/s « interactive spec »** / 35,8 « greedy spec » (`README_EN.md` lignes 28 et 133 de `v0.5.7`). La v0.5.16.1 affiche les mêmes chiffres dans son tableau historique.
- `docs/benchmark-prefill512-decode128.md` (v0.5.7) montre un protocole **CLI/runtime natif** (pas l'API de l'app), avec prompt 512 tokens, sortie 128 tokens, draft length 3, prefill 512/decode, flash/DRAM/températures contrôlées — mais ce document concerne MiniCPM-V 4.7, pas le record Qwen4.
- Le développeur (issue #446) distingue 35–48 tok/s sur prompts structurés favorables, 20–30 tok/s en généraliste à froid, et une baisse de fréquence CDSP à chaud. Le record 38,6 est donc probablement une mesure **interactive/favorable**, pas une prose généraliste.
- Nos mesures : officielle 0.5.16.1 = 16,30–16,32 tok/s médian (5 prompts chat, 128 j, prose/code) ; fork = 14,52 ; hybride = 15,42 (départ plus chaud). Les réglages runtime testés sont neutres ou négatifs. Observé aussi : zones NPU `nsphvx`/`nsphmx` à 87–92 °C quand zone0 est à 68–70 °C ; bridage CPU inutile thermiquement ; bridage NPU modéré -11 % pour -10 à -14 °C NPU ; bridage NPU max -51 % pour zone0 ~61 °C moyenne.
- Faille de comparabilité restante : le record 38,6 n'a pas été reproduit avec l'APK officielle ; la causalité du +10 % officielle vs fork n'est pas isolée (ABI 9 vs hôte vs thermique vs prompts/interface).

## 2. Séquence d'exécution (ordre strict, portes de décision)

### Phase 0 — Reproduire/comprendre le record (aucune modification moteur)

| Étape | Action | Outil / source | Porte de sortie |
|---|---|---|---|
| P0.1 | Retrouver le prompt/script exact du record Qwen4 38,6 dans l'historique v0.5.7 (README, releases, scripts, issues, assets) | git `v0.5.7`, issues GitHub, artefacts locaux | Job de benchmark exact identifié ou preuve qu'il n'est pas publié |
| P0.2 | Comparer **interface native (CLI/llama-server local) vs API app** sur 0.5.16.1, mêmes poids/prompt | binaire natif/CLI + APK officielle, même comptage tokens | Écart API vs natif chiffré |
| P0.3 | Refaire le protocole avec 3 familles de prompts : structuré (tableau/liste), code répétitif, prose/raisonnement, 512 j en / 128 j out, `T=0 seed42`, `W=96` demandé, `O_DIRECT=1` | APK officielle 0.5.16.1 + script bench | Tableau débit par famille, W effectif, draft proposés/acceptés |
| P0.4 | Vérifier la **config effective** officielle : W réel, cache élastique actif, draft chargé (DFlash2 vs autre), `n_max/p_min`, interface API/native, mémoire libre, état thermique initial/final | logs app, `/qwen/telemetry` si dispo, logcat | Config reproductible documentée |
| P0.5 | Tenter d'obtenir l'APK v0.5.7 et comparer 0.5.7 vs 0.5.16.1 sur le même job | release GitHub ou build depuis tag si toolchain dispo | Verdict : régression de version ou écart de conditions |

**Décision** : si 38,6 est reproduit sur prompt structuré/favorable → le plafond 16 n'est pas un plafond matériel ; adapter les attentes et viser le débit par catégorie. S'il n'est pas reproduit → auditer W effectif, DFlash2, endpoint, octets lus et température avant toute modification GPU/kernels.

### Phase 1 — Base ABI 9 cohérente + harnais actuel (objectif immédiat 16,3 tok/s stable)

| Étape | Action | Porte de sortie |
|---|---|---|
| P1.1 | Valider l'APK hybride (`app-debug-hx87-hybrid-officiallibs.apk`) : A/B/B/A vs officielle, températures initiales égalisées, 5 prompts × 128 j | Écart hybride/officielle ≤ bruit (±2 %) |
| P1.2 | Confirmer que l'hybride garde les fonctions harnais HX77/HX78 (stabilité UI, SSE, mémoire, policy, allowlists) | Tests hôte 103/103 + smoke device |
| P1.3 | Localiser/obtenir la toolchain Hexagon (ou environnement de build DSP) | Build skel v81 ABI 9 reproductible ou blocage acté |
| P1.4 | Synchroniser l'arbre hôte sur v0.5.16.1 (`kparams` ABI 9, htp-ops, dcache, FastRPC) pour reconstruire hôte + skel cohérents | Build natif OK, test wire ABI 9 PASS, aucun `INVAL-PARAMS` |
| P1.5 | Réintégrer séparément : instrumentation HX79, watchdog événementiel officiel, DMA-BUF/`PersistentGpu`, `PersistentGpu` HX47, OPPOLL classificateur | Chaque brique : tests hôte + 100 cycles device + tokens identiques |

**Décision** : ne pas poursuivre le fork ABI 8 comme moteur principal ; l'hybride sert de secours mesurable en attendant P1.4.

### Phase 2 — Gain réel au-dessus de l'officielle (objectif ≥ 17 tok/s, exploratoire 18–20)

Priorité aux mécanismes avec preuve partielle et coût mesurable :

1. **Synchros/copies GPU** : compter et réduire `memcpy`, `clEnqueue* CL_TRUE`, `clWaitForEvents`, `clFinish`, `join` ; file GPU persistante ; mesure `join_wait_us`, `kernel_ns`, octets DMA-BUF.
2. **Éligibilité DFlash2** : instrumenter `hx47_attempted/launches/collects/fallback_rows` sur les vrais lots de vérification DFlash2 (largeur > 2) ; étendre uniquement les formes validées par oracle 40 couches + hashes.
3. **Mémoire partagée** : vérifier identité physique HTP/GPU (pas de duplication poids/KV), synchronisations DMA, zéro copie évitable ; critère 0 octet dupliqué mesuré.
4. **Prélecture UFS** : mesurer attente UFS exposée/masquée, ajuster lookahead/prélecture sans budget RAM additionnel ; A/B/B/A seulement.
5. **Draft** : coût par token accepté, qualité (logits/top-1/top-2), pas de réglage global sans gain reproductible (les sweeps HX87 sont négatifs).
6. **Gouverneur thermique** : seuils appris sur CPH2747, surveiller aussi `nsphvx`/`nsphmx`, éviter le bridage CPU, préférer OPPOLL 2/réduction CPU préventive puis bridage NPU si nécessaire ; ne pas neutraliser les protections Android ; mesurer joules/token et débit soutenu.

Chaque changement : une variable à la fois, même modèle/quantification, hash de tokens comparés, températures initiales contrôlées, arrêt si régression > bruit.

### Phase 3 — Validation longue et décision produit

- ABBA puis BAAB, 20 min par passe, 5 dernières minutes pour le débit soutenu ; mesures : tok/s validés, TTFT, P95, CPU/token, RAM/PSS, DMA-BUF, énergie/token, températures zone0/NPU/GPU/batterie, fréquences CDSP/CPU/GPU, attentes UFS/HTP, acceptation draft, oracle 40 couches séparé.
- Critères d'acceptation : débit soutenu > 16,3 tok/s avec gain reproductible ≥ 3 % ; zéro duplication poids/KV ; 100/100 cycles stables ; tokens identiques à réglages identiques ; aucune régression thermique ; protections Android conservées.
- Livrables : APK retenue (hybride ou moteur porté ABI 9), rapport chiffré avec conditions, commits moteur/harnais, archive MemLLM.

## 3. Risques et parades

| Risque | Parade |
|---|---|
| Confondre record favorable et débit généraliste | Toujours rapporter par famille de prompts et conditions thermiques |
| Toolchain Hexagon indisponible | Garder l'hybride validé comme référence ; limiter les changements aux couches hôte tant que le skel ne peut être reconstruit |
| Skel ABI 9 sur hôte incomplet | Ne jamais mélanger ; valider `INVAL-PARAMS` et tests wire avant device |
| Thermique/OS qui masque un gain | Températures initiales égalisées, pauses de refroidissement, ABBA/BAAB, enregistrement des fréquences réelles |
| Divergences T=0 | Conserver tokens/logits/marges top-1/top-2 et positions de divergence à chaque expérience |
| Perte des optimisations HX87 dans l'hybride | Test de présence explicite (HX47P, DMA-BUF, télémétrie, watchdog) avant de conclure |

## 4. Prochaine action immédiate (quand feu vert)

Commencer par **P0.1–P0.4 uniquement** : retrouver le job exact du record et mesurer l'officielle sur les 3 familles de prompts avec config effective. Aucun changement moteur, aucun bridage, aucune modification de la TODO avant d'avoir ce tableau.
