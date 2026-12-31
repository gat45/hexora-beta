### Sonde supplémentaire ordre P1/P2 et p_min (CPH2747, 2026-12-30)

Objectif : tester l’hypothèse « 0,90 propose moins de tokens mais les accepte mieux » et distinguer l’effet prompt de l’effet position/cache.

Séquences prévues : `P1→P2`, `P2→P1`, `P1→P1`, `P2→P2` pour `p_min = 0.30, 0.65, 0.90`, processus neuf, prompt P1 48 jetons / P2 64 jetons, température 0,6. JSON brut : `I:\hexora\hexora-harness\artifacts\order_probe_20261230.json`.

#### Résultats exploitables
- **9/12 séquences n’ont pas produit de réponse valide** :
  - démarrages en échec : `SocketTimeoutException` contrôle, `HTTP 500 llama_decode=-3` ;
  - démarrages « prêts » mais appels `/qwen/complete` interrompus par `RemoteDisconnected` (bridge/worker instable après redémarrages répétés) ;
  - ces échecs sont comptés, aucune valeur n’est extrapolée.
- **1 séquence complète réussie** (`p_min=0.90`, `P1→P1`, même prompt deux fois dans le même processus) :

| Position | Tokens | decode_tps | TTFT | Total | Acceptation |
|---|---:|---:|---:|---:|---:|
| P1 1er | 48 | 11,02 | 1275 ms | 5541 ms | 14/32 = 43,8 % |
| P1 2e (identique) | 48 | **17,55** | 815 ms | 3493 ms | 17/31 = 54,8 % |

#### Conclusion clé
Le passage au 2e appel du **même prompt P1** donne **17,55 tok/s** contre 11,02 au 1er (+59 %), avec seulement +11 points d’acceptation, un TTFT plus bas (815 vs 1275 ms) et un total bien plus court (3493 vs 5541 ms). L’écart historique P1/P2 est donc **confondu avec l’ordre des requêtes / réchauffement du cache et des états** : P2 était toujours mesuré en second après P1. Pour attribuer l’écart au contenu ou au seuil, il faut comparer P1 seul à froid, P2 seul à froid, et les ordres croisés sur un état stable.

L’hypothèse sur le nombre de propositions/tokens validés par passe target à 0,65 vs 0,90 n’est **pas encore tranchée** : les compteurs natifs détaillés (proposés/acceptés par étape, passes target, draft/target time, verify_rows, rollbacks) ne sont pas encore extraits, et `p_min_seen/n_min/n_max` n’ont pas été capturés dans cette sonde.

Aucune conclusion de gain GPU/HTP ni de précision 40 couches n’est ajoutée ici ; oracle et build DSP v81 restent à exécuter.
