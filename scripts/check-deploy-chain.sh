#!/usr/bin/env bash
# Verify private, loopback handoff from Desktop to Deploy and Agent.
# With --benchmark REF, measure the Hydro room status path against a git ref.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
baseline=''
if [[ $# -eq 2 && $1 == --benchmark ]]; then
    baseline="$(git rev-parse --verify --end-of-options "${2}^{commit}")"
elif [[ $# -ne 0 ]]; then
    echo "Usage: $0 [--benchmark REF]" >&2
    exit 2
fi
mongod="${HCB_MONGOD:-$(command -v mongod || true)}"
if [[ ! -x "$mongod" || -d "$mongod" ]]; then
    echo 'Set HCB_MONGOD to a local mongod executable or put it on PATH.' >&2
    exit 2
fi
export GOMAXPROCS="${GOMAXPROCS:-2}"
unset HCB_DEPLOY_CHAIN_AGENT
scratch="$PWD/test-output"
mkdir -p "$scratch"
work="$(mktemp -d "$scratch/deploy-chain.XXXXXXXX")"
pid=''
cleanup() {
    if [ -n "$pid" ]; then
        kill -TERM "$pid" 2>/dev/null || true
        wait "$pid" || true
    fi
    python3 - "$scratch" "$work" <<'PY'
from pathlib import Path
from shutil import rmtree
from sys import argv
work = Path(argv[2])
if work.parent.resolve() == Path(argv[1]).resolve() and work.name.startswith("deploy-chain.") and not work.is_symlink():
    rmtree(work)
PY
}
trap cleanup EXIT
if [[ -n "$baseline" ]]; then
    export HCB_LAB_BASELINE_DIR="$work/baseline"
    mkdir "$HCB_LAB_BASELINE_DIR"
    git archive --format=tar "$baseline" -- lib | tar -xf - -C "$HCB_LAB_BASELINE_DIR"
else
    if [ -z "${HCB_DEPLOY_CHAIN_BIN:-}" ]; then
        export HCB_DEPLOY_CHAIN_BIN="$work/bin"
        mkdir "$HCB_DEPLOY_CHAIN_BIN"
        (cd desktop && nice -n 15 go build -p 1 -o "$HCB_DEPLOY_CHAIN_BIN/hcb-worker" .)
        (cd deploy && nice -n 15 go build -p 1 -o "$HCB_DEPLOY_CHAIN_BIN/hcb-deploy" ./cmd/hcb-deploy)
        (cd submit-client && nice -n 15 go test -c -p 1 -o "$HCB_DEPLOY_CHAIN_BIN/hcb-agent-chain.test" .)
    fi
    for file in hcb-worker hcb-deploy hcb-agent-chain.test; do
        test -x "$HCB_DEPLOY_CHAIN_BIN/$file"
    done
fi
mkdir "$work/db"
port="$(python3 - <<'PY'
import socket
with socket.socket() as s:
    s.bind(('127.0.0.1',0))
    print(s.getsockname()[1])
PY
)"
"$mongod" --bind_ip 127.0.0.1 --port "$port" --nounixsocket --dbpath "$work/db" --logpath "$work/mongo.log" &
pid=$!
export CCS_TEST_MONGO_URI="mongodb://127.0.0.1:$port"
# Wait for this exact test server before running any writes.
HCB_TEST_PRIVATE_DB="$work/db" node <<'JS'
const { createRequire } = require('node:module');
const { MongoClient } = createRequire(require.resolve('hydrooj/package.json'))('mongodb');
async function ready() {
    const db = new MongoClient(process.env.CCS_TEST_MONGO_URI, { serverSelectionTimeoutMS: 15000 });
    try {
        const options = await db.db('admin').command({ getCmdLineOpts: 1 });
        if (options.parsed?.storage?.dbPath !== process.env.HCB_TEST_PRIVATE_DB) throw Error('Unexpected MongoDB data directory');
    } finally {
        await db.close();
    }
}
ready().catch(error => { console.error(error.message); process.exitCode = 1; });
JS
kill -0 "$pid"
if [[ -n "$baseline" ]]; then
    echo "Hydro baseline $baseline"
    for _ in 1 2 3; do
        node --require tsx/cjs test/deploy-lab-benchmark.cjs
    done | tee "$work/measurements.jsonl"
    python3 - "$work/measurements.jsonl" <<'PYDATA'
import json, statistics, sys
with open(sys.argv[1]) as src:
    runs = [json.loads(line) for line in src]
before, after = (statistics.median(value for run in runs for value in run[k]) for k in ('before', 'after'))
print(f'Median status time {before:g} ms -> {after:g} ms ({100 * (1 - after / before):.1f}% less)')
PYDATA
    exit 0
fi
{
    date -u +"%Y-%m-%dT%H:%M:%SZ"
    go version
    node --version
    "$mongod" --version | sed -n '1p'
    echo 'Private loopback trial using Desktop --desk, hcb-deploy serve, Hydro and the Agent controller in a test binary.'
    echo 'Synthetic PXE requests and inventory, text image and inert waiting window. No physical installation or browser desktop.'
    "$HCB_DEPLOY_CHAIN_BIN/hcb-agent-chain.test" -test.run '^TestDeployChain$' -test.v > "$work/default"
    grep -q '^--- SKIP: TestDeployChain' "$work/default"
    echo 'Verified that ordinary Go tests leave the pipe bridge disabled.'
} > "$work/results"
# Keep the one-line receipt readable even in a terminal or a CI runner
# that normally prefixes test output with ANSI styling.
unset FORCE_COLOR
export NO_COLOR=1
if ! pnpm exec vitest run --dir test test/contest-mongo.test.ts -t 'native Desktop, Deploy and Agent' --maxWorkers=1 --reporter=verbose --silent=false > "$work/output" 2>&1; then
    grep -E 'AssertionError|Execution fail|Unexpected|Error:|failed with code|timeout|[0-9] failed' "$work/output" | tail -15 | sed -E 's/[a-zA-Z0-9_-]{16,}/[redacted]/g' >&2
    exit 1
fi
grep -E '^(OK native Desktop| .*✓.*native Desktop| *Test Files| *Tests | *Duration )' "$work/output" >> "$work/results"
grep -q '^OK native Desktop' "$work/results"
grep -q '1 passed |' "$work/results"
cat "$work/results"
