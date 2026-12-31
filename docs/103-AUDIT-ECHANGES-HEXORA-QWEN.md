# Audit des échanges APK Hexora / backend / Qwen4

Date : 2026-12-31. Sources : logs runtime Qwen4 sur appareil, backend.log,
logcat, tests live MCP/HTTP, code frontend/backend/Kotlin.

## P0 — bloquants ou coûteux

1. **Internet externe cassé depuis le backend embarqué**
   - `web_search`, `web_fetch`, `git_remote` échouent : `fetch failed`,
     `resolution DNS impossible (ENOTFOUND)`, `curl rc=6 Could not resolve host`.
   - Preuve inverse : `/system/bin/curl https://example.com` depuis `adb shell`
     retourne 200. Le backend (uid 10454, ctx `u:r:magisk:s0`) ne résout pas.
   - Impact : pas de web, pas de GitHub/GitLab, Reddit inutilisable, connecteurs
     externes HS.
   - Piste : faire sortir les requêtes externes par le pont natif Android
     (HTTP/DNS via l'app) ou par un proxy/root shell hors contexte backend.

2. **Qwen4 : erreur mémoire 503 sur le pool MoE prefill**
   - Erreur : `Shared MoE prefill pool could not allocate ... Memory safety
     limit reached: 999 MiB available, 944 MiB reserved, 61 MiB per chunk`.
   - Conséquences observées : requête agent/automatisation en échec, serveur
     Qwen en santé 503, warmup annulé, nécessité de redémarrer l'app.
   - Contexte : ctx 16384, budget 12600 Mo, MemAvailable ~1–1,4 Go.
   - Piste : réduire le contexte/la réserve, adapter le chunk prefill, ou
     augmenter la marge mémoire ; ajouter un retry unique (déjà ajouté côté
     provider, mais insuffisant si la mémoire reste sous le seuil).

3. **Qwen4 : configuration DFlash2 sous-optimale**
   - `QwenEngineHost` force `HEXORA_DRAFT_P_MIN=0.65` par défaut ; le profil
     Q4_0 officiel utilise plutôt `p_min=0.30`/auto.
   - Logs réels : task 492 = 133 pas dont **76 zéro** (57 %), acceptation
     35,7 %, 12,82 tok/s ; task 627 = 120 pas dont **64 zéro** (53 %),
     acceptation 47,7 %, 13,42 tok/s.
   - Piste : passer par défaut à `auto` (0.30 pour Q4_0 cache <=140), ou
     exposer le réglage ; re-mesurer avec prompt long.

4. **Cache prompt désactivé et recalcul complet à chaque tour**
   - Logs : `prompt cache is disabled - use --cache-ram N`, puis
     `forcing full prompt re-processing due to lack of cache data` à chaque
     requête (479 / 1019 / 1400 tokens), TTFT 3,5–11 s.
   - Contexte checkpoint unique (max 1) ; pas de réutilisation multi-tours.
   - Piste : activer un cache prompt/KV borné ou compacter/réutiliser les
     préfixes ; mesurer TTFT avant/après.

## P1 — qualité, stabilité, observabilité

5. **Avertissement chat template à chaque requête**
   - `render_message_to_json: Neither string content nor typed content is
     supported by the template. This is unexpected and may lead to issues.`
   - Répété sur toutes les tâches ; risque sur les messages outils/pièces
     jointes. Vérifier la construction des messages envoyés à Qwen4.

6. **Processus `:qwen` mort-vivant déjà observé**
   - Processus vivant mais port 8080 fermé, UI `ECONNREFUSED`.
   - Un correctif `isEngineReadyButApiDead()` + redémarrage `:qwen` est
     intégré, mais pas encore validé par un test de stress prolongé.

7. **Logs backend trop pauvres**
   - `backend.log` ne contient que les lignes de démarrage ; aucune trace des
     requêtes, erreurs provider, appels d'outils ou décisions d'automatisation.
   - Le journal d'exécution existe côté store mais l'observabilité en direct
     manque. Ajouter logs structurés par requête/erreur.

8. **Git local indisponible sur le téléphone**
   - `git_status` échoue : `git: inaccessible or not found` (pas de binaire
     git dans le PATH/Termux accessible). Le connecteur GitHub/GitLab est
     présent mais bloqué par le DNS backend (P0.1).

9. **Reddit non configuré**
   - `reddit` retourne proprement `Reddit OAuth non configure` ; il faut
     renseigner `REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET`,
     `REDDIT_REFRESH_TOKEN` (ou `REDDIT_ACCESS_TOKEN`).

10. **Services optionnels non lancés**
    - Hexora Q40 8081 : `ECONNREFUSED` (normal si serveur non lancé).
    - OP15 8899 et OP15 Toolkit 8766 : injoignables (normal si non lancés).
    - AICore / AI Unit : ponts natifs en ligne.

11. **Modèle par défaut différent de l’officiel 0.5.16.1**
    - Notre app utilise Q4_0 legacy (`qwen4-les-hexagon.gguf` + DFlash2 Q4_0) ;
      l’officiel 0.5.16.1 par défaut est `qwen4-35b-a3b-iq2-nl-g16` avec
      DFlashSpine IQ2/IQ4. Les tok/s officiels ne sont pas directement
      comparables sans même modèle/protocole.

12. **Sécurité / contexte d’exécution backend**
    - Backend lancé en `uid=10454 ctx=u:r:magisk:s0` (non-root mais contexte
      Magisk), ce qui peut expliquer les restrictions réseau/DNS et mérite
      une revue de privilèges (outils root via pont natif).
    - Pas de `AccessibilityService` dans le manifeste Hexora (contrairement à
      l’officiel) : contrôle par adb/root/UI automation, pas accessibilité
      native.

## Mise à jour 2026-12-31 — correctifs appliqués et revalidés

### 1. Internet backend via le stack réseau/navigateur Android (P0.1 résolu)
- `BridgeService.kt` expose `POST /net/fetch` (HttpURLConnection, DNS/routes
  Android comme le navigateur, UA Chrome mobile, redirections et taille bornées)
  et `POST /net/dns` (`InetAddress.getAllByName` via netd).
- `netfix.mjs` route `curlFetch`/`externalFetch` et `resolveHostIps` par ces
  endpoints en mode pont embarqué ; `web.mjs` utilise `resolveHostIps` pour son
  contrôle anti-SSRF.
- Tests réels sur le téléphone après réinstallation :
  - `web_fetch https://example.com` → `# Example Domain` (HTTP 200) ;
  - `web_search "llama.cpp hexagon npu"` → 3 résultats DuckDuckGo ;
  - `web_research "Android HttpURLConnection DNS"` → 2 sources lues ;
  - `git_remote repo gat45/hexora-beta` → métadonnées GitHub complètes.
- `android_open_url` ouvre toujours les liens dans le navigateur Android
  (`am start -a android.intent.action.VIEW`).

### 2. Qwen4 : crash HX40 / 503 au 2e tour corrigé par les libs 0.5.16.1 (P0.2/P0.3)
- Cause isolée dans logcat : avec les libs du fork HX59, dès qu'une même forme
  de batch était rejouée (ex. 2e prompt identique ou même longueur), le tenseur
  `ffn_moe_topk` contenait des flottants résiduels → `HX40 READ_A` → worker
  arrêté → health 503. Ni `LLAMA_GRAPH_REUSE_DISABLE=1`, ni
  `ctx_checkpoints=0`, ni la désactivation `GGML_HEXAGON_*` ne corrigeaient.
- Correctif : remplacement des libs natives locales (`jniLibs`, ignorées par
  git) par celles de l'APK officielle 0.5.16.1 (mêmes symboles JNI, y compris
  `libggml-vulkan.so` requis par `libmobiinfer.so`). Le code Kotlin reste
  inchangé sur `ctx=16384`, budget 12600 Mo et `p_min=0.65`.
