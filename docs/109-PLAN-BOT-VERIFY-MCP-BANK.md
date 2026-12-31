# Plan-and-execute, missions/bot, vérification UI, classes d'outils, MCP 2026-07 et bank de tests

## 1. Plan-and-execute explicite
- `task.plan` stocké hors prompt : étapes `{id,title,status,note}` (`pending|running|done|failed|skipped`).
- Outils agent : `plan_update` (draft) et `plan_get` (read).
- Prompt système : consigne de créer/mettre à jour le plan ; le plan courant est réinjecté comme
  source de vérité ; après échec d'outil, note de replanification ajoutée au tour suivant.
- API : `POST /api/sessions/:id/plan` (édition/replan), visible dans `GET /api/sessions/:id`.
- UI : carte « Plan de la tâche » dans le chat avec statuts et bouton **Modifier**
  (édition ligne par ligne puis POST `/plan`).

## 2. Runtime bot / missions durables
- Les automatisations deviennent des **missions** avec `state` (`idle|running|waiting_user|error`),
  `lastStatus`, `lastError`, `silent`, `notify`, `pendingApproval`.
- `recoverMissions()` au démarrage : une mission restée `running` est marquée interrompue et
  replanifiée (`nextRunAt=now`) ; `startAutomationRunner` fait un **tick immédiat** puis toutes
  les 30 s (reprise au boot sans message utilisateur).
- Notifications Android via pont natif `/oem/notify` : `notify:false` coupe tout ;
  `silent:true` ne notifie que les erreurs/attentes de validation.
- UI : badge d'état mission + case « Silencieux » à la création.

## 3. Vérification post-action
- Pour les actions UI (`android_tap`, `android_input`, `android_key`, `android_swipe`,
  `android_launch`, `android_open_url`…), le ledger relit automatiquement `android_ui` après
  exécution : `step.verified`, `step.afterUi`, trace `verify`, avertissement si UI indisponible.

## 4. Classes d'outils + lectures parallèles
- Classification fine exposée par `/api/tools` (`actionClass`) :
  `read | draft | act_reversible | act_consequential`.
- `read` / `draft` ne passent plus par le ledger d'effet ; `confirm:true` => `act_consequential`.
- `processCalls` regroupe les lectures indépendantes consécutives et les exécute avec
  `Promise.all` (ordre des résultats conservé) ; les actions sensibles restent séquentielles.

## 5. MCP 2026-07
- Serveur `/mcp` **stateless** (aucun `Mcp-Session-Id` requis) ; `initialize` renvoie
  `protocolVersion` 2026-07-28, capabilities tools/resources/prompts.
- `tools/list` supporte `query`, `limit`, `cursor` → `nextCursor` (chargement différé / tool search).
- `resources/list` et `prompts/list` exposés.
- Client MCP sortant : `tools/list` direct stateless d'abord, repli handshake `initialize`
  pour les serveurs plus anciens ; retry tools/call stateless sur session expirée.

## 6. Bank de tests agent
- `backend/test/agent-bank.test.mjs` : plan-and-execute + replan, lectures parallèles + classes,
  vérification UI post-tap, scénarios Android (lire écran / ouvrir paramètres) en **pass^k (k=3)**.
- Total backend : **52/52 tests OK**.

## Vérifications live
- API plan : POST/GET OK (`Lire ecran done`, `Ouvrir parametres pending`).
- Mission créée avec `silent=true`, `notify=true`, `state=idle`, `requireApproval=true`.
- MCP : pagination `limit=2` + `nextCursor`, recherche `query=rag`, `resources/list`,
  `prompts/list` OK.
- APK installé, Qwen4 santé OK, budget mémoire **10 000 Mo**, `MemAvailable` ~1,68 Go.

## Limites restantes
- Reprise de step `started` : marquage `interrupted` puis relance explicite (pas encore de
  vérification automatique de l'état device pour chaque outil hors UI).
- Grounding visuel set-of-marks / coordonnées stables non ajouté.
- Macros déterministes sans LLM (ExecDroid) et benchmark Android complet (golden state)
  restent à construire au-delà de la bank pass^k locale.
