"""Offline MoE expert-cache oracle for CPH2747 Qwen4 35B-A3B.

Subcommands:
  capture : record real router top-8 routes for the 10 varied warm10 prompts
            in native HTP mode (HEXORA_ROUTE_TRACE; no routing change).
  simulate: replay the recorded per-layer route sequences through LRU, LFU,
            ARC, TinyLFU and batched Belady MIN at capacities 8..132.
"""
import argparse, contextlib, json, os, re, shlex, subprocess, sys, time, urllib.request, uuid
from collections import OrderedDict
from pathlib import Path

PKG = 'com.hexora.harness'
ENV = 'files/debug_env.properties'
RUNTIME = 'files/models/qwen4-35b-a3b-q40/models/runtime.json'
PROMPTS = [
    'Compte de 1 a 20 en francais, separes par des virgules.',
    "Explique le cycle de l'eau en cinq phrases détaillées.",
    "Écris une fonction Python de tri par insertion et explique son coût.",
    "Raconte en cent mots une expédition au pôle Sud.",
    "Compare en détail une étoile et une planète.",
    "Décris les étapes de fabrication du pain au levain.",
    "Donne vingt villes européennes avec leur pays.",
    "Démontre pas à pas pourquoi la somme des entiers de 1 à n vaut n(n+1)/2.",
    "Imagine un dialogue de dix répliques entre deux astronautes.",
    "Décris en anglais les quatre saisons en cent mots.",
]

# Experimental profiles for the cold matrix C0-C6.
# Protection of decode-resident experts during prefill is LLAMA_MOE_PREFILL_DEC_RAM_HIT;
# it is set explicitly (0 on C0-C5, 1 on C6) so the baseline no longer inherits the default.
PROFILES = {
    'c0': {'LLAMA_MOE_LOOKAHEAD_PREFETCH': '0', 'LLAMA_MOE_LOOKAHEAD_MOMENTUM': '0',
           'LLAMA_MOE_SHARED_PF_DEC_POOL': '0', 'LLAMA_MOE_PREFETCH_REFRESH': '0',
           'LLAMA_MOE_PREFILL_DEC_RAM_HIT': '0'},
    'c1': {'LLAMA_MOE_LOOKAHEAD_PREFETCH': '1', 'LLAMA_MOE_LOOKAHEAD_MOMENTUM': '0',
           'LLAMA_MOE_SHARED_PF_DEC_POOL': '0', 'LLAMA_MOE_PREFETCH_REFRESH': '0',
           'LLAMA_MOE_PREFILL_DEC_RAM_HIT': '0'},
    'c2': {'LLAMA_MOE_LOOKAHEAD_PREFETCH': '1', 'LLAMA_MOE_LOOKAHEAD_MOMENTUM': '1',
           'LLAMA_MOE_SHARED_PF_DEC_POOL': '0', 'LLAMA_MOE_PREFETCH_REFRESH': '0',
           'LLAMA_MOE_PREFILL_DEC_RAM_HIT': '0'},
    'c3': {'LLAMA_MOE_LOOKAHEAD_PREFETCH': '0', 'LLAMA_MOE_LOOKAHEAD_MOMENTUM': '0',
           'LLAMA_MOE_SHARED_PF_DEC_POOL': '1', 'LLAMA_MOE_PREFETCH_REFRESH': '0',
           'LLAMA_MOE_PREFILL_DEC_RAM_HIT': '0'},
    'c4': {'LLAMA_MOE_LOOKAHEAD_PREFETCH': '1', 'LLAMA_MOE_LOOKAHEAD_MOMENTUM': '1',
           'LLAMA_MOE_SHARED_PF_DEC_POOL': '1', 'LLAMA_MOE_PREFETCH_REFRESH': '0',
           'LLAMA_MOE_PREFILL_DEC_RAM_HIT': '0'},
    'c5': {'LLAMA_MOE_LOOKAHEAD_PREFETCH': '1', 'LLAMA_MOE_LOOKAHEAD_MOMENTUM': '1',
           'LLAMA_MOE_SHARED_PF_DEC_POOL': '1', 'LLAMA_MOE_PREFETCH_REFRESH': '1',
           'LLAMA_MOE_PREFILL_DEC_RAM_HIT': '0'},
}
# C6 ("protect decode experts during prefill") is intentionally NOT runnable:
# no native control message/switch has been verified to make it distinct from C5.
# A capture requesting c6 is rejected until such a native signature is proven.
UNSUPPORTED_PROFILES = {
    'c6': 'no confirmed native switch/signature for decode-expert protection during prefill; would duplicate C5',
}

