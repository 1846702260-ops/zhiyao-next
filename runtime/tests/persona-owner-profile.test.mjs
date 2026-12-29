import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync,statSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createPersonaProfile} from '../bridge/dsh-go-bridge/persona/profile.js';
function fixture(t){
 const home=mkdtempSync(join(tmpdir(),'zy-persona-test-'));
 t.after(()=>rmSync(home,{recursive:true,force:true}));
 return {home,p:createPersonaProfile({home})};
}
test('source pending is honest, confirmed private source import verified by digest',t=>{
 const {home,p}=fixture(t);const orig=p.snapshot();
 assert.equal(orig.source.status,'source-pending');
 const soul='# Synthetic formal identity';
 const input={schema:1,displayName:'Synthetic name',soulMarkdown:soul,source:{status:'owner-confirmed',version:'synthetic-v1',sourceRef:'library:fixture',approvalRef:'chat:fixture',extraction:'root-verified-text',sha256:createHash('sha256').update(soul).digest('hex')}};
 assert.throws(()=>p.importOwnerSource({...input,soulMarkdown:'bad'},0),/source_not_verified/);
 assert.equal(p.importOwnerSource(input,0).source.status,'owner-confirmed');
 assert.equal(createPersonaProfile({home}).snapshot().soulMarkdown,soul);
 assert.equal(statSync(join(home,'zy-persona-profile/profile.json')).mode&0o777,0o600);
 assert.equal(p.effective().nativeChatPrefix.split(soul).length-1,1);
});
test('profile CAS, malformed reference, unchanged core and exact version history',t=>{
 const {p,home}=fixture(t);
 assert.throws(()=>p.update({action:'profile.save',expectedRevision:0,avatarRef:{kind:'pet',id:'../bad'}}),/invalid_avatar/);
 const x=p.update({action:'profile.save',expectedRevision:0,displayName:'Synthetic name',avatarRef:{kind:'pet',id:'user-abc'}});
 assert.throws(()=>p.update({action:'profile.save',expectedRevision:0,displayName:'stale'}),/stale_revision/);
 assert.throws(()=>p.update({action:'soul.save',expectedRevision:1,soulMarkdown:'x'}),/confirmation_required/);
 const y=p.update({action:'soul.save',expectedRevision:1,soulMarkdown:'new synthetic',confirm:true});
 assert.equal(y.revision,2);assert.equal(y.avatarRef.id,'user-abc');assert.equal(y.growth.history.length,2);
 const persisted=JSON.parse(readFileSync(join(home,'zy-persona-profile/profile.json')));
 const v=persisted.versions[1];const archived=JSON.parse(readFileSync(join(home,'zy-persona-profile/versions',v.revision+'-'+v.sha256+'.json')));assert.equal(archived.displayName,x.displayName);
 assert.equal(createPersonaProfile({home}).effective().identity.includes('new synthetic'),true);
});
test('growth source must be current verified native evidence; low risk revocable; core only owner confirmation',async t=>{
 const {p}=fixture(t);const memory={evidence:async(id,version)=>({id,version,reliability:'owner-exact'})};
 const args={type:'interest',proposal:'喜欢观察月亮的颜色',sourceId:'tr-synthetic',sourceVersion:'0123456789abcdef'};
 await assert.rejects(()=>p.propose(args,memory),/growth_disabled/);
 p.update({action:'growth.configure',expectedRevision:0,growthEnabled:true});
 await assert.rejects(()=>p.propose(args,{evidence:async()=>null}),/evidence_not_verified/);
 const applied=await p.propose(args,memory);
 assert.equal(applied.proposal.status,'applied');assert.equal(applied.profile.growth.traits.length,1);
 assert.equal((await p.propose(args,memory)).deduplicated,true);
 const core=await p.propose({...args,type:'core',proposal:'改为独立表达的风格'},memory);
 assert.equal(core.proposal.status,'pending');
 assert.equal(p.snapshot().soulMarkdown.includes(core.proposal.proposal),false);
 assert.throws(()=>p.update({action:'proposal.review',expectedRevision:3,proposalId:core.proposal.id,decision:'accept'}),/confirmation_required/);
 const accepted=p.update({action:'proposal.review',expectedRevision:3,proposalId:core.proposal.id,decision:'accept',confirm:true});
 assert.equal(accepted.soulMarkdown.includes(core.proposal.proposal),true);
 const rejected=p.update({action:'proposal.review',expectedRevision:4,proposalId:applied.proposal.id,decision:'reject',confirm:true});
 assert.equal(rejected.growth.traits.length,0);
 assert.equal(rejected.growth.proposals.find(x=>x.id===applied.proposal.id).status,'rejected');
});

test('both original and new builtin pet references remain owner-selected',t=>{
 const {p}=fixture(t);assert.equal(p.snapshot().avatarRef,null);
 let v=p.update({action:'profile.save',expectedRevision:0,avatarRef:{kind:'builtin',id:'spark'}});assert.equal(v.avatarRef.id,'spark');
 v=p.update({action:'profile.save',expectedRevision:v.revision,avatarRef:{kind:'builtin',id:'spark-3d'}});assert.equal(v.avatarRef.id,'spark-3d');
 assert.throws(()=>p.update({action:'profile.save',expectedRevision:v.revision,avatarRef:{kind:'builtin',id:'unknown'}}),/invalid_avatar/);
});
