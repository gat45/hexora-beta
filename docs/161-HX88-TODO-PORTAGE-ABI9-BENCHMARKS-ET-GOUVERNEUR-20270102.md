# 161 — HX88 : TODO consolidée (référence officielle, portage ABI 9, GPU et gouverneur thermique)

Date 2027-01-02. Statut : **TODO écrite, exécution en pause (attente instruction)**. Aucun nouveau test matériel, aucun changement moteur dans cette passe. Téléphone : APK officielle restaurée, `runtime.json` = `{"draft_n_max":3,"draft_p_min":0.70}`, `debug_env.properties` absent, états thermiques/cooling remis au défaut OS.

## 0. État des preuves (rappel)

| Élément | Résultat | Statut |
|---|---|---|
| Crash Adreno au déchargement GPU/OpenCL | `clReleaseMemObject` sur `cl_mem` importé DMA-BUF ; corrigé par `PersistentGpu` + `Job::borrow` (`e2631d9d`) | Corrigé, 100/100 cycles PASS |
| 100 cycles GPU/OpenCL | 0 échec/crash, tokens identiques `[271,354,11,24739]`, fd arrêt 141 constants, DMA-BUF arrêt 14, croissance 0 o | Prouvé |
| Débit officielle v0.5.16.1 (chat, 5 prompts × 128 j) | 16,30 / 16,32 tok/s médian | Mesuré |
| Débit fork `gpuslab` (même test) | 14,52 tok/s médian | Mesuré |
| Débit hybride harnais actuel + libs officielles | 15,42 tok/s médian (départ 62,4 °C vs 57,4 °C) | Mesuré, comparabilité thermique à refaire |
| Réglages fork testés | `draft_n_max` 2/4/5/6, `p_min=0.80`, `spec_ddtree`, `DSP_SLOT_MAP_STAGE2`, `WARM_PROMOTE`, `DECODE_SPLIT_OVERLAP`, `IO_THREADS=8`, `POWER_MODE`, `O_DIRECT=0` | Tous neutres ou plus lents |
| Officielle `draft_n_max` | `3/0.70` reste le meilleur (n4 15,31 / n5 15,55 / n2 14,81 / n6 14,80) | Mesuré |
| Skel officiel ABI 9 avec hôte fork ABI 9 | Échec premier `llama_decode` : `dsp-rsp INVAL-PARAMS` (formats `kparams` hôte/skel différents) | Réfuté en l'état |
| Bridage > 60 °C | CPU inefficace (pas la source de chaleur) ; NPU modéré -11 % débit / -10 à -14 °C NPU ; NPU max -51 % débit, zone0 max 65,1 °C ; zones NPU 87–92 °C en usage normal | Mesuré |
| Claim officiel Q4_0 38,6 tok/s (v0.5.7) | Non reproduit avec l'APK officielle v0.5.16.1 (16,3 tok/s) ; conditions exactes inconnues | Non résolu |
| Gain propre du GPU | Non démontré ; copies et attentes subsistent | Ouvert |
| ABI 8 vs ABI 9 comme cause unique du +10 % | Corrélation seulement, non isolée (kernels + hôte + harnais + thermique) | Hypothèse |

## 1. P0 — Comprendre l'écart 16,3 vs 38,6 tok/s (avant toute optimisation)

- [ ] **T01 — Rejouer la config record** : APK/AOSP 0.5.7 (`9e44f47`) vs 0.5.16.1, Qwen4-35B-A3B Q4_0 + DFlash2 Q4_0, W=96 demandé, `O_DIRECT=1`, 16 Go, même seed/température/contexte.
- [ ] **T02 — Vérifier la config effective** : W effectif vs demandé, cache élastique actif, fichier draft réellement chargé, `n_max`/`p_min` effectifs, `draft_backend`, nombre de tokens proposés/acceptés/rejetés.
- [ ] **T03 — Prompts comparables** : 3 catégories (tableau structuré 512 j, code répétitif 512 j, prose/raisonnement 512 j), à froid et à chaud ; mesurer débit par fenêtre de 32 jetons.
- [ ] **T04 — Endpoint natif vs API** : même build, même modèle, comparer interface native et `/v1/chat/completions` (et `/completion` du fork) ; coût TTFT, prefill inclus/exclus.
- [ ] **T05 — Hashes divergents à T=0** : conserver les tokens/logits ; comparer top-1/top-2, marges, positions de divergence entre draft configs et entre fork/officielle/hybride ; distinguer précision numérique et bug de rollback.
- [ ] **T06 — Méthode de comptage** : vérifier `predicted_n`, `predicted_ms`, tokens validés vs proposés, inclusion des attentes UFS/HTP, durée/échauffement du bench.

