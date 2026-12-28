// Optional real MemOS core + official DSH tool, isolated data and no model keys.
import {join} from 'node:path';
import {mkdir,copyFile,symlink,writeFile} from 'node:fs/promises';

export const inject=['tools'];
export async function apply(ctx) {
  if (!/^http:\/\/127\.0\.0\.1:\d+/.test(process.env.DEEPSEEK_BASE_URL)) throw Error('fixture only');
  const dist=process.env.MUSE_MEMOS_DIST;
  const dir=join(process.env.DSH_HOME,'synthetic-memory');
  await mkdir(join(dir,'node_modules'),{recursive:true});
  await writeFile(join(dir,'package.json'),'{"type":"module"}');
  await symlink(join(process.env.DSH_PREFIX,'node_modules','@deepseek-ai'),join(dir,'node_modules','@deepseek-ai'));
  for (const file of ['tools','bridge','namespace','deadline']) {
    await copyFile(join(dist,'adapters/deepseek-harness',file+'.js'),join(dir,file+'.js'));
  }
  const {registerDeepSeekHarnessTools}=await import(join(dir,'tools.js'));
  const {loadConfig,resolveHome}=await import(join(dist,'core/config/index.js'));
  const {bootstrapMemoryCore}=await import(join(dist,'core/index.js'));
  const agent='deepseek-harness',profileId='zy-test';
  const home=resolveHome(agent,dir);
  const {config}=await loadConfig(home,agent);
  const namespace={agentKind:agent,profileId,profileLabel:profileId};
  const core=await bootstrapMemoryCore({agent,namespace,home,config,hostLlmBridge:null,autoRecovery:false,initLogging:false});
  await core.init();
  const sessionId=await core.openSession({agent,namespace:{...namespace,workspacePath:process.cwd(),sessionKey:'synthetic'},sessionId:'synthetic'});
  const userText='我的风筝是蓝色';
  const episodeId=await core.openEpisode({sessionId,userMessage:userText});
  const {traceId}=await core.onTurnEnd({agent,sessionId,episodeId,userText,agentText:'好的',toolCalls:[],ts:Date.now()});
  let calls=-2;
  const dispose=registerDeepSeekHarnessTools(ctx,{core,profileId,maxBodyChars:500,searchTimeoutMs:20000,
    runWithLlmRoute:async (_,run)=>{
      if (++calls===2) await core.updateTrace(traceId,{userText:'我的风筝是红色'});
      if (calls===3) await core.deleteTrace(traceId);
      return run();
    }});
  return async()=>{dispose(); await core.shutdown();};
}
