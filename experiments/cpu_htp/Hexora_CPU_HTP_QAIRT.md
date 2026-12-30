# Hexora Q4_0 — partager huit rangs entre HTP et CPU

30 décembre 2026 · CPH2747 SM8850 v81 · étude du fork 72f411a9 et banc C++17 hors appareil

## Résultat

Tester 7 HTP + 1 CPU avant 6 HTP + 2 CPU. Choisir les rangs après routage et résolution des slots. Conserver les huit identifiants, leurs coefficients et leur ordre logique. Donner au CPU seulement des experts déjà résidents, sans accès au fichier ni deuxième stockage de poids. Conserver le plan HTP original si les conditions manquent. La lecture directe évite une copie logicielle, elle consomme toujours de la bande passante DDR.

Le banc fourni valide une référence de calcul et la partition sur des données synthétiques. Le HTP est simulé en série sur hôte x86_64. Aucun APK modifié, aucun débit mobile mesuré, aucun branchement au moteur installé. Aucun port ADB ni appareil USB disponible pendant cette passe.

## 1. Reverse QAIRT retrouvé

- Rapport original — <https://github.com/gat45/profiler-v3/blob/78f422f5d75260717dbc410ac56381475647a2e7/RAPPORT_ALGO_QAIRT_REVERSE_2026-09-14.md>
- Chemins des binaires et notes PC — <https://github.com/gat45/profiler-v3/blob/78f422f5d75260717dbc410ac56381475647a2e7/RAPPORT_ALGO_QAIRT_REVERSE_2026-09-14.md#L273-L278>
- Audit contradictoire du 10 décembre — <https://github.com/gat45/profiler-v3/blob/78f422f5d75260717dbc410ac56381475647a2e7/RAPPORT_ALGO_QAIRT_REVERSE_2026-09-14.md#L282-L321>
- Script de relevé historique associé — <https://github.com/gat45/htp-npu-runtime/blob/aee98caa13de7be4cf85cd8d521daaef226fd038/device/recon_npu_full.sh>
- Inventaire des fonctions — <https://github.com/gat45/profiler-v3/blob/main/FONCTIONS.md>

Chemins historiques indiqués dans le rapport, présence actuelle sur le poste non vérifiée.

```text
E:\oneplus\reverse_libs\libQnnHtpPrepare.so
E:\oneplus\reverse_libs\libQnnHtpV81Skel.so
E:\oneplus\reverse_libs\libQnnHtpV81.so
E:\oneplus\reverse_npu\reports\recon_npu_2026-08-19\compare\DIFF_STRUCTURE_QAIRT_VS_BENCH.md
E:\oneplus\reverse_npu\reports\recon_npu_2026-08-19\FINAL_NPU_MAP.md
```

Le complément de décembre corrige les conclusions initiales. L'identification de chemins INT8 dans des binaires ne prouve ni un passage systématique W4 vers INT8 ni le format interne des MAC de ce modèle. Pour le profiler, suivre séparément résidence DDR, validité des mappings DSP et lectures UFS. Le format testé ci-dessous vient du kernel Hexora. Aucun binaire QAIRT requis.

## 2. Où raccorder le partage dans Mobiinfer-Fix

