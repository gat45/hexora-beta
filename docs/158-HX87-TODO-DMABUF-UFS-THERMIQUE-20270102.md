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
- [ ] **Corriger la propriété DMA-BUF (Mobiinfer-Fix #2)** : séparer `fd_source` (MobiInfer), `fd_import` (OpenCL propriétaire après import réussi, jamais fermé/utilisé par l'app), `fd_maintien` (cache, dupliqué). Ne fermer que les fds possédés ; jamais de double fermeture. Test de réutilisation de numéro de fd avec pilote simulé (`replay.log`).
- [ ] Recopier le test de régression issu de l'issue #2 et vérifier les chemins HX45/HX47/HX59.
- [ ] **100 cycles GPU/DMA-BUF** : chargement/déchargement, allocations, aucun fd étranger fermé, aucune fuite, aucun blocage.
- [x] Simpleperf OPPOLL 1 vs 2 : `flush_pending` 28,76→22,16 %, `dspqueue_read_noblock` 16,26→9,98 %, `synchronize_checked` 9,02→8,51 % (source : docs/157).
- [ ] **Porter/vérifier le watchdog événementiel officiel v0.5.16.1** (`ggml_hexagon_run_event_sync_wait`, handshake virtuel) ; documenter la récupération bornée et les compteurs polls.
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

## 4. Issues de référence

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
