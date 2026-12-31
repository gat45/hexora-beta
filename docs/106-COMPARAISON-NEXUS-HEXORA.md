# Comparaison Nexus Hexora (`I:\hexora\nexus-hexora-main`) → Hexora Harness

Date : 2026-12-31. Source Nexus : `app/src/main/java/com/nexus/assistant/*.kt`,
documentation `README.md`, `docs/PRD.md`, `docs/STATUS-0.1.10.md`,
`docs/AUDIT-0.1.9.md`, `TODO.md`, et rapports reverse AIUnit/Translate.

## 1. Fonctions Nexus et état dans Hexora

| Axe Nexus | État Hexora | Détail |
|---|---|---|
| **Mode flottant** (`OverlayService`, `OverlayLifecycleOwner`, orbe + panneau) | **Intégré / amélioré** | Orbe déplaçable, clic = panneau flottant avec mini-chat Qwen4 (backend 4317), champ commande, bouton micro STT, bouton TTS, bouton Ouvrir l’app, repli, drag, activation via outil `overlay_toggle` et bouton UI « Mode flottant ». Testé : orbe et panneau visibles, service actif/inactif OK. |
| **Fil partagé / cartes éditables** (notes, mail, traduction, photo dans le fil) | **Partiel** | L’overlay crée sa propre session « Bulle flottante » côté backend ; il ne réutilise pas encore la session principale ni les cartes éditables du fil. |
| **Voix** (`NativeVoice`, STT/TTS, amplitude) | **Partiel / fonctionnel** | TTS natif (`speak_text`) testé OK ; STT (`listen_speech`, micro du chat/overlay) répond proprement (timeout sans parole). Manque l’animation d’amplitude/temps réel et le mode conversation continue. |
| **Caméra / photo** (CameraX, galerie, photo card, OCR, vision) | **Corrigé / partiel** | Ajout bouton « Prendre une photo » + `ACTION_IMAGE_CAPTURE` via MediaStore dans la WebView ; galerie conservée. Limite JSON/body relevée à 8 Mo (backend + pont natif) : OCR testé OK sur image 1,6 Mo base64. Manque aperçu CameraX intégré et carte photo éditable dans le chat. |
| **Capture écran MediaProjection** (`ScreenCaptureService`, consentement) | **Manquant** | Hexora capture via ADB/root (`android_screenshot`, miroir polling). Pas de service `mediaProjection` avec consentement système. |
| **AICore / Gemini Nano** (`AiCore.kt`) | **Présent et validé** | `aicore_status` = AVAILABLE (AICore 26.11.12.6, ML Kit genai-prompt beta2) ; `aicore_summarize` testé OK (2,7 s). `proofread`/`rewrite` disponibles. |
| **AI Unit / traduction OEM** (`NativeTools`, `TranslateProxyActivity`, RE AIUnit) | **Corrigé / limité** | `aiunit_status` OK (AI Unit 17.0.31, traduction 16.1.26). `aiunit_translate` extrait maintenant la traduction réelle du panneau ColorOS via arbre UI root (`targetTv`) : « Bonjour le monde » → « Hello to the world », panneau refermé. `oem_translate`, `oem_ocr_scan`, `oem_oconnect`, `oem_gameopt`, `oem_security_audit` disponibles. **Manque** `aiunit_call` Binder générique et inférence directe AI Unit (limite documentée : Qwen2-0.5B traduit uniquement ; accès direct = stub JNI/Frida ou Binder propriétaire). |
| **Notes / mémoire / historique** (`LocalNotes`, `MemoryStore`, `ChatHistoryStore`) | **Présent / supérieur** | Notes, mémoire structurée, RAG BM25 persistant, preuves, missions, sessions. |
| **Calendrier** (`CalendarTools`, permissions READ/WRITE_CALENDAR) | **Manquant** | Aucun outil CRUD calendrier ni permission calendrier dans Hexora. |
| **Gmail / mail** (`GmailOAuth`, `MailTools`) | **Partiel (ignoré sur demande)** | Outils Gmail présents côté backend mais non configurés (Client ID/Secret absents) ; `gmail_send` indisponible. |
| **Agents / outils** (`LocalAgent`, `ToolRegistry`, `CapabilityRegistry`) | **Présent / supérieur** | Agent backend multi-étapes, 101 outils, MCP, RAG injecté automatiquement, validations utilisateur, journal, parseur outils Qwen4 robuste. Manque quelques règles/outils natifs Nexus (calendrier, cartes overlay). |
| **Moteurs IA** (`MediaPipeLlmEngine`, `OpenAiCompatibleEngine`, `HexoraLocalEngine`, `RustHarness`, `Op15Server`) | **Partiel** | Qwen4 HTP/Hexagon + AICore + providers qwen4/hexora/op15/custom. Pas de MediaPipe LLM local, pas de serveur OP15 natif intégré ; Hexora Q40/OP15 dépendent de services externes (souvent ECONNREFUSED). |
| **Orbe/UI** (`GenesisOrb`, `NexusTheme`, Compose verre) | **UI WebView équivalente** | UI verre/orbe cyan + logo + thème, mais pas de composants Compose natifs ni animations Genesis. |
| **Root / fichiers / bench** (`RootFileBrowser`, `DeviceBench`, `AdaptiveHarness`) | **Partiel / supérieur** | Outils root (fichiers, écriture, exec), `hardware_full`, `mem_sample`, `thermal_probe`, 101 outils ; pas de benchmark natif dédié type `DeviceBench`. |
| **Permissions / manifest** | **Partiel** | Overlay + FGS specialUse + caméra (feature) + POST_NOTIFICATIONS + RECORD_AUDIO. Manque `FOREGROUND_SERVICE_MEDIA_PROJECTION`, permissions calendrier, `MANAGE_EXTERNAL_STORAGE` (les outils root compensent). |
| **Sécurité overlay / consentement** | **OK** | Permission superposition demandée ; actions sensibles (`root_*`, `oem_boost`, etc.) confirmées ; Gmail non connecté laissé tel quel. |

