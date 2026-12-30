# HX47 cooperative routed-expert experiment

This is an opt-in experiment for the Qwen4 Q4_0 tiled layout. The default configuration does not enable the new graph path. Keep the environment fixed until process teardown. Build the existing Android HX45/HX47 variant with both HX45_ENABLED and HX47_ENABLED, OpenCL and the v81 DSP libraries. Host tests do not certify an Android build.

## Run matrix

Use a fresh :qwen process for each arm. Set HEXORA_OPENCL=1 and HEXORA_HX45=mix62 for the existing runtime restrictions in every arm. Unset HEXORA_CPU_MOE and HEXORA_NO_DRAFT. Set HEXORA_HX47_BENCH to one of the values below **before native initialization**. Verify that the Android launcher actually forwards it. A missing or unrecognized value can run the older layer-0 path, so check HX47P coverage. Use the same model, DFlash2 Q4_0 draft, seed, prompt, context, verify settings, effective cache and temperature band throughout. Use the existing restricted slot-map layout with lookahead, shared decode and prefetch off. Never overwrite saved configurations.

| Arm | HX47P id | Routed expert arithmetic |
|---|---:|---|
| htp | 1 | Original eight HTP ranks with instrumented boundaries |
| gpu | 2 | Four OpenCL pairs, zero routed HTP matrix multiplies |
| serial | 3 | HTP ranks 0–5, deferred GPU ranks 6–7 started at collect |
| parallel | 4 | GPU ranks 6–7 dispatched asynchronously before HTP ranks 0–5, joined at collect |
| oracle | 5 | Compare all eight HTP and GPU ranks on identical inputs and return the HTP reference |

The serial and parallel arms request only six HTP slots as in 7d00bb19. The htp, gpu and oracle arms request eight. GPU-only still incurs HTP slot preparation, plus the separate GPU slab reads. Attention, the shared expert, sampling and the draft are outside the partition. Only eligible one- and two-row target batches are covered. Other graph routes can bypass HX47. Verify actual HTP dispatch with the Hexagon profiler, as GGML placement is not proven by a graph name. A single GPU slab is reused. Set HEXORA_HX47_CACHE=multi to retain entries between layer visits or single to clear on layer change. These controls use the same per-layer file descriptors and slab capacity.

Use real POST /qwen/complete requests. Keep separate first and repeated requests. Rotate forward and reverse order across trials. Collect six valid paired repetitions for each scenario, keeping failed attempts separately. Avoid concurrent requests. Isolate log output by process and request, excluding startup and prefill. Record target batch widths independently at target process_ubatch submission. Check accepted tokens after rollback, with the same deterministic input and generation limit. Capture Hexagon profiling and synchronized device traces separately from timing-only runs. The request boundary must include a real DFlash2 verification batch of width two. Do not equate server readiness or graph construction with execution.

## Reading the profiler

HX47P window_us spans host launch to collect entry. wait_us includes joining the worker. gpu_us is elapsed worker time including I/O and transfers. kernel_ns sums OpenCL command start-to-end durations for gate/up and down via profiling events. bytes counts GPU slab reads. submit_offset_us and finish_offset_us use the host launch clock. The GPU clock is independent. These counters alone cannot prove simultaneous silicon activity. Confirm overlapping HTP and GPU execution on a common hardware timeline. Compare parallel to serial first, then to the faster single accelerator. Keep the uninstrumented HTP production control separate.

HX47O reports bitwise unequal float counts, max absolute error and relative L2 before routing weights for each layer and row. It preserves the HTP reference trajectory. This checks routed rank values, not the final logits of each mixed execution. A strict validation additionally requires identical router IDs, weights, output logits and accepted token IDs in a fixed-prefix replay for every arm. Check cancellation after launch, rollback with no accepted draft tokens, partial and full acceptance, then a second request in the same process. Do not enable a production path on any discrepancy.

## Compare

