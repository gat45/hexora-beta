# 135 ? HX66 : architecture profiler + pr?dicteur + ordonnanceur + gouverneur m?moire

Date : 2027-01-01. Statut : architecture cible et outil d'ombre CPU livr? ; aucun
changement du chemin critique. HX65 reste d?sactiv? par d?faut.

## Cha?ne cible

```
UFS (lecture poids) + DDR (copie/cache) + HTP (calcul MoE)
        -> Profiler synchronis?
           (UFS / memcpy / sync / HTP, RAM / DMA-BUF / cache / temp?rature / fr?quences,
            DFlash2 / acceptation / rollback / tokens valid?s)
        -> Pr?dicteur HX66
           CPU : mod?le de co?t statistique (mode shadow)
           GPU : pr?diction asynchrone multi-horizon N+1, N+2, N+4, N+8
           HTP : ?tat du calcul et ?ch?ances des experts
        -> Ordonnanceur adaptatif
           priorit? lectures, admission/?viction cache, prefetch s?lectif,
           double tampon, adaptation DFlash2, GPU seulement si gain net positif
        -> Gouverneur m?moire
           nominal 7?8 Go, max 10 Go, cache unique, aucune duplication des poids,
           contr?le allocations CPU/GPU/HTP
        -> Validation
           oracle num?rique 40 couches, identit? des tokens, Blood DFlash2 v2,
           10 prompts x 6 r?p?titions, avant/apr?s, objectif final 40 tok/s
```

## Base mesur?e CPH2747 (rappel docs 131?134)

| Poste | Mesure r?elle |
|---|---|
| RAM process `:qwen` | PSS 283 Mio ; DMA-BUF syst?me 8,76 Go ; total moteur estim? ~9,05 Go |
| Co?t lecture UFS (latence critique) | 34,28 s / 89,05 s (~38,5 %) |
| Copie CPU (`memcpy` bounce) | 2,49 s (~2,8 %) ; `copy_bytes = 2 x bytes` |
| Attente `wait_b` expos?e | 29,86 s (33,5 %) |
| I/O recouverte `hidden` | 6,81 s (7,7 %) |
| Z?ro-copie directe | KO : `errno=14 EFAULT VM_PFNMAP/ION`, bounce align? |
| `pf_used / pf_pub` | ~53,5 % ; gaspillage ~46 % |
| HX66 shadow CPU | `T = 70,86 + 4,10*tok + 0,96*miss`, RMSE 7,13 ms, MAE 4,47 ms, P95 13,6 ms |
| D?rive t?moin | -1,1 ? -3,2 % selon passes (thermique/ordre non s?par?s) |

## HX66-A : outil shadow CPU livr?

`tools/hx66_shadow.py <logcat.txt> [--json]` :
- parse les ?tapes `[moe-ssd]` (`span=1`, `tok` 1..4, `miss`, `interval_ms`) ;
- ajuste `T_ms = c0 + c1*tok + c2*miss` ;
- calcule RMSE/MAE/P95 apparents et validation holdout temporelle ;
- aucune ?criture moteur, aucune modification de l'inf?rence.
Exemple v?rifi? sur `E:\temp\opencode\hx65_base_logcat.txt` : 707 ?tapes, RMSE 7,13 ms,
MAE 4,47 ms, P95 13,6 ms ; holdout temporel MAE 4,29 ms, P95 11,3 ms.

## Gouvernance et ?tapes

1. HX66-A : profiler synchronis? UFS/copie/sync/HTP + RAM/DMA-BUF/temp?rature/fr?quence
   (compl?ter les compteurs q4io d?j? pr?sents : `sum_max_read_ns`, `sum_max_copy_ns`,
   `wait_b`, `hidden`, `copy_bytes`, DMA-BUF, temp?ratures).
2. HX66-B/C : pr?dicteur CPU shadow (livr? en offline) puis pr?diction de chute ?
   N+1/N+2/N+4/N+8 ; ?valuation erreur/pr?cision/rappel avant toute action.
3. HX66-D/E : priorit? par ?ch?ance, double tampon adaptatif ; mesurer `wait_b` et
   `hidden` s?par?ment.
4. HX66-F : pr?dicteur GPU asynchrone uniquement si co?t total < gain UFS ?conomis? ;
   comparer CPU seul / GPU / mixte.
5. HX66-G : gouverneur m?moire nominal 7?8 Go, plafond 10 Go, cache unique.
6. HX66-H : adaptation DFlash2 (p_min/n_max selon acceptation) sans divergence.
7. Validation finale : 10 prompts x 6 r?p?titions ABBA, oracle 40 couches (routage + tenseurs),
   Blood v2, identit? SHA-256 des IDs, avant/apr?s ; 40 tok/s reste un objectif non atteint.
