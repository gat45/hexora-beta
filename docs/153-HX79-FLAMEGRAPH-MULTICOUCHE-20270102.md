# 153 — HX79 : flame graph multicouche Hexora-Beta vs Nexus-Hexora

Date 2027-01-02. Branche dediee Hexora : `codex/hx79-multilayer-flamegraph-20270102`.
Branche dediee moteur : `codex/hx79-native-trace-20270102`.

## 1. Schema unifie

- Schema JSONL : `hexora.trace.v1`.
- Couches : `GENESIS`, `ANDROID`, `VOICE`, `NEXUS`, `BACKEND`, `MOBIINFER`, `MOE`, `CPU`, `GPU`, `NPU`, `MEMORY`, `STORAGE`.
- Phases : `cpu`, `wait`, `accel`, `io`, `alloc`.
- Horloge : `CLOCK_MONOTONIC` / `System.nanoTime()` / `process.hrtime.bigint()` en nanosecondes.
- Chaque span porte `span_id`, `parent_id`, `pid`, `tid`, `layer`, `phase`, `track`, `name`, `ts_ns`, `dur_ns`, `args`.
- Activation par marqueur `files/trace/enabled` (aucun I/O quand absent).

```text
Android/UI (HexoraTrace.kt) ─┐
Backend Node (trace.mjs)     ─┼─> *.trace.jsonl ─> tools/profile/convert.py ─> .trace.json
Moteur C++ (hx_trace.h)      ─┘                         │
                                                        ├─> flamegraph.py (SVG + folded)
Simpleperf / atrace / Perfetto / QNN ───────────────────┴─> compare.py (vs Nexus-Hexora)
```

## 2. Instrumentation ajoutee

| Couche | Source | Spans |
|---|---|---|
| ANDROID / GENESIS | `MainActivity.kt`, `OverlayService.kt`, `BridgeService.kt`, `HexoraTrace.kt` | cycle de vie, WebView pages, overlay API, requetes pont, lancement backend |
| VOICE | `BridgeService.kt` | `bridge.stt`, `bridge.tts` |
| NEXUS | `backend/src/agent.mjs`, `server.mjs` | `http`, `nexus.sseRun`, `nexus.tool`, `nexus.trimContext` |
| BACKEND | `backend/src/providers.mjs`, `store.mjs` | `provider.complete`, `provider.fetch`, `store.read/write/update` |
| MOBIINFER | `QwenEngineHost.kt`, `QwenProcessClient.kt`, `BridgeService.kt` | `engine.init/load/prepare/startLocalApi/warmup/cleanupNative`, IPC, `bridge.qwenComplete` |
| MOE | `src/llama-moe-slot*.cpp` (`hx_trace.h`) | `moe.process`, `moe.wait_managed`, `moe.install_pending`, `moe.install_packed_wave`, prefetch, prefill submit/drain |
| STORAGE | `src/llama-moe-slot-io.cpp` | `storage.read_expert`, `storage.readv_span` |
| GPU / NPU / MEMORY | `capture_wait.py` | pistes Perfetto separees (ftrace kgsl/dmabuf, sched, meminfo/vmstat) ; telemetrie `dmabuf`/`contention` existante |

## 3. Deux profils

| Profil | Script | Contenu |
|---|---|---|
| CPU | `tools/profile/capture_cpu.py` | Simpleperf (`-f 1000`, call graph fp), atrace, spans JSONL -> `hexora_cpu.trace.json` + `simpleperf_report` |
| Attente | `tools/profile/capture_wait.py` | Perfetto (`sched_switch`, `sched_blocked_reason`, freq/idle, binder, fence, kgsl, dmabuf_heap, meminfo, vmstat), spans JSONL -> `hexora_wait.trace.json` |

Outils :
- `tools/profile/convert.py` : fusion JSONL -> Chrome Trace Event Format (lisible Perfetto), pistes accel separees.
- `tools/profile/flamegraph.py` : SVG + folded stacks par phase/couche.
- `tools/profile/compare.py` : tableau Markdown/JSON par couche et par span, regressions/ameliorations p95.

## 4. Commandes

```sh
python tools/profile/convert.py --out trace.json backend.trace.jsonl android.trace.jsonl native.trace.jsonl
python tools/profile/flamegraph.py trace.json --phase cpu --svg cpu.svg --folded cpu.folded
python tools/profile/flamegraph.py trace.json --phase wait --svg wait.svg
python tools/profile/compare.py --baseline nexus.trace.json --candidate hexora.trace.json \
  --out comparison.json --md comparison.md --threshold 20
python tools/profile/capture_cpu.py --serial 3B15BK0067A00000 --duration 20 --out-dir caps/cpu
python tools/profile/capture_wait.py --serial 3B15BK0067A00000 --duration 20 --out-dir caps/wait
```

## 5. Tests hote

- `python tools/profile/test_profile.py` : schema, conversion accel, compare, flamegraph, config Perfetto/atrace.
- `node --test backend/test/trace.test.mjs` : spans backend, parent_id, no-op sans marqueur.
- Suites backend existantes inchangees (48/48 PASS observees apres instrumentation).

## 6. Verification physique CPH2747

Capture sur l'APK `I:\temps\app-debug-hx79-trace.apk` (marqueur `files/trace/enabled`, 1 warmup + 1 completion 8 jetons) :

| Couche | Spans | Source |
|---|---:|---|
| ANDROID | 27 | `android.trace.jsonl` |
| MOBIINFER | 7 | `android.trace.jsonl` |
| MOE | 1 321 | `libllama.so` (`hx_trace.h`) |
| STORAGE | 3 821 | `libllama.so` (`hx_trace.h`) |
| Total | 5 176 | `trace.json` sans avertissement |

- `flamegraph_cpu.svg` : 930 spans ; `flamegraph_wait.svg` : 425 spans.
- Captures et SVG : `I:\temps\hx79-trace-capture2\`.
- Le backend Node a ete valide en hote (`backend/test/trace.test.mjs`) ; sur l'appareil, un ancien processus backend lance au boot n'avait pas la variable `HEXORA_TRACE_DIR`, donc `backend.trace.jsonl` n'a pas ete capture lors de cet essai (le backend doit etre relance par l'APK courante).

## 7. Limites

- Les profils `capture_cpu.py` / `capture_wait.py` sont prets et testes en hote ; la capture physique CPH2747 avec Simpleperf/Perfetto reste a lancer (binaire/version systeme requis).
- Le flame graph par spans represente les durees parent/enfant, pas un echantillonnage CPU ; Simpleperf fournit les call stacks CPU natifs.
- Les libs reconstruites `libllama.so` et `libmobiinfer.so` sont dans `jniLibs/arm64-v8a` de l'arbre de travail pour l'APK ; elles doivent etre embarquees pour activer les spans natifs.
