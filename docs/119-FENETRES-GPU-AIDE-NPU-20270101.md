# 119 — Fenêtres où le GPU Adreno peut aider le NPU (sans le remplacer)

Date : 2026-01-01. Dépôt actif : `I:\hexora\hexora-hx59` (branche
`codex/hx59-resident-q8-20261231`, base `3807b376`). Appareil : CPH2747
(`3B15BK0067A00000`).

## 1. Verdict synthétique

- **Hexora beta est autonome pour le modèle** : `DÉMONTRÉ` (P4). Aucun processus de
  l'APK officielle n'est nécessaire à l'exécution ; les bibliothèques natives
  officielles 0.5.16.1 sont embarquées dans l'APK Hexora, et le moteur tourne dans
  `com.hexora.harness:qwen`. Les skills et la façade MCP du backend ont été
  vérifiées en direct (P4).
- **Fenêtre DFlash2 sur GPU (HX56)** : `RÉFUTÉ` en l'état (P4). Le brouillon HTP
  coûte 6–8 ms par pas (plafond théorique < 10 % du pas) ; le chemin OpenCL
  ajoute ~40 ms par pas et fait perdre 17–28 % de débit.
- **Fenêtre HX59 (experts résidents Q8 sur GPU)** : `RÉFUTÉ` en l'état (P4).
  Couverture maximale 10,01 % du travail experts, plafond théorique ~+11 % si le
  GPU était gratuit, mesuré **−30,9 %** ; gate bit-exact en échec, gate tolérant
  seulement (tokens identiques).
- **Fenêtre attente I/O `decode_split`** : `DÉMONTRÉ` comme fenêtre temporelle
  (P4), mais **NON ÉTABLI** comme gain GPU (aucune implémentation qui la remplit
  sans surcoût). C'est la seule vraie poche d'inactivité HTP : 758–817 ms par
  requête à froid, 55–103 ms à chaud sur P2.
- **Fenêtre mega-graphe / ops fixes HTP (routing, ARGSORT, top-k)** :
  `NON ÉTABLI` sur Qwen4. Le gain +40 % de Marco-Nano (GPU-first, mega-graphe) et
  le coût ARGSORT 215,5 µs/op ne sont pas transposés à Qwen4 ; il manque le
  profil par opération/couche.

## 2. Hexora beta utilise-t-il le modèle sans l'APK officielle ?

Oui pour l'exécution, avec une nuance sur l'origine des binaires :

- `ps -A` ne montre que `com.hexora.harness:qwen` ; aucun processus
  `com.mobiinfer.demo` n'est lancé.
- L'APK `com.hexora.harness` contient ses propres bibliothèques natives
  (`lib/arm64-v8a/libmobiinfer.so`, `libggml-hexagon.so`, `libggml-htp-v81.so`,
  `libllama.so`, etc.). Le backend les charge depuis son propre APK ; il n'appelle
  pas l'APK officielle.
- Les bibliothèques natives **sont** celles de MobiInfer 0.5.16.1 (copiées dans
  `jniLibs`, ignoré par git) ; le build fork HX56/HX59 embarque ses propres
  bibliothèques. Les poids GGUF sont dans
  `files/models/qwen4-35b-a3b-q40/models/` de Hexora.
- Vérifié en direct sur le backend `4317` (lecture seule) :
  `/api/health` → `ok:true`, `providers` contient `qwen4` ;
  `/api/agents` → agent `Hexora` par défaut ;
  `/api/skills` → 4 presets (`skill_chrome_ui`, `skill_msgr_read`,
  `skill_msgr_reply`, `skill_ig_read`) ;
  `/mcp` → `hexora-harness`, JSON-RPC 2.0, endpoint `/mcp` ;
  `/api/mcp/servers` → `[]` (aucun serveur MCP sortant configuré).
- Le moteur local `8080` répond et le backend `4317` l'utilise comme provider
  `qwen4` : Hexora ne dépend pas de l'app officielle comme service.

## 3. Fenêtres mesurées et plafonds

