# Lot ergonomie UI + mémoire épisodique/procédurale + traces de run (2026-12-31)

## UI / ergonomie (`frontend/index.html`, `style.css`, `app.js`)
- **Tab bar basse** 4 destinations : Chat · Missions · Écran · Plus (ouvre le tiroir).
  Le tiroir garde toutes les vues ; titre unifié « Hexora » (au lieu de NEXUS).
- **Composer allégé** : mode + « ＋ Plus » visibles ; les actions secondaires
  (Écran, Lire l'écran, Paramètres, Web, joindre, micro, TTS) sont repliées
  derrière « ＋ Plus ». Bouton stop/send visibles.
- **Confirmation sensible** : carte pleine largeur « ⚠ Action sensible », TTL
  visible compte à rebours, boutons 44 px, bordure ambre, état appbar.
- **États agent** : barre de progression fine sous l'appbar (bleu en cours,
  ambre en attente de confirmation), classes `appbar.busy` / `pending`.
- **Accessibilité / confort** : libellés ARIA sur chip mode, composer, micro,
  TTS, envoyer/stop ; focus visible ; `prefers-reduced-motion` (coupe animations
  et transitions) ; cibles tactiles renforcées (chips ≥ 38 px, boutons 40 px,
  boutons confirmation 44 px).
- **Cache WebView** : `LOAD_NO_CACHE` pour que les mises à jour frontend soient
  prises en compte au prochain lancement (sans `clearCache` pour éviter le
  chargement CSS incomplet au premier démarrage).
- **Mode paysage** : tab bar/extra compacts, déjà couvert par les media queries.

## Agent (`backend/src/agent.mjs`)
- **Mémoire épisodique** : chaque run terminé/bloqué enregistre un épisode
  (`episodes.json` via store) : objectif, statut, résumé court, outils utilisés.
  Les épisodes pertinents (score lexical) sont injectés dans le prompt comme
  données internes non fiables.
- **Mémoire procédurale** : un run réussi avec ≥ 2 outils crée/met à jour une
  procédure réutilisable (séquence d'outils + objectif + compteur d'usages),
  injectée aussi si pertinente.
- **Traces de run** : `task.trace` persistant (≤ 250 événements) avec spans
  `model_start/model_end/model_error`, `tool`, `done`, `blocked` (durée, ok,
  tokens, nb outils), visible via `GET /api/sessions/:id`.
- Le reste du ledger/confirm/anti-boucle/retry est inchangé.

## Vérifications
- Backend : **48/48 tests OK**.
- APK reconstruit/installé ; Qwen4 santé OK (budget 10 000 Mo).
- UI vérifiée par capture : titre Hexora, composer simplifié, tab bar 4 entrées,
  styles complets.
