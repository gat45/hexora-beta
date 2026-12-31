# 87 — HX54 : diagnostic de la première divergence P4 (T0–T7)

Date : 2026-12-31 — Appareil : OnePlus 15 CPH2747 (`3B15BK0067A00000`, SM8850,
HTP v81). Modèle : Qwen4 35B-A3B Q4_0, DFlash2, contexte 16384, greedy seed 42,
32 tokens, prompt P4.

## 1. Commits et empreintes

| Élément | Référence |
|---|---|
| Fork Mobiinfer-Fix (base HX54) | `85b02d6476fd1f4823b7bbf09e66037985e56077` |
| Correctif fork `hx54.h` (format-security) | `b91b577f` (branche `exp/hx54-fixes-20261231`) |
| Harnais hexora-oem (base HX54) | `229d476ff71914197addc415d6102468cbaa5852` |
| Correctifs harnais HX54 | `1206aee`, `9f55bed`, `f114043` (branche `exp/hx54-fixes-20261231`) |
| Blood étendu HX54/HX57 | `d45e5a0` (`main.blood` types 6–10, `hx54_replay.py`, 4 tests) |
| APK test déployé | SHA256 `D878AEBFCE285B830FF009EEAC8494D3069FC4A7F5025CCB3CEFFAF4DFF69DF8` (21 `jniLibs`) |
| `libmobiinfer.so` (appareil) | `494b298aa040c5a2d9545560997b3ffaa8c0f1d636bb1ce24667efae4205b4dc` |
| `libllama.so` (appareil) | `5bdcf46ed8ccb09b64b6ff7a2538de5aa7a7384986f1f2963687b92297952f84` |
| `libllama-common.so` (appareil) | `9aea1b4d80248b94875dd6b8361b4e4145706256a0d910e4539cd4a6ec951ce6` |

Build : ninja `mobiinfer` + `gradlew :app:assembleDebug --offline` (SDK 35).
Vérification SHA256 sur l'appareil via `sha256sum` des `.so` chargées.

## 2. Corrections harnais/fork nécessaires avant campagne

1. `common/hx54.h` : `emit()` variadique déclenchait
   `-Werror=format-security` (Clang/GCC) → littéral de format conservé et
   diagnostic encadré (`b91b577f`).
2. `tools/cache_oracle.py` : la trace `hx54.trace` contenait le `L 0` du
   warmup 1 jeton (`/v1/chat/completions`, `max_tokens=1`) avant la requête
   mesurée → trace effacée après `wait_ready`, avant l'envoi de `/completion`
   (`1206aee`).
3. `tools/cache_oracle.py` : `adb shell cat` traduisait LF→CRLF (920 octets de
   trop sur le sink mappé T4 de 512 Kio) → normalisation CRLF→LF (`1206aee`).
4. `tools/cache_oracle.py` : timeout de démarrage porté à 120 s et suppression
   des forwards ADB non bloquante (`9f55bed`).
5. `tools/cache_oracle.py` : reprises bornées sur les lectures `adb`/`run-as`
   après l'échec transitoire `0xC0000409` observé à `r5-T4` (`f114043`).

## 3. Tests hôte exécutés

| Test | Résultat |
|---|---|
| `tools/blood_oracle` build + `blood test` | 6/6 exécutés, 0 échec |
| `tools/blood_oracle/test_replay.py` | 2/2 OK |
| `tools/blood_oracle/test_hx54_replay.py` | 4/4 OK |
| `tools/hx54/test_hx54.py` | 6/6 OK |
| `tools/hx57/test_scheduler.py` | 5/5 OK |
| `tests/test-hx54.cpp` (g++ `-Werror`) | OK |
| Smoke T0–T7 (1 répétition) | 8/8 valides, `divergence=false` |
| `replay` smoke | 8/8, `divergence=false` |
| Blood sur campagne 3 (`hx54_replay.py --campaign`) | 36/36 essais complets acceptés |

## 4. Campagne physique

### 4.1 Campagne complète 3 (48 processus prévus, 36 complets)

Répertoire brut hors Git : `I:\hexora\hx54-full-961f8aa9f7824c7db6d585d139d34a41`
(37 sous-répertoires, journal `…jsonl`). La campagne s'est arrêtée à
**`r5-T4`** sur un crash **client `adb.exe`** (`shell -T run-as … cat
files/debug_env.properties`) : exception `0xC0000409` dans `ucrtbase.dll`
(`std::bad_alloc` non rattrapé, Event Log Windows 12:22:00) ; le serveur adb
(pid 12044) est resté vivant et l'appareil était sain. Le répertoire `r5-T4`
ne contient que `requested.json` et `runtime.json`. Aucun processus
`com.hexora.harness`/`:qwen` résiduel sur l'appareil après l'arrêt. Outre les
reprises bornées (`f114043`), le harnais utilise désormais `adb shell -n` +
`stdin=DEVNULL` et redémarre le serveur adb sur crash classifié
(`is_adb_crash`) ; détails et preuves dans `docs/91`. Il reste **12 essais** à
réaliser (`r5-T4..T7` et `r6-T0..T7`).