Run python3 tools/hx47_compare.py /path/to/runs.json. The file is a JSON array of paired trials. Each trial is an object keyed by htp, gpu, serial, parallel and oracle. Each value has this shape (illustrative, not measured).

```json
{"case":"P2-cold-fixed-seed","tokens":[101,102,103],"ok":true,"dflash2":true,"target_rows":[1,2],"decode_us":120000,"log":"trial1/parallel.log"}
```

Use one log relative to the manifest per arm. Supply validated output IDs including the first token. decode_us covers N−1 subsequent native decode intervals, excluding TTFT. target_rows lists every eligible target batch in order from independent telemetry. A wrong arm, empty GPU counters, inconsistent token IDs, missing layer, duplicate marker or missing oracle row invalidates the run. Exit 2 indicates a non-bitwise routed oracle result. The script does not infer a precision tolerance. Inspect the error metrics even if text looks correct. Compare cold and repeat scenarios in separate files.

## Host regression checks

```sh
g++ -std=c++17 -pthread -O2 -Isrc tests/test-hx47-coop.cpp -o /tmp/test-hx47-coop
/tmp/test-hx47-coop
python3 tests/test_hx47_compare.py
```

The C++ tests use synthetic activations and rank tags, without a GPU or DSP. They check rank order, shared experts, cancellation and future reuse. The Python fixtures check the comparison contract. No phone performance numbers are included.

## Persistent cache experiment

This branch builds on CPU fork 7d00bb19 and incorporates the 026ab8a2 cooperative benchmark. Use a fresh process for each arm and cache mode. With the opt-in multi setting, one immutable model owns up to 40 open files. The cache uses the layer and physical position plus checks on indexed CRC and file generation. A different file, modified manifest or failed DMA transfer invalidates the run. Restart to replace a model. Cached weights live in memory only. Neither activation values nor routing decisions are cached. Draft rollback may leave unused weights resident. Log actual accepted tokens separately.

HX47_CACHE_SLOTS is a build definition for all relevant translation units. Default 32 (54 MiB). 80 and 160 require 135 and 270 MiB. Keep the same build for each paired trial. The scan-resistant policy leaves up to 16 entries for streaming, promotes reuse across epochs and periodically admits a miss to the protected set. It pins both hits before assigning victims. HX47P includes cache (0/1), slots, hits, cross (hits from another epoch), evictions and bytes. bytes counts GPU pread payload, independent of OS page-cache residency. It does not measure total UFS traffic.

Run python3 tools/hx47_cache_compare.py single/runs.json multi/runs.json with the two paired manifests described above. Keep the order of cases the same in both manifests even when alternating execution order. Each trial requires identical validated token IDs and matching target batch widths between cache variants. Cross-check the external Hexagon profiler for HTP placement, real overlap, thermal state and end-to-end effects. A numerical discrepancy in the routed GPU-vs-HTP oracle returns status 2. Treat that as a failed strict comparison. No phone run is included.

## Reproduce the host cache results

```sh
for slots in 2 32 80 160; do
  g++ -O2 -std=c++17 -Isrc -DHX47_CACHE_SLOTS=$slots tests/test-hx47-cache.cpp -o /tmp/test-hx47-cache && /tmp/test-hx47-cache
done
g++ -O2 -std=c++17 -Isrc tests/test-hx47-records.cpp -o /tmp/test-hx47-records && /tmp/test-hx47-records
```

64 synthetic epochs, 40 layers, 2 rows, 2 GPU ranks per row. Reduction in requested record reads versus resetting per layer:

|Slots|Repeated disjoint pairs|Random adjacent pairs|Repeated pairs sharing a rank|
|---:|---:|---:|---:|
|2|0%|0%|0%|
|32|7.17%|0.08%|10.68%|
|80|37.54%|0.54%|51.21%|
|160|98.44%|1.46%|98.44%|

Separate host I/O test with 40 sparse files, 3 epochs and 32 slots: 480 reads in single mode, 456 in multi mode. All 960 bytewise record checks passed. These are synthetic data, not measured Qwen4 throughput.
