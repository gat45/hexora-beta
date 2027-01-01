# 144 ? HX66-PROF-0 : audit du co?t d'instrumentation et contrat natif

Date : 2027-01-01. Branche `codex/hx65-integration-20270101`.

## 1. Gouvernance

- **HX66-A1** (Python) reste la r?f?rence statistique hors ligne.
- **HX66-PROF-0** doit pr?c?der tout compteur natif B1/HX68?HX75 : mesurer le
  surco?t de l'instrumentation elle-m?me avant de l'activer.
- Python reste **hors ligne** (analyse, simulation, entra?nement, export de poids) ;
  le chemin critique t?l?phone est **C/C++ natif** (instrumentation, pr?dicteur,
  cache, ordonnanceur). Aucun Python dans la boucle d'inf?rence.

## 2. Quatre modes et budgets (objectifs, pas mesures)

| Mode | Fonction | Surcharge cible |
|---|---|---:|
| HX-P0 OFF | performance pure | 0 % |
| HX-P1 LIGHT | compteurs agr?g?s | < 1 % |
| HX-P2 TRACE | ?v?nements binaires ?chantillonn?s | < 3 % |
| HX-P3 ORACLE | validation num?rique compl?te | mesur? s?par?ment |

Budget instrumentation (dans les 10 Go, non ajout?) : compteurs 0,25 Mio, ring
4 Mio, historique LES 4 Mio, m?tadonn?es allocations 2 Mio, agr?gation diff?r?e
4 Mio = **14,25 Mio**. Budget pr?dicteur s?par? : **64 Mio max**.

## 3. Contrat binaire (impl?ment? hors ligne dans `tools/hx66_prof0.py`)

- En-t?te 32 octets : `magic "HX66TR01"`, version, mode, capacit?, `lost_events`.
- ?v?nement fixe **40 octets** (`<QIIHHHHIIii`) : `ts_ns`, `type`, `phase`, `layer`,
  `row`, `expert`, `flags`, `request_id`, `epoch`, `value`, `aux`.
- Ring buffer **pr?allou?**, aucune allocation dynamique, aucun formatage texte,
  aucune ?criture disque sur le chemin critique ; les ?v?nements les plus anciens
  sont ?cras?s et compt?s dans `lost_events`.
- 12 types d'?v?nements : `HX66_PLAN`, `PREDICT`, `ADMIT`, `IO_QUEUE`, `IO_START`,
  `IO_END`, `COPY_END`, `READY`, `DEMAND`, `CONSUME`, `EVICT`, `VERIFY`.
- Tests : `tools/test_hx66_prof0.py` **4/4 PASS** (taille 40 o, aller-retour,
  d?bordement compt? + conservation des plus r?cents, volumes/budgets, 12 types).

### Volumes r?els (40 couches, 8 experts, 4 lignes DFlash2)

| Cas | S?lections/?tape | ?v?nements/?tape | Ring 4 Mio |
|---|---:|---:|---|
| 1 ?v?nement/s?lection (LIGHT agr?g?) | 1 280 | 1 280 | 50 Kio |
| 12 ?v?nements/s?lection (TRACE brut) | 1 280 | **15 360** | 614 Kio (tient, 104 857 places) |

Un ring de 4 Mio tient donc une ?tape compl?te non ?chantillonn?e, mais plusieurs
?tapes avant vidage ; le mode TRACE doit ?tre ?chantillonn? ou vid? apr?s campagne.
Les 12 ?v?nements par s?lection ne doivent jamais aller vers Logcat/JSON pendant
l'inf?rence.

## 4. Orateurs / oracles ? construire

1. **ORACLE 1 ROUTAGE** : experts futurs connus ? borne du pr?dicteur.
2. **ORACLE 2 CACHE** : acc?s futurs connus ? borne des ?victions (Belady).
3. **ORACLE 3 TRANSFERTS** : demandes futures + deadlines ? borne du recouvrement UFS/HTP.
4. **ORACLE 4 CALCUL** : dur?es natives des kernels ? chemin critique incompressible.

Ils servent ? s?parer pertes pr?dictives, algorithmiques et mat?rielles.

## 5. Pr?diction du co?t des MISS (pas seulement leur nombre)

Le nombre de MISS (coefficient historique ~0,96 ms/miss, RMSE miss cible ? 10,7
experts/?tape contre 28,15 pour l'EMA, soit ?62 %) ne suffit pas : co?t variable selon
quantification Q4_K/Q6_K, taille, offset UFS, regroupement, r?sidence partielle, file
UFS, ?ch?ance HTP, contention DDR, ?tat DMA, largeur DFlash2, temp?rature/fr?quence.
HX66-B3 devra pr?dire le **co?t physique** ? partir des identit?s `(layer, expert)`,
de l'?tat du cache et de la file UFS. Le R? 0,952 de `tok+miss` ne prouve pas que les
MISS sont la cause exclusive des chutes ; une corr?lation faible ne prouve pas qu'un
mod?le non lin?aire est impossible ; une bonne pr?diction ne garantit pas un gain de
d?bit si les lectures arrivent trop tard ou saturent la DDR.

## 6. Campagne de calibration du profiler (HX66-PROF-0)

Alternance A/B/A/C/A/D : OFF / LIGHT / OFF / TRACE / OFF / ORACLE, m?mes mod?le,
prompts, cache, DFlash2, budget RAM, temp?rature initiale. Comparer : tok/s valides,
P95 des ?tapes, `wait_b`, lectures UFS, acceptation DFlash2, RAM physique, CPU,
contention DDR, identit? des tokens. Ne pas d?duire le surco?t par simple soustraction :
l'instrumentation peut modifier l'ordonnancement, les ?victions et les fr?quences.

## 7. ?tat

- Fait : sch?ma binaire + ring buffer Python de r?f?rence + calcul de volumes/budgets,
  rapport et plan (ce document).
- Non fait : miroir C++ dans `Mobiinfer-Fix` (compteurs B1, 4 modes, oracles 1?4),
  rebuild APK et campagne CPH2747. Aucun compteur natif n'est encore actif.
