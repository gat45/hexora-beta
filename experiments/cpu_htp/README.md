# HX — chronométrage de gate, up, SiLU × up, down et attente

## Portée

Le dossier complète le banc de partition et d’oracle précédent. Le programme run.cpp emploie deux threads CPU. Aucun DSP simulé n'est présenté comme un HTP réel. Les 24 lignes de host.csv vérifient la plomberie sur x86_64. Le mode 1 traite un expert par ligne sur le worker, le mode 2 deux experts, le mode 0 aucun, le mode 8 tous. Mesures cumulées sur toutes les lignes et tous les rangs du worker. Diviser par le nombre de rangs pour le coût par expert du lot. Les entrées sont synthétiques, largeur 2048 et dimension interne 512 choisies pour reproduire le volume de 589824 octets par matrice. Vérifier les dimensions dans le manifeste du modèle avant essai. Les poids sont générés en RAM avant mesure. Chaque projection lit la tuile 576 octets en place. Les activations ont des espaces de travail distincts.

Reproduction Linux dans ce dossier avec g++ et pthread

    g++ -pthread -O3 -std=c++17 -Wall -Wextra -Werror run.cpp -o run
    ./run > local.csv

Le résultat de contrôle provient du calcul CPU non découpé avec le même produit scalaire. Le test détecte une ligne manquante ou corrompue mais ne constitue pas un oracle indépendant du kernel. L'implémentation est scalaire, destinée au contrôle. Les temps hôte ne prédisent pas ceux des cœurs ARM. Les colonnes other_ns et join_ns mesurent le travail du second thread et le délai résiduel au retour, sans le coût de publication des résultats dans un graphe HTP.

## Adaptateur à réaliser dans le processus du modèle

Worker::measure prend une fonction synchrone other. Pour une intégration réelle, la fonction doit commander uniquement les rangs complémentaires puis attendre la fin effective de la phase B DSP. Ne pas bloquer le callback de phase A dans l’attente de travaux dont le lancement dépend de son retour. Si le graphe impose deux callbacks distincts, découpler démarrage et collecte du worker à ces frontières. Conserver les protections des poids pendant les deux phases et en cas d’annulation. Le masque logique doit aussi être appliqué au cas all_hit. Tester le chemin 8+0 avant toute modification.

1. Lire les vues finales des trois projections avec la bonne indexation de chunk. Garder les huit IDs et pondérations du routeur. Aucune copie de poids. Repli avant lancement si mapping CPU non confirmé. Mesurer la synchronisation DMA requise.
2. En microbenchmark, exécuter exactement le même expert résident, mêmes activations et mêmes lignes 1 à 6 sur CPU puis HTP. Profiler le graphe fusionné séparément des trois projections isolées afin de ne pas perdre l’effet de fusion. Vérifier que le backend n’a pas basculé sur CPU.
3. En mode mixte, réserver uniquement 1 ou 2 experts prêts. Exclure les rangs CPU des phases A et B. Attendre la fin des deux producteurs avant de publier les contributions dans l’ordre logique. Ne jamais lancer une lecture UFS supplémentaire pour remplir le quota CPU.
4. Capturer sur les 40 couches l’oracle HTP 8+0 à séquence imposée, les IDs, coefficients, sorties par rang, somme, résidu et logits. Comparer les erreurs à la variabilité de la référence et vérifier la sortie greedy. Séparer ces contrôles de la série de performance.
5. Mesurer les séries 8+0 contre 7+1 puis 8+0 contre 6+2. Trois blocs ABBA par duel, chronométrage natif et bout en bout, même contexte, même draft, mêmes prompts. Séparer P2 premier, P2 répété et transferts entre prompts. Conserver les échecs et compter les replis. Gain = 100 × (débit mix / débit témoin − 1). Publier aussi les différences de durée appariées.
6. Par passe, enregistrer temps mural, jetons utiles, expert_wait_ns et decode_split_wait_b_ns, sans cumuler les intervalles déjà inclus dans install_ns. Distinguer préremplissage et décodage. Contrôler les adresses et générations, la couverture effective sur les 40 couches, les octets copiés et les plages de pread par origine. Échantillonner simultanément DDR et températures avec la même horloge monotone. Prévoir des valeurs absentes, ne pas les convertir en zéros.

## Seuil de rentabilité

Sur P2 répété du rapport 68, 77,3 ms par passe donnent 1,9325 ms par couche en moyenne toutes opérations incluses. À rendement DFlash constant, +5 % impose 3,68 ms économisées par passe soit 92 microsecondes nettes par couche si les 40 participent. Pour atteindre 30 jetons/s à 2,06 jetons par passe, il faut environ 216 microsecondes nettes par couche. Les barrières, la concurrence mémoire et la fusion sont comprises. Mesurer directement le temps d’un lot de sept ou six rangs HTP. Le gain théorique d’une fraction des huit rangs ne dit rien du temps réellement économisé par le DSP.

## Repères Git

- https://github.com/gat45/Mobiinfer-Fix/blob/72f411a9/src/hx45_kernel.inc#L2-L25
- https://github.com/gat45/Mobiinfer-Fix/blob/72f411a9/src/llama-moe-slot-decode.cpp#L418-L459
- https://github.com/gat45/Mobiinfer-Fix/blob/72f411a9/src/llama-graph.cpp#L2153-L2184
- https://github.com/gat45/Mobiinfer-Fix/blob/72f411a9/src/llama-moe-slot-decode.cpp#L685-L705
- https://github.com/gat45/hexora-oem/blob/7da10de/tools/p1_decisive_test.py#L434-L503
- https://github.com/gat45/hexora-oem/blob/7da10de/docs/68-P1-TEST-DECISIF-6-REPETITIONS-2026-12-30.md
