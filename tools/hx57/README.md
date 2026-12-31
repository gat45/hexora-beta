# HX57 — simulateur coopératif hors moteur

Base OEM 1ddad28. Exécuter `python -B -m unittest discover -s tools/hx57 -v`.
Aucune commande ADB, modification de fréquence ou intégration native.
Activation suspendue aux validations HX54, HX53 et H0–H4 du rapport 90.

## Contrat de rejeu

- Fournir les 8 rangs exacts. Pour les petits cas synthétiques seulement,
  fixer explicitement `expected_ranks` sur Scheduler et combine_partials.
  Les sorties déjà pondérées sont réduites par rang. La somme Python
  ne constitue pas un oracle bit à bit des kernels Q4_0.
- Sans seuil de marge calibré, ou si la marge est absente, non finie ou
  inférieure ou égale au seuil, demander un recalcul de référence après
  les logits et avant validation. L'appelant doit effectuer ce recalcul
  depuis un état cohérent. Aucun token n'est émis ici.
- À chaque frontière de couche fournir un snapshot immuable pendant assign.
  Donner un profil distinct par modèle, binaire, largeur de lot et session.
  L'historique est isolé par couche, phase et profil. Recréer Scheduler après
  restauration de checkpoint si l'historique correspondant manque.
- Les affectations invalides sont exclues avant la durée minimale de maintien
  et l'hystérésis. L'absence de moteur éligible déclenche StopCampaign.
  Statut thermique 2 limite à un Prime et exclut le GPU. Arrêt à 3 ou si
  MemAvailable descend sous 768 Mio. Ces seuils sont des règles du prototype.
- La résidence vient des mappings réellement disponibles ou du snapshot
  physique validé par le pager. Ex. 2 chunks de 40 sur une couche donnent
  les slots locaux 0..79. Passer le budget et la distribution observés
  (84–86 chunks sur les traces historiques). Ne jamais déduire la résidence
  de la fenêtre logique de 160. L'appelant vérifie la génération, le backing,
  l'identité des experts et les barrières avant de déclarer un slot.
  `hot_on` indique une copie RAM disponible. Chiffrer les transferts requis
  pour tout autre moteur dans `transfer_ms`, y compris le HTP.
  Pour hot_on, un transfert absent exclut le moteur non mappé. Un zéro
  explicite est requis en cas de partage sans copie. Avec un budget physique,
  tout hit HTP exige un slot. Fournir tous les expert_id ou aucun.
- Une lecture froide par expert sélectionné, en ordre de rang, sur une
  file UFS commune. Fournir `read_ms` ou `ufs_gbs` et la latence. L'heure
  de disponibilité borne le début du travail. Une opération chaude peut
  recouvrir les lectures suivantes. `read_bytes` représente la demande
  logique et ne mesure jamais le trafic physique. Les lectures spéculatives
  et la concurrence de plusieurs files UFS restent hors modèle.
- Pour chaque partition (au plus 3^8), calculer la fin de chaque file HTP,
  GPU et de chaque cœur Prime, avec affectation au premier Prime libre.
  Une tâche CPU représente un expert mono-thread. Les cœurs Performance
  servent au transport dont le coût est inclus dans les temps observés.
  Le champ dispatch_order donne la priorité aux données disponibles,
  puis au rang en cas d’égalité. La réduction conserve toujours l’ordre
  des rangs. Minimiser
  `max(fin des files avec barrières, borne DDR) + réduction`.
  Pour chaque instant de disponibilité, ajouter le temps DDR minimum
  des octets encore indisponibles, puis prendre le maximum de ces bornes.
  Cette borne reste optimiste. Inclure staging et copies dans ddr_bytes.
  Les temps sont en ms, les débits en Go/s décimaux. Files et barrières
  absentes valent zéro. Les renseigner depuis les traces, sans convertir
  un pourcentage d'occupation en délai fictif.
- Les fréquences de référence optionnelles ajustent seulement compute_ms
  par le rapport référence/fréquence observée. Ne pas les utiliser si les
  temps ont déjà été mesurés à la fréquence courante. Le simulateur ne
  prédit ni le DVFS ni les latences de réveil sans observations.
- Pour un modèle à deux termes utiliser measured_bw indépendant puis
  `c = (1/tps - traffic_gb/bw) / n_ops`. Sans observation indépendante,
  estimer uniquement un débit effectif. Spécifier les octets réellement
  transférés par token, KV compris à la calibration. En prédiction le KV
  est ajouté séparément. Le mode ops par expert nécessite un profil
  calibré pour ce kernel, avec driver, thermal_profile et profil concordants. Recalibrer lors d'un changement de contexte.
  Aucune constante historique du modèle 9B n'est appliquée à Qwen4.

