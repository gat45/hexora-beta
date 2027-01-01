# HX64 — mémoire KV et harnais (2027-01-01)

Périmètre : `hexora-hx59b` uniquement. Aucun fichier de `Mobiinfer-Fix-hx59b` modifié.

## Mesure du KV actuel

- `QwenEngineHost.kt` charge le moteur avec `CONTEXT_SIZE = 16384` fixe.
- Modèle Qwen4 : 40 couches = 30 GDN (état récurrent O(1)) + 10 couches d'attention complète.
- KV BF16 des 10 couches d'attention : environ 20 Kio/token.
  - 16 384 tokens : environ 320 Mio.
  - 8 192 tokens : environ 160 Mio.
  - 4 096 tokens : environ 80 Mio.
  - 2 048 tokens : environ 40 Mio.
- Le streaming KV (`LLAMA_KV_STREAMING=1`) ne libère rien ici : pour 10 couches,
  l'estimation `estimate_flash_streaming_savings()` est nulle (2 copies hôte + 1 couche
  backend > cache actuel). Le mode auto ne s'active d'ailleurs qu'au-delà de 131 072.

## LastKV

- LastKV réduit le KV de 10 couches à 1 couche donneuse (L27), soit -90 % de KV.
- Il exige des poids réentraînés avec adaptateurs (`mk_rope_a/b`, `mk_nope`, `mv`, `dyn*`).
  Le GGUF Qwen4 actuel n'a pas ces tenseurs : le gain n'est pas applicable sans nouveaux poids.
- Le correctif de rollback du ring buffer ne concerne pas notre cache KV actuel.

## Modification appliquée (harnais)

- `HEXORA_CONTEXT_SIZE` (via `files/debug_env.properties` ou l'environnement) choisit le
  contexte passé à `load()`, borné à 2 048..16 384 et aligné sur 256.
  Valeur par défaut inchangée : 16 384.
- La télémétrie expose `context_size` et `context_size_default`.
- `/api/engines` relaie `contextSize` et l'affiche en détail si différent du défaut.

## Utilisation

```
HEXORA_CONTEXT_SIZE=8192
```

dans `files/debug_env.properties`, puis redémarrer le moteur. Aucun gain tok/s n'est
revendiqué tant qu'il n'est pas mesuré sur CPH2747.
