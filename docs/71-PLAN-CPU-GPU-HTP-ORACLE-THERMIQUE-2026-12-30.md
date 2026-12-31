# 71 - Plan CPU + GPU + HTP, oracle 40 couches, thermique et etat reel au 30/12/2026

Ce document separe ce qui a ete **mesure** de ce qui reste **a implementer**.
Aucune estimation n'est presentee comme une mesure. Branches :
- fork : `exp/p0-timing-mix-20261230` (`7a38d97d`, poussee sur `gat45/Mobiinfer-Fix`)
- harnais : `fix/bugs-harnais-20261230` (`5cab5ae`, poussee sur `gat45/hexora-oem`)
- production `feat/hx31-moe-telemetry` et HX47 de production non modifies.
- sauvegardes libs : `reverse-mobiinfer-0.5.15/analysis/libs_before_p0_timing_20261230/`.

## 1. Fait et verifie dans cette passe

### 1.1 Telemetrie decode_split (fork experimental)
Expose dans `/qwen/telemetry` (`moe_stats`) : `decode_split_io_ns`,
`decode_split_wait_b_ns`, `decode_split_hidden_ns`, compteurs de couches
total/split/all_hit/all_miss, slots phase A/B, et `decode_split_prof`
(a_pre_lock, a_lock_wait, a_plan, a_launch, a_lookahead, a_commit,
b_lookahead, b_wait, b_finish, b_write).

### 1.2 Mesures reelles CPH2747 (P2 64 jetons)
- P2 froide : 17,7-18,3 tok/s ; split 551-555 / 1240 ; `wait_b` 758-817 ms ;
  `hidden` 257-260 ms.
- P2 repetee : 25,8-26,2 tok/s ; split 33-85 / 1240 ; `wait_b` 70-103 ms ;
  `hidden` 14-41 ms.
- Profiler on/off : 18,01 vs 17,84 tok/s a froid, 26,03 vs 26,24 tok/s a
  chaud -> surcout dans le bruit (<1 %).
- `expert_demand_miss` = occurrences de demandes non residentes au lookup
  (`pending.size()` cumule) ; `miss` = lectures reelles (`stats.n_miss`) ;
  d'ou 3314-3360 demandes vs 58-103 lectures reelles a chaud.
- Sequences (2 reps preliminaires) : P1->P2 18,2 tok/s, SMS->P2 18,2,
  FIB->P2 19,4, P2->P1->P2 20,3, P2->P2 ~26. Le 26-28 tok/s n'est pas
  maintenu sur prompt different. Prompt SMS exact issue 809 ajoute.
- Echecs 503 `Shared MoE prefill pool ... Memory safety limit reached`
  observes apres redemarrages rapproches ; runs exclus, a retenter.

### 1.3 Banc CPU/HTP importe et verifie sur hote
- Sources dans `experiments/cpu_htp/` (`split.hpp`, `mix.hpp`, `run.cpp`,
  `test.cpp`, `README.md`, `Hexora_CPU_HTP_QAIRT.md`, `host.csv`).
- `test.cpp` : 721 lignes (720 cas + entete) PASS sur hote apres compilation
  C++17 ; erreur relative L2 ~1e-7, max abs ~4e-8 (synthetique 64x64).
