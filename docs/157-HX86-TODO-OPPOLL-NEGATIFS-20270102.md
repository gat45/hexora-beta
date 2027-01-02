# 157 — HX86 : OPPOLL officiel, A/B/B/A réel et expériences négatives

Date 2027-01-02. Branches dédiées : `codex/hx86-todo-20270102` (Hexora-Beta), `codex/hx86-oppoll-official-20270102` (Mobiinfer-Fix).

> **Mise à jour HX87 (voir docs/158)** : la validation du contrat DMA-BUF HX84 (`FdLease` qui ferme après `clReleaseMemObject`) est **RETIRÉE** : l'import OpenCL réussi transfère la propriété du fd à OpenCL, l'application ne doit plus le fermer ni l'utiliser. Correctif P0 à reprendre (Mobiinfer-Fix #2).

## 1. OPPOLL — A/B/B/A réel CPH2747

Protocole : OPPOLL A=1 (poll) vs B=2 (auto), K3 / p_min=0.70 / W=76, 10 prompts, 128 jetons, T=0, seed=42, `cache_prompt=false`, 15 s de repos entre passes, APK `I:\temps\app-debug-hx84-oppoll.apk`.

| Métrique | A = Poll 1 | B = Auto 2 | Écart |
|---|---:|---:|---:|
| Médiane validée (2 passes) | **14,188 tok/s** | **14,027 tok/s** | **-1,131 %** |
| Médiane native | 14,300 tok/s | 14,138 tok/s | -1,13 % |
| Cœurs CPU qwen médians | 0,929 | 0,821 | **-11,625 %** |
| CPU qwen (s) | 89,46 | 80,28 | -10,27 % |
| Mur décode (s) | 96,26 | 97,78 | +1,57 % |
| Hashes tokens | 100 % identiques | 4 passes confondues | — |

Le mode Auto réduit bien le CPU, mais reste ~1,1 % plus lent en médiane (moyenne appariée -2,31 % sur 10 prompts) ; températures non strictement comparables malgré l'alternance A/B/B/A.

## 2. Classificateur OPPOLL=2 officiel v0.5.16.1

Porté depuis `IPADS-SAI/Mobiinfer-Android` tag `v0.5.16.1` :
- `ggml_hexagon_oppoll_decode_from_hints(oppoll_hint, bw_hint)` dans `ggml-hexagon-oppoll.h` ;
- appel dans `ggml-hexagon.cpp` (`graph_compute`) ;
- test officiel `test-oppoll-hint.cpp` repris : **all checks passed** (Qwen4 mixed-row decode -> spin, prefill 64 rows -> block, pure-3D fallback).

Commit moteur : https://github.com/gat45/Mobiinfer-Fix/commit/7f567c4c930b652fa1019d511107280ae1a23930

Mesure après port (une passe, même protocole) :

| Mode | Médiane validée | Cœurs CPU | CPU s | Mur s | Temp |
|---:|---:|---:|---:|---:|---|
| 1 poll | 14,262 | 0,925 | 90,20 | 97,53 | 56,6 → 72,5 °C |
| 2 auto | 13,919 | 0,841 | 82,38 | 97,90 | 63,6 → 74,0 °C |

Hashes identiques. Le classificateur officiel ne supprime pas l'écart de débit du mode 2 sur cette passe ; il corrige la classification des graphes mixtes sans gain mesuré ici.

## 2bis. Simpleperf réel OPPOLL=1 vs OPPOLL=2

APK `I:\temps\app-debug-hx86-oppoll2.apk`, Simpleperf `-p :qwen --call-graph fp -f 500 --duration 18`, 4 prompts × 32 jetons, stacks repliées via `stackcollapse.py` + symfs APK.

| Fonction feuille | OPPOLL=1 | OPPOLL=2 | Écart |
|---|---:|---:|---:|
| `flush_pending` | 28,76 % | 22,16 % | −6,60 pts |
| `dspqueue_read_noblock` | 16,26 % | 9,98 % | −6,28 pts |
| `synchronize_checked` | 9,02 % | 8,51 % | −0,51 pt |
| Somme des 3 | **54,04 %** | **40,65 %** | **−13,39 pts** |
| CPU qwen fenêtre | 11,49 s | 11,01 s | −4,2 % |
| Mur fenêtre | 13,26 s | 13,45 s | +1,4 % |

