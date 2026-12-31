# PlatformModel/Policy, action space UI, macros, verify renforcé, debug mem, golden-state

## PlatformSense / Policy / Actuate (`backend/src/platform.mjs`)
- `samplePlatform()` agrège `/diag/sample`, `/qwen/telemetry`, `/health` Qwen4 en un **DeviceModel**
  unique : états (`qwen`, `bridge`, `thermal`, `memory`, `platform`), mémoire/PSS/FDs/threads,
  thermique max, capacités (`bridge/ui/root/qwen/vision/aicore/aiunit`) et politique.
- Politiques :
  - thermique `warm` → max_tokens borné 512 ; `hot` → 256 + vision/heavy coupés ;
    `critical` → génération refusée ;
  - mémoire `high` → vision coupée, max 512 ; `critical` → génération refusée ;
  - bridge down → caps `ui/root/vision` à false.
- `tickPlatform()` : self-care borné — si le pont répond et Qwen4 est arrêté, appelle
  `/qwen/start` ; recommande `shed_load` si thermique critique.
- Routes : `GET /api/platform/state`, `POST /api/platform/tick`.
- Outils agent : `platform_status` (read) et `platform_tick` (act_reversible).
- Boucle agent : avant chaque appel modèle, échantillonne la plateforme, refuse si bloquée,
  borne `max_tokens`, filtre `android_*/oem_*` si UI indisponible et `root_*` sans root.
- UI OP15 : carte « Plateforme · DeviceModel » + bouton « Soin plateforme ».
- Test live : Qwen4 `ready`, bridge `ok`, thermique `warm/hot`, politique max_tokens 512/256,
  raisons `thermal_warm` / `thermal_hot`.

## Action space UI (V-Droid light)
- `observeUi` ajoute à chaque nœud un **`ref` stable** (`n0`, `n1`, …) et son `center` calculé
  depuis `bounds`.
- `android_ui` (pont) retourne aussi `candidates` = éléments cliquables avec `ref/label/center`.
- Nouvel outil `android_tap_ref` + action pont `tap_ref` : tape uniquement sur un nœud
  référencé de la dernière observation (pas de coordonnées libres inventées).

## Macros / procédures rejouables sans LLM
- `recordProcedure` exclut désormais toute étape sensible (`confirm:true`) — une macro ne peut
  jamais contourner une confirmation.
- `Agent.runProcedure(id, emit)` rejoue la séquence via le ledger (idempotence, traces, vérif UI)
  sans appel modèle ; API `GET /api/procedures` et `POST /api/procedures/:id/run` (SSE).
- Trace/épisode enregistrés ; en cas d'échec la tâche est bloquée pour replanification.

## Verify avant/après renforcé
- Pour les actions UI, le ledger observe `android_ui` **avant** et **après** l'action :
  `verified = UI lisible && (changement détecté)`, `changed` tracé ; si l'écran n'a pas changé,
  avertissement ajouté au résultat (`aucun changement UI détecté`).

## Mémoire / contexte / debug
- Contexte : résultats `tool` tronqués à 6000 caractères ; seule la dernière image est
  transportée dans le contexte (les anciennes deviennent `[image antérieure omise]`).
- Endpoint `GET /api/debug/mem` : rss/heapUsed/heapTotal/external/arrayBuffers, uptime,
  nombre de sessions, messages totaux, épisodes, procédures, automatisations.

## Tests
- `backend/test/agent-bank.test.mjs` étendu : verify avant/après, macro rejouée sans LLM,
  **golden-state 10 tâches locales** (état final vérifié, pas le transcript), pass^k k=3.
- Backend : **54/54 tests OK**.
- Live : `/api/platform/state` 200, `platform_status` 200, `/api/debug/mem` OK, tick OK,
  `android_ui` expose `ref/center`, Qwen4 santé OK (budget 10 000 Mo, ~1,52 Go libres).

## Limites restantes
- Pas encore de set-of-marks dessiné sur screenshot (les `ref` sont dans l'arbre JSON).
- Golden-state harness local de 10 tâches (mock) ; pas encore d'AndroidWorld complet sur device.
- NDGuard (double décision/vote sur actions critiques) non ajouté.