## Croisement des six PR expérimentales de hexora-npu-gpu

Revue statique des modifications et protocoles. Aucun correctif Rust,
C ou DSP importé. Les quatre premières PR sont empilées, de #4 jusqu'à
#7. #13 et #15 partent de deux révisions différentes de main.

| PR et instantané | Observation et conséquence HX57 |
|---|---|
| [#4](https://github.com/gat45/hexora-npu-gpu/pull/4) · [ea89c25e](https://github.com/gat45/hexora-npu-gpu/blob/ea89c25e37a58b220198e37e552c2326653e6257/docs/banks-v81.md) | Groupes RPC, banques bornées, génération et ordre des sorties. Valider le couple slot/génération côté producteur. Les simulations hôte ne prouvent pas la cohérence DSP. |
| [#5](https://github.com/gat45/hexora-npu-gpu/pull/5) · [4ffd8256](https://github.com/gat45/hexora-npu-gpu/blob/4ffd82569dd9b2253f3ff6878dd0160f4b3c4619/docs/dense-validation.md) | Projections groupées et DMA 1D sur tuiles denses immuables, deux banques et une copie en vol. Ne pas assimiler un slot expert mutable à une source DMA éligible. |
| [#6](https://github.com/gat45/hexora-npu-gpu/pull/6) · [fea64a61](https://github.com/gat45/hexora-npu-gpu/blob/fea64a61f38b330bf19fb2806c3ae25c6e8d98c1/docs/compact-experts.md) | Q4_0 compact, rétention par couche et débordement commun. Utiliser les slots physiquement disponibles. Séparer octets demandés et lectures UFS. |
| [#7](https://github.com/gat45/hexora-npu-gpu/pull/7) · [cdf44758](https://github.com/gat45/hexora-npu-gpu/blob/cdf44758a1b919d615411c4101b9a3926026ac27/docs/router-residual.md) | Projection du routeur suivant et correction résiduelle, deux conseils au plus. Conserver les routes exactes. Évaluer le coût CPU et le gaspillage avant toute activation. |
| [#13](https://github.com/gat45/hexora-npu-gpu/pull/13) · [3ca3b49d](https://github.com/gat45/hexora-npu-gpu/blob/3ca3b49d47aca6e86f3ff0bdac3afbcd575f7bbb/docs/async-prefill-review.md) | lookahead.rs consomme le résidu par couche. Lecture hôte bornée, fragmentation et prefill causal. Résultats CPU variables. Isoler ces axes et contrôler aussi le token suivant. |
| [#15](https://github.com/gat45/hexora-npu-gpu/pull/15) · [acc6556a](https://github.com/gat45/hexora-npu-gpu/blob/acc6556a58f44dd7cbade619bff6ae9a0c0b6bde/docs/prefill-slabs.md) | Prefill sur slabs existants, largeur 1 par défaut, contrainte PLE. Gains synthétiques en prefill seulement. Comparer à #13 séparément, vérifier la commande 12 et reconstruire ensemble client et squelette. |

## Sources et limites

- [memoirMd, cost_model.py](https://github.com/gat45/memoirMd/blob/452e20c6bf87aad16b7cd6db0f463ac12b22f21b/pipeline-indexation/governor/cost_model.py) — EMA par backend, résidu et contexte.
- [ToRc, gouverneur](https://github.com/gat45/ToRc-Android/blob/8ce4da557d413fd030c2f209b7f14d17528b09de/docs/predictive-moe-governor.md) — files par couche, résidence et hystérésis.
- [ToRc, synchronisation](https://github.com/gat45/ToRc-Android/blob/8ce4da557d413fd030c2f209b7f14d17528b09de/docs/shared-buffer-sync.md) et [validation](https://github.com/gat45/ToRc-Android/blob/8ce4da557d413fd030c2f209b7f14d17528b09de/docs/shared-buffer-validation.md) — attendre la fin du consommateur, distinguer mapping et copie cachée.

L'énumération Python sert d'oracle hors ligne pour une politique d'ordre
fixé. Elle serait trop coûteuse dans la boucle native. Avant activation,
comparer à H0 puis H0 + HX53, vérifier les logits, les routes, les tokens
après rollback et les intervalles réels sur les 40 couches. Mesurer ensuite
sans instrumentation à température et résidence comparables.
