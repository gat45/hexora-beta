# 138 ? HX66-A1 : corrections A1-01 ? A1-12 et m?triques honn?tes

Date : 2027-01-01. Branche `codex/hx65-integration-20270101`.

## Corrections appliqu?es

| ID | Correction |
|---|---|
| A1-01 | Phase explicite : `verify` (DFlash2), `single` (decode 1 jeton), `prompt` (prefill >4) ; `--phase` |
| A1-02 | `verify` identifi? explicitement (tok 2..4, batch de v?rification DFlash2), label natif conserv? |
| A1-03 | EMA calcul?e sur la chronologie compl?te avant filtrage ; les features ne d?pendent que du pass? |
| A1-04 | Identifiants de requ?te (`request`) d?tect?s aux ruptures de s?quence ; EMA r?initialis?e par requ?te |
| A1-05 | `ema_ready` explicite (plus de `ema == 0` comme marqueur) |
| A1-06 | Seuils d'outliers (Q3+3?IQR) calcul?s sur le train uniquement |
| A1-07 | `--robust` retire les outliers du train seulement ; **toutes** les ?tapes de test sont conserv?es |
| A1-08 | Validation leave-one-prompt-out (`lopo`) sur les 10 requ?tes + holdout temporel |
| A1-09 | Features causales : `tok` (largeur planifi?e connue avant v?rification), `prev_miss_ema`, `prev_miss`, `prev_interval` ; aucune valeur future |
| A1-10 | Baselines causales compar?es : m?diane, persistance, EMA d'intervalle |
| A1-11 | Test d'invariance temporelle : modifier le futur ne change pas les features pass?es |
| A1-12 | Parseur RT2 (`parse_rt2`/`rt2_report`, `--route-trace`) : experts uniques par ?poch VERIFY et nouveaux vs pr?c?dent |

Tests : `tools/test_hx66_shadow.py` ? **6/6 PASS** (phases/requ?tes, EMA, robust/test outliers,
fuite temporelle, LOPO/baselines, singularit? + RT2).

## M?triques r?elles (logcat 10 prompts base, 701 ?tapes verify, 10 requ?tes)

Holdout temporel (350 train / 351 test) :
| Mod?le | RMSE | MAE | P95 |
|---|---:|---:|---:|
| Explicatif (tok+miss) | 6,22 ms | 4,23 ms | 10,91 ms |
| **Causal (tok, EMA, prev_miss, prev_iv)** | **21,91 ms** | **16,31 ms** | **46,31 ms** |
| Persistance (`prev_iv`) | 31,33 ms | 23,46 ms | 63,50 ms |
| EMA intervalle | 26,50 ms | 19,59 ms | 52,01 ms |
| M?diane | 36,20 ms | 26,20 ms | 70,50 ms |

D?tection lente (>154,4 ms) causale : pr?cision **0,712**, rappel **0,575**, sp?cificit?
**0,939**, F1 **0,636** (42 TP / 17 FP / 31 FN / 261 TN).

Leave-one-prompt-out (10 folds) : MAE **15,07 ms**, RMSE 22,05 ms, P95 42,75 ms ;
pr?cision 0,683, rappel **0,389**, sp?cificit? 0,979, F1 0,496. Le pr?dicteur causal
reste au-dessus des cibles (<12 ms RMSE, rappel >85 %) : HX66-B doit pr?dire les
experts/MISS ? partir du routage et de l'historique avant l'?tape.