- `run.cpp` : 24 configurations synthetiques PASS dans WSL Ubuntu (echec
  initial Windows par stack overflow de l'executable hote, pas du code).
  Ces chiffres sont **synthetiques** et ne predisent pas Oryon/Hexagon.
- Le banc n'est PAS encore raccorde au vrai HTP v81 ni aux poids Qwen4.

### 1.4 Trace de routage handoff
Generee sur CPH2747 avec `files/trace/.enabled` : fichier 46 143 446 octets,
`events=65536 lost=248535` (capacite 65536 saturee sur 2 requetes P2).
La trace a ete supprimee apres coup par erreur de manipulation ADB ; le
mecanisme est operationnel mais il faut augmenter la capacite ou streamer
les evenements avant de l'exploiter sur 40 couches. `GGML_HEXAGON_PROFILE=1`
n'a produit aucune ligne `profile-op` dans logcat (niveau debug non emis) ;
a verifier avant de compter dessus.

## 2. Ce qui n'est PAS encore fait (ne pas confondre avec mesure)

- Partage reel CPU Oryon + HTP v81 (7+1 / 6+2) dans le fork : necessite
  d'exposer les vues de poids finales et un worker CPU persistant dans le
  graphe, avec protection slots/generations/DMA et fusion ordonnee.
- Microbenchmark reel HTP v81 contre CPU (rows 1..6, gate/up/down/SwiGLU)
  sur les vrais poids tuiles 576 octets.
- Banc GPU HX47 etendu : workers persistants, soumission groupee,
  chronometrage separe des `clEnqueueWriteBuffer`, acquisition DMA-BUF,
  kernels, release, `clFinish`, readback, fusion.
- Matrix 800/710/620/701/602/611/521/512/422/404/080/008.
- GPU expert partage, prefill Vulkan -> decode HTP, draft DFlash2 sur
  CPU/GPU/HTP1, multimodal GPU.
- Oracle numerique 40 couches (top-8, poids, sorties par rang, somme,
  residu, logits, tokens) et variabilite HTP de reference.
- ABBA 6 repetitions valides (2 reps preliminaires seulement) + tests
  thermiques 5/15/30 min + puissance/joule.
- Ordonnanceur thermique dynamique et hysteresis.

## 3. Plan d'execution

### P0 - Mesures reelles rapides (prochaine session)
1. **Trace 40 couches fiable** : exposer `decode_split_prof` par couche
   (ou passer `LLAMA_MOE_HANDOFF_TRACE_CAPACITY` a 262144 + flush incremental)
   et enregistrer les 40 couches sur P2 froid/chaud, P1, FIB, SMS.
   Critere : 40/40 couches, 0 evenement perdu, 0 pread supplementaire.
2. **Microbenchmark HTP reel** : raccorder `experiments/cpu_htp` aux vues
   finales des tuiles Q4_0 (gate/up/down, 576 o, 32x32) et au backend
   Hexagon v81 ; verifier que le backend HTP ne retombe pas sur CPU
   (compteur / log) ; mesurer rows 1..6, median/p95, debit memoire, cout
   de soumission, sur couches 0/10/20/30/39 puis 40 couches.
   Critere : chaque ligne identifie CPU scalaire, NEON, HTP, 0 fallback.
3. **Reparer/qualifier les echecs 503** : attendre la liberation memoire
   ou retenter une session apres force-stop ; compter les replis 8+0.

### P0 - Partage CPU + HTP (apres microbench)
4. Ajouter `HEXORA_CPU_MOE=off|shadow|mix71|mix62|adaptive` dans le fork
   experimental, desactive par defaut.
5. Point de decision dans `llama-moe-slot-decode.cpp` : couvrir `all_hit`,
   `all_miss`, `split` ; ne deleguer que des experts deja resident ; le
   worker CPU lit les vues finales sans pread, sans copie de poids, sans
   second cache ; protection slots jusqu'au join ; fusion dans l'ordre
   des 8 rangs ; repli 8+0 si mapping incomplet.
6. Oracle 40 couches : executer 800 puis shadow 710/620 avec les memes
   tokens/activations ; comparer top-8, coefficients, gate/up/SwiGLU/down,
   sorties par rang, somme ponderee, residu, logits, tokens ; tolerances
   definies sur la variabilite HTP de reference (pas de 2 % arbitraire).
7. ABBA 6 reps valides sur P2 froid/chaud, P1/P2, FIB/P2, SMS/P2,
   P2/P1/P2 ; W132 puis W96/W108/W132 ; profiler on/off ; thermique.

### P1 - GPU et expert partage
8. **GPU expert partage** : identifier l'expert partage Qwen4, verifier
   entree/disposition/coherence, mesurer son cout HTP vs GPU et son
   overlap avec les experts routes. C'est le test GPU prioritaire.
9. **GPU experts residents** : microbench HX45 Q4_0 tuile 576 o rows 1..8
   HTP/CPU/GPU, puis mix 6+1+1 avec worker persistant et soumission groupee
   des lignes/experts ; mesurer chaque etape OpenCL separement.
10. **GPU prefill -> HTP decode** : mesurer le cout de transfert KV/GDN et
    l'etat recurrent ; comparer au HTP seul sur P2/P1/FIB/SMS.
11. **DFlash2** : draft sur HTP vs CPU vs GPU (HTP1 si dispo) ; mesurer
    l'histogramme rows 1..6, experts uniques par verify, pread par draft,
    acceptation et jetons/passe. Plafond theorique du draft ~6,3 ms sur
    77,3 ms (~8 %), donc ne pas surinvestir avant CPU/HTP.
12. **Multimodal** : GPU vision/audio/vocoder en parallele du texte, sans
    concurrence DDR sur le decode (mesurer latence et temperature).

### P1 - Ordonnanceur thermique et adaptatif
13. Reutiliser le gouverneur thermique existant + Android ThermalStatus /
    ThermalHeadroom (<=1 appel/10 s), temperatures CPU/GPU/DDR/batterie,
    frequences, pente 5/15/30 s, puissance, joules/token.
14. Regles candidates (a calibrer) : froid 6+1+1 ; GPU chaud 7+1+0 ;
    CPU chaud 7+0+1 ; CPU+GPU chauds 8+0+0 ; HTP limite 5+2+1 ; DDR saturee
    8+0+0 ; SoC chaud reduction globale. Hysteresis et changement seulement
    a une frontiere de pas ; jamais desactiver les protections Android.
15. Tests soutenus 5/15/30 min : debit initial/soutenu, Tmax, temps avant
    throttling, Wh, joules/token, nb de changements de mode ; garder les
    strategies qui ameliorent le debit soutenu ou l'energie sans perte de
    precision ; 800 toujours disponible.

### P2 - Reporting et industrialisation
16. Produire `docs/70-CPU-HTP-Q40-MIX71-MIX62.md`,
    `artifacts/cpu_htp_microbench.json`, `cpu_htp_layers40.csv`,
    `cpu_htp_oracle.json`, `cpu_htp_abba.json`, `cpu_htp_thermal.csv`.
17. Documenter chaque regression, repli et echec ; commit/push uniquement
    sur les branches experimentales.

## 4. Criteres GO/NO-GO

- **GO partage CPU/HTP** si sur 6 repetitions ABBA valides, a chaud comme a
  froid, le debit augmente de facon reproductible, sans pread UFS
  supplementaire, sans copie de poids, avec oracle 40/40 dans la tolerance
  de variabilite HTP, sans perte memoire/stabilite et temperature maitrisee.
- **NO-GO** si le gain est dans le bruit, si le HTP ne reduit pas son temps
  de facon mesurable (7 rangs coutent presque comme 8), si la contention
  DDR ou la fusion annule le gain, ou si le repli 8+0 depasse le seuil fixe.
- **GPU** : conserver uniquement les usages qui battent le HTP/CPU sur le
  chemin critique (expert partage, prefill, multimodal, eventuellement un
  lot d'experts residents) ; sinon 800/710 reste le defaut.

## 4 bis. Mise a jour apres premier essai de trace/profil (30/12 soir)

- Banc hote valide : `test.cpp` 721 lignes PASS ; `run.cpp` 24 configurations
  PASS dans WSL Ubuntu (synthetique).
- Trace handoff : le mecanisme via `files/trace/.enabled` fonctionne mais
  65 536 evenements ecrits / 248 535 perdus sur P2 froid+chaud ; fichier de
  46,1 Mo non conserve. Il faut augmenter la capacite ou ecrire en flux.
- `LLAMA_Q4_DSP_PROFILE_PATH` ajoute a la whitelist `debug_env.properties`
  du harnais (APK reconstruit) ; lors d'un essai P2 froid+chaud (17,25 puis
  25,68 tok/s) le fichier `q4_dsp_prof.tsv` n'a pas ete cree et aucune ligne
  `profile-op` n'est apparue dans logcat. A diagnostiquer avant de compter
  sur le profil HTP par op.
- Aucun mode CPU+HTP reel, GPU utile ou oracle 40 couches n'a encore ete
  execute ; les sections 2-4 restent le plan de travail.

## 5. Risques et angles morts a ne pas oublier

- `decode_split_wait_b_ns` est deja inclus dans `install_ns` : ne pas
  additionner les deux.
- Le cout HTP d'un lot de 7 rangs n'est pas forcement 7/8 de 8 rangs
  (granularite HMX/HVX, overhead par op) : mesurer, pas extrapoler.
- Zero copie logique != zero trafic DDR ; CPU et GPU concurrencent LPDDR/SLC.
- `expert_demand_miss` n'est pas un compteur de lectures ; utiliser
  `miss`, `expert_pread_bytes` et les futurs sous-compteurs.
- Les calculs de l'oracle ne doivent jamais etre inclus dans les mesures de
  performance ; lancer l'oracle separement ou avec un mode dedie.
- Sur un telephone partage, les echecs 503 memoire et le thermique peuvent
  fausser les series : conserver tous les echecs et refroidir de facon
  comparable avant chaque session.
