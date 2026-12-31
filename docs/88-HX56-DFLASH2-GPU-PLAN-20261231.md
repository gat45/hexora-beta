# 88 — HX56 (DFlash2 sur GPU Adreno) : préparation, gates et protocole réduit

Date : 2026-12-31 — Statut : **candidat parqué**. Aucun code GPU ni campagne
HX56 lancés. Préparation autorisée pendant HX54 ; exécution uniquement après
verrouillage de la divergence P4 HX54.

## 1. Décision préalable

HX56 vise à faire calculer le **draft DFlash2** par le GPU Adreno pendant que
le HTP garde l'autorité sur les tokens définitifs (vérification Qwen4,
acceptation, rollback). Avant tout portage, deux faits doivent être établis :

1. **HX54 doit être clos** : la divergence P4 actuelle (token 15 `1778` vs
   `1298`, marge `0.00253`) vient d'un changement de largeur de lot piloté par
   le contrôleur io-adaptatif dépendant du temps. Un draft GPU asynchrone
   ajouterait une source de variabilité numérique et d'ordonnancement.
2. **La borne supérieure de gain doit être mesurée** : le gain maximal est la
   fraction du temps de pas consacrée au draft. Les relevés `docs/62`
   indiquent `t_draft ≈ 6–8 ms` pour `t_base ≈ 70 ms` (≈ 5–10 %). Si la mesure
   propre confirme < 10 %, HX56 ne peut pas justifier un portage lourd.

## 2. Dépendance de données (limite de l'asynchronisme)

Le draft DFlash2 consomme les hidden states des couches cibles 20/24/28/32/36
issus du `verify` HTP des tokens acceptés. Le draft du bloc suivant ne peut
donc pas démarrer avant la fin du verify qui produit ces états. Un mode G2/G3
« asynchrone » ne recouvre au mieux que :
- la préparation hôte / échantillonnage / SSE ;
- la gestion de checkpoint/rollback ;
- des transferts DMA déjà planifiés ;
pas le calcul HTP de vérification dont il dépend. Toute revendication de
recouvrement GPU/HTP doit être prouvée par timestamps corrélés (soumission,
exécution GPU, attente HTP, vérification).

## 3. Base de connaissances déjà établie (pas de ré-étalonnage inutile)

- **RAM/UFS = goulot dominant** : `docs/78` — 1,3–3,6 Go lus et 3,5–10,7 s de
  `pread` par requête variable, défauts HX47W 7–23 % ; 33–34 tok/s seulement
  sur P0 répété à chaud (0,1 % de défauts, 10,6 Mo), 10–14 tok/s sur prompts
  variés. `docs/79`–`84` : oracle cache, chunk budget 84–86, PAGER_DECISION,
  Least-Stale (négatif).
- **GPU Adreno = contrainte connue** : HX45/HX47/HX48 (contention LPDDR,
  thermique, Q8 non bit-exact `max_rel_l2 ≈ 2,42 %`, ~6,2 tok/s GPU/Q8 vs
  14,8 tok/s CPU froid, coût init OpenCL/DMA).
- **Part du draft DFlash2 déjà bornée** : `docs/62` — `t_draft ≈ 6–8 ms`
  contre `t_base ≈ 70 ms` (≈ 5–10 % du pas), hors coût de vérification.
  `draft_step_ms_avg` des captures HX54 mesure en réalité tout le pas
  spéculatif (draft + verify + sampling), pas le draft seul : ne pas
  l'utiliser comme part draft.
