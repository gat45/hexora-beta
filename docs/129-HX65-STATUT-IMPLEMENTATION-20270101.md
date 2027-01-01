# 129 — HX65 : statut d'implémentation et validation restante (2027-01-01)

Périmètre : état des branches GitHub + mesures de référence, aucune modification de dépôt.

## 1. Branches HX65 confirmées sur GitHub

| Dépôt | Branche | Commit | État |
|---|---|---|---|
| Mobiinfer-Fix | codex/hx65-blood-ufs-20270101 | af5ab85c | Publiée, 124 commits d'avance sur main |
| hexora-beta | codex/hx65-blood-ufs-20270101 | 6d762c4f | Publiée, 6 commits d'avance |
| hexora-beta | codex/hx65-mesure-pf-20270101 | 5113f4f9 | Publiée, mesures prefetch |

URLs :
- https://github.com/gat45/Mobiinfer-Fix/tree/codex/hx65-blood-ufs-20270101
- https://github.com/gat45/hexora-beta/tree/codex/hx65-blood-ufs-20270101
- https://github.com/gat45/hexora-beta/tree/codex/hx65-mesure-pf-20270101

## 2. Fichiers HX65 dans Mobiinfer-Fix

| Fichier | Fonction |
|---|---|
| src/hx65-ufs.h | Optimisations UFS (80 lignes ajoutées) |
| tests/test-hx65.cpp | Tests HX65 |
| src/llama-moe-slot-io.cpp | Lectures des experts |
| src/llama-moe-slot-pool.cpp | Pool de lecteurs |
| src/llama-moe-slot-prefill.cpp | Prefill |
| src/llama-moe-slot.cpp | Cache, routage, pagination |
| src/llama-moe-slot-impl.h | Structures internes |
| common/speculative.cpp | Décodage spéculatif |
| tools/server/draft-accounting.h | Comptage DFlash2 |

## 3. Fichiers Blood Oracle dans hexora-beta

| Fichier | Lignes ajoutées |
|---|---|
| tools/hx64.py | 221 |
| tools/hx64_campaign.py | 424 |
| tools/hx64_window.py | 11 |
| tools/test_hx64.py | 80 |
| tools/test_hx64_campaign.py | 184 |
| tools/test_hx64_verify_campaign.py | 109 |
| Total | 1 029 |

## 4. Composants : implémenté vs validé

| Composant | État |
|---|---|
| Branche codex/hx65-blood-ufs-20270101 | Créée |
| Blood Oracle 0.0.28 | Récupéré |
| Correction conventions DFlash2 | Premiers tests réussis |
| Rejeu traces historiques | Premiers tests réussis |
| Préchargement spéculatif prefill | Implémenté |
| Suivi accès MoE DSP | Implémenté |
| Réutilisation pool lecteurs | Intégrée |
| Transferts I/O zero-copy | Préparés |
| Traitement MoE deux phases | Implémenté |
| Transitions HX65 | Implémentées |
| Tests UFS | Ajoutés |
| Compilation DSP finale | Non confirmée |
| Oracle numérique 40 couches | Non confirmé |
| Mesures réelles CPH2747 | Non effectuées |
| Commit et push définitifs | Non confirmés |

## 5. Profil de référence (mesures réelles)

| Métrique | Valeur |
|---|---|
| Temps d'attente I/O (wait_b) | 32,2 % |
| Temps I/O cumulé | 40,0 % |
| Temps I/O masqué (hidden) | 7,8 % |
| Prefetch consommé (pf_used) | 53,9 % |
| Prefetch gaspillé (pf_wasted) | 46,0 % |
| Débit médian validé | 14,08 tok/s |

## 6. Potentiel théorique de réduction des attentes

Base : 14,08 tok/s avec 32,2 % de temps d'attente bloquante.

| Réduction attentes UFS | Débit théorique | Accélération |
|---|---|---|
| 0 % | 14,08 tok/s | — |
| 50 % | 16,78 tok/s | +19,2 % |
| 100 % | 20,77 tok/s | +47,5 % |

Simulation à coût de calcul constant, sans surcoût supplémentaire. Ce ne sont
pas des résultats mesurés.

Même en supprimant intégralement ces attentes, le plafond théorique de cette
seule optimisation serait de 20,77 tok/s. Atteindre 40 tok/s nécessitera
d'autres gains.

## 7. Campagne finale à exécuter

| Test | Critère |
|---|---|
| Blood Oracle | Aucune divergence inexpliquée |
| Oracle 40 couches | Aucune régression numérique |
| DFlash2 | Comptage exact après rollback |
| UFS parallèle | Réduction des attentes bloquantes |
| Zero-copy | Intégrité et durée de vie des buffers |
| Prefetch | Réduction des lectures inutiles |
| Cache persistant | Absence de routes périmées |
| Stop/start | Absence de corruption |
| 10 prompts × 6 répétitions | Débit réel froid et chaud |
| Profiler | RAM, UFS, HTP, CPU, température |

## 8. Governance

- Implémentation rapportée terminée.
- Validation matérielle indispensable.
- Aucun gain HX65 réel démontré à ce stade.
- Sauvegardes et branches principales à conserver intactes.
- Aucune modification de dépôt effectuée dans cette réponse.

Confiance : 0,95 sur le calcul théorique et les critères de validation.
L'état réel du code HX65 reste à vérifier indépendamment du journal
d'exécution.

## 9. Chemins locaux

- `I:\hexora\hexora-hx59\docs\127-HX65-MESURE-PF-REEL-20270101.md`
- `E:\temp\opencode\hx64_fork_profile_session10.json`
- Rapport 81 : preuves historiques du goulot UFS et du cache des experts.

Aucun fichier du fork modifié, aucun essai appareil.
