#!/usr/bin/env python3
"""Prepare a verified, NEW isolated copy of MemOS 2.0.16-beta.1; never edits input.

Requires Python 3 + patch. Dependencies remain supplied by the isolated
DSH profile. This script neither installs nor starts any plugin or service.
"""
import argparse
import hashlib
import json
import pathlib
import shutil
import subprocess
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
M = json.loads((HERE / "manifest.json").read_text())
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--source-package", type=pathlib.Path, required=True)
parser.add_argument("--output", type=pathlib.Path, required=True,
                    help="New directory, never an existing/production package")
args = parser.parse_args()
src = args.source_package.resolve(strict=True)
out = args.output.absolute()
if out.exists() or out.is_symlink():
    raise SystemExit("refusing existing output; choose a new isolated directory")
out = out.parent.resolve(strict=True) / out.name
if src == out or src in out.parents:
    raise SystemExit("refusing output inside source")
if not src.is_dir() or not out.parent.is_dir():
    raise SystemExit("source or output parent must be an existing directory")
meta = json.loads((src / "package.json").read_text())
if (meta.get("name"), meta.get("version")) != (M["package"], M["version"]):
    raise SystemExit("wrong package name/version")
def checked_file(root, rel, expected):
    p = root / rel
    if root not in p.resolve(strict=True).parents or p.is_symlink() or not p.is_file():
        raise SystemExit("unsafe/nonregular file: " + rel)
    value = hashlib.sha256(p.read_bytes()).hexdigest()
    if value != expected:
        raise SystemExit("SHA mismatch: " + rel)
for f in M["runtimeFiles"]:
    checked_file(src, f["path"], f["beforeSha256"])
# Build in a disposable sibling of output; only publish a complete checked copy.
# Do not copy user homes, DBs, credentials, or dependency caches.
with tempfile.TemporaryDirectory(prefix=".memos-skill-stage-", dir=out.parent) as t:
    stage = pathlib.Path(t) / "package"
    shutil.copytree(src, stage, symlinks=True, ignore=shutil.ignore_patterns("node_modules", ".git"))
    patch = (HERE / "runtime.patch").read_bytes()
    for flags in (["--dry-run"], []):
        subprocess.run(["patch", "--batch", "--forward", "-p1", *flags],
                       cwd=stage, input=patch, check=True)
    for f in M["runtimeFiles"]:
        checked_file(stage, f["path"], f["afterSha256"])
    if out.exists() or out.is_symlink():
        raise SystemExit("output appeared during staging; abort")
    stage.rename(out)
print("Prepared verified isolated copy; no source/config/database changes.")
