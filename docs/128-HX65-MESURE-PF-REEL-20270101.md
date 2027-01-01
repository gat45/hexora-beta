# 128 — HX65 : mesure réelle du prefetch et bugs du collecteur (2027-01-01)

Périmètre : mesure réelle sur appareil + nos analyses, aucun fichier du fork modifié.

## 1. Résultats réels de la session de mesure

| Métrique | Valeur |
|---|---|
| pf_used / pf_pub | 9 570 / 17 771 = 53,9 % |
| pf_wasted | 8 173 = 46,0 % des publications évincées sans consommation |
| Par étape | ~23,5 publications, ~12,7 utilisées, ~10,8 gaspillées |
| wait_b | 28 799 ms sur la session |
| wait_b / temps prédit cumulé | 32,2 % (89 482 ms) |
| wait_b moyen par étape | ~38,6 ms (745 étapes ; certains prompts prose montent à ~58 ms/étape) |
| io | 35 760 ms (40,0 %) |
| hidden | 7 017 ms (7,8 %) |
| Débit médian natif | 14,20 tok/s |
| Débit médian validé | 14,08 tok/s (fourchette 12,72–17,09 selon prompt) |

Conclusion : le prefetch n'est pas inutile (contrairement à ce que pfhit=0
laissait croire — pfhit est inadapté au mode fenêtre). Le gisement prioritaire
est de réduire les 46 % de prélectures gaspillées et/ou de recouvrir wait_b.

Désactiver le lookahead (HX65-A) devient un témoin utile, mais après avoir
réparé le collecteur.

## 2. Bugs réels découverts dans le collecteur corrigé

1. ADB 1.0.32 : `adb forward tcp:0 tcp:8080` ne renvoie aucun port et
   `--no-rebind` sort rc=1 → `ports()` échoue. Contourné par port libre +
   `adb forward tcp:<port>`.

2. `startup()` rejette le format réel : les libs impriment n_max=3, n_min=0,
   p_min=0.70 et le log contient W=84 (cache=76 + prefetch=8) avant W=76 →
   `windows[-1]` valait 84. Il faut lire cache=76 ou le W de decode-split.

3. p_min écrasé sur le fork : `QwenEngineHost` met `HEXORA_DRAFT_P_MIN=0.65`
   par défaut, prioritaire sur `runtime.json` côté fork → la session démarrait
   à 0,65. Il faut ajouter `HEXORA_DRAFT_P_MIN=<p>` dans
   `debug_env.properties` (y compris en phase speed).

4. Campagne officielle bloquée : l'APK à libs officielles 0.5.16.1 répond 404
   sur `/completion`, `/v1/completions` et `/props` ; seuls `/v1/chat/completions`
   et `/health` existent. La commande `official-05161-q40` ne peut pas tourner
   telle quelle sur cette installation.

5. `parse_profile_logcat` échoue sur `('decode', 0)` : le log capturé depuis
   le lancement inclut le warmup et les index d'étapes se répètent →
   « conflicting step ». Il faut partitionner par requête/epoch au lieu d'une
   clé `(kind, index)` globale.

6. Oracle 40 couches non validé : `cache_oracle.parse_trace` lève
   `bad expert -1061818328` sur les traces du build fork 229abd76 ; le
   format/contenu de trace est incompatible ou non initialisé.

## 3. État et livrables

- Appareil restauré sur l'APK officielle (131 252 732 o), `debug_env.properties`
  absent, `runtime.json = {"draft_n_max":3,"draft_p_min":0.7}`, n_max=3
  p_min=0.70 W=76, `/health` ok.
- Rapport : https://github.com/gat45/hexora-beta/blob/main/docs/127-HX65-MESURE-PF-REEL-20270101.md
- Branche : https://github.com/gat45/hexora-beta/tree/codex/hx65-mesure-pf-20270101
- Commit : 5113f4f9
- Données brutes : `E:\temp\opencode\hx64_fork_profile_session10.json`

## 4. Liens avec les autres documents

- Doc 126 (mécanismes UFS/O_DIRECT) : ce document complète les compteurs
  théoriques avec des mesures réelles.
- Doc 127 (HX65-BLOOD) : le collecteur corrigé et les traces réelles sont
  les entrées du plan HX65-BLOOD étape 2 (rejouer les traces).

Aucun fichier du fork modifié, aucun essai appareil supplémentaire.
