# Scripts campagne cache40 (2026-12-30)

- `run_cache40_campaign.py` : campagne CPH2747 32/80/160 slots x single/multi x 5 modes, DFlash2, vrais tokens via POST /completion (return_tokens=true), seed=42, temperature=0, n_predict=32, logcat streaming 32M, manifestes hx47_compare pour hx47_cache_compare.py.
- `rerun_cache40_invalid.py` : relance ciblée des sessions dont les logs HX47P étaient tronqués par le quota logcat Oplus (streaming 32M/64M, trace fichier HEXORA_HX47_TRACE_FILE).
- `tests_cache40.sh` : tests hôte WSL (960 cas coopératifs, cache 2/32/80/160, 480 lectures records, tests Python).

Note : un premier script d'essai utilisait des tokens reconstruits depuis le texte ; il a été écarté (non publié) et remplacé par les vrais IDs retournés par /completion.