Les 3 fonctions d’attente confirmées par HX83 baissent bien en mode auto (−13,4 points de cycles échantillonnés), sans gain de temps mural sur cette courte fenêtre. Résumé : `tools/hx86/simpleperf_oppoll_summary.json`.

## 3. Différences watchdog / OPPOLL official vs fork

- Fork : `ggml_hexagon_wait_state` (escalade 50 ms, timeout 30 s, stride 4096) + `ggml_hexagon_is_fatal_fastrpc_err` + poll loop dans `flush_pending`.
- Officiel : ajoute `ggml_hexagon_session_handshake_ready` et `ggml_hexagon_run_event_sync_wait` (sync événementiel borné, compteurs noblock/blocking/fence polls, génération de récupération) ; diff ~301 lignes dans `ggml-hexagon-wait.h`.
- TODO : porter/vérifier `event_synchronize` et le handshake virtuel avant de modifier les seuils de spin.

## 4. Expériences négatives officielles

Document amont v0.5.16.1 : `docs/mobiinfer-negative-results.md` (33 466 o) archivé dans MemLLM (voir §5). Points clés :
- O_DIRECT direct dans ION/DMA-BUF : EFAULT (bounce obligatoire) ; sub-expert split systématique : -31,5 % SM8850 ;
- prefetch MoE désactivé : -17,1 % ; mapping DSP slots forcé V81 : dérive numérique/+1,6–12 ms ;
- HVX forcé au lieu de HMX : régression ; ubatch 1536 : dépassement VTCM ; tuiles trop petites : surcoût dispatch/DMA ;
- `GGML_HEXAGON_VERBOSE=1` sur une seule bras fausse les A/B ; mesurer ΔMemAvailable/DMA-BUF, pas VmRSS seul.

## 5. TODO HX86 mise à jour

### P0
- [x] Comparer le classificateur OPPOLL officiel et le porter avec tests host.
- [ ] Mesurer A/B/B/A propre après port classificateur (refaire avec température contrôlée).
- [x] Profil Simpleperf OPPOLL=1 vs 2 : `flush_pending` 28,76→22,16 %, `dspqueue_read_noblock` 16,26→9,98 %, `synchronize_checked` 9,02→8,51 % (somme −13,39 pts).
- [ ] Vérifier/porter le watchdog événementiel officiel (`run_event_sync_wait`, handshake virtuel).
- [x] Intégrer `mobiinfer-negative-results.md` à MemLLM (référence v0.5.16.1).
- [ ] 100 cycles load/unload DMA-BUF (fd + cl_mem) sans croissance.
- [ ] Décider du défaut OPPOLL après A/B/B/A propre (ne pas casser le débit pour gagner du CPU).

### P1
- [ ] Attente adaptative fondée sur durées réelles OPBATCH (mesurer seuils spin/50 ms ; ne pas recréer OPPOLL=2).
- [ ] Corrélation Profiler V3 / FastRPC (trace dynamique réelle, pas seulement inventaire ELF).
- [ ] Envisager DFlashSpine/KV partagé pour réduire la RAM spéculative (vérifier le format et la qualité).
- [ ] Vérifier fences GPU/NPU et accès simultanés DMA-BUF (contrat acquire/release OpenCL).

### P2
- [ ] Déport GPU des opérations indépendantes (préparation tensorielle, repacking, experts résidents) sans duplication poids/KV ; mesurer DDR/thermique/transferts.
- [ ] Mesurer la réserve de bande passante DDR GPU/NPU.
- [ ] Prédiction de placement tensoriel.

## 6. Artefacts

- A/B/B/A OPPOLL : `tools/hx86/oppoll_abba_summary.json`
- Simpleperf OPPOLL 1 vs 2 : `tools/hx86/simpleperf_oppoll_summary.json`
- Classificateur HX86 : `tools/hx86/oppoll2_classifier_summary.json`
- QAIRT ELF : `profiler-v3` branche `codex/hx85-qairt-elf-20270102` commit `b110da7156997bfbf61e1aee21a47922f2354ae9`
- Mémoire expériences négatives : MemLLM branche `codex/hx85-qairt-20270102` (mise à jour HX86).
