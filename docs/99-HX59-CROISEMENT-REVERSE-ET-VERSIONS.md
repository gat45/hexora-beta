# HX59 — croisement reverse MobiInfer / versions précédentes / essai CPH2747

Date : 2026-12-31. Complète `docs/98-HX59-PREMIER-ESSAI-P4-20261231.md`.
Aucune sauvegarde, poids ou branche historique modifiés ; aucun nouveau build.

## 1. Sources comparées et correspondance

- Fork HTP courant : `I:\hexora\Mobiinfer-Fix-hx59\ggml\src\ggml-hexagon\htp`
  (identique à la source locale `I:\hexora\Mobiinfer-Android` tag v0.5.15 pour
  les fichiers du chemin MoE : SHA256 `hvx-inverse.h` `31c34c7fdf66`,
  `hvx-sigmoid.h` `160dc11ef919`, `hvx-quant.h` `bb57f6f75742`,
  `hvx-mm-kernels-tiled.h` `919b90a58cd1`, `glu-ops.c` `ee63b618a771`).
- Reverse 0.5.15 (`I:\hexora\reverse-mobiinfer-0.5.15\src-0516`) : fichiers
  différents sur des ops hors chemin MoE (GELU, Hadamard, Q5, etc.), mais les
  blocs utiles sont **byte-identiques** entre reverse et source courante :
  - `quantize_4x32_f32_to_i8_fp32` : identique (3 199 octets) ;
  - `tiled_vec_dot_q4_0_32x1` : identique (2 069 octets) ;
  - `hvx_vec_sigmoid_f32x4` : identique (5 467 octets) ;
  - `hvx_vec_inverse_f32` : identique (905 octets) ;
  - `hvx_swiglu_f32_vec` : identique (2 053 octets).
- Skel HTP : release officielle 0.5.15 `99abb153…` (1 764 200 o), ancienne
  base locale `b46ff452…` (1 646 856 o), build HX59 `6d58d592…` (1 646 824 o).
  L'essai CPH2747 compare donc notre noyau OpenCL à **notre skel HTP compilé**,
  pas au binaire release officiel ; la correspondance source est vérifiée, la
  parité binaire avec la release officielle n'est pas établie.

## 2. Écarts concrets noyau OpenCL vs HTP établi par le reverse

### A. Inverse Newton non appliqué à la quantification Down
- HTP : `quantize_4x32_f32_to_i8_fp32` appelle
  `hvx_vec_inverse_f32_guard(vd4_safe, …)` pour **chaque** bloc de 32 de toute
  activation quantifiée (entrée Gate/Up **et** entrée Down après SwiGLU).
- HX58/HX59 : `hx59_quant(..., uint gate)` fait
  `if(gate) inv=hx_gate_inverse(d);` ; pour Down l'appel passe `gate=0` et
  garde `inv=1.0f/d`. Le commentaire HX58 le disait explicitement :
  « Paired Gate/Up test only. Keep the original division for Down. »
- Conséquence : même en combo Gate=1/SiLU=1, la quantification d'entrée du
  Down reste hors modèle HTP. C'est une correction directe à faire avant toute
  conclusion d'irréductibilité.

### B. Accumulation des blocs Q8 en QF32 non reproduite
- HTP `tiled_vec_dot_q4_0_32x1/2` accumule les blocs k dans un vecteur QF32 :
  `v_sum_qf = Q6_Vqf32_vadd_Vqf32Vqf32(v_sum_qf, Q6_Vqf32_vmpy_VsfVsf(...))`
  puis convertit en FP32 **une seule fois** après la boucle.
- `hx59_dot` (et `hx_dot_impl` historique) fait `sum += (d*scale)*dot` en
  float à chaque bloc de 32 : arrondi après chaque bloc. Écart de modèle, pas
  seulement d'arrondi constant.

