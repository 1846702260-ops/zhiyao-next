// Real MemOS with disposable, synthetic input only. No production profile or model route.
import { join } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';

export async function isolatedFeedMemory(dist) {
  const {loadConfig, resolveHome} = await import(join(dist,'core/config/index.js'));
  const {bootstrapMemoryCore} = await import(join(dist,'core/index.js'));
  const {startHttpServer} = await import(join(dist,'server/index.js'));
  const dir = await mkdtemp(join(tmpdir(),'feed-memory-'));
  const agent = 'deepseek-harness', profileId = 'feed-test';
  const home = resolveHome(agent, dir);
  if (home.root !== dir || process.env.MEMOS_CONFIG_FILE) throw Error('Use an isolated memory home');
  const {config} = await loadConfig(home, agent);
  const namespace = {agentKind:agent,profileId,profileLabel:profileId};
  const core = await bootstrapMemoryCore({agent,namespace,home,config,hostLlmBridge:null,autoRecovery:false,initLogging:false});
  let server;
  const close = async () => {
    await server?.close();
    await core.shutdown();
    await rm(dir,{recursive:true,force:true});
  };
  try {
    await core.init();
    const sessionId = await core.openSession({agent,namespace:{...namespace,workspacePath:dir,sessionKey:'synthetic'},sessionId:'synthetic'});
    const userText = '我在关注 Python 正式发布和兼容性。内部记录标识 CYANMAGNOLIA。';
    const episodeId = await core.openEpisode({sessionId,userMessage:userText});
    await core.onTurnEnd({agent,sessionId,episodeId,userText,agentText:'好的',toolCalls:[],ts:Date.now()});
    server = await startHttpServer({core,home,logTail:()=>[]},{port:0,host:'127.0.0.1'});
    return {url:server.url,close};
  } catch (error) {
    await close();
    throw error;
  }
}
