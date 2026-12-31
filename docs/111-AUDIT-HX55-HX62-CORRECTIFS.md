# Audit HX55–HX62 (1er janvier 2027) — correctifs appliqués

Référence : `I:\hexora\hexora-harness\Hexora-beta_Audit_HX55-HX62_2027-01-01.md` (audit de `382626d9`).

## Priorité 1 — sessions concurrentes, suppression, résurrection
- Exclusion par session (`_active`) : un second message/régénération/édition/confirmation sur la même
  session pendant qu'un tour tourne est refusé avec une erreur claire, sans seconde inférence.
- Deux sessions distinctes continuent en parallèle (verrou par identifiant de session).
- `deleteSession` annule le tour en cours (`AbortController`), marque la session supprimée et
  `save(session)` ignore toute écriture tardive : la session supprimée ne réapparaît plus.
- La boucle vérifie l'annulation/la suppression après l'appel modèle et avant chaque outil.
- Confirmation : wrapper public avec verrou, `_confirm` interne pour l'appel depuis `runMessage`.

## Priorité 2 — arguments d'outil incomplets
- `providers.parseArgs` distingue `{}` valide d'un JSON invalide ; `buildToolCall` pose
  `argsError` + `rawArgs` sur l'appel fautif.
- Les appels natifs (réponse JSON non streamée **et** fragments SSE) avec arguments incomplets ne
  sont jamais exécutés : trace `invalid_args`, note système de correction, seconde chance unique puis
  échec propre (`task.status = blocked`).
- `parsePromptToolCalls` continuait déjà d'ignorer une ligne JSON malformée (aucune action).

## Tests et CI
- `backend/test/regressions-audit.test.mjs` : exclusion d'une même session, parallélisme de deux
  sessions, suppression pendant un tour (aucun outil exécuté, aucune écriture tardive), réponse non
  streamée invalide, fragment SSE incomplet, `{}` valide, invalide→valide, deux invalides→blocage.
- Backend : **60/60 tests OK**.
- CI rétablie : `.github/workflows/harness-ci.yml` (tests backend + E2E Playwright).
- E2E : `e2e/tests/chat.spec.js` ouvre `#more-btn` avant de cliquer le chip « Paramètres » (élément
  masqué sans l'ouverture du panneau Plus).

## Non traité dans ce correctif
- Priorité 3 (contradiction cache demandé/appliqué dans `tools/hx59/device_trial.py`, suppression
  implicite `cache_slots`) : outils d'expérimentation, non modifiés ici.
- Priorité 4 (cycle de vie Android HX55-A : `requestStop` non bloquant, reprise sérialisée, verrou
  JNI, marqueur `.synced_v2`/supervision backend) : non porté dans ce commit.
