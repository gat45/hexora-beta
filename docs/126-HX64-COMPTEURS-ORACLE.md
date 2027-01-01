# HX64 — Mesure des prélectures et validation sur 40 couches

Branche isolée de hexora-beta, base acb35ebf7b4a431c31e707645c46879b733efd82. Le moteur, les autres branches et les sauvegardes ne sont pas modifiés par ce changement.

## Ce que les compteurs disent

En mode fenêtre, pfhit provient de n_hits, qui reste nul sur ce chemin. Lire adaptive-lookahead-summary à la fermeture de :qwen. pf_pub est le nombre de publications, pf_used le nombre de premières consommations, pf_wasted le nombre d'évictions inutilisées. Une publication encore résidente peut être en attente de consommation. Le ratio affiché est 100 × min(pf_used,pf_pub) / pf_pub si le dénominateur est positif. Ne pas déduire ce ratio de usedpf, pfpredict ou de la ligne io-adaptive.

https://github.com/IPADS-SAI/Mobiinfer-Android/blob/v0.5.16.1/src/llama-moe-slot-prefetch.cpp#L126-L145
https://github.com/IPADS-SAI/Mobiinfer-Android/blob/v0.5.16.1/src/llama-moe-slot.cpp#L1009-L1038
https://github.com/IPADS-SAI/Mobiinfer-Android/blob/v0.5.16.1/src/llama-moe-slot-process.cpp#L900-L955
https://github.com/IPADS-SAI/Mobiinfer-Android/blob/v0.5.16.1/src/llama-moe-slot-step.cpp#L182-L232

Dans le JSON, consulter sessions[].profile.lookahead et les totaux de summary par configuration. Une session couvre le démarrage, le warmup et les dix requêtes. Les temps io, wait_b et hidden du résumé ont le même périmètre. Ils ne sont jamais divisés par la durée d'une seule réponse. Pour les étapes candidates, le découpage par largeur ne prouve pas qu'un petit lot ne vient pas du prompt ou d'un replay.

## Quinze corrections

1. Extraction du résumé de prélecture et agrégation pondérée par publications.
2. Exclusion des lots supérieurs à K+1 du groupe verify_candidate.
3. Comptage distinct des lignes de largeur 1.
4. Déduplication par type et numéro, refus des conflits.
5. Champs obligatoires manquants signalés. Aucun zéro inventé.
6. Marqueur vide traité sans IndexError.
7. Arrêt sur retour ADB non nul.
8. Comparaison des IDs finaux par SHA-256 complet avec contrôle du modèle.
9. Restauration des octets runtime en sortie normale ou exception Python.
10. Refus de remplacer debug_env.properties existant, vérification avant retrait du fichier de test.
11. Logcat limité au PID et à l'heure de départ, aucune purge globale.
12. Un passage des dix prompts par processus, rotation des prompts et inversion alternée des configurations.
13. native_tps = N × 1000 / predicted_ms et validated_tps = (N−1) × 1000 / predicted_ms.
14. Régression centrée sur span=1 avec RMSE et erreur explicite si données insuffisantes ou singulières.
15. Reprise au niveau des sessions complètes, vérification des métadonnées et de l'ordre. Un fichier ancien, incompatible ou endommagé est refusé.

## Protocole CPH2747

Exécuter depuis la racine du harnais sur une installation de test compatible run-as. Le chemin ADB Windows est C:/Android/adb.exe par défaut. Placer --adb et --serial avant la sous-commande si nécessaire. Vérifier le modèle Qwen4, le budget 10000 Mo et le contexte 16384 côté appareil. --build est un identifiant fourni par l'opérateur, à changer avec les binaires ou le modèle. La reprise exige cet identifiant. Ne pas utiliser une sortie pointant vers une sauvegarde.

La commande arrête puis relance com.hexora.harness et utilise temporairement les deux champs K et p_min du runtime. Pour une configuration identique, runtime.json ne change pas. Une interruption brutale du processus ou une déconnexion ADB peut empêcher le bloc de restauration. Le script ne recherche, ne renomme et ne supprime aucune sauvegarde. Attendre la fin de la restauration et vérifier /health avant une autre campagne.

### Bibliothèques officielles

    python tools/hx64_campaign.py campaign --nmax 3 --pmin 0.70 --reps 6 --phase both --build official-05161-q40 --out HX64-officiel-neuf.json

### Fork avec RT2, L, S et HX47W

    python tools/hx64_campaign.py campaign --nmax 3 --pmin 0.70 --reps 6 --phase both --oracle --build fork-229abd76-q40 --out HX64-oracle-neuf.json

Le mode oracle exige les journaux du fork instrumenté. La présence de ces traces n'est pas établie sur les bibliothèques officielles. L'absence de traces fait échouer le contrôle. Seule la phase profile active l'oracle. Il vérifie routes top-8, résidence, hits, misses et couverture des 40 couches. Il ne valide pas les tenseurs intermédiaires flottants. Les IDs sont comparés au premier passage de chaque prompt dans le même fichier de campagne. Ne pas mélanger de builds.

Le protocole utilise /completion avec température 0, seed 42, sans réutilisation de prompt et avec 128 sorties forcées. L'ancien endpoint chat utilisait un template différent. Les résultats ne sont pas directement comparables au document 123. --phase speed permet de mesurer sans profilage. Sans restriction K/p_min, la grille de 20 configurations produit 2400 requêtes pour les deux phases.

### Lecture d'une capture existante

    python tools/hx64_campaign.py offline session-pid-unique.log --n-max 3

Le fichier doit contenir un seul processus, du démarrage à la fermeture. Un résumé absent reste inconnu. Les anciens JSON qui ne contiennent pas le résumé ne permettent pas de reconstituer ces trois valeurs.

## Validation

    python tools/test_hx64_campaign.py -v

15 tests hôte, incluant la simulation de 60 requêtes profilées et 60 sans sondes, 2400 événements de couches synthétiques et reprise sans répétition. Aucun débit appareil ni compteur réel fourni par ces simulations. ADB absent et aucun périphérique USB exposé au terminal de développement.
