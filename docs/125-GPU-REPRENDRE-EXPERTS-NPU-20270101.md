# 125 — GPU qui reprend une partie des experts routés par le NPU (recherche, 2027-01-01)

Périmètre : recherche externe + nos mesures, aucun essai appareil, aucun fichier du fork modifié.

## 1. Réponse courte

Le GPU ne peut pas "reprendre" les experts déjà chargés par le NPU de façon
transparente. Le partage se fait par **partition du calcul des experts routés**
entre GPU et NPU, pas par transfert de cache. Les deux pistes crédibles sur
notre SoC sont :

1. **MixMoMo** (même SoC OnePlus 15, même modèle Qwen4) : allocation des
   experts routés entre GPU et NPU par groupes de même précision, basée sur
   des temps d'exécution mesurés. Gain 3,49× vs Q4_0 uniforme, 1,48× vs
   meilleur baseline mixte. Chantier de plusieurs milliers de lignes.
2. **Speculative decoding avec GPU comme draft** (DraftExpert, SpecOffload) :
   le GPU stocke et exécute un modèle draft résident, le NPU vérifie.
   Gain 1,45× à 2,93× selon la méthode.

Aucune des deux ne remplace le NPU ; elles l'assistent.

**Nouveau** : les compteurs HX65 montrent que la prélecture anticipée
actuelle ne sert à rien (pfhit = 0, pfpredict = 0). La priorité est la
prélecture prédictive (HX65), pas le GPU.

## 2. Ce que "reprendre les experts" veut dire concrètement

Le NPU charge les experts routés depuis UFS/RAM. Le GPU ne peut pas
"reprendre" ces poids déjà chargés sans copie mémoire (bande passante
partagée, 68,26 GB/s en 3 voies). Ce qui fonctionne :

- **Partition par groupes de précision** (MixMoMo) : les experts routés sont
  groupés par bitwidth (Q2_K, Q4_0, Q8_0, FP16). Chaque groupe est alloué
  entre GPU et NPU selon le temps d'exécution mesuré. Le GPU prend une partie
  des experts d'un groupe, le NPU l'autre. Dispatch asynchrone, puis
  agrégation.
- **Shared experts asynchrones** (MixMoMo) : les experts partagés (non routés)
  sont dispatchés au GPU pendant le gating, en chevauchement avec le calcul
  du routage. Pas de dépendance au NPU.
- **Cache d'experts partagé** (CFMoE) : un cache d'experts en RAM, avec
  priorité d'éviction et chargement asynchrone. Le GPU et le NPU lisent le
  même cache. Pas de transfert GPU↔NPU, mais réduction des lectures UFS.
- **Draft expert résident** (DraftExpert) : un expert draft léger réside dans
  l'accélérateur (GPU ou NPU). Il propose des tokens, le NPU vérifie.
  Prefetch des experts cibles pendant la vérification.

## 3. Pistes crédibles sur notre SoC (OnePlus 15 / SM8850)

### 3.1 MixMoMo — la plus proche de notre cas

Source : https://arxiv.org/html/2611.33981v1

- Même SoC (SM8850), même modèle (Qwen4-35B-A3B, 40 couches, 256 experts,
  top-8).
- Gain : 3,49× vs Q4_0 uniforme, 1,48× vs meilleur baseline mixte, qualité
  proche FP16.
- Mécanismes :
  1. Précision mixte par expert (Q2_K/Q4_0/Q8_0/FP16) avec budget qualité.
  2. Allocation GPU/NPU par groupes de même précision, fondée sur des temps
     d'exécution mesurés par appareil.
  3. Dispatch asynchrone GPU et NPU des experts routés, puis agrégation.
  4. Fusion des étapes Gate/Up en un graphe NPU et Down en un autre.
  5. Déquantification HVX par lots de tuiles (6 tuiles).
- Coût : runtime de plusieurs milliers de lignes, pas un correctif local.
- Condition : notre QF32 doit être bit-exact (gate strict) pour que le GPU
  puisse remplacer une part du calcul HTP sans divergence de tokens.

### 3.2 Speculative decoding avec GPU comme draft

Sources :
- https://arxiv.org/html/2607.24434 (DraftExpert)
- https://arxiv.org/html/2505.10259v3 (SpecOffload)
- https://mvpfactory.io/blog/speculative-decoding-on-mobile-gpus-running-draft-verify-llm-pipelines-on

