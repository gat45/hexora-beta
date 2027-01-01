# Intégration HX55–HX62 dans la bêta + augmentation des tokens

## 1. Fusion de la branche `codex/hx55-hx62-20270101`
- Fusion sans écrasement de `codex/hx59-resident-q8-20261231` (branche bêta), en conservant les
  correctifs audit 942aefdb et set-of-marks/NDGuard/golden 89e029f4.
- Apports intégrés :
  - Android HX55-A : `QwenProcessClient.requestStop()` non bloquant, reprise sérialisée de
    `ensureStarted` (backoff jusqu'à timeout), `QwenProcessService` démarrage différé +
    redémarrage sur looper principal, `QwenEngineHost` télémétrie/reset sérialisés sur
    l'exécuteur natif, suppression automatique de `runtime.json` retirée, superviseur backend,
    marqueur `.synced` versionné par `lastUpdateTime` APK, arrêt backend hors thread principal.
  - `tools/hx59/device_trial.py` : répertoire neuf, un fichier `requested-<arm>.json`, vérification
    de la capacité cache compilée/slots effectifs, refus d'écraser une config préexistante,
    validation des tokens obligatoire (échec = code non nul), restauration contrôlée.
  - HX60 : profileur UI `frontend/hx60.mjs`, page Performances, compteurs DFlash2 v2
    (`draft_accounting_version`, `draft_replay_rows`, `draft_checkpoint_restores`, etc.).
  - HX57/HX61 : politiques de trace, tests Python (`tools`, `hx54`, `hx57`, `hx59`, `hx61`).
  - CI : workflow HX55–HX62 (Node 24 + suites Python + Playwright).

## 2. Régressions corrigées pendant l'intégration
- **Assets `nodelibs` absents de l'APK** : le nouveau marqueur `.synced` forçait la copie des
  bibliothèques Node et révélait que `assets/nodelibs` (ignoré par Git) manquait dans ce
  worktree. Restauré depuis `I:\hexora\hexora-harness\...\assets\nodelibs` (validé sha256),
  APK passe à ~127 Mo et le backend démarre à froid.
- **Superviseur backend en boucle** : le backend lancé via `su` vit en domaine magisk ; SELinux
  refuse `kill(pid, 0)`/`/proc/<pid>` depuis l'app, donc le superviseur croyait le backend mort
  toutes les 10 s et le relançait. Détection par santé HTTP `/api/health` uniquement ; arrêt de
  l'ancien backend par `pkill` root borné au motif exact `[l]ibnode.so ./server.mjs`.
- **Ancien backend survivant aux mises à jour** : il gardait le port 4317 avec un vieux code
  (plafond 256 tokens). Tué au démarrage du service avant relance.
- **Agent qui hallucine une action** : si une demande d'action (`ouvrir`, `reviens`,
  `accueil`, `wifi`…) revient sans aucune étape d'action (lectures `android_ui` seules
  comprises), relance unique avec note système exigeant un outil. Golden `retour_accueil` :
  **2/2 PASS** (outils `android_key` + `android_ui`).

## 3. Tokens : plafonds relevés (mesuré)
Constat : l'API Qwen4 accepte 1024 jetons de sortie, alors que la chaîne Hexora plafonnait à
768 (fournisseur), 512 (pont `/qwen/complete`) et 256 en thermique `hot` — d'où des réponses
tronquées et des relances agent coûteuses.

| Levier | Avant | Après |
|---|---:|---:|
| `qwen4.maxTokens` fournisseur | 768 | **1024** |
| Politique thermique `warm` | 512 | **768** |
| Politique thermique `hot` | 256 | **512** |
| Pont `/qwen/complete` max_tokens | 512 | **1024** |
| Vision/campagnes lourdes en `hot` | coupées | coupées (inchangé) |

Mesures directes Qwen4 (API 8080, température 0,6, streaming, `enable_thinking=false`) :
- court 128 jetons : TTFT 1,61 s, 128 jetons en ~11,1 s ;
- moyen 176 jetons : **19,8 tok/s** décodage, draft 73/140 acceptés ;
- long 1024 jetons : **27,3 tok/s** décodage (36,7 ms/jeton), draft 540/995 acceptés,
  1024 jetons produits en 38,9 s — le moteur va bien jusqu'à 1024.
- TTFT préfill ~36–38 tok/s sur prompts courts (44–45 jetons).

## 4. Autres pistes de gain (non activées pour l'instant)
- `HEXORA_DRAFT_P_MIN` : 0,65 actuel ; les docs fork mesurent ~16–17 tok/s à 0,65 et
  préconisent 0,30 quand `cache_slots <= 140` (notre cas 132) — à rejouer sur les libs
  officielles 0.5.16.1 avant adoption, car non bit-exact.
- Contexte 16384 déjà au maximum raisonnable avec ~10 Go de budget modèle et 1,3–1,6 Go libres.
- Le gain structurel reste le HTP+GPU coopératif / DFlash2 moteur (branche
  `Mobiinfer-Fix/codex/hx55-hx62-engine-20270101`, à valider en campagne P4 sur appareil).

## 5. Vérifications
- Backend Node : **74/74 tests OK** (audit, NDGuard, golden mock, action retry, HX60, DFlash v2).
- Python : tools 7, hx54 6, hx57 34, hx59 4, hx61 6 — OK.
- APK compilée/installée (127 193 280 o), Qwen4 santé OK, `MemAvailable` ~1,47 Go.
- Live : `/api/platform/state` → `thermal_hot`, `maxTokens 512` (nouveau code backend actif,
  uptime frais) ; `android_ui` 12 candidats ; set-of-marks OK ; golden-state k=1 3/3 et
  `retour_accueil` k=2 2/2.
