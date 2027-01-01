# HX59 — émulation QF32 étendue dans le noyau OpenCL

Date : 2027-01-01. Aucune sauvegarde, poids, branche historique ni réglage
thermique modifié. Aucun nouveau build ni essai appareil.

## 1. Modèle de référence

QEMU n'est pas exécuté : ses sources servent de modèle sémantique exact
(`target/hexagon/mmvec/hvx_qfloat.c`, `mmvec_qfloat.h`, `macros.h`,
`fpu/softfloat-parts-addsub.c.inc`, `fpu/softfloat.c`). L'émulation OpenCL
reproduit `parse_sf`/`parse_extqf32`, `fQFADD`, `fQFMPY`, `qfloat_round_ext_parts`
et `conv_sf_extqf32` avec des significands 64 bits en deux membres 32 bits
(portabilité OpenCL). Le bit implicite est le bit 63 (`DECOMPOSED_BINARY_POINT`).

## 2. Modifications (`Mobiinfer-Fix-hx59/src/hx45_kernel.inc`)

- Bloc d'émulation QF32 étendu (add/sub/mul SF et QF, conversion SF).
- `hx_gate_inverse` : chaîne exacte `hvx_vec_inverse_f32_guard` (approximation
  `0x7EEEEBB3 - bits`, 2 raffinements QF32, garde finie et `< 2^-100`).
- `hx_dot_impl` (branche `HX47_Q8`) et `hx59_dot` : somme accumulée en QF32
  (`v_sum_qf`), terme `(float)dot * (d * scale)` en SF, conversion SF unique.
- `hx_sigmoid` : chaîne v79 `hvx_vec_sigmoid_f32x4` (clamp [-85,18], magie
  `0x4b400000`, polynôme degré 4 et 3 Newton QF32, seuil `x > -85`).
- `hx_swiglu` : `QF32(g*u) * QF32(SF(sigmoid))`, seuil `g > -85`.
- `hx_gate2` et `hx59_pair` utilisent `hx_swiglu` sous `HX47_HVX_SILU` ;
  `hx_dot_impl`/`hx59_dot` utilisent l'accumulateur QF32 sous `HX47_Q8`.

## 3. Vérification hôte

- `tests/test_hx47_q8.py` : oracle hôte aligné sur le modèle QEMU (inverse,
  accumulation QF32, sigmoïde/SwiGLU), plus contrôles d'émulation contre IEEE
  FP32 hôte (aller-retour SF→QF32→SF, add/mul aléatoires ≤ 1 ulp).
- `tests/test_hx47_hx59.py` : cohérence des 4 variantes de macros.
- `python -m pytest -q tests/test_hx47_q8.py tests/test_hx47_hx59.py` :
  **4 passed**.
- Un bug de sign-extension (extraction du significand 25 bits) a été trouvé et
  corrigé par ces contrôles avant validation.

## 4. Chemins HTP confirmés dans les sources (2027-01-01)

- **SwiGLU production = GLU autonome, pas la fusion.** `product` est
  `ggml_swiglu_split` (`llama-graph.cpp` ~L2320) et le graphe MoE le passe
  aussi à l'op custon `hx47_collect` (`src/llama-moe-slot.cpp` ~L8827) :
  deux consommateurs. Or `HTP_TENSOR_FUSEABLE` n'est posé dans
  `htp-fusion.cpp` (~L1985) que si `ggml_node_has_n_uses(graph, i, 1)`, et
  `fuse_swiglu_mul_mat_id` (~L5865) exige
  `ggml_hexagon_tensor_is_fuseable(swiglu_out)`. La fusion
  `SWIGLU_MMID`/`SWIGLU_MM` (qui utiliserait `hvx_swiglu_f32x4_pure` ou
  `hvx_vec_swiglu_f32_x2_fast`, sigmoïde Padé/NR différente) est donc
  refusée. HTP exécute `HTP_OP_GLU_SWIGLU` (`glu-ops.c`) : chemin rapide
  mono-thread si `total_bytes <= 16384` (512x8 F32 = 16 KiB exactement),
  sinon `glu_f32_per_hvx` ; dans les deux cas `hvx_swiglu_f32_vec`
  (`glu-ops.c` L140-169) qui appelle `hvx_vec_sigmoid_f32x4` (v79+, sans
  tail : 512/32 = 16 vecteurs par rang, multiple de 4). C'est la chaîne
  émulée par `hx_sigmoid`/`hx_swiglu`. Conclusion de code, sans trace de
  décision de fusion relue dans un log appareil.
- **Quirk v81 `f32_to_f16(0)` = 2^-24.** `hvx_vec_f32_to_f16_shuff`
  (`hvx-base.h` L149-163) utilise sur `__HVX_ARCH__ >= 81`
  `Q6_Vqf32_equals_Vsf(v)` puis `Q6_Vhf_equals_Wqf32` ; un zéro exact
  donnerait `ds_f16 = 0x0001` (2^-24) au lieu de 0 (voir contournement
  `conv2d_f32_to_f16_shuff_z` et commentaire `conv2d-ops.c` L39,
  commit `1ab1ede1`). `quantize_row_f32_q8_compact_tiled` /
  `quantize_block_f32_q8_compact_tiled` n'appliquent pas ce
  contournement. Impact numérique **nul** pour le GEMV Q4_0 compact : ce
  cas n'arrive que si `d = peak/127 < 2^-100`, alors `vd_safe = 0`,
  `vd_inv = inverse_guard(0) = 0`, tous les `q = 0`, `v_sum = 0`, et le
  terme `v_sum * (scale_w * ds)` vaut 0 (0 * 2^-24 = 0). Notre noyau
  laisse simplement `scale = 0` ; ne pas comparer octet à octet les
  tampons d'échelles compacts sur v81 sans tenir compte de `0x0001`.
  Pour les valeurs normales le stockage half est RNE (`vstore_half_rte`
  côté OpenCL), cohérent avec HTP (document 75 : Gate/Up exacts à
  1 enregistrement près avant le correctif d'inverse Newton).
- **Stride des tuiles Q4_0 : 640 et non 576.**
  `htp_tensor_get_tile_padded_size(Q4_0) = align_up(576,128) = 640`
  (`htp-tensor.h` L195). Les kernels `tiled_vec_dot_q4_0_32x1/2` lisent
  les tuiles à `640*kt` sur les buffers HTP paddés ; les 512 codes + 32
  échelles occupent les mêmes offsets que dans nos tuiles de 576 octets
  du manifeste, les 64 octets de padding ne sont pas lus. Aucun écart
  numérique attendu.

## 5. Limites

- Aucun test sur appareil CPH2747 avec ce noyau QF32 : pas de validation
  bit-à-bit contre HTP (dernier résultat appareil antérieur, combo 1/1 :
  `unequal=171236`).
- Coût de l'émulation QF32 sur Adreno non mesuré (attendu : ralentissement
  supplémentaire par rapport aux 5,761 tok/s de `combo 1/1`).
- Les autres tests hôte du fork et le gate strict `unequal=0` restent à
  rejouer après reconstruction de la bibliothèque.
