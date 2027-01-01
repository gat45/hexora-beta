# Plan — Orbe, Connecteurs, Skills agent, Alternatives MCP, Apps/Chrome, Root/OEM/SELinux

## 0. État actuel (vérifié)
- **Orbe** : mode flottant réactivé via `POST /api/oem/overlay {enable:true}` -> `active:true`,
  capture écran : orbe « H » + panneau flottant visibles. Toggle UI « Mode flottant » conservé.
- **Agents/skills v1 déjà livrés** (commit 615b1737/0e2ca03f) :
  - `backend/src/agents.mjs`, stockage `agents` / `skills`, API `/api/agents`, `/api/skills`,
    `/api/sessions/:id/agent` ; UI « Agents & compétences » + sélecteur d'agent chat.
  - Injection identité/consignes en tête du prompt système, filtrage `allowedTools` (`*` supporté),
    test live « Agent BANANE » -> répond BANANE.
  - Manque encore : connecteurs comme objet de première classe, skills avec `connectors` + `policy`
    + `when_to_use`, activation par session (`activeSkillIds`), UI Connecteurs dédiée, badges outils/chat.
- **MCP** : backend déjà solide (client stateless 2026-07, fallback session, `registerMcpTools`,
  `/mcp` sortant) ; UI encore enterrée dans Moteurs & IA, sans refresh/détail/test.
- **Moteur** : `runtime.json` par défaut `{draft_n_max:3, draft_p_min:0.70}` (si absent), gain mesuré
  ~16,6–17,5 tok/s prose ; plafond structurel = batch de vérification HTP (~7 jetons/cycle).
  DFlash GPU non supporté par les libs officielles (test Vulkan : rc=3 bundle HTP tiled).

---

## 1. UI Connecteurs (surface dédiée) — priorité 1, effort faible
**Objectif** : sortir MCP/Gmail/Bridge de « Moteurs & IA » et donner une vue d'état exploitable.

- Backend (petit) :
  - `GET /api/connectors` : agrège Bridge 8790 (`/health`), Qwen4, Gmail (`status()`), MCP servers
    (`{id,name,url,ok,toolCount,lastError}`), avec `{id,label,state,ok,detail,capabilities}`.
  - `POST /api/mcp/servers/:id/refresh` : re-list tools, met à jour `registerMcpTools`, renvoie diff.
  - `GET /api/mcp/servers/:id/tools` : détail schémas + noms complets `mcp_{server}_{tool}`.
  - `POST /api/mcp/servers/:id/test` `{tool,args}` : exécution test bornée (timeout 10 s, résultats
    2 Ko) à travers le même client ; refuse les tools confirm.
- Frontend :
  - Nouvelle vue `view-connectors` dans le drawer : cartes Bridge / Gmail / Qwen4 / MCP.
  - Carte MCP : état ●/○, N outils, dernière erreur, `↻` refresh, `▾` détail tools (badges read/act),
    bouton « Appeler test », `✕` supprimer, formulaire « + Serveur MCP ».
  - Appbar : pastille santé `X/Y connecteurs OK`, clic -> vue Connecteurs.
  - Vue Outils : badge `MCP · {server}` + `read/act/confirm` (déjà `actionClass` API).
- Tests : `connectors.test.mjs` (mock bridge/MCP), non-régression MCP existante.

## 2. Skills agent v2 (paquets runtime) — priorité 2, effort moyen
**Objectif** : skill = manifeste + prompt court + allowlist tools + connecteurs requis + policy.

- Modèle `skills` étendu (rétrocompatible avec v1) :
  ```json
  {
    "id": "screen_reader", "name": "Lecture d'écran", "description": "...",
    "whenToUse": "Quand il faut lire/comprendre l'UI Android",
    "enabled": true, "systemAddendum": "Privilégie android_ui avant toute action…",
    "allowedTools": ["android_ui", "android_ui_marks", "app_card", "tool_docs"],
    "connectors": ["bridge"], "policy": {"maxSteps": 6, "mode": "LOCAL", "confirm": "inherit"}
  }
  ```
- Sessions : `session.activeSkillIds` (API `GET/POST /api/sessions/:id/skills {ids}`), défaut =
  skills de l'agent sélectionné.
- Agent loop : injection des `systemAddendum` (plafond global 800 car.), intersection/union
  `agent.allowedTools` + skills actives pour filtrer `availableForModel` ; `policy.maxSteps`
  borné ; si connecteur requis down -> warning UI, pas d'appel en boucle.
- UI Skills (dans la vue Agents ou onglet Skills) : cartes avec enable, tools, connecteurs ok/manquant,
  détail éditable, « Utiliser dans le chat » -> `activeSkillIds` ; chips skills actives sous l'appbar
  du chat + `×` pour retirer ; création simple (nom + tools depuis registry + connecteurs).
