# 149 — HX77 : audit du harnais natif, onze contre-exemples hôte

Date : 2027-01-02. Dépôt sujet et destination : gat45/hexora-beta. Branche codex/hx65-integration-20270101. Révision analysée 574b1cf0347931e1efa30bf7de110bcd1ee17532. Ce rapport complète [148](148-HX77-AUDIT-YYDH-INTEGRATION-TODO-20270102.md) (voir aussi lien absolu ci-dessous). Pas d'écriture dans MemLLM, pas de modification du moteur, pas d'accès appareil ou disque local utilisateur. Rapport public limité aux sources publiques du dépôt et aux mesures déjà publiées. Les identifiants matériels et secrets ne sont pas reproduits.

## 1. Périmètre et état

- Source : https://github.com/gat45/hexora-beta/blob/574b1cf0347931e1efa30bf7de110bcd1ee17532/docs/148-HX77-AUDIT-YYDH-INTEGRATION-TODO-20270102.md
- Sources étudiées : hx64_campaign.py, hx64_window.py, hx64.py, cache_oracle.py, deux suites de tests. Empreintes Git exactes des copies hôte :
  - hx64_campaign.py bb42e4ee353d559f2d40a0f105b92e8916393ca5
  - hx64_window.py 43c8c0b309cb9442c8d04b15d39ef5f6c4715dac
  - hx64.py ef3fa1dbf051e146d254165e55bcfe14024e7527
  - cache_oracle.py 8cc097f6408de723009b029ffa0d9d7a5b3255fb
  - test_hx64_campaign.py f4838ad77c7f79a05e7ae65d68705ec6757d870f
  - test_hx64_verify_campaign.py e7bf90ede42ae819d7358c5ffa60e830025a93fe
- Python 3.12.16 ; environnement hôte. Commande tests existants : `python3 -m unittest -v test_hx64_campaign test_hx64_verify_campaign` dans tools ; 16/16 PASS (1.435 s dans cette exécution). Premier essai de collecte hôte : import hx64 manquant, résolu en récupérant ce fichier exact. Aucune erreur de la suite après résolution.
- Témoins : https://github.com/gat45/hexora-beta/blob/e2523af07a0d43c87f97b85c78cea10115b58bf8/docs/audit/hx77-harness-20270102/test_hx77_audit_witness.py ; Git blob 63a47d3ab16f04b0a59c2ee63c12374de68e8219 ; SHA-256 1e76c299ec9f1fa241afab93d26e3167dc3f584d4766f064e63c34ca70d121a0.
- Exécution depuis racine du dépôt (Linux) : `PYTHONPATH=tools python3 docs/audit/hx77-harness-20270102/test_hx77_audit_witness.py -v`. Sur cmd Windows : `set PYTHONPATH=tools`, puis même commande avec python.
- 11/11 témoins PASS (0.003 s), suite agrégée 27/27 (1.465 s). PASS d'un témoin signifie défaut reproduit, NON correction. Ils vivent dans docs/audit, hors suite de production. Aucun ADB réel appelé.

## 2. Défaillances et tests discriminants

