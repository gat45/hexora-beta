# 124 — HX64 : profilage réel de la vérification HTP Qwen4 (128 jetons, W=76)

Date : 2027-01-01. Statut : **profilage natif réalisé sur CPH2747**, campagne HX64 outillée
(script prêt, matrice complète non déroulée dans cette passe). Le verdict reste :
**K3 / p_min 0,70 / W=76 / budget 10000 Mo conservé** ; HX63 entropy suspendu, HX59 GPU
suspendu, élargissement du cache non prioritaire.

## 1. Correction importante de l'interprétation du doc 123

Le champ `hit=91.4%` / `hit=99.4%` de la ligne `statistics draft-dflash: io-adaptive ...`
est un **EMA interne du contrôleur io-adaptive** (`1 - miss_rate_ema`), **pas le hit rate
réel du cache d'experts**. Les compteurs réels par étape (`[moe-ssd] ... miss= hit= bytes=`)
montrent :
- W=76 (K3/0,70) : **3767 misses**, 6 359 Mio lus, sur 59 étapes (hit réel ≈ 89,3 %,
  31 457 hits / 35 224) ;
- W=152 (`debug.mobiinfer.cache_slots=124`, test unique non conservé) : **3517 misses**,
  5 936 Mio lus, sur 57 étapes (seulement **−6,6 %** de misses et −10,7 % de `wait_b`).

Donc « passer de 91,4 % à 99,4 % de cache hit sans gain » était une erreur de lecture :
la fenêtre élargie n'a pas fait passer le vrai hit rate à 99,4 % ; les misses n'ont baissé
que de 6,6 %. Le débit n'a pas bougé parce que **le volume de misses UFS n'a pas réellement
diminué** (experts de longue traîne / compulsory), pas parce que l'UFS serait hors sujet.

## 2. Méthode de profilage (libs officielles 0.5.16.1, sans rebuild)

`debug_env.properties` (retiré après mesure) :
```
LLAMA_MOE_DECODE_SPLIT_PROFILE=1
LLAMA_MOE_LOG_EVERY_STEP=1
LLAMA_Q4_IO_TIMING=1
```
- Logs `[moe-ssd]` dans logcat (tag `minicpm-v`) : chaque lot de vérification (1 cible +
  k brouillons, `tok=2..4`) est classé `prefill #N` par le runtime (`n_tokens > 1`), les
  lignes `decode #` sont les lots à 1 jeton. Ce sont bien les **59 étapes de vérification**
  du prompt « Explain in detail how a CPU executes a program, step by step. » (128 j).
- `decode-split-summary` / `decode-split-profile` émis à `/qwen/stop {"wait_ms":15000}` :
  phases A/B du découplage décode, `io`, `wait_b` **exposé**, `hidden` **recouvert**.
- `t_base=65.0ms`, `t_miss=0.65ms`, `t_dft=0.0ms` dans la ligne io-adaptive sont les
  **valeurs initiales codées en dur** (`common/speculative-io-adaptive.h:236,235`) jamais
  mises à jour dans ce chemin : ce ne sont pas des mesures.

## 3. Décomposition mesurée (prompt prose CPU, config K3/0,70, W=76)

Réponse 128 jetons, `predicted_ms=8450.1` (15,15 tok/s sur ce run), 59 étapes :
- répartition `tok` : 32 × 2 lignes, 18 × 3 lignes, 9 × 4 lignes ;
- somme `interval_ms` = **8369,7 ms**, moyenne **141,9 ms/étape**, médiane 123,2 ms ;
- somme `miss` = 3767, `bytes` = 6359 Mio, `pread_wall` = 4099 ms, `install` = 3392 ms ;
- `decode-split-summary` : `layers=2402 split=1638 all_hit=763`, `io=4145.0 ms`,
  **`wait_b=3431.9 ms` (40,6 % du temps prédit)**, `hidden=721.5 ms` (8,5 %) ;
- `decode-split-profile` : `A_us/l sum=30.9` (pré 14,5, plan 7,6, launch 11,2),
  `B_us/s wait=2095.2` → **58,2 ms/étape exposés en attente B** (27,8 couches splittées/étape) ;
- régression linéaire sur les 59 étapes :
  `interval_ms ≈ 66,1 + 3,18×tok + 1,06×miss` (RMSE 10,6 ms).
  → un plancher d'environ **66 ms/étape** (calcul HTP + GDN/attention + draft + sampling),
  ~**3,2 ms par ligne de vérification supplémentaire**, et **~1,06 ms par miss** (≈ 1,69 Mio
  à ~1,6 Go/s UFS) presque entièrement **exposé** dans `wait_b`.

Second point (prompt « Compte de 1 à 20... », réponse 50 j, 18,66 tok/s, 24 étapes,
`median step=99,9 ms`) : `io=970,6 ms` (36,2 %), `wait_b=766,4 ms` (28,6 %), `hidden=204,6 ms`
(7,6 %). La part I/O exposée dépend donc de la longueur de la génération et du taux
d'acceptation/misses.

## 4. Ce que cela change dans l'ordre des chantiers

1. **Attente B exposée (`wait_b`) = 58 ms/étape, 40 % du temps** : c'est le premier poste.
   Le découplage A/B ne cache que 721/4145 ms d'I/O (17 %). Sur les 59 étapes,
   `pfread≈21` et `pfpub≈21` par étape mais **`pfhit=0`, `pfpredict=0`, `prefetch_runs=0`** :
   le prefetch lookahead publie sans jamais servir de hit → à instrumenter en priorité
   (recouvrir les misses ou réduire les misses de longue traîne), avant les micro-kernels.
2. **Plancher ~66 ms/étape** (calcul HTP multi-lignes + GDN/attention + brouillon + sampling) :
   c'est là que se jouent les kernels HVX/HMX, graphes Hexagon et le coût du draft
   (`dur draft ≈ 5,6 ms/appel` d'après les compteurs cumulés, soit ~4 % du pas).
3. **Rollback/replay** : non exposés dans les libs officielles 0.5.16.1 (pas de champs
   `draft_rollback_rows`/`draft_replay_rows`) ; nécessite le fork instrumenté ou un compteur
   à ajouter.

## 5. Outillage HX64 livré

`tools/hx64_campaign.py` :
- `profile --n-max N --p-min P --prompt-index I` : active les 3 flags, lance un prompt 128 j,
  parse les 59 lignes `[moe-ssd]`, `decode-split-summary/profile`, calcule la régression
  `interval ≈ c0 + c1*tok + c2*miss` et les parts `io/wait_b/hidden`, puis retire le
  profiler et redémarre l'app propre.
- `campaign --out ... --nmax 2,3,4,5 --pmin 0.60,0.65,0.70,0.75,0.80 --reps 6` :
  matrice 20 configs × 10 prompts × 6 répétitions, W=76 constant, 128 jetons, température 0,
  redémarrage par config, warmup hors mesure, checkpoint JSON après chaque requête
  (reprise), empreinte SHA-256 du texte pour vérifier l'identité des jetons entre
  configurations/répétitions. Durée estimée : ~3 h (1200 requêtes à ~9,5 s).
  Oracle 40 couches : à brancher sur un sous-ensemble via la route-trace existante
  (non exécuté dans cette passe).

Mesures brutes de cette passe : `E:\temp\opencode\logcat_hx64_profile.txt`,
`E:\temp\opencode\hx64_profile_3_070_p0.json`.
