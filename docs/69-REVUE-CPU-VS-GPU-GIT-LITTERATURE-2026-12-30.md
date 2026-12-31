# 69 - Revue git + litterature : le CPU doit-il compenser plutot que le GPU ?

Date : 2026-12-30. Revue sans test telephone. Question : pour Qwen4 35B-A3B
sur CPH2747 (HTP v81 + CPU Oryon + Adreno 840), le complement utile a l'accelerateur
est-il le CPU plutot que le GPU ?

## 1. Reponse courte

Oui, c'est la piste la plus documentee, mais avec une condition forte : le CPU
n'aide que si son travail **retire du chemin critique** (transfert/I/O/operations
legeres/draft) au lieu d'ajouter de la contention memoire. La litterature mobile
et plusieurs depots Git vont dans ce sens :

- **PowerInfer-2** (smartphone) : prefill NPU-centrique (le CPU prepare/I/O),
  decodage CPU-centrique ; les clusters denses vont au NPU, les clusters
  epars au CPU ; jusqu'a 11,68 tok/s sur 47B en 2024 [6].
- **SplitLM** (Snapdragon X, fork llama.cpp) : prefill NPU + decodage CPU ; sur
  Qwen3.5-2B Q4_0 a 4K, CPU 55,4 tok/s vs NPU 29,0 tok/s en decodage, et le CPU
  lit directement les poids tiled du NPU sans copie [8].
- **When NPUs Are Not Always Faster** (Snapdragon 8 Gen 3, etude par etage) :
  le CPU bat le NPU en prefill jusqu'a 1,6x ; le NPU n'apporte que 1,05-1,2x en
  decodage memory-bound ; la taxe de scheduling et les fallbacks reduisent le gain
  et l'offload NPU augmente l'energie jusqu'a 51 % [7].
- **hexqwen** (Qwen4-35B-A3B sur S24/S26 Ultra) : NPU pour dense/shared, GPU
  Vulkan pour ~56 % des experts routes depuis son cache, CPU pour le reste des
  experts + recurrent + streaming flash (avec prefetch), les trois en parallele
  dans chaque couche MoE ; ~9-9,6 tok/s sur 128 jetons, 7,2 tok/s en CPU+NPU seul
  sur S24 Ultra [9]. Donc CPU et GPU peuvent etre utiles, mais seulement avec un
  gros travail utile et un cache/mapping coherent.

## 2. Ce que disent les depots Git MoE generiques (CPU-GPU)

