# HX57 — prototype hors appareil (parqué)

Ce dossier contient uniquement un prototype Python **hors moteur** validant
les règles de décision HX57 avant toute intégration native :

- `scheduler.py` :
  - `CostModel` à deux termes inspiré `memoirMd/governor/cost_model.py`
    (`tps = 1/(octets/bw_eff + n_ops*c_par_op)`), calibration EMA par
    backend, reset si driver/thermique change ;
  - `HardwareState` : garde thermique/mémoire (`thermal_status >= 3` ou
    `MemAvailable < 768 Mio` → arrêt), plafonds CPU/GPU (`>= 2` → 1 cœur
    prime, GPU interdit) ;
  - `Scheduler` : split dynamique des experts MoE (HTP/GPU/CPU) par coût
    `T_attente + T_lecture + T_transfert + T_calcul + T_sync`, hystérésis,
    dwell time, bascule d'urgence thermique ;
  - garde de marge : `margin < tau` → `reference_recompute` (jamais modifier
    arbitrairement le token) ;
  - `combine_partials` : somme dans l'ordre fixe des rangs d'experts.
- `test_scheduler.py` : 5 tests unitaires (`python -B test_scheduler.py -v`).

Aucun lien avec le moteur ni le téléphone ; constantes historiques
(`32.4 GB/s`, `204 µs/op`) à recalibrer sur CPH2747 avant tout usage.
Déclenchement uniquement après clôture HX54 et gates H1/H2/H3 de `docs/90`.
