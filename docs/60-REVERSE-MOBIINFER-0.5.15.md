# 60 - Reverse MobiInfer 0.5.15 (release + debug) et Git officiel

Date : 2026-12-30.
Dossiers dédiés (scripts uniquement dans leurs `tools/`) :
- Release : `I:\hexora\reverse-mobiinfer-0.5.15`
- Debug : `I:\hexora\reverse-mobiinfer-0.5.15-debug`
- Source Git locale : `I:\hexora\Mobiinfer-Android` (tag `v0.5.15`)

## 1. APK release 0.5.15
- Fichier : `I:\hexora\reverse-mobiinfer-0.5.15\base.apk`
- Taille : 58 271 294 o
- SHA-256 : `44D89BB1B0D99DC5436834F54FF6C9327749B0A09E7146A4FA401B958CF6E815`
- Package : `com.mobiinfer.demo`, versionCode 35, versionName 0.5.15, minSdk 24, targetSdk 36.
- Signature : `CN=MobiInfer, OU=MobiInfer, O=MobiInfer, L=Shenzhen, ST=Guangdong, C=CN`
  (certificat SHA-256 `01e0352b9f352035d9908de007a05901cdc48f69eafda8a67a894336a5ac7630`).
- 1 066 entrées, 150 324 408 o non compressés ; 2 DEX (`classes.dex`, `classes2.dex`) ;
  36 bibliothèques `arm64-v8a`.
- Composants : `MainActivity`, `ModelManagerActivity`, `H3VideoActivity`, `TtsActivity`,
  `LinuxShellActivity`, `ImageViewerActivity`, `OmniVoiceActivity`, services
  `ModelDownloadService`, `OmniScreenShareService`, `OmniAccessibilityService`,
  `LocalApiForegroundService`, `ImageApiForegroundService`, `HtpLifecycleGuardService`,
  `CapabilityProbeHexagonService`, `CapabilityProbeVulkanService`, provider FileProvider.
- Nouvelles bibliothèques vs reverse 0.5.12 : `libmobi_cpu_probe.so`,
  `libmobilinux-loader.so`, `libmobilinux-start.so`, `libmobishell.so`, `libmobitalloc.so`.

## 2. APK debug 0.5.15
- Fichier : `I:\hexora\reverse-mobiinfer-0.5.15-debug\MobiInfer-Android-v0.5.15-debug.apk`
- Taille : 64 486 879 o
- SHA-256 : `403B0436189299EA263E725B02C81AA84CA948AC8B2DFECD152BA558078AEA0C`
  (conforme au `SHA256SUMS` officiel).
- Même package `com.mobiinfer.demo`, versionCode 35, versionName `0.5.15-debug`,
  `android:debuggable=true`.
- Signature debug : `C=US, O=Android, CN=Android Debug` (SHA-256 `ef4bf03c…`).
- 9 DEX (`classes.dex`..`classes9.dex`), 3 759 classes MobiInfer/Hexora/Llama suivies
  (release : 3 623).
- 36 bibliothèques natives **identiques bit à bit** à la release (mêmes SHA-256/NEEDED).
- Composants debug supplémentaires :
  - `com.mobiinfer.demo.DebugLogActivity` (non exportée) ;
  - `com.mobiinfer.demo.DebugPressureReceiver` (**exported=true**, action
    `com.mobiinfer.demo.DEBUG_PRESSURE`).

## 3. Sécurité et debug-only
- **DebugPressureReceiver** : n'importe quelle app peut envoyer le broadcast
  `com.mobiinfer.demo.DEBUG_PRESSURE` et déclencher `MoeMemoryPressure.debugInject()`
  (pression synthétique → éviction/fenêtre MoE, lectures UFS). Absent en release.
- **DebugLogStore** (opt-in) : logcat filtré PID (max 512 Kio), crashs Java,
  `ApplicationExitInfo` (8 derniers), fichier `files/debug-logs/latest.log` ;
  `DebugLogBridge.dump()` peut y écrire prompts/réponses. Release : classes absentes
  (`Class.forName` → `ClassNotFoundException`).
