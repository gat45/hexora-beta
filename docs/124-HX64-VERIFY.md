# HX64 — Mesurer la vérification DFlash2 sur CPH2747

## Pourquoi les 145 ms restent à attribuer

Le rapport 123 mentionne ~145 ms par étape. Le script qwen_debit_ab.py imprime predicted_ms, predicted_per_second et les propositions et acceptations. Il ne chronomètre pas la vérification isolée.

https://github.com/gat45/hexora-beta/blob/1ebb5da3/docs/123-DEBIT-QWEN4-ECART-CLAIMS-20270101.md
https://github.com/gat45/hexora-beta/blob/1ebb5da3/tools/qwen_debit_ab.py

Dans la base moteur, t_spec_step_start_us est pris avant common_speculative_draft. Le compteur est soldé après common_speculative_accept, avant la suppression finale des positions KV. Une restauration avec continue peut traverser plusieurs appels. La moyenne draft_step_ms_avg ne donne donc pas la durée HTP seule. À K3 en chaîne linéaire, une vérification initiale compte au plus quatre lignes avec l'ancre.

https://github.com/gat45/Mobiinfer-Fix/blob/bac008520b81f77da00b3511331138fb691aab05/tools/server/server-context.cpp#L4407-L4414
https://github.com/gat45/Mobiinfer-Fix/blob/bac008520b81f77da00b3511331138fb691aab05/tools/server/server-context.cpp#L5468-L5481
https://github.com/gat45/Mobiinfer-Fix/blob/bac008520b81f77da00b3511331138fb691aab05/tools/server/server-context.cpp#L6032-L6072
https://github.com/gat45/Mobiinfer-Fix/blob/bac008520b81f77da00b3511331138fb691aab05/tools/server/server-context.cpp#L6105-L6165
https://github.com/IPADS-SAI/Mobiinfer-Android/blob/v0.5.16.1/docs/mobiinfer-negative-results.md

## Expérience isolée

Compiler et déployer séparément le moteur HX64 et le harnais debug de test avec le modèle d'origine. Le moteur part de HX55–62 pour disposer des compteurs v2 sans la branche entropie HX63. Il diffère des bibliothèques officielles du rapport 123. Les mesures comparent les modes du même fork. Ne pas attribuer les écarts avec le rapport 123 au seul K.

https://github.com/gat45/Mobiinfer-Fix/tree/229abd76b5fa65e3df87a05f271fe7a36fc97624
https://github.com/gat45/hexora-beta/tree/codex/hx64-verify-20270101

    python tools/test_hx64.py
    python tools/test_hx64_campaign.py
    python tools/hx64.py --adb C:/Android/adb.exe --serial 3B15BK0067A00000 --out HX64-neuf

Le lanceur nécessite run-as, une application configurée et un dossier neuf. Il arrête puis relance com.hexora.harness entre cellules et la laisse arrêtée. Aucune écriture de runtime.json. Refus de remplacer debug_env.properties. Les paramètres de test et traces portent le périmètre du processus de test. Conserver les captures hors Git. Les ajouts mémoire locaux hexora-hx59b ne sont pas inclus. Le contexte est demandé et contrôlé à 16384, fenêtre moteur attendue 76. Si la géométrie change, la comparaison doit être réexaminée.

Par défaut K3, K2, K4 et K5 à p_min 0,70. Option --full pour croiser ces K avec 0,60 à 0,80 par pas de 0,05. Option --baseline-only pour K3. Chaque phase alterne l'ordre sur six répétitions de dix prompts, P4 premier, 128 tokens forcés, seed 42, température zéro. Le premier P4 de profilage et les neuf autres sorties du témoin servent de références. Arrêt sur divergence des IDs, modèle différent, changement PID ou échec de l'oracle. La phase profile synchronise la cible et contrôle RT2/L/S/HX47W sur 40 couches. Elle valide le routage et la comptabilité cache, sans comparer les valeurs des tenseurs. La phase speed omet ces sondes. Seule speed sert à comparer le débit.

## Lecture des fichiers

- summary.json donne les médianes natives 128000/predicted_ms et hors premier token 127000/predicted_ms, et la médiane des gains appariés par prompt et répétition.
- profile.json donne la moyenne pondérée par appel pour plain, verify et replay par largeur. target_ms additionne la durée hôte de llama_decode et l'attente de synchronisation. sync_ms en est une composante. Ce temps inclut la gestion CPU et les E/S sur le chemin critique. Ce n'est pas un compteur de cycles DSP. io_wait_ms décrit le compteur moteur qui peut se recouvrir avec le calcul. Ne pas l'additionner à target_ms.
- Les médianes de draft, sample, restore et trim portent sur les totaux par requête. logical_step_ms résume les moyennes par étape du serveur. Ces agrégats n'ont pas le même dénominateur. Les JSON par prompt conservent les temps bruts, rejets et restaurations.
- Les mesures hors appareil sont des tests synthétiques. Aucun résultat de performance Android ni de parité numérique n'est acquis.
