# 130 — Audit des branches HX65 Blood/UFS (2027-01-01)

Périmètre : lecture des branches publiées, compilation du test C++ isolé, vérification
Blood 0.0.28. Aucun build Android HX65 n'a été lancé car aucune modification de moteur
n'est présente dans les branches (voir §1–§2). Appareil laissé sur l'APK officielle.

## 1. Mobiinfer-Fix `codex/hx65-blood-ufs-20270101` = `af5ab85c`

`git diff --name-status 229abd76..hx65-blood-ufs` :
```
A  src/hx65-ufs.h       (80 lignes)
A  tests/test-hx65.cpp  (19 lignes)
```
Aucun autre fichier n'est modifié. `git grep hx65` sur la branche ne trouve que ces deux
fichiers ; aucun `CMakeLists.txt` ne référence `hx65-ufs.h` ni `test-hx65.cpp`.

- Le header `src/hx65-ufs.h` n'est **inclus nulle part** dans le moteur, le serveur ou
  l'app Android. `llama-moe-slot-io.cpp`, `-pool.cpp`, `-prefill.cpp`, `-slot.cpp`,
  `-impl.h`, `common/speculative.cpp`, `tools/server/draft-accounting.h` sont **inchangés**
  par rapport à HX64 `229abd76`.
- Conséquence : une compilation Android de cette branche produirait des bibliothèques
  identiques à HX64 ; aucun chemin UFS, zéro-copie, transitions ou double tampon n'est
  activé. Les fonctions `hx65::splits`, `hx65::piece`, `hx65::Transitions` ne sont que
  des helpers non branchés.
- Le test C++ `tests/test-hx65.cpp` compile et passe en isolé (g++ MinGW, `rc=0`) mais ne
  teste que `splits()` et `Transitions` sur des vecteurs synthétiques ; il n'exerce aucun
  code du runtime. Remarque de revue : `Transitions::rank()` exige `last == layer` alors
  que la table est apprise sur `last -> last+1` ; à revoir lors de l'intégration réelle.

Ce qui manque par rapport à l'annonce HX65 : préchargement spéculatif prefill, suivi des
accès MoE DSP, réutilisation du pool de lecteurs, transferts I/O zero-copy, traitement MoE
deux phases, transitions branchées, tests UFS — **tout reste à intégrer**.

## 2. hexora-beta `codex/hx65-blood-ufs-20270101` = `6d762c4f`

- `git diff --name-status hx64-k2w80..hx65-blood-ufs` est **vide** : la branche HX65 est
  strictement identique à la branche `codex/hx64-k2-w80-20270101` (correctif K2/W80),
  elle-même basée sur HX64.
- Aucun fichier HX65/Blood n'est ajouté ou modifié dans cette branche.
- `tools/blood_oracle/` est inchangé depuis son commit parent : `main.blood` lignes 41–42
  dit toujours « In the server, zero matches do not increment rollback_rows », le README
  documente l'ancienne convention, `replay.py` n'a pas de selecteur de version v2.
  La correction DFlash2 v2 annoncée n'est **pas présente**.
- Aucun rapport HX65 final n'existe sur cette branche.

## 3. Blood 0.0.28

- Binaire présent : `C:\Users\videl\AppData\Local\Programs\Blood\bin\blood.exe`,
  `blood 0.0.28 (#905363dd, store vintage #b6a0044a)`.
- Sur une copie temporaire de `tools/blood_oracle` : `blood check` → `ok: check`.
  `blood test` → `listed=0 picked=7 executed=1 passed=1 refused=6` ; les 6 refus sont des
  erreurs d'environnement Windows (`clang-23: unable to execute ... linker`, `program not
  executable`), pas un verdict sur le code. Le test Blood n'est donc pas concluant ici ;
  `test_replay.py` n'a pas été exécuté (nécessite l'oracle compilé et le répertoire
  d'archives).

## 4. État réel

| Élément | État vérifié |
|---|---|
| HX65 UFS/transitions dans le moteur | Non intégré (header isolé uniquement) |
| Correction Blood v2 rollback | Absente |
| Compilation Android HX65 | Sans objet tant que rien n'est branché (diffs uniquement 2 nouveaux fichiers) |
| Test C++ HX65 isolé | Compile et passe (helpers seulement) |
| Blood 0.0.28 | Binaire présent, `blood check` OK, `blood test` bloqué par linker Windows |
| Mesures réelles HX65 | Impossibles sans code branché ; référence HX64 toujours valide |

## 5. Prochaines actions

1. Intégrer réellement `hx65-ufs.h` (ou son équivalent) dans `llama-moe-slot-io.cpp`,
   `-pool.cpp`, `-prefill.cpp`, `-slot.cpp` : lecture fragmentée/lecteurs, zero-copy,
   transitions branchées sur le lookahead, deux phases ; ajouter les tests CMake.
2. Corriger `tools/blood_oracle/main.blood`, `replay.py` et `README.md` pour la convention
   DFlash2 v2, puis exécuter les tests Blood sur Linux (ou réparer le linker Windows).
3. Seulement ensuite : compiler l'APK fork, vérifier `direct_ok/direct_fallback`,
   `pf_pub/pf_used/pf_wasted`, `wait_b/hidden`, l'oracle 40 couches et lancer la campagne
   K3/0,70 W=76 avant/après HX65.