Critère de sortie P0 : tableau reproductible avec conditions, config effective, tokens proposés/acceptés, W effectif et débit par catégorie ; écart 38,6 vs 16,3 expliqué ou borné par des mesures.

## 2. P0 — Base moteur officielle ABI 9 + réintégration HX87

Décision de principe : **repartir du moteur officiel v0.5.16.1 (hôte + skel ABI 9 cohérents)** plutôt que de moderniser l'hôte/skel ABI 8 du fork. Blocage actuel : **toolchain Hexagon absente** pour reconstruire les skels ; contournement immédiat = libs officielles précompilées dans l'APK hybride.

- [ ] **B01 — Fiabiliser l'APK hybride** : confirmer qu'elle fonctionne avec le harnais actuel (déjà un run OK, 15,42 tok/s à départ plus chaud) et refaire un A/B/B/A hybride vs officielle à températures initiales égales.
- [ ] **T07 — Inventaire de la toolchain** : localiser/obtenir la toolchain Hexagon (ou environnement de build DSP) pour reconstruire `libggml-htp-v81.so` et `libggml-hexagon.so` depuis l'arbre v0.5.16.1.
- [ ] **B02 — Structures `kparams` ABI 8/9** : diff binaire/source de `htp-kparams.cpp`, `htp/htp-ops.h`, `htp/htp-ctx.h`, `htp/main.c`, `htp/htp-dcache.*`, `htp/flash-attn-ops.c`, `htp/repeat-ops.c` ; documenter les champs/layouts incompatibles et les tests de parité wire.
- [ ] **B03 — Porter le watchdog événementiel** (`ggml_hexagon_run_event_sync_wait`, `set_nonfatal_error`, `handshake_ready`, `plan_session_recovery`) sur l'arbre ABI 9 officiel ; tests hôte 135/135 + absence de blocage HTP sur device.
- [ ] **B04 — Réintégrer le correctif DMA-BUF/OpenCL** (propriété fd transférée à OpenCL, pin distinct, `clReleaseMemObject` contrôlé) et **`PersistentGpu`** (contexte + slab persistants, jamais de `clReleaseMemObject` sur import DMA-BUF Adreno) sur l'arbre officiel.
- [ ] **B05 — Réintégrer/valider le GPU slab** : imports/synchronisation par `Job::borrow`, absence de fuite sur 100 cycles, aucun `SIGSEGV` au stop, tokens identiques ; puis comparer GPU OFF/ON à chaud sur moteur ABI 9.
- [ ] **B06 — Vérifier que les optimisations GPU/mémoire restent actives dans l'hybride** : ne pas confondre « 16 tok/s retrouvés » avec « HX87 GPU actif » ; prouver par logs/counters `HX47P`, `HX45`, tailles DMA-BUF et absence de duplication.

Critère de sortie : un seul arbre hôte+skel cohérent, tests hôte PASS, 100 cycles stables, débit ≥ officielle 16,3 tok/s sans régression de tokens.

## 3. P1 — Chemin critique GPU/NPU et mémoire partagée

