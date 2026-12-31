import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMuseTaskRoutes } from '../bridge/dsh-go-bridge/lib/muse-tasks.js';

test('two distinct standard-work subtasks in one owner turn are both admitted', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'muse-standard-multi-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workers = new Map();
  const created = [];
  const prompts = [];
  const owner = { id: 'chat-owner', session: { id: 'chat-owner', header: { cwd: '/owner-ws' } } };
  const model = { provider: 'route-x', model: 'model-x', reasoningEffort: 'off' };
  const services = {
    agents: { get: (id) => (id === owner.id ? owner : workers.get(id)) },
    agentPresets: { presetForSession: (s) => s === owner.session ? 'dsh-go-companion' : 'standard' },
    permissionPresets: { current: () => 'workspace-write', resolve: () => ({ sandbox: 'workspace-write', approval: 'ask' }), set: () => {} },
    zyControlPolicy: { enabled: true },
    zyResearchBudget: { routes: async () => [{ provider: model.provider, model: model.model, free: true, efforts: ['default'] }] },
    workspaceRegistry: { list: () => [{ id: 'ws-1', path: '/owner-ws' }] },
    sessionController: {
      async create(req) {
        created.push(req);
        const id = `worker-${created.length}`;
        workers.set(id, { id, session: { id, header: { cwd: '/owner-ws' } }, model: { current: () => model },followup(message){assert.equal(message.source.kind,'plugin:dsh-go-bridge');prompts.push(message);} });
        return { sessionId: id };
      },
      async resolveAgent(id) { return { agent: workers.get(id) }; },
      async prompt() { assert.fail('derived Work uses native plugin source'); },
      async rename() { return { title: 'work', seq: 0 }; },
      async state() { return { cursor: 0, active: false, running: false, queue: [], pendingInput: [] }; },
      async events() { return { cursor: 0, records: [], hasMore: false }; },
    },
  };
  const webCtx = { get: (name) => services[name] };
  const routes = createMuseTaskRoutes(webCtx, {
    send: (res, status, body) => { res.status = status; res.body = body; },
    readBody: async (req) => Buffer.from(JSON.stringify(req.body ?? {})),
    filePath: join(root, 'muse-tasks.json'),
  });
  const base = { chat: { sessionId: 'chat-owner', scope: 'chat-owner' }, operation: 'workspace', goal: '仅测试' };
  const inputA = { ...base, requestId: 'subtask-a', requestHash: 'hash-a', goal: '整理 alpha 报告' };
  const inputB = { ...base, requestId: 'subtask-b', requestHash: 'hash-b', goal: '整理 beta 报告' };
  let grants = 0;
  const reserve = () => { grants += 1; return true; };
  const signal = new AbortController().signal;
  const [a, b] = await Promise.all([
    routes.standardWork(inputA, reserve, signal),
    routes.standardWork(inputB, reserve, signal),
  ]);
  const outA = JSON.parse(a), outB = JSON.parse(b);
  assert.equal(outA.status, 'accepted');
  assert.equal(outB.status, 'accepted');
  assert.notEqual(outA.taskId, outB.taskId);
  assert.notEqual(outA.workSessionId, outB.workSessionId);
  assert.equal(created.length, 2);
  assert.equal(prompts.length, 2);
  assert.equal(grants, 2);
  const rows = await routes.index.list();
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.requestHash).sort(), ['hash-a', 'hash-b']);
  // Same subtask identity replays the same task without a new admission.
  const replay = JSON.parse(await routes.standardWork(inputA, reserve, signal));
  assert.equal(replay.taskId, outA.taskId);
  assert.equal(replay.duplicate, true);
  assert.equal(created.length, 2);
  // Same id with different payload conflicts explicitly.
  const conflict = JSON.parse(await routes.standardWork({ ...inputA, goal: '整理 alpha 报告（已改）' }, reserve, signal));
  assert.equal(conflict.ok, false);
  assert.match(conflict.message, /同一子任务标识/);
  assert.equal(created.length, 2);
  const all=JSON.parse(await routes.progress(owner.id));
  assert.equal(all.ok,true);
  assert.deepEqual(new Set(all.tasks.map(t=>t.taskId)), new Set([outA.taskId,outB.taskId]));
  const exact=JSON.parse(await routes.progress(owner.id,outA.taskId));
  assert.deepEqual(exact.tasks.map(t=>t.taskId),[outA.taskId]);
  assert.deepEqual(JSON.parse(await routes.progress('foreign',outA.taskId)),{ok:false,kind:'task_not_found'});
  assert.match(await routes.supplement(owner.id,'ambiguous','sup-A'),/多条任务/);
  assert.match(await routes.supplement('foreign','unauthorized','sup-A',outA.taskId),/未写入/);
  assert.match(await routes.supplement(owner.id,'only alpha','sup-A',outA.taskId),/补充已写入/);
  const after=await routes.index.list();
  assert.equal(after.find(r=>r.taskId===outA.taskId).supplement,'only alpha');
  assert.equal(after.find(r=>r.taskId===outB.taskId).supplement,undefined);
});

