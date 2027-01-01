# 124 — GPU Adreno comme aide au NPU quand le HTP chauffe (2027-01-01)

Périmètre : recherche externe + nos mesures, aucun essai appareil, aucun fichier du fork modifié.

## 1. Réponse courte

Aujourd'hui, **le GPU Adreno ne peut pas remplacer le NPU quand il chauffe** sur notre Qwen4 :

- En débit, notre chemin GPU HX59 (QF32) est à **3,47 tok/s** contre **8,68 tok/s** pour HTP.
- Même si le HTP tombe à la moitié de sa vitesse sous throttling dur (~4,3 tok/s), il reste
  plus rapide que notre GPU.
- Le throttling thermique est **partagé par le SoC** : chauffer le GPU réchauffe aussi le board.
- Le GPU est lui-même bridé à 578 MHz en throttling doux (soft throttle).

Le GPU ne devient utile que dans un autre rôle : **travail asynchrone par gros morceaux**
(mega-graphe) ou **prefill**, pas en remplacement d'un petit split par pas.

## 2. Ce que disent les mesures externes (même SoC : OnePlus 15 / SM8850)

Source principale : https://experimentalmachines.org/experiments/prefill-decode

| État | CPU | GPU | NPU |
|---|---|---|---|
| Doux (dès 1–7 min de charge) | plafond ~moitié ; décodage ~−21 % | plafond 578 MHz ; prefill ~moitié | **aucun plafond vu** ; répétabilité ~1 % |
| Dur (capteur board ≥ 78 °C) | 6 cœurs sur 8 coupés ; décodage quasi bloqué (pas bloquant mais très lent) | reste ~578 MHz ; pas de ralentissement en plus | décodage **×0,5 à ×0,67**, ne s'arrête pas |
| Sortie | ~10 min après arrêt | plafond GPU disparu vers 8 min | redescend sous 70 °C |

- En dur, le NPU reste le meilleur chemin : Qwen3-4B NPU ~15,35 tok/s non bridé, ~7,7 à
  10,2 tok/s bridé ; GPU ~6,3 tok/s, CPU ~15 tok/s mais s'effondre en dur.
- Le réchauffement est commun : le capteur board chauffe quel que soit le moteur actif.

Source : https://github.com/ExperimentalMachines/openweights/blob/main/docs/research/snapdragon-pd-matrix.md
- GPU jamais le décodage le plus rapide (8 modèles sur 10) ; prefill NPU 5,1 à 15,9× le GPU.
- NPU toujours choisi pour le prefill.

Source : https://github.com/ggml-org/llama.cpp/discussions/28043 (OnePlus 15 CPH2747)
- GPU OpenCL ~6,5 tok/s sur Qwen3.5-9B ; HTP0 froid 8,90 ; HTP0 chaud 8,22–8,37 ;
  split HTP-front 8,14–8,58 ; défaut 7,02.
- GPU ≈ 68–70 °C, DDR ≈ 72 °C, utilisation GPU ≈ 93 % : les comparaisons ne sont pas
  propres thermiquement.

Source : https://raw.githubusercontent.com/ggml-org/llama.cpp/master/docs/backend/OPENCL.md
- Le décodage Adreno est limité par la bande passante mémoire ; le décodage spéculatif
  (poids lus une fois pour plusieurs jetons) est le levier recommandé.
- Mention de « incorrect MoE results » et quirk `GGML_OPENCL_ADRENO_E17_QUIRKS=1` selon pilote.

Source : https://github.com/Zefan-Cai/LastKV — pas lié au GPU ; gain KV uniquement avec poids
adaptés, inapplicable à notre GGUF actuel.

Source : https://github.com/ExperimentalMachines/execuserve/blob/main/docs/results/2026-10-06-npu.md
- Décodage NPU ~24,8 tok/s contre GPU Vulkan ~42 tok/s sur un modèle 1,7B environ, mais ce
  n'est pas le même SoC ni le même runtime ; à ne pas transposer au Qwen4.

## 3. Ce que disent nos mesures

Dans `hexora-hx59b` :

- `docs/64` : `mix62` (2 experts GPU / 6 HTP, couche 0) = **−8,3 %** de débit ; couverture
  maximale 0,625 % du travail MoE. Dense Qwen3.5-9B : GPU −26 à −60 %.
- `docs/118` : DFlash2 sur GPUOpenCL = tokens identiques mais **−17 à −28 %** de débit ;
  +~40 ms/pas de surcoût OpenCL.
- `docs/100/119` : HX59 résident = **−30,9 %** (5,76 vs 8,33 tok/s), non bit-exact.
- `docs/119` : seule vraie fenêtre d'inactivité HTP = attente I/O à froid
  (758–817 ms/requête ; 55–103 ms à chaud, ~2 ms/pas). Le surcoût OpenCL (~40–80 ms/pas)
  dépasse cette fenêtre à chaud.
- `docs/123` : QF32 n'améliore que 1 split sur 88 ; `unequal` reste 169 188 ; débit −60 %.
- `tools/thermal_governor.py` : l'historique `htp-npu-runtime` commutait GPU↔NPU à 60 °C
  (hystérésis 50 °C). Notre politique actuelle interdit la migration thermique GPU↔NPU
  (`allow_backend_switch=False` dès SEVERE et CRITICAL). Seuils Android : NONE → LIGHT →
  MODERATE → SEVERE → CRITICAL → EMERGENCY → SHUTDOWN.

## 4. Conditions où le GPU pourrait aider plus tard

1. **Gros graphe GPU-first** (type MixMoMo, arXiv:2611.33981, même OnePlus 15) : plusieurs
   étages/couches fusionnés, allocation par groupes de précision, dispatch asynchrone
   GPU+NPU. Gain rapporté 3,49× vs Q4_0 uniforme, mais c'est un runtime de plusieurs milliers
   de lignes et la précision mixte n'est pas notre gate strict.
2. **Prefill** : le GPU Adreno peut soulager le HTP sur un long prompt ; à mesurer avec un
   kernel GEMM Q4_0 tuilé (absent aujourd'hui).
3. **Recouvrement de l'attente UFS** : GPU calcule des experts déjà résidents pendant que
   HTP attend les lectures UFS, sans join par opération.
4. **Throttling dur** : si on veut malgré tout une soupape, il faudrait :
   - détecter le throttling (zones thermiques `nsphvx-*`, `nsphmx-*`, `cdsp`, board XO) ;
   - basculer seulement si le débit GPU mesuré dépasse le NPU bridé (pas le cas aujourd'hui) ;
   - accepter un écart numérique ou recalculer HTP (tokens autoritaires).

## 5. Recommandation

- **Ne pas activer de migration thermique GPU↔NPU** avec HX59/HX56 actuels : le GPU est
  plus lent et non exact, et le throttling est partagé.
- Politique thermique actuelle à garder : NPU seul ; en SEVERE/CRITICAL, réduire draft/n_max,
  puis arrêter proprement à EMERGENCY. Le NPU ne s'arrête pas en dur (~0,5–0,67×).
- Prochaine mesure utile si on veut rouvrir le GPU : ventiler le surcoût OpenCL par pas
  (soumission vs kernels vs copies) et profiler le prefill Qwen4 GPU vs HTP. Sans un
  mega-graphe amortissant ~40–80 ms/pas, le GPU ne peut pas aider au bon moment.
