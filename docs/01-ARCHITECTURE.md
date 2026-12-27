# Architecture — backend / frontend

## Vue d'ensemble

```
┌──────────────────────────── Frontend (frontend/) ────────────────────────────┐
│  Chat (SSE, Markdown, cartes outils, carte Confirmer/Annuler)                │
│  Menu : Conversations · Outils (switch + journal) · Mémoire                  │
│  Header : sélecteur fournisseur/modèle                                      │
└───────────────▲──────────────────────────────────────────────┬──────────────┘
                │ fetch /api/* (JSON) + text/event-stream       │ static files
┌───────────────┴──────────────── Backend Node (backend/src) ──▼──────────────┐
│ server.mjs   routes HTTP, SSE, statique, auth token optionnelle             │
│ agent.mjs    boucle modèle↔outils (≤12 tours), sessions, confirmations       │
│ providers.mjs client OpenAI-compatible (stream SSE, tool_calls, fallback    │
│               protocole texte TOOL_CALL, timings tok/s)                     │
│ tools.mjs    registre, permissions, validation, confirmation, journal       │
│ adb.mjs      adb devices / shell / exec-out, parsing uiautomator XML        │
│ store.mjs    persistance JSON (sessions, mémoire, journal, réglages)        │
└──────────────────────────────────────────────────────────────────────────────┘
                │
        adb / uiautomator / appareil Android (CPH2747…)   +   serveur LLM local
```

## Flux d'un tour de conversation

1. `POST /api/sessions/:id/messages` `{text, provider}` → réponse `text/event-stream`.
2. Backend ajoute le message utilisateur, injecte les souvenirs pertinents, appelle le
   fournisseur avec la liste des outils activés et disponibles.
3. Événements SSE émis :
   - `text` `{delta}` — tokens au fil de l'eau (stream) ou bloc unique (fournisseur sans stream) ;
   - `tool_start` `{id, toolId, args}` puis `tool_end` `{id, toolId, ok, text, durationMs}` ;
   - `confirmation` `{toolId, description, args, expiresAt}` — la boucle est **suspendue** ;
   - `done` `{message, tokensPerSecond}` ou `error` `{message}`.
4. Si une action sensible est demandée, la session garde `pending = {call, remaining, ...}`.
   L'utilisateur clique **Confirmer** ou **Annuler** → `POST /api/sessions/:id/confirm`
   `{approve}` → même flux SSE qui exécute (ou refuse) l'outil, ajoute le message `tool`
   correspondant, traite les appels restants puis reprend la boucle modèle.
5. Chaque exécution réelle d'outil est ajoutée au journal (page Outils).

Un seul `pending` par session ; une action expire après 120 s (traitée comme annulée).

## Outils

## Outils (30)

| Domaine | Outils |
| --- | --- |
| Mémoire / diagnostic | `memory_add`, `memory_search`, `list_tools` |
| Lecture Android | `android_ui`, `android_screenshot`, `android_foreground`, `android_apps`, `android_clipboard_get`, `android_notifications`, `android_logcat`, `android_crash`, `android_device_info`, `android_hardware`, `android_contacts`, `android_calendar_events` |
| Fichiers Android | `android_files` (`list`/`read`), `android_write_file` (confirmé) |
| Actions Android (confirmées) | `android_tap`, `android_swipe`, `android_longpress`, `android_input`, `android_key`, `android_launch`, `android_open_url`, `android_clipboard_set` |
| Attente | `android_wait` |
| OP15 Toolkit | `op15_toolkit_status`, `op15_toolkit_get`, `op15_toolkit_post` (confirmé) |
| Shell | `device_shell` (confirmé, `ALLOW_SHELL=1`) |

Tout outil peut être désactivé depuis la page Outils (`POST /api/tools/:id`). Les plugins locaux
`plugins/*.mjs` peuvent enregistrer d'autres outils via `export function register({ register, store, adb }) {}`.

## Protocole texte pour modèles sans tool-calling

Pour `qwen4` (clone MobiInfer 8080), le prompt système liste les outils et demande :
`TOOL_CALL identifiant {"param":"valeur"}`. Le backend analyse la réponse, la convertit en
`tool_calls` internes, exécute, et réinjecte les résultats comme messages `tool` au tour
suivant. Les champs `chat_template_kwargs` ne sont **pas** envoyés à ce fournisseur.

## Sécurité

- Aucune action Android à effet de bord n'est exécutée sans confirmation (sauf si un outil est
  explicitement marqué `confirm:false`, ce qui n'est le cas que des lectures/mémoire).
- `device_shell` désactivé par défaut ; jamais de root implicite (`su` non utilisé).
- `HARNESS_TOKEN` protège toutes les routes `/api/*` (Bearer ou `?token=` pour le SSE).
- CORS : même origine par défaut (frontend servi par le backend).
- Limites : corps JSON ≤ 1 Mo, sortie outil tronquée à 8 000 caractères dans l'historique.

## Persistance (`DATA_DIR`, défaut `../data`)

- `sessions.json` — conversations, messages OpenAI, fournisseur, pending.
- `memory.json` — souvenirs `{id, text, source, createdAt}`.
- `journal.json` — 200 dernières exécutions d'outils.
- `tool-controls.json` — outils désactivés.
- `screenshots/` — captures PNG.