test('native scheduled occurrence cannot create another Work from repeated delivery or redirected Chat; first actual scope remains intact', async t => {
  const root=await mkdtemp(join(tmpdir(),'muse-scheduled-replay-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const chats=new Map(['chat-1','chat-2'].map(id=>[id,{id,session:{id,header:{cwd:'/owner-ws'}}}]));
  const workers=new Map(),created=[];let admissions=0;const model={provider:'route-x',model:'model-x',reasoningEffort:'off'};
  const services={agents:{get:id=>chats.get(id)??workers.get(id)},agentPresets:{presetForSession:s=>chats.has(s.id)?'dsh-go-companion':'standard'},
    permissionPresets:{current:()=> 'workspace-write',resolve:()=>({sandbox:'workspace-write',approval:'ask'}),set(){}},
    zyControlPolicy:{enabled:true},zyResearchBudget:{routes:async()=>[{provider:model.provider,model:model.model,free:true,efforts:['default']}]},
    workspaceRegistry:{list:()=>[{id:'ws',path:'/owner-ws'}]},sessionController:{async create(req){created.push(req);const id='worker-'+created.length;workers.set(id,{id,session:{id,header:{cwd:'/owner-ws'}},model:{current:()=>model},followup(message){assert.equal(message.source.kind,'plugin:dsh-go-bridge');}});return {sessionId:id};},
      async resolveAgent(id){return {agent:workers.get(id)};},async prompt(){assert.fail('derived Work uses native plugin source');},async rename(){return {title:'work',seq:0};},
      async state(){return {cursor:0,active:false,running:false,queue:[],pendingInput:[]};},async events(){return {cursor:0,records:[],hasMore:false};}}};
  const routes=createMuseTaskRoutes({get:n=>services[n]},{send:()=>{},readBody:async()=>Buffer.from('{}'),filePath:join(root,'muse-tasks.json')});
  const sd={scheduleId:'schedule-11111111-1111-4111-8111-111111111111',occurrenceAt:'2026-12-29T05:00:00.000Z',messageId:'native-schedule-message-1'};
  const input={chat:{sessionId:'chat-1'},requestId:'stable-occurrence-subtask-1',requestHash:'scope-a',goal:'整理本轮合成文件',operation:'workspace',intent:{ownerEventRef:'1234567890123456',intentRevision:0,scheduleDelivery:sd}};
  const reserve=()=>{admissions++;return true;};const sig=new AbortController().signal;
  const original=JSON.parse(await routes.standardWork(input,reserve,sig));assert.equal(original.status,'accepted');
  const repeat=JSON.parse(await routes.standardWork({...input,intent:{...input.intent,scheduleDelivery:{...sd,messageId:'native-schedule-message-2'}}},reserve,sig));assert.equal(repeat.taskId,original.taskId);assert.equal(repeat.duplicate,true);
  // Restored duplicate may paraphrase its objective or create a second Chat
  // for a native `new` target after a process crash. Neither may start Work.
  const different={...input,requestId:'paraphrased-occurrence-subtask',requestHash:'scope-b',goal:'重新整理相同合成文件',intent:{...input.intent,scheduleDelivery:{...sd,messageId:'native-schedule-message-2'}}};
  assert.equal(JSON.parse(await routes.standardWork(different,reserve,sig)).kind,'schedule_occurrence_already_admitted');
  const foreign=JSON.parse(await routes.standardWork({...different,chat:{sessionId:'chat-2'}},reserve,sig));assert.equal(foreign.kind,'schedule_occurrence_already_admitted');assert.equal(foreign.workSessionId,undefined);
  assert.equal(JSON.parse(await routes.research({...different,chat:{sessionId:'chat-2'}},reserve)).kind,'schedule_occurrence_already_admitted');
  const row=(await routes.index.list())[0];assert.deepEqual(row.scheduleDelivery,sd);assert.equal(admissions,1);assert.equal(created.length,1);
});