def verify_native_profile(native_text, profile):
    """Check native startup signatures against the requested profile.

    Returns (ok, details). Rejecting mismatches prevents silently comparing
    two runs with identical effective configuration.
    """
    import re
    details = {}
    errors = []
    if profile in UNSUPPORTED_PROFILES:
        return False, {'error': UNSUPPORTED_PROFILES[profile]}
    if profile not in PROFILES:
        return False, {'error': 'unknown profile ' + profile}
    look = re.findall(r'lookahead-prefetch: (on|off)', native_text)
    mom = re.findall(r'lookahead-momentum: enabled=([01])', native_text)
    refr = re.findall(r'prefetch-refresh: enabled=([01])', native_text)
    shared = re.findall(r'shared-pf-pool: active', native_text)
    details.update(lookahead=look, momentum=mom, refresh=refr, shared_pf_pool=bool(shared))
    want_look = PROFILES[profile]['LLAMA_MOE_LOOKAHEAD_PREFETCH'] == '1'
    want_mom = PROFILES[profile]['LLAMA_MOE_LOOKAHEAD_MOMENTUM'] == '1'
    want_refr = PROFILES[profile]['LLAMA_MOE_PREFETCH_REFRESH'] == '1'
    want_pool = PROFILES[profile]['LLAMA_MOE_SHARED_PF_DEC_POOL'] == '1'
    if not look:
        errors.append('missing native lookahead-prefetch signature')
    elif want_look and 'on' not in look:
        errors.append(f'lookahead requested but native={look}')
    elif not want_look and 'off' not in look:
        errors.append(f'lookahead off requested but native={look}')
    if want_look and not mom:
        errors.append('missing native lookahead-momentum signature')
    elif mom and ((want_mom and mom[-1] != '1') or (not want_mom and mom[-1] != '0')):
        errors.append(f'momentum requested={int(want_mom)} native={mom[-1]}')
    if want_refr and not refr:
        errors.append('refresh requested but native prefetch-refresh: enabled=1 missing')
    if not want_refr and refr:
        errors.append(f'refresh off requested but native shows enabled={refr}')
    if want_pool and not shared:
        errors.append('shared pool requested but native shared-pf-pool: active missing')
    if not want_pool and shared:
        errors.append('shared pool off requested but native shared-pf-pool: active present')
    details['errors'] = errors
    return len(errors) == 0, details

def build_env(profile, overrides=()):
    """Return the ordered env list; overrides are NAME=VALUE strings applied last."""
    common = [
        'LLAMA_MOE_GLOBAL_POOL=0','LLAMA_MOE_CHUNK_POOL_SHARE_SLOTS=0','LLAMA_MOE_GLOBAL_SPARE_SLOTS=0',
        'LLAMA_MOE_MATMUL_SPLIT=0','LLAMA_MOE_DSP_SLOT_MAP_STAGE2=0','LLAMA_MOE_DECODE_SPLIT_OVERLAP=0',
        'LLAMA_MOE_PREFETCH_REFRESH=0','LLAMA_MOE_SHARED_PF_DEC_POOL=0',
        'LLAMA_MOE_LOOKAHEAD_PREFETCH=0','LLAMA_MOE_LOOKAHEAD_MOMENTUM=0',
        'LLAMA_MOE_PREFILL_DEC_RAM_HIT=0',
        'HEXORA_ALLOC_FNV=off','HEXORA_WARM_PROFILE=1','LLAMA_MOE_CHUNK_TRACE=1',
        'HEXORA_ROUTE_TRACE=/data/user/0/' + PKG + '/files/route_cap.txt',
        'HEXORA_HX47_TRACE_FILE=/data/user/0/' + PKG + '/files/route_cap.log',
        'HEXORA_PAGER_TRACE=/data/user/0/' + PKG + '/files/pager_cap.log',
    ]
    if profile not in PROFILES:
        raise ValueError('unknown profile ' + profile + ' (choose ' + ','.join(PROFILES) + ')')
    kv = {}
    order = []
    def put(item):
        if '=' not in item:
            raise ValueError('invalid env override ' + item)
        name, value = item.split('=', 1)
        if name not in kv:
            order.append(name)
        kv[name] = value
    for item in common:
        put(item)
    for name, value in PROFILES[profile].items():
        put(name + '=' + value)
    for item in overrides:
        put(item)
    return [name + '=' + kv[name] for name in order]

