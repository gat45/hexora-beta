# Set-of-marks, NDGuard, harness golden-state sur device et refs UI natives

## 1. Set-of-marks dessiné sur capture
- Pont natif : `GET /ui/marks` capture l'écran (`screencap`), décode le PNG, dessine sur chaque
  candidat un rectangle + étiquette `ref` (`n0`, `n1`…) et enregistre le PNG dans
  `files/marks/som_<ts>.png` (30 derniers conservés).
- `observeUi` associe aux conteneurs cliquables sans texte (lignes de listes ColorOS/Android) le
  libellé de leur premier descendant ; `android_ui` retourne une sortie compacte (candidats
  cliquables + nœuds utiles) qui tient sous la limite de résultat outil.
- Outil agent `android_ui_marks` : appelle `/ui/marks`, copie le PNG dans
  `data/screenshots/marks-<ts>.png` et retourne `/files/screenshots/...` + la liste des refs.
- Vérifié en live : `som_test.png` (1272×2772) montre les boîtes/refs dessinées sur les Paramètres.

## 2. Action space UI validé sur app native
- Sur les Paramètres ColorOS : `android_ui` expose 12 candidats cliquables
  (Zone de recherche, Se connecter au compte, Mode avion, Wi-Fi, Bluetooth, Réseau mobile,
  Connexion d'appareils, Écran d'accueil/verrouillage, Affichage, Sons, Notifications…).
- `tap_ref n34` (« Wi-Fi ») exécuté via le pont : focus passé de
  `com.android.settings/...HomepageActivity` à `com.oplus.wirelesssettings/...SettingsActivity`
  (`executed:true`). Retour accueil effectué ensuite.

## 3. NDGuard (reproductibilité des décisions critiques)
- `Agent.isCriticalCall` : outil `confirm:true` ou classe `act_consequential`.
- Avant d'exécuter un appel critique, le modèle est ré-interrogé à l'identique (même prompt,
  mêmes outils, même température) ; l'action n'est exécutée que si les deux décisions ont la
  même signature canonique (`toolId + args`). Sinon : trace `ndguard` (`agree:false`), note de
  correction, seconde chance unique, puis blocage (`ndguard: decision non reproductible`).
- Mode par `HEXORA_NDGUARD=off|critical` (défaut `off` hors appareil pour les tests ; l'APK
  exporte `HEXORA_NDGUARD='critical'` dans le `launch.sh` du backend embarqué, vérifié sur device).

## 4. Harness golden-state réel sur device (`backend/eval/device-golden.mjs`)
- Exécute des tâches via l'API backend (SSE, confirmations auto-approuvées optionnelles) puis
  vérifie l'**état final du monde** par adb (`dumpsys window` focus/package, dump UI), pas le
  transcript. Calcule `pass^k`.
- Tâches : `ouvrir_parametres` (focus famille Settings), `retour_accueil` (focus launcher),
  `lire_ecran` (tâche completed + description cohérente avec l'écran Paramètres).
- CLI : `node backend/eval/device-golden.mjs --url ... --token ... --adb ... --k 2`.
- Test unitaire : `backend/test/golden-device.test.mjs` (parseFocus/extractUiText, évaluation,
  pass^k sur backend SSE avec état final simulé).
- **Run réel k=2 (1er janvier 2027, OnePlus 15) :**
  - `ouvrir_parametres` : 2/2 → pass^2 = 1
  - `retour_accueil` : 1/2 → pass^2 = 0 (run 2 : le modèle a affirmé être sur l'accueil sans
    que le focus quitte `com.android.settings` — hallucination de succès détectée par l'état final)
  - `lire_ecran` : 2/2 → pass^2 = 1
  - Global : 2/3 tâches en pass^2. Le harness met donc bien en évidence une fragilité réelle que
    le transcript seul n'aurait pas vue.

## 5. Correctifs induits
- `platform.mjs` : seuils thermiques moins fragiles — `critical` seulement si statut Android
  ≥ 4 (ou zone ≥ 80 °C) ; `hot` à partir de 2 (ou ≥ 62 °C) ; un pic transitoire à 70 °C ne
  bloque plus toute génération (`thermal_warm`/`hot` bornent les tokens).
- `providers.parsePromptToolCalls` : accepte aussi `TOOL_CALL nom()` et
  `<function=nom(arg="val")>` (variantes Qwen4 observées en live), en plus du format JSON/XML.
- `agent` : `android_ui`, `android_ui_marks`, `android_screenshot` toujours relus comme lectures.

## Tests
- Backend : **66/66 tests OK** (dont NDGuard ×2, golden harness, parseur prompt, args invalides,
  sessions concurrentes).
- APK reconstruit/installé ; Qwen4 santé OK ; budget mémoire 10 000 Mo.
