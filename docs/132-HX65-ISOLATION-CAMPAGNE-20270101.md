# 132 ? HX65 : campagne d'isolation PIECE_KIB / TRANSITIONS / io_threads / O_DIRECT

Date : 2027-01-01. APK : `E:\temp\opencode\app-debug-hx65-test.apk` (fork
`codex/hx65-integration-20270101`, `df3f1993`). K3 / p_min 0,70 / W=76, 128 jetons,
prompts 2 (Python, forte I/O) et 4 (?toile, faible acceptation), 1 passe par variante,
profilage actif + `debug.mobiinfer.q4_io_timing=1`, runtime.json restaur? ? l'identique
(`{"draft_n_max":3,"draft_p_min":0.7}`), `debug_env.properties` retir?.

## R?sultats

| Variante | tok/s valid? p2 / p4 | m?diane | somme pr?d ms | wait_b ms (%) | io ms | hidden ms | pf_pub/used/wasted (hit) | direct_ok | direct_fallback | Go lus | IDs |
|---|---|---:|---:|---:|---:|---:|---|---:|---:|---:|---|
| base_start | 12,93 / 13,03 | 12,98 | 19 564 | 7 179 (36,7 %) | 8 816 | 1 653 | 4228/2226/1981 (52,6 %) | 15 211 | 0 | 27,98 | r?f |
| piece128 | 13,27 / 12,80 | 13,04 | 19 489 | 7 180 (36,8 %) | 8 770 | 1 597 | 4209/2211/1977 (52,5 %) | 15 199 | 0 | 27,95 | identique |
| piece256 | 13,21 / 12,88 | 13,05 | 19 475 | 7 100 (36,5 %) | 8 694 | 1 603 | 4215/2204/1992 (52,3 %) | 15 218 | 0 | 27,99 | identique |
| piece512 | 13,01 / 12,97 | 12,99 | 19 549 | 7 099 (36,3 %) | 8 714 | 1 627 | 4280/2282/1978 (53,3 %) | 15 936 | 0 | 29,26 | identique |
| piece1024 | 13,01 / 12,79 | 12,90 | 19 694 | 7 193 (36,5 %) | 8 807 | 1 623 | 4284/2239/2028 (52,3 %) | 15 514 | 0 | 28,51 | identique |
| transitions | 13,17 / 12,72 | 12,95 | 19 628 | 7 262 (37,0 %) | 8 876 | 1 641 | 4265/2282/1963 (53,5 %) | 15 832 | 0 | 29,07 | identique |
| threads2 | 12,95 / 12,82 | 12,88 | 19 713 | 7 269 (36,9 %) | 8 867 | 1 606 | 4245/2256/1969 (53,1 %) | 15 837 | 0 | 29,08 | identique |
| threads4 | 12,81 / 12,71 | 12,76 | 19 905 | 7 295 (36,6 %) | 8 901 | 1 621 | 4264/2242/2004 (52,6 %) | 15 375 | 0 | 28,26 | identique |
| threads6 | 12,86 / 12,63 | 12,75 | 19 929 | 7 273 (36,5 %) | 8 891 | 1 634 | 4343/2313/2010 (53,3 %) | 16 030 | 0 | 29,43 | identique |
| odirect0 | 12,97 / 12,73 | 12,85 | 19 768 | 7 315 (37,0 %) | 8 886 | 1 580 | 4223/2218/1985 (52,5 %) | 15 218 | 0 | 27,99 | identique |
| base_end | 12,94 / 12,74 | 12,84 | 19 783 | 7 341 (37,1 %) | 8 910 | 1 576 | 4218/2207/1990 (52,3 %) | 15 228 | 0 | 28,00 | identique |

## Lecture

1. Tous les tokens sont **identiques** (SHA-256 complet des IDs, 11/11 variantes, 2/2 prompts).
2. **Aucun gain hors bruit** : d?rive base_start ? base_end = ?1,1 % (thermique/ordre).
   piece128/256/512/1024 = 13,04/13,05/12,99/12,90 vs base 12,98 ? +0,5 % max, non
   significatif avec n=2?1. `piece512` augmente m?me les octets lus (+4,6 %) et `direct_ok`.
   TRANSITIONS = 12,95 (? base). threads4/6 = 12,76/12,75 (?1,7 %), threads2 = 12,88.
   O_DIRECT=0 = 12,85 (pas de gain ; le chemin reste le m?me bounce).
3. **Z?ro-copie non d?montr?e** : sur `odirect0`, log `O_DIRECT direct-to-target: off
   (errno=14 Bad address, e.g. VM_PFNMAP/ION); using aligned scratch bounce`. Les
   compteurs `copy_bytes == bytes` pour toutes les variantes (14 155 776 octets copi?s
   pour 14 155 776 lus) : les lectures passent par le **tampon scratch + copie**, pas
   par une z?ro-copie direct-to-target. `direct_ok` compte les unit?s trait?es par le
   chemin direct/bounce, pas une z?ro-copie r?elle ; `direct_fallback=0` signifie
   seulement ? aucun span d?salign? n'a requis le fallback bufferis? ?.
4. Conclusion : l'int?gration HX65 est bien appel?e (piece/transitions/threads sont
   effectifs et sans changement de tokens), mais **aucune acc?l?ration r?elle n'est
   encore d?montr?e**. Les prochains essais doivent : corriger le chemin z?ro-copie
   direct-to-target (ou le d?clarer impossible pour rmem/ION), cibler `wait_b` avec un
   vrai recouvrement, et faire une campagne A/B B/A 10 prompts ? 6 r?p?titions pour
   trancher dans le bruit.

## Tests Blood v2

`blood check` OK. `blood test` bloqu? par le linker Windows (`clang-23 ... program not
executable`) : les tests Blood r?els restent ? ex?cuter sous Linux/WSL (non touch? ici).
Oracle num?rique 40 couches : toujours non ex?cut? (tokens identiques v?rifi?s, pas les
tenseurs interm?diaires).
