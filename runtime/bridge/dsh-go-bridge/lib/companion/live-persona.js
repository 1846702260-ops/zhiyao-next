// The native dsh-persona plugin accepts a static string, and rc.4 deliberately
// chooses the complete original section before waterfall transformations.
// Register the same complete scoped section with a genuine live text provider.
export const name='dsh-go-live-persona';
export const inject=['systemPrompt','dshGoPersona'];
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
}
