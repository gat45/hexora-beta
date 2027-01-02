# HX80 — profilage Hexora-Beta

Ce dossier est une livraison de diagnostic sur branche dédiée. Il contient les chemins de code de Hexora-Beta et un visualiseur HTML autonome. Les largeurs statiques comptent les chemins recensés. Aucune durée ni mesure de CPU/GPU/NPU n'est attribuée. Le fichier importé avec des piles repliées fournit ses propres poids, unité déclarée et provenance à vérifier.

- `flamegraph.html` : télécharger et ouvrir localement.
- `paths.json` : points source et révision.
- `capture.py`, `perfetto.pbtxt`, `PROFILING.md` : collecte à exécuter sur PC avec ADB, sans redémarrage moteur.
- `test_capture.py` : 5 tests host avec faux ADB, pas de mesure CPH2747.

Risques ciblés : onNativeSerialized (future non annulée après timeout), files concurrentes, pression mémoire, accès disque et SSE. Les chemins traversant HTTP/Binder/JNI ne sont pas des piles continues. Profilage matériel à faire. Aucune modification du binaire, du moteur ni du téléphone.


## Captures r?elles CPH2747

Voir `real-20270102/` : mesures r?elles CPU/Perfetto/spans/RAM-IO, flame graph interactif (`flamegraph-complet.html`), comparatif (`comparatif.html`), rapport (`REPORT-REAL.md`) et validation navigateur (`browser-validation.json`).
