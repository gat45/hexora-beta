# 159 — HX87 : 100 cycles GPU/OpenCL, crash clReleaseMemObject et écart de débit fork vs officiel

Date 2027-01-02. CPH2747 (SM8850, HTP v81, Qwen4-35B-A3B Q4_0 + DFlash2 Q4_0). Modèle et quantifications inchangés ; aucun téléchargement de poids. Téléphone restauré sur APK officielle après essais.

## 1. Crash au déchargement GPU/OpenCL : cause et correctif

- Reproduit sur `/qwen/stop` avec `HEXORA_OPENCL=1`, `HEXORA_HX45=mix62`, `HEXORA_HX47_BENCH=serial`, `HEXORA_HX47_CACHE=multi` : `SIGSEGV` différé dans `com.hexora.harness:qwen` (tombstones 27/28), au retour JNI de `QwenEngineHost.cleanupNative`, après `~llama_context` et `HX47 summary`. Le processus `:qwen` meurt → `service :qwen deconnecte` et télémétrie post-arrêt vide.
- Test discriminant : sans `clReleaseMemObject` sur le `cl_mem` importé DMA-BUF (slab rpcmem HX47), `/qwen/stop` renvoie `OK (stopLocalApi, unload)` et la télémétrie répond. Cause : Adreno 840 corrompt le processus sur `clReleaseMemObject` d'un import DMA-BUF (même famille que le contournement déjà présent pour le shadow HX45).
- Correctif moteur `e2631d9d` : `PersistentGpu` (contexte OpenCL, allocation rpcmem, slab importé) vit pour le processus ; le slab est importé une seule fois et emprunté par chaque `Device` (`Job::borrow`), jamais libéré par `clReleaseMemObject`. Les buffers temporaires et kernels restent par `Device` et sont libérés normalement. Import unique, pas de fuite par cycle (fd arrêt constant).
- Test physique **100/100 cycles GPU/OpenCL** (APK `app-debug-hx87-gpuslab.apk`, moteur `e2631d9d`) : chaque cycle = complétion réelle (`HX47P arm=3`, 65–80 batches/layer, `kernel_ns` max 1,87–2,25 ms) + `/qwen/stop` + `/qwen/start` ; 0 échec, tokens identiques `[271,354,11,24739]` sur les 100, fd après arrêt constant **141**, DMA-BUF après arrêt constant **14**, DMA-BUF chargé 150–154 fd / 9,66–9,80 Go (croissance **0** o), `crash_buffer` vide, stop médian 0,24 s, start médian 9,77 s. Preuve : `I:\temps\hx87-100gpu-cycles-20270102\summary.json`.

## 2. Débit fork vs officiel (même endpoint chat, mêmes 5 prompts, 128 j, T=0, seed 42)

Méthode : `/v1/chat/completions`, `max_tokens=128`, `ignore_eos=true`, 5 prompts (0,2,4,6,8), médiane des `validated_tps` ; `runtime.json` `draft_n_max=3`, `draft_p_min=0.70` ; profiler OFF ; `debug_env.properties` absent.

| Build | Médiane validée | Moyenne | Draft acceptance | Température |
|---|---:|---:|---:|---|
| Officielle v0.5.16.1 (base) | **16,30** | 17,14 | 0,602 | 57,4→70,2 °C |
| Officielle (base2) | **16,32** | 17,14 | 0,602 | 61,2→76,0 °C |
| Fork gpuslab (`e2631d9d`) | **14,52** | 15,40 | ~0,53 | 64,0→82,2 °C |
| Hybride harnais actuel + libs officielles | 15,42 | 16,46 | — | 62,4→79,1 °C |

- Écart réel fork vs officielle : **~+10 %** de débit médian pour l'officielle (même contenu généré, acceptation draft quasi identique). L'hybride (UI/harnais actuel + libs moteur officielles 0.5.16.1) fonctionne et retrouve le débit officiel ; son run a démarré plus chaud (62,4 °C vs 57,4 °C), ce qui explique l'écart résiduel.
- Cause de l'écart : le fork repose sur les kernels HTP **ABI 8** (arbres `htp/flash-attn-ops.c`, `repeat-ops.c`, `htp-dcache.c`, `htp-kparams.cpp` très en retard sur v0.5.16.1, ABI 9). L'ABI 9 ajoute des kernels HTP optimisés (FA decode, repeat 1-token DMA, dcache, etc.).
- Tentative de réutiliser le skel officiel ABI 9 avec l'hôte fork (`HTP_IFACE_ABI_VERSION=9`, APK `app-debug-hx87-officialskel.apk`) : le skel se charge et négocie `abi=9`, mais échoue au premier `llama_decode` avec `dsp-rsp INVAL-PARAMS` (formats `kparams` hôte/skel différents). Expérience annulée, skel fork ABI 8 restauré. Un portage complet exigerait de synchroniser l'hôte et de **reconstruire les skels Hexagon** (toolchain Hexagon absente de la machine).

## 3. Réglages testés sans gain sur le fork (5 prompts, 128 j)

| Réglage | Médiane tok/s | Verdict |
|---|---:|---|
| base `3/0.70` | 13,78–13,83 | référence |
| `draft_n_max=2` | 14,17 | +2 % médiane, moyenne -0,4 %, tokens différents |
| `draft_n_max=4` | 14,05 | +2 % médiane, +0,7 % moyenne, tokens différents |
| `draft_n_max=5` | 14,00 | +1,6 % médiane, +1,4 % moyenne |
| `draft_n_max=6` | 13,05 | plus lent en médiane |
| `draft_n_max=4, draft_p_min=0.80` | 14,16 | identique à n4 (p_min sans effet visible ici) |
| `spec_ddtree=true` | 12,82 | plus lent |
| `LLAMA_MOE_DSP_SLOT_MAP_STAGE2=1` | 13,16 | plus lent |
| `... + WARM_PROMOTE=1` | 13,27 | plus lent |
| `LLAMA_MOE_DECODE_SPLIT_OVERLAP=1` | 13,50 | plus lent |
| `LLAMA_MOE_IO_THREADS=8` | 13,87 | neutre |
| `GGML_HEXAGON_POWER_MODE=high_performance` | 12,13 | plus lent |
| `GGML_HEXAGON_POWER_MODE=sustained_high_performance` | 12,07 | plus lent |
| `LLAMA_MOE_O_DIRECT=0` | 9,82 | beaucoup plus lent |

Sur l'APK officielle (chat, mêmes 5 prompts) : `3/0.70` reste le meilleur (`base` 16,30 / `base2` 16,32) devant n4 15,31, n5 15,55, n2 14,81, n6 14,80. Aucune modification de `runtime.json` n'augmente le débit officiel.

## 4. Décision

- Conserver `runtime.json` `{"draft_n_max":3,"draft_p_min":0.70}`.
- Pour le débit maximal sur le téléphone : APK hybride `I:\temps\app-debug-hx87-hybrid-officiallibs.apk` (UI/harnais actuel + libs moteur officielles 0.5.16.1), ~16 tok/s, en attendant un portage ABI 9 du moteur fork.
- Pour les expériences GPU/OpenCL et les correctifs moteur (watchdog, DMA-BUF/slab persistant, OPPOLL), conserver `app-debug-hx87-gpuslab.apk` (fork `e2631d9d`, HTP ~14,5 tok/s).
- Prochaine étape pour dépasser l'officiel : porter l'arbre HTP/kparams v0.5.16.1 et reconstruire les skels (outillage Hexagon), puis valider 40 couches + hashes + A/B/B/A.
