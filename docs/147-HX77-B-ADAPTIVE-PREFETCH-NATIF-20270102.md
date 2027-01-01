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
