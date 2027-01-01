# 147 ? HX77-B : pr?lecture adaptative 0.5.16.1 port?e et mesur?e (premier essai)

Date : 2027-01-02. Branche moteur d?di?e : `codex/hx77-adaptive-prefetch-20270102`.

## 1. Prompt 9 officiel et baseline compl?te

Prompt 9 officiel (processus frais, APK officielle, config d?faut) : **16,66 tok/s valid?s**.
M?diane des 9 prompts de la m?me session = 14,96 ; en int?grant le prompt 9 (processus
frais) la m?diane des 10 valeurs est **15,12 tok/s** contre **13,88** pour le fork R00
(soit **+8,9 %** c?t? officiel ; r?serve : prompt 9 hors session et configuration
effective officielle non logu?e).

## 2. Correctif natif HX77-B

Fichier modifi? : `src/llama-moe-adaptive-prefetch.h` (fork 580 l. ? officiel 691 l.,
+180/?69), port? depuis le tag `v0.5.16.1` (commit `0cd6f2af`). Apports :
- m?trique `pf_saved_share = pf_used/(pf_used+demand_misses)` au lieu de `pf_used/unique` ;
- seuils r?vis?s (self_hit 93,5?95 %, step-up miss 8?10 %) ;
- cooldowns dwell 0?4 + backoff exponentiel anti-flip du graphe HTP ;
- wake froid rapide (?22 % miss).

Compilation : `ninja -C .tmp/b libmobiinfer.so` OK ; APK debug compil?
(`gradlew :app:assembleDebug --offline`, BUILD SUCCESSFUL) et archiv? dans
`I:\temps\app-debug-hx77-adaptive.apk`. Commit moteur :
https://github.com/gat45/Mobiinfer-Fix/commit/93634b1c

## 3. Mesure native (CPH2747, 10 prompts, 128 jetons, seed 42, T=0, profiler OFF)

| Run | M?diane valid?e | Min | Max |
|---|---:|---:|---:|
| Fork HX65 R00 (r?f?rence) | 13,88 | 11,77 | 18,65 |
| Fork + HX77-B (APFIX10) | **14,40** | 11,56 | 18,40 |

?cart : **+0,52 tok/s (+3,7 %)** sur une passe unique non altern?e.
Limites : pas encore de A/B/B/A ni de v?rification des tokens identiques pour ce run,
ni d?oracle num?rique ; la variance thermique peut expliquer une partie de l??cart.
? confirmer par campagne altern?e 10 prompts ? r?p?titions avant de conclure.

D?tail APFIX10 : 16,44 / 14,33 / 13,23 / 11,56 / 14,46 / 12,63 / 18,40 / 15,74 / 12,61 / 15,12.

## 4. ?tat

- T?l?phone restaur? sur l?APK officielle, `runtime.json` d?faut, `debug_env.properties` absent.
- `jniLibs` de `hexora-hx64` restaur?s depuis la sauvegarde HX65.
- Prochaine ?tape : validation crois?e A/B/B/A du correctif, puis HX77-C (`SPEC_DEPTH` /
  `SPEC_PRUNE`) et comparaison de l?ordre des horizons HX65.

## 5. Validation A/B/B/A (2027-01-02)

R?alis?e sur CPH2747 avec les deux APK (A = fork HX65 `app-debug-hx65-test.apk`,
B = HX77-B `app-debug-hx77-adaptive.apk`), 10 prompts, 128 jetons, seed 42, T=0,
profiler OFF, config d?faut, ordre A1/B1/B2/A2.

| Run | M?diane valid?e | Min | Max |
|---|---:|---:|---:|
| A1 (HX65) | 13,942 | 11,77 | 18,68 |
| B1 (HX77-B) | 13,779 | 11,60 | 18,74 |
| B2 (HX77-B) | 13,972 | 11,79 | 18,48 |
| A2 (HX65) | 13,455 | 11,52 | 17,93 |
| **Moyenne A** | **13,698** | | |
| **Moyenne B** | **13,876** | | |

- Diff?rence m?diane par prompt (moyenne A1/A2 vs B1/B2) : **+0,177 tok/s (+1,3 %)**
- Diff?rence moyenne : +0,155 tok/s
- Prompts en progression : **8/10** ; r?gressions : 2/10 (prompts 4 et 5 ? ?0,01/?0,02)
- ?carts individuels : +0,20 / +0,22 / +0,25 / +0,05 / ?0,02 / ?0,01 / +0,30 / +0,32 / +0,16 / +0,09

Conclusion : le gain de +3,7 % de la premi?re passe ?tait surestim? ; l?A/B/B/A confirme
un gain **faible mais coh?rent (~+1,3 %)**, insuffisant pour expliquer l??cart avec
l?officielle (15,12 vs 13,88, ~+8,9 %). Les donn?es brutes sont dans
`I:\temps\hx76_matrix.json` (labels ABBA_A1/B1/B2/A2). Appareil restaur? sur
l?APK officielle, configuration par d?faut.

