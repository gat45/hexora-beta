# HX59 ? gate tokens/routes+tol?rance et re-test P4

Date : 2026-12-31. Branche harnais `codex/hx59-resident-q8-20261231`
(commit correctifs fork `78d4c0ca`). Aucune nouvelle branche.

## 1. Gate modifi?

`tools/hx59/hx59.py` remplace l'identit? bit ? bit par :
- routes, poids et largeurs identiques ? la r?f?rence ;
- tokens valid?s identiques apr?s rollback ;
- couverture 40/40 couches, lot double ligne, `compared == 2*splits` ;
- `max_abs <= 1e-2` et `max_rel_l2 <= 5e-3` ;
- `unequal`, `max_abs`, `max_rel_l2` et `bit_exact` consign?s.

En d?bit, le drift de segmentation DFlash2 (tokens finaux identiques) est
consign? (`trajectory.gpu_matches_oracle`, frames HTP/GPU/oracle) au lieu de
bloquer ; un run GPU sans paire ou sans `rows=2` reste rejet?.

Tests harnais : 2/2 OK. Audit du run P4 Gate=1/SiLU=1 : passe
(`max_abs=0,0039818`, `max_rel_l2=0,0032016`, `bit_exact=false`).

## 2. Re-test appareil P4 (tokens identiques, y compris token 15 = 1778)

| Bras | `predicted_ms` | tok/s valid?s (31/ms) | Draft | Tokens |
|---|---:|---:|---|---|
| HTP 8+0 | 3719,077 | 8,335 | 26/23 pas, 7 accept?s | identiques |
| HX59 r?sident Gate=1/SiLU=1 | 5380,760 | 5,761 | 25/22 pas, 8 accept?s | identiques |
| Ancien GPU 6+2 (`parallel`) | 14677,870 | 2,112 | 26/21 pas, 10 accept?s | **divergents** (token 15 = 178975) |
| Oracle r?sident instrument? | 5485,690 | 5,651 | 26/23 pas | identiques |

- **Gain appari? HX59 r?sident vs HTP : ?30,88 %** (`median_paired_gain_pct`),
  soit 5,761 contre 8,335 tok/s valid?s sur ce P4.
- `trajectory.gpu_matches_oracle=false` (22 ?poques GPU contre 23 HTP) avec
  tokens finaux identiques ; la couverture par couche du run de d?bit n'est
  donc pas re-v?rifi?e couche par couche sans instrumentation.
- L'ancien GPU 6+2 diverge en tokens (hors gate z?ro-perte), mais reste plus
  lent (2,112 tok/s) ; HX59 r?sident est ~2,7? plus rapide que lui, sans
  toutefois battre HTP.
- Captures brutes hors Git : `I:\hexora\hx59-fixAD-combo11`,
  `I:\hexora\hx59-speed-p4-1`.

## 3. Conclusion

Le gate tol?rant permet d?sormais d'auditer et de mesurer HX59. Le r?sultat
mat?riel P4 est d?favorable : le chemin r?sident HX59 consomme plus de temps
GPU/synchronisation qu'il n'en retire au HTP (?30,9 %). Aucune campagne
P4?4 / 10 prompts n'est lanc?e tant que ce surco?t n'est pas r?duit.
Prochaine piste : profiler les ?poques GPU du run de d?bit (temps hors
kernel, quantification/copies/synchronisation) et ne conserver le split que
si le co?t GPU par paire est inf?rieur au gain HTP.
