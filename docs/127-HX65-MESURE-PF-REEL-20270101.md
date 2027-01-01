# 127 — HX65 : premières mesures réelles pf_pub / pf_used / pf_wasted et wait_b

Date : 2027-01-01. Statut : **mesuré sur CPH2747**, APK fork `229abd76` (mêmes libs que le
rapport 125), script collecteur corrigé `fd4f2170` testé et contourné localement.
Appareil restauré ensuite sur l'APK officielle (131 252 732 o), `debug_env.properties`
absent, `runtime.json = {"draft_n_max":3,"draft_p_min":0.7}`, `W=76`, `/health ok`.

## 1. Session réelle K3 / 0,70 (10 prompts, un seul processus, 128 j, /completion)

Environnement : `LLAMA_MOE_DECODE_SPLIT_PROFILE=1`, `LLAMA_MOE_LOG_EVERY_STEP=1`,
`LLAMA_Q4_IO_TIMING=1`, `HEXORA_DRAFT_P_MIN=0.70` (indispensable sur le fork, voir §3).
Température 0, seed 42, cache_prompt=false, ignore_eos=true, 10 prompts du protocole.

Débit par prompt (`native_tps` = 128000/predicted_ms, `validated_tps` = 127000/predicted_ms) :

| Prompt | native tok/s | validé tok/s | ms prédits | étapes |
|---|---:|---:|---:|---:|
| Compte 1→20 | 17,23 | 17,09 | 7 430,9 | 58 |
| Cycle de l'eau | 15,04 | 14,92 | 8 511,0 | 75 |
| Python tri insertion | 14,48 | 14,36 | 8 841,6 | 50 |
| Expédition pôle Sud | 12,86 | 12,76 | 9 951,4 | 86 |
| Étoile vs planète | 12,82 | 12,72 | 9 987,0 | 86 |
| Pain au levain | 13,65 | 13,54 | 9 380,2 | 87 |
| Vingt villes | 14,87 | 14,75 | 8 609,1 | 85 |
| Démo somme 1..n | 13,91 | 13,80 | 9 200,3 | 71 |
| Dialogue astronautes | 13,56 | 13,46 | 9 436,4 | 78 |
| Four seasons (EN) | 15,74 | 15,61 | 8 134,3 | 64 |

Médianes session : **native 14,20 tok/s**, **validé 14,08 tok/s** (somme prédite 89 482 ms,
740 étapes de draft). Les IDs de tokens n'ont pas été comparés en SHA-256 complet dans
cette passe manuelle (seuls des préfixes 12 hex sont dans le JSON brut).

### Véritables compteurs de prélecture (`adaptive-lookahead-summary`)

```
enabled=1 configured=8 final=8 steps=756 tiers=[8:171,4:553,0:32] down=11 up=11 pf_resets=0
pf_pub=17771 pf_used=9570 pf_wasted=8173 (pf_hit=53.9%)
```

- **pf_used / pf_pub = 9 570 / 17 771 = 53,9 %** : les prélectures **servent** plus d'une fois
  sur deux ; `pfhit=0` était bien un compteur inadapté au mode fenêtre.
- **pf_wasted = 8 173 (46,0 % des publications)** : près de la moitié des lectures
  anticipées sont évincées sans être consommées.
- Par étape (756 étapes de la session) : ~23,5 publications, ~12,7 utilisées, ~10,8 gaspillées.
- Interprétation : le prefetch n'est pas inutile, mais son gaspillage est massif ; il faut
  améliorer la prédiction/admission (HX65-C/D) avant de le désactiver (HX65-A reste à faire,
  maintenant que les vrais compteurs sont connus).

### Attente B et I/O (session complète, y compris warmup)

```
decode-split-summary: layers=29811 split=17360 all_hit=12448 all_miss=3
  phase_a=307246 phase_b=41002 io=35759.8ms wait_b=28799.4ms hidden=7016.7ms
decode-split-profile: layers=29811 split=17360 defer_la=1
  A_us/l(pre=10.9 lock=0.2 plan=6.1 launch=12.3 la=0.7 commit=0.2 sum=25.2)
  B_us/s(la=33.0 wait=1659.0 fin=10.6 wr=0.5)
```

Rapporté à la somme prédite des 10 réponses (89 482 ms) :
- `io` = 35 760 ms (**40,0 %**), `wait_b` exposé = 28 799 ms (**32,2 %**), `hidden` = 7 017 ms (7,8 %) ;
- 29 811 couches / 40 = ~745 étapes → **wait_b ≈ 38,6 ms/étape**, `io ≈ 48,0 ms/étape`,
  `hidden ≈ 9,4 ms/étape` (moyenne session ; le prompt prose seul était à 58,2 ms/étape).
