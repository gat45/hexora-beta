# HX80 — Captures réelles CPH2747 (CPU, attente, spans, RAM/IO)

Date 2027-01-02. Branche dédiée `codex/hx80-real-traces-20270102`. Aucune mesure n'est inventée : chaque chiffre vient des fichiers de capture listés dans `measurements.json`.

## Capture

- Appareil : CPH2747 (SDK 36), APK tracée SHA-256 `6b88fc64563f65a2c372171227c4a9778a69ff6ed7de12a2fc5fd6869d3ba636`.
- Charge : 4 prompts x 32 jetons par phase (CPU puis attente), puis arrêt moteur propre.
- Profils : Simpleperf CPU `-p :qwen --call-graph fp -f 500 --duration 18` ; Perfetto 15 s (sched, blocked_reason, freq/idle, binder, fence, kgsl, dmabuf_heap, meminfo, vmstat) ; spans JSONL Android + backend Node + natif C++ (`hx_trace.h`).

## Mesures réelles

| Élément | Valeur |
|---|---|
| Simpleperf | 4 949 échantillons, 0 perdu, 595 piles repliées ; perf.data 2360946 o |
| Perfetto | trace 11389784 o |
| Spans | 51517 événements, 0 avertissement ; {&#x27;ANDROID&#x27;: 149, &#x27;MOBIINFER&#x27;: 10, &#x27;BACKEND&#x27;: 108, &#x27;NEXUS&#x27;: 2, &#x27;MOE&#x27;: 26932, &#x27;STORAGE&#x27;: 24316} |
| tok/s CPU (4 prompts) | 16.037, 9.286, 16.582, 13.221 |
| tok/s attente (4 prompts) | 18.083, 10.079, 16.089, 13.829 |
| Hashes tokens identiques entre phases | True |
| Backend | session 201, message 200 / DONE=True |

### Spans par couche

| Couche | Phase | n | Total ms | p50 ms | p95 ms | max ms |
|---|---|---:|---:|---:|---:|---:|
| ANDROID | cpu | 8 | 136.585 | 0.0 | 0.0 | 136.585 |
| ANDROID | wait | 141 | 9383.373 | 1.869 | 61.036 | 3004.075 |
| BACKEND | cpu | 38 | 18216.118 | 10.143 | 1286.107 | 8708.588 |
| BACKEND | io | 70 | 8760.618 | 0.374 | 3.306 | 8708.204 |
| MOBIINFER | cpu | 8 | 12024.585 | 95.613 | 4063.566 | 7362.543 |
| MOBIINFER | wait | 2 | 9150.403 | 2041.91 | 2041.91 | 7108.493 |
| MOE | cpu | 21038 | 36106.474 | 1.202 | 3.991 | 96.349 |
| MOE | wait | 5894 | 9046.822 | 1.55 | 3.18 | 6.712 |
| NEXUS | cpu | 2 | 8707.019 | 0.305 | 0.305 | 8706.714 |
| STORAGE | io | 24316 | 110374.307 | 4.215 | 10.81 | 47.801 |

### RAM / I/O

| Métrique | Avant | Après |
|---|---:|---:|
| qwen VmRSS Ko | 279208 | 192800 |
| qwen VmHWM Ko | 650176 | 650176 |
| backend VmRSS Ko | 51052 | 39012 |
| MemAvailable Ko | 2025204 | 10196152 |
| qwen read_bytes delta | 35324030976 o | |
| qwen write_bytes delta | 9289728 o | |

## Configurations (statuts séparés)

| Configuration | Débit | Source | Statut |
|---|---:|---|---|
| HX65 R00 | 13.88 | mesure utilisateur (archive HX80) | mesuré ailleurs |
| HX77-B moyenne B | 13.876 | campagne A/B/B/A utilisateur | mesuré ailleurs |
| MobiInfer v0.5.16.1 officielle | 15.12 | baseline utilisateur | mesuré ailleurs ; session partiellement distincte |
| RVS | 0.79 | rapport historique non reproduit | non reproduit |
| Nexus-Hexora | indisponible | profil physique indisponible | inconnu |
| Hexora-NPU-GPU | indisponible | profil physique indisponible | inconnu |
| Fork trace HX79 — profiler actif 32 jetons | 14.933 | cette capture CPH2747 (phases CPU+attente) | mesuré ici ; non comparable aux campagnes 128 jetons |
| GENESIS ON | indisponible | aucune trace Nexus/GENESIS physique | non mesuré |
| GENESIS OFF | indisponible | aucune trace Nexus/GENESIS physique | non mesuré |

## Indisponible / non mesuré

- **psi_memory** : Permission denied (lecture non-root) ; non relance en root dans cette capture
- **gpu_busy_percentage** : non expose par /sys/class/kgsl/kgsl-3d0/gpu_busy_percentage (vide)
- **gpu_clk** : non expose par /sys/class/kgsl/kgsl-3d0/gpuclk (vide)
- **qnn_profile** : qnn-net-run / qnn-profile-viewer absents ; bibliotheques QNN presentes dans /odm/lib64/AIMotion
- **genesis_profile** : Nexus/GENESIS profil physique indisponible ; aucune mesure avec/sans GENESIS inventee
- **ui_render_trace** : marqueurs de rendu/animations GENESIS non integres et non captures dans cette passe

## Limites

- Profiler actif : les tok/s de cette capture ne remplacent pas une campagne 128 jetons profiler OFF.
- Les symboles kernel Simpleperf sont partiels (`kallsyms` adresses zéro) ; les piles user-space sont résolues via symfs des bibliothèques de l'APK.
- Le flame graph importe des piles repliées réelles et des spans parent/enfant ; ce n'est pas un échantillonnage continu à travers HTTP/Binder/JNI.
- Comparaison avec/sans GENESIS : impossible sans profil physique Nexus/GENESIS ; marquée non mesurée.
- Traces brutes conservées localement uniquement ; empreintes SHA-256 dans `measurements.json`.
