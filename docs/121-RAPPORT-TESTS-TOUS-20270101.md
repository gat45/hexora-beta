# 121 — Rapport de tests complets + QF32 HX59 sur CPH2747

Date : 2026-01-01. Dépôt `I:\hexora\hexora-hx59`, fork
`I:\hexora\Mobiinfer-Fix-hx59`, appareil CPH2747 (`3B15BK0067A00000`).
État final : APK officielle HTP restaurée et saine ; aucun fichier de test laissé
dans l'app.

## 1. Tests hôte — résultats

| Suite | Commande | Résultat |
|---|---|---|
| Backend Node | `cd backend && node --test` | **88/88 pass** |
| Outils Python (top-level) | `python -m unittest discover -s tools -p "test_*.py"` | **7/7 pass** |
| HX54 | `unittest discover -s tools/hx54` | **6/6 pass** |
| HX57 | `unittest discover -s tools/hx57` | **34/34 pass** |
| HX59 | `unittest discover -s tools/hx59` | **4/4 pass** |
| HX61 | `unittest discover -s tools/hx61` | **6/6 pass** |
| HX57 natif | `python tools/hx57/native/test_native.py` | **pass** (64/64 vecteurs) |
| Profil HX | `python tools/hx_profile40.py artifacts/cache_oracle_20261230/routes_pager_persistent` | **rc=0** |
| Playwright | `cd e2e && npm test` | **16/16 pass** (desktop + mobile, 27 s) |
| Fork HX59 ciblé | `pytest -q tests/test_hx47_q8.py tests/test_hx47_hx59.py` | **4/4 pass** |

Limites d'environnement constatées, non régressions du code :

- Suite fork élargie : **37 pass, 1 fail** (`test_hx47_replay` compile un fixture
  C++ avec `setenv`, absent du compilateur Windows) ; collecte impossible pour
  `test_q1_provenance.py` et `test_quant_arm.py` (`ModuleNotFoundError:
  tests.test_quant_rule_lint`, problème de package Python).
- `tools/blood_oracle` (8 tests), `tools/hx51` (6) et `tools/hx52` (4) échouent
  car ils appellent `wsl.exe ... oracle` / `hx52`, absents dans cet
  environnement (exit 127) ; aucune modification WSL n'a été faite.

## 2. Correctif trouvé pendant l'essai appareil

Le premier essai HX59 QF32 sur CPH2747 échouait au premier pas :

```text
[moe-ssd] step-error: layer=0 what=OpenCL -11
process_ubatch: MoE slot runtime reported step error: layer 0: OpenCL -11
```

`-11` = `CL_BUILD_PROGRAM_FAILURE`. Cause : le noyau OpenCL utilisait le nom de
variable **`half`**, réservé comme type OpenCL (`cl_khr_fp16`). Les tests hôte
Python ne le voyaient pas. Vérification avec clang OpenCL :

```text
E:\temp\opencode\hx45_kernel_build.cl:330:22: error: expected identifier or '('
  330 |     uint integer_lo, half, sticky;
```

Correctif appliqué dans `src/hx45_kernel.inc` (lignes 330–346 et 474–494) :
renommage de la variable `half` en `midbit` (aucun changement sémantique).
`clang -x cl -cl-std=CL1.2 -fsyntax-only` avec `-DHX59=1 -DHX47_Q8=1
-DHX47_HVX_GATE=1 -DHX47_HVX_SILU=1` passe ensuite (rc=0). Rebuild
`mobiinfer` OK ; `tests/test_hx47_q8.py` + `tests/test_hx47_hx59.py` : 4 pass.

## 3. Essai HX59 QF32 sur appareil

APK de test : `E:\temp\opencode\df-gpu-test\app-debug-hx59-qf32-v2.apk`
(fork HX59 + QF32, libs fraîches). Captures hors Git :
`I:\hexora\hx59-qf32-v2-20270101`. Protocole : prompt P4, 32 jetons,
température 0, seed 42, `cache_prompt=false`, bras HTP / GPU / oracle / référence,
`HX47_CACHE_SLOTS=160`, runtime `cache_slots=132` (virt_W=160).

