# 63 - Enquete coupure bench DFlashSpine + verification GPU Adreno 840 (OpenCL)

Date : 2026-12-30 (14:32). Appareil CPH2747.

## 1. Pourquoi le bench DFlashSpine s'est arrete apres 4 passages sur 6
Fichier : `I:\hexora-bench\results\spine_1345.json` (4 entrees) et `spine.log`
(remplace le 13:55:24). Le detail des entrees :

| idx | config | cycle | time | temp_end |
|---:|---|---:|---|---:|
| 0 | DFLASH2 | 0 | 13:46:46 | 39.7 |
| 1 | SPINE | 0 | 13:47:55 | 40.5 |
| 2 | SPINE | 1 | 13:53:06 | 39.9 |
| 3 | DFLASH2 | 1 | 13:54:16 | 40.6 |

Constats :
- cycle 0 complet (AB), cycle 1 complet (BA), **cycle 2 manquant** ;
- entre SPINE 0 (13:47:55) et SPINE 1 (13:53:06) : **5 min 11 s de pause**,
  avec temp_end 40.5 -> temp_start 40.0 ; le script attend donc probablement
  une baisse thermique/cooldown entre certaines passes ;
- apres DFLASH2 1 (13:54:16, temp_end 40.6), le processus Python etait **encore
  vivant** a 13:58:38 (PID 32572 + wrapper 40200, CPU quasi nul, en attente),
  et le telephone n'avait plus de serveur de test actif ;
- a **13:58:44**, nous avons lance `Stop-Process -Force -Id 32572,40200`
  apres avoir lu 4 resultats et suppose le run fini.

Conclusion : **la coupure de cette execution n'est pas un bug du script** ;
elle est due a notre arret force pendant la phase d'attente qui precedait le
cycle 2. Le code de sortie 0 observe cote wrapper vient de cette terminaison
externe. Les coupures precedentes ne peuvent pas etre attribuees a ce meme
mecanisme sans log de processus ; a verifier en surveillant le PID et pas
seulement le nombre de resultats avant tout kill.

## 2. GPU Adreno 840 : test reel OpenCL (HX45 shadow)
Configuration testee via `files/debug_env.properties` (temporaire, restaure
ensuite) :
```
HEXORA_OPENCL=1
HEXORA_HX45=shadow
HEXORA_ALLOC_FNV=off
```
APK Harness installe (SHA-256 `128DB1CE...7A283E3`, libs fork `1158fb89`).

### Enumeration OpenCL (logcat)
```
debug env HEXORA_OPENCL=1
debug env HEXORA_HX45=shadow
Java_com_mobiinfer_demo_LlamaEngine_init: Backend count: 2
ggml_opencl: selected platform: 'QUALCOMM Snapdragon(TM)'
ggml_opencl: device: 'QUALCOMM Adreno(TM) 840 (OpenCL 3.0 Adreno(TM) 840)'
ggml_opencl: default device: 'QUALCOMM Adreno(TM) 840 (OpenCL 3.0 Adreno(TM) 840)'
HX39 initial cache=144 lookahead=0 depth=0 refresh=0 opencl=enumerated device0=QUALCOMM Adreno(TM) 840 routed=0
```
(Backend count reste 2 : module HX39 charge a la demande, sans enregistrement global.)

### Execution reelle des noyaux GPU (HX45 shadow, couche 0)
- 14 callbacks `HX45 callback layer=0 rows=2/1` enregistres pendant le prompt ;
- 27 lignes `HX45 shadow layer=0 rank=7 ...` ;
- exemples de valeurs GPU vs reference CPU :
  - `max_abs=0.0018682508 rel_l2=0.011346605 weight_write_bytes=0`
  - `max_abs=0.0025989395 rel_l2=0.010663528 weight_write_bytes=0`
  - `max_abs=0.0010420512 rel_l2=0.013067997 weight_write_bytes=0`
- `HX45 submit rows=1/2/3/4 named=1 nodes=5251` (graphes OpenCL soumis),
- aucun `Fatal signal`, `SIGSEGV`, `HX45 disabled`, `poison` dans logcat ;
- reponse via `/qwen/complete` (48 jetons) : `ok=true`,
  `decode_tps_natif=14.08 tok/s`, `end_to_end_tps=10.16 tok/s`
  (avec shadow actif ; ce n'est pas un debit GPU productif).

### Etat / limites
- **OpenCL GPU fonctionne sur Adreno 840** : enumeration, soumission de graphes
  et noyaux executes, resultats numeriquement proches de la reference CPU
  (layer 0, ranks/rows testes, mode shadow sans ecriture dans le modele).
- Ce n'est pas encore un accelere productif : HX45 shadow ne modifie pas les
  poids (`weight_write_bytes=0`), et les modes serial62/mix62 precedemment
  mesures restaient plus lents que le HTP seul (doc 58 : 11.19 control vs
  11.38 serial62 / 10.60 mix62 sur 150 jetons, une passe).
- Le backend Vulkan GPU n'est pas utilise par le moteur (`Backend count=2`,
  pas de `libggml-vulkan.so` dans les libs Harness) ; les erreurs
  `AdrenoVK-0 Shader compilation failed` viennent de WebView/Chromium.
- `debug_env.properties` restaure (absent) et app `com.hexora.harness` arretee
  apres le test ; aucun serveur de test ne tourne.

## 3. Artefacts
- `artifacts/gpu_opencl_check_20261230.json`
- `tools/check_gpu_opencl.py`
- bench : `I:\hexora-bench\results\spine_1345.json`, `spine.log`
