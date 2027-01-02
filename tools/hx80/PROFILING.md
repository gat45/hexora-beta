# HX80 — collecte et instrumentation CPH2747 (SM8850)

Aucun profil physique produit ici. Les tests hôte emploient des fixtures synthétiques. Ne pas convertir leurs poids en performances.

## Utilisation

Le collecteur Python 3.11+ utilise ADB, sans installation d'application ni changement de configuration moteur. Il refuse un modèle autre que CPH2747. Il crée un dossier de sortie neuf. Il collecte des instantanés RAM/PSI/thermique/processus/I/O et les capacités disponibles. Les erreurs et fichiers vides restent visibles. Il peut créer une trace unique sur l'appareil et l'enlever uniquement après égalité SHA-256. Ne pas fusionner plusieurs modes dans une mesure. Ne pas lancer deux campagnes concurrentes. Aucune commande ne redémarre le moteur.

```powershell
python capture.py --adb C:\Android\adb.exe --serial SERIAL --build HX77B_SHA --mode discover --output I:\temps\hx80-discovery
python capture.py --adb C:\Android\adb.exe --serial SERIAL --build HX77B_SHA --mode perfetto --seconds 60 --output I:\temps\hx80-system
python capture.py --adb C:\Android\adb.exe --serial SERIAL --build HX77B_SHA --mode simpleperf --pid PID_QWEN --seconds 60 --output I:\temps\hx80-cpu-qwen
```

Remplacer SERIAL, SHA et PID par les valeurs observées. Démarrer une charge contrôlée dans une autre console pendant chaque fenêtre. Laisser l'appareil au repos avant une série. Exécuter un run profiler OFF séparé. Collecter successivement UI, backend Node et processus :qwen. Vérifier le PID et son heure de démarrage avant/après, APK et bibliothèques Build ID, modèle/quantification/hash, réglages effectifs, température et puissance. La saisie --build est déclarative. Les profils démarrés sans génération sont des profils de repos, pas de decode. Les traces système peuvent contenir des informations privées ; garder locales. Ne pas publier dumps bruts.

## Perfetto / hors CPU

Ouvrir profile.perfetto-trace sur https://ui.perfetto.dev (fichier local). Contrôler stats de perte/écrasement, sources actives, couverture et processus. Les buffers sont circulaires. Réduire la durée ou augmenter après observation de pertes. Événements non disponibles sur Android/SoC : statut INCONNU, pas zéro. Examiner sched, fréquences, block, CPU idle, mémoire et GPU fréquence. Hors CPU : extraire des durées de thread_state séparées par état (Running, Runnable, Sleeping, uninterruptible), sans les ajouter au profil CPU. Un graphe d'attente par pile requiert une capture de piles hors CPU à l'événement ; les seules slices sched ne fournissent pas ces piles.

## Simpleperf

Le collecteur tente le simpleperf présent sur le téléphone. Si les droits ou l'outil manquent, employer le Simpleperf du NDK et app_profiler.py avec l'APK débogable/profileable. Valider --help de la version installée. Garder les symboles non stripés et Build ID du build exact. Pas de root ni désactivation SELinux automatique.

```bash
python report_html.py -i perf.data
python report_sample.py --help
```

Utiliser le rapport HTML natif ou exporter des piles repliées (racine;fonction;feuille poids entier ; un seul événement/unité par fichier). Contrôler le total des échantillons, les symboles inconnus et chaînes tronquées. Les fréquences d'échantillonnage et pertes ne sont pas un temps exact. Le visualiseur HX80 importe ces piles localement. Un fichier importé garde une provenance déclarée.

## Frontières et instrumentation proposée

Utiliser des identifiants requête/epoch et des horloges monotones. Étiquettes courtes et bornées. Ne jamais journaliser prompts, clés ou contenu audio. Ne pas placer une section synchrone ATrace autour d'une coroutine suspendue : utiliser beginAsyncSection/endAsyncSection et cookie unique. Pour C++ Android, ATrace_beginSection/ATrace_endSection via garde RAII sur le même thread, lien libandroid, vérifier API/compilation. Instrumentation désactivable ; aucune modification du moteur dans cette livraison.

| Domaine | Points de trace à ajouter ou vérifier | Test |
|---|---|---|
| UI animation UI | frame, project, draw passes, visibility | 100 cycles de visibilité, jank, allocations |
| Voix | STT start/partial/final/cancel ; TTS start/done/error | 100 écoutes/relectures, stop/rotation |
| Agent | session acquire, buildMessages, complete, tool, release | 100 tours/annulations, pas d'effet double |
| HTTP/SSE | headers, premier fragment, DONE, abort | client lent, EOF, queue bornée |
| JNI / Binder | enqueue, execute, deadline, retour | délai dépassé = pas d'action tardive |
| Serveur | prefill, draft, verify, accept, rollback | tokens proposés/acceptés, hashes |
| MoE | route, lookup, reclaim, pread, publish, wait/fence | slot/epoch, conservation bytes |
| DSP | graph build/submit/resume, RPC/map/unmap, DMA enqueue/wait | durée host vs DSP séparée |
| RAM | PID PSS/RSS/USS, DMA-BUF, zRAM, PSI | allocation ID + propriétaire, plateau après warmup |
| UFS | offset, length, pread duration, cache hit, read amplification | bytes demandés/lus/copiés séparés |

## QNN / HTP

Ne pas assimiler backend Hexagon natif, FastRPC et QNN. Vérifier bibliothèques chargées et backend actif. Pour un modèle QNN réel, consulter les outils QAIRT de la version installée : qnn-net-run --help et qnn-profile-viewer --help. Collecter profil basic puis detailed/optrace uniquement si compatible avec le modèle/context binary et le SDK. Le profiling QNN porte sur ce modèle ; ne pas lancer qnn-net-run sur le GGUF de production. Pour GGML HTP, instrumenter graph dispatch, FastRPC, trace DMA/HMX et temps d'attente existants. Aucun résultat QNN ni cycle HTP n'est fourni par les échantillons CPU seuls.

## Adreno

Découverte Perfetto --query et atrace --list_categories. Activer uniquement les producteurs présents et leurs identifiants de compteurs réellement listés. Dans AGI / Android Performance Analyzer, choisir les compteurs Adreno disponibles (activité, mémoire, débit, fréquence, stalls), capture distincte. Comparer animation UI OFF/ON puis GPU calcul OFF/ON, sans dupliquer les experts. Si le driver masque un compteur, laisser inconnu. Ne pas déduire une bande passante DDR à partir d'une fréquence GPU.

## Sources techniques

- https://perfetto.dev/docs/learning-more/android
- https://perfetto.dev/docs/data-sources/cpu-scheduling
- https://perfetto.dev/docs/data-sources/gpu
- https://android.googlesource.com/platform/system/extras/+/master/simpleperf/doc/android_application_profiling.md
- https://developer.android.com/agi/sys-trace/counters
- https://github.com/qualcomm/qai-appbuilder/blob/main/tools/skills/qai-runner-skill/references/profiling.md
- https://onnxruntime.ai/docs/execution-providers/QNN-ExecutionProvider.html (spécifique au fournisseur ONNX Runtime)
