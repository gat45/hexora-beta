# HX78 — Corrections mémoire, agents, harnais, UI — 2027-01-02

## Périmètre et provenance

Base : https://github.com/gat45/hexora-beta/commit/5a889a108fba199274982b94e8b0b79bdc3c2ccd
Branche : https://github.com/gat45/hexora-beta/tree/codex/hx78-lifecycle-hardening-20270102

Références : https://github.com/gat45/hexora-beta/issues/3 et https://github.com/gat45/hexora-beta/issues/4.
Travail sur copies de travail isolées. Aucun appareil, disque I:, APK, moteur natif ou sauvegarde modifié.

## Corrections et preuves

- A01 : marqueurs de suppression bornés aux sessions actives, nettoyage à la libération ; insertion explicite, pas de résurrection par save.
- A02 : révision de session CAS en processus unique ; paramètres et plan refusés pendant un tour actif.
- A03 : budget d'historique 24 000 caractères, rejet du dernier tour trop grand ; plafond image 2 000 000 caractères. Ce n'est pas un budget de tokens.
- A04 : stockage JSON fail-closed, fichier temporaire unique et suppression en finally. Pas de garantie fsync ni de verrou interprocessus.
- S01 : limite de file SSE 256 Kio, fermeture du client lent plutôt que perte silencieuse de fragments.
- U01–U06 : fermeture lecteur SSE, erreur JSON explicite, réponses obsolètes écartées, polling single-flight et annulation, regroupement du rendu via requestAnimationFrame.
- P01 : requête Q40 finale contrôlée, extraBody non vide refusé en mode strict.
- Agents : groupes de lectures de taille <= 4 ; échéance et signal transmis au fournisseur. Annulation coopérative uniquement.
- Harnais : validation des mesures reprises (compte, durée, digest, débit recalculé), type de durée strict, espace des empreintes texte/IDs distinct ; préflight avant stop ; champs conflictuels refusés ; métrique de prélecture incohérente signalée plutôt que saturée ; étapes négatives rejetées.

## Tests hôte exécutés

Node v24.24.0 : `cd backend && node --test --test-timeout=15000` : 100/100 PASS, 0 échec, durée 2360 ms observée. Contient 12 nouveaux tests. UI testée via VM et doubles, pas WebView physique.
Python 3.12.16 : `cd tools && python -m unittest test_hx64_campaign test_hx64_verify_campaign test_hx78_harness -q` : 23/23 PASS, 0 échec, 1,361 s observée. Contient 7 nouveaux tests. ADB simulé.
`git diff --check` sur backend/UI PASS ; py_compile des deux fichiers Python PASS.
Pas de mesure physique RAM, tok/s, ION, DMA ni de profiling.

## Vérification de publication

Empreintes blob Git calculées localement puis relues via GitHub après publication.

| Chemin | SHA blob local/distant | Concordance |
|---|---|---|
| `backend/src/agent.mjs` | `5b503d9d20f5afecef3eb439e5463e5a3a4dde4d` | OK |
| `backend/src/providers.mjs` | `2d519d8b3bd9968629f9bd0afea4fb22ad0b9a15` | OK |
| `backend/src/server.mjs` | `24933cab995b9b2a07ab84ea957b95630b527f70` | OK |
| `backend/src/store.mjs` | `ebf3856dad734d01a25fe609751391d9c644e6b1` | OK |
| `frontend/app.js` | `1a19badf03cc4576cc3bd9877fcb6fae7a499579` | OK |
| `backend/test/hx78-lifecycle.test.mjs` | `137ff485ca03e38f298a44853ee3ddde5ec391f8` | OK |
| `tools/hx64_campaign.py` | `052c9c6d6d32bc2f8716dc173a85cb13b691f28d` | OK |
| `tools/test_hx78_harness.py` | `87e6b544d0be63a789f2b81c07898b38db68bd16` | OK |

## Reste ouvert — ne pas fermer les issues

- A05 : réécriture JSON complète. La validation préalable ajoute une lecture/parse ; mesurer croissance RSS, latence, contention avant migration WAL/index.
- Budget final agent : inclure prompt système, outils, images et tokenizer. Les fournisseurs ignorant AbortSignal et les outils déjà lancés peuvent dépasser l'échéance.
- SSE : mesurer client lent réel, annulation transport, reconnexion. La fermeture sous pression peut interrompre une réponse ; test WebView réel requis. Compatibilité ancien WebView : polling annulable mais délai automatique seulement si AbortSignal.any/timeout disponibles.
- Harnais : K1 reste refusé tant que l'ABI effective n'est pas confirmée ; config native de démarrage et identité build/processus non prouvées ; contrat de télémétrie native optionnel ; déduplication ambiguë entre requêtes ; verrou/lease exclusif interprocessus non implémenté.
- Checkpoints : digest contrôlé syntaxiquement, pas de recalcul sur IDs absents des artefacts historiques. Namespace explicite pour les nouvelles lignes ; anciens résultats completion traités comme IDs.
- Android natif N01–N07 : pas corrigés dans cette série, compilation et mesures nécessaires. En particulier annulation des tâches de télémétrie, file native, cycle de vie service et mémoire DMA.
- HX77-B physique : ABBA et oracle numérique non exécutés ici.
- Revoir avant fusion : tests physiques, mémoire stable sur campagne longue, aucun changement des jetons, contrôle du contrat Q40 et test de l'UI sous charge.

Verdict : corrections hôte testées et vérifiées côté Git. Validation d'intégration et campagne native restent ouvertes. Pas de merge automatique.