# The Kotlin/native runtime.json layer overrides LLAMA_MOE_LOOKAHEAD_PREFETCH,
# LLAMA_MOE_PREFETCH_REFRESH and LLAMA_MOE_PREFILL_DEC_RAM_HIT from these keys.
# Env alone is therefore NOT sufficient: runtime.json must carry the profile.
PROFILE_RUNTIME = {
    'c0': {'prefetch': 0, 'refresh': 0, 'ready': 1, 'shared_pf_dec_pool': False, 'prefill_dec_ram_hit': False},
    'c1': {'prefetch': 8, 'refresh': 0, 'ready': 1, 'shared_pf_dec_pool': False, 'prefill_dec_ram_hit': False},
    'c2': {'prefetch': 8, 'refresh': 0, 'ready': 1, 'shared_pf_dec_pool': False, 'prefill_dec_ram_hit': False},
    'c3': {'prefetch': 0, 'refresh': 0, 'ready': 1, 'shared_pf_dec_pool': True,  'prefill_dec_ram_hit': False},
    'c4': {'prefetch': 8, 'refresh': 0, 'ready': 1, 'shared_pf_dec_pool': True,  'prefill_dec_ram_hit': False},
    'c5': {'prefetch': 8, 'refresh': 1, 'ready': 1, 'shared_pf_dec_pool': True,  'prefill_dec_ram_hit': False},
}

def build_runtime(profile, cache_slots):
    if profile not in PROFILE_RUNTIME:
        raise ValueError('no runtime profile for ' + profile)
    obj = {'cache_slots': int(cache_slots)}
    obj.update(PROFILE_RUNTIME[profile])
    return json.dumps(obj, separators=(',', ':')).encode()

# ---------------------------------------------------------------- trace parsing

def parse_trace(text):
    """Parse HEXORA_ROUTE_TRACE RT lines into per-layer chronological records.

    RT format: RT epoch layer rows n_used window id...
    Each layer gets one record per epoch with the ordered unique expert IDs
    requested by all rows of that epoch. Returns (per_layer_records, info).
    """
    per_layer = [[] for _ in range(40)]
    seen_calls = set()
    for line in text.splitlines():
        if line.startswith('RT2 '):
            parts = line.split()
            ep, layer, rows, n_used, window = map(int, parts[1:6])
            phase = parts[6]
            ids = list(map(int, parts[7:]))
        elif line.startswith('RT '):
            parts = line.split()
            ep, layer, rows, n_used, window = map(int, parts[1:6])
            phase = 'UNKNOWN'
            ids = list(map(int, parts[6:]))
        else:
            continue
        if not (0 <= layer < 40):
            raise ValueError(f'bad layer {layer}')
        if (ep, layer) in seen_calls:
            raise ValueError(f'duplicate RT ep={ep} layer={layer}')
        seen_calls.add((ep, layer))
        if len(ids) != rows * n_used:
            raise ValueError(f'RT bad width ep={ep} layer={layer}')
        order, seen = [], set()
        for r in range(rows):
            for e in ids[r * n_used:(r + 1) * n_used]:
                if not (0 <= e < 256):
                    raise ValueError(f'bad expert {e}')
                if e not in seen:
                    seen.add(e)
                    order.append(e)
        per_layer[layer].append({'epoch': ep, 'window': bool(window),
                                 'rows': rows, 'req': order, 'phase': phase})
    for layer in range(40):
        per_layer[layer].sort(key=lambda r: r['epoch'])
        if not per_layer[layer]:
            raise ValueError(f'layer {layer}: no records')
    return per_layer, {'records': len(seen_calls)}

def parse_snapshots(text):
    """Parse S snapshot lines emitted after each physical cache operation.

    S epoch layer phase rows window width backed resident pinned protected miss8 bits
    Returns list in file order; bits exposes the 256-bit resident expert set.
    """
    snaps = []
    for line in text.splitlines():
        if not line.startswith('S '):
            continue
        p = line.split()
        ep, layer, phase = int(p[1]), int(p[2]), p[3]
        rows, window, width, backed, resident, pinned, protected_n, miss8 = map(int, p[4:12])
        bits = int(p[12], 16)
        experts = [e for e in range(256) if (bits >> e) & 1]
        snaps.append(dict(epoch=ep, layer=layer, phase=phase, rows=rows, window=window,
                          width=width, backed=backed, resident=resident, pinned=pinned,
                          protected=protected_n, miss8=miss8, bits=p[12],
                          experts=experts, _seq=len(snaps)))
    return snaps

