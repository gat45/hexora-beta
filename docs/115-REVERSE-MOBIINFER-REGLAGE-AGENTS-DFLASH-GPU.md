# Reverse MobiInfer 0.5.16.1 : plafond ~15 tok/s, réglage draft, DFlash GPU, agents & skills

Source officielle de référence : `reverse-mobiinfer-0.5.15/src-0516` (v0.5.16.1).

## 1. Pourquoi ~15 tok/s en prose (et pas 20+)
- Le runtime officiel lance DFlash2 sur HTP (`p.speculative.draft.devices = p.devices` HTP0/HTP1).
- Défauts Q4_0 : `is_q2k_layer` vrai → `n_max=6`, `p_min` auto = 0.30 (cache_slots=84).
  Log réel : `MoE runtime: draft = ... (n_max=6 p_min=0.30 ddtree=0 rows=6 temp=1.30 top_k=4)`.
- Un cycle = 1 batch de vérification cible (7 lignes) + brouillon ; le débit est borné par le
  coût du batch de vérification HTP : même avec une acceptation parfaite, ~7 jetons par cycle
  plafonnent le débit réel autour de 16-18 tok/s (mesuré : ~420 ms/cycle, 15,3 tok/s, 44-55 %
  d'acceptation en prose). Les 64 tok/s du prompt « compte les nombres » viennent d'une
  acceptation 100 % sur un texte ultra-prédictible, pas d'un réglage général.
- `HEXORA_DRAFT_P_MIN` n'est **pas** lu par les libs officielles (seuls les props
  `debug.mobiinfer.*` et `runtime.json` le sont) : d'où le `p_min` auto 0.30 malgré le 0.65
  passé par QwenEngineHost. Le réglage doit passer par `runtime.json`.

## 2. Balayage des réglages (prompt prose identique, 128 jetons, redémarrage complet)
| Réglage | médiane tok/s | acceptation |
|---|---:|---:|
| défaut n_max=6 / p_min=0.30 | 15,95–15,96 | 44–46 % |
| n_max=3 / p_min auto | 17,31 | 51 % |
| p_min=0.50 | 16,80–17,27 | 56 % |
| p_min=0.70 | 17,14 | 61 % |
| p_min=0.90 | 16,79 | 57 % |
| n_max=3 + p_min=0.90 | 17,26 | 56 % |
| adaptatif (`spec_adaptive=1`) | 16,24 | 48 % |

→ **Réglage retenu : `n_max=3`, `p_min=0.70`** (compromis stabilité/acceptation), appliqué via
`runtime.json` : mesuré 16,61 médiane sur 3 runs (15,28/16,61/17,46), 17,04 sur une traduction
(acceptation 79 %). Gain modeste (~+5-8 %) car le plafond est le coût du batch de vérification,
pas la longueur du brouillon. Appliqué par défaut par `QwenEngineHost` **seulement si
`runtime.json` est absent** (jamais d'écrasement, `cache_slots` non touché).

## 3. DFlash2 sur GPU — testé, non supporté par les libs officielles
- Test réel `debug.mobiinfer.force_backend=vulkan` sur l'APK : le backend Vulkan Adreno 840 est
  bien détecté (`Vulkan0 Adreno (TM) 840`, 19223 MiB), mais le chargement Qwen4 MoE échoue :
  `HTP tiled expert bundle cannot run on backend GPU_VULKAN; switch to standard un-tiled GGUF`
  (rc=3). Propriété retirée et application restaurée sur HTP.
- Reverse : Qwen4 MoE exige HTP0 ; DFlash2 n'est jamais assigné à Vulkan. Le branchement GPU du
  draft (HX56, `HEXORA_HX56_GPU_DRAFT=1`) exige un build OpenCL (`GPUOpenCL`) du fork ; absent
  des libs officielles (aucun `libggml-opencl.so`).
- Mise à jour 2026-01-01 : le build fork a été réalisé et testé (docs/118). Le brouillon DFlash2
  tourne bien sur Adreno 840 (`OpenCL model buffer size = 234.13 MiB`), cible sur HTP0, tokens
  identiques au HTP, mais débit **-17 à -28 %** plus bas que HTP. Conclusion : pas de gain GPU
  dans cet état ; l'APK de référence reste sur les libs officielles HTP.

## 4. Agents multiples + compétences (skills)
- Nouveau module `backend/src/agents.mjs` + stockage `agents`/`skills` + API :
  `GET/POST /api/agents`, `PATCH/DELETE /api/agents/:id`,
  `GET/POST /api/skills`, `PATCH/DELETE /api/skills/:id`,
  `POST /api/sessions/:id/agent`.
- Un agent = nom, description, fournisseur, mode, prompt système, outils autorisés
  (`android_*`, `web_*`, exact…), liste de compétences. Session liée via `agentId` ; le prompt de
  l'agent et les instructions des compétences actives sont injectés en messages système ; les
  outils sont filtrés par `allowedTools`. Agent par défaut « Hexora » non supprimable.
- UI : nouvelle vue « Agents & compétences » (création agent/skill, liste, bouton Utiliser,
  suppression) + sélecteur d'agent dans la barre du chat ; `POST /api/sessions` accepte `agentId`.
- Tests : `backend/test/agents.test.mjs` (CRUD, prompt/skills injectés, filtrage outils, API HTTP,
  changement d'agent) — backend **77/77**.
