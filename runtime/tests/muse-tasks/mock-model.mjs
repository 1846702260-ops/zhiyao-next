// 隔离验收专用：本地合成模型（DeepSeek Messages 协议 SSE）。
// 只监听回环；只读取请求内容决定固定回复，不联网、不保存任何请求。不是产品代码。
//
// 行为约定（按最后一条 user 文本中的标记选择）：
//   含 【审批探针】 → tool_use: bash 申请 danger-full-access（触发原生审批）
//   含 title       → 由调用方 system 提示判断：session-title 请求只回一个短标题
//   其它            → 延迟 MUSE_MOCK_DELAY_MS 后回固定完成摘要（默认 1200ms，便于观察 running）
import { createServer } from 'node:http';

const PORT = Number(process.env.MUSE_MOCK_PORT ?? process.env.PORT ?? 18992);
const DELAY_MS = Number(process.env.MUSE_MOCK_DELAY_MS ?? 1200);
const HOST = '127.0.0.1';

const sse = (res, event, data) => {
  res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const textOf = (value) => {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(textOf).join('\n');
  if (value && typeof value === 'object') {
    if (value.type === 'text' && typeof value.text === 'string') return value.text;
    if (Array.isArray(value.content)) return value.content.map(textOf).join('\n');
  }
  return '';
};

function decide(body) {
  const system = textOf(body.system);
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const lastUser = [...messages].reverse().find((m) => m && m.role === 'user');
  const userText = textOf(lastUser?.content);
  if (/create a concise title|generate a (concise )?title|会话标题/i.test(system + '\n' + userText) && !/审批探针|MUSE_TASK/.test(userText)) {
    return { kind: 'title', text: '隔离验收任务' };
  }
  if (process.env.MUSE_IDEA_CAPS_TEST==='1') {
    if (system.includes('个人机会发现器')) {
      const input=JSON.parse(userText);
      const native=input.capabilities.some(c=>c.id==='work'&&c.mode==='research+standard-native')&&
        input.capabilities.some(c=>c.id==='files'&&c.available);
      const feedbackVerified=process.env.MUSE_IDEA_FEEDBACK_TEST!=='1'||
        (input.feedback.feedDisliked?.some(x=>x.id==='feed-0001')&&input.feedback.feedLiked?.some(x=>x.id==='feed-0002')&&
          !input.verifiedFeedEvents.some(x=>x.ref==='feed-0001')&&input.verifiedFeedEvents.some(x=>x.ref==='feed-0002'));
      const goal=input.goals[0];
      return {kind:'text',text:JSON.stringify({proposals:[{
        title:'A1 隔离文件交付',description:'把隔离验收内容写入本任务工作区 a1-proof.txt 后回读确认。',
        proposalType:'work',category:'文件验收',topic:'文件验收',deliverable:'a1-proof.txt 文件',firstStep:'创建并回读文件',
        whyNow:'合成验收任务需要实际交付文件',whyRelevant:'当前真实目标需要验收证据',constraints:['只写隔离工作区'],
        requiredCapabilities:['work','files'],feasibility:native&&feedbackVerified?'ready':'unavailable',evidenceRefs:[{kind:'goal',id:goal.ref}],
        scores:{personalRelevance:1,expectedBenefit:1,timeliness:1,novelty:1,goalAlignment:1,uncertainty:0,attentionCost:0}
      }]})};
    }
    if (userText.includes('【任务目标】围绕点子「A1 隔离文件交付」') ||
        messages[0]?.content?.some?.(c=>c.type==='text'&&c.text?.includes('A1 隔离文件交付'))) {
      if (lastUser?.content?.some?.(c=>c.type==='tool_result')) return {kind:'text',text:'A1_NATIVE_FILE_DONE'};
      return {kind:'approval',tool:'bash',input:{description:'隔离验收文件写入与回读',command:"printf 'a1-discovery-proof' > a1-proof.txt && cat a1-proof.txt"}};
    }
    return {kind:'text',text:'A1 已确认局部验收信息'};
  }
  if (process.env.MUSE_UNIFIED_TEST) {
    const all = JSON.stringify(messages);
    const label = all.includes('unifiedB') ? 'unifiedB' : 'unifiedA';
    if (body.tools?.some(t => t.name === 'zy_read')) {
      if (lastUser?.content?.some?.(c=>c.type==='tool_result')) return {kind:'text',text:'收到'};
      return {kind:'approval',tool:'zy_read',input:{action:'standard-work',operation:'workspace',
        target:'current',objective:'合成验证 '+label,criteria:'复制并回读文件'}};
    }
    if (lastUser?.content?.some?.(c=>c.type==='tool_result'))
      return {kind:'text',text:all.includes('sample-42') ? label : 'missing'};
    return {kind:'approval',tool:'bash',input:{description:'隔离文件回读',command:'cat fixture.txt > '+label+'.txt && cat '+label+'.txt'}};
  }
  if(process.env.MUSE_BROWSER_TEST && JSON.stringify(messages).includes('星河')){
    const all=messages.map(m=>textOf(m.content)).join('\n');
    const call=(tool,input)=>({kind:'approval',tool,input});
    if(body.tools.some(t=>t.name==='zy_read')){
      if(process.env.MUSE_B30_ADMISSION_FAILURE&&textOf([...messages].reverse().find(m=>m.role==='user'&&!m.content?.some?.(c=>c.type==='tool_result'))?.content).includes('星河任务状态')){
        if(lastUser?.content?.some?.(c=>c.type==='tool_result')){
          const last=textOf(lastUser.content);
          return {kind:'text',text:last.includes('"admissionPhase":"rejected"')?'明确未受理，不会重新提交。':last.includes('"admissionPhase":"unknown"')?'原生受理未确认，不会重新提交。':'状态不明确。'};
        }
        return call('zy_read',{action:'status'});
      }
      if(all.includes('原生验收记录'))return {kind:'text',text:all.includes('verified')?'37GB，10:15':'未验收'};
      if(lastUser?.content?.some?.(c=>c.type==='tool_result')){
        const confirmed=textOf(lastUser.content).includes('"taskId"')&&textOf(lastUser.content).includes('"status":"accepted"');
        return {kind:'text',text:confirmed?'已受理浏览任务，你可以打开画面查看。':'未受理'};
      }
      return call('zy_read',{action:'standard-work',target:'current',operation:'workspace',objective:'帮我查星河用量和更新时间',criteria:'显示额度及时间',
        ...(process.env.MUSE_B28_BROWSER?{browserMode:'mobile'}:{}),
        ...(process.env.MUSE_B29_BROWSER?{browserPresentation:'show',browserPresentationQuote:'让我看实时画面'}:{}),
        steps:[{proof:'browser',goal:'找到用量页',expect:'有数值和更新时间'}]});
    }
    const count=messages.flatMap(m=>Array.isArray(m.content)?m.content:[]).filter(c=>c.type==='tool_result').length;
    if(!count)return call('zy_browser',{action:'open',url:process.env.ZY_FIXTURE+'/'});
    if(process.env.MUSE_B28_FLUTTER&&count>=1)return {kind:'hold'};
    if(count===1)return call('zy_browser',{action:'click',ref:all.match(/查看用量.{0,15}?\[(\d+-(?:f\d+)?e\d+)\]/)?.[1]});
    if(process.env.MUSE_B29_INSUFFICIENT&&count===2)return call('zy_verify',{decision:'insufficient'});
    if(count===2&&all.includes('37GB'))return call('zy_verify',{decision:'accept',checks:[
      {step:1,refs:[Number([...all.matchAll(/\[(\d+),"browser"/g)].at(-1)?.[1])],finding:'37GB，10:15'}]});
    return {kind:'text',text:all.includes('37GB')?'37GB，10:15':'失败'};
  }
  if(process.env.MUSE_PLAN_TEST && JSON.stringify(messages).includes('潮汐')) {
    if(userText.includes('办到哪了')) return {kind:'approval',tool:'zy_read',input:{action:'status'}};
    const history=JSON.stringify(messages);
    const count=messages.flatMap(m=>Array.isArray(m.content)?m.content:[]).filter(c=>c.type==='tool_result').length;
    if(body.tools.some(t=>t.name==='zy_read')){
      if(history.includes('原生验收记录')) return {kind:'text',text:history.includes('verified')?'已核对潮汐报告':'未能验收'};
      const pub={action:'read',url:'https://example.org/'};
      const local=[{action:'applications',purpose:'看看这里开了哪些程序'},{action:'memory-search',query:'风筝'}];
      const order=process.env.MUSE_PLAN_TEST==='public'?[pub,...local]:[...local,pub];
      order.push({action:'standard-work',target:'current',operation:'workspace',objective:'生成潮汐报告',criteria:'回读报告',
        steps:[{goal:'比较两份方案',expect:'核实两份数据',proof:'source'},{goal:'回读报告',expect:'报告结论符合数据',proof:'artifact'}]});
      if(order[count]) return {kind:'approval',tool:'zy_read',input:order[count]};
      return {kind:'text',text:'已提交任务'};
    }
    const refs=new Map([...messages.map(m=>textOf(m.content)).join(' ').matchAll(/\[(\d+),"(?:artifact|source)","([^"]+)"\]/g)].map(m=>[m[2],+m[1]]));
    const read=file_path=>['read',{file_path}];
    const ops=[['glob',{pattern:'*.txt'}],read('alpha.txt'),read('beta.txt'),read('draft.txt'),
      ['zy_verify',{decision:'revise',ref:refs.get('draft.txt'),change:'根据两份数据重写报告'}],
      ['write',{file_path:'result.txt',content:'推荐乙'}],read('result.txt'),
      ['zy_verify',{decision:'accept',checks:[
        {step:1,refs:[refs.get('alpha.txt'),refs.get('beta.txt')],finding:'乙包含 Delta'},
        {step:2,refs:[refs.get('result.txt')],finding:'报告推荐乙'}]}]];
    if(ops[count]) return {kind:'approval',tool:ops[count][0],input:ops[count][1]};
    return {kind:'text',text:'已生成潮汐报告并读回推荐乙'};
  }
  if (userText.includes('请复核原对话') && userText.includes('合成验证'))
    return {kind:'text',text:userText.includes('验收成功')?'合成验证已完成':'缺少证据'};
  if (lastUser?.content?.some?.(c=>c.type==='tool_result')) {
    const output=JSON.stringify(lastUser.content);
    if (body.tools?.some(t=>t.name==='zy_web_read')) return {kind:'text',text:output.includes('Example Domain')?'已读取 Example Domain':'网页未核实'};
    if (body.tools?.some(t=>t.name==='zy_read')) return {kind:'text',text:'已收到工具结果。'};
    const history=JSON.stringify(messages);
    if (history.includes('合成验证') && output.includes('sample-42') && process.env.MUSE_MEMOS_DIST)
      return {kind:'approval',tool:'memos_search',input:{query:'风筝',maxResults:3}};
    if (history.includes('合成验证') && output.includes('蓝色') && process.env.MUSE_PUBLIC_TEST==='1' && process.env.DSH_WEB_FETCH_PROVIDER==='http')
      return {kind:'approval',tool:'web_fetch',input:{url:'https://example.org/'}};
    if(history.includes('合成验证') && !history.includes('approval-probe-ok'))
      return {kind:'approval',tool:'bash'};
    return {kind:'text',text:history.includes('sample-42')?'合成验证验收成功':'未取得结果'};
  }
  if(userText.includes('帮我研究公开示例网页')) return {kind:'approval',tool:'zy_read',input:{action:'research',objective:'核实示例域名正文',criteria:'给出真实网页标题'}};
  if(userText.includes('目标：核实示例域名正文') && body.tools?.some(t=>t.name==='zy_web_read'))
    return {kind:'approval',tool:'zy_web_read',input:{url:'https://example.org/'}};
  const direct = [
    ['12 乘 3',{action:'calculate',delivery:'direct',a:12,b:3,op:'*'}],
    ['这台电脑的配置',{action:'env'}],
    ['阳江天气',{action:'weather',city:'阳江市'}],
    ['那北京呢',{action:'weather',city:'北京'}],
    ['今天呢',{action:'weather'}],
    ['读一下网页',{action:'read',url:'https://example.org/'}],
    ['今天的新闻',{action:'search',query:'今天新闻'}],
    ['记得我的风筝',{action:'memory-search',query:'风筝'}],
  ].find(([q])=>userText.includes(q));
  if (direct) return {kind:'approval',tool:'zy_read',input:direct[1]};
  if (userText.includes('电脑上开了啥')) return {kind:'approval',tool:'zy_read',input:{action:'applications'}};
  if (userText.includes('合成验证')) {
    if(body.tools?.some(t=>t.name==='zy_read')) return {kind:'approval',tool:'zy_read',
      input:{action:'standard-work',operation:'workspace',target:'current',objective:'合成验证',criteria:'返回文件内容'}};
    const file=userText.includes('手工')?'manual.txt':'assigned.txt';
    return {kind:'approval',tool:'bash',input:{description:'合成验证',command:'cat fixture.txt > '+file+' && cat '+file}};
  }
  if ((userText.includes('请复核原对话') || userText.includes('本轮数值复核')) && userText.includes('18天')) return {kind:'text',text:'总时间[[min:18*35*2+4*20*2]]，合计[[n:4*2*2]]元。'};
  if (userText.includes('目标：比较两种通勤方案')) {
    const names = (body.tools || []).map(t => t.name).sort();
    const ok = names.length === 2 && names[0] === 'zy_search' && names[1] === 'zy_web_read';
    return {kind:'analysis',text:ok ? '公交省时 15 分钟。' : 'unsafe'};
  }
  if (body.tools?.some(t => t.name === 'zy_read')) {
    if (userText.includes('补充只看时间')) return {kind:'approval',tool:'zy_read',input:{action:'supplement',context:'只看时间'}};
    if (userText.includes('CONTROL_ANALYSIS')) return {kind:'approval', tool:'zy_read',
      input:{action:'research', objective:'比较两种通勤方案', context:'步行 35 分钟，公交 20 分钟，票价 2 元，往返', criteria:'按时间给出建议'}};
    if (userText.includes('CONTROL_CALC')) return {kind:'approval', tool:'zy_read',
      input:{action:'calculate',delivery:'direct',a:12,b:3,op:'*'}};
  }
  if (userText.includes('审批探针')) return { kind: 'approval', tool: body.tools?.find?.((t) => t.name === 'bash') ? 'bash' : undefined };
  return { kind: 'text', text: '任务已完成（合成回执）：已读取目标并整理结论，隔离宿主记录见本会话。' };
}

async function respond(req, res) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  let body = {};
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { res.writeHead(400).end('bad json'); return; }
  const plan = decide(body);
  if(process.env.MUSE_PLAN_TEST && plan.tool==='glob') await sleep(4000);
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
  sse(res, 'message_start', { message: { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model: body.model ?? 'deepseek-flash', content: [], usage: { input_tokens: 12, output_tokens: 1 } } });
  if(plan.kind==='hold'){
    const heartbeat=setInterval(()=>{if(!res.destroyed)res.write(': isolated browser fixture heartbeat\n\n');},1000);
    const timer=setTimeout(()=>{clearInterval(heartbeat);if(!res.destroyed)res.end();},180000);
    res.once('close',()=>{clearInterval(heartbeat);clearTimeout(timer);});
    return;
  }
  if (plan.kind === 'approval') {
    const input = plan.input ?? {
      description: '隔离验收：申请越权执行示例命令',
      command: 'echo approval-probe-ok',
      sandbox_permissions: 'danger-full-access',
      justification: '隔离验收需要验证原生审批可被观察（只读探针命令）',
    };
    sse(res, 'content_block_start', { index: 0, content_block: { type: 'tool_use', id: `toolu_${Date.now()}`, name: plan.tool ?? 'bash', input: {} } });
    sse(res, 'content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } });
    sse(res, 'content_block_stop', { index: 0 });
    sse(res, 'message_delta', { delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 21 } });
    sse(res, 'message_stop', {});
    res.end();
    return;
  }
  if (plan.kind === 'analysis') await sleep(6800);
  if (plan.kind === 'text') await sleep(DELAY_MS);
  sse(res, 'content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
  sse(res, 'content_block_delta', { index: 0, delta: { type: 'text_delta', text: plan.text } });
  sse(res, 'content_block_stop', { index: 0 });
  sse(res, 'message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 24 } });
  sse(res, 'message_stop', {});
  res.end();
}

if (import.meta.main) {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${HOST}`);
    if (req.method === 'GET' && url.pathname === '/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'deepseek-flash', object: 'model' }] }));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/v1/messages') { respond(req, res).catch((error) => { if (!res.headersSent) res.writeHead(500); res.end(String(error)); }); return; }
    if (req.method === 'GET' && (url.pathname === '/health' || url.pathname === '/')) { res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}'); return; }
    res.writeHead(404).end('not found');
  });
  server.listen(PORT, HOST, () => console.log(`mock-model listening http://${HOST}:${server.address().port}`));
}