- `network_security_config.xml` : cleartext interdit globalement, autorisé seulement
  pour `127.0.0.1` et `localhost`.
- `allowBackup=true` + `dataExtractionRules` / `fullBackupContent`.
- `LocalApiKeyStore` : clé API utilisateur chiffrée AES-GCM via Android Keystore
  (`com.mobiinfer.demo.local_api_key.v1`), stockée dans `noBackupFilesDir` ; la clé
  loopback interne n'y est pas stockée.
- `OmniAccessibilityService` exporté mais protégé par
  `android.permission.BIND_ACCESSIBILITY_SERVICE` ; FileProvider/services non exportés.
- Permissions sensibles : CAMERA, RECORD_AUDIO, SYSTEM_ALERT_WINDOW,
  FOREGROUND_SERVICE_MEDIA_PROJECTION, FOREGROUND_SERVICE_MICROPHONE,
  REQUEST_INSTALL_PACKAGES, POST_NOTIFICATIONS, CHANGE_WIFI_MULTICAST_STATE, etc.

## 4. 139 propriétés système `debug.mobiinfer.*`
`android_prop_registry.h` expose ~139 propriétés vers l'environnement natif :
- pression/mémoire : `pressure_low_mb/high_mb/need_mb/cooldown_ms`, `cache_ram_mib`,
  `dynamic_window`, `shared_pf_dec_pool`, `chunk_paging`, `prewarm_pin` ;
- HTP : `htp_sessions`, `htp_profile`, `htp_poll`, `hexagon_mbuf`, `dma_pace_mode`,
  `force_backend`, `hex_opfusion`, `hex_4row`, `hmx_smallm_pipe`, `hex_fuse_qsa_expand_add` ;
- DFlash/MoE : `draft_n_max`, `draft_p_min`, `cache_slots`, `kvsnap*`, `q4_*`
  (`q4_hc_group_norm`, `q4_fused_rs_verify`, `q4_dsp_profile`, `q4_target_sync_scope`,
  `q4_fa_select`, `q4_rs_host_buffer`, `q4_io_timing`) ;
- Qwen4 : `qwen4_rs`, `qwen4_ple_prefetch`, `qwen4_ple_hoist` ;
- image/gallocr : `gallocr_fusion_layout`, `gallocr_ssm_conv`, `img_vae_tiling`,
  `img_cut_stride`, `sd_hexagon_mbuf`, etc.

Ces propriétés sont modifiables via `setprop`/adb → surface de tuning/debug, risque de
valeurs stale entre campagnes, et possibilité de modifier mémoire/backend/précision.

## 5. Nouveautés Git v0.5.12 → v0.5.15
- **Modèles** : Qwen4 refondu, défaut `qwen4-35b-a3b-iq2-nl-g16` + variantes Mix23,
  HQ3, HQ4, HQ5 ; **Q4_0 passé legacy/retiré** (`Qwen4Legacy.kt`, `qwen4-35b-a3b-q40`,
  `Q40_RETIRED`) ; nouveau draft **DFlashSpine IQ2/IQ4 v36**
  (`Qwen4-35B-A3B-DFlashSpine-$tier.gguf`, 347 373 728 o,
  sha256 `2c257e824c745217f60f652a453d5ec7073419f1b02eeecf5c45eca819919793`).
  Nouveaux : MiniCPM5 Q4_0/DSpark, MiniCPM-V-4.7, MiniCPM-o 5.5 full-duplex,
  MiniMax-H3 vidéo/audio, Qwen3.5, Sage.
- **MoE/DFlash** : `use_q2k_layer_defaults` sur la moyenne
  `total_expert_bytes / n_active_layers` ; DFlashSpine `n_max=min(block-1,6)`,
  `p_min=0`, adaptatif off, `hc_group_norm=2` ; Qwen4 DFlash2 Q4_0 :
  `p_min=0.30` si cache ≤140 sinon 0 ; Q2_K : ≤64 0.20, 65–127 0.10, ≥128 0.0 ;
  `resolve_effective_verify_rows` borné 1..8 ; watermarks par `ram_tier.h`.
