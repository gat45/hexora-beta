# Agent autonome Hexora — recherche Internet (RAG, mémoire, Git, Reddit, sécurité)

Date : 2026-12-31. Sources consultées et synthèse pour l'agent embarqué Hexora Harness.
État code associé : outils Git local/GitHub/GitLab, RAG fichiers+application, matériel/logs root
et automatisations déjà intégrés dans le backend ; connecteur Reddit OAuth restant à brancher.

## 1. Architecture minimale d'un agent autonome

Un agent fiable combine quatre primitives : raisonnement, mémoire, outils et planification [1].
La boucle de base est perception → raisonnement → action → observation, répétée jusqu'au but
ou à une limite de pas [1]. Les motifs utiles sont ReAct (raisonner/agir par étapes),
Plan-and-Execute (plan puis exécution) et la réflexion/critique pour corriger une sortie [1].
La couche outil doit être standardisée (JSON Schema, MCP/OpenAPI) et la production exige
observabilité, limites de pas/coûts et validation humaine pour les actions irréversibles [1].

Pour Hexora, cela se traduit par : boucle agent déjà présente côté backend Node, registre
d'outils avec confirmations, journal d'exécution, checkpoints de mission et automatisations
persistantes ; il reste à renforcer le budget de pas, la traçabilité des appels et les tests
d'évaluation reproductibles.

## 2. Ce que montrent Muse et OpenClaw

Muse (Meta, 2026) est un agent personnel hébergé dans le cloud, sur une VM Linux dédiée par
utilisateur. Son architecture sépare le runtime agent des contrôles système : conteneur non
privilégié, superviseur réseau `Sentinel` pour toute sortie/connecteur, credentials isolés
dans un daemon (`authd`) avec jetons de substitution que le modèle ne voit jamais, suivi de
teinte (`tainted egress`) et confirmation humaine pour les actions irréversibles [5].
Muse n'est pas auto-hébergeable et ne remplace pas un agent local ; ce sont les principes
d'isolation et de gouvernance qui sont réutilisables [5].

OpenClaw illustre un runtime local-first à mémoire en fichiers lisibles/éditables [2].
Sa mémoire est répartie en instructions (`AGENTS.md`), noyau curaté (`MEMORY.md`, `USER.md`),
épisodique (notes quotidiennes/transcriptions) et prospectif (intentions et cron) [2].
Chaque entrée porte une provenance (`owner`, `agent`, `untrusted`, `system`) ; un contenu
web/outil marqué non fiable ne devient jamais une instruction fiable, et les souvenirs d'un
projet Git sont tagués par l'origine du dépôt [2].

La recherche MemTier sur LongMemEval-S montre qu'une mémoire d'agent longue durée gagne à
être structurée : stockage épisodique JSONL avec provenance, puis consolidation asynchrone
vers un étage sémantique [3]. Son moteur de récupération combine BM25, décroissance
temporelle, poids cognitif (succès/échec des outils) et bonus de niveau ; les meilleurs
résultats du papier sont obtenus avec peu de faits injectés (k=2, 600 jetons) [3].
Le résultat central est que la qualité de l'architecture de récupération pèse plus que le
changement de modèle ou le réglage fin des poids [3].

## 3. RAG et mémoire : ce qu'il faut viser pour Hexora

