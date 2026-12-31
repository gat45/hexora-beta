# 92 — HX54 : correctif déterministe du plan de draft (io-adaptive OFF)

Date : 2026-12-31. Appareil : OnePlus 15 CPH2747 (`3B15BK0067A00000`).

## 1. Changements

- Fork `Mobiinfer-Fix` (`012f9e9d` + `464352ac` sur
  `exp/hx54-fixes-20261231`) :
  - `common_speculative_resolve_io_adaptive_config()` démarre désormais avec
    `enabled = false` ; `LLAMA_SPEC_IO_ADAPTIVE=1` reste le seul moyen
    d'activer le contrôleur io-adaptatif dépendant du temps ;
  - `moe_runtime.cpp` : défaut `spec_io_adaptive = false` pour runtime.json
    absent/omis (un runtime.json explicite `true` peut réactiver) ;
  - **élimination du surcoût** : avec io-adaptive OFF seul, T1–T5 passaient à
    23 pas / 26 propositions (7 acceptées, 19 rejetées), contre 22 pas /
    22 propositions (8 acceptées, 14 rejetées) pour la politique fixe T7.
    Ajout de `LLAMA_SPEC_FIXED_PLAN=1` (plan déterministe fixe `n_max=1`,
    `p_min=0.80`, `p_min_ext=0`) appliqué à T1–T5 ; T1–T5 retrouvent
    exactement 22 pas / 22 propositions / 8 acceptées / 14 rejetées ;
  - commentaires mis à jour dans `speculative-adaptive.h` / `speculative.cpp`.
- Harnais `hexora-hx54` (`6d071c1` + `d4a8b73`) :
  - `QwenEngineHost.kt` autorise le préfixe `LLAMA_SPEC_` dans
    `debug_env.properties` (whitelist) ;
  - `hx54.py` ajoute `LLAMA_SPEC_IO_ADAPTIVE=0` et `LLAMA_SPEC_FIXED_PLAN=1`
    à toutes les configurations T0–T7 (et `test_hx54.py` le vérifie).
- APK complet reconstruit (21 `jniLibs` + OCR MLKit), dernier :
  `app-debug.apk` SHA256 `F97901C06DE3A9690994651A00A1790896303E696B7DA2408F4CF6A6304C80B1`
  (version précédente `A78D3524…` sans plan fixe). Libs strippées avec
  `llvm-strip --strip-unneeded`.
- Build ninja ciblé `libmobiinfer.so` (étapes ciblées) puis strip.

## 2. Smoke T0–T7 (1 essai par cas)

Répertoire brut version plan fixe :
`I:\hexora\hx54-smoke-det3-d6cc33e2c16f415bb65b9d69f88045e9`.

- 8/8 valides, **`divergence=false`**.
- `debug_env_actual.txt` contient `LLAMA_SPEC_IO_ADAPTIVE=0` et
  `LLAMA_SPEC_FIXED_PLAN=1`.
- Tokens P4 index 15..17 = `[1778, 185636, 1298]` pour T0–T7.
- T1–T5 : **22 pas / 22 propositions / 8 acceptés / 14 rejetés** (plans
  `n=1` uniquement), T7 : identique 22/22/8/14, T0/T6 : 0 proposition ;
  restaurations 0. tps instrumentés (non comparables) : T1 8,87 ; T2 8,98 ;
  T3 6,66 ; T4 6,98 ; T5 6,75 ; T7 9,12.
- Version précédente (sans `LLAMA_SPEC_FIXED_PLAN`) : 23 pas / 26 propositions
  / 7 acceptés / 19 rejetés sur T1–T5 → surcoût éliminé.

## 3. Campagnes complètes

- Campagne 4 (première version déterministe sans plan fixe) : **arrêtée
  volontairement** vers r2 après constat du surcoût (pas de conclusion 48) ;
  brut dans `I:\hexora\hx54-full-6cb2a616e6554f929f488f28fa850a2b`.
- Campagne 5 (plan fixe déterministe, 48 essais) : chemin dans
  `E:\temp\opencode\hx54_full5_dir.txt`. Résultat à compléter à la fin :
  `replay` + `hx54_replay.py --campaign` + taux par cas.
- La garde de marge top-1/top-2 avec recalcul de référence HTP n'est pas
  implémentée ; le plan fixe déterministe supprime la variation de largeur de
  lot à l'origine des bascules `1298/1778` sans ajouter de pas/propositions.

## 4. Limites

- `io-adaptive` reste disponible sur opt-in explicite ; ne pas l'activer en
  campagne P4 tant que la sensibilité numérique de largeur de lot n'est pas
  neutralisée par une garde de marge/recalcul HTP.
- Les mesures de débit avec instrumentation HX54 ne sont pas comparables aux
  mesures propres.
