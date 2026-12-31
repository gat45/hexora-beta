# 93 — HX54 : croisement reverse MobiInfer / git / expérience → efficacité

Date : 2026-12-31. Objectif : **efficacité** ; le déterminisme n'est qu'une
contrainte de reproductibilité (greedy/seeded), pas un but.

## 1. Confirmation par le git MobiInfer (v0.5.15)

- Commit upstream `c853cd8d` (PR #658, 2026-12-27) :
  « fix(spec,server): keep speculative depth deterministic for greedy/seeded
  requests and clean entropy flags ».
  - **Même cause racine** que HX54 : `observe()` ingérait `ggml_time_us()` et
    des compteurs de miss de cache MoE mutables → k = B−1 varie entre répétitions
    → arrondis HVX/HMX dépendants de la largeur de lot → bascule d'argmax greedy
    sur quasi-égalité (et cold step-0 qui empoisonne les EMA / déclenche k=0).
  - **Leur correctif n'est pas de figer k=1** : mode déterministe activé
    uniquement si `temp <= 0` ou `seed != default` ; il garde le contrôleur
    io-adaptatif mais remplace temps/cache par un **prior statique de résidence**
    `window_ratio = window_width / n_expert` ; low-W (32..64/256) borné
    prudemment, high-W/dense conserve `k_max` ; gardes `window_max_rows-1` et
    `n_kv` long contexte conservées ; garde cold step-0 ; override explicite
    `LLAMA_SPEC_DEPTH_MODE=io` ; tests unitaires ajoutés.
  - `c853cd8d` **n'est pas ancêtre** de notre branche `hx54-mission` (fork issu
    d'une base antérieure) → notre correctif actuel (`io-adaptive OFF` +
    `LLAMA_SPEC_FIXED_PLAN=1` n_max=1) est une solution d'urgence, pas la
    solution efficace. Port/adaptation du mode déterministe statique à notre
    `common/speculative-adaptive.h` à faire.
- Historique upstream utile : `09653346` (conflit adaptive/io), `9fe55422`
  (lock-in long contexte), `ccf75d7b` (cold-start I/O poisoning), `d653/558`
  refactors/calibrations DSpine, `2f232b03` régressions v0.5.13, etc. → nos
  symptômes étaient connus et ont des correctifs de conception.

## 2. Reverse MobiInfer 0.5.15 : réglages efficacité Q4_0 / DFlash2

- `moe_config.h` : Q4_0 externe = profil compact (`is_q4_0_layer`), mêmes
  défauts que Q2_K : **`draft_n_max = 6` fixe**, `hc_group_norm = 1`,
  `p_min = 0.30` si `cache_slots <= 140` (notre cache_slots = 132 → 0.30),
  `p_min = 0` au-delà ; `adaptive_draft_enabled` OFF sur compact.
- DFlashSpine v36 (DSpine2) : `n_max = min(block-1, 6)`, `p_min = 0`,
  draft HTP1 (double session), fusions `hc_group_norm=2` etc.
- **Q4_0 est legacy/retiré chez MobiInfer 0.5.15** : le chemin officiel
  efficace est Qwen4 IQ2/Mix23/IQ3/IQ4 + DFlashSpine ; notre fork
  (`Mobiinfer-Fix`) est basé 0.5.12/0.5.13 et n'a ni DFlashSpine ni ces
  refactors. Contrainte : ne pas toucher GGUF/poids/quantification.
- Reverse 0.5.15 : `active` 139 props `debug.mobiinfer.*` (stale possible),
  `resolve_effective_verify_rows` borné 1..8, Q4_0 legacy p_min=0.30 <=140,
  profil compact `n_max=6`. Gains revendiqués upstream = calibrés sur d'autres
  modèles/drafts (Q2_K/IQ2 + DSpark/DFlashSpine) → à re-mesurer sur CPH2747
  Q4_0, ne pas recopier des chiffres.

## 3. Notre expérience HX54 : ce que les résultats disent pour l'efficacité

- 37 essais plan fixe (c5 22 + c6 14 + smoke 1) : 0 divergence, tous
  22 pas / 22 propositions / 8 acceptées / 14 rejetées (T1–T5,T7).
- Base campagne 3 (stable) : même 22/22/8/14 ; la 1re version `io-adaptive OFF`
  seule coûtait 23/26/7/19 → surcoût éliminé, mais **aucun gain de perf**.
- tps instrumentés (médianes c3 → nouveau) : T0 9,13→9,03 ; T1 8,83→8,85 ;
  T2 8,67→8,90 ; T3 6,64→6,66 ; T4 6,57→6,87 ; T5 6,70→6,83 ; T6 7,20→7,46 ;
  T7 8,89→9,01. → bruit, aucun gain.
- **Constat clé** : sur P4, T0 sans draft (9,13) ≈ ou > T1/T7 avec draft
  (8,83/8,89) dans l'instrumenté ; 14/22 propositions rejetées → le draft
  actuel coûte presque autant qu'il rapporte sur ce prompt court. À vérifier
  en mesure propre (sans instrumentation) avant de garder le draft activé.
- Coût dominant sur prompts variés (docs/78) : 1,4–3,6 Go lus, 3,6–10,7 s de
  `pread` UFS, 10–14 tok/s ; 33–34 tok/s seulement P0 répété chaud ; p_min
  0,65 → 16,4–17 tok/s propre (docs/62). L'efficacité se gagne sur les accès
  experts/cache/UFS et l'utilisation GPU/CPU idle, pas sur le déterminisme.

## 4. Actions efficacité (à faire, ordre)

1. **Baseline propre A/B** (traces HX54 OFF, protocole ABBA, P4 + prompts
   variés) : `T0 sans draft` vs `n_max=1/p_min=.80` vs `n_max=6/p_min=.30`
   (défaut upstream Q4_0) vs `p_min=.20/.0` vs mode statique #658 ; mesurer
   tok/s, pas, propositions/acceptées/rejetées, octets lus, thermal.
2. **Porter le mode déterministe #658** (prior `window_ratio`) dans notre
   `speculative-adaptive.h` + tests adaptés : déterminisme pour greedy/seeded
   **sans** figer k=1, et contrat pour désactiver le draft si acceptation
   insuffisante (éviter les 14 rejets P4).
3. **HX57** (docs/90) : split experts HTP/GPU/CPU, lecture UFS unique,
   recouvrement DMA/calcul, arbitre fréquences/cœurs 2 Prime + 6 Performance,
   gates H0–H5 (P4×4 éliminatoire). C'est là que se trouvent les gains
   potentiels inexploités (GPU/CPU idle + I/O overlap).
4. **Pistes upstream à auditer ensuite** : draft DFlashSpine/HTP1, fusions
   Q4/argsort/pending_injection, `hc_group_norm` ; ne porter qu'avec tests et
   mesure CPH2747, sans télécharger/modifier poids/quantification.
5. **Déterminisme = gate de reproductibilité**, pas objectif : garder les
   campagnes stables pour que les A/B efficacité soient valides.

## 5. Etat campagne 7

Campagne 7 (48 essais plan fixe, processus détaché sans timeout) en cours ;
ses résultats servent de preuve de base stable (0 divergence attendue) avant
les A/B efficacité. Les campagnes 4/5/6 partielles restent hors Git.
