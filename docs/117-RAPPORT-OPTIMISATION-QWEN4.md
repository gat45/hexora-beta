# Rapport d’optimisation Qwen4 — CPH2747 (OnePlus 15, Snapdragon 8 Elite Gen 5 / Hexagon v81)

Méthode : boucle *inference-optimisation* (baseline → plafond → un changement → A/B contrôlé → verdict → gel).
Matériel/moteur : Qwen4 35B-A3B Q4_0 (`qwen4-les-hexagon.gguf`), DFlash2
`Qwen4-35B-A3B-Dflash2-Q4_0.gguf`, libs officielles MobiInfer **0.5.16.1**, backend HTP v81.
Contraintes : budget mémoire modèle **≤ 10 000 Mo**, contexte **16 384** stable, pas de DFlash GPU
dans les libs officielles. Le fork expérimental a depuis été compilé et testé en banc isolé
(DFlash2 sur GPUOpenCL, plus lent que HTP : voir `docs/118`).

## 1. Résultat en tête

| Métrique | Baseline (défaut) | Maintenant | Plafond pratique estimé | Mesure |
|---|---:|---:|---:|---|
| Décodage prose 128 j (médiane) | 15,95 tok/s (15,96–15,96) | **16,61 tok/s** (runs 15,28 / 16,61 / 17,46) | ~17–18 tok/s | 3–6 runs, API 8080, 128 j, prompt fixe, redémarrage complet |
| Décodage prose traduction 128 j | — | **17,04 tok/s** (acceptation 78,7 %) | ~17–18 | 1 run, prompt fixe |
| Meilleur run observé (prose) | 16,58 | **17,46 tok/s** | ~17–18 | run unique, 128 j |
| Acceptation draft (prose) | 44–46 % | **50–61 %** | — | `draft_n_accepted / draft_n` |
| Prompt facile répétitif 128 j | ~63,7 tok/s | ~64–65 tok/s (acceptation 100 %) | — | hors distribution prose, ne pas généraliser |
| Chat agent backend (73 j) | 15,28 tok/s, TTFT ~25,8 s (prompt 3 987 j) | **15,03 tok/s, 1 102 j prompt dont 1 004 en cache, 19,1 s total** | — | SSE backend, prompt réel |
| Plafond sortie / politique | 768 j ; thermique hot 256 j / warm 512 j | **1 024 j ; hot 512 j / warm 768 j** | — | config provider + `platform.mjs` |
| Mémoire | 10 000 Mo (`cache_slots=84`, `moewindow max=84`) | 10 000 Mo inchangé | — | `/qwen/telemetry` |
| Contexte stable | 16 384 | 16 384 inchangé | — | `/v1/models` + tests live |

Le gain de débit est **modeste (~+4 à +9 %)** : le décodage en prose est borné par le **batch de
vérification HTP** de DFlash2 (≈7 jetons max par cycle avec `n_max=6`, ≈420 ms/cycle), pas par la
longueur du brouillon. Le gros gain perçu vient du **cache prompt actif** (1 004/1 102 jetons
réutilisés sur le dernier test agent) et du relèvement des plafonds de sortie/thermiques.

## 2. Plafond : pourquoi ~15–17 tok/s et pas 30+
- Source officielle `reverse-mobiinfer-0.5.15/src-0516` (v0.5.16.1) : Qwen4 MoE exige HTP0/HTP1,
  DFlash2 draft sur HTP, jamais Vulkan. Un cycle = 1 batch de vérification cible (7 lignes max
  avec `n_max=6`) + brouillon.
- Mesuré : ~420 ms/cycle en prose, acceptation ~44–55 % → **plafond ~16–18 tok/s**.
  Les 64 tok/s (« compte les nombres ») viennent d’une acceptation 100 % sur un texte
  ultra-prédictif, pas d’un réglage généralisable.
- `HEXORA_DRAFT_P_MIN` n’est **pas lu** par les libs officielles 0.5.16.1 (seuls
  `debug.mobiinfer.*` et `runtime.json` le sont) ; le runtime choisissait `p_min=0.30` auto pour
  `cache_slots=84`.
