# Assistant local sur OnePlus 15

Le bouton **Assistant local** ouvre une demande ponctuelle hors historique du chat. La réponse est du texte inerte. Le panneau ne lance ni agent, ni recherche Web, ni commande système. Le chat, les automatisations et les agents existants restent indépendants et peuvent sélectionner Qwen4.

| Entrée | Chemin attendu |
|---|---|
| Batterie, RAM, température, diagnostic | Mesures Android via /diag/sample |
| Thermique | /oem/thermal |
| Résume, Corrige ou Reformule suivi de deux-points et du texte | AICore via ML Kit |
| Autre texte | AICore generate |
| AICore indisponible | Petit modèle optionnel ou erreur visible |
| Bouton Qwen4 | Vérification des ressources, démarrage si nécessaire, attente de l’état prêt et génération |

## Limites

Le modèle de secours LFM2.5-350M requiert un serveur compatible OpenAI déjà configuré sur la boucle locale au port 8791 et HEXORA_SMALL_TOKEN dans l’environnement du backend. Réserver ce jeton au serveur local de confiance. Aucun poids ni serveur fourni. AICore utilise le client existant, sans présumer la disponibilité du profil Preview 647. La traduction ColorOS et la dictée générique sont exclues de ce panneau en attendant des preuves hors ligne.

Un contrôle de plateforme peut créer le processus IPC sans charger les poids. Le bouton Qwen4 exige au moins 800 Mio disponibles et refuse un état thermique Android supérieur ou égal à 2 ou une zone à 62 °C ou plus. Ces seuils issus de la politique existante ne garantissent pas la mémoire nécessaire au modèle. Le moteur reste partagé après usage. Ne pas arrêter automatiquement une génération concurrente. Le chat classique et les automatisations conservent leur propre politique.

## Validation

Exécuter depuis la racine avec Node 24.

```sh
node --test backend/test/local-assistant.test.mjs
node --check frontend/app.js
```

Sur CPH2747, reconstruire l’APK avec ses ressources backend et frontend. Démarrer à froid après provisionnement local, couper le réseau et relever les observations suivantes.

1. Vérifier l’absence de poids Qwen4 chargés après ouverture, consultation de la plateforme et diagnostic. Distinguer processus, mémoire privée et moteur prêt.
2. Tester les trois transformations françaises, les quotas et l’indisponibilité AICore. Vérifier l’absence de démarrage Qwen4 et de flux externes. Tester aussi le service 350M absent puis présent.
3. Demander explicitement Qwen4 à froid et à chaud. Vérifier le port 8080, le renouvellement de la clé, la réponse et la mémoire restante. Refaire depuis le chat classique avec une image.
4. Comparer les versions en ordre ABBA à état initial identique. Relever exactitude, latence, PSS/RSS, swap, UFS, température et nombre de chargements. Aucun gain matériel revendiqué avant ces mesures.

Référence interne [investigation AICore](https://github.com/gat45/memoirMd/blob/main/rapports/docs/AICORE_OPP18_ETAT.md).
