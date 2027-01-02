# 152 — HX78 : corrections restantes (backend, Android, harnais) et test CPH2747

Date 2027-01-02. Branche `codex/hx65-bugs-todo-20270101`, sans fusion de sauvegardes.

## Corrections appliquees

| Axe | Correction | Preuve hote |
|---|---|---|
| Annulation taches natives Android | `QwenEngineHost`: file native bornee (32), admission limitee (8), `Future.cancel(false)` + expiration avant execution, annulation de generation coalescee, `resetTelemetry` verifie la generation. | Compilation Kotlin Gradle |
| Fuites DMA-BUF | `shutdownBlocking()` appelle `shutdown()` natif a la destruction du service `:qwen` (`QwenProcessService.onDestroy`), cache natif libere ; telemetrie `dmabuf` (fds, octets) exposee. | `GET /qwen/telemetry` sur CPH2747 |
| Verrou exclusif campagnes | `campaign_lock()` par appareil, refus des campagnes concurrentes, recuperation d'un verrou perime (PID mort), suppression seulement par le proprietaire. | `test_hx78_harness.py` |
| Identification arrets moteur | Rapport d'arret avec `gen=` et `pid=`; harnais `check_stop()` exige arret confirme, sans erreur, PID courant; PID verifie a chaque requete. | Test harnais + `/qwen/stop` CPH2747 |
| Reecriture integrale historiques JSON | `JsonStore` journal JSONL append-only + deltas de session; `Agent.save` n'ecrit que le delta (messages ajoutes, champs modifies), compaction au-dela de 512 Kio; lecture rejoue le journal. | Test A05 (1,1 Mo -> delta < 16 Kio) |
| Budget contexte vrais jetons | `trimContext` facture jetons (Unicode/CJK), octets, images et appels d'outils ; budget 6144 jetons / 32768 octets ; coupe par tours complets, rejet si le dernier tour depasse. | Tests A03 + lifecycle |
| Cycle de vie services Android | `OverlayService`: executeurs bornes chat/voix, annulation et deconnexion des connexions actives dans `onDestroy`, callbacks UI supprimes et ignores apres destruction. `QwenProcessService`: arret natif hors thread principal. | Compilation Kotlin Gradle |
| Contention memoire CPU/GPU/NPU | `QwenEngineHost`: garde MemAvailable avant chargement (< 1500 Mo refuse), telemetrie `contention` (memoire, GPU compute, avertissements DDR), avertissement explicite mode GPU experimental avec HTP. | Telemetrie `/qwen/telemetry` |

## Verifications

- Node : 46/46 tests PASS (`agents`, `agent-bank`, `providers-metrics`, `hx78-lifecycle`, `regressions`, `regressions-audit`).
- Harnais : `test_hx64_campaign.py` 15/15 OK ; `test_hx78_harness.py` 9/9 OK.
- APK fork compilee (`gradlew :app:assembleDebug --offline`, BUILD SUCCESSFUL) : `I:\temps\app-debug-hx78-fixes.apk`.
- CPH2747 : installation fork, `/health` 200, `/completion` 16 jetons `validated_tps=14.306`, `draft_accounting_version=2`, telemetrie `dmabuf` + `contention` presentes, `/qwen/stop` = `arret termine [gen=2 pid=15095] : ... OK (stopLocalApi, unload)`.
- APK officielle restauree sur le telephone apres essai.

## Limites

- La contention DDR profonde CPU/GPU/HTP reste mesuree par telemetrie ; aucun reglage moteur natif n'a ete modifie sans campagne A/B/B/A.
- Les allocations DMA-BUF du moteur resident (modele charge) restent visibles dans la telemetrie ; surveiller la pente sur cycles stop/load, pas un instantane.