1. **Poids.** <https://github.com/gat45/Mobiinfer-Fix/blob/72f411a9/src/hx45_kernel.inc#L2-L25> Une tuile 32 × 32 contient 512 octets de codes et 32 échelles FP16. Pour la ligne locale r, l’octet 32*j+r fournit les colonnes 2*j et 2*j+1. Soustraire huit une fois par demi-octet. L’ordre GGUF standard j et j+16 produirait un résultat erroné ici.
2. **Adresses.** <https://github.com/gat45/Mobiinfer-Fix/blob/72f411a9/src/llama-moe-slot-io.cpp#L1260-L1302> La branche directe construit les vues à partir de tensor_for et slot_for. Les branches scratch et raw sont temporaires. Ne jamais capturer leurs iovec. Exposer une vue de lecture depuis le mapping final installé pour chacune des trois familles. Vérifier bornes, taille, couche, expert, famille, génération, CPU lisible et cohérence. Refuser toute vue dont la durée de vie ou la synchronisation avec les écritures DSP est inconnue. Ne pas supposer que le numéro de slot global est un décalage valide dans chaque chunk.
3. **Protection.** <https://github.com/gat45/Mobiinfer-Fix/blob/72f411a9/src/llama-moe-slot-decode.cpp#L320-L361> Les experts sélectionnés sont protégés. Étendre cette protection au job CPU et à son mapping jusqu’au join. Drainer le worker avant abandon, resize, reset ou libération. Ne pas bloquer sur un worker qui attend le même verrou.
4. **Point de décision.** <https://github.com/gat45/Mobiinfer-Fix/blob/72f411a9/src/llama-moe-slot-decode.cpp#L414-L459> La partition existante construit deux cartes A et B. Les cas entièrement résidents et entièrement absents passent dans finish_sync_in_phase_a puis retournent. Une modification limitée à la branche split manquerait donc précisément le cas chaud. Pour all_hit, intervenir sur la carte effectivement publiée par safe_slots.commit(slots). Pour all_miss, conserver 8+0. Vérifier séparément les graphes où le decode split est désactivé.
5. **Cas mixte.** <https://github.com/gat45/Mobiinfer-Fix/blob/72f411a9/src/llama-moe-slot-decode.cpp#L568-L600> Réserver un worker persistant avant publication. Marquer uniquement les rangs CPU dans la carte de calcul A avec le sentinelle -1 du scatter partiel. Préserver la liste des huit sélections pour protections et prélecture. Vérifier qu’aucun rang CPU ne réapparaît lors de la reconstruction de B. Ne jamais convertir un rang CPU en défaut UFS.
6. **Fusion.** <https://github.com/gat45/Mobiinfer-Fix/blob/72f411a9/src/llama-graph.cpp#L2153-L2184> La phase B écrit dans down_a en place. Attendre la fin de B avant publication des sorties CPU dans leurs rangs. Le worker produit un petit tampon d’activations privé. Ajouter une dépendance explicite du graphe avant pondération, sans concurrence d’écriture avec le DSP. Le point de fusion HX47 donne un précédent — <https://github.com/gat45/Mobiinfer-Fix/blob/72f411a9/src/llama-graph.cpp#L2368-L2380>. Si le worker échoue après publication, invalider la passe et reprendre depuis un état cohérent. Ne jamais livrer une sortie partielle.
7. **Profilage.** <https://github.com/gat45/Mobiinfer-Fix/blob/72f411a9/src/llama-moe-slot-decode.cpp#L685-L702> wait_b_ns est déjà inclus dans install_ns. Utiliser une horloge monotone commune et éviter le double comptage. Vérifier le nombre de rangs effectivement exécutés par le DSP et la cadence des lots. Un masque logique peut laisser le coût d’une tuile entière.

## 3. Banc reproductible et oracle

Dans l’archive, lancer `sh check.sh > essai.csv` avec g++ et C++17. Le fichier host.csv est le relevé de référence. Le code split.hpp reçoit trois vues constantes et un espace de travail fourni par l’appelant. Il ne contient ni appel de lecture de fichier ni réagencement des poids. Le générateur test.cpp construit volontairement une représentation dense séparée pour l’oracle hôte. Elle doit rester hors des mesures mobiles.

