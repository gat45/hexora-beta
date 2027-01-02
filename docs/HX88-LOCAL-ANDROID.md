# HX88 — harnais Android local

Base 13cea78079cf8e8d8b6e2bc6fd4e9ac21e314f04 du 2 janvier 2027. Le correctif de démarrage 845f7512 reste dans son historique. Le packaging Gradle copie backend/src, y compris le nouveau module local-output.mjs.

## Comportement

- La boucle partage une échéance pour les générations principales, les reprises de transport et la deuxième décision NDGuard. L’attente d’une confirmation humaine demeure distincte. Un outil déjà lancé ne reçoit aucune garantie d’interruption.
- Une réponse déjà affichée ne repart pas de zéro après une erreur réseau. Une fin par limite de tokens conserve la procédure de continuation existante.
- L’agent prend en charge la reprise réseau. Une seule reprise avant émission, si le délai permet la pause et si la plateforme autorise la charge lourde. Le fournisseur seul conserve son comportement 503 historique. L’absence de diagnostic ne bloque pas la première demande. La vérification des actions critiques reste obligatoire quand NDGuard est activé.
- Le texte local des chemins 8080, 8899, Qwen4 et Q40 strict passe par un filtre incrémental des balises think, avant affichage et analyse des appels textuels. Les arguments structurés restent inchangés. Les balises littérales dans un exemple de code local sont également filtrées. Le filtre ne constitue pas une barrière de sécurité.
- Le backend vérifie les erreurs explicites, le statut partiel, les lignes SSE de plus de deux millions de caractères, la fin du flux et les réponses vides dans la boucle. Le client accepte les trames CRLF fragmentées.

## Contrôles

Depuis backend, lancer `node --test`. Sous Node 24.24.0, les 19 fichiers de tests réunis passent, soit 122 cas. Les tests incluent HTTP local, SSE fragmenté, coupure, annulation pendant lecture, 503, pression thermique simulée, contrôles critiques et réponses vides. Les 15 cas de hx78-lifecycle passent aussi avec frontend/app.js en CRLF.

Aucun modèle ou service ajouté. Aucune mesure Android dans cette révision. Sur CPH2747, arrêter tout ancien backend de test, vérifier le PID et la santé après démarrage propre, puis tester 8080 et 8899 séparément. Vérifier annulation, absence de doublons et de second appel 503 sous pression. Comparer délai du premier texte visible, débit natif et mémoire séparément.