### 3.1 Tokens et vitesse

| Bras | tokens | `predicted_ms` | tok/s natifs (N=32) | tok/s validés (N−1=31) | draft | tokens vs réf. |
|---|---:|---:|---:|---:|---|---|
| référence | 32 | 3 673,113 | 8,712 | 8,440 | 7/26, 23 pas | — |
| oracle QF32 | 32 | 9 448,445 | 3,387 | 3,281 | 7/26, 23 pas | identiques |
| HTP (`baseline`) | 32 | 3 685,008 | 8,684 | 8,412 | 7/26, 23 pas | identiques |
| GPU HX59 QF32 | 32 | 9 218,999 | 3,471 | 3,363 | 7/26, 23 pas | identiques |

Correction de comptage (revue 2027-01-01) : les deux compteurs sont distincts —
`native_tps = N × 1000 / predicted_ms` et
`validated_tps = (N−1) × 1000 / predicted_ms`. Les anciennes valeurs 8,684 et
3,471 étaient des débits **natifs**, pas des débits validés.

- `median_paired_gain_pct = -60,03 %` (GPU QF32 vs HTP).
- `trajectory.htp_matches_oracle = true`, `gpu_matches_oracle = false`
  (segmentation des pas différente, tokens finaux identiques).
- Ratios corrigés : QF32 est **2,50× plus lent que HTP** (8,684 / 3,471) et
  **1,66× plus lent que l'ancien HX59** (5,761 / 3,471), soit **−39,75 % de
  débit** contre l'ancien HX59 (et non « 2,5× plus cher que l'ancien HX59 »).
- L'émulation QF32 reste très loin de HTP et ne doit pas être retenue pour le débit.

### 3.2 Gate numérique

| Métrique | Valeur QF32 v2 | Rappel combo 1/1 sans QF32 |
|---|---:|---:|
| couverture couches | 40/40 | 40/40 |
| splits / lignes comparées | 886 / 1 772 | 886 / 1 772 |
| taux de fallback | 834 | — |
| `unequal` | 169 188 | 171 236 |
| `max_abs` | 0,00398182869 | 0,0039818 |
| `max_rel_l2` | 0,00320162935 | 0,0032016 |
| `bit_exact` | **false** | false |
| gate | `token_route_tolerance` (passe) | gate tolérant passe |

Conclusion : l'émulation QF32 **ne franchit pas le gate strict `unequal=0`** ;
elle réduit très légèrement `unequal` (171 236 → 169 188) mais `max_abs` et
`max_rel_l2` restent identiques. Il reste donc au moins une source d'écart non
couverte par cette émulation (ou un bug résiduel dans l'implémentation QF32 /
une autre chaîne HTP). Les tokens restent identiques après rollback.
La trajectoire GPU diffère de l'oracle (`gpu_matches_oracle=false`) : la
première divergence reste à localiser, par ordre de priorité, dans la
déquantification Q4_K/Q6_K, l'ordre des accumulations HVX, les arrondis
intermédiaires, la fusion Gate/Up, l'approximation SiLU, la réduction pondérée
des huit experts et la conversion finale QF32 → FP32.

## 4. État appareil restauré

- `jniLibs` restaurés depuis
  `E:\temp\opencode\jniLibs-official-backup-20270101` (37 fichiers, aucun
  `libhx39-opencl.so` ni `libggml-opencl.so`).
- APK officielle reconstruite et installée ; `runtime.json` remis à
  `{"draft_n_max":3,"draft_p_min":0.70}` ; `debug_env.properties` absent ;
  fichiers `hx59-*.hxt` supprimés.
- Vérification réelle : `/health` → `ok`, `2+2=4`, `HTP0 model buffer size =
  236.32 MiB`, ABI HTP **9**, aucun HX56/HX59/OpenCL chargé, aucun processus
  résiduel.
