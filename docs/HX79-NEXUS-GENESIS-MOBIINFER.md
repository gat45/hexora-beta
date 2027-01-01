# HX79 — Nexus, Orbe GENESIS et MobiInfer

Audit ciblé du 2 janvier 2027 sur la branche HX65. Les deux arbres Git complets contiennent 80 entrées pour Nexus et 624 pour HX65, répertoires inclus. Lecture ciblée des sources. Aucune mesure appareil.

## Interfaces à rétablir

| Fonction | Nexus | Hexora-beta HX65 | Test de réception |
|---|---|---|---|
| GENESIS | Canvas Compose, 420 nœuds, 20 régions, huit modes définis | H cyan dans la bulle, dégradé CSS à vide | comparer repos, écoute, réflexion, outil, réponse et erreur sur les deux surfaces |
| Activité | Six modes directement sélectionnés dans MainActivity et OverlayService. Prefill et Memory existent dans l'enum | événements de texte et outils disponibles | piloter Prefill et Memory uniquement avec événements explicites. Débit inconnu si absent |
| Réglages | taille de 56 à 160 dp dans l'écran, halo, verre et bordure dans NexusTheme | pas de réglage GENESIS identifié | persister après redémarrage, pause animation hors écran |
| Voix | niveau micro, hypothèses partielles, moteur TTS et langue configurables | STT et TTS présents, callbacks RMS et partiels vides | afficher transcription provisoire sans soumettre deux commandes |
| Continuité | AgentHost et FeedHost partagés dans le processus | la bulle mémorise son propre session_id et crée une session qwen4. Ouvrir lance MainActivity sans cet identifiant | ouvrir la session exacte depuis la bulle, confirmer une fois, préserver les autres conversations |
| Outils | calendrier, courriel, vision | Gmail et calendrier déjà présents. Le lancement du scanner OEM seul ne garantit pas de retour OCR | tester lecture de texte effective avec consentement |

L'Orbe représente l'activité. Les régions graphiques ne prouvent aucune activité de neurones ou d'experts MoE. Conserver un seul moteur. Partager l'identifiant de session et les événements, jamais les poids. Avant portage, vérifier la compatibilité Compose ou adapter le Canvas HTML à la WebView. Mesurer temps de trame, mémoire et débit à animation active puis suspendue.

## Correctif Android proposé dans la PR 5

https://github.com/gat45/hexora-beta/commit/37fbf97c1df52d6223b66a5f31e2d362f1477a8e

Avant, readText sans limite, concaténations répétées, erreurs JSON ignorées, fragment vocalisé possible après EOF. La connexion pouvait échapper au finally pendant outputStream. Le correctif borne la lecture à 2 000 000 caractères et l'affichage aux 32 768 derniers caractères. Il exige [DONE] et un événement terminal, accepte la confirmation seule et protège l'écriture par finally. Ces plafonds sont proposés. Le flux reste tamponné. La troncature visuelle peut couper un message.

Contrôle statique seulement. Compiler sur Android et injecter texte + done + [DONE], confirmation + [DONE], JSON invalide, EOF prématuré, erreur d'écriture et réponse hors limite. Aucune vocalisation sur erreur ou confirmation. Vérifier 100 ouvertures et fermetures, mémoire et threads après repos. Les 123 tests précédents ne couvrent pas ce Kotlin.

## Pièges Y01

Le mode HEXORA_HX64_MODE 1 ou 2 impose K de 2 à 5. HEXORA_HX61_FIXED=1 réécrit LLAMA_SPEC_ADAPTIVE et LLAMA_SPEC_IO_ADAPTIVE à zéro après les propriétés Android. Le K explicite désactive resolved_adaptive dans le chemin de résolution concerné. Ne pas confondre ce choix avec le contrôleur SPEC_DEPTH. La valeur initiale de cfg_spec_io_adaptive seule ne prouve pas l'activation car l'écriture dépend de has_cfg_spec_io_adaptive. Journaliser les valeurs effectives et la profondeur réellement utilisée avant chaque série. Différer K1 en mode HX64. Ne pas attribuer le gain à un contrôleur sans trace.

https://github.com/gat45/Mobiinfer-Fix/blob/93634b1c/Android-App/MobiInfer-Android/app/src/main/cpp/moe_runtime.cpp#L1455-L1468
https://github.com/gat45/Mobiinfer-Fix/blob/93634b1c/Android-App/MobiInfer-Android/app/src/main/cpp/moe_runtime.cpp#L1572-L1583
https://github.com/gat45/Mobiinfer-Fix/blob/93634b1c/Android-App/MobiInfer-Android/app/src/main/cpp/moe_runtime.cpp#L1935-L1946
https://github.com/IPADS-SAI/Mobiinfer-Android/blob/v0.5.16.1/Android-App/MobiInfer-Android/app/src/main/cpp/moe_runtime.cpp#L1227-L1244

## Sources

https://github.com/gat45/ui/blob/f05454cecb79eda1a1821478574cb38066be154c/references/GENESIS_ORBE.html

https://github.com/gat45/nexus-hexora/blob/88518e89536132e28bd30ae7ea6bf766560dfb60/app/src/main/java/com/nexus/assistant/GenesisOrb.kt

https://github.com/gat45/nexus-hexora/blob/88518e89536132e28bd30ae7ea6bf766560dfb60/app/src/main/java/com/nexus/assistant/MainActivity.kt#L286-L295

https://github.com/gat45/nexus-hexora/blob/88518e89536132e28bd30ae7ea6bf766560dfb60/app/src/main/java/com/nexus/assistant/OverlayService.kt#L139-L164

https://github.com/gat45/nexus-hexora/blob/88518e89536132e28bd30ae7ea6bf766560dfb60/app/src/main/java/com/nexus/assistant/AgentHost.kt

https://github.com/gat45/nexus-hexora/blob/88518e89536132e28bd30ae7ea6bf766560dfb60/app/src/main/java/com/nexus/assistant/FeedHost.kt

https://github.com/gat45/nexus-hexora/blob/88518e89536132e28bd30ae7ea6bf766560dfb60/app/src/main/java/com/nexus/assistant/NexusTheme.kt

https://github.com/gat45/nexus-hexora/blob/88518e89536132e28bd30ae7ea6bf766560dfb60/app/src/main/java/com/nexus/assistant/NativeVoice.kt

https://github.com/gat45/hexora-beta/blob/6bddcf07f5f96ee3aeb4d3db762083ac3411bb6d/android-app/app/src/main/java/com/hexora/harness/OverlayService.kt#L108-L120

https://github.com/gat45/hexora-beta/blob/6bddcf07f5f96ee3aeb4d3db762083ac3411bb6d/android-app/app/src/main/java/com/hexora/harness/OverlayService.kt#L323-L453

https://github.com/gat45/hexora-beta/blob/6bddcf07f5f96ee3aeb4d3db762083ac3411bb6d/android-app/app/src/main/java/com/hexora/harness/BridgeService.kt#L1476-L1500

https://github.com/gat45/hexora-beta/blob/6bddcf07f5f96ee3aeb4d3db762083ac3411bb6d/frontend/app.js#L763-L824

https://github.com/gat45/hexora-beta/blob/6bddcf07f5f96ee3aeb4d3db762083ac3411bb6d/frontend/style.css#L88

https://github.com/gat45/hexora-beta/blob/6bddcf07f5f96ee3aeb4d3db762083ac3411bb6d/backend/src/tools.mjs#L2099-L2326
