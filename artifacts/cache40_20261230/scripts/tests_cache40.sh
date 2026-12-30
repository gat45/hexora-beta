#!/bin/bash
set -e
cd /mnt/i/hexora/Mobiinfer-Fix-cache40
for s in 2 32 80 160; do
  g++ -O2 -std=c++17 -Isrc -DHX47_CACHE_SLOTS=$s tests/test-hx47-cache.cpp -o /tmp/t_cache
  /tmp/t_cache | tail -n 1
done
g++ -O2 -std=c++17 -Isrc tests/test-hx47-records.cpp -o /tmp/t_rec
/tmp/t_rec | tail -n 2
python3 tests/test_hx47_compare.py
