import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,readFile,writeFile,lstat,symlink,chmod,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {claimedAttachments,prepareAttachmentBrief,exactAttachmentClaim,mountAttachmentScope,attachmentRelative,cleanupAttachmentScope,intactAttachmentInputs} from '../bridge/dsh-go-bridge/lib/companion/control-attachments.js';
import {inScope,bindPlan,verdict} from '../bridge/dsh-go-bridge/lib/companion/control-plan.js';

const sha=x=>createHash('sha256').update(x).digest('hex');
const bytes=Buffer.from('synthetic fixture csv\n'),name='stock-synthetic.csv',ref={attachmentId:'sha256:'+sha(bytes),name,bytes:bytes.length};
const ownerText='请整理本轮附上的CSV并生成工作区HTML，不对外上传。';
const rpc='rpc-synthetic-owner-only',id='native-owner-message-id-01';
const msg={id,source:{kind:'user',rpcId:rpc},content:[{type:'text',text:ownerText},{type:'file',attachment:ref}]};
const event={type:'user/message',seq:4,data:msg};
const origin={owner:true,nativeMessageId:id,nativeRpcId:rpc,text:ownerText,attachmentClaims:claimedAttachments(msg)};
const scope={version:1,messageId:id,ownerRef:sha(rpc),refs:[ref]};
async function fixture(t){
 const root=await mkdtemp(join(tmpdir(),'attachment-work-')),cwd=join(root,'workspace'),source=join(root,'.dsh','attachments','v1','files',sha(bytes).slice(0,2),sha(bytes),name);
 await mkdir(cwd);await mkdir(join(source,'..'),{recursive:true});await writeFile(source,bytes,{mode:0o400});
 t.after(()=>rm(root,{recursive:true,force:true}));
 const store={fileHostPath:r=>r.attachmentId===ref.attachmentId?source:join(root,'other')};
 const args={action:'standard-work',objective:'读取附件（'+source+'），当前工作区 '+cwd+' 生成 HTML',criteria:'实际读回',steps:[{goal:'读取 '+source,expect:'可读取',proof:'source'}]};
 const mount=(changes={})=>mountAttachmentScope({scope,taskId:'task-real-01',cwd,store,events:[event],originMessageId:id,ownerRef:sha(rpc),...changes});
 return {root,cwd,source,store,args,mount};
}
test('only actual authenticated current owner file references are accepted',()=>{
 assert.deepEqual(claimedAttachments(msg),[ref]);
 for(const source of [{kind:'plugin:foreign',rpcId:rpc},{kind:'user',rpcId:rpc,principal:{kind:'guest'}},{kind:'user'}])
  assert.deepEqual(claimedAttachments({...msg,source}),[]);
 assert.deepEqual(claimedAttachments({...msg,content:[{type:'text',text:'不要再读取这个附件'},msg.content[1]]}),[]);
 assert.deepEqual(claimedAttachments({...msg,content:[{type:'file',attachment:{...ref,name:'../secret'}}]}),[]);
});
test('exact owner upload can repair only its own paths; unknown/neighbor/old refused',async t=>{
 const f=await fixture(t);
 const ok=prepareAttachmentBrief(f.args,origin,f.store,f.cwd);assert.deepEqual(ok.scope,scope);
 assert.match(ok.args.objective,/已核实主人附件 1/);
 const output=prepareAttachmentBrief({...f.args,criteria:'生成 '+f.cwd+'/summary.html'},origin,f.store,f.cwd);
 assert.match(output.args.criteria,/当前工作区内的相对路径：summary.html/);
 assert.equal(prepareAttachmentBrief({...f.args,criteria:'另读 /home/other.csv'},origin,f.store,f.cwd).error,'attachment_scope_unverified');
assert.ok(!JSON.stringify(ok.args).includes(f.source));
 for(const objective of [f.args.objective.replace(name,'other.csv'),f.args.objective.replace(f.source,f.source+'/../other.csv'),f.args.objective.replace(f.source,'/tmp/evil'+f.source),f.args.objective.replace(f.source,f.source+'.backup')])
  assert.equal(prepareAttachmentBrief({...f.args,objective},origin,f.store,f.cwd).error,'attachment_scope_unverified');
 assert.equal(prepareAttachmentBrief(f.args,{...origin,attachmentClaims:[]},f.store,f.cwd).error,'attachment_scope_unverified');
 assert.equal(prepareAttachmentBrief(f.args,{...origin,revokedReference:true},f.store,f.cwd).error,'attachment_scope_unverified');
 assert.equal(prepareAttachmentBrief({...f.args,action:'research'},origin,f.store,f.cwd).error,'attachment_scope_unverified');
 // Ordinary explicitly supplied hash remains a normal brief, not a native attachment.
 const ordinary={action:'standard-work',objective:'核对已给出的 SHA256 公开值 sha256:'+'4'.repeat(64),criteria:'校验'};
 assert.deepEqual(prepareAttachmentBrief(ordinary,{...origin,attachmentClaims:[]},f.store,f.cwd),{args:ordinary});
});
test('durable exact source identity, owner scope and later revocation checked',()=>{
 assert.ok(exactAttachmentClaim(scope,[event],id,sha(rpc)));
 assert.ok(!exactAttachmentClaim(scope,[],id,sha(rpc)));
 assert.ok(!exactAttachmentClaim(scope,[event],'other-session-message',sha(rpc)));
 assert.ok(!exactAttachmentClaim(scope,[event],id,sha('other-owner-rpc')));
 assert.ok(!exactAttachmentClaim({...scope,refs:[{...ref,bytes:ref.bytes+1}]},[event],id,sha(rpc)));
 assert.ok(!exactAttachmentClaim(scope,[event,{type:'user/message',seq:5,data:{source:{kind:'user',rpcId:'next'},content:[{type:'text',text:'不要再读取这个附件'}]}}],id,sha(rpc)));
});
test('verified bytes copied once; exact provenance, read-only mode, no unsafe links',async t=>{
 const f=await fixture(t);const paths=await f.mount();const rel=attachmentRelative('task-real-01',0,name),target=join(f.cwd,rel);
 assert.equal(paths[0].path,rel);assert.deepEqual(await readFile(target),bytes);assert.equal((await lstat(target)).mode&0o777,0o400);
 assert.deepEqual(await f.mount(),paths);
 const row={cwd:f.cwd,taskId:'task-real-01',plan:{ownerAttachments:scope,urls:[]}};
 assert.ok(inScope(row,'read',{file_path:rel}));
 assert.ok(!inScope(row,'write',{file_path:rel}));
 assert.ok(!inScope(row,'edit',{file_path:rel}));
 assert.ok(!inScope({...row,taskId:'different-task'},'read',{file_path:rel}));
 assert.ok(!inScope(row,'present',{files:[{path:rel}]}));
 await assert.rejects(f.mount({events:[]}),/attachment-claim/);
 await chmod(target,0o600);await writeFile(target,'changed');await assert.rejects(f.mount(),/attachment-integrity/);
});
test('symlink source, corrupted source and symlink destination rejected without reading foreign bytes',async t=>{
 const f=await fixture(t);const alternate=join(f.root,'other');await writeFile(alternate,bytes);await rm(f.source);await symlink(alternate,f.source);
 await assert.rejects(f.mount(),/attachment-symlink/);
 await rm(f.source);await writeFile(f.source,Buffer.alloc(bytes.length,9));
 await assert.rejects(f.mount(),/attachment-integrity/);
 await writeFile(f.source,bytes);
 const dir=join(f.cwd,'.zy-work-inputs');await symlink(f.root,dir);
 await assert.rejects(f.mount(),/attachment-symlink/);
});

