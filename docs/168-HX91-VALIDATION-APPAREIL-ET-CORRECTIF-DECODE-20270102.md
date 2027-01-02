# 168 — HX91 : validation CPH2747, capture RT2 réelle et correctif décode

Date : 2027-01-02. Moteur officiel **v0.5.17** compilé avec le patch HX91, installé dans le harnais Hexora (`com.hexora.harness`) sur OnePlus 15 CPH2747. Aucun ancien APK réinstallé. Téléphone restauré ensuite sur le harnais propre + libs 0.5.17 et laissé **en cours d'exécution**.

## 1. Blocage du patch HX91 publié : la branche décode n'était pas tracée

Première capture avec `tools/hx91-v0517.patch` tel que publié (`66e8566`) : **468 lignes RT2 = 12 époques × 39 couches**, toutes `BANK` (`window=0`), aucune époque `WINDOW` de décodage.
Cause : le patch instrumente `llama_moe_slot_runtime::process` dans `src/llama-moe-slot-process.cpp` (chemin préremplissage / banque). Le décodage officiel passe par `src/llama-moe-slot-decode.cpp` (`read_i32_ids(expert_ids, experts)` ligne 259), non instrumenté.

Correctif appliqué (`docs/168-hx91-v0517-ondevice.patch`) :
- `hx91_route` rendu non statique dans `llama-moe-slot-process.cpp` ;
- déclaration + appel `hx91_route(pimpl->graph_epoch, layer, n_rows, int(expert_ids->ne[0]), true, experts)` dans `llama-moe-slot-decode.cpp` après la lecture des IDs.

Avec ce correctif, la capture contient bien les époques `WINDOW` de décodage (40 couches).

## 2. Compilation et exécution réelles

- Hexagon SDK trouvé localement (`D:\oneplus\6.6.0.0`, tools 19.0.07) ; compilation CMake NDK 27 de `libmobiinfer.so` et `libllama.so` avec `GGML_HEXAGON=ON`.
- Contournement local : `qaic` (IDL) est un binaire WSL2 inutilisable ici (virtualisation absente) ; les fichiers générés `htp_iface.{h,stub.c,skel.c}` d'un build officiel antérieur (contenant `abi_version`) ont été réutilisés.
- APK instrumenté : `I:\temps\app-debug-hx91-rt2.apk`, 89 578 063 o, SHA-256 `8048e23187885c1f02cb0aec7b7e5d3ca0d8b5f946533fa931f01a849524985a` (harnais + 35 libs officielles 0.5.17 + `libmobiinfer.so`/`libllama.so` patchés strippés).
- Backend au lancement : `NPU_HEXAGON (Hexagon NPU (v81))`, `runtime.json` 3/0.70, `debug_env.properties` = `HEXORA_RT2_PATH=/data/user/0/com.hexora.harness/files/hx91.rt2` uniquement pendant la capture (supprimé ensuite).
- Logs de plan exacts sur appareil :

```text
HX91 slot_bytes=70778880 pool_bytes=5945425920 cache=76 prefetch=8
MoE memory plan: ... slot=67.5MiB ... pool=5.54GiB est=9.13GiB ... -> W=84 (cache=76 + prefetch=8)
MoE runtime: chunk_paging auto-geometry: W=84 ... rows=4 K=4 chunk_slots=21 base=2
```

`slot_bytes = 70 778 880 o = 67,5 MiB` confirmé sur appareil ; `pool_bytes = 5 945 425 920 o = 5 670 MiB = 84 × 67,5 MiB`. Les lignes `HX91 layer=` n'ont pas été émises (0 ligne) : `probe.layout.layer_bytes` est vide sur ce chemin ; à corriger si le détail par couche est requis.

## 3. Capture RT2 réelle 0.5.17 (10 prompts × 32 jetons, T=0, seed 42)

- 10 prompts de `cache_oracle.PROMPTS`, 1 prompt par requête dans le même processus, préremplissage + décodage capturés entre deux relevés de lignes.
- Total : **7 680 lignes RT2** = 192 époques (warmup 2 + 190 prompts) × 40 couches ; **7 600 enregistrements** pour les 10 prompts ; **92 107 demandes d'experts uniques en fenêtre de décodage** ; 15 à 23 époques par prompt (fenêtres `WINDOW` avec rows 1..4, draft 3/0.70).
- Lectures physiques `/proc/<pid>/io` pendant chaque requête (root) : **52,569 GB `read_bytes`** au total (3,31 à 6,52 GB par prompt), `rchar` 51,694 GB.
- Mémoire moteur propre : MemAvailable 1 435 384 KiB après chargement, 1 717 064 KiB après les 10 prompts (même régime W76/W84 que les mesures précédentes).
- Routes brutes non publiées (dossier local `I:\temps\hx91-ondevice-20270102\routes`), conformément à la consigne HX91.

## 4. Rejeu HX91 sur les routes réelles 0.5.17

Simulateur `hx91.py` sur les segments réels par prompt (cache froid par prompt, préremplissage chaud, capacité 76, programmation dynamique sur prompts précédents) :

| Prompt | Cache fixe 76 | Adaptatif | Défauts évités |
|---:|---:|---:|---:|
| 0 | 671 | 671 | 0 |
| 1 | 1 307 | 1 311 | -4 |
| 2 | 1 365 | 1 335 | 30 |
| 3 | 1 438 | 1 360 | 78 |
| 4 | 1 477 | 1 431 | 46 |
| 5 | 1 151 | 1 091 | 60 |
| 6 | 856 | 828 | 28 |
| 7 | 1 157 | 1 089 | 68 |
| 8 | 1 374 | 1 287 | 87 |
| 9 | 1 468 | 1 385 | 83 |
| **Total** | **12 264** | **11 788** | **+476 (-3,88 %)** |

- Comparaison historique (routes fork) : 13 972 -> 13 392 (-580, -4,15 %). Ici : **476 défauts évités, -3,88 %** ; 8 prompts améliorés, 1 égal, **1 légèrement dégradé (p1, +4 défauts)**.
- Équivalent logique : `476 × 1 769 472 = 842 268 672 o = 803,25 MiB` de lectures de décodage, soit **~1,6 % des 52,57 GB physiques mesurés** (les lectures physiques incluent préremplissage, prélecture et relectures).
- Toujours **aucun gain matériel tok/s ni UFS démontré** : il faut implémenter la redistribution dans le gestionnaire de chunks (le blocage `apply_layer_windows` sous `chunk_paging` reste entier), puis mesurer read_bytes/wait_b/tok/s en ABBA.

## 5. État final

- Téléphone : `I:\temps\app-debug-hx88-v0517libs.apk` (harnais propre + libs 0.5.17) réinstallé, `runtime.json` 3/0.70, `debug_env.properties` supprimé, `hx91.rt2` supprimé, `force_backend` vide, moteur NPU **en cours d'exécution** (`/health` = `{"status":"ok"}`).
- Preuves : `docs/168-hx91-ondevice-result-20270102.json`, `docs/168-hx91-ondevice-replay-20270102.json`, `docs/168-hx91-v0517-ondevice.patch` ; brutes locales dans `I:\temps\hx91-ondevice-20270102\`.
