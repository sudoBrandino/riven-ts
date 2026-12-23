#!/bin/bash
# usage: bench/run.sh <label> [files...]
cd "$(dirname "$0")/.."; l=$1; shift
mkdir -p bench/lib
[ -e bench/lib/libfuse.so.2 ] || cp "$(find -L ../../node_modules/.pnpm -path '*/fuse-shared-library-linux/libfuse/lib/libfuse.so' | head -1)" bench/lib/libfuse.so.2
export LD_LIBRARY_PATH=$PWD/bench/lib
timeout $(( ${SOAK_MINUTES:-1} * 60 + 240 )) npx vitest run --config bench/vitest.config.ts --reporter=dot "$@" > "bench/$l.txt" 2>&1; rc=$?
grep -vE '^\s*$|stdout' "bench/$l.txt" | cut -c1-900
grep -o ' /tmp/riven-bench-[^ ]*' /proc/mounts | while read -r m; do fusermount -uz "$m"; done
exit $rc
