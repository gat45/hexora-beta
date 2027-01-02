# HX91 — CPH2747, #10 et #11
## Résultat hors appareil
Les 10 fichiers RT historiques du commit 0854023dc09e6d76b7406ddaa3ff637ebc5d7009 donnent 8880 événements sur 40 couches et 97400 demandes uniques par couche et époque en fenêtre. Chaque prompt démarre à froid et son préremplissage chauffe le LRU. Le premier utilise 76 partout. Pour chaque prompt suivant, la programmation dynamique minimise les défauts sur les seuls prompts précédents. Capacités 64 à 96 par pas de quatre. Somme 3040 hors prélecture, hypothèse de couches de même coût. Ordre p0 à p9, sans réplication statistique.
- 13972 défauts à cache 76, 13392 adaptatifs, soit 580 évités (4,15 %). Neuf améliorations et une égalité. Équivalent logique de 1026293760 octets à 1769472 octets par expert. Le trafic physique et les tok/s restent inconnus.
- Cache 88 uniforme (W96 avec PF8) donne 12516 défauts au prix de 810 Mio nominaux supplémentaires. Aucun changement sur appareil.
- Le calcul correct est 40 × 452984832 / 256 = 70778880 octets par slot. Ne pas répéter le facteur 40. Le journal en Mio arrondit. Le patch expose les valeurs entières du plan et des couches pour contrôler le coût.
- Le simulateur ignore la prélecture, les chunks et les contraintes de placement. La constance du budget nominal ne garantit ni RAM ni swap constants.
## Reproduction
Depuis la racine Hexora de cette branche avec Python 3 :
```sh
python tools/test_hx91.py -v
python tools/hx91.py artifacts/cache_oracle_20261230/routes
```
Trois tests passés. Sortie détaillée dans docs/hx91-replay.json.
## Instrumentation de diagnostic
Appliquer tools/hx91-v0517.patch via git apply à la racine du moteur MobiInfer v0.5.17. Vérification git apply --check réussie sur les deux sources du tag. Émetteur C++ testé isolément sous Linux avec 40 lignes RT2 relues par cache_oracle. Compilation Android et exécution CPH2747 non réalisées.
Définir HEXORA_RT2_PATH dans l'environnement natif avant le premier graphe. Utiliser un chemin absolu privé neuf par processus. La création exclusive refuse les fichiers existants. Capturer séparément les lignes HX91 du logcat. Désactiver la capture et redémarrer pour les mesures, car les écritures synchrones perturbent les temps. Rejeter les captures tronquées ou avec erreurs. Ne pas publier de routes privées supplémentaires.
## Blocage natif
https://github.com/IPADS-SAI/Mobiinfer-Android/blob/v0.5.17/Android-App/MobiInfer-Android/app/src/main/cpp/moe_config.h#L112
apply_layer_windows désactive la variable quand chunk_paging est actif. Le harnais utilise K4 et 21 slots par chunk. Il faut intégrer la redistribution au gestionnaire de chunks et vérifier le pool physique, sans désactiver le paging dans un seul bras. Le patch instrumente, il ne change pas les allocations.
Exiger ensuite ABBA avec mêmes prompts Q4, draft, températures et jetons. Comparer read_bytes par jeton, wait_b, tok/s, PSS, DMA-BUF dédupliqués, SwapPss, pswpin/out et PSI. Le swap système du témoin augmente déjà au chargement. Aucune conclusion matérielle sans ces contrôles.
https://github.com/gat45/hexora-beta/commit/0854023dc09e6d76b7406ddaa3ff637ebc5d7009
