# Tests E2E Hexora (Playwright)

Tests end-to-end du frontend + backend.

## Prérequis

```bash
cd e2e
npm install
npx playwright install chromium
```

## Lancer les tests

```bash
# Mode headless (CI)
npm test

# Avec interface
npm run test:ui

# Navigateur visible
npm run test:headed
```

Le serveur backend est démarré automatiquement sur `http://127.0.0.1:4317`
avec un `completeImpl` factice (pas besoin de modèle réel ni d'adb).

## Structure

- `start-server.mjs` — démarre un harness isolé
- `tests/navigation.spec.js` — menu, vues
- `tests/chat.spec.js` — envoi de messages, modes
- `tests/memory.spec.js` — ajout de souvenirs

## CI

```yaml
- run: cd e2e && npm ci && npx playwright install --with-deps chromium && npm test
```
