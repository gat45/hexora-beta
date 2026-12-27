# Hexora Harness â€” backend + frontend

Harnais d'agent Android autonome, rÃ©Ã©crit **de zÃ©ro** (clean-room) Ã  partir de la revue des
projets de rÃ©fÃ©rence envoyÃ©s (Operit, Pi Agent, Droidrun Mobile Harness, Mobile MCP,
DeepSeek Harness Phone) et de l'expÃ©rience Nexus / OP15 / MobiInfer / OP15 Toolkit.

- **Backend** : Node.js 24, zÃ©ro dÃ©pendance externe (stdlib uniquement). Agent loop, fournisseurs
  OpenAI-compatibles (Qwen4 8080, OP15 8899, tout serveur `/v1`), outils Android via `adb`
  (mÃªme principe que Droidrun/Mobile MCP : arbre d'accessibilitÃ© simplifiÃ© puis action
  structurÃ©e), mÃ©moire, journal d'outils, confirmations en attente, streaming SSE.
- **Frontend** : application web statique servie par le backend. Chat avec streaming token par
  token, rendu Markdown, historique de conversations, sÃ©lecteur de moteur/modÃ¨le, cartes d'appel
  d'outil, **carte de confirmation Confirmer / Annuler**, page Outils (activation + journal) et
  page MÃ©moire.

## FonctionnalitÃ©s

**Backend**
- Agent loop (12 tours max), sessions persistantes, compaction du contexte (~24k caractÃ¨res), mÃ©moire injectÃ©e.
- Fournisseurs OpenAI-compatibles : `qwen4` (8080, protocole texte `TOOL_CALL`, pas de `chat_template_kwargs`),
  `op15` (8899, SSE + tools natifs + `enable_thinking=false`), `custom` ; test de moteur (`/api/providers/:key/test`).
- **31 outils** : mÃ©moire, contrÃ´le Android complet (UI, tap, swipe, appui long, saisie, touches, lancement,
  apps, app au premier plan, presse-papiers, notifications, logcat, crash, infos appareil, matÃ©riel,
  fichiers lecture/Ã©criture, contacts, calendrier, ouverture URL, capture Ã©cran), OP15 Toolkit (GET/POST/DELETE),
  `device_shell` optionnel.
- Confirmations suspendues + reprise pour toute action sensible ; journal de 200 exÃ©cutions ; activation par outil.
- RÃ©gÃ©nÃ©rer / Ã©diter un message ; plugins locaux (`plugins/*.mjs`) ; automatisations pÃ©riodiques persistantes.
- Pont adb avec dÃ©tection automatique du bon binaire (Ã©vite le conflit de versions adb).

**Frontend**
- Chat streaming token par token, Markdown, Stop, Copier, RÃ©gÃ©nÃ©rer, Modifier un message.
- Cartes d'outils avec rendu des captures Ã©cran, carte Confirmer / Annuler.
- DictÃ©e vocale (Web Speech Recognition) et lecture vocale des rÃ©ponses (SpeechSynthesis).
- Onglets Outils (switch + journal), MÃ©moire, Automatisations (crÃ©er, pause, lancer, ouvrir la session, supprimer).
- SÃ©lecteur moteur, rÃ©glages fournisseur + bouton Â« Tester le moteur Â».

## Lancer

```powershell
powershell -ExecutionPolicy Bypass -File I:\hexora\hexora-harness\start-backend.ps1
# ou
cd I:\hexora\hexora-harness\backend
node src/server.mjs
# http://127.0.0.1:4317
```

`start-backend.ps1` choisit `platform-tools\adb.exe` et redirige `tcp:8080` (Qwen4) et `tcp:8899` (OP15) du tÃ©lÃ©phone vers le PC.

Variables d'environnement :

| Variable | DÃ©faut | RÃ´le |
| --- | --- | --- |
| `PORT` | `4317` | port HTTP (backend + frontend) |
| `DATA_DIR` | `../data` | sessions, mÃ©moire, journal, captures |
| `ADB` | `adb` | chemin de l'exÃ©cutable adb |
| `DEVICE_ID` | premier appareil | `-s <id>` pour cibler le CPH2747 |
| `ALLOW_SHELL` | `0` | autorise l'outil `device_shell` (toujours confirmÃ©) |
| `HARNESS_TOKEN` | vide | si dÃ©fini, exige `Authorization: Bearer <token>` sur `/api/*` |
| `OP15_TOOLKIT_URL` | `http://127.0.0.1:8766` | base de l'API locale OP15 Toolkit (tools `op15_toolkit_*`) |
| `PORT` / `HOST` | `4317` / `127.0.0.1` | Ã©coute HTTP |

`GET /api/health` renvoie l'Ã©tat backend, la prÃ©sence d'adb/appareil et les fournisseurs.

## Fournisseurs par dÃ©faut

| ClÃ© | Endpoint | ModÃ¨le | Notes |
| --- | --- | --- | --- |
| `qwen4` | `http://127.0.0.1:8080/v1` | `qwen4-les-hexagon.gguf` | API locale du clone MobiInfer. `stream=false`, pas de tool-calling natif â†’ protocole texte `TOOL_CALL`. |
| `op15` | `http://127.0.0.1:8899/v1` | `local` | `llama-server` root HTP (Qwen3.5-4B). Streaming SSE + tools natifs + `enable_thinking=false`. |
| `custom` | Ã  configurer | â€” | n'importe quel serveur compatible OpenAI. |

## Tests

```powershell
cd I:\hexora\hexora-harness\backend
node --test
```

## Documentation

- `docs/00-REVUE-LINKS.md` â€” revue des liens fournis, ce qui est repris (concepts) et Ã©cartÃ©.
- `docs/01-ARCHITECTURE.md` â€” architecture backend/frontend, protocole SSE, sÃ©curitÃ©, confirmations.

## Licence / clean-room

Aucun code des projets tiers n'est copiÃ©. Les projets citÃ©s (Operit, Pi, Droidrun, Mobile MCP,
DeepSeek Harness Phone) ont des licences diffÃ©rentes (MIT, source-available, etc.) : vÃ©rifier
chaque licence avant toute rÃ©utilisation de code. Ici seuls des principes et protocoles publics
(OpenAI chat completions, SSE, uiautomator XML, HTTP) sont implÃ©mentÃ©s.