## 2. Manques restants prioritaires (hors Gmail)

1. **Capture écran MediaProjection consentie** (service + permission FGS média projection + retour chat).
2. **Calendrier CRUD** (lecture/écriture avec confirmation, fuseaux/DST).
3. **Overlay connecté au fil principal** avec cartes éditables (note/mail/traduction/photo) et animation voix/amplitude.
4. **CameraX / aperçu caméra intégré** et envoi vision testé avec photo réelle.
5. **AI Unit** : appel Binder générique / inférence directe non implémentés (reverse disponible : stub `libaiunit_base_jni.so`, offsets `AiboostLlm*`, mais nécessite modification système/Frida).
6. **Moteurs Nexus** : MediaPipeLlmEngine, RustHarness, Op15Server natif.
7. **Gmail OAuth** : non configuré (hors périmètre demandé).

## 3. Corrections de cette session

- Rotation/paysage : cadre téléphone plein écran, barre/composeur compacts, suggestions horizontales, safe-area ; capture paysage vérifiée OK.
- Photo : sélection galerie + caméra `ACTION_IMAGE_CAPTURE` MediaStore, bouton « Prendre une photo ».
- Limites corps JSON : backend et pont natif passés de 1 Mo à 8 Mo + 413 propre ; OCR testé OK sur capture 1,6 Mo.
- Traduction OEM : extraction réelle `targetTv` du panneau ColorOS + fermeture du panneau ; test « Bonjour le monde » → « Hello to the world ».
- Mode flottant : orbe + panneau mini-chat/micro/TTS/Ouvrir, toggle outil + UI.
- Vérifications live : OEM packages présents, AICore OK, AI Unit traduction OK, TTS OK, STT timeout propre, rotation portrait/paysage, overlay on/off, OCR OK.
