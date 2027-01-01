# 142 ? HX66 : comprendre l'?cart de pr?diction avant d'accuser le pr?dicteur

Date : 2027-01-01. Branche `codex/hx65-integration-20270101`.
?tat : R07?R15 corrig?s dans `ded775cb` (l'audit portait sur `374c546c`) ; tests
`tools/test_hx66_shadow.py` **14/14 PASS**.

## 1. D?composition de l'?cart (701 ?tapes verify, 10 prompts)

| Mod?le | R? | RMSE | MAE | P95 |
|---|---:|---:|---:|---:|
| Explicatif `tok + miss` (post-?tape) | **0,952** | 6,22 ms | 4,23 ms | 10,91 ms |
| `tok` seul (connu avant) | 0,316 | ? | ? | ? |
| Causal `tok + prev_miss_ema + prev_miss + prev_iv` | ? | 21,91 ms | 16,31 ms | 46,31 ms |
| Persistance `prev_iv` | ? | 31,33 ms | 23,46 ms | 63,50 ms |
| EMA intervalle | ? | 26,50 ms | 20,59 ms | 52,01 ms |
| M?diane | ? | 36,20 ms | 26,20 ms | 70,50 ms |

**Le d?calage 6,22 ? 21,91 ms vient de `miss`, pas du code** : `tok+miss` explique
95,2 % de la variance, `tok` seul 31,6 %. Or `miss` est peu pr?visible par l'historique :
?cart-type 30,73, corr?lation `prev_miss` 0,499, RMSE prev_miss 30,65, RMSE EMA 28,15
(quasi aucune r?duction). Le pr?dicteur causal est donc limit? par l'absence de signal
sur les experts/MISS futurs, pas par une erreur d'impl?mentation.

## 2. Effet des choix de mesure / configuration

- **Fronti?res de requ?tes** : avec `--split-gaps` (10 requ?tes) MAE causale 16,31 ms ;
  sans d?coupage (1 requ?te, EMA continue) MAE 17,29 ms, RMSE 23,70 vs 21,91 ms.
  L'?cart de ~6 % vient uniquement de l'hypoth?se de fronti?re (le logcat n'a pas
  d'identifiant de requ?te natif) : ? fixer par instrumentation native, pas par le mod?le.
- **Phase** : `verify` est inf?r?e par `tok>1` + label natif ; le format logcat ne porte
  pas de phase explicite. ? confirmer par RT2/trace native.
- **`tok`** : largeur DFlash2 suppos?e planifi?e avant v?rification ; non prouv? par
  instrumentation (R15 ouvert).
- **Outliers** : seuils calcul?s sur le train, retir?s du train seulement, test conserv?
  (R07?R13 corrig?s et test?s ; F1=0.0 si invalide).
- **RT2** : ?v?nements lossless (rows, ordre, doublons conserv?s, couche 0..39 valide) ;
  `request_id` absent du format RT2 (n?cessite sidecar serveur).

## 3. Conclusion : o? chercher le gain

1. Ne pas retoucher la r?gression lin?aire : elle est d?j? au plafond de ce que
   l'historique des dur?es peut expliquer.
2. Instrumenter le **LES natif** de MobiInfer par couche (`(layer, expert)`) :
   `les_predicted`, `les_requested`, `les_true_positive`, `les_false_positive`,
   `les_false_negative`, `les_already_resident`, `pf_on_time`, `pf_late`,
   `pf_evicted_unused`, `pf_demand_blocked_ns`, `pf_bytes_wasted`, `pf_saved_ns_est`,
   `les_compute_ns`, `les_memory_bytes`, ventil?s par requ?te/phase/largeur DFlash2.
   Le fork poss?de d?j? `n_pred_published`, `pf_used`, `pf_wasted` (totaux), mais pas
   le rappel par couche ni la s?paration pr?diction / admission / transfert / ?viction.
3. Corriger d'abord les causes de mesure (request_id, phase native, tok planifi?,
   ?ch?ance HTP) avant de conclure sur le pr?dicteur ou le code.