- DraftExpert : self-speculative decoding avec un expert draft résident dans
  l'accélérateur. Gain 1,45× en débit, acceptation 84–87%, prefetch hit 86–88%.
- SpecOffload : débloquer la capacité GPU latente pour stocker/exécuter un
  modèle draft. Gain quasi nul en coût supplémentaire.
- Architecture typique : draft sur Vulkan compute shaders (~150M params),
  vérification sur NNAPI/HTP. Scheduler CPU pour ajuster la profondeur de
  spéculation selon l'état thermique et la mémoire.
- Attention : sur Lunar Lake, le draft sur NPU est plus lent que sur CPU
  (0,55–0,74×). Le GPU est un meilleur draft que le NPU sur certains cas.

### 3.3 HeteroLLM — partition tensorielle

Source : https://arxiv.org/html/2501.14794v1

- NPU principal, GPU secondaire. Partition row-cutting pendant le prefill,
  memory-bandwidth maximisation pendant le décodage.
- Sync microsecondes basée sur des temps de kernel prévisibles.
- Gain : 1,34×–6,02× sur prefill/traitement hétérogène.
- Déjà réfuté pour notre décodage MoE (HeteroInfer : NO-GO sur SM8850 pour
  le décodage GPU+NPU, 68,26 GB/s en 3 voies < 70,19 GB/s en 2 voies).

### 3.4 CFMoE — cache d'experts partagé

Source : https://thucloud.com/zhenhua/papers/[MobiCom'26]%20Cache%20Friendly%20MoE.pdf

- Cache d'experts en RAM, PD disaggregated caching, priorité d'éviction,
  chargement asynchrone avec io_uring.
- Le GPU et le NPU lisent le même cache. Pas de transfert GPU↔NPU.
- Réduction de l'I/O, pas d'accélération du calcul GPU.

## 4. Ce que nos mesures disent

- HX56 (draft GPU) : −17 à −28% de débit. Surcoût OpenCL ~40 ms/pas.
- HX59 résident : −30,9%. Couverture max 10,01% du travail experts.
- HX47 (2 experts GPU / 6 HTP) : −8,3%.
- Fenêtre I/O à froid : 758–817 ms/requête. À chaud : 55–103 ms.
- Surcoût OpenCL par pas : ~40–80 ms. Dépasse la fenêtre à chaud.
- Bande passante partagée : uDMA 68,26 GB/s en 3 voies.
- Throttling partagé : le GPU réchauffe le board.

## 5. HX65 — Prélecture prédictive des experts (nouveau)

### 5.1 Compteurs actuels

- pfread ≈ 21, pfpub ≈ 21, pfhit = 0, pfpredict = 0.
- La prélecture anticipée actuelle ne sert à rien (pfhit = 0).
- Il faut déterminer si les lectures anticipées sont inutiles ou si le chemin
  de consommation échappe aux compteurs.

### 5.2 Pistes de recherche externes

Sources :
- EdgeMoE (arXiv:2308.14352) : prédiction statistique basée sur la
  corrélation entre couches. Précharge 1–3 experts par couche. Gain mémoire
  et vitesse sur edge.
- SpecPrefetch (arXiv:2607.24787) : adapter low-rank par paire de couches
  adjacentes. Prédiction de la couche suivante sans modifier le router.
  Budget de préfetch window-aware (M_max). Sans perte (router autoritaire).
  0,82M à 6,48M paramètres selon le modèle.
- APEX (arXiv:2608.11688) : prefetch router avant attention, confiance
  adaptative. >99% overlap accuracy. Deux modes : correctness-preserving et
  stall-free.
- LES (Lookahead Expert Scheduling, OpenBMB) : réutilise le router du modèle.
  Exploite la corrélation entre couches adjacentes (input résiduel). Prédiction
  pendant le calcul attention. Pas de predictor supplémentaire.
- ST-MoE (arXiv:2606.15453) : History Table et Cross-layer Correlation Table.
  Prédiction des experts de la couche suivante pendant l'exécution de la
  couche courante.
- Fate (arXiv:2502.12224) : prefetch cross-layer avec précision 97,15%.
  Cache favorisant les couches peu profondes. Gain edge.
- Cache-aware routing (arXiv:2412.00099) : manipule les logits du router pour
  favoriser les experts déjà en cache. Sans réentraînement. Gain 2× sur mobile.