- Conclusion : refaire un étalonnage complet n'apporterait rien. HX56 reste
  **archivé** ; priorité à la clôture HX54 puis HX53 (recouvrement UFS/HTP,
  défauts d'experts), qui attaque le goulot dominant.

Si un doute subsiste sur la part draft après correctifs HX54, une seule
mesure ciblée `t_dft`/`t_base` via `runtime.log` suffit (pas de campagne
débit complète). Outil préparé pour ce cas (sans instrumentation HX54) :

```powershell
# Processus froid, P4, 64 jetons, profil C0 (DFlash2 actif, p_min 0.65 par défaut)
python -B -u -X utf8 tools\cache_oracle.py capture `
  --adb 'C:\Program Files\platform-tools\adb.exe' --serial 3B15BK0067A00000 `
  --token-file E:\temp\opencode\token.txt --out <nouveau_rep> `
  --prompts 4 --n-predict 64 --profile c0 `
  --env HEXORA_ROUTE_TRACE= --env HEXORA_HX47_TRACE_FILE= `
  --env HEXORA_PAGER_TRACE= --env HEXORA_WARM_PROFILE=0 `
  --env LLAMA_MOE_CHUNK_TRACE=0
# P0 répété 3 fois dans le même processus (reproduction du 33–34 tok/s chaud)
#   ajouter --persistent --prompts 4,4,4
```

Extraire depuis `p4.json` : `timings.prompt_ms`, `predicted_ms`,
`predicted_n`, `draft_steps`, `draft_n`, `draft_n_accepted`,
`draft_zero/partial/full_steps`, `draft_rollback_rows`, `draft_step_ms_avg`.
Depuis `runtime.log` : `t_dft`, `t_base`, `t_miss`, `io-adaptive`.

### Gates GO/NO-GO

| Gate | Critère | Si échec |
|---|---|---|
| M1 | P4/T0 stable et schéma draft déterministe | HX56 suspendu |
| M2 | part draft `draft_step_ms_avg * steps / predicted_ms` < 10 % | HX56 NO-GO (gain plafonné) |
| M3 | 100 % tokens identiques P4 sur 8 essais sans instrumentation | corriger avant GPU |
| M4 | Prototype G1 hors appareil : propositions/scores GPU comparés à la référence HTP (tolérance numérique documentée) | itérer noyaux |
| M5 | G1 sur appareil P4 : tokens identiques, 0 divergence, acceptation comparable (± 2 pts) | arrêt immédiat |

## 4. Architecture minimale G1 (avant G2–G5)

| Opération | Processeur | Remarque |
|---|---|---|
| Calcul draft DFlash2 (5 couches, conv, attention sliding-window, RMSNorm) | GPU OpenCL | à porter ; HX47 ne couvre que les matmuls MoE |
| Extraction hidden states cibles 20/24/28/32/36 | HTP | DMA-BUF / tampon partagé, synchronisation explicite |
| Sélection candidats (shortlist 81 920 → top-k) | GPU puis CPU | oracle de comparaison obligatoire |
| Vérification Qwen4 + acceptation | HTP | autorité finale inchangée |
| Checkpoint / rollback / SSE | CPU | inchangé |
| Préchargement experts | CPU / DMA | inchangé, mesurer contention |

Réutilisation HX47/OpenCL : uniquement les briques matmul Q4_0 et l'init
contexte OpenCL ; il faut ajouter/valider les noyaux attention, conv, norm,
embeddings, projection de logits et quantisation d'entrée du draft.

## 5. Matrice réduite (remplace les 360 essais)

| Mode | Draft | Vérification | But |
|---|---|---|---|
| G0 | HTP (référence) | HTP | référence tokens/débit |
| G1 | GPU synchrone | HTP | exactitude et coût du portage |
| G2 | GPU asynchrone | HTP | mesurer ce qui est réellement recouvert |
| G3 | GPU asynchrone + tampons partagés | HTP | supprimer copies |
| G4 | GPU + p_min/n_max adaptatif | HTP | seulement si G1–G3 déterministes |
| G5 | GPU + prefetch prédictif | HTP | seulement après HX53/G3 |

Ordre : d'abord **G0/G1 sur P4 × 4 répétitions** (arrêt immédiat à toute
divergence), puis 10 prompts × 4 répétitions par mode stable (240 essais
max au total, pas 360 d'emblée). Chaque essai : processus neuf, température
< 3, RAM ≥ 768 Mio, tokens réels `/completion`, `return_tokens=true`.

## 6. Métriques à collecter

- Tokens validés, identité complète vs G0, premier index de divergence.
- Temps : draft GPU (soumission→fin), verify HTP, hôte, attente/recouvrement
  réel, `draft_ms_avg`, `predicted_ms`, TTFT, tok/s validés et bout en bout.
- Acceptation DFlash2 (`draft_steps`, `accepted`, `zero/partial/full`,
  rollback), évictions/cache, octets lus, `pread`, thermal/fréquence,
  mémoire (ION/GPU/HTP), éventuelle duplication KV.
- Preuve de recouvrement : intervalles horodatés GPU et HTP (pas seulement
  `before_demand_ns`), sans double comptage.

## 7. Risques Red Team (à traiter avant G2+)

- Contention LPDDR entre GPU et HTP ; le gain draft peut être annulé par la
  baisse du débit HTP.
- Surchauffe/throttling ; mesurer température et fréquence pendant ≥ 6 reps.
- Duplication du cache KV / pression mémoire ; refuser si RAM < 768 Mio ou
  si le contexte disponible chute.
- Précision numérique GPU (FP16/FP32/quant) : variation du taux d'acceptation
  et bascules d'argmax sur quasi-égalités (cf. HX54).
- Stabilité du driver Adreno/OpenCL (antécédents HX45/OPENCL) ; crash = arrêt
  du protocole.
- Asynchronisme : toute divergence doit être localisée (époque, couche,
  proposition, vérification, KV) avant poursuite.
- Ne jamais présenter le débit HX54 instrumenté (~9 tok/s) ni le 34 tok/s
  monoprocessus/même prompt comme débit général HX56.

## 8. Prochaine action

1. Attendre la fin de la campagne HX54 complète et publier son rapport.
2. Exécuter la mesure propre M2 (débit froid/chaud, part draft) et décider
   GO/NO-GO.
3. Seulement si GO et M1/M3 satisfaits : prototype G1 hors appareil puis P4.
