#!/usr/bin/env python3
"""Build the complete pinned owner-memory runtime from pristine 2.0.16-beta.1.

Every predecessor produces a separate package and verifies its file pins. No
running MemOS files, databases, configuration, keys, or private assets are read
or modified by this composition entry point.
"""
import argparse
from pathlib import Path
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--source-package', type=Path, required=True)
parser.add_argument('--output', type=Path, required=True)
args = parser.parse_args()
source = args.source_package.resolve(strict=True)
output = args.output.absolute()
if not source.is_dir() or output.exists() or output.is_symlink():
    raise SystemExit('refusing unsafe input/output')
output = output.parent.resolve(strict=True) / output.name
if source == output or source in output.parents:
    raise SystemExit('refusing output in input')
with tempfile.TemporaryDirectory(prefix='.memos-owner-complete-', dir=output.parent) as tmp:
    durable = Path(tmp) / 'durable'
    complete = Path(tmp) / 'complete'
    subprocess.run([sys.executable, str(HERE.parent / 'owner-durable-list' / 'stage-runtime.py'),
                    '--source-package', str(source), '--output', str(durable)], check=True)
    subprocess.run([sys.executable, str(HERE / 'apply-stage.py'), '--input', str(durable),
                    '--output', str(complete)], check=True)
    if output.exists() or output.is_symlink():
        raise SystemExit('output appeared while composing')
    complete.rename(output)
print('Verified complete isolated owner-memory stage (native memory, durable owner list, HTTP owner-write guard).')
