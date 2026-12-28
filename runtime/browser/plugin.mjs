import {readFileSync} from 'node:fs';
import {viewer} from './viewer.mjs';
// Explicit opt-in from an isolated host overlay. No configuration via Chat.
import {manager} from './broker.mjs';
import {createRequire} from 'node:module';
export async function apply(ctx,config){
  const {createMcpToolDefinition}=await import(createRequire(process.argv[1]).resolve('@deepseek-ai/dsh-mcp-client'));
  const service=manager(config);
  const policy=ctx.get('zyOwnerPolicy');
  if(policy)service.setPolicy(policy.snapshot());
  service.screen=readFileSync(new URL('./screen.html',import.meta.url));
  service.viewer=viewer(service,sessionId=>ctx.get("sessionController").cancel({sessionId}));
  ctx.effect(()=>()=>service.viewer.dispose(),"zy-browser viewer");
  service.createTool=options=>createMcpToolDefinition(ctx,options);
  ctx.provide('zyBrowser',service);
  ctx.effect(()=>()=>service.get()?.end(),'zy-browser cleanup');
}