- Objectif « wait_b < 30 ms/étape » : il faut retirer ~8,6 ms/étape en moyenne, soit ~22 %
  de l'attente exposée, ou en recouvrir l'équivalent. Les 8 173 lectures gaspillées
  représentent une partie du trafic à récupérer en priorité.

## 2. Ce que ces chiffres établissent

1. Le prefetch prédictif fonctionne partiellement (53,9 % d'utilisation) mais **46 % des
   publications sont perdues** ; c'est un gisement direct (HX65-B/C/D) à mesurer en A/B.
2. L'attente B reste le premier poste individuel : **38,6 ms/étape en moyenne session**
   (32,2 % du temps prédit), avec `hidden` seulement 9,4 ms/étape (recouvrement faible).
3. Le débit de cette session (médiane validée 14,08 tok/s) est cohérent avec les mesures
   officielles/fork précédentes (12,9–17,4 selon prompt) ; aucune régression de compteurs.

## 3. Défauts réels du collecteur corrigé `fd4f2170` (ADB 1.0.32 + CPH2747)

Testé sur l'appareil ; contournements appliqués localement pour obtenir la session ci-dessus :

1. **`adb forward tcp:0` ne renvoie aucun port** avec ADB 1.0.32 (et `--no-rebind` sort rc=1) :
   `ports()` échoue (« forward failed »). Contournement : port libre choisi par socket +
   `adb forward tcp:<port> tcp:8080`, sans `--no-rebind`.
2. **`startup()` rejette le format réel** : les libs officielles impriment
   `n_max=3, n_min=0, p_min=0.70` (la regex attend `n_max=3 p_min=…`), et le log contient
   `W=84 (cache=76 + prefetch=8)` (plan) avant/après `W=76` (effectif) : `windows[-1]`
   prenait 84. Contournement : regex tolérante + `cache=(\d+)` / W de decode-split.
3. **p_min écrasé sur le fork** : `QwenEngineHost` met `HEXORA_DRAFT_P_MIN=0.65` par défaut,
   que le natif fork priorise sur `runtime.json` (mesuré : startup à 0.65 au lieu de 0.70).
   Il faut ajouter `HEXORA_DRAFT_P_MIN=<p>` au `debug_env.properties` de session (y compris
   en phase speed), sinon la validation de configuration échoue.
4. **Campagne officielle bloquée sur `/completion`** : l'APK à libs officielles 0.5.16.1
   (celle restaurée) répond **404** sur `/completion`, `/v1/completions` et `/props` ; seuls
   `/v1/chat/completions` et `/health` répondent. La commande `official-05161-q40` telle
   quelle ne peut pas tourner sur cette installation ; il faut un adaptateur chat (sans IDs
   de tokens bruts) ou porter les compteurs sur les libs fork uniquement.
5. **`parse_profile_logcat` conflit sur `('decode', 0)`** : la session capture le log depuis
   le lancement du processus (warmup inclus) et les index d'étapes se répètent entre warmup
   et première requête (`decode #0` deux fois avec des compteurs différents). La
   déduplication par `(kind, index)` échoue (« conflicting step »). Il faut partitionner par
   requête/epoch (horodatage ou compteur natif) au lieu d'une clé globale.
6. **Oracle 40 couches : échec de parsing trace** : `cache_oracle.parse_trace` lève
   `bad expert -1061818328` sur les traces du build fork `229abd76` (format/contenu de trace
   incompatible ou non initialisé). L'oracle routage/cache n'a donc pas pu être validé sur
   appareil ; la parité numérique des tenseurs reste non testée.
7. `parse_profile_logcat`/`fit` n'ont pas été validés de bout en bout sur logcat réel à cause
   des points 5–6 ; le résumé `adaptive-lookahead-summary` et `decode-split-summary` a été
   extrait directement du logcat filtré par PID.

## 4. Prochaine étape

- Corriger les points 1–6 du collecteur, puis lancer la campagne standard K3/0,70 sur le
  fork (profil + speed) pour obtenir `pf_used/pf_pub`, `wait_b` et débit par prompt avec
  IDs SHA-256 complets et oracle.
- Puis HX65-C/D/E : prédiction par historique de transition, prélecture pendant
  attention/GDN, double tampon A/B ; mesurer `pf_hit`, `pf_wasted`, `wait_b/étape` et
  tok/s à chaque variante. HX65-A (désactivation lookahead) est maintenant justifiée comme
  témoin une fois le collecteur réparé.
- Données brutes : `E:\temp\opencode\hx64_fork_profile_session10.json`.
