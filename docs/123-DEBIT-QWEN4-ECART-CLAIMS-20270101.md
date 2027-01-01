# 123 — Débit Qwen4 : écart avec les claims MobiInfer, reverse et mesures CPH2747

Date : 2027-01-01. Statut : **investigation terminée, mesures réelles sur CPH2747**.
> **Rectificatif (doc 124)** : les champs `hit=91,4 %` / `hit=99,4 %` de la ligne
> io-adaptive sont un EMA interne, pas le hit rate réel du cache. Les compteurs `[moe-ssd]`
> par étape montrent 3767 misses (6 359 Mio) à W=76 contre 3517 misses (5 936 Mio) à W=152,
> soit seulement −6,6 %, et une attente `wait_b` exposée de 3 432 ms (40,6 % du temps
> prédit). La conclusion « l'I/O n'est pas le goulot » ci-dessous est donc corrigée par
> `docs/124-HX64-PROFIL-VERIFICATION-HTP-20270101.md` : la fenêtre n'a pas réduit les
> misses de longue traîne, mais l'attente I/O exposée reste le premier poste de temps.
Aucun changement de quantification, de modèle ni de librairie n'est nécessaire pour retrouver
la référence actuelle : les libs embarquées sont **identiques octet pour octet à l'APK officielle
v0.5.16.1**. L'écart 38,6 / 76,7 tok/s affiché dans les README est un **choix de charge
« Interactive / greedy spec »** (prompts très prévisibles), pas le débit en prose.

## 1. Claims retrouvés dans le git officiel

Dépôt : https://github.com/IPADS-SAI/Mobiinfer-Android
- README v0.5.16.1 (lignes 30, 143, 147–155) : https://github.com/IPADS-SAI/Mobiinfer-Android/blob/v0.5.16.1/README_EN.md
  - `Q2_K (Fast-LES-Q4_0 + DFlash2 Q4_0, W=192)` Gen 5 : **76,7** (interactive) / 58,3 (Chinese coding) ;
  - `Q3_K Compact` Gen 5 (`W=128`) : **52,6** ;
  - `Q4_0 + DFlash2 Q4_0 (W=96)` Gen 5 : **38,6** (interactive) / **35,8** (greedy spec) ;
  - note ligne 143 : « all Qwen4 numbers verified with `O_DIRECT=1`, 0 SSR » ;
  - 100+ tok/s (news v0.5.9) = **MiniCPM5-15B-A2.5B**, pas Qwen4 ;
  - composition v0.5.7 (commit `c7f25763`, 17/12/2026) : 34,1 tok/s Qwen4 Q2_K en v0.4.9, puis 60+ tok/s Q2_K (v0.5.7), **38,6/35,8 Q4_0** = mesure « interactive / greedy spec ».
- `docs/mobiinfer-negative-results.md` v0.5.16.1 : https://github.com/IPADS-SAI/Mobiinfer-Android/blob/v0.5.16.1/docs/mobiinfer-negative-results.md
  - ligne 125 : Q4_0 `W<=96`, **moyenne 4 prompts 19,79 t/s** (plafonner k≤3 : 19,07 t/s) ; `4k_en_code_edit` 25,84 t/s ;
  - ligne 123 : `n_max=7` → 159,61 ms/step → **30,84 t/s** (−31 %) ;
  - ligne 135 : DFlashSpine 1-GDN 38,60 t/s vs DFlash2 R4 41,78 t/s (−7,61 %).
  → même les ingénieurs officiels mesurent ~**19,8 t/s** sur Q4_0 en moyenne de 4 prompts, pas 38,6.
- Catalogue v0.5.16.1 (Qwen4.kt) : le modèle par défaut est `qwen4-35b-a3b-iq2-nl-g16` (H-Quant HQ2
  24,28 Go + brouillon **DFlashSpine IQ2** 347,4 Mo) ; les 5 tiers H-Quant (HQ2/HQ3/HQ4/HQ5/Mix23)
  remplacent le pack `q40` Q4_0 dans le catalogue. Passer en H-Quant change la quantification
  (interdit par la contrainte de précision actuelle et ~24–39 Go de téléchargement) ; ce n'est pas
  la cause de l'écart Q4_0.

## 2. Preuve d'identité des libs (aucune perte de moteur)

APK officielle : `I:\hexora\reverse-mobiinfer-0.5.16.1\MobiInfer-Android-v0.5.16.1.apk`
(59 230 350 o). SHA-256 comparés à `com.hexora.harness` installé :
- `libllama.so` : `d605574ded4e86edbda7a0eef5d875e619700731580a15f029680d1690f94639` (5 588 112 o)
- `libmobiinfer.so` : `87ac62d8d4dfa3262f6f9e89747138da70fd873d136bbb0f2aab94db65cbbe9a` (4 432 312 o)
- `libggml-hexagon.so` : `211415fec44dad0a1df3f22ef1d16924f4e8804568a10ef1b4c8fba7a254f50b` (1 707 160 o)
- `libllama-common.so` : `a989ab2646f2f3a76f60caef393089d3bd5bc2177f7868686de1cfffddb81594` (3 892 296 o)
→ libs Hexora **byte-identiques** à l'APK officielle v0.5.16.1 ; le reverse
`I:\hexora\reverse-mobiinfer-0.5.15\src-0516` ne contient pas non plus `compact_profile`
(profil Q4_0 compact local `af84a87c`, désactivé pour Q4_0 par le doc 56 ; `hc_group_norm=1`
désactiverait les 80 fusions HTP, commentaire source : ~−7 % prefill/décode ; non réactivé).

