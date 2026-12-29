#!/usr/bin/env python3
"""Append the pinned viewer-write guard to a separate, already-staged package."""
import argparse, hashlib, json, pathlib, shutil, subprocess, tempfile
p=argparse.ArgumentParser(description=__doc__);p.add_argument('--input',type=pathlib.Path,required=True);p.add_argument('--output',type=pathlib.Path,required=True);args=p.parse_args()
base=pathlib.Path(__file__).resolve().parent;src=args.input.resolve(strict=True);out=args.output.absolute()
if not src.is_dir() or out.exists() or out.is_symlink() or src in out.parents: raise SystemExit('refusing unsafe output')
if json.loads((src/'package.json').read_text())['version']!='2.0.16-beta.1':raise SystemExit('unrecognized MemOS package')
core=src/'dist/core/pipeline/memory-core.js'
if (not (src/'dist/core/storage/migrations/020-zy-owner-forget.sql').is_file() or
    not all(name in core.read_text() for name in ['forgetOwnerExact:', 'ownerForgetTombstones:'])):
 raise SystemExit('predecessor missing: verified owner forgetting and native exclusion backup are required')
rows=json.loads((base/'manifest.json').read_text())['runtimeFiles']
def verify(root,k):
 for row in rows:
  path=root/row['path'];expected=row[k]
  if path.is_symlink() or (expected is None and path.exists()) or (expected is not None and (not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest()!=expected)):raise SystemExit('pinned file mismatch: '+row['path'])
with tempfile.TemporaryDirectory(prefix='.owner-http-stage-',dir=out.parent) as tmp:
 dest=pathlib.Path(tmp)/'staged'
 shutil.copytree(src,dest,symlinks=True);verify(dest,'beforeSha256')
 for flags in (['--dry-run'],[]):subprocess.run(['patch','--batch','--forward','-p1',*flags],cwd=dest,input=(base/'runtime.patch').read_bytes(),check=True)
 verify(dest,'afterSha256')
 if out.exists() or out.is_symlink():raise SystemExit('output exists')
 dest.rename(out)
print('Verified native owner-write HTTP layer; isolated output only')
