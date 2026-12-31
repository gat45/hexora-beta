# 70 - P0 instrumentation : compteurs decode_split, attentes reelles, sequences de prompts

Date : 2026-12-30 (soir). Appareil CPH2747, branche experimentale fork
`exp/p0-timing-mix-20261230` (commit `7a38d97d`, poussee sur
`https://github.com/gat45/Mobiinfer-Fix`). Branche de production
`feat/hx31-moe-telemetry` non modifiee ; HX47 de production non modifie ;
sauvegardes libs dans
`I:\hexora\reverse-mobiinfer-0.5.15\analysis\libs_before_p0_timing_20261230\`.

## 1. Compteurs exposes (fork experimental)

Les compteurs existants de `llama-moe-slot.cpp` / `llama-moe-slot-impl.h`
n'etaient pas dans la telemetrie. Ajout :
- `include/llama.h` : champs dans `llama_moe_io_telemetry`
  (`decode_split_layers_total/split/all_hit/all_miss`, `phase_a_slots`,
  `phase_b_slots`, `decode_split_io_ns`, `decode_split_wait_b_ns`,
  `decode_split_hidden_ns`, `decode_split_profile_enabled`, et les champs
  `decode_split_prof_*` : `a_pre_lock_ns`, `a_lock_wait_ns`, `a_plan_ns`,
  `a_launch_ns`, `a_lookahead_ns`, `a_commit_ns`, `b_lookahead_ns`,
  `b_wait_ns`, `b_finish_ns`, `b_write_ns`, `layers`, `split_layers`).
- `src/llama-moe-slot.cpp` : `fill_decode_split_telemetry()` copie les
  atomiques existants et `decode_split_prof` ; `src/llama-context.cpp`
  l'appelle dans `moe_get_io_telemetry`.
- `moe_runtime.h` + `moe_pressure_bridge.h` : champs dans `MoeWindowStats`
  et JSON `moe_stats` (`decode_split_*`, `decode_split_prof` objet).
- Aucune modification du chemin HX47 ni des seuils ; instrumentation passive.
- Build incremental `ninja mobiinfer` OK (243 taches), strip + copie
  `libmobiinfer.so` (3 839 752 o, SHA-256
  `B1017B594431EEB4EF7DA539557813F73845F0BED27BBF169CDA663D14964CC3`),
  `libllama.so`, `libllama-common.so`, `libomni.so`, `libmtmd.so` dans
  `harness/android-app/app/src/main/jniLibs/arm64-v8a/`, APK debug reconstruit
  et installe sur CPH2747. Les 5 bibliotheques ont ete rebuildees car
  `include/llama.h` change (a cause de la structure ABI).
- Telemetrie reelle verifiee sur telephone : les 11 cles `decode_split_*`
  sont presentes dans `/qwen/telemetry` (`moe_stats`).

## 2. Definition de `expert_demand_miss` (reponse a la question)

Code verifie dans `src/llama-moe-slot.cpp` :
- `expert_demand_miss` = `total_demand_miss()` = `demand_miss_sum`.
  Incrementee dans `process_record_and_log_layer()` par `pending.size()` :
  c'est le nombre **d'occurrences de demande d'experts non residentes au
  lookup**, cumulees par couche et par ubatch (y compris les demandes qui
  rejoignent un chargement deja en cours/prefetche). Ce n'est pas un nombre
  de lectures UFS.
- `miss` (`total_miss()` = `stats.n_miss`) est incremente uniquement dans le
  chemin de lecture reel (`llama-moe-slot-io.cpp`, `n_bytes` avec lui) ;
  `expert_pread_bytes` = `total_pread_bytes()` = `stats.n_bytes` (octets
  logiques lus par le slot runtime, pas les octets physiques UFS).
- D'ou a chaud : `expert_demand_miss` 3314-3360, `miss` 58-103,
  `pread` 103-182 Mio. Les demandes sont repetees a chaque pas/couche et
  beaucoup sont servies par prefetch/join/installation sans nouvelle lecture
  UFS ; le compteur brut surestime donc le cout I/O. Il faudra ajouter des
  sous-compteurs (hit prefetch, join, read-on-demand) pour aller plus loin.

## 3. Premieres mesures reelles des compteurs decode_split (P2, 64 jetons)

Deux sessions propres, profiler OFF (ordre ABBA dans
`artifacts/p0_profile_overhead_20261230.json`, runs 0 et 3) :

| Requete P2 | tps natif | split / layers | io ns | wait_b ns | hidden ns |
|---|---:|---:|---:|---:|---:|
| Froide (run 0) | 17,71 | 555 / 1240 | 1076,0 ms | 817,1 ms | 260,4 ms |
| Repetee (run 0) | 25,83 | 85 / 1240 | 143,8 ms | 102,8 ms | 41,1 ms |
| Froide (run 3) | 18,30 | 551 / 1241 | 1013,7 ms | 758,1 ms | 256,8 ms |
| Repetee (run 3) | 26,23 | 33 / 1241 | 84,0 ms | 69,6 ms | 14,4 ms |

Lecture importante : sur le chemin decode_split, l'attente **reellement
exposee** `wait_b` est ~**758-817 ms a froid** et seulement **70-103 ms a
chaud** ; le reste de `expert_wait_ns` (ex. 596 ms a chaud dans le meme run)
vient d'autres chemins (prefill, lookahead, installations hors decode_split)
et n'est donc pas recuperable par un simple recouvrement decode. Deja a
chaud, 14-41 ms de lecture sont masquees (`hidden`). Le plafond realiste
immediat cote decode est donc ~70-100 ms a chaud (et ~760-820 ms a froid),
pas les 571 ms du rapport 68 (qui melange prefill + decode).

Champs `decode_split_prof` (profiler actif, runs 1 et 2) :
- P2 froide : `a_pre_lock` 13,9-14,3 ms ; `a_lock_wait` 0,13 ms ;
  `a_plan` 7,7-9,1 ms ; `a_launch` 5,1-5,4 ms ; `b_wait` 758-799 ms ;
  `b_finish` 3,5-3,7 ms.
- P2 repetee : `a_pre_lock` 7,1-7,6 ms ; `a_lock_wait` 0,09-0,10 ms ;
  `a_plan` 0,27-0,30 ms ; `a_launch` 0,33-0,40 ms ; `b_wait` 54,6-67,2 ms ;
  `b_finish` 0,17-0,21 ms.

## 4. Cout du profiler (ABBA OFF/ON/ON/OFF, 2 sessions par etat)

| Etat | P2 froide tps | P2 repetee tps | `avg_step_ms` chaud |
|---|---:|---:|---:|
| Profiler OFF (n=2) | 18,01 | 26,03 | 79,08 ms |
| Profiler ON (n=2) | 17,84 | 26,24 | 78,40 ms |

Difference dans le bruit (+/-1 %) : le profiler `LLAMA_MOE_DECODE_SPLIT_PROFILE=1`
est utilisable pour les mesures sans penalty mesurable. Detail complet et
valeurs par run : `artifacts/p0_profile_overhead_20261230.json`.

## 5. Sequences de prompts (2 repetitions, profiler OFF)

But : distinguer reutilisation du prompt exact et residence generale des
experts. Chaque sequence = app redemarree, puis requetes dans l'ordre.
Resultats valides (les echecs sont notes) :
`artifacts/p0_timing_sequences_20261230.json`.

| Sequence | Requete cible | tps natif | pread Mio | split / layers | wait_b ms | hidden ms |
|---|---|---:|---:|---:|---:|---:|
| P2 -> P2 | 2e P2 | 24,73 (1 run propre) ; 26,23 (run prof ON) | 143-182 | 33-85 / 1240 | 70-103 | 14-41 |
| P1 -> P2 | 2e P2 | 18,21 (2 runs) | 2089 | 568 / 1240 | 847 | 259 |
| FIB -> P2 | 2e P2 | 19,38 (1 run valide) | 727 | 246 / 620* | 302 | 116 |
| SMS -> P2 | 2e P2 | 18,16 (2 runs) | 1844 | 521 / 1240 | 744 | 242 |
| P2 -> P1 -> P2 | 2e P2 | 20,25 (2 runs) | 1395 | 438 / 1240 | 572 | 200 |

\* run FIB partiel (une requete sur deux a echoue sur la limite memoire du
pool prefill, voir limites) ; `layers_total=620` = une partie des passes.

Conclusion intermediaire : le debit 26-28 tok/s n'est **pas** maintenu sur un
prompt different. P1->P2, SMS->P2 retombent a ~18 tok/s (proche du froid
17,7-18,3) ; FIB->P2 ~19,4 ; P2->P1->P2 revient a ~20,3 (residence partielle).
Cela confirme que la residence est tres dependante du prompt ; l'objectif
25 tok/s des la premiere requete n'est pas atteint.

## 6. Echecs rencontres (a corriger avant la matrice ABBA 6 reps)

Plusieurs requetes ont echoue avec le pool prefill partage :
`Shared MoE prefill pool could not allocate or map ... Memory safety limit
reached: 946 MiB available, 944 MiB reserved` (HTTP 503). Cela arrive apres
des redemarrages rapproches de l'app ; une session suivante passe. Aucun
processus externe tue, aucun flash. Il faut attendre la liberation memoire
ou retenter une session avant de compter une repetition valide ; les runs
echoues ne sont pas comptes dans les statistiques valides.

## 7. Traces S26 et prompt SMS issue 809 recuperes

- Dataset `woongkk/s26-moe-expert-io-trace` recupere dans
  `I:\hexora\reverse-mobiinfer-0.5.15\analysis\s26-moe-trace\` :
  `README.md`, `replayer/moe_replay.c`, `runs/IO07_p01/...
  phone_replay_gap.log`, `replay_trace.txt`, `meta.json` (les gros CSV
  `requests.csv`/`ufs_cmds.csv` ne sont pas encore telecharges). Le README
  confirme : Galaxy S26 Ultra SM8850, Qwen1.5-MoE-A2.7B, cache 2,10 Go,
  4 threads lecteurs, O_DIRECT, **aucune lecture pendant le calcul et aucun
  prefetch** ; le rejeu avec les vrais intervalles redonne le temps reel
  (+/-0,5 %), alors que le rejeu back-to-back sous-estime le run de 5-6 % et
  les lectures decode de 10-12 %. C'est un bon outil pour calibrer nos
  intervalles ; ce n'est pas le meme modele ni le meme cache que Qwen4.
- Prompt SMS exact de l'issue 809 recupere via l'API GitHub
  (`https://github.com/IPADS-SAI/Mobiinfer-Android/issues/809`, commentaire
  `8179057487`), avec le detail des conditions officielles (HQ2, budget
  10200/4000 Mo, fenetres 140+12 / 36+0 / 32+4, 298 jetons). Le prompt
  "8 SMS de consommation" est maintenant dans `tools/p0_timing_probe.py`.
  Le SMS seul mesure ici ~27,6 tok/s (128 jetons, prompt 335 tokens) ; le
  P2 qui suit reste a ~18,2 tok/s.

