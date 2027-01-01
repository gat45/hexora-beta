# 136 ? HX66 : anticipation des lectures, sch?mas et priorit?s r?vis?es

Date : 2027-01-01. HX65 reste d?sactiv? par d?faut. Les chiffres ci-dessous proviennent
des rapports 131?134 (CPH2747, K3/0,70/W76).

## 1. D?composition des co?ts ? 10 prompts / 728 rounds

```
Lecture UFS      34.28 s  |###################| 38.5 %
Attente expos?e  29.86 s  |#################  | 33.5 %
IO recouverte     6.81 s  |####               |  7.7 %
Copie CPU         2.49 s  |#                  |  2.8 %

Temps total      89.05 s
```

Les compteurs se recouvrent et ne s'additionnent pas. La lecture UFS co?te ~13,8? le
temps de copie CPU : le z?ro-copie RPCMEM (~3 % du co?t direct) passe en P2.

| Optimisation | Potentiel | Priorit? |
|---|---|---|
| R?duction des lectures inutiles | ?lev? | P0 |
| Pr?diction des d?fauts de cache | ?lev? | P0 |
| Recouvrement UFS/HTP | ?lev? | P0 |
| R?duction des allocations DMA-BUF | ?lev? (RAM) | P0 |
| Adaptation DFlash2 | ? mesurer | P1 |
| Z?ro-copie RPCMEM | ~3 % du co?t direct | P2 |
| Augmentation des lecteurs | Aucun gain d?montr? | Suspendre |

## 2. Boucle pr?dictive HX66

```
ETAPE N
   +-- Historique des experts
   +-- Etat du cache
   +-- Transitions inter-couches
   +-- Pression RAM / DMA-BUF
   +-- File UFS
   +-- Acceptation DFlash2
   v
PREDICTION CPU / GPU
   N+1 experts imminents | N+2 prochaines lectures
   N+4 risque de saturation | N+8 risque d'eviction
   v
ORACLE DE COUT HEXORA
   Temps de lecture, probabilit? d'utilisation, co?t d'?viction,
   ?ch?ance HTP, co?t du prefetch
   v
ORDONNANCEUR
   1. Prot?ger les experts imminents
   2. Annuler les prefetch non rentables
   3. Prioriser les lectures urgentes
   4. Recouvrir lecture et calcul
   5. Respecter le budget RAM
   v
ETAPE N+1 -> MESURE / RECALIBRATION
```

Mod?le shadow CPU d?j? valid? (707 ?tapes) : `T_STEP = 70,86 + 4,10?TOK + 0,96?MISS`,
RMSE validation 6,30 ms, MAE 4,29 ms, P95 11,30 ms ; dur?e m?diane 116,60 ms,
P95 182,90 ms, max 381,50 ms. Il faut d?sormais pr?dire `MISS` avant la demande HTP
(et non seulement expliquer la dur?e observ?e).

## 3. Budget m?moire

```
7 Go  |##############......| Objectif bas
8 Go  |################....| Objectif nominal
9 Go  |##################..| Zone de vigilance
10 Go |####################| Plafond strict
```

Mesures : DMA-BUF syst?me 8,76 Go (8,36 Gio selon passe), PSS `:qwen` 283 Mio,
SwapPSS 257 Mio. L'estimation ? 9,05 Go ? additionne des DMA-BUF globaux et du PSS :
risque de double comptage, **la RAM moteur exacte n'est pas encore attribu?e**.
Priorit? : retrouver les configurations historiques 7?8 Go avant d'allouer au pr?dicteur.

## 4. Potentiel de performance (r?f?rence 13,835 tok/s, 33,5 % d'attente)

| Attente UFS supprim?e | D?bit th?orique |
|---|---:|
| 25 % | 15,10 tok/s |
| 50 % | 16,62 tok/s |
| 75 % | 18,48 tok/s |
| 100 % | 20,81 tok/s |

L'UFS seule ne suffit pas pour 40 tok/s : il faudra aussi r?duire calcul, v?rification
DFlash2 et synchronisation.

## 5. Red team ? points r?siduels et premier diagnostic

- **`copy_bytes / bytes = 2`** : cause probable identifi?e dans
  `src/llama-moe-slot-io.cpp` : `io_direct.copy_bytes` est incr?ment? une fois dans
  `readv_span_direct` (ligne 1898) et une seconde fois via `unit_io[].copy_bytes` dans
  le chemin chunk-steal (ligne 4309) ? double comptage du m?me volume ; ? corriger
  (propri?taire unique du compteur) et ? re-mesurer.
- Pr?dicteur : n'utiliser que des informations disponibles avant l'?tape ; validation
  temporelle ? faire aussi sur des prompts enti?rement inconnus.
- Co?t DMA-BUF ? attribuer pr?cis?ment par moteur (pas d'addition DMA-BUF global + PSS).
- Auditer les r?gressions/performances historiques des 8 d?p?ts (Hexora, Hexora-NPU-GPU,
  ToRc-Android, Inkling-2-Mini, Hexora-OEM, Nexus-Hexora, Hexora-beta, Mobiinfer-Fix).
- Identit? des tokens ? oracle num?rique 40 couches ; Blood v2 reste ? tester sous
  Linux/WSL ; le GPU ne doit pas aggraver la contention DDR.
- Comparaison HX66 : CPU shadow, puis GPU asynchrone uniquement si co?t total < gain,
  puis ordonnanceur adaptatif ; campagne finale 10 prompts ? 6 r?p?titions ABBA +
  oracle 40 couches.
