# Analyse complète des compteurs SSE — Hexora OEM

**Date** : 30 décembre 2026  
**Commit de référence** : `592fd1f`  
**Lié à** : issue #9 (mission 38,6 tok/s, §11 « Corriger définitivement les compteurs »), docs 43/44/19/58

---

## 1. Contexte

Le harnais expose des débits (`decode_tps`, `prefill_tps`) utilisés pour les mesures publiées (13–15 tok/s, sweeps p_min, ABBA HX47, etc.).

Ces chiffres reposent **principalement** sur un compteur client qui compte des **événements SSE**, pas des tokens validés natifs.

Avec DFlash2 (speculative decoding) un chunk SSE peut contenir plusieurs tokens → le débit annoncé peut être biaisé de plusieurs tok/s.

Objectif de référence : reproduire ~38,6 tok/s (MobiInfer v0.5.7 Q4_0 + DFlash2 W=96).

---

## 2. Les deux consommateurs du flux SSE

Le moteur local (`http://127.0.0.1:8080/v1/chat/completions`) est interrogé en streaming par :

| Consommateur | Fichier | Endpoint / usage | Compteur principal |
|--------------|---------|------------------|--------------------|
| **Pont Android** | `android-app/.../BridgeService.kt` → `qwenComplete()` | `POST /qwen/complete` (mesures, UI) | `(contentEvents - 1) * 1000 / decodeMs` |
| **Backend Node** | `backend/src/providers.mjs` → `complete()` | Agent, chat, outils | `timings.predicted_per_second` (natif) + fallback |

Les deux forcent `stream: true` + `stream_options.include_usage: true`.

---

## 3. Compteur du pont (`BridgeService.qwenComplete`) — code exact

```kotlin
var contentEvents = 0
var ttftMs: Long? = null
var firstNs = 0L
var lastNs = 0L

// Boucle SSE :
if (content.isNotEmpty()) {
    val now = System.nanoTime()
    if (ttftMs == null) { firstNs = now; ttftMs = (now - t0) / 1_000_000L }
    lastNs = now
    contentEvents++
    sb.append(content)
}

// Après [DONE] :
val decodeMs = if (ttftMs != null && contentEvents >= 2 && lastNs > firstNs)
    (lastNs - firstNs) / 1_000_000L else null
val decodeTps = if (decodeMs != null && decodeMs > 0)
    (contentEvents - 1) * 1000.0 / decodeMs else null          // ← N-1 intervalles
val prefillTps = if (ttftMs != null && ttftMs > 0 && pt != null)
    pt * 1000.0 / ttftMs else null
```

**Champs renvoyés** :
- `content_events`
- `decode_tps` + `decode_tps_methode: "intervalles_visibles"`
- `prefill_tps` (approx. `prompt_tokens * 1000 / TTFT`)
- `ttft_ms`, `decode_ms`, `total_ms`
- `natif` (télémétrie IPC du processus `:qwen`)

### Biais identifiés

1. **Compte des événements, pas des tokens** : un `delta.content` peut porter 1..N tokens (DFlash2).
2. **N-1 intervalles** : le dernier token n’a pas d’intervalle suivant.
3. **Exclut les coûts internes** : verification/rollback draft, copies, syncs DSP, expert wait, etc.
4. **`prefill_tps` approximatif** : mélange vrai prefill et temps jusqu’au 1er token visible.
5. Les chiffres historiques (docs 19, 44, 58, issue #9) utilisent ce compteur.

---

## 4. Compteur du backend (`providers.mjs`)

Le backend parse déjà les timings natifs du stream :

```js
const t = chunk.timings || {};
const d = pos(t.predicted_per_second ?? chunk.tokens_per_second);
if (d !== null) { decodeTps = d; timingTps = d; }
const p = pos(t.prompt_per_second) ?? (... prompt_n / prompt_ms ...);
```

Il expose :
- `tokensPerSecond` (priorité au timing natif)
- `metrics.decode_tps` / `prefill_tps` / `ttft_ms`
- Fallback `usage.completion_tokens / durationMs`

**Avantage** : quand le moteur envoie `timings.predicted_per_second`, le backend l’utilise.  
**Limite** : le pont Android **ignore** ces timings et recalcule à partir des événements SSE.

---

## 5. Télémétrie native (`:qwen`)

Le pont ajoute :

```kotlin
runCatching { o.put("natif", JSONObject(QwenProcessClient.telemetry(...))) }
```

Contient les compteurs réels (expert_pread_bytes, expert_wait_ns, etc.) mais **n’est pas utilisée** pour calculer le `decode_tps` principal.

---

## 6. Tableau de synthèse

| Compteur | Source | Mesure réelle | Fiabilité pour 38,6 tok/s |
|----------|--------|---------------|---------------------------|
| `decode_tps` pont | `(contentEvents-1)×1000/decodeMs` | Événements SSE visibles | Faible (biais DFlash2) |
| `predicted_per_second` backend | Champ `timings` moteur | Tokens prédits serveur | Meilleure |
| `completion_tokens / total_ms` | Usage + chrono client | Tokens déclarés / temps total | Moyen |
| Télémétrie `:qwen` | IPC | Experts, wait, pread… | Diagnostic uniquement |

---

## 7. Recommandations (priorités)

1. **P0** — Faire que le pont expose et privilégie les timings natifs (`predicted_per_second`, `prompt_per_second`) renvoyés dans le stream.
2. **P0** — Ajouter un compteur indépendant côté `:qwen` (horloge monotone, tokens **validés**, frontières de lots DFlash2).
3. **P1** — Dans chaque réponse JSON du pont :
   - `decode_tps_sse` (méthode actuelle)
   - `decode_tps_natif`
   - `decode_tps_e2e`
4. **P1** — Corriger les scripts de sweep (`qwen_pmin_sweep.py`) pour ne plus mélanger prompt eval time et eval time.
5. **P2** — Documenter clairement dans les docs 44/58 et l’issue #9 quel compteur a été utilisé pour chaque chiffre publié.

---

## 8. État actuel observé

- Docs 19 / 44 / 58 et issue #9 : chiffres ~10–16 tok/s basés sur le compteur pont.
- Le vrai débit natif peut différer de plusieurs tok/s selon le comportement de DFlash2 et le chunking SSE.
- Aucune mesure nouvelle sur appareil dans ce rapport (analyse de code uniquement).

---

## 9. Actions proposées

- [ ] Patch pont : lire et exposer `timings.predicted_per_second` en priorité.
- [ ] Compteur natif validé dans le processus `:qwen`.
- [ ] Tests unitaires sur les formules (N-1, edge cases 0/1 token, [DONE] absent).
- [ ] Mise à jour des scripts de benchmark et des docs.
- [ ] Rejeu ABBA des configs historiques avec les trois compteurs en parallèle.

---

*Rapport d’analyse de code (HEAD `592fd1f`). Pas de nouvelle mesure matérielle. À mettre à jour une fois les correctifs appliqués.*