### C. SwiGLU / sigmoïde QF32 non émulés
- HTP `hvx_swiglu_f32_vec` : `gu = QF32(g*u)`, sigmoïde entièrement en QF32
  (polynôme degré 4 + 3 Newton QF32), puis
  `QF32(gu * sigmoid_qf32)` et conversion SF unique.
- `hx59_pair` avec HX58_SILU : `(g*u)*sig` en FP32 (arrondi après `g*u` puis
  après `*sig`), et `hx_sigmoid` fait chaque opération polynôme/Newton en
  FP32. Le commentaire HX58 le reconnaît : « FP32 remains an approximation of
  the final QF32 refinements ».
- `glu-ops.c` confirme l'ordre `(g*u)*sig` pour le chemin vectoriel (et
  `(g*sig)*u` seulement pour le tail), donc l'ordre HX58 est bon ; c'est la
  précision intermédiaire QF32 qui manque.

## 3. Croisement avec les versions précédentes

| Version | Preuve | Conclusion |
|---|---|---|
| HX47 Q8=1 (docs 75) | Gate/Up ~3 655/3 637 valeurs non identiques sur ~6,2 M, SiLU 3 032 642, Down 427 242, `max_abs=0,00214`, `rel_l2=0,276 %` | La parité stricte n'était déjà **pas** atteinte ; docs 75 : « Q8=1 améliore, mais ne valide pas le chemin GPU en production ». |
| HX58 (`72e3414d`) | Ajoute Newton Gate/Up + SiLU HVX ; tests hôte `test_hx47_q8.py` comparent à un oracle C++ FP32 séquentiel, `test_hx47_hx59.py` compare HX59 au noyau HX47 classique FP32 | Les tests valident l'implémentation contre elle-même, pas contre QF32 HTP ; aucune validation appareil HX58 n'avait été faite. |
| HX59 (`d7907c2d`) | Ajoute le chemin résident ; ne corrige pas la quantification Down ni l'accumulation QF32 | Résultats appareil des 4 combinaisons : échec `exact_on_hits`, cohérent avec les deux écarts ci-dessus. |

Résultats HX59 rappelés (même P4, tokens et routes identiques, 525 splits,
1 050 rangs comparés, couverture 36/40) :

| Combo Gate/SiLU | Lignes non identiques | `max_abs` | `max_rel_l2` |
|---|---:|---:|---:|
| 0/0 | 37 | 0,02857 | 0,6765 % |
| 1/0 | 35 | 0,001290 | 0,1858 % |
| 0/1 | 70 | 0,02857 | 0,6765 % |
| 1/1 | 68 | 0,002805 | 0,1552 % |

Le combo 1/1 réduit l'erreur d'un facteur ~4,4 sur `max_rel_l2` par rapport
à 0/0, mais l'écart reste non nul ; l'absence de correction Down (A) et de
QF32 (B/C) explique pourquoi le gate strict reste rouge.

## 4. Corrections à faire, dans l'ordre

1. **Quantification Down** : appliquer l'inverse Newton HTP à tout bloc de 32
   (Gate/Up et Down) quand le mode parité HX59 est actif ; mettre à jour les
   tests hôte pour comparer Down au même modèle.
2. **Accumulation** : reproduire l'accumulateur QF32 (ou démontrer par
   comparaison reverse/émulation qu'une accumulation compensée/double est
   équivalente) ; sinon documenter la borne d'écart.
3. **SwiGLU/sigmoïde** : émuler les arrondis QF32 intermédiaires, ou acter une
   gouvernance de gate non bit-exact (tokens/logits) — sans présenter cela
   comme une identité bit à bit.
4. **Couverture 40/40** : rafraîchir les paires résidentes au miss (simulation
   sur routes réelles : 40/40 couches, 1 204 hits/1 720 lignes avec mise à
   jour partielle) et adapter l'audit HX59 aujourd'hui limité à un seed unique
   par couche.

Aucun de ces points ne nécessite de nouvelle branche : tout reste sur
`codex/hx59-resident-q8-20261231` (fork et harnais).