- [ ] **G01 — Instrumenter la délégation GPU** : `hx47_attempted/launches/collects`, `fallback_rows/shape/window`, `join_wait_us`, `resident_hit/miss`, batchs DFlash2 (largeur > 2) ; taux d'opérations déléguées / candidates.
- [ ] **G02 — Supprimer les copies intermédiaires évitables** : `memcpy(d.ptr + p.slot[k]*R, ...)`, distinction copie CPU→slab GPU vs transfert DMA-BUF ; vérifier identité physique des allocations HTP vs GPU (pas de duplication poids/KV).
- [ ] **G03 — Asynchronisme réel GPU** : politique `std::launch::async` vs `deferred` ; supprimer `clEnqueueWriteBuffer`/`clEnqueueReadBuffer` bloquants (`CL_TRUE`) et `clFinish`/`clWaitForEvents` sur le chemin critique si possible.
- [ ] **G04 — File GPU persistante** : soumission asynchrone multi-lots, fence/événements mesurés ; vérifier recouvrement réel GPU/NPU et coût `join`.
- [ ] **G05 — Étendre l'éligibilité HX47 aux lots DFlash2** : quantifier d'abord les rejets (`fallback_rows`), puis étendre uniquement les formes de graphes validées ; oracle 40 couches + hashes séparés avant toute activation.
- [ ] **G06 — Contention DDR et fences** : mesurer latence fences GPU/NPU, bande passante DDR, énergie/token ; ne déclencher l'assistance GPU que si `T_coopération < T_NPU_seul` avec marge ≥ 3 % et sans dégradation HTP.

Critère de sortie : gain GPU mesurable ≥ 3 % à chaud sur ABBA/BAAB 20 min, zéro duplication, 100 cycles stables, tokens identiques à réglages identiques (ou divergences expliquées).

## 4. P1 — Gouverneur thermique adaptatif (fusion HX57/HX87/OP15)

- [ ] **H01 — Instrumentation unifiée** : journal `hx88.telemetry.v1` (fréquences réelles CPU/GPU/CDSP, températures zone0 + zones NPU `nsphvx`/`nsphmx` + batterie, attentes FastRPC/UFS/HTP, débit par fenêtre, acceptance draft, cache experts, DMA-BUF/PSS, statut thermique Android) ; valeurs `null` si mesure absente.
- [ ] **H02 — Seuils et hystérésis calibrés CPH2747** : ne pas utiliser une température unique ; surveiller aussi les zones NPU (87–92 °C observées quand zone0 = 68–70 °C) ; conserver les protections Android.
- [ ] **H03 — Politiques A/B/C/D** : A=OPPOLL 1 / NPU normal / GPU OFF ; B=OPPOLL 2 adaptatif / CPU réduit préventivement / GPU OFF ; C=assistance GPU conditionnelle ; D=gouverneur complet avec récupération progressive.
- [ ] **H04 — Bridage NPU mesuré** : réutiliser `cooling_device37/38/39` (`cdsp`, `cdsp_sw_hvx`, `cdsp_sw_hmx`) ou modes puissance ; noter que l'OS réécrit ces nœuds (12→5 observé) et que le bridage CPU est inutile (pas la source de chaleur).
- [ ] **H05 — Énergie/token** : mesurer joules/token et débit soutenu, pas seulement le pic froid ; comparer 17/18/20 tok/s comme objectifs non démontrés.

Critère de sortie : débit soutenu ≥ référence officielle sur 20 min à températures initiales comparables, ou gain énergétique démontré à débit égal ; aucun dépassement thermique incontrôlé.

## 5. P2 — Prélecture UFS, draft, harnais

- [ ] **U01 — Attente UFS exposée vs masquée** par couche/expert ; mesurer `wait_b`, octets lus, hits/misses réels du cache experts.
- [ ] **U02 — Prélecture adaptative** pilotée par l'attente exposée (pas seulement hits/misses), RAM constante ; A/B/B/A apparié, pas de conclusion sur passe unique.
- [ ] **U03 — Draft/MTP** : coût par token accepté, profondeur spéculative, qualité (logits/marges/tokens) ; `spec_ddtree` réfuté ici, ne pas réessayer sans changement de code.
- [ ] **U04 — Intégration OP15 Adaptive Harness** : contrôleur commun sans modèle résident supplémentaire ; profils, télémétrie, bascules avec hystérésis.
- [ ] **U05 — Profilage continu** : Simpleperf/Perfetto reproductibles, séparer spans backend/Android/natif ; profiler OFF pendant les mesures de débit.

## 6. P2/P3 — Campagnes de validation et critères d'acceptation