| Fenêtre | Mesure établie | Plafond / plage | Ce que le GPU pourrait y faire | Verdict |
|---|---|---|---|---|
| Brouillon DFlash2 | `t_dft` 6,2–7,9 ms ; `t_base` 66,1–70,5 ms (docs 62, 88) | < 5–10 % du pas | Brouillon GPUOpenCL pendant que HTP vérifie la cible | **RÉFUTÉ** : HX56 +~40 ms/pas, −17 à −28 % (docs 118) |
| Experts résidents Q8 (HX59) | 40/40 couches, `unique=10,01 %`, 886 splits ; `max_abs=0,00398`, `rel_l2=0,0032` | +~11 % si GPU gratuit | Remplacer quelques experts Q8 sur cache résident | **RÉFUTÉ** en l'état : 5,761 vs 8,335 tok/s (**−30,9 %**), pas bit-exact (docs 100, 101) |
| Attente I/O `decode_split` | P2 froid : `wait_b` 758–817 ms ; P2 chaud : 55–103 ms ; `hidden` 14–41 ms chaud (doc 70) | ~24 ms/pas à froid, ~2 ms/pas à chaud (P2 ~31 pas) | Calculs indépendants déjà résidents en RAM (experts d'une autre couche/couche courante), sans lecture UFS supplémentaire | Fenêtre **DÉMONTRÉE** ; gain GPU **NON ÉTABLI** |
| Ops fixes HTP / routing | Marco-Nano : ARGSORT 215,5 µs/op = 35,7 % DSP ; GPU-first +40 % (doc 64) ; opcodes reverse `TOP_K` 37, `ARGSORT` 35/36, `SOFTMAX` 27, `TOP_K_MASK` 81 | Non mesuré sur Qwen4 | Mega-graphe OpenCL (routing/attention/petits ops) ou top-k/argsort GPU | **NON ÉTABLI** sur Qwen4 |
| Prefill / `rows>2` | Kernel HX45 `hx_dot` relit les poids par ligne ; limite rows 1–2 dans HX47 (docs 64, 74) | Inconnu | GEMM Q4_0 tuilé GPU pour prefill, ou vérification DFlash rows>2 | **NON ÉTABLI** ; aucun kernel mesuré |
| Dense / HC / tête de sortie | Dense Qwen3.5-9B : GPU −26 à −60 % (doc 64) ; tête ~15 ms bornée bande passante (COST_BREAKDOWN) | Faible | Accélérer projections denses ou logits | **PROBABLEMENT RÉFUTÉ** (dense historique) |

Lecture :

1. **Le GPU ne peut pas aider en remplaçant une petite part calculée en série** :
   chaque pas OpenCL testé paie ~40–60 ms de surcoût hôte/kernel/synchronisation
   (HX56 ~+40 ms/pas ; HX59 +66 à +80 ms/pas). Tant que ce plancher n'est pas
   réduit, aucune fenêtre de 2–24 ms ne peut le rembourser.
2. **La seule fenêtre assez grande est l'attente I/O à froid** (758–817 ms par
   requête), mais elle est discontinue et liée aux défauts d'experts. À chaud
   (55–103 ms par requête, ~2 ms/pas), elle ne couvre pas le surcoût OpenCL.
3. **Le mega-graphe GPU-first est la piste historique qui a marché** (+40 % sur
   Marco-Nano), mais Qwen4 a un modèle de 13,4 Go (ne tient pas dans les ~6,5 Go
   GPU libres), des experts tuilés HTP et un gate numérique strict. Les bras GPU
   Qwen4 mesurés restent à 1,4–4,4 tok/s contre 14–14,5 pour HTP (doc 74).

## 4. Ce que le reverse apporte

Outils utilisés : `hexora-reverse.search_docs`, `reverse_map`, `read_reverse`
(`HTP_WIRE_PROTOCOL`, `OPCODE_DISPATCH_V81`, `COST_BREAKDOWN`).

