# 125 — HX64 : compteurs réels sur CPH2747 (build fork 229abd76)

Date : 2027-01-01. Statut : **build Android HX64 compilé et exécuté sur CPH2747**.
Source : fork `Mobiinfer-Fix` commit `229abd76` (branche `codex/hx64-verify-20270101`,
base HX55–HX62 sans HX63 entropie), libs reconstruites dans `.tmp/b` (25 étapes, targets
`mobiinfer`, `bin/libggml-*`, `bin/libllama*`, `bin/libmtmd.so`, `bin/libomni.so`), skel
HTP v81 ABI 8 `b46ff452…`, APK debug 164 692 210 o (`E:\temp\opencode\app-debug-hx64-test.apk`).
Appareil restauré ensuite sur l’APK officielle (131 252 732 o), `debug_env.properties`
absent, `runtime.json = {"draft_n_max":3,"draft_p_min":0.7}`, `W=76`, `/health ok`.

## 1. Décomposition réelle (K3 / 0,70 / W=76, 128 jetons, /completion)

Mesures `timings.hx64` (MODE=2 profil), 0 échec, 0 télémétrie I/O manquante :

| Prompt | préd ms | tok/s | étapes | draft ms | sample ms | restore ms | trim ms | target decode ms | sync ms | io_wait ms | lus Mo |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Compte 1→20 | 7376,8 | 17,35 | 58 | 374,4 | 129,5 | 0 | 0,7 | 6730,0 (91,2 %) | 0,29 | 2209,3 (30,0 %) | 6419,6 |
| Cycle de l’eau | 8625,6 | 14,84 | 75 | 491,2 | 156,9 | 0 | 0,7 | 7933,9 (92,0 %) | 0,42 | 2607,7 (30,2 %) | 7223,0 |
| Python tri insertion | 8652,2 | 14,79 | 50 | 249,9 | 106,6 | 0 | 0,4 | 8169,5 (94,4 %) | 0,58 | 4221,1 (48,8 %) | 14191,2 |
| Étoile vs planète | 9933,2 | 12,89 | 86 | 439,3 | 160,2 | 0 | 0,8 | 9299,7 (93,6 %) | 0,40 | 3354,9 (33,8 %) | 10261,2 |
| Démo somme 1..n | 8936,0 | 14,32 | 71 | 414,6 | 122,8 | 0 | 0,7 | 8370,3 (93,7 %) | 0,47 | 3279,8 (36,7 %) | 10326,6 |
| Four seasons (EN) | 8544,2 | 14,98 | 64 | 319,2 | 139,5 | 0 | 0,6 | 8057,1 (94,3 %) | 0,46 | 3360,2 (39,3 %) | 10853,9 |

- **`target_decode_ms` = 90,8–94,4 %** du temps prédit (mesure hôte de `llama_decode`).
- **draft = 2,9–5,7 %** ; **sample = 1,2–1,8 %** ; **trim ≤ 0,9 ms**.
- **`restore_us = 0` et `replay = 0` / `checkpoint_restores = 0` sur les 6 prompts**
  (les `draft_rollback_rows` 31–67 sont des troncatures sans replay/checkpoint mesuré).
- **`sync_ms` ≤ 0,58 ms** : `llama_decode` bloque déjà sur le HTP ; l’attente est inside
  `decode_us`, pas dans la synchronisation post-appel.
- **`io_wait_ms` = 2,2–4,2 s (30–49 % du total), à l’intérieur de `target_decode_ms`**
  (compteur moteur, recouvrable en partie avec le calcul ; ne pas additionner).
  Lectures UFS : **6,4–14,2 Go pour 128 jetons** (jusqu’à 111 Mo/jeton).
- Prompt étoile (run initial autre échantillon) : 12,23 tok/s, target 9719 ms (92,9 %),
  draft 577 ms, sample 124 ms, io_wait 3440 ms (32,9 %), 9,66 Go lus.

## 2. Balayage K à p_min=0,70 (prompt 0, 1 passe de profil)

| K | tok/s | étapes | acc/draft | rollback | replay | draft ms | target decode ms | io_wait ms | lus Mo | window |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2 | 16,11 | 71 | 56/95 | 39 | 0 | 457,9 | 7327,3 | 2160,3 | 5973,7 | **80** |
| 3 | 17,35 | 58 | 68/103 | 35 | 0 | 374,4 | 6730,0 | 2209,3 | 6419,6 | 76 |
| 4 | 16,94 | 58 | 68/109 | 41 | 0 | 471,2 | 6818,6 | 2279,9 | 6639,1 | 76 |
| 5 | 15,59 | 68 | 58/110 | 52 | 0 | 450,2 | 7483,7 | 2307,1 | 6492,2 | 76 |

Mode speed (MODE=1, sans profiler) K3 prompt 0 : **17,11 tok/s**, `predicted_ms=7479,6`,
draft 68/103, 58 étapes — cohérent avec le mode profil (17,35) → surcoût profiler dans le bruit.
**Bug de géométrie K2** : à K2 le plan mémoire élargit la fenêtre à **80** (RS plus petit)
alors que `tools/hx64.py` exige `window == 76` par défaut : la campagne standard rejettera
K2 (« configuration or mixed batch ») tant que le lanceur n’accepte pas la fenêtre réelle
par mode ou que le fork ne fige pas le plan à W=76 (K=3) pour tous les K.

## 3. Ce que cela change

1. **Les 145 ms sont consommées à ~91–94 % par le décodage cible** (`llama_decode`),
   pas par le draft (3–6 %) ni le sampling (1–2 %).
2. **Les replays checkpoint coûtent 0 ms** sur les 6 prompts testés (restore=0, replay=0,
   restores=0) : la « réduction des replays » (priorité 3) n’a aucun gisement mesurable ici.
3. Dans `target_decode_ms`, **30–49 % sont de l’attente I/O exposée (`io_wait`)**, le reste
   étant le calcul HTP multi-lignes (verify + GDN/attention + graphes). Le chantier utile
   reste donc : (a) recouvrir/réduire les lectures d’experts (prefetch/lookahead réellement
   hit, paging, overlap A/B), (b) réduire le coût HTP par pas de vérification (kernels
   HVX/HMX, graphes Hexagon) — le draft n’est pas le levier principal.
4. K3 reste le meilleur K sur ce prompt (17,35 vs 16,11/16,94/15,59), à confirmer par la
   campagne 10 prompts × 6 répétitions.

## 4. Reste à faire

- Corriger la validation `window` pour K2 (ou figer W=76 côté plan) puis lancer la campagne
  standard `python tools/hx64.py --adb C:/Android/adb.exe --serial 3B15BK0067A00000 --out …`
  (4 modes × 2 phases × 6 reps × 10 prompts = 480 requêtes, ~1 h 30) et la complète
  `--full` (20 modes, 2 400 requêtes).
- Oracle numérique réel 40 couches (comparaison tenseurs) non exécuté ; l’oracle intégré
  de `cache_oracle.py` valide routes/cache, pas les valeurs.
- Données brutes : `E:\temp\opencode\hx64_mini_k_profile_p0.json`,
  `E:\temp\opencode\hx64_profile_k3_p70_5prompts.json`,
  `E:\temp\opencode\app-debug-hx64-test.apk`.