test('only verified durably delivered task snapshot is retired; retained uploads and changed files never removed',async t=>{
 const f=await fixture(t);const paths=await f.mount();const target=join(f.cwd,paths[0].path);
 const row={cwd:f.cwd,taskId:'task-real-01',plan:{ownerAttachments:scope,stopReason:'verified'},
   review:'delivered',reviewMode:'model',deliveryManifestSeq:100,executionEvidence:{coverage:'complete',endSeq:80}};
 assert.equal(await cleanupAttachmentScope({...row,deliveryManifestSeq:null}),false);
 assert.deepEqual(await readFile(target),bytes);
 assert.equal(await cleanupAttachmentScope(row),true);
 await assert.rejects(readFile(target),{code:'ENOENT'});
 assert.deepEqual(await readFile(f.source),bytes);
 assert.equal(await cleanupAttachmentScope(row),true);
 await f.mount();await chmod(target,0o600);await writeFile(target,'changed by local user');
 assert.equal(await cleanupAttachmentScope(row),false);
 assert.equal(await readFile(target,'utf8'),'changed by local user');
});

test('attachment acceptance requires each actual exact source rather than a neighboring file',()=>{
 const proposed={version:2,steps:[{goal:'实际读取主人附件',expect:'原始资料',proof:'source',dependsOn:[]}],ownerAttachments:scope};
 const plan=bindPlan(proposed,'task-real-01');
 plan.evidence=[{seq:10,kind:'source',file:'unrelated.csv'},{seq:12,kind:'source',file:attachmentRelative('task-real-01',0,name)}];
 const args={decision:'accept',checks:[{step:1,refs:[10],finding:'核实'}]};
 assert.equal(verdict(plan,args).ok,false);
 args.checks[0].refs=[12];assert.equal(verdict(plan,args).ok,true);
});
test('snapshot integrity is rechecked at native acceptance; mutated input cannot verify',async t=>{
 const f=await fixture(t);const paths=await f.mount();const target=join(f.cwd,paths[0].path);
 const row={cwd:f.cwd,taskId:'task-real-01',plan:{ownerAttachments:scope}};
 assert.ok(await intactAttachmentInputs(row));
 await chmod(target,0o600);await writeFile(target,Buffer.alloc(bytes.length,1));await chmod(target,0o400);
 assert.equal(await intactAttachmentInputs(row),false);
});

