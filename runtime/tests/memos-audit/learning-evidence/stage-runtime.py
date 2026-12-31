#!/usr/bin/env python3
"""Stage the final version-pinned MemOS native verified learning evidence and all predecessor patches; no live edits."""
import argparse, hashlib, json, pathlib, subprocess, tempfile
HERE=pathlib.Path(__file__).resolve().parent
m=json.loads((HERE/'manifest.json').read_text())
p=argparse.ArgumentParser(description=__doc__)
p.add_argument('--source-package',type=pathlib.Path,required=True)
p.add_argument('--output',type=pathlib.Path,required=True)
a=p.parse_args()
src=a.source_package.resolve(strict=True); out=a.output.absolute()
if out.exists() or out.is_symlink():raise SystemExit('refusing existing package output')
out=out.parent.resolve(strict=True)/out.name
if src==out or src in out.parents:raise SystemExit('refusing output in input')
def verify(stage,key):
 for f in m['runtimeFiles']:
    path=stage/f['path']; sha=f[key]
    if sha is None:
        if path.exists() or path.is_symlink():raise SystemExit('unexpected preexisting file: '+f['path'])
        continue
    if not path.is_file() or path.is_symlink() or stage not in path.resolve(strict=True).parents:raise SystemExit('unsafe file: '+f['path'])
    if hashlib.sha256(path.read_bytes()).hexdigest()!=sha:raise SystemExit('SHA mismatch: '+f['path'])
with tempfile.TemporaryDirectory(prefix='.memos-learning-stage-',dir=out.parent) as d:
    stage=pathlib.Path(d)/'package'
    subprocess.run(['python3',str(HERE.parent/'foreground-retrieval/stage-runtime.py'),'--source-package',str(src),'--output',str(stage)],check=True)
    verify(stage,'beforeSha256')
    for patchname in ('runtime.patch','owner-policy.patch'):
        for flags in (['--dry-run'],[]):
            subprocess.run(['patch','--batch','--forward','-p1',*flags],cwd=stage,input=(HERE/patchname).read_bytes(),check=True)
    verify(stage,'afterSha256')
    if out.exists() or out.is_symlink():raise SystemExit('output appeared during staging')
    stage.rename(out)
print('Verified complete isolated MemOS stage; no original package or DB changed.')