def parse_lookup(text):
    """Parse exact lookup-time events L emitted in process_build_demand_request.

    L epoch layer rows n_used window managed unique hits misses phase res hit miss
    Returns list of dicts with 256-bit bitmaps decoded to expert lists (bit e = expert e).
    """
    out = []
    for line in text.splitlines():
        if not line.startswith('L '):
            continue
        p = line.split()
        ep, layer, rows, n_used, window, managed, unique, hits, misses = map(int, p[1:10])
        phase = p[10]
        if not window:
            phase = 'PREFILL'
        resbits = int(p[11], 16)
        hitbits = int(p[12], 16)
        missbits = int(p[13], 16)
        out.append(dict(epoch=ep, layer=layer, rows=rows, n_used=n_used,
                        window=bool(window), managed=bool(managed), unique=unique,
                        hits=hits, misses=misses, phase=phase,
                        resident=[e for e in range(256) if (resbits >> e) & 1],
                        hit_ids=[e for e in range(256) if (hitbits >> e) & 1],
                        miss_ids=[e for e in range(256) if (missbits >> e) & 1],
                        _seq=len(out)))
    return out

def decode_slices(records):
    """Split records into (prefill_requests, decode_requests) per layer.

    Prefill requests (window=0) warm the decode window; window=1 requests are
    the HX47W decode/verify demand counted in the missing-rate metric.
    Layer 39 prefill gating emits window=1 rows=1 records, counted as decode
    demand exactly like HX47W.
    """
    pre = [r['req'] for r in records if not r['window']]
    dec = [r['req'] for r in records if r['window']]
    return pre, dec

# ------------------------------------------------------------------- policies

def run_lru(seq, cap):
    cache = OrderedDict()
    misses = total = 0
    per_epoch = []
    for req in seq:
        total += len(req)
        miss = sum(1 for e in req if e not in cache)
        misses += miss
        per_epoch.append(miss)
        for e in req:
            if e in cache:
                del cache[e]
        for e in req:
            cache[e] = None
        while len(cache) > cap:
            cache.popitem(last=False)
    return misses, total, per_epoch

def run_lru_state(seq, cap):
    misses, total, per_epoch = run_lru(seq, cap)
    # Re-run to obtain final resident order (least recent first).
    cache = OrderedDict()
    for req in seq:
        for e in req:
            if e in cache:
                del cache[e]
        for e in req:
            cache[e] = None
        while len(cache) > cap:
            cache.popitem(last=False)
    return misses, total, per_epoch, list(cache)

def run_lfu(seq, cap, age_every=0):
    cache, freq, last = set(), {}, {}
    tick = misses = total = 0
    per_epoch = []
    for req in seq:
        total += len(req)
        S = set(req)
        miss = sum(1 for e in req if e not in cache)
        misses += miss
        per_epoch.append(miss)
        for e in req:
            tick += 1
            freq[e] = freq.get(e, 0) + 1
            last[e] = tick
            cache.add(e)
        if age_every and tick % age_every == 0:
            for e in list(freq):
                freq[e] //= 2
        while len(cache) > cap:
            pool = [e for e in cache if e not in S] or list(cache)
            victim = min(pool, key=lambda e: (freq.get(e, 0), last.get(e, 0)))
            cache.remove(victim)
    return misses, total, per_epoch