| ID | Priorité/statut | Preuve et impact | Correction / test de régression attendu |
|---|---|---|---|
| H01 | P0 REPRODUCED | [run:485](https://github.com/gat45/hexora-beta/blob/574b1cf0347931e1efa30bf7de110bcd1ee17532/tools/hx64_campaign.py#L479-L486) et [expected_window](https://github.com/gat45/hexora-beta/blob/574b1cf0347931e1efa30bf7de110bcd1ee17532/tools/hx64_window.py#L4-L11) refusent K1 même avec W76. Y01 ne peut pas être exécuté par ce harnais. | Définir ABI K0/K1 avec moteur ; autoriser uniquement caps prouvés ; conserver W76 pour comparaisons K1/K2/K3 ; test CLI et géométrie effective. |
| H02 | P0 REPRODUCED | [restore_state](https://github.com/gat45/hexora-beta/blob/574b1cf0347931e1efa30bf7de110bcd1ee17532/tools/hx64_campaign.py#L452-L470) accepte une session contenant -12 tok/s, digest non hexadécimal et timings vides. Un checkpoint peut contaminer les mesures résumées. | Schéma versionné ; revalider timings numériques positifs, 64 hex, exact count, settings, identité ; dériver débit des données, pas de valeur sauvegardée ; refuser corruption. |
| H03 | P0 REPRODUCED | [startup](https://github.com/gat45/hexora-beta/blob/574b1cf0347931e1efa30bf7de110bcd1ee17532/tools/hx64_campaign.py#L308-L319) priorise toute occurrence cache= sur W= ; [session](https://github.com/gat45/hexora-beta/blob/574b1cf0347931e1efa30bf7de110bcd1ee17532/tools/hx64_campaign.py#L352-L360) combine runtime.log et logcat. Fixture ancien cache76 + nouveau W84 acceptée comme W76. Pas une preuve que les logs réels étaient obsolètes. | Un enregistrement effectif atomique, horodatage, PID, nonce, build, phase et séparation cache/prefetch/W ; refuser entrées anciennes et ambiguës. |
| H04 | P0 REPRODUCED | [session](https://github.com/gat45/hexora-beta/blob/574b1cf0347931e1efa30bf7de110bcd1ee17532/tools/hx64_campaign.py#L328-L350) appelle stop() avant lecture/parse CFG et avant contrôle DEBUG_ENV ; JSON invalide provoque arrêt simulé. | Préflight sans mutation ; lease exclusif appareil+package avant force-stop ; refuser appareil occupé ; nettoyer uniquement ressources possédées ; tester JSON invalide, concurrent, exception démarrage/stop. |
| H05 | P0 REPRODUCED | [parse_profile_logcat](https://github.com/gat45/hexora-beta/blob/574b1cf0347931e1efa30bf7de110bcd1ee17532/tools/hx64_campaign.py#L125-L169) accepte miss=-12, interval_ms=-1, calcule hit>100% sans avertissement. | Entiers non négatifs, durée finie positive, largeur/phase/layers cohérentes ; avertissement bloquant s'il s'agit de champs nécessaires ; injecter négatifs, NaN, Inf, fractions et compteurs reset. |
| H06 | P0 REPRODUCED (contrat incomplet) | [token_metrics](https://github.com/gat45/hexora-beta/blob/574b1cf0347931e1efa30bf7de110bcd1ee17532/tools/hx64_campaign.py#L175-L191) valide réponse sans version comptage ni hx64 natif ; session accepte hx64 absent [L394-L397](https://github.com/gat45/hexora-beta/blob/574b1cf0347931e1efa30bf7de110bcd1ee17532/tools/hx64_campaign.py#L394-L397). Débit générique possible ; preuve DFlash/HX impossible. | Mode strict fork : exiger version v2, profil attendu, failures=0, context, graphe, K effectif, compteurs, type spéculatif. Mode officiel explicitement débit seul, sans assimilation à oracle. |
| H07 | P0 REPRODUCED | [token_metrics](https://github.com/gat45/hexora-beta/blob/574b1cf0347931e1efa30bf7de110bcd1ee17532/tools/hx64_campaign.py#L184-L190) accepte predicted_ms=true (bool est un int Python), retourne 127000 tok/s. | Refuser bool et entier non conforme ; accepter seulement nombre réel fini >0 ; revalider reprise et chat ; tester unités et limites. |
| H08 | P1 REPRODUCED (contrat) | [token_metrics_chat](https://github.com/gat45/hexora-beta/blob/574b1cf0347931e1efa30bf7de110bcd1ee17532/tools/hx64_campaign.py#L194-L209) hash du texte ; [check_reference](https://github.com/gat45/hexora-beta/blob/574b1cf0347931e1efa30bf7de110bcd1ee17532/tools/hx64_campaign.py#L432-L434) compare uniquement modèle+digest, sans namespace. Fixture digest identique avec type hash différent acceptée. Pas une collision SHA256 cryptographique. Chat ne confirme pas seed, température ni cache effectifs. | Identité explicite token_ids vs text, model/artifact hash, prompt template ; aucune revendication identité tokens depuis chat ; tests namespace et tokenizer. |
| H09 | P1 REPRODUCED (clamp) | [parse_profile_logcat](https://github.com/gat45/hexora-beta/blob/574b1cf0347931e1efa30bf7de110bcd1ee17532/tools/hx64_campaign.py#L148-L156) accepte pf_used=160 pour pf_pub=100 et affiche 100%. Même clamp agrégé L527. | Garder valeurs brutes ; définir invariant selon sémantique moteur (publications vs utilisations répétées) ; alerter sur incohérence si ratio défini, ne pas masquer par min. |
| H10 | P1 REPRODUCED | [fields](https://github.com/gat45/hexora-beta/blob/574b1cf0347931e1efa30bf7de110bcd1ee17532/tools/hx64_campaign.py#L63-L65) dict écrase miss=12 miss=99 ; garde 99. | Parser strict par champ et unité ; rejeter duplicata contradictoire ; accepter doublons uniquement si explicitement identiques et comptabilisés. |
| H11 | P1 REPRODUCED (ambiguïté) | [parse_profile_logcat](https://github.com/gat45/hexora-beta/blob/574b1cf0347931e1efa30bf7de110bcd1ee17532/tools/hx64_campaign.py#L115-L124) supprime ligne identique même après autre index ; [session](https://github.com/gat45/hexora-beta/blob/574b1cf0347931e1efa30bf7de110bcd1ee17532/tools/hx64_campaign.py#L406-L423) déduplique toutes lignes identiques. Une requête distincte avec trace identique est indiscernable d'une répétition de snapshot. | Identifiant session/requête/phase/step monotone, timestamps conservés ; lire incrémentalement ; fixture warmup + 2 requêtes identiques, un vrai doublon snapshot ; compter chaque étape une fois. |

## 3. Différence entre les deux harnais déjà dans Hexora-beta

CODE_CONFIRMED : [hx64.py validate](https://github.com/gat45/hexora-beta/blob/574b1cf0347931e1efa30bf7de110bcd1ee17532/tools/hx64.py#L31-L64) impose draft_accounting_version=2, profile, failures=0, context=16384 et géométrie ; pour profile, missing_io=0 et cohérence appels/rollbacks. [cache_oracle validate_tokens](https://github.com/gat45/hexora-beta/blob/574b1cf0347931e1efa30bf7de110bcd1ee17532/tools/cache_oracle.py#L728-L764) contrôle type draft-dflash et comptage. Le nouveau campaign.py a une voie compatible APK officielle qui rend ces garanties facultatives. La comparaison de débits ne doit pas dégrader les contrôles du fork. Ne pas réimporter aveuglément hx64.py : son ratio d'acceptation divise par draft_n, incompatible sans garde avec K0/no proposals, et il ne prend pas en charge les nouveaux modes. Extraire un validateur unique à deux profils explicites.

Autres angles CODE_CONFIRMED / risque OPEN (non testés matériel):
- [run:488-515](https://github.com/gat45/hexora-beta/blob/574b1cf0347931e1efa30bf7de110bcd1ee17532/tools/hx64_campaign.py#L488-L515) : build est une étiquette CLI, pas le SHA mesuré du binaire chargé. Endpoint auto ; reprise ne prouve pas l'APK ni GGUF, fingerprint, ABI. Distinguer identité modèle, tokenizer, lib/skel, app et flags effectifs. Vérifier process maps et build ID côté moteur, ne pas exposer chemins privés.
- [run:514](https://github.com/gat45/hexora-beta/blob/574b1cf0347931e1efa30bf7de110bcd1ee17532/tools/hx64_campaign.py#L499-L515) : redémarrage final inconditionnel, même suite à erreur. Peut masquer exception première ou laisser appareil différent de son état initial. Tester les deux erreurs et restauration, ne redémarrer que suivant état initial et ownership.
- [ports](https://github.com/gat45/hexora-beta/blob/574b1cf0347931e1efa30bf7de110bcd1ee17532/tools/hx64_campaign.py#L285-L305) : fallback free-port ferme socket avant forward ; TOCTOU, plain forward peut réaffecter un mapping, tcp:0 peut avoir alloué sans renvoyer port (version ADB ancienne). Tester inventaire avant/après, --no-rebind si disponible, absence de fuite et préservation de forward tiers.
- [session:339](https://github.com/gat45/hexora-beta/blob/574b1cf0347931e1efa30bf7de110bcd1ee17532/tools/hx64_campaign.py#L334-L340) : p_min arrondi à deux décimales dans env, runtime.json garde précision originale ; CLI accepte float arbitraire. Normaliser/rejeter avant lancement et vérifier valeur réellement appliquée.
- [trace_chunk](https://github.com/gat45/hexora-beta/blob/574b1cf0347931e1efa30bf7de110bcd1ee17532/tools/hx64_campaign.py#L322-L325) : fichier tronqué/rotation ne détecté qu'indirectement, pas d'identité trace. Détecter offset > taille, nonce et génération.
- [schedule](https://github.com/gat45/hexora-beta/blob/574b1cf0347931e1efa30bf7de110bcd1ee17532/tools/hx64_campaign.py#L437-L441) alterne modes K/p, pas APK ou build. Les 3 blocs ABBA différents builds nécessitent un opérateur explicite de build, preuve avant chaque session et contrôle température ; pas une simple étiquette --build.
- [summary](https://github.com/gat45/hexora-beta/blob/574b1cf0347931e1efa30bf7de110bcd1ee17532/tools/hx64_campaign.py#L515-L532) rapporte médiane agrégée, pas médiane des deltas par prompt/bloc, contrairement à [hx64.py summarize](https://github.com/gat45/hexora-beta/blob/574b1cf0347931e1efa30bf7de110bcd1ee17532/tools/hx64.py#L75-L88). Ajouter paire stricte par prompt, rep, phase et config ; ne pas agréger les deux phases.

## 4. Priorité HX77-B

Les rapports publics 146/147/148 indiquent R00 13.88, HX77-B 14.40, officielle 15.12 tok/s ; mesures rapportées, non reproduites ici. Sur prompts 0..8 publiés : 3 gains, 5 pertes, 1 égalité ; médiane des écarts -0.05 tok/s. Ne pas conclure de gain uniforme. Officielle prompt9 processus frais et configuration effective inconnue. Pas de preuve d'OOM pour l'arrêt R10.

```text
Preflight + lease + identite build
  -> Configuration effective / nonce
  -> Warmup separe
  -> Generation / validateur strict
  -> Journal par prompt / phase
  -> Oracle hors chronometrage
  -> Checkpoint revalide / cleanup
  -> ABBA : deltas apparies + dispersion
```

Campagne recommandée : 3 blocs ABBA, 6 passes par build, 10 prompts par passe, même K/p/cache76/pf8, 128 tokens, seed42, T=0, profiler OFF, état thermique contrôlé. Hash tokens natifs, pas texte ; débit total en plus des médianes ; trace 40 couches et Blood séparés. En cas de fail, garder preuve partielle sans inclusion performance. Pour Y01 K1/K2/K3, vérifier mode refusé ou effectif et ne pas changer fenêtre pour comparaison causale.

## 5. Critères d'acceptation et tickets

- [ ] H01-H07 : témoins inversés en tests régression, chaque entrée invalide rejetée ; test K1 après ABI moteur.
- [ ] H08-H11 : namespace, invariants compteurs et identité événements explicites.
- [ ] Tests existants 16/16 et nouveaux tests stricts, aucune mutation ADB réelle au niveau hôte.
- [ ] Test d'intégration simulé : deux campagnes et collision port, checkpoint altéré, redémarrage défaillant et restauration config.
- [ ] Validation physique CPH2747 uniquement par campagne autorisée : build/app/LLM réellement chargé, Oracle puis speed, logs bruts hors Git.
- [ ] Portages live union/reclaim/delta/SPEC et HTP restent distincts : rapport 148. Pas de conclusion de gain issue de ce travail hôte.

Contrôles : périmètre et destination vérifiés ; six blobs sources vérifiés (git hash-object) ; baseline 16/16, témoins 11/11 ; rapport et witness seuls ajoutés ; aucune correction production. Statuts REPRODUCED concernent seulement fixtures hôte. À RÉVISER : corrections, tests matériels, validation du gain et audit complet des autres modules. Aucun accès aux disques I: ni appareil. Ce document est la trace projet, pas une archive MemLLM.