## 3. Mesures fraîches CPH2747 (2027-01-01, API 8080, 128 jetons, 16384 contexte, budget 10000 Mo)

Script reproductible : `tools/qwen_debit_ab.py` (écriture runtime.json en base64 pour éviter
toute casse de guillemets PowerShell, une seule mesure annoncée = timings serveur).

| Config | Spec / fenêtre | Runs tok/s | Médiane | Acceptation | Io stats |
|---|---|---:|---:|---:|---|
| **FORCED3 `{"draft_n_max":3,"draft_p_min":0.70}`** (actuelle) | n_max=3 p_min=0.70, W=76, max_rows=4 | 14,87 / 18,04 / 17,98 | **17,98** | 67/95 (70,5 %) | hit 91,4 % avg_k=2,66 |
| ADAPTIVE `{}` (défauts officiels) | adaptatif n_base=5/n_max_cap=6, p_min 0.30/0.25, W=84, max_rows=7 | 14,30 / 16,61 / 16,52 | **16,52** | 75/140 (53,6 %) | hit 93,2 % avg_k=3,51 |
| FORCED3 + `debug.mobiinfer.cache_slots=124` | n_max=3 p_min=0.70, W=152 | 15,57 / 17,64 / 17,76 | **17,64** | 69/102 (67,6 %) | hit **99,4 %** avg_k=2,96 |
| ADAPTIVE + `debug.mobiinfer.cache_slots=124` | adaptatif, W=144 | 14,37 / 16,99 / 17,52 | **16,99** | 76/162 (46,9 %) | hit **99,2 %** avg_k=4,84 |

Autres prompts (config FORCED3/adaptive, même moteur) :
- code Python Fibonacci : **17,49 / 19,86 tok/s** (acceptation 102/129 = 79 %) ;
- « compte de 1 à 30 en français » : 15,98 / **24,05 tok/s** (acceptation 44/115 = 38 %) ;
- prompt répétitif à acceptation 100 % (doc 118) : ~34–35 tok/s HTP, ~64 tok/s chat facile,
  ce qui explique la classe « greedy spec » des 35,8/38,6 revendiqués.

### Conclusion des mesures
1. La fenêtre/UFS n'est **pas** le goulot en prose : passer de W=76 (hit 91,4 %) à W=152
   (hit 99,4 %) ne gagne rien (17,98 → 17,64, bruit thermique). Le coût est le **verify HTP**
   (~145 ms/étape pour ~4–6 lignes) et l'acceptation du brouillon prose (~50–70 %).
2. La config actuelle `3/0.70` reste **+8,8 %** au-dessus des défauts adaptatifs en prose
   (17,98 vs 16,52 médiane), ce qui confirme le choix du doc 117 ; ne pas la remplacer par `{}`.
3. Notre débit prose ~18 tok/s est cohérent avec la moyenne officielle 19,79 t/s (doc
   negative-results Q4_0 W<=96), à ~9 % près (prompt/contexte/thermique) ; l'écart avec
   38,6/35,8 vient de la charge, pas d'une fonctionnalité perdue.
4. L'écart W=84 (budget 10000) vs W=132 observé dans le log de l'app officielle (budget 10200)
   est réel mais **sans gain de débit mesurable** en prose (test cache_slots ci-dessus).

## 4. Ce qui manque ou n'est pas activé (audit)
- **H-Quant + DFlashSpine** : disponibles v0.5.13+ mais exigent un autre pack de poids (HQ2–HQ5,
  DFlashSpine IQ2/IQ4) ; incompatibles avec la contrainte « conserver Q4_0/Q4_K/Q6_K d'origine ».
- **Profil Q4_0 compact** (`af84a87c`, fork local) : absent de l'APK officielle v0.5.16.1 et du
  reverse `src-0516`, désactivé par le doc 56 ; `hc_group_norm=1` y perd les fusions (≈−7 %) et
  la fenêtre non uniforme n'apporte rien puisque le débit est compute-bound (test W=152).
- **HX56 GPU draft** : “−17 à −28 %” déjà mesuré, rejeté ; **HX59 QF32** : −60 % ; **HX63 entropy** :
  divergence P0 ; **HX63 fixed** : 12,9 tok/s < officiel 18 tok/s.
- **KV snapshots / prompt cache** : désactivés dans les deux apps (même log `prompt cache is
  disabled`), aucun gain décode attendu.
- **O_DIRECT=1** : condition de bench du README (surtout pour W=0/cold-disk) ; notre test à
  hit 99,4 % montre que l'I/O n'est pas limitant en décodage chaud sur ce prompt.
- **Adaptive DMA pacing** : forcé à 0 (mode chat premier plan) dans Hexora ; modes 1–3 réservés
  coexistence/arrière-plan, non mesurés ici.

## 5. Décision
- Conserver `runtime.json = {"draft_n_max":3,"draft_p_min":0.70}` (mesuré gagnant en prose).
- Ne pas reconstruire les libs pour le profil compact/H-Quant dans le cadre de cette contrainte.
- Référence de débit à citer : **~18 tok/s médiane prose 128 j** (config actuelle), ~20 tok/s
  code, jusqu'à ~24–35 tok/s sur prompts très prévisibles ; les 38,6/76,7 sont des chiffres
  « greedy spec »/Q2_K d'une autre charge et d'un autre quant.
