# HX50 — C0 à C6, processus froid

Base 00f7a2e, fork C6 d337da60 basé sur 6991bb21. Aucune mesure appareil nouvelle.
Python 3.10+, adb, APK de débogage avec run-as, bridge et traces RT2/S/L, HX47W, PAGER_DECISION.
Exécuter hors de tout autre test sur ce téléphone. Garder les sorties hors Git
(logcat privé, prompts, réponses). Chaque dossier doit être neuf.

```sh
python tools/test_cache_cold.py -v
python tools/test_c6_native.py ../Mobiinfer-Fix
python tools/cache_oracle.py cold --out ../hx50-plan
python tools/cache_oracle.py cold --out ../hx50-c0-c6 --serial SERIAL --token-file CHEMIN_JETON --execute
```

Le plan complet comporte 6 blocs × 10 prompts × 7 variantes. L'ordre des variantes tourne.
C0 désactive les quatre options.
C1 active lookahead, C2 ajoute momentum, C3 active uniquement le pool partagé,
C4 combine C2 et C3, C5 ajoute refresh. C6 demande en plus la protection du
cache de décodage pendant le prefill. Reconstruire le moteur et l’APK avec [le fork C6](https://github.com/gat45/Mobiinfer-Fix/commit/d337da600c1f5996d7250fa7442d9a05744d9d97).
Le test C++ utilise g++ POSIX et le gestionnaire natif, sans compiler le moteur complet.

LLAMA_MOE_PREFILL_PROTECT_DECODE vaut 1 uniquement pour C6. C5 reste le témoin
apparié. La protection conserve les hits en place et le remplissage des slots libres.
Les manquants excédentaires restent dans le tampon delta. Le remplissage classique
géré utilise acquire_free_no_evict. Les chemins non gérés ou à liaison partagée
ignorent alors le warm classique. Les lectures demandées, le prewarm statique,
le préchargement spéculatif et les libérations sous pression restent indépendants.
Aucun épinglage persistant. Le surcoût delta et la perte de promotion des experts
de fin de prompt peuvent dégrader le débit.

Pour C3 à C6, le harnais exige une ligne native de planification partagée avec
la décision replace. Les champs protection.observed_layers, eligible_layers et
eligible_with_delta donnent la couverture de ce signal, distincte des 40 couches
de l’oracle. Le compteur c6_with_eligible_delta ne mesure pas des évictions sauvées.
Si ce compteur vaut zéro, les prompts à froid ne permettent pas de conclure
sur la protection. Compléter alors par des tours longs dans un processus chaud.
Chaque redémarrage perd les résidents du tour précédent.

## Contrôles et limites

- Arrêt application, absence du PID :qwen, nouveau démarrage et PID stable.
  Aucun vidage du cache de pages Android. Le froid concerne le processus.
- Relecture des fichiers écrits et contrôle des messages natifs du PID.
  Les marqueurs HTP v81 et DFlash2 doivent être visibles. Vérifier sur l'APK
  leur orthographe et leur présence avant la campagne longue. Une absence bloque
  la validation. Pour pool et refresh désactivés, contrôle par absence du message
  d'activation, preuve plus faible. Les auxiliaires Ready, profondeur, horizon,
  read, budget IO et H1 sont demandés explicitement. Les logs ne prouvent pas
  chaque valeur auxiliaire ni l'utilité des prélectures.
- Mesure instrumentée via HEXORA_WARM_PROFILE et HX47W par couche (wall_ns,
  pread_ns, bytes, miss, unique). Les temps pread cumulés peuvent se chevaucher.
  Oracle de cache top-8 sur 40 couches, comparaison des bitmaps L avec RT2 et
  HX47W. Les événements isolés L39 restent dans les totaux avec compteurs séparés.
  Ce contrôle ne teste pas l'équivalence numérique des sorties SwiGLU.
- Budget demandé cache_slots=132, capacité physique mesurée par S. Le champ
  target_85_86 signale les essais dont la moyenne est dans la cible. Comparer
  à capacité comparable uniquement. Aucun forçage de la mémoire physique.
- Réponse finale /completion greedy seed 42, 32 IDs, contrôle des compteurs
  draft et rollback, comparaison exacte à toutes les répétitions y compris C0.
  validated_tps = (N−1)×1000/predicted_ms. Ne jamais soustraire une seconde
  fois les drafts rejetés. Aucun accès au journal interne de commits du sampler.
- results.jsonl est provisoire jusqu'à complete.json. Arrêt à la première erreur.
  Refaire sans sondes avant toute conclusion de débit.
- Rejeu hôte routes_pager_persistent sur 10 prompts, 7851 événements et
  13440 défauts. Les tests de logcat et d'ordonnancement utilisent des doubles.
