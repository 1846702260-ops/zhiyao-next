// Versioned, trusted product guidance. This is not a permission or memory
// store, and the registry loads one requested body rather than a prompt bundle.
import {readFileSync} from 'node:fs';

export const builtinProvider='dsh-go-builtin-skills';
const version='1.0.0';
const definitions=Object.freeze([
  ['zy-builtin-browser','受控浏览器','需要真实浏览器打开、展示、手机/电脑视口、网页操作或主人接管时；不为普通事实查询启动浏览器。'],
  ['zy-builtin-public-research','公开信息与正文核验','公开搜索、官方资料、实时事实和来源核验；选源、限流、正文及可信引用。'],
  ['zy-builtin-file-delivery','文件与附件交付','处理主人上传的附件、制作或修改文件、核验实际成果、原对话交付；不重复已有专业格式技能。','1.1.0'],
  ['zy-builtin-orchestration','主Chat与Work调度','复杂多阶段、耗时、并行或后台任务，主Chat理解、委派、核验与自然回报。'],
  ['zy-builtin-spaces','私人空间与交互应用','创建、查询、更新知遥原生空间、清单、表格或交互小应用；不与上游个性化页面混淆。'],
  ['zy-builtin-growth-goals','动态、点子与目标','主人长期目标、主动关注、动态研究、点子采用、既有后台推进与真实验收。'],
  ['zy-builtin-memory','主人长期记忆','需要查找、纠正、写入、遗忘或使用原生主人记忆；保护来源与二次确认。'],
].map(([id,title,description,skillVersion=version])=>Object.freeze({id,title,description,version:skillVersion,source:'builtin'})));
const byId=new Map(definitions.map(row=>[row.id,row]));
export const builtinSkillIds=Object.freeze(definitions.map(row=>row.id));
export function builtinSkillCatalog(disabled=[]){
  return definitions.map(row=>({...row,enabled:!disabled.includes(row.id)}));
}
function header(row){
  return `---\nname: ${row.id}\ndescription: ${row.description}\nmetadata:\n  version: "${row.version}"\n---\n`;
}
export function loadBuiltinSkill(id){
  const row=byId.get(id);
  if(!row)return undefined;
  // The requested name is resolved from the immutable shipped manifest, never
  // interpolated as an unchecked path or read from learned/remote content.
  const raw=readFileSync(new URL('../../persona/skills/'+row.id+'/SKILL.md',import.meta.url),'utf8');
  const prefix=header(row);
  if(!raw.startsWith(prefix)||Buffer.byteLength(raw)>8192)throw Error('builtin skill version mismatch');
  const content=raw.slice(prefix.length).trim();
  if(!content)throw Error('builtin skill is empty');
  return content;
}
const invocation=Object.freeze({modelInvocable:true,userInvocable:true});
function candidate(row){
  return {name:row.id,description:row.description,provider:builtinProvider,source:'builtin',rank:600,locator:row.id,
    invocation,metadata:{version:row.version,origin:'builtin',scope:'dsh-go-companion'}};
}
export function registerBuiltinSkills(skills,ownerPolicy){
  if(typeof skills?.registerProvider!=='function'||typeof ownerPolicy?.snapshot!=='function'||
    typeof ownerPolicy?.onBuiltinSkillsChanged!=='function')return;
  return skills.registerProvider(control=>{
    const stop=ownerPolicy.onBuiltinSkillsChanged(()=>control.invalidate());
    control.signal.addEventListener('abort',stop,{once:true});
    const isEnabled=id=>byId.has(id)&&!ownerPolicy.snapshot().disabledBuiltinSkills.includes(id);
    return {name:builtinProvider,async list(options){
      options?.signal?.throwIfAborted();
      return definitions.filter(row=>isEnabled(row.id)).map(candidate);
    },async get(entry,options){
      options?.signal?.throwIfAborted();
      if(entry?.name!==entry?.locator||entry.provider!==builtinProvider||!isEnabled(entry.name))return undefined;
      const exact=candidate(byId.get(entry.name)),{rank,locator,...summary}=exact;
      const content=loadBuiltinSkill(entry.name);
      // The native registry might still hold a pre-revocation candidate:
      // a fresh owner-policy check prevents the old body from being loaded.
      if(!isEnabled(entry.name))return undefined;
      return {...summary,content};
    }};
  });
}