Résultats des **36 essais complets** (r1–r4 complets + r5-T0..T3) :

| Cas | Essais | Séquences distinctes | Identiques à un T0 | Divergences |
|---|---:|---:|---:|---:|
| T0 | 5 | 1 | 5 | 0 |
| T1 | 5 | 1 | 5 | 0 |
| T2 | 5 | 2 | 4 | **1 (`r3-T2`)** |
| T3 | 5 | 1 | 5 | 0 |
| T4 | 4 | 1 | 4 | 0 |
| T5 | 4 | 1 | 4 | 0 |
| T6 | 4 | 1 | 4 | 0 |
| T7 | 4 | 1 | 4 | 0 |

Taux de divergence observé : **1/36 (2,8 %)** ; seul cas touché **T2 : 1/5
(20 %)**, les autres 0/5 ou 0/4 (échantillon partiel, non définitif).
`r3-T2` reproduit exactement la signature de la campagne partielle 1 :
première différence de token à l'index 15 (`1298` au lieu de `1778`), 7 pas
de plan (`10, 11, 12, 14, 15, 16, 32`) contre 22 sur les parcours sains, aucune
restauration, copies HX47 `a==b` ; Blood accepte les 36 essais complets
(`hx54_replay.py --campaign`, types 6–9).

### 4.2 Preuve de divergence — campagne partielle 1 (26 essais valides)

La première campagne complète s'est arrêtée après 26 essais valides sur un
timeout de démarrage applicatif (`r4-T7`, aucun résultat de génération).
Les 26 essais valides couvrent r1–r3 complets + r4-T0/T1.

**Un seul essai diverge : `r3-T5`** (HX52 table zéro + journal synchrone,
DFlash2 actif). La campagne 3 ne reproduit pas cette divergence sur `r3-T5`
(4/4 identiques à T0) mais la retrouve sur `r3-T2` avec la même signature :
la divergence intermittente dépend du cas DFlash2 et du plan io-adaptatif
dépendant du temps, pas d'un cas unique T5.

Séquence P4 de référence (T0, 4/4 identiques) :
`[271, 22969, 195254, 14360, 909, 32703, 61680, 57144, 287, 7528, 2417,
181699, 26165, 79253, 178975, 1778, 185636, 1298, 35302, 236617, 11, 189848,
1649, 3424, 3019, 186239, 14360, 909, 32703, 61680, 57144, 287]`

Séquence `r3-T5` divergente :
`[..., 178975, 1298, 35302, 236617, 11, 189848, ...]`
→ **première différence de token : index 15** (`1298` au lieu de `1778`).

## 5. Première divergence interne

Comparaison `r3-T5` avec tous les essais concordants (`r3-T0/T1/T2/T3/T4/T7`,
`r1-T5`, `r2-T5`) :

| Indicateur | Valeur |
|---|---|
| Premier token différent | **index 15** : `1298` vs `1778` |
| Marge top-1/top-2 à l'index 15 (parcours normal) | `0.22204` (`1778` 21.1576 vs `1298` 20.9356) |
| Marge top-1/top-2 à l'index 15 (`r3-T5`) | **`0.00253`** (`1298` 20.8270 vs `1778` 20.8245) |
| Marge T0 (sans propositions) à l'index 15 | `0.06476` (`1778` 21.0661 vs `1298` 21.0013) |
| Première différence interne | **index 8** (commit 287 identique, mais logits/routes différents) |
| Première différence de plan | après position 16 : plus aucun `P`/`D`/`V` jusqu'à la position 32 (`r3-T5` 7 pas vs 22) |
| Plans `r3-T5` (positions) | `10, 11, 12, 14, 15, 16, 32` |
| Plans des essais sains | `10, 11, 12, 14, 15, 16, 17, 19, …` (22 pas) |
| Restaurations checkpoint | 0 |
| Copies HX47 | toutes égales avant/après (`M a==b`) |
| Blood | cohérent (vérifié par `verify`) |

### Chaîne causale démontrée