Le pipeline RAG standard est ingestion → découpage en chunks (ex. 512 jetons avec chevauchement)
→ embeddings → index → top-k → génération [1]. Les variantes utiles sont la recherche hybride
BM25 + dense, le RAG agentique (l'agent décide quand et quoi relancer), le RAG sur graphe de
connaissances et le ré-ordonnancement (re-ranking) [1].

Hexora dispose maintenant de deux couches complémentaires : mémoire structurée/evidence et
index RAG BM25 persistant sur fichiers + notes + mémoire + preuves + sessions (`rag_index`,
`rag_search`, `rag_status`, `rag_clear`). Les prochains gains réalistes sont :
- ajouter un ré-ordonnancement ou des embeddings locaux légers si le modèle embarqué le permet ;
- séparer explicitement mémoire épisodique (sessions/outils) et mémoire sémantique consolidée ;
- conserver la provenance et une date de péremption/qualité par souvenir, avec audit des
  contradictions (déjà amorcé par `evidence_*` et `mission_checkpoint`) ;
- injecter moins de chunks mais mieux ciblés (budget de contexte d'abord), et citer
  systématiquement `source:ligne` dans la réponse.

## 4. Git et connecteurs externes

Le dépôt `modelcontextprotocol/servers` liste justement des serveurs de référence
**Filesystem**, **Git**, **Memory** et **Fetch**, ainsi que des transports stdio / Streamable
HTTP et un registre MCP public [4]. Une architecture saine expose donc les outils Git et
fichiers comme des capacités standard, pas comme des scripts ad hoc.

Hexora dispose déjà du Git local (`git_status`, `git_log`, `git_diff`, `git_show`,
`git_branches`), du clone (`git_clone`, confirmé) et d'un connecteur lecture GitHub/GitLab
(`git_remote` : repo, issues, PR/MR, fichiers, commits, recherche ; jetons via
`GITHUB_TOKEN` / `GITLAB_TOKEN`). Pour un usage autonome, garder : lecture sans confirmation,
écriture/push/clone avec confirmation, et jamais de jeton affiché dans les réponses ou la mémoire.

## 5. Reddit en 2026

L'API officielle Reddit Data API exige une authentification OAuth et une approbation de
l'application ; les requêtes non authentifiées sont bloquées, et les anciens endpoints
`.json` publics ne sont plus fiables (HTTP 429/redirect constatés en 2026) [7]. Le quota
gratuit est d'environ 100 requêtes/minute par client OAuth, en moyenne sur 10 minutes, avec
les en-têtes `X-Ratelimit-*` à respecter et un User-Agent descriptif [7]. Les listings se
paginationnent par `after` (100 éléments max), les arbres de commentaires utilisent
`/api/morechildren` en série, et les contenus supprimés doivent être retirés du stockage [7].
Reddit pousse par ailleurs les nouveaux développements vers Devvit [7].

Conséquence pour Hexora : implémenter un connecteur Reddit **lecture seule via OAuth**
(`REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET`, `REDDIT_REFRESH_TOKEN` ou `REDDIT_ACCESS_TOKEN`,
`oauth.reddit.com`, pagination et respect des en-têtes de quota), avec confirmation pour
toute écriture et purge des contenus supprimés ; ne pas reposer sur le scraping `.json`.
Le connecteur n'est pas encore branché dans l'APK, car il nécessite ces identifiants.

## 6. Sécurité d'un agent root sur Android

Les risques propres aux agents à mémoire persistante et accès OS sont documentés : injection
de prompt indirecte via pages/outils, empoisonnement de mémoire ou de sources RAG, exécution
de commandes non validée, chaînes d'outils malveillantes et fatigue de confirmation [6].
Les contre-mesures recommandées sont la séparation des privilèges, la validation et le
sandbox des commandes générées, la provenance/teinte des contenus non fiables, les
confirmations pour les actions sensibles et la journalisation [6].

Sur Termux/Android, bubblewrap n'est pas disponible sans privilèges de namespace ; les
approches réalistes sont `proot-distro --isolated` ou un sandbox utilisateur comme `abwrap`
(seccomp/ptrace, RO-bind du système, RW limité au dépôt, tmp privé) [8]. Pour Hexora :
- garder `root_status`/`root_*` et `device_shell` derrière confirmation et journal d'audit ;
- limiter les chemins écrivables et ne jamais exposer les jetons au prompt ;
- traiter web, Reddit, pages et sorties d'outils comme `untrusted` (ne pas les promouvoir en
  instructions ou en souvenirs durables sans validation) ;
- plafonner les boucles autonomes (pas, temps, coût, nombre de sous-tâches) et prévoir un
  bouton d'arrêt ; conserver les checkpoints pour reprendre sans double effet.

## 7. Ordre de mise en œuvre conseillé

1. Brancher le connecteur Reddit OAuth en lecture, avec gestion du quota et purge.
2. Ajouter la provenance/teinte et un budget de contexte aux souvenirs/RAG Hexora.
3. Passer les actions root/écriture/automatisations sensibles derrière une politique
   d'approbation explicite et un journal consultable dans l'UI.
4. Ajouter un ré-ordonnanceur ou embeddings locaux au RAG, puis mesurer sur des questions
   LongMemEval-S ou un jeu de questions Hexora.
5. Garder l'agent autonome en tâche de fond (automatisations + reprise) avec limites de pas
   et notifications de résultat.

## Références

[1]: https://aiagent.org/tutorials/aiagent-architecture "AI Agent Architecture — Memory, Planning, RAG, Tools and Multi-Agent Systems"
[2]: https://docs.openclaw.ai/concepts/memory-architecture.md "OpenClaw — Memory architecture"
[3]: https://arxiv.org/html/2605.03675v1 "MemTier: Tiered Memory Architecture and Retrieval Bottleneck Analysis for Long-Running Autonomous AI Agents"
[4]: https://raw.githubusercontent.com/modelcontextprotocol/servers/main/README.md "Model Context Protocol servers"
[5]: https://www.vellum.ai/blog/official-muse-breakdown "Official Muse Breakdown (2026)"
[6]: https://arxiv.org/html/2605.25435 "Security of OpenClaw Agents: Fundamentals, Threats, and Countermeasures"
[7]: https://chatterapi.com/blog/reddit-api-guide "How to use the Reddit API: the 2026 developer guide"
[8]: https://github.com/termux/termux-packages/issues/31256 "User-space sandbox for local coding agents on Termux"
