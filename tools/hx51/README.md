# HX51 — choix de chemin aux frontières du contexte

Expérience hôte Linux pour l'application de débogage Hexora. Base du harnais
[a3f0d3c](https://github.com/gat45/hexora-oem/commit/a3f0d3c020777ee59b762b2fb4c62b0e956ddea4).
L'oracle Blood indépendant HX50 est repris sans modification de c899e0ee.
Aucune modification de l'APK ni des sauvegardes. Aucun service permanent installé.

## Périmètre du code

L'inventaire GitHub a renvoyé 80 dépôts gat45 et 72 README racine lus pour
repérer les moteurs pertinents. La revue approfondie a porté sur les chemins
d'exécution et de capture. Les dépôts de sauvegarde sont restés à part.

- [QwenEngineHost.kt](https://github.com/gat45/hexora-oem/blob/a3f0d3c/android-app/app/src/main/java/com/hexora/harness/QwenEngineHost.kt#L864)
  charge les options avant l'initialisation. Le superviseur pilote cmd_capture
  en C0, processus froid, 32 tokens, seed 42, température 0, budget 132.
- [hx47.hpp](https://github.com/gat45/Mobiinfer-Fix/blob/5fbe8510/src/hx47.hpp#L28)
  fixe le mode pour la durée du contexte. htp est la référence, cpu71 désigne
  HEXORA_CPU_MOE=mix71, gpu62 combine OPENCL=1, HX45=serial62 et
  HX47_BENCH=parallel (arm 4), HX47_Q8=0. CPU et GPU assistent le HTP.
  Le chemin CPU peut retomber sur HTP selon les dimensions. Une ligne joined_n
  atteste une exécution CPU en L0 uniquement. GPU requiert une trace HX47P
  sur chacune des 40 couches au cours de la capture. Ce contrôle ne prouve
  pas une participation GPU pour chaque ligne de chaque passe.
- [llama-moe-slot.cpp](https://github.com/gat45/Mobiinfer-Fix/blob/5fbe8510/src/llama-moe-slot.cpp)
  produit HX47W, HX47P et les jointures. HX47W.wall_ns mesure le service des
  demandes. pread_ns peut inclure des lectures simultanées.
- [hexora](https://github.com/gat45/hexora/blob/feat/gpu-opencl-device-matrix/runtime/slot_runtime.cpp#L85)
  utilise une marge thermique. HX51 lit le statut Android et MemAvailable par ADB.
  Les profils quantifiés de [profiler-v3](https://github.com/gat45/profiler-v3/blob/main/profiler.py)
  et les moteurs Rust [ToRc](https://github.com/gat45/ToRc-android) et
  [moteur](https://github.com/gat45/hexora-npu-gpu) n'ont pas fourni de mesures
  directement interchangeables avec ce contexte Q4_0/DFlash2. Ils ne sont pas
  sélectionnés comme substituts.

## Compilation et contrôle hôte

Utiliser Python 3.10+, Blood 0.0.28 et Clang 19 sur Linux. Depuis la racine du dépôt :

```sh
(cd tools/blood_oracle && blood build && blood test && python3 test_replay.py)
cd tools/hx51
blood check && blood lint && blood test && blood build
python3 test_hx51.py -v
python3 hx51.py replay ../../artifacts/cache_oracle_20261230/routes_pager_persistent
```

Rejeu des 10 archives HTP sur hôte, 320 IDs finaux, 13 440 défauts.
196 passes complètes × 40 couches. 11 lignes L39 isolées sont exclues des
sommes de temps. Le service cumulé des demandes est de 13 668 365 608 ns.
Seul HTP dispose de mesures dans ces archives. Les temps ne représentent
ni une accélération ni la durée totale des générations.

## Oracle temporel indépendant

`python3 hx51.py plan matrix.json` prend un objet avec `costs` de 40 lignes
par 3 colonnes [htp,cpu71,gpu62] en microsecondes de chemin critique
par couche, même phase, même forme et même état de cache. Utiliser -1 en
l'absence de mesure ou d'équivalence. Le champ facultatif `edges` est une
matrice 3×3 des coûts de transition, diagonale nulle, -1 si impossible.
Par défaut seules les transitions vers le même backend sont autorisées.
La récurrence minimale tient compte du coût de transfert et reconstruit le
chemin. Les matrices externes sont des simulations, jamais injectées dans le
graphe. Le mode replay ne dispose que du temps de service HX47W.
Il ne peut pas inférer les temps de calcul manquants.

## Essai physique facultatif

Préparer l'APK v81 de débogage avec le fork HX47, DFlash2, RT2/S/L, HX47W,
pager et journal du PID :qwen. Aucun autre test ni génération en cours.
La commande redémarre l'application entre captures et restaure les deux
fichiers de configuration via le harnais. Les sorties privées doivent rester
hors Git dans un dossier neuf. Commencer par un seul prompt.

```sh
python3 hx51.py device --serial SERIAL --token-file CHEMIN_JETON --out /tmp/hx51-p0 --prompts 0 --rounds 4
```

Sans --prompts, dix prompts. Les trois premières répétitions calibrent les
trois profils dans un ordre tournant, si le téléphone le permet. Dès la
quatrième, Blood décide avant la prochaine capture. Deux sondages ADB autour
de chaque exécution empêchent de mélanger des contextes incompatibles.
Les seuils initiaux sont expérimentaux. La clé inclut le prompt, le statut
thermique et la tranche de mémoire disponible de 256 Mio. Le mode mixte
exige trois échantillons par chemin admissible, un p75 de prompt_ms +
predicted_ms inférieur d'au moins 5 % à HTP, et une hystérésis de 3 %.
Statut Android ≥3, mémoire <768 Mio, capteurs inconnus ou historique
insuffisant entraînent un retour à la référence. Une erreur de mesure ADB
ou une preuve native manquante interrompt le test.

Chaque décision mixte est rejouée avec HTP. Avant émission, les deux oracles
contrôlent le cache, les phases et les compteurs. Le modèle, le prompt et
tous les IDs finaux doivent correspondre à la référence stable, y compris
après rollback. Les seuls IDs publiés sur stdout sont ceux du témoin.
Une divergence bloque la sortie du tour. Ne pas déduire une identité des
logits ou une précision universelle de cette égalité. Les captures n'ont pas
le coût d'une requête utilisateur unique. Les scores excluent démarrage,
ADB, vérification, décision et capture témoin. Examiner hx51.jsonl,
les fichiers par essai et le champ decision_us. Vérifier de nouveau sans
sondes avant toute conclusion de débit. Aucun choix n'est appliqué aux
conversations de production ni à un graphe déjà chargé.
