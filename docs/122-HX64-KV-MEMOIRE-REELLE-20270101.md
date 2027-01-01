# 122 — HX64 : mémoire KV réellement allouée avant tout portage LastKV

Date : 2027-01-01. Source : logs réels de `com.hexora.harness` sur CPH2747
(officiel et HX63), sans modification de configuration.

## 1. Constat : le KV est déjà paginé et alloué à la demande

Le moteur officiel et HX63 activent déjà `paged KV` avec des pages de 256 cellules.
Extraits réels au démarrage (contexte 16 384, `kv=q8_0/q8_0`, `kv_paged=1(256/2)`) :

```text
MoE memory plan: budget=10000MB ctx=16384 kv=q8_0/q8_0 dkv=f16/f16 kv_paged=1(256/2)
  kv_stream=0 extra_ctx=77.2MiB ...
llama_kv_cache: paged KV enabled: page_size = 256, pages = 2/64
  (512/16384 cells, 1 groups), initial = 0.66 MiB (full = 21.25 MiB),
  K (q8_0): 0.66 MiB, V (q8_0): 0.00 MiB
llama_kv_cache: paged KV enabled: page_size = 256, pages = 2/9
  (512/2304 cells, 1 groups), initial = 2.50 MiB (full = 11.25 MiB),
  K (f16): 1.25 MiB, V (f16): 1.25 MiB
```

Une autre config HX63 (runtime `cache=130 prefetch=2`, 5 groupes) montre :

```text
paged KV enabled: page_size = 256, pages = 2/64
  (512/16384 cells, 5 groups), initial = 5.31 MiB (full = 170.00 MiB),
  K (q8_0): 2.66 MiB, V (q8_0): 2.66 MiB
```

Conclusions mesurées :

- Le moteur ne réserve pas 320 Mio de KV BF16 à l'avance : seules **2 pages**
  (512 cellules) sont allouées au démarrage, soit **0,66–5,31 Mio** selon le groupe.
- Le KV est en **q8_0**, pas en BF16 ; la capacité pleine 16K est bien plus faible
  que les 320 Mio BF16 du calcul théorique (21,25 Mio pour un groupe, jusqu'à
  170 Mio pour 5 groupes dans l'essai HX63).
- `extra_ctx` du plan mémoire vaut **77,2 Mio** pour le contexte 16K.
- Réduire la longueur maximale de 16K à 2K ne libère donc pas 280 Mio au démarrage :
  les pages non utilisées ne sont pas allouées. Le gain éventuel serait plafonné à
  la différence de capacité pleine et n'apparaîtrait que si le contexte dépasse
  réellement 2K.

## 2. Conséquence pour HX64

La première étape recommandée (mesurer le KV réel) **infirme la prémisse** « le
moteur réserve 16K alors qu'on utilise 2K ». La gestion dynamique KV est déjà
présente sous forme de pagination à la demande ; un chantier HX64 « libérer le KV
inutilisé » n'est pas prioritaire en l'état.

LastKV reste une piste mémoire à long terme mais exige des poids rétrofités et des
opérations nouvelles ; il ne s'applique pas au GGUF actuel sans portage.

## 3. Suite utile

- Mesurer la croissance réelle des pages KV et leur libération après requête sur
  plusieurs contextes (2K, 4K, 8K, 16K), puis vérifier si les pages sont rendues ou
  seulement réutilisées.
- Concentrer HX63/HX64 sur les lectures UFS, la prédiction d'experts et la
  stabilité des tokens (divergence entropie P0) avant de toucher au KV.
- Ne pas modifier les quantifications Q4_K/Q6_K/Q4_0 ni les sauvegardes.
