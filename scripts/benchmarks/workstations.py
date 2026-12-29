"""Compare three workstation tasks with the same Go test files in a trusted baseline.

Run from the repository root with Python 3.12+, Git and Go 1.26+.
python3 scripts/benchmarks/workstations.py 7c178fe
"""

import argparse
import io
import json
import os
import re
import shutil
import statistics
import subprocess
import tarfile
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
# Each case is a complete operation. Keep build and fixture generation out of
# the measured loop. The same test source is compiled against both versions.
CASES = {
    "labels": ("desktop/internal/labfile", "labels_bench_test.go", "^BenchmarkExportLabels$"),
    "pdf": ("print-client/engine", "render_bench_test.go", "^BenchmarkPrint$/^A4Code200$"),
    "relay": ("video-relay", "router_bench_test.go", "^BenchmarkVenuePanel$/^Operators[14]$"),
}


def run(*command, cwd=ROOT):
    return subprocess.check_output(command, cwd=cwd, text=True).strip()


def compare(options):
    baseline = run("git", "rev-parse", "--verify", "--end-of-options", options.ref + "^{commit}")
    os.environ.update(GOWORK="off", GOMAXPROCS=str(options.cpus))
    print(json.dumps({"baseline": baseline, "go": run("go", "version"), "cpus": options.cpus,
                      "durationMs": options.ms, "rounds": options.rounds}), flush=True)
    with tempfile.TemporaryDirectory(prefix="hcb-measure-") as folder:
        trial = Path(folder)
        archive = subprocess.check_output([
            "git", "archive", "--format=tar", baseline, "--", "desktop/go.mod", "desktop/go.sum",
            "desktop/internal/labfile", "print-client", "video-relay",
        ], cwd=ROOT)
        with tarfile.open(fileobj=io.BytesIO(archive)) as source:
            source.extractall(trial, filter="data")
        for name in options.cases or CASES:
            path, bench_file, pattern = CASES[name]
            shutil.copyfile(ROOT / path / bench_file, trial / path / bench_file)
            programs = {}
            for label, tree in (("before", trial), ("after", ROOT)):
                program = trial / (name + "-" + label + (".exe" if os.name == "nt" else ""))
                run("go", "test", "-mod=readonly", "-c", "-o", program, ".", cwd=tree / path)
                programs[label] = program
            samples = {}
            hashes = set()
            for i in range(options.rounds):
                for variant in (reversed(programs) if i % 2 else programs):
                    log = run(programs[variant], "-test.run=^$", "-test.bench=" + pattern, "-test.benchmem",
                              "-test.benchtime=" + str(options.ms) + "ms", "-test.v", cwd=trial)
                    hashes.update(re.findall(r"sha256 ([a-f0-9]{64})", log))
                    stats = re.findall(r"(?m)^(Benchmark[\w/]+)(?:-\d+)?\s+\d+\s+([\d.]+) ns/op", log)
                    if not stats:
                        raise RuntimeError("No measured operations in " + log)
                    for key, ns in stats:
                        samples.setdefault(key, {"before": [], "after": []})[variant].append(float(ns))
            if name == "labels" and len(hashes) != 1:
                raise RuntimeError("The HTML output did not match across versions")
            for key, pair in samples.items():
                if any(len(v) != options.rounds for v in pair.values()):
                    raise RuntimeError("Missing paired sample: " + key)
                before, after = (statistics.median(pair[k]) for k in ("before", "after"))
                print(json.dumps({"case": key, "medianBeforeMs": before / 1e6, "medianAfterMs": after / 1e6,
                                  "durationReductionPercent": round((1 - after / before) * 100, 2),
                                  "ns": pair, "htmlSha256": sorted(hashes)}), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ref", help="Trusted git revision, e.g. 7c178fe")
    parser.add_argument("--case", dest="cases", action="append", choices=CASES)
    parser.add_argument("--rounds", type=int, default=7)
    parser.add_argument("--ms", type=int, default=500)
    parser.add_argument("--cpus", type=int, default=2)
    args = parser.parse_args()
    if not (1 <= args.rounds <= 100 and 10 <= args.ms <= 60000 and 1 <= args.cpus <= 256):
        parser.error("Expected 1..100 rounds, 10..60000 ms per run and 1..256 CPUs")
    compare(args)
