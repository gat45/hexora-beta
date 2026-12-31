#!/bin/sh
set -eu
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
g++ -std=c++17 -O2 -Wall -Wextra -Werror test.cpp -o "$tmp/bench"
"$tmp/bench" > "$tmp/out.csv"
test "$(wc -l < "$tmp/out.csv")" -eq 721
g++ -std=c++17 -O2 -Wall -Wextra -Werror -pthread run.cpp -o "$tmp/run"
"$tmp/run" > "$tmp/run.csv"
test "$(wc -l < "$tmp/run.csv")" -eq 25
cat "$tmp/out.csv"
echo "--- run.cpp 24 synthetic configs OK ---"
