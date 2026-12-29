#!/usr/bin/env python3
"""Verified seventh native layer, following the exact current sixth manifest."""
import argparse, hashlib, json, pathlib, subprocess, tempfile
HERE=pathlib.Path(__file__).resolve().parent
p=argparse.ArgumentParser(description=__doc__)
p.add_argument('--source-package',type=pathlib.Path,required=True)
p.add_argument('--output',type=pathlib.Path,required=True)
a=p.parse_args(); src=a.source_package.resolve(strict=True);out=a.output.absolute()
if out.exists() or out.is_symlink(): raise SystemExit('refusing existing output')
out=out.parent.resolve(strict=True)/out.name
if src==out or src in out.parents:raise SystemExit('refusing output under source')
# Earlier layers already verify their precise pre/post pins. Read the latest
# authoritative after hash for every touched pre-existing file.
pins={}
for layer in ['active-owner-memory','soul-selected-memory']:
 for row in json.loads((HERE.parent/layer/'manifest.json').read_text())['runtimeFiles']:
  pins[row['path']]=row['afterSha256']
manifest=json.loads((HERE/'manifest.json').read_text())
files={r['path']:r for r in manifest['runtimeFiles']}
for path,row in files.items():
 if row['beforeSha256'] is not None and pins.get(path)!=row['beforeSha256']:raise SystemExit('pinned predecessor changed: '+path)
def change(stage,path,edits):
 target=stage/path
 if not target.is_file() or target.is_symlink() or hashlib.sha256(target.read_bytes()).hexdigest()!=pins.get(path):raise SystemExit('prior pin mismatch: '+path)
 content=target.read_text()
 for old,new in edits:
  if content.count(old)!=1:raise SystemExit('exact anchor mismatch '+path+': '+old)
  content=content.replace(old,new,1)
 target.write_text(content)
with tempfile.TemporaryDirectory(prefix='.memos-durable-stage-',dir=out.parent) as d:
 stage=pathlib.Path(d)/'package'
 subprocess.run(['python3',str(HERE.parent/'soul-selected-memory/stage-runtime.py'),'--source-package',str(src),'--output',str(stage)],check=True)
 for source,target in [('owner-durable-list.js','dist/core/pipeline/owner-durable-list.js'),('owner-durable-tool.js','dist/adapters/deepseek-harness/owner-durable-tool.js')]:
  dest=stage/target
  if dest.exists() or dest.is_symlink():raise SystemExit('unexpected file '+target)
  dest.write_bytes((HERE/source).read_bytes())
 change(stage,'dist/core/pipeline/memory-core.js',[
  ('import { importMemoryBundle } from "./bundle-import.js";', 'import { listOwnerDurable, editOwnerDurable } from "./owner-durable-list.js";\nimport { importMemoryBundle } from "./bundle-import.js";'),
  ('listOwnerSelected:(namespace,input)=>{ensureLive();return listOwnerSelected(handle,namespace,input);},','listOwnerSelected:(namespace,input)=>{ensureLive();return listOwnerSelected(handle,namespace,input);},\n        listOwnerDurable:(namespace,input)=>{ensureLive();return listOwnerDurable(handle,namespace,input);},\n        editOwnerDurable:(namespace,input,signal)=>{ensureLive();return editOwnerDurable(handle,namespace,input,signal);},')])
 change(stage,'dist/adapters/deepseek-harness/index.js',[
  ('import { registerOwnerMemoryTool,createForgetApproval } from "./owner-memory.js";','import { registerOwnerMemoryTool,createForgetApproval } from "./owner-memory.js";\nimport { registerOwnerMemoryListTool } from "./owner-durable-tool.js";'),
  ('list:input=>core.listOwnerSelected(curatedNamespace,input),','list:input=>input?.view==="durable"?core.listOwnerDurable(curatedNamespace,input):core.listOwnerSelected(curatedNamespace,input),\n            editDurable:(input,signal)=>core.editOwnerDurable(curatedNamespace,input,signal),'),
  ('if(config.captureEnabled)registrations.push(registerOwnerMemoryTool(ctx,{bridge,core,forgetApproval}));','if(config.captureEnabled)registrations.push(registerOwnerMemoryTool(ctx,{bridge,core,forgetApproval}));\n            registrations.push(registerOwnerMemoryListTool(ctx,{bridge,core}));')])
 change(stage,'dist/adapters/deepseek-harness/bridge.js',[
  ('"memos_manage_owner_memory","memos_search","memos_get","memos_timeline","memos_environment"','"memos_manage_owner_memory","memos_list_owner_memory","memos_search","memos_get","memos_timeline","memos_environment"')])
 for path,row in files.items():
  target=stage/path
  if not target.is_file() or target.is_symlink() or hashlib.sha256(target.read_bytes()).hexdigest()!=row['afterSha256']:raise SystemExit('final pin mismatch: '+path)
 if out.exists() or out.is_symlink():raise SystemExit('output appeared during staging')
 stage.rename(out)
print('Verified owner-durable native projection stage; original source and databases untouched.')