- Tests : injection bornée, filtrage tools, connecteur manquant désactive l'activation.

## 3. Chat & Outils lisibles — effort faible
- Tool cards : `mcp/{server} · tool · ok · 120 ms` au lieu de l'id brut ; builtin `android_ui`.
- Confirm : afficher « via skill X / connecteur Y » quand applicable.
- Outils : regroupement *Builtin plateforme / Android UI / OEM-root / Mémoire / Web / MCP · serveur /
  Skill-only* ; badges `read | act_reversible | act_consequential`.
- Erreur connecteur dans le chat : bouton « Ouvrir Connecteurs ».

## 4. Alternatives MCP (mode CLI borné + gateway) — effort moyen
- **Natif JS** : déjà la base (bridge, android_*, root_*, oem_*, mémoire, web) — garder.
- **CLI mode borné** (`cli_run`) :
  - `argv: string[]` structuré (jamais de shell string libre), allowlist binaires
    (`adb`, `getprop`, `dumpsys`, `logcat` borné), timeout 3–15 s, stdout max 32 Ko,
    `confirm: true` si root/écriture, audit journal outils.
  - Mode session optionnel `CLI`/chip « Shell borné » : catalogue réduit `cli_run` + lecture device.
  - Variante recommandée : wrappers figés (`adb_devices`, `dumpsys_battery`) plutôt qu'un shell nu.
- **Gateway HTTP/JSON-RPC** : `GET /api/gateway/tools` + `POST /api/gateway/tools/:id` (mêmes
  schemas/policy que tools.mjs) pour scripts/cron/extérieur — pas de dépendance framework.
- **OpenAPI** : import plus tard (mapping spec -> tool schemas) ; **A2A/MQTT** : hors priorité mobile.
- Tests : refus argv hors allowlist, cap stdout, timeout, confirm.

## 5. Apps choisies (UI) + Chrome + Root/OEM/SELinux — effort moyen à élevé
- **Allowlist packages** : store `policy.allowedPackages` (défaut : Settings, Chrome, launcher) ;
  gate dans tools/bridge `android_launch` + actions UI : refus si foreground/package hors allowlist.
- **Verify gate** : déjà présent avant/après UI ; étendre aux packages et prédicats texte/absence.
- **Skills app** : `msgr_read`, `msgr_reply` (confirm avant envoi), `ig_read`, `chrome_open/search/click_text/scroll/tabs` ;
  `app_card` par package ; quotas/heure et confirm sur envoi ; arrêt si login/captcha/2FA.
- **Chrome** : niveau 1 skills UI + `web_fetch` ; niveau 2 hybride lecture ; niveau 3 optionnel
  **CDP** (`chrome_cdp_navigate/click/eval/tabs`) via `adb forward tcp:9222 localabstract:chrome_devtools_remote`
  uniquement si debug USB activé, opt-in explicite, plus tard.
- **Root / OEM / SELinux** : rester **Enforcing** ; primitives nommées allowlistées
  (`engine_restart`, `thermal_set`, `logcat_tail`, `chrome_cdp_forward`) au lieu de `su -c` libre ;
  confirm sur root/write ; journal AVC (`dmesg | grep avc`) pour ajuster ; jamais `setenforce 0`
  ni write `/system`.
- **Social (Instagram/Messenger)** : UI automation uniquement (pas d'API perso Meta), risque ToS/
  checkpoint -> lecture d'abord, envoi avec confirm, jamais de mot de passe dans le LLM.

## 6. Ordre d'implémentation recommandé
1. Vue **Connecteurs** + `/api/connectors` + refresh/détail/test MCP + health appbar. (faible)
2. Badges MCP/actionClass dans Outils + tool cards chat. (faible)
3. Skills v2 : `connectors`, `policy`, `activeSkillIds`, injection/filtre session + chips chat. (moyen)
4. `cli_run` borné + allowlist packages UI. (moyen)
5. Skills Chrome / app social + verify/quotas/confirm. (moyen)
6. CDP Chrome opt-in + outils root/OEM primitives + audit AVC. (élevé, expérimental)

## 7. Critères d'acceptation
- Orbe : `GET /api/oem/overlay` actif, capture montre l'orbe.
- Connecteurs : ajout MCP -> preview tools -> refresh -> test -> suppression ; health appbar cohérent.
- Skills : activer un skill filtre les outils réellement envoyés au LLM et ajoute son addendum ;
  désactiver un connecteur requis bloque l'activation avec message clair.
- CLI : argv hors allowlist refusé, stdout borné, aucune string shell libre.
- Non-régression : backend `node --test` complet + suites Python + golden device.