- 256 masques de résidence × trois politiques = 768 tests de couverture, avec contrôles supplémentaires de génération périmée et double affectation.
- 40 indices de couche × 6 nombres de lignes × 3 politiques = 720 cas de FFN synthétiques. Matrices 64 × 64, quatre tuiles par projection, un absent par ligne, permutation des rangs. Comparaison des huit sorties individuelles avec une référence dense à produits accumulés en double. Maximum L2 relatif global par cas 2,01718 × 10⁻⁷ et erreur absolue maximale 1,49012 × 10⁻⁷. Les nombres ne préjugent pas de l’erreur HTP.
- Compilation stricte et ASan/UBSan réussies. Détection des fuites désactivée car LeakSanitizer refuse le traçage de cet environnement. Les compteurs host_cpu_ns et host_mock_ns chronomètrent des calculs séquentiels de contrôle. Ils ne prédisent ni le parallélisme Oryon ni le débit du téléphone.
- Limites du prototype : scalaire, échelles synthétiques signées puissances de deux, couches indépendantes, masque prêt fourni par le test. Aucun test de cohérence DMA, de protection concurrente ou de logits réels. Le contrôle valid vérifie la partition et l’époque. Le raccordement doit en plus vérifier l’identité effective de chaque expert et le cycle de vie des vues.

## 4. Campagne à exécuter sur le véritable modèle

Comparer à jetons imposés 8+0, 7+1, 6+2. Isoler prefill et decode. Commencer par un expert réellement résident aux dimensions lues dans le modèle, lignes 1 à 6, avec et sans contention HTP. Mesurer les coûts des barrières et l’évolution du temps HTP, puis tester 0, 10, 20, 30 et 39 avant les 40 couches. Ne changer ni précision, ni cache, ni politique de draft entre variantes.

Pour chaque (session, passe, couche, ligne, rang), tracer ID, poids routeur, génération, propriétaire final, adresses relatives des trois projections, compteurs de copies et pread par origine, horodatages de lancement, fin CPU, fin HTP, fin UFS, début et fin de fusion, température et RAM. Vérifier zéro octet de poids copié par la délégation et zéro lecture initiée par le CPU délégué. Comparer aussi les plages de fichier réellement relues au témoin à routage identique. Un simple compteur agrégé identique ne garantit pas les mêmes requêtes.

L’oracle sur appareil doit vérifier le top-8 ordonné, les coefficients, les sorties par rang, la somme pondérée, le résidu et les logits sur les 40 couches. Interrompre en cas d’ID périmé, de NaN ou de double calcul. Définir les tolérances sur répétitions HTP avant la campagne. Mesurer ensuite sans oracle intrusif. Pour chaque duel faire trois blocs ABBA, première demande puis répétition, P1/P2/FIB/SMS. Publier les rejets et la proportion de replis 8+0. Un gain impose que le temps HTP supprimé dépasse le retard CPU, la contention, les synchronisations et le coût de fusion.

## 5. Sources comparées

- <https://github.com/gat45/hexora-oem/blob/7da10de/docs/68-P1-TEST-DECISIF-6-REPETITIONS-2026-12-30.md> — P2 répété 26,74 HTP, 25,28 avec charge CPU, 19,82 avec copie mémoire. Cette charge ne calcule aucun expert utile.
- <https://github.com/gat45/hexora-oem/blob/dcc256f/docs/69-REVUE-CPU-VS-GPU-GIT-LITTERATURE-2026-12-30.md> — revue CPU et GPU.
- <https://github.com/gat45/hexora-npu-gpu> — le README décrit experts.rs. Le fichier n’a pas été retrouvé au chemin src/experts.rs dans la révision interrogée. Le banc utilise donc le format vérifié dans HX45.
- <https://github.com/MrOplus/hexqwen/blob/6f9a7b0b193f22aab7a6b72b3fc3a144c18b6d84/src/model.c#L1361-L1496> — séparation des experts prêts et en attente, calcul concurrent puis fusion. Les rôles CPU et HTP diffèrent de ceux proposés ici.
- <https://github.com/dastin359/SplitLM/blob/main/README.md#L16-L24> — sur Snapdragon X, 55,4 jetons/s CPU contre 29 NPU sur Qwen3.5 2B. Le changement de processeur entre phases ne valide pas un 7+1 simultané.
- <https://arxiv.org/abs/2504.05897> — HybriMoE motive une politique par couche. Les gains publiés sur CPU/GPU ne sont pas un pronostic ARM/Hexagon.

