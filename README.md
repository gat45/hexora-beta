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

## Lancer

```powershell
cd I:\hexora\hexora-harness\backend
node src/server.mjs
# http://127.0.0.1:4317
```

Variables d'environnement :

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `PORT` | `4317` | port HTTP (backend + frontend) |
| `DATA_DIR` | `../data` | sessions, mémoire, journal, captures |
| `ADB` | `adb` | chemin de l'exécutable adb |
| `DEVICE_ID` | premier appareil | `-s <id>` pour cibler le CPH2747 |
| `ALLOW_SHELL` | `0` | autorise l'outil `device_shell` (toujours confirmé) |
| `HARNESS_TOKEN` | vide | si défini, exige `Authorization: Bearer <token>` sur `/api/*` |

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