- **Protocole HTP** : ABI 8, `htp_opbatch_req` 32 o, réponse 192 o, opcodes
  `MUL_MAT_ID_SLAB*` 83–88, `TOP_K` 37, `ARGSORT` 35/36, `TOP_K_MASK` 81,
  `GLU_SWIGLU` 23–26, `FLASH_ATTN_EXT` 30, `GATED_DELTA_NET` 49. Cela donne la
  liste exacte des ops déplaçables et le point d'entrée d'un mega-graphe.
- **Blocage numérique HX59** (doc 100) : le noyau HTP
  `tiled_vec_dot_q4_0_32x1` accumule en QF32 étendu avec une seule conversion
  finale, et `hvx_swiglu_f32_vec` fait le produit/sigmoïde en QF32 ; le noyau
  OpenCL `hx59_dot`/`hx_sigmoid` calcule en FP32 par bloc. Même Gate=1/SiLU=1
  laisse `unequal=171 236`, `max_abs=0,00398`. Sans émulation QF32 (ou décision
  de gate tokens/logits), le GPU ne peut pas remplacer une part du calcul HTP
  en mode bit-exact.
- **Coût par op** : `COST_BREAKDOWN` donne un profil utile du moteur Hexora
  (profil chaud : core ~70 ms, hc ~50 ms, moe ~61 ms, head ~16 ms ; sortie
  `output.weight` ~15 ms) et rappelle que le goulot CPU/DSP est parfois l'appel
  par opération, pas le calcul. Ce profil n'est pas celui de MobiInfer officiel ;
  il faut le refaire sur `:qwen` pour Qwen4 avant de conclure.

## 5. Améliorations envisageables (classées)

1. **Mesurer le plancher OpenCL par pas** (le plus décisif) : séparer dans un
   run HX59/HX56 `submit`, attente, kernels, quantifications/copies, avec le
   même pas et sans instrumentation lourde. Si le plancher reste > ~20 ms/pas,
   aucune aide GPU synchrone par pas n'est rentable ; il faut un mega-graphe ou
   arrêter cette voie.
2. **Cibler l'attente I/O à froid** : pendant `wait_b`, faire calculer au GPU
   des experts **déjà résidents** (pas de nouvelle lecture UFS), sur une seule
   file OpenCL, sans join par opération, puis vérifier que le résultat HTP reste
   autoritaire. Fenêtre mesurée mais gain à démontrer.
3. **Profil Qwen4 par opération/couche** (top-k/argsort/softmax/attention vs
   experts) pour vérifier si la fenêtre « ops fixes HTP » existe sur ce modèle.
   Sans ce chiffre, le +40 % de Marco-Nano n'est pas transposable.
4. **QF32 exact seulement après le gain de vitesse** : émuler l'accumulateur
   QF32 et SwiGLU QF32 dans OpenCL, ou acter un gate tokens/logits tolérant.
   Cela corrige l'identité mais pas le surcoût.

## 6. Inconnues, risques, protocole

- Inconnues : coût fixe OpenCL ventilé ; profil par op Qwen4 ; coût d'une
  émulation QF32 exacte sur Adreno ; effet thermique/LPDDR d'un GPU concurrent
  du HTP ; validité des résultats sur des prompts hors P2/P4.
- Risques : dépassement du budget mémoire 10 000 Mo, throttling, divergence de
  tokens, lectures UFS dupliquées, concurrence GPU/HTP sur la même LPDDR.
- Protocole minimal pour toute candidature : HTP seul comme contrôle,
  un seul changement, ordre A B B A, ≥ 6 répétitions, mémoire surveillée,
  tokens comparés avant débit, température relevée, aucun arrêt forcé en cours
  de batch, restauration de `debug_env.properties` et des libs officielles.

## 7. Prochaine action à meilleur rendement

**Profiler le run HX59 `speed-p4` pour ventiler le surcoût par pas** (temps
de soumission/attente OpenCL vs kernels vs quantification/copies) et comparer
au `wait_b` mesuré. C'est le test qui dit si une fenêtre GPU est encore
possible ou si le plafond de synchronisation condamne toute aide par pas.
