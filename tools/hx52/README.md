# HX52 — routage par couche avec témoin HTP

Branche expérimentale codex/hx52-blood-live-20261231. Le moteur requis est
[le fork b2e04fb1](https://github.com/gat45/Mobiinfer-Fix/commit/b2e04fb10f423ae110f6d78c2463010f1cc94aa8)
sur b635e9a5. Le harnais part de HX51 08292179. Il reprend la correction
d'horodatage et le rapport de blocage de 627c57b, conserve la restauration
unique des configurations et distingue les passes répétées dans une capture.

## Ce qui bascule

Le backend Blood 0.0.28 sur le PC génère une table de 169 décisions. Le
callback C++ de lancement la consulte localement à chaque couche admissible.
Pas de RPC vers le PC par couche. Les statistiques sont propres au contexte,
à la couche 0–39 et à la forme 1 ou 2 lignes. Les autres formes gardent le
chemin normal. Profil C0 sans pool partagé, sans lookahead et sans C6.

- 0 garde les huit sorties HTP.
- 1 exécute aussi les rangs 6 et 7 sur CPU avec une copie privée des matrices
  Q4_0 résidentes, gardée en vie jusqu'à la jointure.
- 2 exécute aussi les rangs 6 et 7 via le worker GPU OpenCL HX47.

La première visite puis chaque huit visites mesurent HTP. Les deux candidats
sont sondés successivement. Un coût moyen exponentiel (poids 1/4 pour la
dernière mesure) est classé par déciles du temps HTP. À coût égal ou supérieur
à HTP, retour à HTP. Aucun calcul candidat n'est réutilisé après une différence
pour cette couche et cette forme pendant le contexte. Les états de la table
sont les déciles 0–9, 10 sans bénéfice, 11 bloqué, 12 sans observation.

Les huit résultats de référence sont toujours calculés. La substitution de
deux rangs exige une correspondance binaire de toutes les lignes et des
valeurs candidates finies. Sinon le lot entier conserve HTP. Une incohérence
de génération, de couche ou d'IDs à la jointure est une erreur du moteur.
Cette version mesure la faisabilité et le surcoût. Elle ne retire pas la
charge HTP des deux rangs. Un passage avec used=0 partout peut être correct
et ne constitue pas une bascule réussie vers CPU ou GPU.

## Hôte Linux

Depuis la racine du harnais, avec g++, Python 3.10+, Blood 0.0.28 et Clang 19 :

```sh
export HX52_FORK=/chemin/vers/Mobiinfer-Fix-hx52
(cd tools/blood_oracle && blood build && blood test)
(cd tools/hx51 && blood build && blood test && python3 test_hx51.py)
cd tools/hx52
blood build && blood check && blood lint && blood test
python3 test_hx52.py -v
```

Le test croisé compile tests/test-hx52.cpp du fork et injecte des durées et
des buffers artificiels. Il ne valide aucun pilote ou calcul matériel Android.

## Appareil — uniquement après reconstruction

Utiliser l'APK de débogage lié au fork HX52, construit avec HX45_ENABLED
et HX47_ENABLED, moteur HTP v81, OpenCL et traces HX50. Vérifier la révision
et le binaire chargé. Aucun autre test actif. Le harnais arrête l'application
entre essais. Protéger les jetons et les traces, garder la sortie hors Git.

```sh
python3 hx52.py device --serial SERIAL --token-file CHEMIN_JETON --out /tmp/hx52-p4
python3 hx52.py replay --out /tmp/hx52-p4
```

P4 est obligatoire en premier. La commande par défaut exécute uniquement
P4. Ordre des quatre générations indépendantes, 32 tokens chacune :
deux C0 HTP, graphe instrumenté HTP avec table zéro, puis table Blood.
Le harnais vérifie les tokens contre le premier témoin avant de continuer,
ainsi que DFlash, RT2/S/L, HX47W, pager et couverture de 40 couches. Il
contrôle les seuils thermiques et de mémoire avant chaque capture. Il n'y a
pas de contrôle thermique au milieu d'un callback. C6 reste suspendu.

Les traces hx52.trace ne contiennent que les couches instrumentées. La
jointure avec RT2 exige les clés (epoch, layer, rows) des fenêtres de 1–2
lignes. Les fenêtres plus larges restent contrôlées par HX50. Un écart de
couverture invalide le test. elapsed_us va du début de la sélection à la fin
du contrôle et comprend window_us et collect_us. Ne pas additionner de
nouveau ces composantes, ni assimiler cette somme à un temps de génération.
Le compteur attempted inclut les sondes rejetées. used compte les sorties
effectivement retenues. Le profilage ne démontre ni gain de débit ni identité
des logits entre deux requêtes.