- **llama.cpp `--n-cpu-moe N` / `--cpu-moe`** (PR #15077, fusionne le 4 aout 2025) :
  garde les poids MoE des N premieres couches en RAM CPU via tensor overrides ;
  les experts sont executes par le CPU, l'attention/KV restent sur GPU [5].
  C'est le mecanisme standard pour un MoE qui depasse la VRAM ; le debit est
  borne par la bande passante RAM et le placement doit etre mesure, pas suppose.
- **KTransformers** (SOSP'25) : experts routes executes par le CPU avec noyaux
  AMX dedies, experts partages/attention sur GPU, ordonnancement asynchrone et
  overlap ; le CPU est le complement naturel du GPU pour les experts [4].
  Limite pour un telephone : AMX est un atout Intel absent des Oryon ARM.
- **HybriMoE** (DAC'25) : ordonnancement dynamique CPU-GPU par couche, prefetch
  inter-couches et cache score-aware ; 1,33x prefill et 1,70x decode face a
  kTransformers [2]. Le point cle est le **dynamic scheduling** : les experts
  actives varient, un partage statique est sous-optimal.
- **Apto** (2026) : scheduling dynamique CPU-GPU sur PC partages ; les deux
  executeurs prennent les experts par les deux bouts d'une deque et s'adaptent a
  la contention reelle. En UMA (memoire partagee), Apto n'active le CPU que
  lorsque le GPU stagne, car "concurrent CPU execution introduces competition
  for shared memory bandwidth, degrading inference performance compared with
  GPU-only execution" [3]. C'est exactement le risque de notre Snapdragon UMA.

## 3. Ce que disent les depots Git MobiInfer (notre cible)

- **README officiel MobiInfer-Android** : ordre de repli HTP -> Vulkan -> CPU
  (pas de co-execution CPU+HTP des experts par defaut). Sur Qwen3.5-35B-A3B
  standard GGUF en fallback CPU (16 Go), prefill 3,9 tok/s et decodage
  0,68-1,51 tok/s, contre 29,8 tok/s sur HTP tiled ; Qwen3-VL-4B Q4_K_M CPU
  8,41 tok/s vs NPU 22,57 tok/s. Le CPU seul n'est donc pas competitif pour le
  MoE 35B ; le CPU est un complement (operations non-experts, I/O, taches
  auxiliaires) et un fallback [1].
- **Docs locales 64** : sur Qwen3.5-9B dense, tout partage HTP->GPU ou GPU->HTP
  degrade (-26 a -60 %) ; sur MoE tres sparse Marco-Nano 8B (256 experts top-8),
  GPUOpenCL -> HTP0 en mega-graphe GPU-first a donne +40 % (42,09 vs 29,93 tok/s)
  car le HTP avait un cout fixe par op (ARGSORT ~215 us) ; HX47 mix62 sur Qwen4
  Q4_0 est a -8,3 % car il ne couvre que 0,625 % du MoE et ajoute des syncs [12].
  Conclusion locale : le GPU peut aider sur un **gros graphe contigu utile**, pas
  sur 2 experts d'une couche ; le CPU est un autre levier, pas encore exploite
  pour les experts dans notre fork.
- **Gitlog MobiInfer** : commits recents sur Omni utilisent explicitement le CPU
  pour recouvrir/fallback (ex. `cce51c83` overlap CPU HiFT avec Vulkan/HTP,
  `e249146d` fallback CPU slow-GPU), et le code JNI a 4 threads CPU + taches
  helper. Ce sont des taches non-MoE, pas une co-execution d'experts.

## 4. Pourquoi le CPU semble plus naturel que le GPU sur notre harnais

- Mesures docs/68 : une charge CPU 4 threads coute seulement -1 % a froid et
  -5,4 % a chaud au HTP ; une charge Vulkan Q4_0 coute -11,9 / -13,6 %, et une
  charge memoire 512 Mio -23,2 / -25,9 %. Les coeurs CPU ont donc du mou tant
  qu'ils ne saturent pas la DDR.
- Mais un expert Q4_0 CPU doit lire les poids en LPDDR : le test memoire montre
  que la contention bande passante est le vrai danger. La litterature UMA (Apto)
  dit la meme chose : CPU seulement quand la voie HTP/GPU stagne, avec poids
  partages/in-place pour eviter les copies (cf. SplitLM qui decode depuis les
  tuiles NPU).
- SplitLM montre aussi que le CPU peut etre meilleur en **decode** (lecture
  memoire) et le NPU en **prefill** (matmul dense) ; PowerInfer-2 fait
  NPU-prefill + CPU-decode. C'est une piste plus directe que le GPU pour Qwen4
  Q4_0 si le CPU arrive a lire les tuiles HTP ou les poids en cache sans copie.
- Dovetail (speculative CPU/GPU) : le gain n'existe que si `T_SD < T_offload` et
  si les deux devices sont relativement equilibres ; sur PC, le draft est mis sur
  GPU et la verification cible sur CPU [11]. Sur CPH2747, HTP est ~20-30x plus
  rapide que le CPU sur le modele complet (fallback CPU 0,68-1,51 tok/s vs HTP
  29,8), donc mettre la verification cible sur CPU n'est pas viable tel quel ;
  en revanche un partage du draft/non-experts ou un petit sous-ensemble
  d'experts CPU reste a chronometrer.

## 5. Ce qu'il faut mesurer avant de coder un mix CPU

1. Microbenchmark par expert Q4_0 (gate/up/down, rows 1..6) : temps CPU (1/2/4/8
   threads) vs HTP, avec et sans acces memoire ; debit GB/s utile.
2. Part exacte du CPU aujourd'hui dans le pas de decodage : ops non-experts,
   GDN/attention/router/draft, I/O ; cf. budget docs/68 (77,3 ms/pas a chaud,
   dont ~18,4 ms d'attente expert).
3. Test de co-execution **utile** CPU+HTP : déplacer 1 puis 2 experts de quelques
   couches vers CPU (pas 4 threads de spin), en lisant les poids deja en RAM/cache
   ou les tuiles HTP in-place ; mesurer pas, DDR, temperature, miss/attente, et
   comparer a HTP seul.
4. Test phase : NPU prefill + CPU decode sur Qwen4 (comme SplitLM/PowerInfer-2),
   et CPU pour ops legeres (RMSNorm, elementwise, top-k) pour economiser la taxe
   de scheduling HTP (cf. etude NPU stage-level [7]).
5. Test draft/DFlash2 : mesurer le temps du draft sur HTP vs CPU et le cout de
   transfert ; ne deplacer que si le chemin critique diminue.

## References

[1]: https://raw.githubusercontent.com/IPADS-SAI/Mobiinfer-Android/main/README_EN.md "MobiInfer-Android README_EN"
[2]: https://arxiv.org/html/2504.05897 "HybriMoE: Hybrid CPU-GPU Scheduling and Cache Management for Efficient MoE Inference"
[3]: https://arxiv.org/html/2611.01859v1 "Apto: Self-Adaptive CPU-GPU Hybrid MoE Inference on Shared PCs"
[4]: https://madsys.cs.tsinghua.edu.cn/publication/ktransformers-unleashing-the-full-potential-of-cpu/gpu-hybrid-inference-for-moe-models/SOSP25-chen.pdf "KTransformers: Unleashing the Full Potential of CPU/GPU Hybrid Inference for MoE Models"
[5]: https://github.com/ggml-org/llama.cpp/pull/15077 "llama.cpp PR 15077: add --n-cpu-moe option"
[6]: https://arxiv.org/abs/2406.06282 "PowerInfer-2: Fast Large Language Model Inference on a Smartphone"
[7]: https://arxiv.org/abs/2605.27435 "When NPUs Are Not Always Faster: A Stage-Level Analysis of Mobile LLM Inference"
[8]: https://raw.githubusercontent.com/dastin359/SplitLM/main/README.md "SplitLM: NPU prefill + CPU decode with custom kernels on Snapdragon X SoC"
[9]: https://raw.githubusercontent.com/MrOplus/hexqwen/main/README.md "hexqwen: Qwen4-35B-A3B on Snapdragon with CPU + NPU + GPU"
[10]: https://arxiv.org/html/2611.33981 "MixMoMo: Accelerating Extra-Large MoE Inference with Mixed-Precision GPU-NPU Execution on Mobile Devices"
[11]: https://arxiv.org/abs/2412.18934 "Dovetail: A CPU/GPU Heterogeneous Speculative Decoding for LLM inference"
[12]: docs/64-QUAND-GPU-AIDE-QWEN4-2026-12-30.md "Docs locales 64 : quand le GPU aide Qwen4"