- Tests réels après réinstallation :
  - 3 complétions consécutives dont deux fois le même prompt `BONJOUR` :
    toutes OK (`BONJOUR`, `BONJOUR`, `MERCI`), santé `/health` 200 ;
  - préfill 2e tour identique ~35–61 tok/s, décodage ~18–20 tok/s sur le même
    prompt ; plus de HX40 ni de worker stoppé ;
  - cache prompt laissé désactivé (défaut officiel Android) car son activation
    avec le fork provoquait un blocage au 2e tour ; à retester avec les libs
    officielles si besoin.
- Le budget mémoire reste à surveiller (503 mémoire déjà observé sous forte
  pression) ; le retry provider et le redémarrage `:qwen` restent en place.

### 3. Angles morts RAG / agent / observabilité (2026-12-31, audit memoirMd)
- **RAG** : `rag_index` sans `paths` conserve désormais les fichiers déjà
  indexés au lieu de les perdre en ne gardant que le contenu applicatif ; les
  racines enregistrées correspondent aux documents présents. `rag_search`
  déduplique les extraits identiques (notes/sessions dupliquées) avant `top_k`.
- **Agent** : injection automatique des extraits RAG locaux pertinents dans le
  prompt système (données non fiables, sources citées), en plus de la mémoire
  active ; le prompt rappelle `rag_search`/`rag_index`.
- **Observabilité** : backend journalise chaque requête API/MCP (méthode, route,
  code, durée), les appels d'outils MCP et les erreurs d'outils ; rotation de
  `backend.log` au-delà de 2 Mio.
- **Outils agent** : `parsePromptToolCalls` tolère le format hybride observé
  avec Qwen4 (`TOOL_CALL name {json}` suivi d'un bloc `<tool_call>` XML collé) et
  le format XML natif seul, au lieu de laisser l'appel brut comme réponse.
- **Cache prompt Qwen4** : testé avec les libs officielles (`cache_ram_mib` =
  1024) — activé mais `cached_tokens=0` et recalcul complet (mémoire hybride) ;
  laissé désactivé pour ne pas gaspiller ~1 GiB de RAM.
- Tests backend : **47/47 OK** (dont RAG dédupliqué, conservation des racines
  et injection RAG agent).

### 4. État des autres points
- P1.5 (warning chat template), P1.7 (logs backend pauvres), P1.8 (git local
  absent), P1.9 (Reddit OAuth non configuré) et P1.11 (modèle par défaut
  différent de l'officiel) restent ouverts.
- Tests backend : **46/46 OK** ; APK reconstruit et installé
  (`app-debug.apk`, ~107 Mo avec les libs officielles).

## Points validés en direct (non-problèmes)

- Qwen4 direct API : health 200, réponse en 1,9 s, 11,3 tok/s décodage,
  46,3 tok/s préfill sur prompt court après redémarrage propre.
- `/api/health` OK, 101 outils / 97 disponibles.
- `hardware_full`, `logs_full`, `rag_index`, `rag_search` (hit RAG testé),
  validation d’automatisation (pending → refus → validation → Qwen4 « VALIDE »)
  fonctionnels.
- 46/46 tests backend passent ; APK compilé/installé ; logo présent.
