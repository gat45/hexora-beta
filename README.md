# Hexora Harness — backend + frontend

Harnais d'agent Android autonome, réécrit **de zéro** (clean-room) à partir de la revue des
projets de référence envoyés (Operit, Pi Agent, Droidrun Mobile Harness, Mobile MCP,
DeepSeek Harness Phone, Omni, ToolFunnel) et de l'expérience Nexus / OP15 / MobiInfer / OP15 Toolkit.

- **Backend** : Node.js 24, zéro dépendance externe (stdlib uniquement). Agent loop, fournisseurs
  OpenAI-compatibles (Qwen4 8080, OP15 8899, custom), outils Android via `adb`, mémoire, journal
  d'outils, confirmations en attente, automatisations, plugins, streaming SSE, registre lean
  d'outils (`tool_docs` à la demande, principe ToolFunnel).
- **Frontend** : application web mobile-first au look de l'app finale (cadre téléphone sur PC,
  plein écran sur mobile, thème Glass Live Nexus) et PWA installable : chat streaming, Markdown,
  Stop / Copier / Régénérer / Modifier, cartes d'outils avec captures écran, carte
  Confirmer / Annuler, tiroir latéral (conversations + navigation), page Moteurs & IA, Outils
  groupés avec journal, Mémoire, Automatisations, dictée et lecture vocales navigateur.

## Fonctionnalités

**Backend**
- Agent loop (12 tours max), sessions persistantes, compaction du contexte (~24k caractères), mémoire injectée.
- Fournisseurs OpenAI-compatibles : `qwen4` (8080, protocole texte `TOOL_CALL`, pas de `chat_template_kwargs`),
  `op15` (8899, SSE + tools natifs + `enable_thinking=false`), `custom` ; test de moteur (`/api/providers/:key/test`).
- **116 outils** : 53 outils du harnais + **63 outils OP15 Toolkit** chargés dynamiquement depuis son API
  (`GET /tools`, `POST /tools/{name}/invoke`, jeton lu automatiquement sur l'appareil via root ou `OP15_TOOLKIT_TOKEN`,
  confirmation pour les outils `sensitive`, 63 disponibles quand l'app OP15 Toolkit tourne).
  AICore (`aicore_summarize/proofread/rewrite/status`) et `aiunit_translate` fonctionnent via le pont natif
  `/aicore/*` s'il existe, sinon **repli réel sur OP15 Toolkit** (`aicore_generate`, `aicore_status_probe`,
  `translate_text_oem`) — vérifié sur le CPH2747 (Gemini Nano `AVAILABLE`, résumé généré en 1,9 s).
  Contrôle Android complet (UI, tap, swipe, appui long, saisie, touches, lancement,
  apps, app au premier plan, presse-papiers, notifications, logcat, crash, infos appareil, matériel,
  fichiers lecture/écriture, contacts, calendrier, ouverture URL, capture écran), OP15 Toolkit (GET/POST/DELETE),
  `device_shell` optionnel, `tool_docs` (doc complète d'un outil), `app_card` (cartes d'usage par application),
  **recherche web** (`web_search`, `web_fetch`, `web_research` avec garde-fou anti-SSRF et sources `[SOURCE n]`),
  **traitement de texte gardé** (`text_process` : rewrite / fix / translate_en / summarize, rejet des recopies,
  pertes de nombres et réponses conversationnelles), **miroir écran** (`GET /api/screen/frame`).
- Confirmations suspendues + reprise pour toute action sensible ; journal de 200 exécutions ; activation par outil ;
  **épinglage** d'outils (toujours proposés au modèle) et **filtrage par intention** des outils proposés.
- **Façade MCP** (`POST /mcp`, JSON-RPC 2.0 Streamable HTTP) : `initialize`, `tools/list`, `tools/call` —
  expose les outils du harnais aux clients MCP (confirmation via `__confirmed: true`).
- Régénérer / éditer un message ; plugins locaux (`plugins/*.mjs`) ; automatisations périodiques persistantes.
- Pont adb avec détection automatique du bon binaire (évite le conflit de versions adb).
- `/api/engines` : état live Qwen4, OP15, OP15 Toolkit, AICore/AI Unit (ponts natifs déclarés).