def run_arc(seq, cap):
    t1, t2, b1, b2 = OrderedDict(), OrderedDict(), OrderedDict(), OrderedDict()
    p = misses = total = 0
    per_epoch = []

    def replace(in_b2):
        nonlocal p
        if t1 and ((len(t1) > p) if not in_b2 else (len(t1) >= p)):
            e = t1.popitem(last=False)[0]
            b1[e] = None
        else:
            e = t2.popitem(last=False)[0]
            b2[e] = None

    for req in seq:
        total += len(req)
        miss = 0
        for e in req:
            if e in t1:
                del t1[e]; t2[e] = None
            elif e in t2:
                del t2[e]; t2[e] = None
            elif e in b1:
                miss += 1
                delta = max(1, len(b2) // max(1, len(b1)))
                p = min(cap, p + delta)
                replace(False)
                del b1[e]
                t2[e] = None
            elif e in b2:
                miss += 1
                delta = max(1, len(b1) // max(1, len(b2)))
                p = max(0, p - delta)
                replace(True)
                del b2[e]
                t2[e] = None
            else:
                miss += 1
                if len(t1) + len(b1) == cap:
                    if len(t1) < cap:
                        if b1:
                            b1.popitem(last=False)
                        replace(False)
                    else:
                        t1.popitem(last=False)
                elif len(t1) + len(b1) < cap:
                    tot = len(t1) + len(t2) + len(b1) + len(b2)
                    if tot >= cap:
                        if tot == 2 * cap and b2:
                            b2.popitem(last=False)
                        if len(t1) + len(t2) >= cap:
                            replace(False)
                    elif len(t1) + len(t2) + len(b1) + len(b2) == 2 * cap:
                        if b2:
                            b2.popitem(last=False)
                t1[e] = None
        misses += miss
        per_epoch.append(miss)
    return misses, total, per_epoch

def run_tinylfu(seq, cap):
    """W-TinyLFU: 1% window LRU + main LRU, frequency admission vs victim.
    Exact frequency table decayed by halving every 10*cap lookups."""
    win_cap = max(1, round(cap * 0.01))
    main_cap = max(0, cap - win_cap)
    window, main, freq = OrderedDict(), OrderedDict(), {}
    lookups = misses = total = 0
    sample = max(1, 10 * cap)
    per_epoch = []
    for req in seq:
        total += len(req)
        miss = 0
        for e in req:
            lookups += 1
            freq[e] = freq.get(e, 0) + 1
            if lookups % sample == 0:
                for k in list(freq):
                    freq[k] //= 2
                    if freq[k] == 0:
                        del freq[k]
            if e in window:
                del window[e]; window[e] = None
            elif e in main:
                del main[e]; main[e] = None
            else:
                miss += 1
                window[e] = None
                if len(window) > win_cap:
                    cand = window.popitem(last=False)[0]
                    if len(main) < main_cap:
                        main[cand] = None
                    elif main:
                        victim = next(iter(main))
                        if freq.get(cand, 0) > freq.get(victim, 0):
                            main.popitem(last=False)
                            main[cand] = None
        misses += miss
        per_epoch.append(miss)
    return misses, total, per_epoch

def run_least_stale(seq, cap):
    """SpecMD Least-Stale eviction (per-layer scope).

    Cache is split into a stale FIFO (experts from previous forward passes)
    and a current FIFO (experts touched in the ongoing pass). Eviction drains
    stale first; current entries are evicted only when no stale entry exists.
    At the end of a pass the current FIFO is appended to the stale FIFO.
    """
    stale = OrderedDict()
    current = OrderedDict()
    misses = total = 0
    per_epoch = []
    for req in seq:
        total += len(req)
        miss = 0
        for e in req:
            if e in current:
                # already touched in this pass
                continue
            if e in stale:
                del stale[e]
            else:
                miss += 1
            current[e] = None
            while len(stale) + len(current) > cap:
                if stale:
                    stale.popitem(last=False)
                elif current:
                    # only current entries remain (|current| > cap): FIFO
                    current.popitem(last=False)
        misses += miss
        per_epoch.append(miss)
        for e in list(current):
            stale[e] = None
        current.clear()
    return misses, total, per_epoch

def run_belady(seq, cap, init=()):
    """Batched Belady MIN: on overflow evict the cache item whose next request
    is farthest in the future, protecting items requested in the current epoch.
    init optionally supplies the cache state before seq (least recent order)."""
    n = len(seq)
    future = [{} for _ in range(n)]
    nxt = {}
    for t in range(n - 1, -1, -1):
        future[t] = dict(nxt)
        for e in seq[t]:
            nxt[e] = t
    cache = set(list(init)[-cap:])
    misses = total = 0
    per_epoch = []
    for t, req in enumerate(seq):
        S = set(req)
        total += len(req)
        miss = sum(1 for e in req if e not in cache)
        misses += miss
        per_epoch.append(miss)
        cache |= S
        while len(cache) > cap:
            pool = [e for e in cache if e not in S] or list(cache)
            victim = max(pool, key=lambda e: future[t].get(e, 10**9))
            cache.remove(victim)
    return misses, total, per_epoch

POLICIES = {
    'lru': lambda seq, cap, init=(): run_lru(seq, cap),
    'lfu': lambda seq, cap, init=(): run_lfu(seq, cap),
    'lfu_aging': lambda seq, cap, init=(): run_lfu(seq, cap, age_every=1000),
    'arc': lambda seq, cap, init=(): run_arc(seq, cap),
    'tinylfu': lambda seq, cap, init=(): run_tinylfu(seq, cap),
    'least_stale': lambda seq, cap, init=(): run_least_stale(seq, cap),
    'belady': lambda seq, cap, init=(): run_belady(seq, cap, init),
}

def simulate_layer(records, cap):
    pre, dec = decode_slices(records)
    pre_m = None
    out = {}
    for policy, fn in POLICIES.items():
        # Full sequence (prefill warms the cache); decode metric counts only
        # window=1 HX47W demand.
        if policy == 'belady':
            # True offline MIN over the whole sequence (prefill included).
            seq = [r['req'] for r in records]
            seq_win = [r['window'] for r in records]
            m, t, per = run_belady(seq, cap)
            dec_m = sum(p for p, w in zip(per, seq_win) if w)
            dec_t = sum(len(r['req']) for r in records if r['window'])
            # Prefix Belady: LRU prefill state, then optimal decode replacement.
            _, _, _, state = run_lru_state(pre, cap)
            dm, dt, dper = run_belady(dec, cap, state)
            out['belady'] = {'all_miss': m, 'decode_miss': dec_m, 'decode_unique': dec_t,
                             'decode_miss_pct': 100.0 * dec_m / dec_t if dec_t else None}
            out['belady_prefix'] = {'all_miss': dm, 'decode_miss': dm,
                                    'decode_unique': dt,
                                    'decode_miss_pct': 100.0 * dm / dt if dt else None}
            continue
        seq = [r['req'] for r in records]
        seq_win = [r['window'] for r in records]
        m, t, per = fn(seq, cap)
        dec_m = sum(p for p, w in zip(per, seq_win) if w)
        dec_t = sum(len(r['req']) for r in records if r['window'])
        out[policy] = {'all_miss': m, 'decode_miss': dec_m, 'decode_unique': dec_t,
                       'decode_miss_pct': 100.0 * dec_m / dec_t if dec_t else None}
    return out

def simulate_prompt(records_by_layer, caps):
    return {str(cap): {p: [] for p in list(POLICIES) + ['belady_prefix']} for cap in caps} if False else \
           {str(cap): redundant_simulate(records_by_layer, cap) for cap in caps}

def redundant_simulate(records_by_layer, cap):
    total = {}
    for layer in range(40):
        res = simulate_layer(records_by_layer[layer], cap)
        for p, v in res.items():
            acc = total.setdefault(p, {'decode_miss': 0, 'decode_unique': 0, 'all_miss': 0})
            acc['decode_miss'] += v['decode_miss']
            acc['decode_unique'] += v['decode_unique']
            acc['all_miss'] += v.get('all_miss', 0)
    for p, v in total.items():
        v['decode_miss_pct'] = round(100.0 * v['decode_miss'] / v['decode_unique'], 3) if v['decode_unique'] else None
        v['all_miss_pct'] = round(100.0 * v['all_miss'] / sum(
            len(r['req']) for l in range(40) for r in records_by_layer[l]), 3)
    return total

def concat_layers(list_of_records_by_layer):
    out = [[] for _ in range(40)]
    for recs in list_of_records_by_layer:
        for l in range(40):
            out[l].extend(recs[l])
    # Re-key epochs monotonically for sequential shared-cache simulation.
    for l in range(40):
        base = 0
        for idx, r in enumerate(out[l]):
            out[l][idx] = dict(r, epoch=idx)
    return out

# ---------------------------------------------------------------- capture/sim CLI

def load_traces(directory):
    data = {}
    for p in sorted(Path(directory).glob('p*.txt')):
        recs, info = parse_trace(p.read_text(encoding='utf-8', errors='replace'))
        data[p.stem] = recs
    if not data:
        raise ValueError('no traces p*.txt')
    return data

def cmd_simulate(args):
    caps = [int(x) for x in args.caps.split(',')]
    traces = load_traces(args.dir)
    result = {'dir': str(args.dir), 'caps': caps, 'per_prompt': {}, 'aggregate': {}}
    for key, recs in traces.items():
        result['per_prompt'][key] = {
            'records_per_layer': len(recs[0]),
            'prefill_records': sum(1 for r in recs[0] if not r['window']),
            'decode_records': sum(1 for r in recs[0] if r['window']),
            'rows': sorted({r['rows'] for r in recs[0]}),
            'policies': {str(cap): redundant_simulate(recs, cap) for cap in caps},
        }
    # Cold per prompt: sum misses across independent prompts.
    cold = {}
    for cap in caps:
        cold[str(cap)] = {}
        for p in list(POLICIES) + ['belady_prefix']:
            m = sum(result['per_prompt'][k]['policies'][str(cap)][p]['decode_miss'] for k in traces)
            t = sum(result['per_prompt'][k]['policies'][str(cap)][p]['decode_unique'] for k in traces)
            cold[str(cap)][p] = {'decode_miss': m, 'decode_unique': t,
                                 'decode_miss_pct': round(100.0 * m / t, 3) if t else None}
    result['aggregate']['cold_per_prompt_sum'] = cold
    # Sequential shared cache: prefill+decode of all prompts in order, cache persists.
    seq_recs = concat_layers([traces[k] for k in traces])
    result['aggregate']['sequential_shared_cache_not_reset_between_prompts'] = {
        str(cap): redundant_simulate(seq_recs, cap) for cap in caps
    }
    result['aggregate']['sequential_shared_cache_not_reset_between_prompts_after_prompt0'] = {}
    for cap in caps:
        # Warm varied regime: only prompts 1..N-1 decode misses counted, cache from prompt0 onward.
        keys = list(traces)
        if len(keys) > 1:
            tail = concat_layers([traces[k] for k in keys[1:]])
            # Seed is not modelled separately; concatenated full trace counts all prompts.
            # Compute manually with LRU-like state? Keep simple full sequential only.
            pass
    print('policies: lru lfu lfu_aging arc tinylfu belady belady_prefix (miss % on window=1 decode demand)')
    for scope, block in [('cold_per_prompt_sum', cold),
                         ('sequential_shared_cache', result['aggregate']['sequential_shared_cache_not_reset_between_prompts'])]:
        print('\n==', scope, '==')
        print('policy         ' + ''.join(f'{c:>10}' for c in caps))
        for policy in list(POLICIES) + ['belady_prefix']:
            print(f'{policy:<14}' + ''.join(f"{block[str(c)][policy]['decode_miss_pct']:>9.2f}%" for c in caps))
    print('\nper prompt LRU/Belady decode miss%:')
    print('prompt  records  ' + '  '.join(f'C{c}:LRU/MIN' for c in caps))
    for key in traces:
        pp = result['per_prompt'][key]
        row = f'{key:<6} {pp["records_per_layer"]:>7}  '
        for c in caps:
            v = pp['policies'][str(c)]
            row += f" {v['lru']['decode_miss_pct']:5.2f}/{v['belady']['decode_miss_pct']:5.2f}"
        print(row)
    Path(args.out).write_text(json.dumps(result, indent=2), encoding='utf-8')
    print('\nwrote', args.out)

def cmd_capture(args):
    adb = [args.adb, '-s', args.serial]
    token = Path(args.token_file).read_text().strip()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=False)
    uid = uuid.uuid4().hex
    def run(cmd, data=None, timeout=60, check=False):
        return subprocess.run(adb + cmd, input=data, capture_output=True, timeout=timeout, check=check).stdout
    def app(cmd, data=None):
        return run(['shell', '-T', 'run-as ' + PKG + ' sh -c ' + shlex.quote(cmd)], data=data)
    def stop():
        run(['shell', 'am', 'force-stop', PKG])
    env = build_env(args.profile, args.env)
    route_rel = 'files/route_cap.txt'
    log_rel = 'files/route_cap.log'
    pager_rel = 'files/pager_cap.log'
    results = []
    def configuration(rel, data):
        backup = rel + '.hx47-' + uid
        status = app(f'set -e; test ! -L {rel}; test ! -e {backup}; '
                     f'if test -e {rel}; then test -f {rel}; mv {rel} {backup}; echo saved; else echo absent; fi').decode().strip()
        if status not in ('saved', 'absent'):
            raise RuntimeError('unexpected config status ' + status)
        app(f'set -Ce; umask 077; cat > {rel}', data)
        got = app('cat ' + rel)
        if got.replace(b'\r\n', b'\n') != data.replace(b'\r\n', b'\n'):
            raise RuntimeError('config content mismatch for ' + rel + ': ' + repr(got[:200]))
        return status
    stop()
    saved = []
    try:
        runtime_json = build_runtime(args.profile, args.cache_slots)
        st_runtime = configuration(RUNTIME, runtime_json)
        saved.append((RUNTIME, st_runtime))
        st_env = configuration(ENV, ('\n'.join(env) + '\n').encode())
        saved.append((ENV, st_env))
        local_bridge = run(['forward', 'tcp:0', 'tcp:8790']).decode().strip()
        local_server = run(['forward', 'tcp:0', 'tcp:8080']).decode().strip()
        try:
            bridge = 'http://127.0.0.1:' + local_bridge
            server = 'http://127.0.0.1:' + local_server
            indices = [int(x) for x in args.prompts.split(',')]

            def wait_ready():
                for _ in range(120):
                    try:
                        req = urllib.request.Request(bridge + '/qwen/status',
                                                     headers={'X-Hexora-Token': token})
                        if b'port 8080' in urllib.request.urlopen(req, timeout=3).read():
                            return
                    except OSError:
                        pass
                    time.sleep(0.5)
                raise TimeoutError('not ready')

            verified = {'done': False, 'details': None}

            def send_prompt(pi, prev_route, prev_log, prev_pager):
                actual_env = app('cat ' + ENV)
                (out / 'debug_env_actual.txt').write_bytes(actual_env)
                key = app('cat files/backend/qwen_api.key').decode().strip().splitlines()[-1].strip()
                body = dict(prompt=PROMPTS[pi], n_predict=args.n_predict, temperature=0, seed=42,
                            stream=False, return_tokens=True, cache_prompt=False)
                req = urllib.request.Request(server + '/completion', data=json.dumps(body).encode(),
                    headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key})
                raw = urllib.request.urlopen(req, timeout=300).read()
                resp = json.loads(raw.decode('utf-8', 'replace'))
                time.sleep(0.5)
                route_full = app('cat ' + route_rel)
                log_full = app('cat ' + log_rel)
                pager_full = app('cat ' + pager_rel)
                route = route_full[prev_route:]
                hxlog = log_full[prev_log:]
                pager = pager_full[prev_pager:]
                base = out / f'p{pi}'
                base.with_suffix('.json').write_bytes(raw)
                base.with_suffix('.txt').write_bytes(route)
                base.with_suffix('.hx47log').write_bytes(hxlog)
                base.with_suffix('.pagerlog').write_bytes(pager)
                tokens = resp.get('tokens', [])
                t = resp.get('timings', {})
                if not verified['done']:
                    ok, details = verify_native_profile(hxlog.decode('utf-8', 'replace'), args.profile)
                    verified['done'] = True
                    verified['details'] = details
                    if not ok:
                        raise RuntimeError('native profile mismatch for ' + args.profile + ': ' + repr(details))
                results.append(dict(prompt=pi, tokens=tokens, predicted_ms=t.get('predicted_ms'),
                                    tps=round(t.get('predicted_per_second', 0), 3),
                                    route_bytes=len(route), log_bytes=len(hxlog),
                                    persistent=bool(args.persistent),
                                    profile=args.profile, env=env, cache_slots=args.cache_slots,
                                    runtime_json=runtime_json.decode(),
                                    native_verify=verified['details']))
                print(pi, 'tokens', len(tokens), 'tps', results[-1]['tps'],
                      'lines', route.count(b'\n'), flush=True)
                return len(route_full), len(log_full), len(pager_full)

            if args.persistent:
                stop(); time.sleep(1.0)
                for rel in (route_rel, log_rel, pager_rel):
                    app('rm -f ' + rel)
                run(['shell', 'am', 'start', '-n', PKG + '/.MainActivity'])
                wait_ready()
                pr = pl = pg = 0
                for pi in indices:
                    pr, pl, pg = send_prompt(pi, pr, pl, pg)
            else:
                for pi in indices:
                    stop()
                    time.sleep(1.0)
                    for rel in (route_rel, log_rel, pager_rel):
                        app('rm -f ' + rel)
                    run(['shell', 'am', 'start', '-n', PKG + '/.MainActivity'])
                    wait_ready()
                    send_prompt(pi, 0, 0, 0)
        finally:
            run(['forward', '--remove', 'tcp:' + local_bridge])
            run(['forward', '--remove', 'tcp:' + local_server])
    finally:
        stop()
        for rel, st in reversed(saved):
            backup = rel + '.hx47-' + uid
            if st == 'saved':
                app(f'mv -f {backup} {rel}')
            else:
                app(f'rm -f {rel}')
        for rel in (route_rel, log_rel, pager_rel):
            app('rm -f ' + rel)
    (out / 'capture.json').write_text(json.dumps({'prompts': PROMPTS, 'results': results}, indent=2), encoding='utf-8')
    print('wrote', out / 'capture.json')

def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest='cmd', required=True)
    c = sub.add_parser('capture')
    c.add_argument('--out', required=True)
    c.add_argument('--prompts', default=','.join(str(i) for i in range(10)))
    c.add_argument('--n-predict', type=int, default=32)
    c.add_argument('--adb', default='adb')
    c.add_argument('--serial', default='3B15BK0067A00000')
    c.add_argument('--token-file', required=True)
    c.add_argument('--persistent', action='store_true', help='keep one qwen process for all prompts')
    c.add_argument('--profile', default='c0', choices=sorted(PROFILES), help='experimental configuration C0-C6')
    c.add_argument('--env', action='append', default=[], metavar='NAME=VALUE', help='extra env override (repeatable)')
    c.add_argument('--cache-slots', type=int, default=132)
    c.set_defaults(func=cmd_capture)
    s = sub.add_parser('simulate')
    s.add_argument('--dir', required=True)
    s.add_argument('--caps', default='8,16,32,64,128')
    s.add_argument('--out', required=True)
    s.set_defaults(func=cmd_simulate)
    args = ap.parse_args()
    args.func(args)

if __name__ == '__main__':
    main()
