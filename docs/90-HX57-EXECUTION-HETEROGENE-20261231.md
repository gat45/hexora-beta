# 90 — HX57 : exécution hétérogène coopérative HTP + Adreno + CPU + DMA

Date : 2026-12-31 — Statut : **planifié / parqué derrière HX54**. Remplace
l'approche « modes exclusifs » HX45–HX56 : l'objectif est d'utiliser **tout le
matériel en même temps sur des morceaux disjoints du calcul**, pas de choisir
un seul accélérateur.

## 1. Principe

La sortie MoE est une somme d'experts indépendants :

`y = Σ_{r=0..7} w_r · down_r(SiLU(gate_r·x) ⊙ (up_r·x))`

Chaque expert peut être calculé par un moteur différent (HTP, Adreno, CPU) à
condition de :
- répartir les 8 rangs en **ensembles disjoints** (ne pas dupliquer le travail
  HTP comme HX52 guard) ;
- lire chaque expert **une seule fois** (pas de double lecture UFS/LPDDR) ;
- recomposer les partiels dans un **ordre fixe et déterministe** ;
- protéger les quasi-égalités par une **garde de marge** (cf. HX54).

## 2. Répartition cible par phase

| Phase / travail | HTP (Hexagon) | Adreno (OpenCL) | CPU (Oryon) | UFS / DMA |
|---|---|---|---|---|
| Prefill / verify cible | priorité chemin critique | inactif ou prefetch experts | soumission HTP + SSE + contrôle (1–2 cœurs) | prefetch couche suivante |
| Split experts MoE | experts chauds (cache/VTCM) | 1–2 experts froids / rangs coûteux | 1–2 experts sur cœurs prime | lecture unique partagée |
| Draft DFlash2 | prefetch couches | draft si G1 stable | acceptation / replay / checkpoint | — |
| Attente / rollback | — | arrêt ou prefetch | restauration, SSE, journal | — |
| LM head / sampling / indexer | selon profil | candidat split | candidat split | — |

## 3. Ordonnanceur de ressources (fréquences + cœurs + moteurs)

Le choix ne doit pas être global mais **par phase et par couche**, avec un
budget thermique/puissance partagé :

- **CPU** :
  - threads experts CPU affinités aux **cœurs prime** (pas tous les cœurs) ;
  - threads I/O/prélecture sur cœurs medium ou nice bas ;
  - `KMP_BLOCKTIME=0`, `OMP_WAIT_POLICY=PASSIVE`, `KMP_AFFINITY=disabled` déjà
    en place pour éviter le spin pendant HTP/GPU ;
  - `PerformanceHintManager` (ADPF) pour les phases CPU critiques ;
  - nombre de threads adapté à la phase (1–2 en phase HTP, plus en split CPU).
- **GPU Adreno** :
  - grouper les travaux en lots (draft/expert block) pour amortir la montée
    en fréquence et les soumissions OpenCL ;
  - ne pas lancer de micro-kernels isolés qui font osciller le DVFS ;
  - mesurer la fréquence réelle (`kgsl`/sysfs) et la température ; sans root,
    seulement la charge/le temps de queue sont pilotables.
- **HTP** :
  - autorité sur les tokens définitifs et le graphe cible ;
  - prioriser ses soumissions FastRPC ; garder les cœurs prime peu chargés
    pendant les phases HTP ;
  - fréquence/power level pilotés par le driver CDSP (pas d'écriture directe
    non-root).
- **Thermique** :
  - `thermal_status ≥ 2` → réduire le split CPU, suspendre GPU/HX56 ;
  - `thermal_status ≥ 3` → arrêt de tout essai ;
  - suivre température batterie, fréquences CPU/GPU/DDR, `MemAvailable`.
- **Root (diagnostic seulement, à restaurer)** : paliers `cpufreq`/`msm_performance`,
  fréquence GPU `kgsl` ; ne jamais laisser ces réglages en production.

## 4. Matrice H0–H5 (réduite, après HX54/HX53)

| Étape | Configuration | But |
|---|---|---|
| H0 | HTP seul | référence tokens/débit |
| H1 | HTP + CPU, split experts 6/2 | valider le split sans GPU |
| H2 | HTP + GPU, split experts 6/2 | intégrer Adreno dans le même graphe |
| H3 | HTP + CPU + GPU, split 4/2/2 adaptatif | utiliser tout le matériel |
| H4 | H3 + prefetch UFS HX53 | attaquer les défauts froids |
| H5 | H3/H4 + draft GPU | seulement si le draft reste un goulot |

Ordre : **4 répétitions P4 par étape**, arrêt immédiat à toute divergence ;
puis 10 prompts × 4 répétitions seulement si stable. Pas de 360 essais.

## 5. Gates et critères

- **G0** : HX54 clos (déterminisme du plan + garde de marge) et référence
  greedy P4 stable.
- **G1** : split HTP+CPU 6/2 : 100 % tokens identiques sur P4 ×4, gain ≥ 3 %
  sans dégradation thermique (sinon revenir à H0).
- **G2** : split HTP+GPU 6/2 : même critères + comparaison numérique des
  sorties experts GPU vs référence (tolérance documentée).
- **G3** : HTP+CPU+GPU : gain marginal positif par moteur ajouté ; sinon
  retirer le moteur inutile.
- **G4** : H4 UFS : vérifier les octets lus et le recouvrement réel (intervalles
  horodatés HTP/UFS/GPU, pas `before_demand_ns`).
- **G5** : aucun moteur ne doit dépendre d'un réglage de fréquence non
  reproductible ou non restauré.

## 6. Métriques

- Tokens validés, identité vs H0, premier index de divergence, marge
  top-1/top-2 minimale.
- Temps par phase : HTP, GPU soumission→fin, CPU, I/O, attente, recouvrement
  réel sans double comptage.
- Débit validé, ms/token, TTFT, acceptation DFlash2, rollback.
- Fréquence réelle CPU par cluster, GPU, HTP/DDR si exposée, température,
  puissance/énergie si mesurable, `MemAvailable`, défauts/octets lus.
- Matrice par moteur : quel moteur a traité quel rang d'expert, gain marginal.

## 7. Risques Red Team

- LPDDR partagée : ajouter des moteurs peut baisser le débit total ; mesurer
  le gain marginal, pas seulement l'occupation.
- Thermique : budget zero-sum ; surveillance et arrêt automatique.
- Précision : divergence de logits entre Q4_0 HTP/OpenCL/CPU ; garde de marge
  et fallback HTP de référence obligatoires.
- Doublons de lecture : partitionner les experts pour ne pas lire deux fois le
  même poids.
- Complexité de synchronisation : double buffering, événements, pas de
  changement de politique au milieu d'un token.
- Ne jamais publier un débit mêlant cache chaud P0 répété, instrumentation
  HX54 ou un seul prompt.

## 8. Prérequis avant implémentation

- HX54 clos et rapport publié.
- HX53 Shadow S0–S5 validé (lecture async, CRC systématique, recouvrement réel).
- Un seul axe modifié à la fois ; sauvegardes et configurations téléphone
  restaurées après chaque campagne.
