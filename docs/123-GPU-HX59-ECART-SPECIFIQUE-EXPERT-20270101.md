# GPU HX59 — constats sur l'écart restant (2027-01-01)

Périmètre : analyse hors appareil, aucune modification de `Mobiinfer-Fix-hx59b` pendant cette session.
Rapport parent : `docs/102-HX59-EMULATION-QF32-ET-IDEE-HOTE.md`.

## 1. État des chiffres

- Capture QF32 v2 : `unequal=169188`, `max_abs=0.00398182869`, `max_rel_l2=0.00320162935`.
- 88 splits non nuls sur 1 772 rangs comparés.
- QF32 vs pré-QF32 (combo11) : **1 seul enregistrement change**, `(epoch=26, layer=32, row=0, rank=1)` id 226 passe de `unequal=2048` à 0.
- Les 88 splits non nuls ont des métriques identiques à 9 chiffres entre les deux captures.
- Les combos silu/gate QF32 augmentent les mismatch (89) par rapport au combo00 (37).
- Débit : QF32 ~3,47 tok/s contre 8,68 tok/s HTP, soit −60 %.

## 2. Ce qui est éliminé

- **Accumulateur QF32/FP32** : ne change qu'un split. Ce n'est pas la cause principale.
- **Activation quantisée partagée** : 84/88 splits ne touchent qu'un seul rang de la paire.
  Dans la même paire, l'autre rang partage la même activation q/scales et matche exactement.
- **Expert intrinsèquement faux** : sur les experts à ≥3 occurrences, le taux de mismatch est
  d'environ 5 % (ex. id129 : 7/38, id100 : 4/24), donc dépend de l'activation autant que des poids.
- **Ordre GDN/route globale** : les metrics des splits non nuls sont identiques entre combos,
  donc dépendance nulle à gate/silu/dot pour ces 88.
- **Streaming KV** : inutile pour 10 couches d'attention (saving estimé nul).
- **DernierKV** : non applicable sans poids réentraînés avec adaptateurs.

## 3. Hypothèses restantes (non prouvées)

Deux familles de splits se dessinent :

- Groupe A (`unequal` ~2044..2048, `max_abs` ~2e-5..3e-4) : toute la ligne diffère légèrement.
  Compatible avec une **scale d'activation (half) décalée d'un ulp** pour un bloc.
- Groupe B (`unequal` ~1742..1845, `max_abs` ~1e-4..4e-3) : trous compatibles avec des poids
  nuls. Compatible avec **un ou quelques octets q d'activation qui changent** (franchissement
  de seuil de quantification).

Causes possibles non vérifiées :

1. Conversion SF → HF côté HTP (`hvx_vec_f32_to_f16_shuff`, quirk v81 : zéro exact → 2^-24)
   différente de notre `vstore_half_rte` ; changerait la scale half une fois sur ~2048.
2. `hx_qf` OpenCL divergeant sur un cas rare (signe, R/Q, in-exactitude) non couvert par les
   tests hôte existants.
3. Sigmoid/SwiGLU : notre chaîne QF32 a été relue ligne à ligne contre `hvx_vec_sigmoid_f32x4`
   (v81) sans divergence trouvée. Le combo00 (sigmoid FP32) fait pourtant moins d'erreurs,
   ce qui peut être une coïncidence numérique ou un signe d'un bug rare dans `hx_qf`.

## 4. Travail restant recommandé

1. Valider `hx_qf` C contre une implémentation QEMU indépendante sur des séquences signées
   (add, mul, sigmoid complète), pas seulement sur des cas positifs.
2. Tester la conversion HF sur toutes les scales d'activation possibles (mesurer les cas
   « half tie » et le quirk zéro).
3. Faire tourner les sondes par étage (gate/up/silu/swiglu) en `resident_oracle` pour localiser
   la première divergence avant la quantification Down.

## 5. Verdict

- HX59 QF32 n'est pas prêt pour le débit : exactitude incomplète et coût 2,5× supérieur au HTP.
- La priorité de débit reste le HTP (K3 / p_min 0,70 / W76) et la réduction des 145 ms par étape.
- Aucun gain tok/s GPU n'est revendiqué.
