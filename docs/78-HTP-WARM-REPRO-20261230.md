# 78 — Reproduction du HTP « 32–34 tok/s » : même prompt uniquement — 2026-12-30

## Protocole
- CPH2747, Qwen4 35B-A3B Q4_0, DFlash2 actif, `/completion` vrais tokens,
  `n_predict=32`, `temperature=0`, `seed=42`, `cache_prompt=false`.
- HTP pur (aucun `HEXORA_OPENCL`/`HEXORA_HX45`/`HEXORA_HX48`/`HEXORA_HX47_BENCH`),
  restrictions MoE habituelles, `runtime.json {prefetch:0,cache_slots:132}`,
  `HEXORA_WARM_PROFILE=1` (compteurs HX47W) + `HEXORA_HX47_TRACE_FILE`.
- Un seul processus `:qwen` (PID vérifié identique pour les 16 requêtes),
  température batterie 31,6–31,9 °C.
- Séquence : P0 ×3, puis P1, P2, P0, P1, P0, puis P3..P9, puis P0.

## Résultats (HX47W = experts manquants à la consultation)
| Étape | Prompt | tok/s natif | tok/s validé | ms | miss/unique | bytes | pread |
|---:|---|---:|---:|---:|---:|---:|---:|
| 0 | P0 | 16,05 | 15,55 | 1994 | 726/7939 (9,1 %) | 1,285 Go | 3547 ms |
| 1 | P0 | 27,88 | 27,01 | 1148 | 88/7345 (1,2 %) | 156 Mo | 456 ms |
| 2 | P0 | **33,43** | **32,38** | 957 | **6/7345 (0,1 %)** | 10,6 Mo | 52 ms |
| 3 | P1 | 12,75 | 12,35 | 2510 | 1145/8970 (12,8 %) | 2,026 Go | 5671 ms |
| 4 | P2 | 10,51 | 10,18 | 3045 | 2056/9000 (22,8 %) | 3,638 Go | 10730 ms |
| 5 | P0 | 16,89 | 16,36 | 1895 | 789/7345 (10,7 %) | 1,396 Go | 3804 ms |
| 6 | P1 | 13,72 | 13,29 | 2333 | 1102/9035 (12,2 %) | 1,950 Go | 5331 ms |
| 7 | P0 | 25,64 | 24,84 | 1248 | 243/7345 (3,3 %) | 430 Mo | 1228 ms |
| 8..14 | P3..P9 | 9,96–12,23 | 9,64–11,57 | 2617–3214 | 7,4–15,4 % | 1,4–2,4 Go | 3,6–6,5 s |
| 15 | P0 | 17,86 | 17,30 | 1792 | 690/7345 (9,4 %) | 1,221 Go | 3294 ms |

## Conclusion
1. Le débit ~33–34 tok/s est **reproductible** : 3e requête P0 identique =
   33,43 natif / 32,38 validés (PID stable, température stable, pas de
   redémarrage).
2. Il est **spécifique à la répétition exacte du même prompt** : la trajectoire
   d'experts étant identique, les défauts tombent à 0,1 % et les lectures
   experts à 10,6 Mo. Dès qu'un autre prompt est traité, les défauts remontent
   (7–23 %) et le débit retombe à ~10–14 tok/s ; même un retour à P0 après
   d'autres prompts reste autour de 16–26 tok/s.
3. La cause principale est donc la **résidence des experts HTP / cache de
   pages** (confirmée par HX47W : miss 9,1→0,1 %, bytes 1,28 Go→10,6 Mo,
   pread 3,55 s→52 ms), pas une montée en fréquence ou un cache de graphe DSP.
4. Conséquence : les 33–34 tok/s ne sont pas un débit généralisable à des
   conversations variées. Pour viser 30–40 tok/s en usage normal, il faut
   réduire les défauts d'experts sur les **premiers passages et prompts
   variés** (1,3–3,6 Go lus par requête, 3,5–10,7 s de pread cumulé) via
   préchargement/prédiction et politique de résidence, pas seulement répéter
   le même prompt.
5. Axe HX49 (parité numérique Q8/Q4_K/Q6_K/SiLU GPU) indépendant et toujours
   ouvert ; HX48 s'exécute désormais sur 40 couches mais reste non bit-exact
   (`max_rel_l2=2,42 %`) et plus lent (~6,2 vs 14,8 tok/s froid).

## Artefact
`artifacts/htp_warm_repro_20261230.json` (données brutes des 16 requêtes).
