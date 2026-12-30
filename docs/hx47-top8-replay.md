# Qwen4 | Capture et rejeu des routes HX47

Branche dérivée de 168454bc. La capture est désactivée par défaut. Elle se fait dans le callback de collecte exécuté, après le join des bras GPU. Les graphes de réservation et les lots non admissibles ne produisent aucune route.

## Capture Android

Construire la variante HX45/HX47 existante pour v81 et suivre [la matrice de référence](hx47-coop40.md). Définir les variables avant de créer le contexte. Redémarrer :qwen pour chaque bras et chaque essai. Utiliser un fichier privé neuf par processus et vérifier que le lanceur transmet les variables. Exemple pour le bras parallèle dans com.hexora.harness, à adapter si le paquet diffère.

```properties
HEXORA_OPENCL=1
HEXORA_HX45=mix62
HEXORA_HX47_BENCH=parallel
HEXORA_HX47_CACHE=multi
HEXORA_HX47_TOP8=/data/user/0/com.hexora.harness/files/P2-r01-parallel-32.hxt
```

Désactiver HEXORA_CPU_MOE et retirer HEXORA_NO_DRAFT. Utiliser les mêmes réglages de DFlash2, modèle, fenêtre et préfixe. Activer le chemin slot-map sans prefetch ni lookahead comme dans le protocole HX47. Lancer une vraie génération /qwen/complete. Le nom doit être absolu, dans un répertoire existant et accessible à l'application. Création exclusive en mode 0600. Un chemin occupé provoque une erreur de mesure sans modifier le fichier existant. Ne pas modifier les options dans un processus actif.

Exporter la trace après la requête, avant tout nettoyage. Exemple PowerShell avec un chemin de destination neuf et un paquet débogable. La trace est ASCII.

```powershell
$out = "P2-r01-parallel-32.hxt"
if (Test-Path -LiteralPath $out) { throw "Destination existante" }
$data = adb exec-out run-as com.hexora.harness cat files/P2-r01-parallel-32.hxt
if ($LASTEXITCODE -ne 0 -or !$data) { throw "Capture indisponible" }
$data | Out-File -Encoding ascii -NoClobber -FilePath $out
```

Le fichier couvre la vie du contexte, y compris tout warmup admissible. Utiliser une requête isolée et contrôler les lots réels indépendamment. Ne pas supprimer un préfixe de la trace pour simuler un cache vide. Les routes et poids sont des données de calcul privées. Aucun texte du prompt ni contenu des poids du modèle n'est exporté.

## Format et contrôle

- HX47T1, bras, capacité compilée et politique. Les bras 1 à 5 représentent htp, gpu, serial, parallel et oracle.
- BEGIN, epoch et nombre de lignes. Par couche de 0 à 39, HX47P, éventuellement HX47O par ligne puis ROUTE couche ligne et huit triplets ID logique, position physique, bits IEEE-754 des poids de routage. END clôt l'epoch. Les écritures sont groupées par graphe.
- Le lecteur exige au moins une largeur 2, l'ordre complet, la bijection stable ID/position, huit IDs distincts par ligne, des poids finis et un profil cohérent. Un arrêt après BEGIN est détecté. Seule la télémétrie indépendante peut détecter un graphe entièrement absent ou une fin manquante après un END valide.
- Les lignes spéculatives refusées après exécution restent dans le rejeu du cache. Les lectures ont déjà eu lieu. Deux lignes ne prouvent ni l'activation du draft ni deux tokens acceptés.

## Rejeu hors téléphone

Python 3 et compilateur C++17 sur l'hôte. Le script compile le même Cache::reserve que le moteur dans un répertoire temporaire, pour les tailles 32, 80 et 160. Chaque passage conserve les deux derniers rangs dans leur ordre d'exécution. Pour gpu et oracle, la cohérence du profil natif est d'abord contrôlée sur les quatre paires. Pour htp, il n'y a pas de cache GPU natif à contrôler.

```sh
python3 tools/hx47_replay.py parallel.hxt --oracle oracle.hxt --telemetry target.json
```

target.json doit provenir des soumissions cible et de l'état réel du serveur, par exemple {"dflash2":true,"ok":true,"target_rows":[1,2,2]}. Les options sont facultatives pour explorer une trace isolée. Sans elles, le rapport ne valide pas indépendamment le draft ou la précision. L'oracle séparé doit avoir les mêmes lots, sélections et poids bit à bit. Le code de sortie 2 indique un écart numérique des sorties routées. Aucun gain en tok/s n'est déduit des octets économisés. Le rejeu part à froid et ne charge pas les poids Q4_0.

## Mesure réelle des débits

Compiler HX47_CACHE_SLOTS=32, 80 et 160 pour toutes les unités de compilation. Pour chaque taille, produire un runs.json suivant le format [HX47](hx47-coop40.md) avec au minimum htp, serial, parallel et oracle. Le champ log pointe vers le fichier .hxt. Les tokens sont les IDs validés après rollback, decode_us couvre les N−1 intervalles natifs hors TTFT. Utiliser le même scénario, graine et longueur pour chaque série appariée. Séparer premières requêtes et répétitions. Exiger des profils matériels Hexagon pour vérifier le placement et une chronologie commune pour établir le recouvrement physique.

```sh
python3 tools/hx47_sizes.py 32/runs.json 80/runs.json 160/runs.json
```

Le comparateur refuse les divergences des routes, des poids, des IDs validés ou de l'oracle des experts routés. Il rapporte les médianes de débit instrumenté et les variations appariées. Mesurer aussi sans capture pour quantifier le coût des dépendances de graphe et des écritures. L'oracle routé ne remplace pas un contrôle indépendant des logits finaux à préfixe identique.

## Tests hôte

```sh
python3 tests/test_hx47_replay.py
python3 tests/test_hx47_sizes.py
python3 tests/test_hx47_compare.py
```

Les tests utilisent des entrées synthétiques. Références externes pour le rejeu et les lots spéculatifs, sans présumer une compatibilité de format avec le fork :

- https://github.com/ggml-org/llama.cpp/blob/master/scripts/moe-cache-tune.py
- https://github.com/ggml-org/llama.cpp/blob/master/docs/moe-cache.md
- https://arxiv.org/abs/2602.06036