- [ ] **V01 — ABBA puis BAAB**, 20 min par passe, températures initiales contrôlées, mêmes poids/prompts/seed/config effective.
- [ ] **V02 — Métriques** : débit validé (5 dernières minutes), TTFT, P95, CPU/token, RAM/PSS, DMA-BUF, Energie/token, températures CPU/CDSP/GPU/batterie, fréquence CDSP, attentes UFS/HTP, acceptance draft.
- [ ] **V03 — Intégrité** : 40 couches oracle séparées, hashes de tokens aux réglages identiques, divergence top-1/top-2 expliquée.
- [ ] **V04 — Stabilité** : 100/100 cycles GPU/OpenCL, aucun crash/tombstone, aucun fd/DMA-BUF fuyant.
- [ ] **V05 — Critères** : stabilité OK ; débit soutenu > 16,3 tok/s (objectif immédiat 17, exploratoire 18–20 non démontré) ; aucun poids/KV dupliqué ; aucune régression thermique ; protection Android conservée.

## 7. Réglages à ne pas refaire (réfutés sur ce build)

`O_DIRECT=0` (-29 %), `POWER_MODE=high_performance` / `sustained_high_performance` (-12 %), `spec_ddtree` (-7 %), `DSP_SLOT_MAP_STAGE2` / `WARM_PROMOTE` (-4 à -5 %), `DECODE_SPLIT_OVERLAP` (-2 %), `draft_n_max` 4/5/6 ou 2 sur l'officielle (moins bon que 3/0.70), `IO_THREADS=8` (bruit), bridage CPU (>60 °C) sans effet thermique, greffe directe d'un skel ABI 9 sur hôte ABI 8 (`INVAL-PARAMS`).

## 8. Blocages et prochaine action

