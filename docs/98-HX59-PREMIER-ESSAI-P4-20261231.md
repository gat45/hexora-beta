# HX59 — premier essai P4 sur CPH2747 : gate oracle en échec

Date : 2026-12-31. Appareil : OnePlus 15 CPH2747 (`3B15BK0067A00000`).
Objectif : HTP + GPU coopératifs pour augmenter les tokens/s, sans perte de
précision. Aucun débit HX59 n'est revendiqué : le gate oracle a échoué avant
toute mesure comparative.

## 1. Branches et build

- Fork `Mobiinfer-Fix` : `codex/hx59-resident-q8-20261231` (`d7907c2d`).
- Harnais `hexora-oem` : `codex/hx59-resident-q8-20261231` (`f165cb55`).
- Worktrees : `I:\hexora\Mobiinfer-Fix-hx59`, `I:\hexora\hexora-hx59`.
- Aucune nouvelle branche ; sauvegardes/poids/branches historiques intacts.

Build ARM64 avec `GGML_HEXAGON=ON`, `HEXORA_HX45=ON`, `HEXORA_HX47=ON`,
`HX47_CACHE_SLOTS=160`, `HX45_HEADERS=E:/hexora/third_party/OpenCL-Headers`,
`HX47_RPC_HEADERS` projet, NDK 27.0.12077973, Hexagon SDK 6.6.0.0.
Skel DSP v81 compilé avec `HTP_LTO=full` et `htp-swiv.py`.
APK complet : 64 223 396 octets, 22 libs embarquées (21 `jniLibs` + OCR),
SHA256 `4282893f9458e2ec10e7f06a77942fdd4230ba2bdbce3a8809dbdf2666822964`,
installé à 17:03:58. Libs clés :

| Lib | Taille | SHA256 |
|---|---:|---|
| `libllama.so` | 5 454 392 | `5679826168CFA7CA558290592F9F1019BF269C951AFB507BA8827CC9B3C2B033` |
| `libmobiinfer.so` | 3 850 544 | `F6D6B864EF7DCFFE1D8D18CFF759AA7079C91A2E7407D93FD93A590AF1017E8F` |
| `libllama-common.so` | 3 890 816 | `E6C798C0415F81C123F185A042A0A2C5BC0AB764277A2BD74D728E347ACD956E` |
| `libggml-htp-v81.so` | 1 646 824 | `6D58D592025586ABE4AE0FE44EEFD2E7697160C5B30972530636A2A5BD4D6B32` |

Tests hôte : fork 11/11 OK (WSL, `TMPDIR` dans le worktree), harnais 2/2 OK.

## 2. Protocole P4 exécuté

- Prompt P4, `n_predict=32`, `temperature=0`, `seed=42`, `cache_prompt=false`,
  `return_tokens=true`, DFlash2 actif (`draft_verify_rows=26`, 23 pas,
  2 lignes de rollback), `HEXORA_DRAFT_P_MIN=0.65`.
- `HX47_CACHE_SLOTS=160`, runtime `cache_slots=132`, profil c0.
- Référence : `HEXORA_HX47_BENCH=htp`, `Q8=0`, `HX59=off`, trace TOP8.
- Oracle : `BENCH=resident_oracle`, `HX59=oracle`, `Q8=1`, combinaisons
  `(HX59_GATE, HX59_SILU)` = `(0,0)`, `(1,0)`, `(0,1)`, `(1,1)`, trace HX47T1.
- Captures brutes hors Git : `I:\hexora\hx59-smoke-combo{00,10,01,11}`.

## 3. Résultats réels sur appareil

| Combo Gate/SiLU | Lignes rangs GPU non identiques | Total rangs comparés | Valeurs différentes | `max_abs` | `max_rel_l2` | Couverture | Tokens |
|---|---:|---:|---:|---:|---:|---:|---|
| 0/0 | 37 | 1 050 | 72 271 / 2 150 400 | 0,02857 | 0,6765 % | 36/40 | identiques |
| 1/0 | 35 | 1 050 | 68 175 / 2 150 400 | 0,001290 | 0,1858 % | 36/40 | identiques |
| 0/1 | 70 | 1 050 | 134 799 / 2 150 400 | 0,02857 | 0,6765 % | 36/40 | identiques |
| 1/1 | 68 | 1 050 | 130 703 / 2 150 400 | 0,002805 | 0,1552 % | 36/40 | identiques |

Tous : `splits=525`, `rows=1720`, `fallback=1195`, `compared=1050`,
`dual_batches=193`, `seed_bytes=283 115 520`, `bytes=0`, `evictions=0`.
Routes et largeurs des 40 couches identiques à la référence pour les quatre
combinaisons (`ROUTE` et `BEGIN` comparés ligne à ligne).

Première divergence combo 0/0 : époque 4, couche 17, ligne 1, rang 0,
expert 86 — 2 045 / 2 048 valeurs différentes, `max_abs=6,22272491e-05`,
`rel_l2=1,062e-4`. Les écarts sont faibles (Q8/SiLU approximés en FP32 Adreno
vs QF32 Hexagon) et les tokens P4 restent identiques, mais le gate HX59 exige
`unequal=0`, `max_abs=0`, `max_rel_l2=0` : **échec, REVISE**.

Temps observés (oracle instrumenté, pas une mesure de débit) :
référence `predicted_ms=3780,042` (8,20 tok/s validés) ; oracles 5094, 5217,
5151, 4960 ms selon combinaison. Aucune comparaison de vitesse n'a été lancée.

## 4. Deux causes distinctes

1. **Couverture 36/40** : les 40 couches sont amorcées à l'époque 3 avec les
   experts de rangs 0–3 de la ligne 0 du premier passage (2 paires/layer,
   160 slots). Les couches 0, 1, 25, 38 ne revoient jamais deux de ces quatre
   experts dans les tokens suivants, donc aucun hit GPU. Les 40 couches ont
   bien `seed=1`, `seed_bytes=7077888` chacune. Une simulation hors ligne sur
   les routes réelles montre qu'un rafraîchissement partiel des paires au miss
   couvre 40/40 couches ; le protocole/audit HX59 actuel impose un seed unique
   par couche et doit être adapté si cette politique est retenue.
2. **Non-identité numérique** : même avec Gate=1/SiLU=1 (polynôme HVX +
   3 itérations Newton + ordre SwiGLU), le noyau OpenCL Adreno ne reproduit pas
   bit à bit les arrondis QF32 Intermédiaires Hexagon. Les 4 combinaisons
   échouent ; aucune ne peut passer `exact_on_hits`.

## 5. État téléphone et suite

Configs restaurées : `debug_env.properties` et `runtime.json` absents, aucun
processus `com.hexora.harness`/`:qwen`, aucun forward ADB résiduel.
Aucun nouveau build lourd ni nouvelle branche.

Suite possible (nécessite arbitrage) :
- soit conserver le gate strict et travailler à une émulation exacte du QF32
  Hexagon dans le noyau Adreno (non démontrée) ;
- soit redéfinir le gate de précision au niveau tokens/logits avec seuils et
  tests multi-prompts, ce qui est une décision de gouvernance explicite et ne
  doit pas être présenté comme une identité bit à bit ;
- dans les deux cas, corriger d'abord la politique d'amorçage (40/40 couches)
  et mettre à jour l'audit HX59 en conséquence.
