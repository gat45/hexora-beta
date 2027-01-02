# HX82 — Hexora : moteur, harnais, UI

Date : 2027-01-02. Base harnais et UI : 3b49c445ed2b3adf8ee133efad38b88b25dcc735 (HX81).
Aucun essai physique, aucun accès disque I:, aucune estimation de débit présentée comme mesure.
Ce rapport documente les changements applicatifs et les tests hôte, pas des captures brutes.

## Chemins critiques et verdict

| Chemin vérifié dans HX81 | Coût évitable / défaut | Correction HX82 | Preuve |
|---|---|---|---|
| frontend/app.js : intervalle 20 s → loadEngines → backend/src/server.mjs /api/engines | 3 sondes /models, toolkit, télémétrie, AICore, AIUnit en série ; scan stockage ; contention potentielle | scope=chat et fournisseur sélectionné ; diagnostics complets accessibles dans Moteurs ; coalescence et annulation UI ; pas de sondage périodique pendant SSE ou en arrière-plan | tests HTTP loopback et unitaires, 1 requête sélectionnée, 401 conservé |
| handleEvent(text) → flushLiveText → mdToHtml → innerHTML | analyse du texte entier et reconstruction DOM à chaque frame | texte incrémental via Text.appendData ; Markdown complet une fois à la fin | fixture 1024 fragments, 4096 caractères insérés, 1 analyse finale ; U06 conserve la coalescence par frame |
| SSE session/done/finally → loadSessions | lectures de la liste redondantes | garder rafraîchissement autoritatif en finally | revue de flux, tests UI et SSE |
| tools/hx64_campaign.py → logs → parse_profile_logcat | si préfixe cumulatif diverge, les anciennes données pouvaient se mélanger aux nouvelles ; deux événements identiques pouvaient être condensés | refuser historique non append-only, conserver multiplicité des événements, checkpoint schema 5 | tests rotation, répétition, même capture et suites existantes |

La somme des délais configurés des sept requêtes série vaut 29,2 s (3×2,5 + 1,5 + 1,2 + 16,5 + 2,5). C'est une borne additionnelle des timeouts réseau configurés, non une latence mesurée ni une garantie de durée totale. Le chat passe de sept sondes à une pour un moteur local déclaré ; aucune pour un fournisseur hors allowlist. Le diagnostic complet conserve son parcours. Un serveur peut encore terminer une sonde déjà partie après annulation côté navigateur.

La fixture de rendu force une frame par fragment ; auparavant 1024 analyses de préfixes croissants, désormais une. L'affichage reste en texte brut jusqu'au rendu Markdown final : changement visuel intentionnel. Les tests ne mesurent pas la durée réelle du WebView ni le coût du reflow.

## Tests réels sur hôte

- Node 24 : `cd backend && node --test` : 108/108 PASS (inclut tests de harnais, SSE, store, outils et nouveau chemin).
- Python : `cd tools && python -m unittest test_hx64_campaign test_hx64_verify_campaign test_hx82_snapshot` : 19/19 PASS.
- Tests avec doubles et serveurs loopback, pas de téléphone. Identité des tokens et performances physiques non évaluées.
- La collecte cumulative relit toujours logcat ; cette correction n'implique pas de gain I/O physique. La comparaison de lignes brutes ne prouve pas une absence de rotation si le contenu est identique. Pour cette preuve, utiliser des séquences natives ou des horodatages et un compteur de pertes.

## Suite discriminante

1. CPH2747 : 10 prompts, T=0, seed 42, 128 tokens, cache76/prefetch8, A/B/B/A. Isoler moteur puis UI. Comparer les hashes des tokens et oracle 40 couches. Ne pas mélanger profilage et mesure de débit.
2. Fonctionnement UI : WebView réel, Performance trace, long tasks, TTFT visible, délai entre événement SSE et peinture, cadence de rendu et RSS JS. Vérifier Markdown final, erreurs, interruption, outils, confirmations.
3. Harnais : capture continue horodatée/numérotée, perte explicite, lease exclusif par appareil. Vérifier que les campagnes de deux hôtes se refusent proprement. Ne pas attribuer une rupture du socket à OOM sans preuves.
4. Android : mesurer file native, binder, temps de queue, temps d'exécution, annulations, destruction ; vérifier le retrait physique des futures annulées. 
5. Moteur : Perfetto/HTP, gate de reclaim, graphe, miss expert, I/O, DMA-BUF, PSI, graph rebuild. Réserver les changements de prélecture, MTP et cache aux essais isolés.
6. Mesurer attente critique non chevauchée, pas la somme des spans imbriqués. Aucun gain tok/s annoncé ici.

## Sources pinées

- https://github.com/gat45/hexora-beta/blob/3b49c445ed2b3adf8ee133efad38b88b25dcc735/frontend/app.js
- https://github.com/gat45/hexora-beta/blob/3b49c445ed2b3adf8ee133efad38b88b25dcc735/backend/src/server.mjs
- https://github.com/gat45/hexora-beta/blob/3b49c445ed2b3adf8ee133efad38b88b25dcc735/tools/hx64_campaign.py
