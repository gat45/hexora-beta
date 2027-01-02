# 158 — HX87 : TODO consolidée DMA-BUF, prélecture UFS, watchdog et GPU thermique

Date 2027-01-02. Mise à jour de la TODO après audit des issues hexora-oem / hexora-beta / Mobiinfer-Fix / op15-adaptive-harness.

## 1. Correction de statut importante

- **HX84 DMA-BUF : validation RETIRÉE.** Le test HX84 couvrait une hypothèse incorrecte. Pour `cl_khr_external_memory_dma_buf`, l'import réussi transfère la propriété du fd à OpenCL ; l'application ne doit plus fermer ni utiliser ce fd. `FdLease` qui ferme après `clReleaseMemObject` et le `keepfd` unique sont donc à corriger (Mobiinfer-Fix #2).
- **HX86 OPPOLL 1 vs 2** : réduction CPU confirmée (`−11,6 %` cœurs médians ; Simpleperf : somme des 3 fonctions d'attente `54,04 % → 40,65 %`), débit légèrement en baisse en médiane (`14,188 → 14,027 tok/s`, `−1,13 %`). Le débit cible HX87 reste ≥ 14,188 tok/s avec CPU ≤ 0,821 cœur.
- **HX77-B** : gain non confirmé (3 améliorations / 5 régressions / 1 égalité sur 9 prompts appariés, médiane `−0,303 %`).
- **GPU Adreno** : aucun gain net démontré ; HX47 mix62 `−5,27 %`, serial62 `+1,70 %` (une passe).

## 2. Architecture cible (à valider)

```text
QWEN4 35B Q4_0
       |
 Contrôleur adaptatif (CPU / NPU / GPU)
       |
 +-----+------------------+------------------+
 |                        |                  |
Oryon CPU             Hexagon V81        Adreno 840
prédiction/routage    inférence/vérif.   experts prêts, repacking
 |                        |                  |
 +------------------------+------------------+
                          |
                 DMA-BUF / RAM physique unique
                 (aucune duplication des poids/KV)
                          |
                 Cache experts unique + UFS
```

## 3. Priorités HX87

### P0 — fiabilité mémoire et attentes
- [x] **Corrigé HX87 — propriété DMA-BUF (Mobiinfer-Fix #2)** : `FdLease::transfer_to_owner()` après import réussi ; `fd_import` appartient à OpenCL et n'est plus fermé/utilisé par l'app ; `pin_fd` distinct pour le cache HX45 ; fermeture uniquement sur échec encore possédé ; `clReleaseMemObject` contrôlé. Test `test-hx86-dma-fd-opencl.cpp` PASS UBSan. Commit moteur `d576d141`.
- [x] Test de régression issue #2 intégré (`test-hx86-dma-fd-opencl.cpp`) ; chemins HX45/HX47/HX59 compilent avec `libllama.so`/`libmobiinfer.so`.
- [x] **100 cycles load/unload** : **100/100 PASS HTP** (APK `app-debug-hx87-dmabuf.apk`, moteur `d576d141`, fd/DMA-BUF arr?t constants 137/12, 0 ?chec) **et 100/100 PASS GPU/OpenCL** (APK `app-debug-hx87-gpuslab.apk`, moteur `e2631d9d`, CPH2747, `HEXORA_OPENCL=1`, `HEXORA_HX45=mix62`, `HEXORA_HX47_BENCH=serial`, `HEXORA_HX47_CACHE=multi`, restrictions slot-map) : chaque cycle = compl?tion r?elle (`HX47P arm=3`, 65?80 batches/layer, `kernel_ns` max 1,87?2,25 ms) + `/qwen/stop` + `/qwen/start`, **0 ?chec**, tokens identiques `[271,354,11,24739]` sur les 100, fd apr?s arr?t constants (**141**), DMA-BUF apr?s arr?t constants (**14**), DMA-BUF charg? 150?154 fd / 9,66?9,80 Go (croissance **0** o), `crash_buffer` vide, stop m?dian 0,24 s, start m?dian 9,77 s. Cause du crash trouv?e et corrig?e : `clReleaseMemObject` sur `cl_mem` import? DMA-BUF (slab HX47) provoque un `SIGSEGV` diff?r? dans `:qwen` (tombstones 27/28, retour JNI `cleanupNative`) ; correctif `PersistentGpu` (contexte OpenCL + slab DMA-BUF persistants, import unique jamais lib?r?, r?utilis? par `Job::borrow`), commit moteur `e2631d9d`. Preuves : `I:\temps\hx87-100cycles-20270102\summary.json`, `I:\temps\hx87-100gpu-cycles-20270102\summary.json`.
- [x] Simpleperf OPPOLL 1 vs 2 : `flush_pending` 28,76→22,16 %, `dspqueue_read_noblock` 16,26→9,98 %, `synchronize_checked` 9,02→8,51 % (source : docs/157).
- [x] **Watchdog événementiel officiel v0.5.16.1** : helpers portés (`ggml-hexagon-wait.h`, test officiel **135/135 PASS** UBSan, `f1ac78ca`) **et intégration runtime** dans le fork (`318b971e`) : `want_spin_for_next_seq`, `min_batch_rsp_seq`, `set_nonfatal_error`, `poll_one_self_response_locked`, `poll_one_response_locked` ; `ggml_hexagon_event_synchronize` passe par `ggml_hexagon_run_event_sync_wait` (retour `bool`, `for_teardown`), `ggml_backend_hexagon_event_synchronize_checked` exposé via `get_proc_address`. Chemins d'erreur alignés sur l'officiel : **plus aucun `GGML_ABORT` dans `ggml-hexagon.cpp`** (erreur DSP -> `set_nonfatal_error` + retour ; ABI/seq mismatch -> `mark_dsp_fatal(EBADSTATE)` ; échec stop/close -> log + poursuite teardown ; quarantine pleine -> fuite volontaire + fatale ; op non supportée / lot vide -> `GGML_STATUS_FAILED`). Build NDK OK ; smoke device en cours.
- [ ] Refaire une décision de défaut OPPOLL (0/1/2) après A/B/B/A à température comparable.

### P0 — prélecture UFS pilotée par l'attente exposée
- [ ] Instrumenter le temps d'attente **exposé** (bloque le NPU/CPU) vs **masqué** par le calcul, par couche/expert.
- [ ] Conserver les compteurs de défauts de cache comme diagnostic, pas comme seul critère de prélecture.
- [ ] Tester un prédicteur/pilotage de prélecture fondé sur `wait_exposed` (et non uniquement hits/misses), à RAM constante.
- [ ] Vérifier R01/R02/R00/HX77-B en campagne appariée A/B/B/A ; ne pas conclure depuis des passes uniques.
- [ ] Tester DFlashSpine / KV partagé / état GDN partagé pour réduire la RAM spéculative sans changer les résultats numériques.

### P1 — contention, thermique et GPU adaptatif
- [ ] **Mesurer le coût complet GPU** : file OpenCL, fence, synchro DMA-BUF, calcul, récupération résultat, contention DDR avec HTP, thermique.
- [ ] Vérifier le contrat OpenCL acquire/release (`clEnqueueAcquireExternalMemObjectsKHR` / `Release`) : pas d'accès CPU/NPU simultané à la même zone acquise ; chaque accélérateur sur une allocation DMA-BUF indépendante ou synchronisation explicite.
- [ ] Vérifier les fences GPU/NPU et la cohérence des caches ; mesurer leur latence.
- [ ] **Campagnes longues (20 min minimum) sur CPH2747** :
  - A : OPPOLL 1, NPU actif, GPU OFF ;
  - B : OPPOLL 2, NPU actif, GPU OFF ;
  - C : OPPOLL 2, NPU actif, GPU fixe ;
  - D : adaptatif CPU/GPU/NPU selon télémétrie thermique.
  - Mesurer chaque seconde : fréquences, tok/s, températures, RAM/DMA-BUF, attentes ; comparer en séquences alternées et températures initiales équivalentes.
- [ ] Métriques cibles soutenues : jetons validés produits en 20 min, joules/token, débit ≥ 14,188 tok/s, CPU ≤ 0,821 cœur, hashes tokens 100 %, RAM/precision constantes.
- [ ] Contrôleur thermique adaptatif (fréquences/températures/latences) avec hystérésis pour éviter les bascules ; ne pas activer le GPU si le coût critique augmente.
- [ ] Exploiter Android ADPF / thermal headroom le cas échéant.

### P2 — accélérateur GPU et orchestration
- [ ] Tester experts MoE indépendants/résidents sur Adreno sans dupliquer poids ni KV ; déquantification/repacking GPU ; calcul spéculatif indépendant.
- [ ] Instrumenter FastRPC commun QAIRT/MobiInfer (durée RPC, mappings, rpcmem/DMA-BUF) via Profiler V3.
- [ ] Intégrer le contrôleur adaptatif commun (op15-adaptive-harness #4) sans modèle résident supplémentaire.
- [ ] Comparer H-Quant et formats HX84 ; préserver Q4_0/Q4_K/Q6_K d'origine.
- [ ] Réactiver les expériences Adreno (mix62/serial62) en mesures thermiques longues.

## 4. HX87 — OPPOLL prédictif, attente GPU et thermique

### 4.1 Lecture Simpleperf confirmée (parts d'échantillonnage CPU, pas durées DSP)

| Fonction feuille | OPPOLL 1 | OPPOLL 2 | Réduction relative de la part |
|---|---:|---:|---:|
| `flush_pending` | 28,76 % | 22,16 % | −22,95 % |
| `dspqueue_read_noblock` | 16,26 % | 9,98 % | −38,62 % |
| `synchronize_checked` | 9,02 % | 8,51 % | −5,65 % |
| **Ensemble des 3** | **54,04 %** | **40,65 %** | **−24,78 %** |
| Autres | 45,96 % | 59,35 % | — |

Il reste **40,65 %** des échantillons CPU dans ces trois fonctions en mode Auto. Le GPU peut exploiter une partie des fenêtres d'attente pour du travail indépendant, à condition de terminer avant la synchronisation HTP et de ne pas ajouter de contention DDR.

### 4.2 Contrôleur prédictif OPPOLL + GPU

```text
OPBATCH HTP
    |
Durée DSP estimée (historique)
    |
 +--+-----------------+------------------+
 |                    |                  |
Courte             Moyenne             Longue
 |                    |                  |
Spin               Spin borné         Événement
 |                    |                  |
 +--------------------+------------------+
                      |
            Travail GPU disponible ?
              /                 \
            OUI                 NON
             |                   |
       Adreno 840             Repos CPU
```

Entrées du prédicteur à mesurer : durée réelle des derniers OPBATCH, fréquences CPU/GPU/HTP, pression thermique, attente UFS exposée, disponibilité des experts en RAM, coût des fences GPU/NPU, débit validé glissant.

- [ ] Collecter un historique réel des durées OPBATCH (par couche/type) sans ajouter de synchronisation sur le chemin critique.
- [ ] Définir des seuils court/moyen/long avec hystérésis ; replier sur OPPOLL=0/1/2 si historique insuffisant.
- [ ] Déclencher le travail Adreno uniquement si une fenêtre HTP est assez longue et si le GPU finit avant la fence ; sinon repos CPU.
- [ ] Vérifier que le GPU ne réduit ni le débit HTP ni la bande passante DDR disponible ; mesurer joules/token.
- [ ] Conserver la possibilité de désactiver chaque famille d'opérations GPU (repli CPU/NPU).

### 4.3 Ordre de développement retenu

| Priorité | Chantier | Objectif |
|---|---|---|
| P0 | Propriété DMA-BUF #2 | Supprimer le risque de double fermeture |
| P0 | Watchdog événementiel officiel | Fiabiliser les attentes |
| P0 | 100 cycles load/unload | Valider les ressources |
| P1 | Historique OPBATCH | Prédire les attentes |
| P1 | OPPOLL adaptatif | Réduire le CPU sans perdre de débit |
| P1 | Fences GPU/NPU | Valider le transfert de propriété |
| P2 | Experts entiers Adreno | Soulager le HTP |
| P2 | Régulation thermique | Maintenir le débit sur 20 minutes |
| P2 | DFlashSpine/KV partagé | Accélérer la spéculation |

### 4.4 État des preuves

| Objectif | État |
|---|---|
| Comprendre la charge CPU | Progression confirmée (Simpleperf 1 vs 2) |
| Réduire les attentes actives | Mesuré (−24,78 % relatif sur les 3 fonctions) |
| Préserver les tokens | Confirmé sur campagnes rapportées (hashes identiques) |
| Réduire la consommation électrique | À mesurer (joules/token) |
| Maintenir le débit à chaud | À tester (20 min, thermique) |
| Accélérer avec Adreno | À démontrer |

Les données HX86 fournissent une base expérimentale ; elles ne démontrent pas encore que les fenêtres d'attente HTP sont exploitables de façon rentable par le GPU.

## 5. Issues de référence

- https://github.com/gat45/Mobiinfer-Fix/issues/2
- https://github.com/gat45/op15-adaptive-harness/issues/4
- https://github.com/gat45/hexora-beta/issues/8
- https://github.com/gat45/hexora-beta/issues/7
- https://github.com/gat45/hexora-beta/issues/6
- https://github.com/gat45/hexora/issues/17
- https://github.com/gat45/hexora-oem/issues/14
- https://github.com/gat45/hexora-oem/issues/13
- https://github.com/gat45/hexora-oem/issues/12
- https://github.com/gat45/hexora-oem/issues/11
- https://github.com/gat45/hexora-oem/issues/9
- https://github.com/gat45/hexora-beta/issues/9
- https://github.com/gat45/reports-op15-hexagon/issues/3