1. `G T5 ... can_speculate=1` est émis à chaque pas (propositions autorisées).
2. À partir de l'index 8, `r3-T5` n'émet plus ni `P`, ni `D`, ni `V` : dans
   `common/speculative.cpp`, `common_speculative_plan_step_io_adaptive()`
   renvoie `plan.n_max = 0` et le code fait `continue` avant l'émission de `P`
   (`common/speculative.cpp:2738` puis `:2750`). Le contrôleur
   io-adaptatif (`speculative-adaptive.h`, activé par défaut,
   `LLAMA_SPEC_IO_ADAPTIVE=1`, estimations `step_ms`, `t_miss_ema`,
   `t_base_ema` dépendantes du temps) a donc choisi `k=0` sur toute la plage
   des tokens 8 à 22.
3. Les pas deviennent des décodages 1 ligne (`L ... -1 <sample>`) au lieu de
   vérifications multi-lignes : les logits HTP diffèrent légèrement dès
   l'index 8 (`hash`/`top` différents, route top-8 même ensemble avec un ordre
   de rangs différent).
4. À l'index 15, la marge top-1/top-2 est minuscule (`0.00253` dans le
   parcours dévié, `0.22` dans le parcours draft) : le quasi-égal `1778/1298`
   bascule, puis la suite autoregressive diverge (cascade).
5. `T0` sans propositions (4/4), `T6` sans propositions avec table HX52 zéro
   (3/3), et `T7` politique fixe `n_max=1/p_min=0.80` (3/3) restent
   identiques : la sensibilité vient du **changement de largeur de lot
   ponctuel décidé d'après des temps mesurés**, pas d'un rollback, d'un
   checkpoint ou d'une copie HX47.

### Cause démontrée vs hypothèses

- **Démontré** : la divergence de token à l'index 15 est un basculement
  d'argmax entre `1778` et `1298` sur une marge de l'ordre de `10^-3` ; elle est
  précédée d'un changement de plan spéculatif (k=0 io-adaptatif) à l'index 8,
  corrélé à une différence de logits/routes aux index 8–14 ; aucun
  checkpoint/rollback/copie n'est en cause.
- **Hypothèse non prouvée isolément** : la valeur exacte des temporisations qui
  a déclenché `k=0` dans `r3-T5` (pas de log interne du contrôleur dans cette
  campagne) ; l'écart numérique vient très probablement de la largeur de lot
  HTP (kernel/mode de sommation différent entre 1 ligne et 2+ lignes), ce que
  montrent les écarts de logits entre T0/T1/T4/T7 déjà visibles à marge
  constante.

## 6. Correctif minimal proposé et tests de non-régression

1. **Court terme (sans changement de noyau)** : rendre le schéma de draft
   déterministe pour un même prompt en désactivant le contrôleur dépendant du
   temps (`runtime.json` : `"spec_io_adaptive": false`, soit
   `LLAMA_SPEC_IO_ADAPTIVE=0`) ou en fixant `n_max`/`p_min` (équivalent T7) ;
   `T7` a donné 3/3 tokens identiques.
2. **Correctif de fond** : rendre `plan_k()` indépendant des durées mesurées
   ou ajouter une garde de marge (comme la garde A4) pour ne pas vérifier des
   positions dont la marge top-1/top-2 est sous le bruit numérique du chemin
   batché.
3. **Non-régression** : rejouer `tools/hx54/hx54.py device --repeats 6` puis
   `replay` ; critère = `divergence=false` sur 48 essais, zéro restauration
   incohérente, `P`/`D`/`V` présents au même rythme pour un même run ; test
   hôte `tests/test-hx54.cpp` et `tools/hx54/test_hx54.py`.

## 7. Limites

- Campagne 3 interrompue à 36/48 après un échec transitoire côté hôte/adb
  (`0xC0000409`) à `r5-T4` ; les 12 essais restants (`r5-T4..T7`, `r6`) sont à
  exécuter dans un répertoire neuf après validation appareil.
- Les taux par cas portent sur 36 essais (4–5 par cas en fonction de T0/T1) :
  provisoires avant les 48 essais complets.
- `qwen.log` (logcat) ne contient pas les lignes `LOG_INF` du contrôleur
  io-adaptatif ; la décision `k=0` est déduite de l'absence de `P`/`D`/`V`
  alors que `G` confirme `can_speculate=1`, et du code `:2738/:2750`.
- Les traces brutes restent hors Git (`I:\hexora\hx54-full-*`).
- Campagne 3 vérifiée par Blood (`d45e5a0`, types 6–9) sur les traces brutes
  existantes ; l'adaptateur Blood HX57 reste à écrire.
