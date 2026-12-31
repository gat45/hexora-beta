# 84 — HX50C : harnais C0–C6 paramétré + vérification native — 2026-12-31

## 1. Deux pièges corrigés avant la campagne

### Piège 1 — `runtime.json` écrase les variables d'environnement
`moe_runtime.cpp` (Android) impose :
- `LLAMA_MOE_LOOKAHEAD_PREFETCH` / `_DEPTH` depuis `runtime.json .prefetch` ;
- `LLAMA_MOE_PREFETCH_REFRESH` depuis `runtime.json .refresh` ;
- `LLAMA_MOE_SHARED_PF_DEC_POOL` depuis `runtime.json .shared_pf_dec_pool` ;
- `LLAMA_MOE_PREFILL_DEC_RAM_HIT` depuis `runtime.json .prefill_dec_ram_hit`.

Écrire seulement `debug_env.properties` était donc insuffisant : avec
`{"prefetch":0,"cache_slots":132}`, C1/C2/C4/C5 retombaient sur
`lookahead-prefetch: off (LLAMA_MOE_LOOKAHEAD_PREFETCH=0)`, même avec
`LLAMA_MOE_LOOKAHEAD_PREFETCH=1` dans l'env.

`tools/cache_oracle.py` génère maintenant **les deux** surfaces cohérentes via
`build_env(profile)` + `build_runtime(profile, cache_slots)` :

| Profil | `.prefetch` | `.refresh` | `.shared_pf_dec_pool` | momentum env | `.prefill_dec_ram_hit` |
|---|---:|---:|---|---:|---:|
| C0 | 0 | 0 | false | 0 | false |
| C1 | 8 | 0 | false | 0 | false |
| C2 | 8 | 0 | false | 1 | false |
| C3 | 0 | 0 | true | 0 | false |
| C4 | 8 | 0 | true | 1 | false |
| C5 | 8 | 1 | true | 1 | false |
| C6 | — | — | — | — | **rejeté** |

C6 (`protection des experts de décodage pendant le prefill`) est **refusé**
par le harnais (`UNSUPPORTED_PROFILES`) tant qu'aucune signature native
distincte de C5 n'est prouvée — impossible de le compter comme un second C5.

### Piège 2 — momentum activé par défaut
C0/C1/C3 imposent explicitement `LLAMA_MOE_LOOKAHEAD_MOMENTUM=0` ;
C2/C4/C5 l'imposent à `1`. La vérification native refuse un run dont la
signature `lookahead-momentum: enabled=...` ne correspond pas.

## 2. Vérification native et readback

- `configuration()` relit le fichier après écriture (normalisation CRLF/LF) et
  échoue en cas de contenu inattendu.
- `moe_log` écrit dans le fichier de trace les signatures de configuration :
  `lookahead-prefetch: on/off`, `lookahead-momentum: enabled=`, `prefetch-refresh: enabled=1`,
  `shared-pf-pool: active`.
- `verify_native_profile()` rejette le run avant sauvegarde si :
  - lookahead demandé mais natif `off` (ou inverse) ;
  - momentum demandé `1` mais natif `0` (ou inverse) ;
  - refresh demandé `1` mais `prefetch-refresh: enabled=1` absent ;
  - pool partagé demandé mais `shared-pf-pool: active` absent (ou inverse).

Smoke validés (1 prompt × 8 tokens, non benchmark) :
`artifacts/cache_oracle_20261230/profile_smoke_verified.json` :

| Profil | Signatures natives observées | Verdict |
|---|---|---|
| C0 | lookahead off | OK |
| C1 | lookahead on depth=8, momentum enabled=0 | OK |
| C3 | lookahead off, shared-pf-pool active | OK |
| C5 | lookahead on depth=8, momentum enabled=1, refresh enabled=1, shared-pf-pool active | OK |

## 3. Télémétrie PAGER_DECISION complétée (fork `5fbe8510`)

- `memavail_kb` est lu réellement quand `HEXORA_PAGER_TRACE` est actif
  (ex. `1010244` dans le smoke C1 ; `-1` seulement avant le premier tick ou si
  `/proc/meminfo` échoue) ;
- ajout de `shrink_low_kb` et `grow_high_kb` dans les lignes `op` et `decide` ;
- raisons des libérations : `free_next`, `rebalance_free`, `budget_over`,
  `shortage_free`, `pressure_pool` (plus de `reason=-` pour ces chemins) ;
- événement `kind=evict` avec `evicted_experts`, `bytes`, `reason`, `resident`, `budget` ;
- restent à ajouter : `request_id`, `stage2_rebuilt`, `pinned/protected` dans
  la ligne pager, et le coût réel de reconstruction Stage-2.

## 4. Least-Stale — correction de chiffre
Le JSON `least_stale_eval.json` et le doc 83 donnent bien LRU global
**10,11 %** à 3680 slots, contre Least-Stale **23,56 %** (+133 % de défauts
relatifs). Le « 15,2 % » de la réponse précédente était une coquille ; il ne
figure dans aucun artefact.

## 5. Campagne à lancer (prête)

- C0–C5 : 6 configurations × 10 prompts × 6 répétitions = **360 inférences**
  (C6 bloqué, donc 420 prévues initialement ne peuvent être complétées qu'après
  preuve d'un mécanisme C6 distinct).
- Chaque run passe par `cache_oracle.py capture --profile cN`, conserve
  `RT2/S/L`, `pagerlog` (memavail/seuils/raisons/evicted) et les tokens réels
  `return_tokens=true`.
- La campagne complète n'a pas été lancée dans ce tour ; seuls les smokes de
  vérification l'ont été.

## Artefacts
- `tools/cache_oracle.py` : profils C0–C5, runtime.json coordonné, vérification native.
- `artifacts/cache_oracle_20261230/profile_smoke_verified.json`.
- Fork : `exp/htp-warm10-audit-20261230` → **`5fbe8510`**.