test('whole current owner scope uses actual attachment envelope without model paths; sibling clauses and browser do not inherit it',async t=>{
 const f=await fixture(t);
 const args={action:'standard-work',objective:'整理附件',criteria:'根据原资料核验'};
 assert.deepEqual(prepareAttachmentBrief(args,origin,f.store,f.cwd,ownerText).scope,scope);
 assert.equal(prepareAttachmentBrief(args,origin,f.store,f.cwd,'另办一件事情').scope,undefined);
 assert.equal(prepareAttachmentBrief({...args,action:'research'},origin,f.store,f.cwd,ownerText).error,'attachment_scope_unverified');
 assert.equal(prepareAttachmentBrief({...args,steps:[{proof:'browser'}]},origin,f.store,f.cwd,ownerText).scope,undefined);
 assert.deepEqual(claimedAttachments({...msg,content:[{type:'text',text:'别看这个附件'},msg.content[1]]}),[]);
});

test('literal owner-approved copy uses exact task input and matched native byte comparison',()=>{
 const plan=bindPlan({version:2,copy:{source:name,destination:'copy.csv'},steps:[
  {goal:'读取原始附件',expect:'实际源',proof:'source',dependsOn:[]},{goal:'复制实际附件',expect:'字节一致',proof:'artifact',dependsOn:[1]}],ownerAttachments:scope},'task-real-01');
 assert.equal(plan.copy.source,attachmentRelative('task-real-01',0,name));
 plan.evidence=[{seq:10,kind:'write',file:'copy.csv',compared:true},{seq:12,kind:'artifact',file:'copy.csv',write:10}];
 assert.ok(verdict(plan,{decision:'accept',checks:[{step:1,refs:[12],finding:'真实原文件cmp核验'},{step:2,refs:[12],finding:'真实副本回读'}]}).ok);
});
