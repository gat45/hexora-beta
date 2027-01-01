# 148 ? HX77 : int?gration audit yydhYYDH, TODOs P0/P1/P2 et ?tat r?el

Date : 2027-01-02. Branche `codex/hx65-integration-20270101`. Issue priv?e source :
https://github.com/gat45/hexora/issues/17

## 1. Inventaire r?concili?

- Arbre `v0.5.15 -> v0.5.16.1` : **368 entr?es de diff** (283 M, 84 A, 1 R), soit
  369 chemins blob (85 ajout?s, 283 modifi?s, 1 supprim?) ; p?rim?tre moteur+Android
  local : 264 fichiers. Les deux chiffres sont compatibles selon le p?rim?tre.
- Comparaison HX65 vs fork Android yydhYYDH : 4 546 vs 4 497 blobs, 4 452 identiques,
  45 diff?rents, 0 exclusif au fork yydhYYDH, 49 propres ? HX65. Les chemins identiques
  ne prouvent pas l?activation runtime.
- Le fork HX65 poss?de d?j? `adaptive-prefetch.h`, `reclaim-policy.h`, `live-union.h`
  (versions anciennes) ; ne pas les r?introduire ? l?aveugle.

## 2. ?tat des actions natives

| Axe | R?sultat / statut |
|---|---|
| HX77-B adaptive prefetch | Header officiel port? (commit moteur `93634b1c`), APK compil?, **14,40 tok/s** vs R00 13,88 sur une passe unique (+3,7 %) ; A/B/B/A et identit? tokens ? refaire |
| HX77-Y01 I/O adaptatif | Fork force `enabled=false` (HX54) ; `spec_io_adaptive=1` test? : **13,77 tok/s** (aucun gain isol? K3/0,70) ; reste K1/K2/K3, OFF/auto/IO, largeur effective et rollbacks |
| Prompt 9 officiel | **16,66 tok/s** en processus frais ; m?diane officielle 10 prompts ? **15,12** (+8,9 % vs fork 13,88) ; config effective officielle non logu?e |
| HX77-C/D/E/F | SPEC_DEPTH/PRUNE, live-union index?e, reclaim/PF delta : ? porter et tester isol?ment |
| HX77-Y03 HTP lowering | `htp-lower.cpp/.h` absents de HX65 et de l?amont 0.5.16.1 ; trouv?s chez yydhYYDH/llama.cpp (`5d658872`). P1 apr?s oracle 40 couches ; changement num?rique non neutre |
| HX77-Y05 PowerServe | R?utilisation des buffers de largeur max ; prototype ar?ne K1/K2/K3 ? faire sans duplication KV/expert |
| HX77-Y09 QNN TopK | D?faut de contrat `outputs.size()==1` puis `outputs[1]` : **ne pas importer en l??tat** |
| HX77-Y11 CLI validator | 14/14 tests h?te PASS ; ? int?grer au harnais sans dupliquer `hx64_campaign` |
| HX77-Y12 isolation campagnes | Verrou exclusif/lease propri?taire et t?l?m?trie hors ?chantillons perf ? ajouter |
| HX77-Y04 HAP retention | Neutralis? SDK 6.6 `AEE_EBADPARM` ; probe seulement, ne pas porter comme gain |
| HX77-Y07/Y08 QNN DCVS/mappings | ? comparer aux m?canismes Hexora existants (`thermal_gate.sh`, `dsp_deadline.h`, `RpcmemAllocator`) |
| HX77-Y10 QNN/MNN | Piste s?par?e, aucun gain Q4_K d?duit |

## 3. TODOs prioritaires mis ? jour

### P0
- [ ] Refaire HX77-B en A/B/B/A 10 prompts ? r?p?titions, avec hash des tokens et
  oracle 40 couches s?par? ; mesurer wait_b, bytes pr?lect?s et flips 0?4.
- [ ] Tester Y01 implicite/explicite ? K1/K2/K3 et p_min fixe, en pr?servant l?unique
  autorit? du plan K et le garde verify_rows/DDTree HX65.
- [ ] Chercher la cause r?elle de l?arr?t R10 (76/16) et du prompt 9 officiel :
  logcat LMKD/tombstone/OOM/erreur HTP ; reproduire prompt 9 officiel en session.
- [ ] Loguer la configuration effective de l?APK officielle et s?curiser la cl? SHA/ABI.
- [ ] Porter SPEC_DEPTH/SPEC_PRUNE (prune OFF par d?faut) avec tests K0/K1/K2/K3,
  rollback, tokens et tenseurs.
- [ ] Int?grer les crit?res du validateur CLI (14 tests) au harnais sans dupliquer
  `hx64_campaign.py` ; ?checs moteur, sortie partielle, timings incomplets/dupliqu?s.
- [ ] Corriger le double comptage `copy_bytes` et distinguer octets logiques / blocs UFS.
- [ ] V?rifier DMA64 runtime v81, FastRPC/IOVA et attribution DMA-BUF (HX68/HX71).

### P1
- [ ] Live-union index?e + `visit_backed_window_slots` ; comparer scan/index ? capacit? ?gale.
- [ ] Reclaim : bypass cooldown urgent, deadlines monotones, rollback diff?r?.
- [ ] PF_DELTA_RETAIN / PREFILL_DELTA_INTERLEAVED / WARM_PROMOTE / DSP stage2.
- [ ] HTP lowering FP32?FP16 (yydhYYDH/llama.cpp `htp-lower.cpp/.h`) : portage opt-in
  apr?s cartographie ABI/skel/kernels et oracle ; mesurer DDR/temps/r?gressions.
- [ ] Prototype ar?ne partag?e K1/K2/K3 (PowerServe) sans duplication experts/KV.
- [ ] Comparer DDTree HX65 vs arbre de probabilit?s PowerServe (co?t UFS/branche).
- [ ] HTP fusions/repack tiled, HVX/HMX/VTCM, reconstruction graphes, r?utilisation
  slots pendant DMA, r?gressions num?riques sp?culatives, contention DDR.
- [ ] Harness isolation : verrou exclusif campagne, lease, nettoyage, refus appareil occup?.

### P2
- [ ] DCVS/FastRPC latency (Y07), mappings QNN (Y08), QNN static graphs/quant (Y10).
- [ ] Ne pas importer QNNTopKV2 en l??tat (Y09).
- [ ] DSpine/DSpark s?par?ment, GPU seulement si gain net > transfert/sync/DDR.
- [ ] HX66 B07/B08 restent hors ligne tant qu?aucun gain physique n?est d?montr?.

## 4. ?tat appareil et artefacts

- Appareil restaur? APK officielle, `runtime.json` d?faut, `debug_env.properties` absent.
- APK exp?rimental HX77-B archiv? : `I:\temps\app-debug-hx77-adaptive.apk`.
- R?sultats : `I:\temps\hx76_matrix.json`, `I:\temps\hx77_official.json`,
  `I:\temps\hx77_official_p9.json`.
- Aucun code de production suppl?mentaire modifi? par cet audit ; sauvegardes/backups
  intouch?s.