**Frontend**
- Chat streaming token par token, Markdown, Stop, Copier, Régénérer, Modifier un message.
- Cartes d'outils avec rendu des captures écran, carte Confirmer / Annuler.
- Dictée vocale (Web Speech Recognition) et lecture vocale des réponses (SpeechSynthesis).
- Pièce jointe texte (📎, fichiers texte/JSON/code jusqu'à 20 000 caractères) envoyée au modèle ; **★ épingler** un outil dans la page Outils ; cartes d'applications éditables dans Mémoire.
- Onglets Outils (groupés + switch + journal), Mémoire (souvenirs + cartes d'applications), Automatisations, Moteurs & IA.
- **Écran du téléphone** : miroir live de l'appareil (captures adb renouvelées toutes les ~1,2 s) affiché dans l'UI
  (page `?view=screen`), sans scrcpy.
- **Onglet OP15** (`?view=op15`) : tableau de bord temps réel (rafraîchi toutes les 2 s) — CPU (charge %,
  fréquences par cluster), GPU (Adreno, MHz, charge, température), NPU/HTP (Hexagon, CDSP/ADSP), RAM avec
  **top 8 des consommateurs** (Mo, barre, croix ✕ = force-stop de l'application via `POST /api/op15/kill`,
  processus système/natifs refusés), charge système/uptime, batterie, **températures : les 3 zones les plus
  chaudes puis liste complète dépliable au clic**, **stockage par partition** (/data, /system, /vendor, /product,
  /odm, etc. avec % numérique), statut root/Magisk/SELinux.
  **Terminal intégré** (shell ou `su` root, presets, historique ↑/↓) via `GET /api/op15/status` et
  `POST /api/op15/terminal`.
- **Outils gérés par l'agent** : groupe *Root* (`root_status`, `root_hardware`, `root_files` list/read/stat/find,
  `root_write`, `root_delete`, `root_exec`), *OEM* (`oem_status`, `oem_translate`, `oem_ocr_scan`, `oem_oconnect`),
  *AICore* (`aicore_status`, `aicore_summarize`, `aicore_proofread`, `aicore_rewrite`) et *AI Unit*
  (`aiunit_status`, `aiunit_translate`, `aiunit_call`) via le pont natif HTTP `NATIVE_BRIDGE_URL` (défaut
  `http://127.0.0.1:8790`, chemins `/aicore/*` et `/aiunit/*`) — 53 outils au total, activation/épinglage/journal.
- Sélecteur moteur, réglages fournisseur + bouton « Tester le moteur ».
- PWA `manifest.webmanifest` + icône, installable sur l'écran d'accueil.

## Lancer

```powershell
powershell -ExecutionPolicy Bypass -File I:\hexora\hexora-harness\start-backend.ps1
# ou
cd I:\hexora\hexora-harness\backend
node src/server.mjs
# http://127.0.0.1:4317
```

`start-backend.ps1` choisit `platform-tools\adb.exe` et redirige `tcp:8080` (Qwen4) et `tcp:8899` (OP15) du téléphone vers le PC.
Pour ouvrir l'UI depuis le téléphone : `adb reverse tcp:4317 tcp:4317` puis Chrome sur `http://127.0.0.1:4317`.

Variables d'environnement :

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `PORT` | `4317` | port HTTP (backend + frontend) |
| `HOST` | `127.0.0.1` | écoute HTTP |
| `DATA_DIR` | `../data` | sessions, mémoire, journal, captures |
| `ADB` | platform-tools ou `adb` | chemin de l'exécutable adb |
| `DEVICE_ID` | premier appareil | `-s <id>` pour cibler le CPH2747 |
| `ALLOW_SHELL` | `0` | autorise l'outil `device_shell` (toujours confirmé) |
| `HARNESS_TOKEN` | vide | si défini, exige `Authorization: Bearer <token>` sur `/api/*` |
| `OP15_TOOLKIT_URL` | `http://127.0.0.1:8766` | base de l'API locale OP15 Toolkit (tools `op15_toolkit_*`) |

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

- `docs/00-REVUE-LINKS.md` — revue complète de tous les liens fournis (Operit, Pi, Droidrun, Mobile MCP, DSH, Omni, ToolFunnel, papiers arXiv) et matrice de reprise.
- `docs/01-ARCHITECTURE.md` — architecture backend/frontend, protocole SSE, sécurité, confirmations, outils.
- `docs/02-VALIDATION.md` — plan de validation scientifique (AndroidWorld / AndroidLab / MobileWorld).

## Licence / clean-room

Aucun code des projets tiers n'est copié. Les projets cités (Operit, Pi, Droidrun, Mobile MCP,
DeepSeek Harness Phone, Omni, ToolFunnel) ont des licences différentes : vérifier chaque licence
avant toute réutilisation de code. Ici seuls des principes et protocoles publics (OpenAI chat
completions, SSE, uiautomator XML, HTTP, MCP) sont implémentés.

## APK autonome (backend embarque sur le telephone)

L'APK `hexora-harness.apk` embarque desormais :
- le **backend Node complet** (fichiers `backend/src` + `frontend` synchronises en assets Gradle), servi sur `127.0.0.1:4317` par le telephone lui-meme ;
- le **runtime Node** (`libnode.so` + bibliotheques dans `assets/nodelibs`), lance automatiquement par `BridgeService` au demarrage de l'app ;
- le **pont natif 8790** (AICore/Gemini Nano ML Kit Prompt, root su local, TTS, thermique, vibration, notification, getprop, capture ecran, ecriture root) ;
- les outils backend passent par le pont natif (`HEXORA_DEVICE_BRIDGE=1`) : plus besoin d'adb ni de PC pour l'app.

Prerequis : root Magisk autorise pour l'UID de l'app (`com.hexora.harness`), et pour Qwen4 le clone MobiInfer (moteur 8080) tant que son runtime n'est pas embarque dans l'APK.