- Blocage principal : **toolchain Hexagon absente** pour reconstruire les skels ABI 9 ; en attendant, l'APK hybride `I:\temps\app-debug-hx87-hybrid-officiallibs.apk` fonctionne (~16 tok/s à confirmer à température égale).
- Preuves locales : `I:\temps\hx87-100gpu-cycles-20270102\`, `I:\temps\hx87-chat-modes-official-20270102\`, `I:\temps\hx87-chat-bench-20270102\`, `I:\temps\hx87-chat-hybrid-20270102\`, `I:\temps\hx87-throttle-60c-20270102\`, `I:\temps\hx87-throttle-60c-strong-20270102\`.
- Rapports liés : docs 158 (HX87), 159 (100 cycles + débit), 160 (bridage 60 °C).
- **État : en attente. Ne rien relancer (ni test téléphone, ni changement moteur) sans nouvelle instruction.**


## 9. Mise ? jour d'ex?cution (2027-01-02, reprise TODO)

- **Reverse v0.5.17 termin?** et compar? ? 0.5.16.1 et 0.5.15 dans `I:\hexora\reverse-0517-compare-20270102\REVERSE_REPORT.md` (hashes APK/libs, signatures identiques, symboles/cha?nes ELF, manifest/DEX, source diff 349 commits). Points cl?s : v0.5.17 ajoute Vulkan/Adreno Q4_0/Q4_K/Q5_K/Q6_K + BDA UMA z?ro-copie, switch backend AUTO/NPU/VULKAN, hot-experts MoE, DFlashSpine, FA HTP exp2/oscale ; ABI HTP reste 9 ; SM8850 reste whitelist? NPU. **T01/T02 partiels** : APK v0.5.17 `com.mobiinfer.demo` r?cup?r?e et v?rifi?e SHA-256, pas encore ex?cut?e sur t?l?phone.
- **Phase 0 partielle (harnais + libs 0.5.16.1)** : 3 familles (~430 j, 128 j) ? structur? 19,3?20,2 tok/s, code 13,3?13,5, prose 14,6 ; prompt interne BenchmarkRunner (260 j, 64 j) ? 13,2?19,4 tok/s selon chauffe ; W effectif **76** (budget harnais 10000), `adaptive {}` et `n7` ne d?passent pas la base. Record 38,6 non reproduit.
- **Toujours ouvert P0** : ex?cuter l'APK officielle 0.5.17 (ou 0.5.7) avec ses propres d?fauts (budget 10200, W=96, draft adaptatif 5?6/p_min0.30, BenchmarkRunner) sur CPH2747 ; comparer natif/API ; auditer les ?carts de hashes T=0 (logits/marges).
- Blocages : package officiel `com.mobiinfer.demo` n'a pas acc?s aux 31 Go de mod?les du package harnais `com.hexora.harness` ; harnais actuel incompatible JNI avec libs 0.5.7 (m?thodes `setSamplingTemperatureNative`, `startLocalApiNative` etc. absentes) ; REA ELF indisponible sur Windows (limite d'outillage, pas de blocage binaire).
- T?l?phone : APK harnais officielle restaur?e, `runtime.json` remis `{"draft_n_max":3,"draft_p_min":0.70}`, ADB Wi-Fi port 5038 ; aucun test en cours.


## 10. Suite (2027-01-02) ? libs 0.5.17 sur harnais et test backend Vulkan

- **D?cision utilisateur** : ne plus tester 0.5.7/0.5.15/0.5.16.1 sur t?l?phone ; rester sur la derni?re **0.5.17**. Le t?l?phone est actuellement sur `I:\temps\app-debug-hx88-v0517libs.apk` (harnais + 37 libs natives 0.5.17), arr?t?, `runtime.json` 3/0.70, prop `force_backend` supprim?e, pas de pref.
- **Comparaison Phase 0 (3 prompts ~430 j / 128 j, T=0 seed 42)** : libs 0.5.17 vs 0.5.16.1 (mesures ant?rieures, non appari?es thermiquement) : base3 13,99 vs 14,62 tok/s (-4,3 %), adaptive 13,47 vs 14,15 (-4,8 %), n7 13,78 vs 14,57 (-5,5 %) ; 0.5.17 plus chaud de ~4-7 ?C. **Aucun gain NPU 0.5.17 dans ce harnais**, r?gression non prouv?e faute d'ABBA (et interdiction de r?installer l'ancienne). D?tails 0.5.17 base3 : structur? 18,17 / code 13,83 / prose 13,99 ; draft accept? 77/54/35 (prose 43?35). W auto 0.5.17 = 84 (cache 76 + prefetch 8). Hashes tokens T=0 : structur? identique, code/prose divergents (t?tes identiques) ? ? auditer si identit? inter-versions requise.
- **Vulkan 0.5.17** : `setprop debug.mobiinfer.force_backend vulkan` fonctionne (backend r?solu `GPU_VULKAN`, Vulkan0 Adreno 840 19223 MiB) mais le chargement ?choue : **`HTP tiled expert bundle cannot run on backend GPU_VULKAN; switch to standard un-tiled GGUF`** (load rc=3). Le paquet install? est trunk-only 12,49 Gio + `experts-htp-tiled` 16,88 Gio. **Vulkan non mesur?**, bloqu? par l'absence du GGUF standard untiled Q4_0 (~20 Gio) ; le harnais n'ouvre pas `/health` dans ce mode.
- **T05 / T01-T02** : hash divergence observ?e entre 0.5.16.1 et 0.5.17 sur code/prose ; pas d'ex?cution de l'app officielle `com.mobiinfer.demo` 0.5.17 faite (m?mes limites d'acc?s aux mod?les HTP tiled).
- Rapport de reverse mis ? jour (section 10) dans `I:\hexora\reverse-0517-compare-20270102\REVERSE_REPORT.md` et `docs/165-REVERSE-v0.5.17-vs-v0.5.16.1-vs-v0.5.15-20270102.md` ; preuves `docs/165-v0517-runtime-comparison.json`, `docs/165-v0517-runtime-evidence.txt`.
- **Suite possible** : (1) t?l?charger le GGUF standard untiled Qwen4-35B-A3B Q4_0 pour tester Vulkan Q4_0/Adreno vs NPU ; (2) auditer la divergence T=0 code/prose 0.5.16.1 vs 0.5.17 (tokens/logits complets) ; (3) reporter les correctifs HX87 (watchdog/DMA-BUF/OpenCL slab) sur l'arbre 0.5.17 ABI 9 si une toolchain Hexagon est disponible.


## 11. Progression HX90 (2027-01-02, moteur + Hexora en cours d'ex?cution)

- **W96 / slot_bytes** : plan `MoE memory plan` retrouv? (HX65 et 0.5.17) : `slot=67.5MiB`, W=84 (cache 76 + prefetch 8), `budget=10000MB`, `fixed=3.60GiB`, `pool=5.54GiB`, `est=9.13GiB`. W96 (cache 88 + prefetch 8) = +12 slots = **+810 MiB**, est ~9.92 GiB, budget n?cessaire **>= 10 650 MB** ; 10 200 insuffisant. Mesure r?elle 0.5.17 W76 : MemAvailable 8 708 MiB avant -> 1 245 MiB apr?s chargement (swap utilis? 1 861 -> 2 871 MiB, DMA-BUF 9 334 MiB, PSI 13,9 %), 1 549 MiB apr?s requ?te. **W96 ne tient pas sans swap dans l'?tat actuel.**
- **UFS** : simulation LRU sur 10 traces r?elles (`routes/p0..p9.txt`) : cache 76->88 = d?fauts d?codage -10,42 % froid (13 972->12 516) et -13,72 % s?quentiel (13 553->11 693), soit -2,58 ? -3,29 GB ; fen?tre 84->96 = -8,27 %/-13,94 %. Projection HX65 id?ale +3,6 ? +4,8 % de d?bit, mais essai r?el W96 historique -2,23 % : gain non d?montr?.
- **T04 partiel** : pont `/qwen/complete` vs API `/v1/chat/completions` streaming (128 j, T=0,6) : TTFT 1 784 vs 1 408 ms ; total 9 031 vs 8 976 ms ; natif 17,66 vs 16,90 tok/s ; biais (N-1) confirm?. `/completion` du fork non test? dans 0.5.17.
- **T06 partiel** : `predicted_n=completion_tokens=content_events=128`, `prompt_n=37`; d?bit natif N/ms, valid? (N-1)/ms, pont corrige N-1, end-to-end inclut TTFT.
- **H02 partiel** : zones NPU identifi?es `thermal_zone28..31` = `nsphvx-0..3`, `thermal_zone32..35` = `nsphmx-0..3`, gpuss 36..46, ddr 47 ; repos ~38-40 ?C. Pas encore de campagne seuils/hyst?r?sis.
- Rapport d?di? : `docs/167-HX90-T04-T06-H02-PARTIEL-20270102.md` ; `docs/166-HX90-W96-SLOT-BYTES-RAM-ET-UFS-20270102.md` ; issues #10/#11 comment?es. T?l?phone laiss? sur harnais+libs 0.5.17, moteur NPU actif, health OK.


## 12. HX91 valid? sur appareil (2027-01-02)

- Patch HX91 compil? sur sources v0.5.17 (Hexagon SDK local `D:\oneplus\6.6.0.0`, NDK 27, CMake 4.1.2 ; contournement qaic/WSL2 par `htp_iface` pr?-g?n?r?) et ex?cut? sur CPH2747 en NPU.
- **Bug du patch publi?** : seule la branche pr?remplissage `llama-moe-slot-process.cpp` ?tait trac?e (468 lignes BANK, 0 d?codage). Correctif : trace ajout?e dans `llama-moe-slot-decode.cpp` (fonction `hx91_route` partag?e). Patch corrig? : `docs/168-hx91-v0517-ondevice.patch`.
- Logs appareil : `HX91 slot_bytes=70778880 pool_bytes=5945425920 cache=76 prefetch=8` ? slot 67,5 MiB et pool 5 670 MiB confirm?s ; `layer_bytes` vide sur ce chemin (0 ligne).
- Capture r?elle 0.5.17 (10 prompts ? 32 j, T=0 seed 42) : 7 680 lignes RT2, 190 ?poques prompts ? 40 couches, 92 107 demandes d?codage ; `read_bytes` physique 52,569 GB ; routes brutes non publi?es.
- Rejeu HX91 sur routes r?elles : 12 264 -> 11 788 d?fauts (-476, **-3,88 %**) ; 8 prompts mieux, p0 ?gal, p1 +4 (d?grad?). ?quivalent 803,25 MiB, ~1,6 % des lectures physiques. **Aucun gain tok/s/UFS physique d?montr?** ; blocage chunk_paging/layer_windows inchang?.
- T?l?phone restaur? sur harnais propre + libs 0.5.17, moteur NPU en cours d'ex?cution, `runtime.json` 3/0.70, debug_env et RT2 supprim?s.
- Rapport : `docs/168-HX91-VALIDATION-APPAREIL-ET-CORRECTIF-DECODE-20270102.md`.
