import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const stage = resolve(process.argv[2]);
const load = file => import(pathToFileURL(join(stage, file)).href);
const { openDb, runMigrations, makeRepos } = await load('dist/core/storage/index.js');
const { wrapRetrievalRepos } = await load('dist/core/pipeline/retrieval-repos.js');
const temp = mkdtempSync(join(tmpdir(), 'memos-forgotten-derived-'));
let db;
try {
  db = openDb({filepath: join(temp, 'synthetic.db'), agent:'dsh'});
  runMigrations(db);
  const repos = makeRepos(db);
  const owner = {ownerAgentKind:'dsh',ownerProfileId:'owner',share:{scope:'private'}};
  const policy = (id,sourceTraceIds) => ({
    ...owner,id,title:'same synthetic words',trigger:'trigger',procedure:'procedure',
    verification:'verify',boundary:'boundary',support:1,gain:0.5,status:'active',
    sourceEpisodeIds:[],sourceFeedbackIds:['feedback'],sourceTraceIds,inducedBy:'test',
    decisionGuidance:{preference:[],antiPattern:[]},createdAt:1,updatedAt:2
  });
  const skill = (id,sourcePolicyIds,sourceWorldModelIds=[]) => ({
    ...owner,id,name:'synthetic '+id,status:'active',invocationGuide:'same synthetic words',
    procedureJson:{},eta:0.5,support:1,gain:0.5,trialsAttempted:0,trialsPassed:0,
    sourcePolicyIds,sourceWorldModelIds,evidenceAnchors:[],createdAt:1,updatedAt:2
  });
  const world = (id,policyIds) => ({
    ...owner,id,title:'same synthetic words',body:'body',policyIds,createdAt:1,updatedAt:2
  });
  repos.policies.insert(policy('p-old',['t-old']));
  repos.policies.insert(policy('p-new',['t-independent']));
  repos.skills.insert(skill('s-old',['p-old']));
  repos.skills.insert(skill('s-new',['p-new']));
  repos.worldModel.insert(world('w-old',['p-old']));
  repos.worldModel.insert(world('w-new',['p-new']));
  repos.skills.insert(skill('s-world',[],['w-old']));
  const receiver = wrapRetrievalRepos(repos,{agentKind:'dsh',profileId:'owner'});
  assert.ok(receiver.policies.getById('p-old'));
  assert.ok(receiver.skills.getById('s-old'));
  assert.ok(receiver.worldModel.getById('w-old'));
  repos.traces.mergeOwnerForgetWitness({owner_agent_kind:'dsh',owner_profile_id:'owner',target_id:'t-old',source_id:'source-old',digest:'a'.repeat(64),span_length:10,created_at:3,relearned_at:0});
  assert.equal(receiver.policies.getById('p-old'),null);
  assert.ok(receiver.policies.getById('p-new'));
  assert.equal(receiver.skills.getById('s-old'),null);
  assert.ok(receiver.skills.getById('s-new'));
  assert.equal(receiver.worldModel.getById('w-old'),null);
  assert.ok(receiver.worldModel.getById('w-new'));
  assert.equal(receiver.skills.getById('s-world'),null);
  assert.deepEqual(receiver.policies.list({}).map(row=>row.id),['p-new']);
  assert.ok(repos.policies.getById('p-old'));
  assert.ok(repos.skills.getById('s-old'));
  assert.ok(repos.worldModel.getById('w-old'));
  repos.policies.insert({...policy('p-other',['t-old']),ownerProfileId:'other'});
  assert.ok(wrapRetrievalRepos(repos,{agentKind:'dsh',profileId:'other'}).policies.getById('p-other'));
  console.log('PASS exact native provenance filtering across policy, skill and world-model hydration; independent source, separate owner, original rows retained');
} finally { db?.close(); rmSync(temp,{recursive:true,force:true}); }
