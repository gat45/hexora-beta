# Correctifs audit Agent / Frontend / mémoire (2026-12-31)

## Frontend (`frontend/app.js`)
- **Token URL** : suppression du paramètre `token` de la query ET du hash après lecture
  (`URL` + `searchParams.delete('token')`), sans conserver `?token=...`.
- **SSE** : vérification `Content-Type: text/event-stream`, lecture des erreurs JSON
  non-SSE, attente obligatoire de `[DONE]` (erreur explicite si flux interrompu),
  remise à `live = null` sur événement `error`, `runStream` retourne un booléen de succès.
- **Régénération** : suppression de tous les nœuds après le dernier `.msg.user`
  (y compris cartes d'outils, erreurs, statuts).
- **Édition** : snapshot de session avant suppression DOM ; si `/edit` échoue,
  restauration par `refreshSession()` (ou snapshot local si refresh impossible).
- **Images** : garde 20 Mo avant lecture/redimensionnement (`fileToResizedDataUrl`,
  `preparePhoto`), en plus du redimensionnement 768/1024 px.

## Backend (`backend/src/agent.mjs`, `providers.mjs`, `server.mjs`)
- `searchMemory` importé directement depuis `memory.mjs` (plus d’ambiguïté de re-export).
- **webContext** : stocké sur le message utilisateur (`webContext`), donc persistant après
  sauvegarde/relecture ; injection corrigée pour les messages **multimodaux** (tableau
  `image_url` + texte) et bornée (`MAX_WEB_CHARS=6000`). Budgets : mémoire 2500 car.,
  RAG 2500 car.
- **Étapes interrompues** : les steps `started` d’un process précédent (`startedAt < PROCESS_START`)
  passent en `interrupted` au chargement ; ils ne bloquent plus définitivement une nouvelle
  demande explicite. Les steps `started` du process courant restent `uncertain` (pas de double effet).
- **Confirmation** : `session.pending` n’est plus effacé avant l’exécution ; restauré si
  l’exécution lève une exception.
- **Retry outil** : un outil identique peut être retenté **une seule fois** après échec ;
  un succès identique répété reste bloqué (« aucun progrès »).
- **Troncature** : le texte partiel déjà produit est conservé dans l’historique avant le
  retry borné, pour que le modèle poursuive au lieu de repartir de zéro.
- **Erreurs moteur** : distinction transitoire (timeout/réseau/502/503) → une nouvelle
  tentative après 900 ms, puis blocage ; erreurs définitives → blocage immédiat.
- **SSE** : `sseRun` émet un événement `error` sur exception (hors abort) et `sseEnd`
  envoie toujours `[DONE]`.
- **strictQ40** : conversion des rôles `tool` en message utilisateur texte, troncature
  historique à 128 messages et charge à 65 536 octets au lieu d’un rejet brutal.
- **Vision Qwen4** : `ensureQwenVisionIfNeeded` retente une fois (600 ms) avant erreur claire.
- **Moteurs optionnels** : `hexora` (8081) et `op15` (8899) marqués `optional: true` avec
  détail « non lancé (optionnel) » ; OP15 Toolkit (8766) indique de lancer l’app.

## Mémoire Qwen4
- Budget passé à **10 000 Mo** (`MEMORY_BUDGET_MB = 10000`, ctx 16384).
- Test réel libs officielles 0.5.16.1 : démarrage OK, cold/échec aucun, `MemAvailable`
  ~1,49 Go au repos puis ~1,95 Go après requêtes.
- Débits mesurés budget 10 000 : `BONJOUR` repeat 21,4 tok/s décodage ; long 538 tokens
  préfill 155 tok/s / décodage 8,9 tok/s (`ORANGE42`) ; multi-tour 21 tok/s (`731`).

## Cache prompt Qwen4
- Test `cache_ram_mib=768` + `debug.mobiinfer.q4_force_ckpt=1` : checkpoint bien créé
  (`LLAMA_Q4_FORCE_CKPT=1`) mais le serveur force toujours le recalcul complet
  (`cached_tokens=0`) à cause de l’état hybride/GDN Qwen4. Propriété et `runtime.json`
  laissés désactivés.

## Tests
- Backend : **48/48 OK** (`node --test`), dont contrat strict Q40 converti et persistance
  `webContext` après sauvegarde/relecture.
- APK reconstruit/installé ; santé Qwen4 OK après tests live.
