// Operational knowledge is read-only, bundled, versioned, and separate from
// owner policy. It cannot execute commands or confer permissions.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {envInfo} from './env-info.js';
const path=new URL('../../persona/runtime-handbook.md',import.meta.url);
const sectionIds=['overview','orchestration','pet-panel','messages','memory','recovery','boundaries','environment'];
export function loadHandbook(raw){
  const source=String(raw??'').trim(), sections=[];
  for(const m of source.matchAll(/^## (\d+)\. ([^\n]+)\n([\s\S]*?)(?=^## \d+\. |$(?![\s\S]))/gm)){
    const id=sectionIds[Number(m[1])-1];
    if(id)sections.push({id,title:m[2].trim(),text:m[3].trim()});
  }
  if(!sections.length||new Set(sections.map(x=>x.id)).size!==sections.length)throw Error('handbook-section-invalid');
  return {version:'b27-'+createHash('sha256').update(source).digest('hex').slice(0,16),sections};
}
export function handbookInfo(id='index',{source,agent,ctx}={}){
  try{
    const h=loadHandbook(source??readFileSync(path,'utf8'));
    const preset=ctx?.get('agentPresets')?.presetForSession(agent?.session)??null;
    // Section is knowledge, never an executable action.
    const base={ok:true,version:h.version,preset,scope:'current-host',notice:'手册不是授权或成功回执；具体模型/额度/审批以当前真实原生目录和状态为准。'};
    if(id==='index')return {...base,sections:[...h.sections.map(({id,title})=>({id,title})),{id:'environment',title:'实时宿主环境与Python隔离工作区'}],note:'按id读取一节即可，不需要每轮全文加载。'};
    if(id==='environment'){
      const env=envInfo(agent?.session?.header?.cwd);
      return {...base,section:'environment',host:env,note:'主机现况为本次真实只读检测，不等于权限；设备和私人部署地址不外发。'};
    }
    const s=h.sections.find(x=>x.id===id);
    if(!s)return {ok:false,kind:'section-not-found',available:h.sections.map(x=>x.id)};
    const registry=ctx?.get('tools');
    let visibleTools=null;
    try{const all=registry?.getAll?.(agent);if(Array.isArray(all))visibleTools=all.map(t=>t.name).filter(n=>typeof n==='string');}catch{}
    return {...base,section:s.id,title:s.title,text:s.text,visibleTools};
  }catch{return {ok:false,kind:'handbook-unavailable',message:'宿主对应版本手册缺失或不可读，不能假定能力。'};}
}
export function includeHandbook(ctx){
  const visible=agent=>agent===undefined||['dsh-go-companion','standard'].includes(ctx.get('agentPresets')?.presetForSession(agent?.session));
  const tool={
    name:'zy_handbook',
    description:'按需读取知遥当前版本操作手册/实时宿主环境。section=index 列目录；overview、orchestration、pet-panel、messages、memory、recovery、boundaries、environment 单节读取。只读，不授权工具、不发任务、不请求额外模型；不要每轮自动读取。实际工具目录/权限/费用优先于文档。',
    parameters:{type:'object',additionalProperties:false,properties:{section:{type:'string',enum:['index',...sectionIds]}}},
    output:{schema:{type:'string'},render:(_,text)=>[{type:'text',text}]},
    execute(args,exec){
      if(!visible(exec?.agent))return JSON.stringify({ok:false,kind:'scope-not-authorized'});
      return JSON.stringify(handbookInfo(args?.section??'index',{agent:exec?.agent,ctx}));
    },
  };
  ctx.tools.include({get:(name,agent)=>name===tool.name&&visible(agent)?tool:undefined,getAll:agent=>visible(agent)?[tool]:[]});
}
