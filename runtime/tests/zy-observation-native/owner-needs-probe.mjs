// Test helper: read actual native MemOS viewer, invoke existing Idea engine
// with a transparent deterministic response. Real scheduler/Work in joint E2E.
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
const [dir,memosUrl,mode,raw]=process.argv.slice(2);
const {readOwnerNeeds,verifyProactivePreparationSource}=await import(pathToFileURL(join(dir,'owner-memory.js')).href);
const {createIdeaEngine,validateIdeaProposals}=await import(pathToFileURL(join(dir,'idea-engine.js')).href);
const origin=raw?JSON.parse(raw):null;
if(mode==='snapshot')console.log(JSON.stringify(await readOwnerNeeds({memosUrl})));
else if(mode==='verify')console.log(JSON.stringify(await verifyProactivePreparationSource({memosUrl,origin})));
else {
 const snapshot=await readOwnerNeeds({memosUrl});
 let calls=0,received=null;
 const caps=['work','search','web-read','files','chat'].map(id=>({id,available:true,mode:id==='work'?'research+standard-native':undefined}));
 const engine=createIdeaEngine({memosUrl,callModel:async ({input,state})=>{
  calls++;state.calls++;received=input;
  const need=input.ownerNeedSources?.open?.find(n=>n.sourceId===origin?.sourceId);
  if(!need)return '{"proposals":[]}';
  return JSON.stringify({proposals:[{
   title:'整理备份检索的实际可行方案',description:'为主人准备可检验的工作区文件检索计划与示例脚本草稿，不修改现有资料。',
   proposalType:'work',category:'效率',topic:'备份检索',deliverable:'可验收的检索方案和隔离草稿',firstStep:'查看公开文件索引方法，准备无需安装的方案',
   whyNow:'主人最近仍未解决该问题',whyRelevant:'主人亲自表达查找备份耗时的问题',constraints:['仅准备，不修改设备'],requiredCapabilities:['work','files'],targetUrls:[],
   evidenceRefs:[{kind:'memory',id:need.id}],feasibility:'ready',
   proactivePreparation:{sourceId:need.sourceId,decision:'prepare',rationale:'有持续的具体困扰，准备实际可用、无需改动其设备的方案'},
   scores:{personalRelevance:.95,expectedBenefit:.9,timeliness:.85,novelty:.7,goalAlignment:.5,uncertainty:.1,attentionCost:.1}
  }]});
 }});
 const input={instruction:'帮助主人减少实际困扰',trigger:'schedule',proactiveOnly:true,proactivePreparationEnabled:true,modelSelection:{provider:'fixture',model:'synthetic'},capabilities:caps};
 if(mode==='empty-engine'){
  const empty=await engine(input);console.log(JSON.stringify({ok:calls===0&&empty.calls===0&&empty.budgetUsed===0&&empty.proposals.length===0,calls}));process.exit(0);
 }
 const r=await engine(input);const checked=validateIdeaProposals(r.proposals,{allowedRefs:r.allowedRefs,capabilities:caps});
 const valid=checked.accepted[0]?.proactivePreparation;
 const forged=structuredClone(r.proposals);if(forged[0])forged[0].proactivePreparation.sourceId='forged-owner-source';
 const rejected=validateIdeaProposals(forged,{allowedRefs:r.allowedRefs,capabilities:caps});
 const seenCalls=calls;
 const denied=await engine({...input,proactiveExistingRoots:snapshot.open.map(n=>n.rootSourceId)});
 console.log(JSON.stringify({ok:calls===seenCalls&&seenCalls===1&&!!valid&&valid.sourceVersion===(await verifyProactivePreparationSource({memosUrl,origin})).version&&valid.origin.sourceId===origin.sourceId&&rejected.accepted.length===0&&denied.calls===0&&received?.proactiveOnly===true,valid:valid??null,calls}));
}