- **Agent** : `web_fetch` HTTPS, `web_search`, `linux_shell` (Alpine sh, `/workspace`
  persistant, PRoot, libs `libmobilinux-*`, `libmobishell`, `libmobitalloc`),
  `ask_peer_agent` (`did:mobi:...`), outils MCP dynamiques, enveloppes
  `<untrusted_data>`, parsing `<tool_call>`/MiniCPM, `SafeHttpClient`, `SsrfGuard`.
- **Peer A2A** : `AgentIdentity`, `PeerA2aLocalServer`, `PeerAgentTransport`,
  `PeerBandwidthGate`, `PeerDiscoveryCoordinator`, `PeerTrustStore`,
  `SignedPeerEnvelope` ; user-agent `MobiInfer-Android-A2A/1.0`.
- **Omni / duplex** : MiniCPM-o 5.5, `OmniVoiceSession`, `OmniDuplexToolBridge`,
  `OmniVideoCallController`, `OmniScreenShareEngine`, `OmniAccessibilityService`,
  `DuplexAudioFocusGuard`, `LiveCameraSheetController`, `H3VideoActivity/Muxer`.
- **Capabilities/stabilité** : `CapabilityProbeService/Coordinator/Policy`,
  `DeviceCapabilityProfile`, `CompatibilityEvaluator`, `RuntimeBackendQuarantine`,
  `HtpLifecycleDefenseController/Manager`, sondes Hexagon/Vulkan isolées,
  callbacks thermiques critiques log-only.
- **Serveur/harnais** : refactor `tools/server/server-context-*`, route registry,
  endpoints `/v1/responses`, `/v1/messages`, `/v1/messages/count_tokens`, `/v1/embeddings`,
  `/v1/rerank`, `/v1/audio/transcriptions`, `/v1/audio/speech(/stream|/models)`,
  `/v1/completions`, `/v1/voxcpm2/init`, `/v1/stream/omni_init|prefill|decode|update_session_config`,
  WebSocket `ws_handler`, KV snapshots, tool follow-ups natifs.
- **API locale Android** : `/health` public, `/v1/models`, `/v1/status`,
  `/v1/chat/completions` via auth `wrap_handler`, `/v1/internal/vision/prewarm` ;
  `LocalApiKeyStore`, `LocalApiForegroundService`, `ImageApiForegroundService`.
- **Native** : `minicpmo_jni.cpp`, `llama_shared_bridge.h`, `jni_guard.h`,
  `capability_probe_jni.cpp` ; `libllama.so` 0.5.15 contient `probe_o_direct`,
  `g_o_direct_ok`, `g_o_direct_target_state`, `has_direct_io`.
- **Aucun hook `HX40/HX45/HX47/HEXORA`** dans l'officiel.

## 6. Implications pour Hexora
- Q4_0 officiel est legacy : le chemin performant officiel est Qwen4 IQ2/Mix23/IQ3/IQ4
  + DFlashSpine v36, pas Q4_0 DFlash2.
- Les règles `p_min` et `hc_group_norm=2` confirment nos correctifs `q40_defaults`.
- Notre fork `Mobiinfer-Fix` reste basé 0.5.12/0.5.13 : pas de DFlashSpine, Omni,
  peer A2A, MCP, Linux shell, refactor serveur.
- Ne pas laisser `DebugPressureReceiver` dans un build de mesure/production.
- Auditer `allowBackup` et `DebugLogStore` (logs/prompts) avant diffusion debug.

## 7. Rapports et preuves
- `I:\hexora\reverse-mobiinfer-0.5.15\analysis\REVERSE_REPORT.md`
- `I:\hexora\reverse-mobiinfer-0.5.15\analysis\GIT_0.5.15_FEATURES.md`
- `I:\hexora\reverse-mobiinfer-0.5.15-debug\analysis\DEBUG_VS_RELEASE.md`
- `I:\hexora\reverse-mobiinfer-0.5.15-debug\analysis\DEEP_DIVE_UNSEEN.md`
- Données : `native_summary.json`, `native_hashes.txt`, `dex_summary.json`,
  `keyword_hits.json`, `symbols/`, `strings/`, `apk_inventory.json`.
