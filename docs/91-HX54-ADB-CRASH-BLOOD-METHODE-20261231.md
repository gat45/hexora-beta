# 91 — HX54 : arrêt `r5-T4` (adb `0xC0000409`) et méthode Blood

Date : 2026-12-31. Appareil : OnePlus 15 CPH2747 (`3B15BK0067A00000`, SM8850,
HTP v81). Campagne 3 : `I:\hexora\hx54-full-961f8aa9f7824c7db6d585d139d34a41`.

## 1. Constat

- 36 essais complets sur 48 (r1–r4 complets + r5-T0..T3), 1 divergence
  `r3-T2` ; `r5-T4` partiel (`requested.json`, `runtime.json` seulement).
- Échec à `r5-T4` :
  `adb -s 3B15BK0067A00000 shell -T "run-as com.hexora.harness sh -c 'cat files/debug_env.properties'"`
  → `CalledProcessError` code **3221226505** (`0xFFFFFFFFC0000409`).
  Aucun processus `com.hexora.harness`/`:qwen` sur l'appareil après l'arrêt ;
  l'appareil est sain et `adb devices` le voit (`device`).

## 2. Cause racine (preuves)

1. **Journal Windows Application** (Get-WinEvent Id 1000/1001) : `adb.exe`
   version 0.0.0.0, timestamp `eb5bb231`, crash dans `ucrtbase.dll`
   `10.0.26100.10248`, **exception `0xc0000409`**, offset `0x2da71`, data
   `00000007`, événement BEX. Occurrences à **11:47:34, 11:55:18, 12:22:00**
   (la dernière correspond à `r5-T4`).
2. **`E:\temp\adb.log`** : lignes
   `libc++abi: terminating due to uncaught exception of type std::bad_alloc:
   std::bad_alloc` avant plusieurs redémarrages d'adb (dont 11:52:17), et
   `sockets.cpp:315 timeout expired while flushing socket, closing` à
   12:21:57.
3. **Serveur vs client** : le serveur adb PID `12044` (démarré 12:05:14,
   `adb -L tcp:5037 fork-server server --reply-fd 696`) était **toujours
   vivant** après 12:22 ; le PID `0x905C` (36956) tué par WER était donc un
   **client adb.exe** éphémère lancé par `subprocess.run`, pas le serveur ni
   l'appareil.
4. **Mémoire hôte** : 32 691 Mio RAM, ~14 700 Mio libres à l'inspection ; pas
   d'épuisement mémoire global au moment de l'analyse. `adb.exe` 37.0.1
   (`Windows 10.0.26300`), `ucrtbase` abort sur exception C++ non rattrapée
   (`std::bad_alloc`) → fail-fast `0xC0000409`.
5. **Déclencheur côté harnais** : appels répétés `adb shell -T` sans donnée
   stdio (stdin hérité du processus parent, pas de `-n`) ; `adb shell -n`
   (ne pas lire stdin) est accepté par ce client et 80 appels de contrôle
   `shell -T run-as … cat` avec `stdin=DEVNULL` n'ont produit aucun crash
   (`codes {1: 80}`, seul le fichier absent explique le code 1). Le site
   exact d'allocation qui échoue
   dans adb n'est pas prouvé (pas de dump mémoire), mais la classification
   client/adb et l'exception `bad_alloc` sont établies.

### Correctif harnais

`tools/cache_oracle.py` :
- `is_adb_crash(returncode, stderr)` classe `0xC0000005/0xC0000409/0xC00000FD/
  0xC0000374` et `bad_alloc`/`libc++abi` (codes Python signés ou non) ;
- `run()` passe `stdin=subprocess.DEVNULL` quand `data is None` ;
- `app()` ajoute `-n` pour les commandes sans données (les écritures `cat >`
  gardent stdin) ;
- `retry()` : sur crash adb, redémarre le serveur (`kill-server`,
  `start-server`), journalise sur stderr, puis réessaie (5 tentatives bornées) ;
- tests `tools/test_cache_oracle_retry.py` : 2/2 OK.

## 3. Méthode Blood (dépôt `anomalyco/blood`)

