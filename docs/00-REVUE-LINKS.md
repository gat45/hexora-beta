# Revue des liens envoyés — ce qui est repris dans Hexora Harness

Synthèse des projets cités dans la demande (les descriptions proviennent des liens et notes
fournis). Aucun code n'est copié ; seuls les concepts d'architecture et les protocoles publics
sont réimplémentés.

| Projet | Lien | Ce qu'il apporte | Ce que Hexora Harness en reprend | Ce qu'il ne reprend pas |
| --- | --- | --- | --- | --- |
| Operit | https://github.com/AAswordman/Operit | Assistant Android autonome : modèles locaux MNN, Ollama/OpenAI, appels d'outils, MCP, mémoire, terminal, accessibilité, Shizuku, STT/TTS, fenêtres flottantes, Tasker | Séparation permissions par outil, mémoire persistante, automations, assistant flottant comme objectif UI, gestion de tâches longues | Code source-available ; aucune dépendance MNN/Shizuku imposée |
| Pi Agent | https://github.com/earendil-works/pi • https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/termux.md | Cœur de raisonnement : boucle modèle↔outils, gestion du contexte, extensions, sessions, fournisseurs interchangeables, reprise après interruption, tourne dans Termux | Boucle agentique bornée (12 étapes), sessions persistantes, fournisseurs interchangeables, reprise via confirmation, sortie structurée | Pas de portage de code ; pas de Node embarqué dans l'app Android |
| Droidrun Mobile Harness | https://github.com/droidrun/mobile-harness • https://github.com/droidrun/mobilerun-portal | Pilotage Android par arbre d'accessibilité simplifié (éléments + coordonnées + clic), sans vision pour chaque action ; ADB seul ou Portal | Outil `android_ui` : arbre uiautomator simplifié `{text,desc,id,bounds,center,clickable}`, puis actions ciblées (`android_tap` par texte ou coordonnées) | Pas de Portal ; adb direct suffit |
| Mobile MCP | https://github.com/mobile-next/mobile-mcp | Outils MCP Android : lister éléments, app au premier plan, lancer app, screenshot, clic, logs, crash | Jeu d'outils équivalent exposé en HTTP/SSE : `android_ui`, `android_tap`, `android_input`, `android_key`, `android_launch`, `android_screenshot` | Pas de serveur MCP (le backend expose directement ses outils) |
| DeepSeek Harness Phone | https://github.com/railgun0325/dsh-phone • https://github.com/ChongYep/Deepseek-harness-mobile | Harnais sur téléphone : Termux, Node, Shizuku, WebView, fichiers, plugins, mémoire, inspection | Architecture backend local + interface web (utilisable dans Termux ou sur PC), inspection d'apps via `adb_launch` et `android_ui` | Pas de clé API distante obligatoire : fournisseurs locaux privilégiés |
| Omni | cité dans la notes (serveur séparé) | Serveur séparé, adaptateur | Séparation stricte backend HTTP / frontend statique | — |
| llama.cpp / OpenAI chat completions | standard public | `/v1/chat/completions`, streaming SSE, `tool_calls`, `chat_template_kwargs.enable_thinking` | Client fournisseur générique ; `enable_thinking=false` pour Qwen3.5/Qwen3 (OP15) ; pas de champ `chat_template_kwargs` pour Qwen4 (MobiInfer 8080) | — |
| OP15 Toolkit / MobiInfer / Nexus | projets locaux OnePlus 15 | Moteurs locaux : clone MobiInfer 35B Q4_0 sur 8080, llama-server root HTP sur 8899, OP15 Toolkit (31 outils, API 8766), Nexus | Fournisseurs `qwen4` et `op15` par défaut ; leçons : une seule grosse modèle en RAM à la fois, mot de passe/confirmation explicite, journal consultable | Pas de couplage direct avec l'app Nexus existante |

## Décisions issues de la revue

1. **Backend/frontend séparés** : le backend expose `/api/*` et SSE ; le frontend est du statique
   sans build (pas de bundler), utilisable depuis un navigateur ou une WebView Android.
2. **Arbre d'accessibilité avant vision** : `android_ui` renvoie un JSON compact ; le modèle
   choisit une cible par texte/index/coordonnées. La vision (capture) reste un outil explicite.
3. **Confirmations obligatoires** pour toute action à effet de bord (tap, saisie, touche,
   lancement, shell). Une seule action en attente par session, avec description, expiration
   120 s, et reprise de la boucle après décision (comme Nexus `pending` mais rattachée à une carte).
4. **Journal d'outils exhaustif** : chaque exécution (succès ou échec) est enregistrée avec
   durée, disponibles dans la page Outils.
5. **Sécurité par défaut** : shell désactivé sauf `ALLOW_SHELL=1` ; pas de root implicite ;
   token optionnel `HARNESS_TOKEN` ; aucune écriture hors du dossier `DATA_DIR`.
6. **Outils activables/désactivables** : l'utilisateur retire un outil du prompt LLM sans le
   désinstaller.
