// Offline check for a disposable, single-task DSH_HOME with the quota redesign fixture.
import assert from 'node:assert/strict';
import {globSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {zstdDecompressSync} from 'node:zlib';
import {locateTaskTurn} from '../../bridge/dsh-go-bridge/lib/muse-tasks.js';
import {bindPlan,advance,verdict,inScope} from '../../bridge/dsh-go-bridge/lib/companion/control-plan.js';

const root=process.argv[2];
assert(root,'pass the isolated DSH_HOME');
const rows=JSON.parse(readFileSync(join(root,'dsh-go/muse-tasks.json'))).tasks;
assert.equal(rows.length,1);
const [row]=rows;
function read(id){
  const files=globSync(join(root,'sessions/*',id,'*.zstd'));
  assert.equal(files.length,1);
  return zstdDecompressSync(readFileSync(files[0])).toString().trim().split('\n').map(l=>JSON.parse(l)).filter(e=>e.data);
}
const events=read(row.work.sessionId),loc=locateTaskTurn(events,row.work.promptRequestId);
const plan=bindPlan({version:2,steps:row.plan.steps.map(({goal,expect,proof,dependsOn})=>({goal,expect,proof,dependsOn})),
 urls:row.plan.urls,observed:row.plan.observed,browserId:row.plan.browserId},row.taskId);
for(const e of events.filter(e=>e.type==='tool/call')){
 const a=JSON.parse(e.data.arguments);
 assert.ok(inScope({...row,plan},e.data.name,a));
 if(e.data.name!=='zy_verify')continue;
 advance(plan,events.filter(x=>x.seq<e.seq),{...loc,end:null},row.cwd);
 assert.ok(verdict(plan,a).ok);
}
advance(plan,events,loc,row.cwd);
assert.equal(plan.stopReason,'verified');assert.equal(row.review,'delivered');assert.deepEqual(plan.evidence,row.plan.evidence);
const chat=read(row.chat.sessionId);
const finals=chat.filter(e=>e.type==='assistant/message'&&JSON.stringify(e.data.message.content.filter(x=>x.type==='text')).includes('61 GB'));
assert.equal(finals.length,1);
const receipt=finals[0].data.message.content.filter(x=>x.type==='text').map(x=>x.text).join('');
assert.match(receipt,/36 GB/);assert.match(receipt,/13:26/);
for(const e of [...events,...chat].filter(e=>['tool/call','tool/result'].includes(e.type)))
 assert(!/type=password|\babc\b|demo=yes|SYNTHETIC_PRIVATE|RFB 003/.test(JSON.stringify(e.data)), "private marker in tool log");
const calls=events.filter(e=>e.type==='tool/call'&&e.data.name==='zy_browser').map(e=>{
  const result=events.find(r=>r.type==='tool/result'&&r.seq>e.seq&&r.data.message.toolCallId===e.data.callId);
  assert(result&&!result.data.message.isError);
  return {seq:result.seq,...JSON.parse(e.data.arguments),value:JSON.parse(result.data.message.content[0].text)};
});
const i=calls.findIndex(c=>c.action==='click'&&c.value.status==='stale_ref');
assert(i>0);
const [first,miss,refresh,hit]=calls.slice(i-1,i+3);
assert(first.seq<miss.seq&&miss.seq<refresh.seq&&refresh.seq<hit.seq);
assert.equal(refresh.action,'snapshot');
assert.equal(hit.action,'click');
assert.notEqual(miss.ref,hit.ref);
assert(first.value.tree.includes('查看配额')&&first.value.tree.includes('['+miss.ref+']'));
assert(refresh.value.tree.includes('资源统计')&&refresh.value.tree.includes('['+hit.ref+']'));
assert(first.value.humanHandoffs>0);
for(const c of [first,refresh,hit])assert.equal(c.value.browserId,row.plan.browserId);
assert.match(hit.value.tree,/97 GB.*36 GB[\s\S]*13:26/);
console.log('verified recovery and delivery',calls.map(c=>c.seq));
