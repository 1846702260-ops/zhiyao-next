"""Read-only release check on the full, unpruned DSH staging prefix."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))
import rtbuild

VERSION = '0.3.0-rc.4'


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def check(prefix, target, revision):
    def git(*args):
        return subprocess.check_output(['git', *args], cwd=ROOT, text=True).strip()

    if revision != git('rev-parse', 'HEAD') or git('status', '--porcelain', '--untracked-files=no'):
        raise SystemExit('wrong candidate SHA or modified tracked files')
    runtime = HERE.parent
    lock = runtime / 'locks' / ('dsh-' + VERSION)
    for filename in ('package.json', 'package-lock.json'):
        if sha(prefix / filename) != sha(lock / filename):
            raise SystemExit('staging manifest differs: ' + filename)
    packages = json.loads((lock / 'package-lock.json').read_text())['packages']
    if packages['node_modules/@deepseek-ai/dsh']['version'] != VERSION:
        raise SystemExit('unknown engine')
    # Native optional packages vary by CPU. All installed packages must still
    # have the locked identity, and non-optional ones must be present.
    for key, meta in packages.items():
        if not key:
            continue
        manifest = prefix / key / 'package.json'
        if meta.get('optional') and not manifest.exists():
            continue
        if json.loads(manifest.read_text())['version'] != meta['version']:
            raise SystemExit('dependency version differs: ' + key)

    patches = runtime / 'patches'
    pins = json.loads((patches / 'pins.json').read_text())
    names, _ = rtbuild.select_dsh_patches(pins, str(patches), target)
    _, fingerprint = rtbuild.dsh_patch_inputs(pins, str(patches), names, target, VERSION)
    expected = {}
    for name in names:
        for rel, pin in pins['patches'][name][VERSION].items():
            expected[rel] = pin['after']
    # Refuse mixed platform trees, even for files changed only by OHOS.
    for name in pins['targetSets']['ohos']:
        if name not in names:
            for rel, pin in pins['patches'][name][VERSION].items():
                expected.setdefault(rel, pin['before'])
    expected['node_modules/@deepseek-ai/dsh-session-persistence-jsonl/lib/dsh-go-deletion.mjs'] = sha(
        runtime / 'session-deletion/core.mjs')
    for rel, digest in expected.items():
        if sha(prefix / rel) != digest:
            raise SystemExit('final patch mismatch: ' + rel)
    print(json.dumps(dict(revision=revision, engine=VERSION, target=target,
                          lockSha256=sha(lock / 'package-lock.json'), patches=len(names),
                          inputSha256=fingerprint, filesChecked=len(expected))))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--prefix', type=Path, required=True)
    parser.add_argument('--target', choices=['android', 'ohos'], required=True)
    parser.add_argument('--revision', required=True)
    args = parser.parse_args()
    check(args.prefix, args.target, args.revision)
