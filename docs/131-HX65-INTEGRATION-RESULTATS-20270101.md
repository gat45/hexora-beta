# 131 ? HX65 : int?gration r?elle, Blood v2 et mesures CPH2747 (2027-01-01)

## 1. Int?gration native (Mobiinfer-Fix `codex/hx65-integration-20270101`)

Base : `hx65-blood-ufs` (`af5ab85c`). Diff r?el :
- `src/hx65-ufs.h` : ajout `Transitions::enabled()` (utilise `table.empty()`).
- `src/llama-moe-slot-impl.h` : include `hx65-ufs.h`, membre `hx65::Transitions hx65_transitions`.
- `src/llama-moe-slot-io.cpp` : Fast path B utilise
  `hx65::splits(total, env.io_threads, native_splits, hx65::piece())` ;
  actif seulement avec `HEXORA_HX65_PIECE_KIB=128|256|512|1024` (sinon retour natif).
- `src/llama-moe-slot.cpp` : `observe(layer, graph_epoch, state.scratch_experts)` au d?but
  de `process_lookahead_predictions_core`, puis `rank(layer, graph_epoch, pred)` sur kb=0 ;
  actif seulement avec `HEXORA_HX65_TRANSITIONS=1`.
- `tests/CMakeLists.txt` : cible `test-hx65` ajout?e (`llama_test(test-hx65)`).

Compilation : `bin/libllama.so` reconstruit (17 ?tapes, OK). APK debug
`E:\temp\opencode\app-debug-hx65-test.apk` (186 986 965 o) install?e pour les essais.

## 2. Blood DFlash2 v2 (`tools/blood_oracle`)

- `main.blood` : nouveau type 11 `draft_v2` : `draft_n + replay_rows == verify_rows`,
  `accepted + rollback + replay_rows == somme(largeurs)`,
  `rollback >= somme(largeurs des ?tapes z?ro)`, `accepted >= partial_steps`,
  `replay_rows/checkpoint_restores` s?par?s. Type 2 (legacy) conserv? pour les archives.
- `replay.py` : ?met le type 11 quand `draft_accounting_version == 2`, sinon type 2.
- `README.md` : convention v2 document?e.
- `blood check` : **ok** sur `tools/blood_oracle` (copie temporaire et arbre). `blood test`
  reste bloqu? par le linker Windows (`clang-23: unable to execute ... linker`), pas par
  le code Blood ; tests Blood r?els ? refaire sous Linux/WSL.

## 3. Mesures r?elles CPH2747 (K3 / p_min 0,70 / W=76, 10 prompts ? 1, 128 j)

Profilage actif, `debug.mobiinfer.q4_io_timing=1` (n?cessaire pour `q4io-round`),
`HEXORA_DRAFT_P_MIN=0.70`.

| Mesure | Base HX64+HX65 code (d?sactiv?) | HX65 actif (`PIECE_KIB=512`, `TRANSITIONS=1`) |
|---|---:|---:|
| Somme `predicted_ms` (10 prompts) | 89 054,9 ms | 90 594,3 ms |
| M?diane native / valid?e | 13,945 / 13,835 tok/s | 13,745 / 13,640 tok/s |
| ?tapes / rounds | 728 | 728 |
| `pf_pub / pf_used / pf_wasted` | 17 893 / 9 579 / 8 288 | 17 864 / 9 574 / 8 262 |
| `pf_hit` | **53,5 %** | 53,6 % |
| `wait_b` | 29 859,7 ms (**33,5 %**) | 30 530,7 ms (33,7 %) |
| `io` | 36 622,7 ms (41,1 %) | 37 276,2 ms (41,1 %) |
| `hidden` | 6 814,5 ms (7,7 %) | 6 792,2 ms (7,5 %) |
| `wait_b` / ?tape | **41,0 ms** | 42,0 ms |
| `q4io` `direct_ok` | 59 234 | 59 827 |
| `q4io` `direct_fallback` | **0** | **0** |
| `q4io` `syscalls` / octets | 157 154 / 106,67 Go | 158 179 / 107,70 Go |
| Identit? IDs SHA-256 (10/10) | r?f?rence | **identique 10/10** |

Lecture : l'int?gration compile, s'active par variables d'environnement et **ne change pas
les tokens**. Sur cette passe unique non altern?e, le mode combin? n'apporte pas de gain
(m?diane ?1,3 %, `wait_b` +2,2 %, volume lu +1 %). Il faut une campagne altern?e A/B B/A
pour isoler `PIECE_KIB` (128/256/512/1024), `TRANSITIONS` et `io_threads` (2/4/6/8).
`direct_fallback=0` : aucune lecture align?e n'est pass?e par le fallback bufferis? ;
`direct_ok` compte les unit?s trait?es par le chemin direct (l'?tat zero-copy
`direct-to-target` doit ?tre relev? au d?marrage pour distinguer z?ro-copie r?elle et
bounce align?).

## 4. Reste ? faire

1. Campagne altern?e 10?6 pour HX65-A..I (baseline, PIECE seul, TRANSITIONS seul, readers
   2/4/6/8, O_DIRECT, double tampon) avec oracle 40 couches et oracle num?rique tenseurs.
2. Rejouer les tests Blood v2 et `test_replay.py` dans un environnement Linux/WSL o? le
   linker Blood fonctionne.
3. Relever l'?tat `O_DIRECT direct-to-target` au d?marrage et `direct_fallback` par round.
