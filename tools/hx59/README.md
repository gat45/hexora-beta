# HX59 — comparaison HTP et Adreno sur les 40 couches

Le script lit les captures et affiche les paramètres. Il ne modifie ni le téléphone ni les sauvegardes. Utiliser le fork HX59 avec le même APK, le même modèle et les mêmes bibliothèques pour tous les bras. Vérifier leurs SHA256 et le chargement effectif de la variante v81 sur le CPH2747. Compiler avec les options habituelles Hexagon et OpenCL du fork et `-DHEXORA_HX45=ON -DHEXORA_HX47=ON -DHX47_CACHE_SLOTS=160`. Avec 32 entrées seules 16 couches peuvent être amorcées. Le contrôle exige au moins une paire effectivement calculée sur chacune des 40 couches.

## Oracle avant débit

Depuis la racine du harnais, utiliser un nouveau dossier par prompt et répétition. Les captures restent hors Git. Les quatre bras démarrent chacun dans un processus neuf. Conserver le même réglage DFlash2, température de génération 0, seed 42, cache de prompt désactivé, limite de 32 tokens, retour des identifiants activé. Arrêter en cas de dérive thermique, de manque de mémoire ou de divergence.

1. Obtenir les configurations avec `python tools/hx59/hx59.py config --gate 0 --silu 0`. Varier un seul réglage à la fois. Les options 1 reproduisent les variantes expérimentales HX58.
2. Capturer les réponses brutes de /completion dans reference.json puis oracle.json. Ajouter à chaque configuration HEXORA_HX47_TOP8 avec un chemin absolu privé inédit sur l’appareil. Rapatrier ces deux traces sous reference.hxt et oracle.hxt. Conserver tous les fichiers dans le même dossier. Le bras oracle utilise les sorties HTP. Les octets de copie depuis les slots HTP sont comptés séparément des lectures de fichiers par le GPU.
3. Exécuter `python tools/hx59/hx59.py audit --fork ../Mobiinfer-Fix /chemin/essai`. Les routes et poids doivent correspondre à la référence. Chaque rang exécuté sur Adreno doit correspondre bit à bit à la sortie Down HTP. Le test exige également un lot avec deux lignes GPU actives. Une couverture insuffisante bloque le débit. Ce contrôle ne prouve pas l’identité de toutes les activations internes. Utiliser également les sondes HX58 sur le bras oracle complet pour localiser les divergences.
4. Si cet audit passe, appliquer les deux configurations speed_settings dans des processus neufs, sans HEXORA_HX47_TOP8 ni traces HX54, sans profileur externe. Sauvegarder les réponses htp.json et gpu.json ainsi que les journaux natifs htp.log et gpu.log de chaque génération. Les lignes HX59B résument une époque sans mesurer les événements GPU.
5. Exécuter `python tools/hx59/hx59.py compare --fork ../Mobiinfer-Fix /chemin/essai`. Le script revalide l’oracle puis compare les identifiants finaux après rollback et les tailles de lots. Le débit validé utilise 31 × 1000 / predicted_ms. Un changement du nombre de paires GPU invalide la comparaison.

Commencer par P4, puis exécuter les prompts variés avec ordre HTP/GPU alterné entre répétitions. Conserver les essais à chaud dans une série distincte. Passer plusieurs dossiers à compare pour obtenir la médiane des gains appariés.

Tests locaux depuis la racine du harnais avec `HX59_FORK=../Mobiinfer-Fix python -B -m unittest discover -s tools/hx59`.
