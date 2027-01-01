# HX56 — test DFlash2 sur GPUOpenCL

Test de fumée A/B pour le build fork `Mobiinfer-Fix` (`bac00852`) compilé avec
`GGML_OPENCL=ON`. Il compare le brouillon DFlash2 sur `GPUOpenCL` et sur `HTP0` avec Qwen4
comme cible HTP. Voir `docs/118-HX56-DFLASH-GPU-TEST-20270101.md` pour le build, les pièges
(libs OpenCL vendor, skel HTP ABI 8) et les résultats.

Prérequis : APK expérimentale installée sur l'appareil, `runtime.json` avec
`draft_n_max=3` et `draft_p_min=0.70`. Le script écrit uniquement
`files/debug_env.properties` (sauvegardé puis restauré), redémarre l'application et interroge
l'API locale via `adb forward`.

```powershell
python -B -X utf8 tools\hx56\test_dflash_gpu.py `
  --adb C:\Android\adb.exe --serial 3B15BK0067A00000 `
  --out E:\temp\opencode\hx56-smoke
```

Options : `--reps 2`, `--max-tokens 96`, `--modes gpu,htp`, `--keep-mode`.
Le dossier `--out` doit être neuf ; il reçoit `results.json`, `logcat-gpu.txt` et
`logcat-htp.txt`.
