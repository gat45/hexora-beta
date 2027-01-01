# 134 ? HX65 : configuration effective, co?t lecture/copie, m?moire, HX66 shadow CPU

Date : 2027-01-01. APK fork HX65 (`app-debug-hx65-test.apk`), K3/0,70/W76.

## 1. Configuration r?ellement effective (logcat d?marrage complet, sans filtre -T)

```
MoE runtime: expert configuration: cache=76 prefetch=8 io_threads=8 dynamic_window=1
  baseless=0 chunk_paging=1
[moe-cfg] decode_window=set, window_max_rows=4, io_threads=8, lookahead=1(d=8,h=2),
  ownership_group=1, prefill_prefetch=1, chunk_paging=1
O_DIRECT: on (aligned probe ok; read into 4 KiB aligned scratch then memcpy to slot)
O_DIRECT direct-to-target: off (errno=14 Bad address, e.g. VM_PFNMAP/ION);
  using aligned scratch bounce
```
- `LLAMA_MOE_IO_THREADS` et `LLAMA_MOE_LOOKAHEAD_PREFETCH` sont r??crits par l'app
  (`env.set_int/set_bool`) : les surcharges via `debug_env` seules sont ignor?es.
  HX65-A exige `runtime.json {"prefetch": 0}` (avec effet secondaire sur la fen?tre/plan).
- Le mode lecture r?el est **scratch align? + memcpy**, pas z?ro-copie directe.

## 2. D?composition lecture / copie / synchronisation / calcul (session 10 prompts base)

Parse de `q4io-round` (728 rounds) et `decode-split-summary` :
| Poste | Mesure cumul?e | Part (base pr?dite 89,05 s) |
|---|---:|---:|
| `q4io` wall rounds | 84,26 s | 94,6 % |
| latence lecture max/round (`sum_max_read_ns`) | 34,28 s | 38,5 % |
| latence copie max/round (`sum_max_copy_ns`) | 2,49 s | 2,8 % |
| `wait_b` expos? | 29,86 s | 33,5 % |
| `io` cumul? | 36,62 s | 41,1 % |
| `hidden` (recouvert) | 6,81 s | 7,7 % |
| `copy_bytes` / `bytes` | 213,33 Go / 106,67 Go (2?) | 100 % copie |
| appels syst?me | 157 154 (premiers 8 Go : 130 560 appels) | ? |
- La lecture UFS domine (`~34 s` de latence critique), la copie CPU ne p?se que ~2,5 s
  (~3 %), la synchronisation HX64 `sync_us` ?tait < 1 ms/requ?te, le draft ~3?6 % et le
  sampling ~1?2 %. Supprimer le memcpy ne rendrait donc qu?au mieux ~3 %, il faut
  surtout r?duire/recouvrir l?attente de lecture.
- `copy_bytes = 2 ? bytes` confirme le double passage bounce (scratch puis copie slot).

## 3. M?moire r?elle (budget 10 000 MB, pendant l?ex?cution fork HX65)

- Processus `:qwen` (pid 30828) : PSS 289 809 kB (~283 Mio), RSS 102 328 kB, SwapPss
  262 768 kB, VmHWM 682 836 kB.
- Syst?me (logcat/dumpsys apr?s une g?n?ration) : Total RAM 15 475 012 kB,
  Free RAM 1 704 539 kB, Used RAM 14 370 377 kB, Lost RAM 1 683 093 kB,
  **DMA-BUF 8 761 768 kB (8,58 Gio mapped)**.
- Estimation moteur : DMA-BUF 8,76 Go + PSS processus 0,29 Go = **~9,05 Go** sous le
  plafond 10 Go ; marge ~0,95 Go mais `MemAvailable` descend ? ~1,7 Go. Toute
  augmentation m?moire (fen?tre, buffer, cache) est donc exclue sans r?duction ailleurs.

## 4. HX66-A shadow CPU : pr?diction de la dur?e d??tape

Mod?le lin?aire ombre `T_ms = c0 + c1*tok + c2*miss` appris sur les 707 ?tapes
v?rifi?es de la session base (logcat `moe-ssd`, span=1) :
- ajustement global : `T ? 70,86 + 4,10*tok + 0,96*miss`, RMSE **7,13 ms**,
  MAE **4,47 ms**, P95 |erreur| **13,6 ms**, P99 29,9 ms ;
- validation holdout (moiti? temporelle) : `71,12 + 3,85*tok + 0,98*miss`,
  RMSE **6,3 ms**, MAE **4,29 ms**, P95 **11,3 ms** ;
- distribution r?elle : m?diane 116,6 ms, P95 182,9 ms, max 381,5 ms.

Le pr?dicteur d?ombre explique donc la dur?e d??tape ? ~5 % pr?s en moyenne sans
modifier l?inf?rence : c?est une base saine pour HX66 (CPU d?abord, puis test GPU
seulement si son co?t total reste inf?rieur au gain).

## 5. Conclusion

- HX65 reste d?sactiv? par d?faut : aucun gain d?montr?, r?gression ?1,4 % en mode
  combin?, variantes isol?es dans le bruit / d?rive.
- Priorit?s confirm?es : (1) configuration effective contr?l?e, (2) r?duire/recouvrir les
  ~34 s de lecture UFS sans d?passer ~9 Go DMA-BUF, (3) pr?diction d?ombre CPU valid?e,
  (4) z?ro-copie directe bloqu?e par EFAULT RPCMEM/ION, (5) Blood v2 et oracle num?rique
  restent ? finaliser.
