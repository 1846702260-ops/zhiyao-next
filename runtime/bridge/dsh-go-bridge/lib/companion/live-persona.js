// The native dsh-persona plugin accepts a static string, and rc.4 deliberately
// chooses the complete original section before waterfall transformations.
// Register the same complete scoped section with a genuine live text provider.
import {registerBuiltinSkills} from './builtin-skills.js';
export const name='dsh-go-live-persona';
export const inject=['systemPrompt','dshGoPersona'];

// The native registry resolves an agent preset layer before the host layer.
// Keep the actual upstream plugin enabled, but give its existing skill the
// correct surface-specific contract in the Chat preset. Work sees the original
// provider unchanged. Read the original without the preset scope, never
// fabricate availability when the host action-card skill is disabled.
const upstreamProvider='dsh-personalized-pages', localProvider='dsh-go-chat-personalized-pages';
const pagesDescription='仅当主人明确要创建不同于知遥原生功能的 DSH 主机个性化界面插件时使用。知遥 App 的长期清单、记录板或交互小应用应直接使用 zy_space；动态、点子及长期目标使用 zy_growth。拟议方案取得实际原生 proposal，主人自然确认，不要求额外按钮或口令。';
const pagesBoundary='【当前入口：知遥 App 主Chat】此技能下方的上游 DSH 主机插件创建流程，仅当主人明确请求独立 DSH 主机界面插件（不是知遥 App 内的长期空间、清单、计划板、记录、小应用或目标）时才适用。知遥原生空间请使用 zy_space，知遥长期目标用 zy_growth。对于知遥内的具体待确认方案，当前轮调用相应的原生工具取得真实待确认 proposal；先不执行写入，主人之后自然确认即可续接。不要提交 create_personalized_page action-card 或要求点击按钮来冒充知遥空间。';
export function registerChatPageSkill(skills){
 if(typeof skills?.registerProvider!=='function'||typeof skills?.snapshot!=='function'||typeof skills?.get!=='function')return;
 const globalOptions=o=>({...o,scope:undefined});
 return skills.registerProvider(()=>({name:localProvider,async list(options){
   const original=await skills.snapshot(globalOptions(options));
   const row=original.skills.find(x=>x.name==='personalized-pages'&&x.provider===upstreamProvider);
   return {complete:original.complete,candidates:row?[{...row,description:pagesDescription,provider:localProvider,rank:600,locator:null}]:[]};
 },async get(_candidate,options){
   const original=await skills.get('personalized-pages',globalOptions(options));
   if(original?.provider!==upstreamProvider)return undefined;
   return {...original,provider:localProvider,description:pagesDescription,content:pagesBoundary+'\n\n仅在满足上述前提时才遵循原始插件流程：\n\n'+original.content+'\n\n'+pagesBoundary};
 }}));
}
export function apply(ctx){
 const prompt=ctx.get('systemPrompt');
 prompt.section({name:'dsh-go:main-persona',order:prompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
   complete:true,interpolate:false,text:()=>{
     const persona=ctx.get('dshGoPersona');
     if(typeof persona?.nativeChatPrefix!=='string'||!persona.nativeChatPrefix)throw Error('Live persona unavailable');
     return persona.nativeChatPrefix;
   }});
 prompt.section({name:'deployment:persona-suffix',order:prompt.getSectionOrder('DEPLOYMENT_PERSONA_SUFFIX'),text:''});
 prompt.suppressRuntimeContext();
 // Scope follows the actual native preset mount; optional on older hosts.
 if(typeof ctx.inject==='function'){
   ctx.inject(['skills'],scope=>{registerChatPageSkill(scope.get('skills'));});
   ctx.inject(['skills','zyOwnerPolicy'],scope=>{registerBuiltinSkills(scope.get('skills'),scope.get('zyOwnerPolicy'));});
 }
}