## 8. References externes notees (non encore implementees)

- S26 trace : https://huggingface.co/datasets/woongkk/s26-moe-expert-io-trace
- AegonInfer Qwen4 : https://huggingface.co/AegonInfer/Qwen4-35B-A3B-aegon et
  https://aegoninfer.dev/
- DraftExpert : https://arxiv.org/abs/2607.24434
- hexqwen : https://github.com/MrOplus/hexqwen
- Issue 809 : https://github.com/IPADS-SAI/Mobiinfer-Android/issues/809
- Prompt/conditions 809 : commentaire 8179057487 ci-dessus.

## 9. Limites et suite (non encore faites)

Fait dans cette passe : instrumentation exposee/validee, profiler on/off,
definition `expert_demand_miss`, sequences P2/P1/FIB/SMS (2 reps preliminaires),
recuperation traces S26 + prompt SMS. Restent pour la suite P0/P1 demandee :
- trace par couche (40 couches) et par passe DFlash2 (les compteurs actuels
  sont agreges par requete ; `decode_split_prof` agrege par phase A/B) ;
- microbenchmark Q4_0 tuile 576 octets rows 1/2/4/8 HTP vs GPU resident ;
- banc experimental mix 8+0/7+1/6+2/5+3/4+4/0+8 (couches 0/10/20/30/39 puis
  groupes 2/4/8), sans lecture UFS dupliquee, avec les kernels OpenCL
  existants et sans toucher HX47 de production ;
- oracle numerique 40 couches (top-8, poids, sorties experts, logits, tokens) ;
- ABBA 6 repetitions valides par configuration retenue (les 2 reps ci-dessus
  sont preliminaires, avec echecs 503 a eliminer) ;
- test Aegon (prefill GPU -> decode HTP) et DraftExpert (expansion experts /
  profondeur adaptative).

Aucun resultat GPU/mix/oracle n'est avance dans ce rapport : ils ne sont pas
encore mesures.
