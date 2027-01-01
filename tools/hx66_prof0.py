#!/usr/bin/env python3
"""HX66-PROF-0: offline contract for native binary instrumentation.

Defines a fixed-size binary event record (no text formatting, no dynamic allocation
on the hot path), a preallocated ring buffer with a lost-event counter, and a
volume/budget calculator for the HX66-P1..P3 modes. The C++ side must mirror
EVENT_STRUCT / HEADER_STRUCT exactly (see docs/144).

Usage: hx66_prof0.py --steps N --layers 40 --experts 8 --rows 4 [--events 12]
                     [--ring-mib 4] [--sample 1.0]
"""
import argparse, json, struct

MAGIC = b"HX66TR01"
VERSION = 1
HEADER_STRUCT = struct.Struct("<8sIIQQ")   # magic, version, mode, capacity, lost
EVENT_STRUCT = struct.Struct("<QIIHHHHIIii")  # 40 bytes

EVENT_TYPES = [
    "HX66_PLAN", "HX66_PREDICT", "HX66_ADMIT", "HX66_IO_QUEUE",
    "HX66_IO_START", "HX66_IO_END", "HX66_COPY_END", "HX66_READY",
    "HX66_DEMAND", "HX66_CONSUME", "HX66_EVICT", "HX66_VERIFY",
]
TYPE_ID = {name: i for i, name in enumerate(EVENT_TYPES)}
PHASES = {"PREFILL": 0, "DECODE": 1, "VERIFY": 2, "PLAN": 3}
MODES = {"HX-P0_OFF": 0, "HX-P1_LIGHT": 1, "HX-P2_TRACE": 2, "HX-P3_ORACLE": 3}
# Budget ceilings in MiB (from HX66-PROF-0) for the whole instrumentation.
BUDGET_MIB = {"counters": 0.25, "ring": 4.0, "les_history": 4.0,
              "alloc_meta": 2.0, "deferred_aggregation": 4.0}


def pack_event(ts_ns, type_name, phase, layer, row, expert, flags, request_id,
               epoch, value, aux=0):
    return EVENT_STRUCT.pack(ts_ns, TYPE_ID[type_name], PHASES[phase], layer, row,
                             expert, flags & 0xFFFF, request_id, epoch,
                             int(value), int(aux))


def unpack_event(buf):
    f = EVENT_STRUCT.unpack(buf)
    return {"ts_ns": f[0], "type": EVENT_TYPES[f[1]], "phase": [(k, v) for k, v in PHASES.items() if v == f[2]][0][0],
            "layer": f[3], "row": f[4], "expert": f[5], "flags": f[6],
            "request_id": f[7], "epoch": f[8], "value": f[9], "aux": f[10]}


class RingBuffer:
    """Preallocated fixed-capacity event ring; oldest events overwritten and counted."""

    def __init__(self, capacity_events, mode="HX-P2_TRACE"):
        if capacity_events <= 0:
            raise ValueError("capacity must be positive")
        self.capacity = capacity_events
        self.mode = MODES[mode]
        self.slots = [None] * capacity_events
        self.head = 0
        self.count = 0
        self.lost = 0

    def push(self, *args, **kw):
        if self.count == self.capacity:
            self.lost += 1
        self.slots[self.head] = pack_event(*args, **kw)
        self.head = (self.head + 1) % self.capacity
        self.count = min(self.count + 1, self.capacity)

    def events(self):
        ordered = self.slots[-self.count:] if self.count < self.capacity else (
            self.slots[self.head:] + self.slots[:self.head])
        return [unpack_event(b) for b in ordered if b is not None]

    def dump(self):
        hdr = HEADER_STRUCT.pack(MAGIC, VERSION, self.mode, self.capacity, self.lost)
        return hdr + b"".join(b for b in self.events_raw())

    def events_raw(self):
        if self.count < self.capacity:
            return [b for b in self.slots[:self.count] if b is not None]
        return [b for b in (self.slots[self.head:] + self.slots[:self.head]) if b is not None]

    @staticmethod
    def load(blob):
        magic, version, mode, capacity, lost = HEADER_STRUCT.unpack_from(blob, 0)
        if magic != MAGIC or version != VERSION:
            raise ValueError("bad HX66 trace header")
        n = (len(blob) - HEADER_STRUCT.size) // EVENT_STRUCT.size
        evs = [unpack_event(blob[HEADER_STRUCT.size + i * EVENT_STRUCT.size:
                                HEADER_STRUCT.size + (i + 1) * EVENT_STRUCT.size]) for i in range(n)]
        return {"mode": mode, "capacity": capacity, "lost": lost, "events": evs}


def volume(events_per_step, records_per_event=None, layers=40, experts=8, rows=4,
           sample=1.0, ring_mib=4.0):
    records = records_per_event if records_per_event is not None else 12
    per_step = events_per_step or (layers * experts * rows)
    total = per_step * records
    kept = int(round(total * sample))
    cap = int(ring_mib * 1024 * 1024 // EVENT_STRUCT.size)
    return {"event_struct_bytes": EVENT_STRUCT.size, "selections_per_step": per_step,
            "records_per_step": total, "records_per_step_sampled": kept,
            "ring_mib": ring_mib, "ring_capacity_events": cap,
            "ring_bytes": EVENT_STRUCT.size * min(kept, cap),
            "overflow_per_full_step": max(0, kept - cap),
            "bytes_per_step_sampled": kept * EVENT_STRUCT.size,
            "instrumentation_budget_mib": sum(BUDGET_MIB.values()),
            "within_budget": sum(BUDGET_MIB.values()) <= 14.25 + 1e-9}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--steps", type=int, default=1)
    ap.add_argument("--layers", type=int, default=40)
    ap.add_argument("--experts", type=int, default=8)
    ap.add_argument("--rows", type=int, default=4)
    ap.add_argument("--events", type=int, default=12)
    ap.add_argument("--ring-mib", type=float, default=4.0)
    ap.add_argument("--sample", type=float, default=1.0)
    a = ap.parse_args()
    r = volume(None, records_per_event=a.events, layers=a.layers, experts=a.experts,
               rows=a.rows, sample=a.sample, ring_mib=a.ring_mib)
    r["steps"] = a.steps
    r["records_total_sampled"] = r["records_per_step_sampled"] * a.steps
    print(json.dumps(r, indent=2))


if __name__ == "__main__":
    main()
