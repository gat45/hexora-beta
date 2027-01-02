# Assistant local français sur OnePlus 15

Le panneau **Assistant local** est une demande ponctuelle, distincte du chat, des agents et de leurs historiques. Il n'exécute ni commandes, ni actions système, ni recherche Web. Les réponses sont du texte inerte. Le routeur ne crée aucun serveur ni poids supplémentaires. Le secours LFM2.5-350M de la PR initiale est retiré de ce panneau, même si `HEXORA_SMALL_TOKEN` est défini.

## Routage et exemples

| Exemple | Endpoint ou résultat | Modèle |
|---|---|---|
| Quelle est la température de mon téléphone ? | `/diag/sample`: `battery_temp_c`, explicitement température de la batterie, pas du SoC ni du boîtier | Non |
| Batterie; état de charge; RAM libre; RAM totale; swap; diagnostic | `/diag/sample`, uniquement champs demandés | Non |
| Mon téléphone chauffe ? | `/diag/sample`: température batterie et statut thermique Android; pas de diagnostic matériel supposé | Non |
| Batterie et température | Un seul `/diag/sample` | Non |
| Zones thermiques | `/diag/sample`: jusqu'à 24 zones accessibles, noms natifs non réinterprétés | Non |
| Thermique; marge thermique | `/oem/thermal`: statut et prévision PowerManager; NaN = indisponible | Non |
| Modèle de mon téléphone; version Android; version ColorOS; SoC; plateforme matérielle | `/oem/getprop`, clés fixes (`ro.product.model`, `ro.build.version.release`, `ro.build.version.oplusrom`, `ro.soc.model`, `ro.board.platform`) | Non |
| Capacités IA OEM; présence AICore | `/aiunit/status` ou `/health`: inspection de paquets uniquement, aucune confirmation de capacité d’inférence | Non |
| Salut; merci | Réponse locale statique | Non |
| Mémoire; modèle; version; température CPU/GPU/NPU; batterie ou RAM | Clarification, aucune lecture ni inférence | Non |
| Stockage libre; mesure absente ou invalide | Indisponible, sans fabrication ni secours modèle | Non |
| Résume : …; Corrige : …; Reformule : …; Génère : … | Action AICore explicitement demandée; aucun téléchargement forcé | AICore seulement |
| Demande hors grammaire ou AICore en échec | Offre d'escalade, sans appel au moteur | Non |
| Clic explicite sur l'offre Qwen4 | `/diag/sample` → état/démarrage Qwen4 → `/diag/sample` → `/qwen/complete` | Qwen4 existant |

Le parseur normalise casse, accents, espaces et traits d'union typographiques, mais préserve négations, citations et compléments. Il ne fait pas de recherche de mots-clés dans une phrase libre. Seules deux intentions de lecture Android explicites peuvent être agrégées par « et ». Le texte à transformer est conservé; les verbes doivent être explicites. Le bouton Qwen4 n'apparaît qu'après une offre et uniquement pour le même texte. Une demande matériel reconnue ou ambiguë reste déterministe même avec `engine: "qwen4"` envoyé à l'API.

Les mesures incomplètes ou sentinelles sont signalées (par ex. batterie -0,1 °C); pas de substitution par une mesure différente. L'appel OEM est sur le pont loopback authentifié; jamais de clé `getprop` fournie par l'utilisateur. Aucune commande root, lecture du presse-papiers, ouverture d'application, dictée, traduction ColorOS ou OCR dans ce panneau. Leur comportement et leur disponibilité hors ligne ne sont pas prouvés ici.

## Escalade contrôlée et limites

- Route HTTP avec Bearer obligatoire, 4096 caractères et corps de 32768 octets. Pas de nouvelle file d'attente; un seul appel modèle du panneau à la fois, sans bloquer les lectures. Le panneau ne lance pas un autre poids sur échec AICore.
- Qwen4 : préflight conservé de la PR (RAM disponible >= 800 Mio, statut thermique Android 0 ou 1, zones fournies valides et < 62 °C), puis relecture après démarrage/à chaud avant une unique demande de génération utilisateur. Ces seuils sont des garde-fous existants, pas une preuve de capacité à charger le modèle. Le démarrage natif peut effectuer sa propre génération de contrôle.
- Qwen4 reste partagé; aucun arrêt ou annulation globale, aucun changement de paramètres natifs, DFlash, HTP ou GPU. La demande `/qwen/complete` vise le moteur 8080 (512 max, température 0,6); le fournisseur strict Q40 indépendant 8081 conserve son contrat HX78 de 128 max et 64 Kio.
- Fermeture du panneau : AbortController côté interface, signal à la route et propagé au pont, réponse tardive ignorée. L'annulation est coopérative : un travail natif déjà parti peut terminer, le moteur peut rester chargé. Le verrou natif de génération et le cycle de vie partagé ne sont pas modifiés; l'admission single-flight est limitée à ce panneau, pas à l'ensemble des agents.
- Aucune estimation de température, mémoire, débit ou capacité physique inventée. Un appel `/diag/sample` lit plusieurs sources système, son coût réel doit être mesuré. Les nouveaux alias et objets JS ont une petite empreinte; zéro modèle résident supplémentaire n'est pas zéro octet de RAM.

## Vérification

Depuis la racine (Node 24) :

```sh
node --test --test-timeout=15000 backend/test/local-assistant.test.mjs
(cd backend && node --test --test-timeout=15000)
node --check frontend/app.js
git diff --check
```

HX78 : tester aussi `backend/test/hx78-lifecycle.test.mjs` sur la branche intégrée, puis `(cd tools && python3 -B -m unittest test_hx64_campaign test_hx64_verify_campaign test_hx78_harness -q)`. Ne pas remplacer le contrôle strict final Q40 par le code plus ancien de la PR.

Sur CPH2747 uniquement après accord et build APK : comparer versions en ABBA avec même binaire v81, même Q4, contexte, cache/résidence, DFlash et état thermique de départ. À froid (sans moteur prêt), poser les exemples matériels et vérifier 0 appel `/aicore/*`, `/qwen/start`, `/qwen/complete` et aucune nouvelle allocation de poids. Vérifier exactitude des valeurs avec sources Android natives; mesurer PSS/RSS du backend, :qwen, AICore et mémoire système (MemAvailable, swap), temps de réponse et lectures UFS. Puis valider moteur chaud, pression thermique/mémoire simulée et échec AICore sans démarrage implicite, et confirmer lancement Qwen4 seulement au clic. Comparer les tests oracles et débit/qualité HX78 identiques, sans sondes pour le débit. Les tests hôte ne prouvent pas ces résultats physiques. Aucun flash, root ou réglage OEM n'est requis pour les lectures ci-dessus.

Sources :
- https://github.com/gat45/hexora-beta/pull/1
- https://github.com/gat45/hexora-beta/blob/99ee7036398bb15ae6d791a10007d0a3ac024603/android-app/app/src/main/java/com/hexora/harness/BridgeService.kt
- https://github.com/gat45/hexora-beta/tree/codex/hx78-lifecycle-hardening-20270102
- https://github.com/gat45/hexora-beta/blob/016ceacb9caa5c40f1db4eef242099a17875357d/docs/151-HX78-CORRECTIONS-MEMOIRE-AGENTS-HARNAIS-UI-20270102.md
