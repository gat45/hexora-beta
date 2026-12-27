# Architecture â€” backend / frontend

## Vue d'ensemble

```
â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ Frontend (frontend/) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”
â”‚  Chat (SSE, Markdown, cartes outils, carte Confirmer/Annuler)                â”‚
â”‚  Menu : Conversations Â· Outils (switch + journal) Â· MÃ©moire                  â”‚
â”‚  Header : sÃ©lecteur fournisseur/modÃ¨le                                      â”‚
â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â–²â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”¬â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜
                â”‚ fetch /api/* (JSON) + text/event-stream       â”‚ static files
â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”´â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ Backend Node (backend/src) â”€â”€â–¼â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”
â”‚ server.mjs   routes HTTP, SSE, statique, auth token optionnelle             â”‚
â”‚ agent.mjs    boucle modÃ¨leâ†”outils (â‰¤12 tours), sessions, confirmations       â”‚
â”‚ providers.mjs client OpenAI-compatible (stream SSE, tool_calls, fallback    â”‚
â”‚               protocole texte TOOL_CALL, timings tok/s)                     â”‚
â”‚ tools.mjs    registre, permissions, validation, confirmation, journal       â”‚
â”‚ adb.mjs      adb devices / shell / exec-out, parsing uiautomator XML        â”‚
â”‚ store.mjs    persistance JSON (sessions, mÃ©moire, journal, rÃ©glages)        â”‚
â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜
                â”‚
        adb / uiautomator / appareil Android (CPH2747â€¦)   +   serveur LLM local
```

## Flux d'un tour de conversation

1. `POST /api/sessions/:id/messages` `{text, provider}` â†’ rÃ©ponse `text/event-stream`.
2. Backend ajoute le message utilisateur, injecte les souvenirs pertinents, appelle le
   fournisseur avec la liste des outils activÃ©s et disponibles.
3. Ã‰vÃ©nements SSE Ã©mis :
   - `text` `{delta}` â€” tokens au fil de l'eau (stream) ou bloc unique (fournisseur sans stream) ;
   - `tool_start` `{id, toolId, args}` puis `tool_end` `{id, toolId, ok, text, durationMs}` ;
   - `confirmation` `{toolId, description, args, expiresAt}` â€” la boucle est **suspendue** ;
   - `done` `{message, tokensPerSecond}` ou `error` `{message}`.
4. Si une action sensible est demandÃ©e, la session garde `pending = {call, remaining, ...}`.
   L'utilisateur clique **Confirmer** ou **Annuler** â†’ `POST /api/sessions/:id/confirm`
   `{approve}` â†’ mÃªme flux SSE qui exÃ©cute (ou refuse) l'outil, ajoute le message `tool`
   correspondant, traite les appels restants puis reprend la boucle modÃ¨le.
5. Chaque exÃ©cution rÃ©elle d'outil est ajoutÃ©e au journal (page Outils).

Un seul `pending` par session ; une action expire aprÃ¨s 120 s (traitÃ©e comme annulÃ©e).

## Outils

## Outils (31)

| Domaine | Outils |
| --- | --- |
| MÃ©moire / diagnostic | `memory_add`, `memory_search`, `list_tools` |
| Lecture Android | `android_ui`, `android_screenshot`, `android_foreground`, `android_apps`, `android_clipboard_get`, `android_notifications`, `android_logcat`, `android_crash`, `android_device_info`, `android_hardware`, `android_contacts`, `android_calendar_events` |
| Fichiers Android | `android_files` (`list`/`read`), `android_write_file` (confirmÃ©) |
| Actions Android (confirmÃ©es) | `android_tap`, `android_swipe`, `android_longpress`, `android_input`, `android_key`, `android_launch`, `android_open_url`, `android_clipboard_set` |
| Attente | `android_wait` |
| OP15 Toolkit | `op15_toolkit_status`, `op15_toolkit_get`, `op15_toolkit_post` (confirmÃ©) |
| Shell | `device_shell` (confirmÃ©, `ALLOW_SHELL=1`) |

Tout outil peut Ãªtre dÃ©sactivÃ© depuis la page Outils (`POST /api/tools/:id`). Les plugins locaux
`plugins/*.mjs` peuvent enregistrer d'autres outils via `export function register({ register, store, adb }) {}`.

## Protocole texte pour modÃ¨les sans tool-calling

Pour `qwen4` (clone MobiInfer 8080), le prompt systÃ¨me liste les outils et demande :
`TOOL_CALL identifiant {"param":"valeur"}`. Le backend analyse la rÃ©ponse, la convertit en
`tool_calls` internes, exÃ©cute, et rÃ©injecte les rÃ©sultats comme messages `tool` au tour
suivant. Les champs `chat_template_kwargs` ne sont **pas** envoyÃ©s Ã  ce fournisseur.

## SÃ©curitÃ©

- Aucune action Android Ã  effet de bord n'est exÃ©cutÃ©e sans confirmation (sauf si un outil est
  explicitement marquÃ© `confirm:false`, ce qui n'est le cas que des lectures/mÃ©moire).
- `device_shell` dÃ©sactivÃ© par dÃ©faut ; jamais de root implicite (`su` non utilisÃ©).
- `HARNESS_TOKEN` protÃ¨ge toutes les routes `/api/*` (Bearer ou `?token=` pour le SSE).
- CORS : mÃªme origine par dÃ©faut (frontend servi par le backend).
- Limites : corps JSON â‰¤ 1 Mo, sortie outil tronquÃ©e Ã  8 000 caractÃ¨res dans l'historique.

## Persistance (`DATA_DIR`, dÃ©faut `../data`)

- `sessions.json` â€” conversations, messages OpenAI, fournisseur, pending.
- `memory.json` â€” souvenirs `{id, text, source, createdAt}`.
- `journal.json` â€” 200 derniÃ¨res exÃ©cutions d'outils.
- `tool-controls.json` â€” outils dÃ©sactivÃ©s.
- `screenshots/` â€” captures PNG.

