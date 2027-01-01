# 120 — Recherche externe : GPU utile au NPU, I/O experts, DFlash2, LastKV, QF32

Date : 2026-01-01. Objet : confronter les mesures locales (`docs/62`, `64`, `70`, `74`, `88`,
`98`, `100`, `101`, `118`, `119`) à la littérature et aux projets publics 2025–2026.
Aucun nouvel essai appareil n'est inclus dans ce document.

## 1. GPU + NPU sur mobile : ce que dit la littérature

### 1.1 Preuve positive sur le même SoC : MixMoMo (arXiv:2611.33981)

MixMoMo étend llama.cpp (OpenCL + backend Hexagon HTP, ~8 000 lignes C/C++) et tourne sur
**OnePlus 15 / Snapdragon 8 Elite Gen 5 (SM8850)**, le même SoC que notre CPH2747 [1]. Sur
Qwen3.6-35B-A3B (40 couches, 256 experts, top-8), il rapporte **3,49× vs Q4_0 uniforme** et
**1,48× vs le meilleur baseline mixte** en décodage, avec une qualité proche FP16 [1].

Les mécanismes qui rendent le GPU utile sont précis [1] :

1. **Précision mixte par expert** (Q2_K/Q4_0/Q8_0/FP16) avec un budget de qualité ;
2. **Allocation GPU/NPU par groupes de même précision**, fondée sur des **temps d'exécution
   mesurés par appareil** (pas sur le nombre d'experts ou les FLOPs) ;
3. **Dispatch asynchrone** GPU et NPU des experts routés, puis agrégation ;
4. **Fusion des étapes Gate/Up en un graphe NPU et Down en un autre**, y compris à travers les
   groupes de précision, pour amortir les soumissions/synchronisations ;
5. **Déquantification HVX par lots de tuiles** (6 tuiles) pour amortir les coûts fixes du NPU.

Lecture pour notre projet : le GPU **peut** aider le NPU sur cette puce, mais pas avec un split
naïf « 2 experts Q8 d'une couche » (HX47) ou une petite fraction résidente avec un join par pas
(HX59). Il faut un runtime de type MixMoMo : précision mixte, profils de coût, groupes
équilibrés et étages fusionnés. C'est un chantier de plusieurs milliers de lignes, pas un
correctif OpenCL local.

### 1.2 Contrainte physique sur SM8850 : bande passante partagée

Une synthèse publique de mesures SM8850 (`harmony-hexagon-v81`, doc
`MIXED_IC_UNIFIED_MEM_2026.md`, non évaluée par les pairs) rapporte [2] :

- uDMA : **75,36 GB/s seul**, **70,19 GB/s en 2 voies**, **68,26 GB/s en 3 voies** ;
- Adreno 840v2 (OpenCL) : **40,3–44,5 GB/s** ;
- plafond VA DSP : **3,50 GiB** ; HMX FP16 : **27,41 TFLOPS** ;
- **HeteroLLM / HeteroInfer (arXiv:2501.14794) en découpage décodage GPU+NPU : NO-GO sur
  SM8850** (68,26 GB/s en 3 voies < 70,19 GB/s en 2 voies) [2][3] ;
- **DFlash2 sur Adreno + vérification sur NPU** : la synchronisation de file OpenCL ajoute
  **100,6 µs/appel** de RTT, fait tomber le bus 3 voies à 68,26 GB/s et nécessite des buffers
  partagés [2]. Leur conclusion : garder DFlash2 sur HMX s'il tient dans la VA, sinon
  pré-kickoff CPU, pas sur le GPU.

Cela corrobore nos mesures : HX56 (draft GPU) **−17 à −28 %** et HX59 résident **−30,9 %**
(`docs/118`, `101`), avec ~40–80 ms de surcoût par pas. La conclusion de HeteroInfer
(arXiv:2501.14794) reste toutefois nuancée : leur moteur obtient 1,34×–6,02× sur du **prefill /
traitements hétérogènes** avec synchronisation unifiée [3] ; le décodage MoE sur SM8850 est le
cas défavorable.

### 1.3 Autre retour d'expérience : hexqwen (CPU + NPU + Adreno Vulkan)

`MrOplus/hexqwen` fait tourner Qwen4-35B-A3B sur Galaxy S24/S26 Ultra avec CPU + Hexagon NPU
+ Adreno **Vulkan** : le GPU exécuterait ~56 % des experts routés depuis un cache experts
(~3 Go), le NPU la partie denses, le CPU le reste et le streaming flash [4]. Débit annoncé
~9,6 tok/s sur S26 Ultra avec 5 Go de RAM et modèle 35 Go streamé [4]. C'est une preuve
d'existence d'un partage à trois, mais avec un autre moteur (Vulkan, format d'experts dédié)
et un débit inférieur à notre HTP seul (~15–17 tok/s). À suivre comme architecture, pas comme
correctif immédiat.

## 2. Fenêtre I/O experts : EStream et SlackTier

### 2.1 EStream (arXiv:2609.06551) : pipeline UFS–NPU sur OnePlus 15

EStream fait du **prefill MoE entièrement sur NPU** avec [5] :

- un **graphe expert unique** par classe de forme, partagé entre experts, avec routes et
  adresses de poids liées à l'appel (pas de reconstruction de graphe) ;
- une **virtualisation des experts** : le pool reste en UFS, un arène borné de banques est
  rempli par groupes et réutilisé ;
- un **pipeline UFS–NPU** : le préchargement commence **avant le routage**, pendant le calcul
  non-FFN, puis les groupes prêts sont exécutés pendant que d'autres se chargent ;
- un layout de poids **directement consommable par le NPU** (tuiles 32×32, pas de reformatage
  à chaud).

Résultats sur OnePlus 15 : **2,25–27,57× de TTFT** vs meilleur baseline et jusqu'à **12,29× de
mémoire physique en moins** ; le taux de bulles passe de **34,41 % (chargement à la demande)** à
**9,05 % (préchargement avant routage)** [5]. La profondeur de file UFS utile est **Q = 2** ;
au-delà, pas de gain de bande passante mesurable [5].

Lien avec notre mesure locale : `decode_split` expose **758–817 ms d'attente à froid** et
**55–103 ms à chaud** par requête P2 (`docs/70`). EStream montre que cette fenêtre se traite
d'abord par **préchargement groupé avant routage + arène anneau + layout tuilé direct**, sans
GPU. C'est aujourd'hui la piste la plus directement applicable à notre chemin HTP.

### 2.2 SlackTier (arXiv:2611.13413) : tables n-gram et échéances par couche

Les lignes de la table Engram/PLE ne dépendent que des tokens d'entrée. SlackTier émet toutes
les lectures au début du pas, garde un petit cache de lignes pour la couche à échéance courte
et lit les couches profondes directement sur stockage sans cache : sur 4 NVMe, surcoût TPOT
**≤ 1,4 %**, mémoire hôte **212 → 34 GiB**, +36 % de débit en réaffectant la mémoire au cache
KV [6]. À vérifier chez nous : si une partie des lectures UFS de Qwen4 vient de la table PLE /
n-gram, ce mécanisme est plus prometteur que le GPU pour le débit.

## 3. DFlash2 : la profondeur adaptative plutôt que le GPU

HeteroSpec (arXiv:2505.13254) rend la profondeur de vérification dépendante de l'entropie des
candidats, sans réentraînement et sans changer la distribution de sortie. **Correction
2027-01-01** : le corps de l'article mesure le **4,24× en moyenne face au décodage
autorégressif classique**, et non face à EAGLE-3 (le résumé cite EAGLE-3, d'où l'ambiguïté
relevée en revue ; voir aussi la réserve de vérification en fin de document). La synthèse
SM8850 citée plus haut applique ce
constat à DFlash2 : vérifier **K = 8** jetons fait exploser les experts uniques de **144 (K=1)
à 750 (K=8)** et coûte **18,6–22,1 ms**, d'où une modulation K ∈ {0, 2, 4, 8} [2].

Lecture pour nous : notre `n_max=3, p_min=0.70` est un réglage fixe. Le prochain gain HTP
realiste n'est probablement pas le draft GPU (fenêtre 6–8 ms, plafond <10 %), mais une
**profondeur de draft adaptative par entropie** pour réduire l'union des experts vérifiés sur
les tokens imprévisibles. L'étude H100 de Qwen4 (arXiv:2612.17856) note d'ailleurs que le
défaut 3 jetons MTP n'était pas plus rapide que 2 sur tous les cas testés [8].

## 4. LastKV et le KV cache de Qwen4

Qwen4-35B-A3B a **30 couches GDN** (état récurrent fixe) et **10 couches QSA** seulement pour
le KV : 10 × 2 têtes KV × 256 dim × 2 (K,V) × 2 octets = **20 KiB/token en BF16**, soit
**~320 MiB à 16k tokens** et ~20 GiB à 1M [9][10].

LastKV-Qwen4-Preview (GitHub MIT + checkpoint Apache-2.0) rétrofit ces 10 couches en **1 seule
couche donneuse L27** partagée : **20 → 2 KiB/token BF16 (-90 %)**, avec adaptateurs
`DualSubspaceAdapter`, fenêtre glissante `sliding_1c` (C=2048, sink=1024) [11][12][13].
À 16k tokens, le gain serait d'environ **288 MiB** (~160 experts de 1,77 Mo) sur les 320 MiB
de KV QSA [9].

Limites pour notre projet :

- **Ce n'est pas une optimisation d'inférence à poids gelés** : il faut les poids rétrofités
  (<0,1 % du compute de préentraînement) [12][13] ;
- le checkpoint publié est en **safetensors BF16 (~113 Go, 57B paramètres)**, prévu pour
  **vLLM/Triton/CUDA sur H100**, pas pour GGUF/MobiInfer/HTP [13] ;
- le blog indique explicitement que **le débit mono-flux n'augmente pas** ; le gain est la
  mémoire et la concurrence en contexte long [12] ;
- porter LastKV exigerait de convertir/quantifier les poids en Q4_0 tuilé HTP et d'implémenter
  les ops `sliding_1c` + adaptateurs dans le fork : coût élevé, gain mémoire modéré à 16k.

Verdict : piste **long terme / mémoire**, pas la prochaine optimisation de débit mono-utilisateur.
La quantification du KV QSA (FP8/INT4) serait plus simple mais n'est pas exposée par MobiInfer
et ne change pas le débit de décodage de façon significative d'après l'étude H100 [8].

## 5. QF32 et OpenCL : ce que le reverse et la doc Qualcomm confirment

- La doc HVX de Qualcomm décrit le format `qf32` avec **état étendu** : les opérations
  intermédiaires conservent cet état, et le convertir en `sf` à chaque étape fait perdre de la
  précision [14]. C'est exactement le modèle de `docs/100` (accumulation QF32 unique, SwiGLU
  QF32) et de ton émulation `src/hx45_kernel.inc`.
- Le patch QEMU « Add HVX floating point » (oct. 2026) ajoute `target/hexagon/mmvec/hvx_qfloat.c`
  et les tests « extended-qfloat » pour v81 [15] : ton émulation est alignée sur ce modèle,
  mais le gate strict reste à re-mesurer sur CPH2747.
- Côté OpenCL Adreno, le guide Qualcomm recommande de réduire la latence de lancement, éviter
  les petites charges, utiliser les files in-order (les files out-of-order ont plus de
  dépendances), le **kernel-enqueue-kernel (KEK)** et les files « recordable » pour rejouer
  une séquence de kernels [16]. Piste si on veut réduire le plancher de 40–80 ms/pas : un seul
  graphe enregistré par pas, pas des dizaines de soumissions/synchronisations.

## 6. Conclusion opérationnelle

| Problème | Enseignement externe | Applicabilité CPH2747 | Décision |
|---|---|---|---|
| GPU aide NPU | MixMoMo : +3,49× vs Q4_0 sur OnePlus 15 mais avec précision mixte + profils de coût + étages fusionnés [1] ; HeteroInfer : décodage GPU+NPU NO-GO sur SM8850 [2][3] | Moyenne : demande un runtime de type MixMoMo, pas un petit split | Ne pas déployer HX56/HX59 ; garder HTP seul |
| Fenêtre I/O experts | EStream : préchargement avant routage, arène groupée, layout tuilé direct, bulles 34→9 % [5] | **Haute** : s'applique au HTP actuel | Priorité n°1 pour le débit HTP |
| DFlash2 | HeteroSpec : K adaptatif par entropie, 4,24× vs décodage autorégressif classique (pas vs EAGLE-3) [7] ; explosion des experts uniques à K=8 [2] | **Haute** : modifiable dans le fork/officiel | Priorité n°2 après l'I/O |
| KV LastKV | 20→2 KiB/token, mais poids rétrofités + vLLM/CUDA, pas de gain mono-flux [12][13] | Faible à court terme | Piste long terme / mémoire |
| QF32 HX59 | Émulation cohérente avec QEMU/doc HVX [14][15] | Gate à tester sur appareil ; coût probablement élevé | Test de correction, pas de gain débit attendu |
| OpenCL overhead | Éviter petites charges, files in-order, KEK, files recordable [16] | Moyenne | À utiliser seulement si un graphe GPU par pas est poursuivi |

Ordre de travail proposé : (1) tester le gate strict QF32 HX59 sur CPH2747 déjà compilé (la
question précision est ouverte) ; (2) prototyper la profondeur de draft adaptative par entropie
sur HTP ; (3) attaquer le pipeline UFS–NPU de type EStream pour la fenêtre `decode_split` ;
(4) ne reprendre le GPU que sous forme de mega-graphe/MixMoMo avec un vrai budget de travail
par synchronisation ; (5) LastKV seulement si le contexte long/concurrence devient l'objectif.

## Références

[1]: https://arxiv.org/html/2611.33981v1 "MixMoMo: Accelerating Extra-Large MoE Inference with Mixed-Precision GPU-NPU Execution on Mobile Devices"
[2]: https://raw.githubusercontent.com/midhatn/harmony-hexagon-v81/main/docs/research/MIXED_IC_UNIFIED_MEM_2026.md "Mixed-IC Unified-Memory SoCs & 2025-2026 Heterogeneous LLM/MoE Inference Survey (SM8850)"
[3]: https://arxiv.org/abs/2501.14794 "Characterizing Mobile SoC for Accelerating Heterogeneous LLM Inference (HeteroInfer)"
[4]: https://github.com/MrOplus/hexqwen "hexqwen: from-scratch Qwen4-35B-A3B inference engine for Snapdragon (CPU+NPU+GPU)"
[5]: https://arxiv.org/html/2609.06551v1 "EStream: Fast and Memory-Efficient MoE Prefill through Expert Virtualization on Mobile NPUs"
[6]: https://arxiv.org/abs/2611.13413 "Placing LLM Lookup Tables by Per-Layer Prefetch Deadlines (SlackTier)"
[7]: https://arxiv.org/abs/2505.13254 "HeteroSpec: Leveraging Contextual Heterogeneity for Efficient Speculative Decoding"
[8]: https://arxiv.org/abs/2612.17856 "Qwen4-35B-A3B on One H100: A Deployment-Centric Analysis of a Hybrid Linear/Sparse-Attention MoE Model"
[9]: https://arxiv.org/html/2612.17856v1 "Qwen4-35B-A3B on One H100 (KV cache details)"
[10]: https://dev.to/huang_stephen/what-actually-changed-in-qwen4-35b-a3b-four-edits-to-the-qwen36-blueprint-3ki6 "What Actually Changed in Qwen4-35B-A3B?"
[11]: https://github.com/Zefan-Cai/LastKV "LastKV: 1-layer shared KV cache (MIT)"
[12]: https://zefancai.com/blog/lastkv/ "LastKV: Last Layer KV Cache is All You Need (blog)"
[13]: https://huggingface.co/ZefanCai/LastKV-Qwen4-Preview "LastKV-Qwen4-Preview model card and files"
[14]: https://docs.qualcomm.com/doc/80-N2040-70/topic/hvx-floating-point.html "HVX floating point — Qualcomm Hexagon v83 HVX Programming Reference"
[15]: https://kernelthread.org/t/20261005032616.1293829-1-brian.cain@oss.qualcomm.com "Hexagon: Add HVX floating point (QEMU patch, hvx_qfloat.c)"
[16]: https://docs.qualcomm.com/bundle/publicresource/80-NB295-11_REV_C_Qualcomm_Snapdragon_Mobile_Platform_Opencl_General_Programming_and_Optimization.pdf "Qualcomm Snapdragon Mobile Platform OpenCL General Programming and Optimization"

## Avertissement de vérification (revue 2027-01-01)

Les références [1], [5], [6] et [8] n'ont pas pu être récupérées indépendamment par le
relecteur ; leurs chiffres restent **provisoires** tant qu'une seconde récupération
indépendante ne les confirme pas. [7] porte la correction HeteroSpec ci-dessus. Les
recommandations de priorité (I/O experts, DFlash2 adaptatif, HTP seul) ne dépendent pas
de ces chiffres externes et reposent sur les mesures locales `docs/62`, `70`, `101` et
`121`.
