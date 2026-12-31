# HX59 — correctifs Down + amorçage froid, et croisement v0.5.16.1

Date : 2026-12-31. Branches inchangées :
`codex/hx59-resident-q8-20261231` (fork `78d4c0ca`, harnais `26630e9`).

## 1. Correctif A — inverse Newton HTP pour Down

Le reverse HTP (`quantize_4x32_f32_to_i8_fp32`) appelle
`hvx_vec_inverse_f32_guard` pour **tous** les blocs de 32, y compris l'entrée
Down. HX58/HX59 ne l'appliquaient qu'avec `if(gate)` ; Down gardait `1.0f/d`.

Corrigé dans `src/hx45_kernel.inc` : sous `HX47_HVX_GATE`, `hx59_quant` utilise
`hx_gate_inverse(d)` pour Gate/Up **et** Down. Test hôte
`tests/test_hx47_hx59.py` mis à jour (référence Down avec le même Newton) ;
`test_hx47_q8.py` et `test_hx47_hx59.py` OK.

Essai appareil combo Gate=1/SiLU=1 après A seul (36/40, 525 splits) :
`unequal 130 703 → 132 510`, `max_abs=0,00280451775` et
`max_rel_l2=0,00155197095` **inchangés**. Le pire cas n'est donc pas la
quantification Down ; l'accumulation/SwiGLU QF32 reste dominante.

## 2. Correctif D — amorçage différé au 2ᵉ passage (couverture 40/40)

Constat : amorcer au premier passage (époque 3) avec les rangs 0–3 de la
ligne 0 laissait 4 couches (0, 1, 25, 38) sans aucun hit sur P4. Sur les routes
réelles, un amorçage au 2ᵉ passage (époque 4) couvre 40/40 couches ; un
amorçage au 3ᵉ passage donne encore plus de hits (simulation hors ligne).

Implémenté dans le fork :
- `Device` garde `visits[40]` ; `needs_seed()` n'autorise le seed qu'à partir
  de la 2ᵉ visite de la couche (HX59 uniquement) ;
- `plan_resident()` / `plan_rows(..., allow_seed)` refusent le seed au 1ᵉʳ
  passage ; le chemin `resident` non-HX59 garde son comportement ;
- l'audit `tools/hx47_resident.py` accepte un seed différé mais exige toujours
  **un seul seed par couche**, sur `row=0`, avant tout hit, avec
  `seed_bytes = count*2*1769472`.

Essai appareil P4 combo Gate=1/SiLU=1 après A+D :
- **40/40 couches couvertes** (contre 36/40) ;
- `splits=886` (contre 525), `dual_batches=341`, `compared=1772` (contre 1050),
  `potential_unique_pct=10,01 %` (contre 6,04 %) ;
- tokens et routes identiques à la référence ; `bytes=0`, `evictions=0`,
  `seed_bytes=283 115 520` (160 experts × R) ;
- **numeric gate toujours rouge** : `unequal=171 236`, `max_abs=0,0039818`,
  `max_rel_l2=0,0032016` (jeu de hits plus large, dont couche 39).

APK correspondant : 64 223 573 octets, SHA256
`B74808BBE14AF270E54032124359AD672A8E95084757586B679A568D83BAA4ED`,
installé à 17:35:45. Aucune mesure de débit tant que le gate strict échoue.

## 3. Reverse / nouvelle version / git

- `git fetch origin --tags` dans `I:\hexora\Mobiinfer-Android` : tags
  `v0.5.16` (`56243c55`) et `v0.5.16.1` (`0cd6f2af`) récupérés ; le dépôt
  local n'a pas été modifié (deux modifications locales préexistantes
  `strings.xml` et `Android-App/MobiInfer-Android.zip` laissées intactes).
- `reverse-mobiinfer-0.5.15/src-0516` correspond à **v0.5.16.1** : hashes
  identiques pour `hvx-sigmoid.h` `e897088c41`, `hvx-inverse.h` `7e2a59f619`,
  `hvx-mm-kernels-tiled.h` `528041a7b2`, `glu-ops.c` `75aef33034`,
  `hvx-quant.h` `a5a4af7eaa`.
- Diff v0.5.15 → v0.5.16.1 du chemin MoE HTP : **aucune modification** de
  `hvx-sigmoid.h`, `hvx-inverse.h`, `hvx-mm-kernels-tiled.h`, `glu-ops.c`,
  `hvx-quant.h`. Les changements HTP portent sur argsort/FA/im2col/matmul
  (resampling, HMX, etc.) sans correction QF32/SiLU Q8 pour notre noyau.
- Les blocs utiles restent identiques entre reverse v0.5.16.1 et notre source
  v0.5.15 (`quantize_4x32…`, `tiled_vec_dot_q4_0_32x1`, `hvx_vec_sigmoid_f32x4`,
  `hvx_vec_inverse_f32`, `hvx_swiglu_f32_vec`) : le constat du rapport 99 est
  confirmé sur la dernière version.
- « Mode froid » dans v0.5.16.1 : nouveau cache portable
  `src/llama-moe-portable/cache.hpp` (états empty/queued/reading/ready/failed,
  prefetch/predicted, workers), politiques de prefetch adaptatif
  `common/speculative-io-adaptive.h` et
  `src/llama-moe-adaptive-prefetch.h` (démarrage froid, saut du burst
  step-0, recouvrement progressif) ; `docs/mobiinfer-negative-results.md`
  impose `O_DIRECT` pour le MoE froid-disque et interdit toute quantification
  mixte chaud/froid. Le délai d'amorçage ci-dessus s'inspire de cette règle :
  ne pas figer le cache sur le premier pic froid.
- Aucun correctif QF32 n'est fourni par v0.5.16.1 ; la limite QF32/LREQ du
  rapport 99 reste entière.

## 4. Ce qui reste pour franchir le gate strict

1. Accumulation `tiled_vec_dot_q4_0` en **QF32 étendu** (bits LREQ) et
   conversion SF unique, au lieu de `sum += (d*scale)*dot` en float par bloc.
2. SwiGLU/sigmoïde en QF32 étendu : `gu=QF32(g*u)`, sigmoïde QF32, produit
   final QF32 puis conversion SF unique. Le format QF32 étendu est documenté
   par le reverse/QEMU (significatif visible 24 bits + bits L/R/Q/E) ; son
   émulation OpenCL exacte n'est pas encore implémentée.
3. Sans ces deux émulations, le gate `unequal=0` ne peut pas passer ; décision
   de gouvernance requise si l'on veut un gate tokens/logits non bit-exact.