Clone local d'analyse : `E:\temp\opencode\blood` (commit `1ea0c99`,
préparation v0.0.29 ; binaire installé 0.0.28 `#de7e0ab5`).

### Principes extraits

- **Invariants d'architecture** (`docs/invariants.md`) : « Stop instead of
  hacking », ne pas dupliquer/miroir un analyseur ou un invariant, pas de
  caches/clés maison, pas de knob de contournement non suivi, correction à la
  racine et tests du propriétaire canonique.
- **Vérification** (`docs/guide/testing.md`) : assertions ; tests à graine
  `(seed: u64)` et tape `(seed, mut t: std.Tape)` avec shrinkage/replay/fuzz ;
  `pkg/verify` : `verify.property`, `verify.check`, `Model/Spec` avec
  `explore`/`liveness`/`conform`/`refine`, verdicts **Proved / Bounded /
  Sampled / Violated / Unknown**, `ReachTracker` contre les passes vacues,
  mutation `verify.breaks`, `simulate`/`campaign`.

### Issues Blood consultées et application

| Issue | Enseignement | Application HX54/HX57 |
|---|---|---|
| **#9043** (governance) | lier claim ↔ preuve, exposer les frontières inconnues, péremption des preuves | `hx54_replay.py` émet désormais `claim`, `verdict: Bounded`, `scope`, `not_checked` et SHA256 de `hx54.trace`/`p4.json` |
| **#8110** (invariants inductifs) | `Spec.induct` absent en 0.0.28 ; un passage borné n'est pas une preuve illimitée | nos contrôles restent **Bounded**, limites explicites (`io-adaptive`, déterminisme inter-runs, logits, KV) |
| **#11705** (diagnostic multi-propriétés) | identifier précisément la propriété/étape en échec | labels Blood préfixés `lineN` pour V/R/M ; erreurs d'adaptateur avec numéro de ligne |
| **#13630** (conformance numérique ML) | les smoke tests ratent les quasi-égalités/arrondis | HX54 garde la garde de marge top1/top2 et la comparaison de tokens hors Blood ; ne pas prétendre à une preuve numérique |
| **#12571** (modèles BFS) | état/protocole borné via `Model` | futur modèle Blood du scheduler HX57 (thermique/split/dwell) ; aujourd'hui type 10 + adaptateur borné |
| **#13316/#13559/#13557/#9310/#13702** | limites `conform` SUT linéaire, `--fuzz`/noms courts, tape 64 Mio, replay des fibres | éviter ces pièges dans les tests Blood (pas de SUT linéaire, tests bornés, VM, pas de dépendance au scheduling de fibres) |

### Modifications Blood/HX

- `tools/blood_oracle/main.blood` : types 6–9 HX54, type 10 HX57, **test
  property** `(seed, mut t: std.Tape)` sur les agrégats (8 graines) ; `blood
  check`, `lint`, `test` 7/7, `build` OK.
- `hx54_replay.py` : adaptateur indépendant, métadonnées de preuve/limites ;
  campagne 3 : 36/36 essais complets acceptés.
- `hx57_replay.py` + `test_hx57_replay.py` : adaptateur des décisions de split
  issues du scheduler (sans import dans l'adaptateur) ; 2/2 tests (décisions
  valides pour thermique 0/1/2, 5 mutations rejetées).
- `test_hx54_replay.py` 4/4, `test_replay.py` 2/2, `test_cache_oracle_retry.py`
  2/2, `test_hx54.py` 6/6, `test_scheduler.py` 5/5.

## 4. Reste à faire

- Relancer les 12 essais HX54 manquants (`r5-T4..T7`, `r6-T0..T7`) dans un
  répertoire neuf après ce correctif ; ne pas réutiliser les répertoires.
- Ajouter un modèle Blood `pkg/verify` borné pour HX57 (thermique, split,
  hystérésis/dwell) et un test de conformance du scheduler.
- Vérifier périodiquement les issues Blood (v0.0.29) ; ne pas s'appuyer sur
  `verify.property`/`--fuzz` sans tester le comportement de la version
  installée.