- MoE-CORE (arXiv:2610.01950) : prefetch cross-layer avec évaluation précoce
  du router de la couche suivante. Double tampon pour préfill.

### 5.3 Expériences proposées (HX65)

- HX65-A : désactiver complètement le lookahead pour mesurer son coût.
- HX65-B : vérifier les prédictions, publications, consommations et évictions.
- HX65-C : prédiction par historique de transition entre couches.
- HX65-D : prélecture pendant le calcul attention et GDN.
- HX65-E : double tampon et recouvrement des phases A/B.
- HX65-F : oracle prédictif hors ligne pour mesurer le plafond récupérable.

## 6. Conditions pour que le GPU aide au bon moment

1. **Gros graphe GPU-first** (MixMoMo) : précision mixte + profils de coût +
   étages fusionnés. Gain mesuré sur le même SoC. Chantier long.
2. **Speculative decoding** : GPU comme draft, NPU comme vérifieur. Gain
   mesuré sur d'autres SoC. Attention au coût du draft (Lunar Lake : NPU draft
   plus lent que CPU).
3. **Cache d'experts partagé** (CFMoE) : réduction de l'I/O, pas
   d'accélération calcul.
4. **Throttling dur** : soupape GPU uniquement si débit GPU mesuré > NPU
   bridé. Pas le cas aujourd'hui (3,47 vs 4,3 tok/s).

## 7. Ce qui ne marchera pas

- Reprendre les experts déjà chargés par le NPU sans copie : impossible sans
  bande passante supplémentaire.
- Split naïf par expert (HX47, HX59) : surcoût OpenCL dépasse le gain.
- Migration thermique GPU↔NPU : GPU plus lent, throttling partagé.
- Draft sur NPU : plus lent que CPU sur certains cas (Lunar Lake).
- Prélecture anticipée actuelle : pfhit = 0, inutile.

## 8. Recommandation mise à jour

- **Priorité 1** : HX65 (prélecture prédictive). C'est là que se trouve le
  gain potentiel (58,2 ms d'attente B exposée). Le GPU n'est pas concerné.
- **Priorité 2** : HX64 (décomposition des 145 ms). Valider les compteurs
  détaillés (draft_us, decode_us, sync_us, sample_us, restore_us, trim_us).
- **Priorité 3** : HX64 mémoire KV. Mesurer l'impact.
- **Priorité 4** : fusion des graphes HTP.
- **GPU** : suspendu pour le décodage. Disponible pour l'interface et les
  autres traitements du harnais. Prefill GPU expérimental.
- **QF32** : recherche de précision uniquement.
- **Thermique** : garder NPU seul. En SEVERE/CRITICAL, réduire draft/n_max,
  puis arrêter proprement à EMERGENCY.

## 9. Références

- https://arxiv.org/html/2611.33981v1 (MixMoMo)
- https://arxiv.org/html/2607.24434 (DraftExpert)
- https://arxiv.org/html/2505.10259v3 (SpecOffload)
- https://arxiv.org/html/2501.14794v1 (HeteroLLM)
- https://arxiv.org/html/2609.06551v1 (EStream)
- https://arxiv.org/abs/2505.13254 (HeteroSpec)
- https://thucloud.com/zhenhua/papers/[MobiCom'26]%20Cache%20Friendly%20MoE.pdf (CFMoE)
- https://mvpfactory.io/blog/speculative-decoding-on-mobile-gpus-running-draft-verify-llm-pipelines-on
- https://github.com/ggml-org/llama.cpp/discussions/28043 (OnePlus 15)
- https://experimentalmachines.org/experiments/prefill-decode
- https://arxiv.org/html/2308.14352v2 (EdgeMoE)
- https://arxiv.org/html/2607.24787 (SpecPrefetch)
- https://arxiv.org/html/2608.11688 (APEX)
- https://openbmb.cn/en/newsroom/les-35b-moe-on-device-real-time (LES)
- https://arxiv.org/html/2606.15453v1 (ST-MoE)
- https://arxiv.org/html/2502.12224v2 (Fate)
- https://arxiv.org/html/2412.00099 (Cache-aware routing)
- https://arxiv.org/html/2610.01950 (MoE-CORE)
- https://github.com/IPADS-SAI/Mobiinfer-Android/pull/207 (PR #207)
- https://github.com/IPADS-SAI/Mobiinfer-Android/pull/145 (PR #145)