- Le TTFT agent venait surtout du prompt (3 987 j → ~25,8 s) ; avec cache prompt 1 102 j dont
  1 004 en cache, le tour complet est descendu à ~19,1 s.

## 3. Expériences (une variable à la fois, contrôles autour)

| # | Changement | Résultat | Verdict |
|---|---|---|---|
| E0 | Baseline défauts (`n_max=6`, `p_min=0.30` auto) | 15,95–15,96 tok/s, accept. 44–46 % | référence |
| E1 | `debug.mobiinfer.draft_n_max=3` (p_min auto) | 17,31 tok/s, accept. 51 % | **retenu (candidat)** |
| E2 | `debug.mobiinfer.draft_p_min=0.50` | 16,80–17,27 tok/s | bon mais variable |
| E3 | `debug.mobiinfer.draft_p_min=0.70` | **17,14 tok/s**, accept. 61 % | **retenu combiné** |
| E4 | `debug.mobiinfer.draft_p_min=0.90` | 16,79 tok/s | rejeté (pas mieux que 0.70) |
| E5 | `n_max=3 + p_min=0.90` | 17,26 tok/s | équivalent, non retenu |
| E6 | `debug.mobiinfer.spec_adaptive=1` | 16,24 tok/s, accept. 48 % | rejeté |
| E7 | `HEXORA_DRAFT_P_MIN` env 0.30 vs 0.65 | aucune différence (auto 0.30), draft identique | env ignoré par libs officielles |
| E8 | `runtime.json {"draft_n_max":3,"draft_p_min":0.70}` | 16,61 médiane (15,28/16,61/17,46), 17,04 traduction | **déployé** |
| E9 | Plafonds sortie : provider 768→1024, hot 256→512, warm 512→768 | réponses agent plus longues sans retroncature | **déployé** |
| E10 | Seuils thermiques : critical only status≥4 ou ≥80 °C | plus de faux refus sur pic transitoire | **déployé** |
| E11 | `debug.mobiinfer.force_backend=vulkan` (DFlash/Vulkan) | Adreno 840 détecté, échec `HTP tiled expert bundle cannot run on backend GPU_VULKAN` (rc=3) | rejeté, restauré HTP |
| E12 | Fork `hx55-hx62-engine` / HX56 GPUOpenCL | build fork + `libggml-opencl.so` + skel HTP ABI 8 ; brouillon sur GPU (234 Mio OpenCL, 0 Mio HTP), tokens identiques, **-17 à -28 % de tok/s** vs HTP | validé techniquement, non déployé (plus lent) |

Déploiement : `QwenEngineHost` écrit `runtime.json` (`draft_n_max=3`, `draft_p_min=0.70`) **uniquement
si le fichier est absent** (jamais d’écrasement, `cache_slots` non touché). Propriétés
`debug.mobiinfer.*` laissées vides ; `debug_env.properties` supprimé.

## 4. État système / limites
- APK installée (~127,2 Mo), backend unique stable, orbe actif, Qwen4 santé OK,
  `MemAvailable` ~1,38–1,56 Go selon charge, contexte 16 384, `cache_slots=84`.
- Dernier test live : chat backend 73 j, 15,03 tok/s, 1 004/1 102 jetons en cache ; API directe
  `2+2=4` en 2,2 s, draft 4/8.
- Tests complets : backend Node **88/88**, Python tools 7, hx54 6, hx57 34, hx59 4, hx61 6,
  replay `hx_profile40` OK, Playwright desktop+mobile **16/16**.
- **Vérifié en banc isolé** : DFlash2 sur GPUOpenCL (HX56) fonctionne avec le fork et un skel
  HTP ABI 8 compatible, mais baisse le débit de 17–28 % sur 3 prompts (2 répétitions) ; voir
  `docs/118` et `tools/hx56`. Non déployé. HX57 routage hétérogène et HX61/62 restent
  expérimentaux ; le gain du fork sur téléphone n’est pas prouvé (campagne P4 + 10 prompts ×
  répétitions requise).
- Le réglage optimal reste dépendant du prompt/thermique ; les médianes prose varient dans
  ~±5–8 % (bruit thermique), d’où un gain à considérer comme **faible mais reproductible sur
  l’acceptation** plutôt qu’un saut de débit.
