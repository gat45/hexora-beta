# Validation `HEXORA_DRAFT_P_MIN` et évaluation du moteur HX55–HX62

## 1. `HEXORA_DRAFT_P_MIN` — testé sur l'APK actuelle (libs officielles 0.5.16.1)
Protocole : redémarrage complet entre chaque configuration, `debug_env.properties`
(`HEXORA_DRAFT_P_MIN=0.65` ou `0.30`), warmup 16 jetons, 3 mesures de 128 jetons,
ordre A-B-B-A, prompt identique, config supprimée et application redémarrée à la fin.

| Phase | p_min demandé | médiane decode tok/s | draft acceptés | draft |
|---|---:|---:|---:|---:|
| A1 | 0.65 | 63,73 | 100 % | 108/108 |
| B1 | 0.30 | 60,84 | 100 % | 108/108 |
| B2 | 0.30 | 65,31 | 100 % | 108/108 |
| A2 | 0.65 | 63,78 | 100 % | 108/108 |

- **Aucun gain mesuré** : les compteurs draft sont identiques et les médianes sont dans le bruit
  thermique (60,8–65,3 tok/s).
- Explication dans logcat runtime officiel :
  `MoE runtime: auto draft_p_min=0.30 (cache_slots=84)`
  `draft = .../Qwen4-35B-A3B-Dflash2-Q4_0.gguf (n_max=6 p_min=0.30 ...)`
  Le runtime choisit **déjà automatiquement p_min = 0,30** pour `cache_slots = 84`
  (et non 132 : `moe_window_slots_max=84` avec budget 10 000 Mo et contexte 16384).
- Conclusion : forcer `0.30` n'apporte rien ; `0.65` est de toute façon surchargé par la politique
  auto du runtime officiel. Ne pas modifier la config ; laisser l'auto.
- Mesures utiles : prompt facile de comptage → ~64 tok/s (draft 100 %) ; prompt libre long →
  ~27 tok/s sur 1024 jetons (draft 54 %), chiffres déjà relevés dans docs/113.

## 2. Moteur `Mobiinfer-Fix/codex/hx55-hx62-engine-20270101`
- Branche distante récupérée localement : `bac00852` (« Merge HX61/HX62 with resident HX59,
  opt-in HX56 draft and checkpoint-aware DFlash counters »).
- Diff vs fork HX59 `78d4c0ca` : 11 fichiers (259 insertions) — `moe_runtime.cpp`,
  `qwen4exp.cpp`, `qwen4-ple-prefetch.h`, `server-context.cpp`, compteurs `draft-accounting.h`,
  tests. Elle inclut HX59 (Newton Down, amorçage différé) + HX61 PLE borné + HX62 Universal.
- **Non embarquée dans l'APK** : le build natif Android de ce fork exige le **Hexagon SDK**
  (`HEXAGON_SDK_ROOT`/`HEXAGON_TOOLS_ROOT`, docs/backend/snapdragon + Android-App/README) qui
  n'est pas installé sur cet hôte (`C:\Qualcomm` absent), et les `.so` de cette branche ne sont
  pas publiées comme artefacts. L'APK actuelle reste sur les libs officielles 0.5.16.1
  validées (santé OK, set-of-marks/NDGuard/golden OK).
- Procédure d'intégration ultérieure (sans casser l'APK) :
  1. Sur hôte avec Hexagon SDK 6.7 + QAIRT + NDK 27/CMake 4.1.2, worktree détaché sur
     `hx55-hx62-engine` et `./gradlew :app:prepareJniLibs` (ou assemblage) pour produire
     `libmobiinfer.so` + libs HTP v81 ;
  2. sauvegarder `android-app/app/src/main/jniLibs/arm64-v8a` (déjà ignoré par Git) ;
  3. remplacer uniquement les libs moteur par celles de la branche, vérifier SHA-256, PID, chargement
     v81, `draft_accounting_version=2` dans `/qwen/telemetry` ;
  4. rejouer P4 puis 10 prompts × répétitions, ordre alterné, sur CPH2747, comparer tokens
     et déterminisme avant tout déploiement.
- Verdict actuel : **bloqué faute de SDK Hexagon sur cet hôte**, aucune revendication de gain
  matériel ; les chemins sont prêts (branche, tests hôte, procédure).

## 3. État final
- `debug_env.properties` supprimé, application redémarrée sur config par défaut.
- Backend unique stable, Qwen4 santé OK, budget 10 000 Mo, `MemAvailable` ~1,4–1,5 Go.
- Tests backend 74/74, suites Python OK ; docs/113 pour l'intégration HX55–HX62 et les plafonds
  1024 tokens.
