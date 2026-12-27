# Hexora Harness — backend + frontend

Harnais d'agent Android autonome, réécrit **de zéro** (clean-room) à partir de la revue des
projets de référence envoyés (Operit, Pi Agent, Droidrun Mobile Harness, Mobile MCP,
DeepSeek Harness Phone) et de l'expérience Nexus / OP15 / MobiInfer / OP15 Toolkit.

- **Backend** : Node.js 24, zéro dépendance externe (stdlib uniquement). Agent loop, fournisseurs
  OpenAI-compatibles (Qwen4 8080, OP15 8899, tout serveur `/v1`), outils Android via `adb`
  (même principe que Droidrun/Mobile MCP : arbre d'accessibilité simplifié puis action
  structurée), mémoire, journal d'outils, confirmations en attente, streaming SSE.
- **Frontend** : application web statique servie par le backend. Chat avec streaming token par
  token, rendu Markdown, historique de conversations, sélecteur de moteur/modèle, cartes d'appel
  d'outil, **carte de confirmation Confirmer / Annuler**, page Outils (activation + journal) et
  page Mémoire.

## Fonctionnalités

**Backend**
- Agent loop (12 tours max), sessions persistantes, compaction du contexte (~24k caractères), mémoire injectée.
- Fournisseurs OpenAI-compatibles : `qwen4` (8080, protocole texte `TOOL_CALL`, pas de `chat_template_kwargs`),
  `op15` (8899, SSE + tools natifs + `enable_thinking=false`), `custom` ; test de moteur (`/api/providers/:key/test`).
- **30 outils** : mémoire, contrôle Android complet (UI, tap, swipe, appui long, saisie, touches, lancement,
  apps, app au premier plan, presse-papiers, notifications, logcat, crash, infos appareil, matériel,
  fichiers lecture/écriture, contacts, calendrier, ouverture URL, capture écran), OP15 Toolkit (GET/POST/DELETE),
  `device_shell` optionnel.
- Confirmations suspendues + reprise pour toute action sensible ; journal de 200 exécutions ; activation par outil.
- Régénérer / éditer un message ; plugins locaux (`plugins/*.mjs`) ; automatisations périodiques persistantes.
- Pont adb avec détection automatique du bon binaire (évite le conflit de versions adb).

**Frontend**
- Chat streaming token par token, Markdown, Stop, Copier, Régénérer, Modifier un message.
- Cartes d'outils avec rendu des captures écran, carte Confirmer / Annuler.
- Dictée vocale (Web Speech Recognition) et lecture vocale des réponses (SpeechSynthesis).
- Onglets Outils (switch + journal), Mémoire, Automatisations (créer, pause, lancer, ouvrir la session, supprimer).
- Sélecteur moteur, réglages fournisseur + bouton « Tester le moteur ».

## Lancer

```powershell
powershell -ExecutionPolicy Bypass -File I:\hexora\hexora-harness\start-backend.ps1
# ou
cd I:\hexora\hexora-harness\backend
node src/server.mjs
# http://127.0.0.1:4317
```

`start-backend.ps1` choisit `platform-tools\adb.exe` et redirige `tcp:8080` (Qwen4) et `tcp:8899` (OP15) du téléphone vers le PC.

Variables d'environnement :

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `PORT` | `4317` | port HTTP (backend + frontend) |
| `DATA_DIR` | `../data` | sessions, mémoire, journal, captures |
| `ADB` | `adb` | chemin de l'exécutable adb |
| `DEVICE_ID` | premier appareil | `-s <id>` pour cibler le CPH2747 |
| `ALLOW_SHELL` | `0` | autorise l'outil `device_shell` (toujours confirmé) |
| `HARNESS_TOKEN` | vide | si défini, exige `Authorization: Bearer <token>` sur `/api/*` |
| `OP15_TOOLKIT_URL` | `http://127.0.0.1:8766` | base de l'API locale OP15 Toolkit (tools `op15_toolkit_*`) |
| `PORT` / `HOST` | `4317` / `127.0.0.1` | écoute HTTP |

`GET /api/health` renvoie l'état backend, la présence d'adb/appareil et les fournisseurs.

## Fournisseurs par défaut

| Clé | Endpoint | Modèle | Notes |
| --- | --- | --- | --- |
| `qwen4` | `http://127.0.0.1:8080/v1` | `qwen4-les-hexagon.gguf` | API locale du clone MobiInfer. `stream=false`, pas de tool-calling natif → protocole texte `TOOL_CALL`. |
| `op15` | `http://127.0.0.1:8899/v1` | `local` | `llama-server` root HTP (Qwen3.5-4B). Streaming SSE + tools natifs + `enable_thinking=false`. |
| `custom` | à configurer | — | n'importe quel serveur compatible OpenAI. |

## Tests

```powershell
cd I:\hexora\hexora-harness\backend
node --test
```

## Documentation

- `docs/00-REVUE-LINKS.md` — revue des liens fournis, ce qui est repris (concepts) et écarté.
- `docs/01-ARCHITECTURE.md` — architecture backend/frontend, protocole SSE, sécurité, confirmations.

## Licence / clean-room

Aucun code des projets tiers n'est copié. Les projets cités (Operit, Pi, Droidrun, Mobile MCP,
DeepSeek Harness Phone) ont des licences différentes (MIT, source-available, etc.) : vérifier
chaque licence avant toute réutilisation de code. Ici seuls des principes et protocoles publics
(OpenAI chat completions, SSE, uiautomator XML, HTTP) sont implémentés.
