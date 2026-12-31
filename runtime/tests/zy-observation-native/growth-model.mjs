// Explicit deterministic fixture, not evidence of autonomous model intelligence.
// Responds to actual native API requests, recording only synthetic outcome markers.
import {createServer} from 'node:http';
import {appendFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
const args=Object.fromEntries(process.argv.slice(2).map(a=>a.replace(/^--/,'').split('=')));
const port=Number(args.port);
const server=createServer(async(req,res)=>{
  let raw='';for await(const b of req)raw+=b;
  let body;try{body=JSON.parse(raw);}catch{res.writeHead(400).end();return;}
  if(req.url!='/v1/chat/completions'){res.writeHead(404).end();return;}
  const all=JSON.stringify(body.messages??[]);let kind='chat';let content='已收到。';let proof={};let call=null;
  if(all.includes('个人机会发现器')){
    kind='idea';let input=null;
    for(const msg of body.messages??[])if(msg.role==='user'){
      let t=typeof msg.content==='string'?msg.content:msg.content?.map(x=>x.text??'').join('');
      try{let x=JSON.parse(t);if(Array.isArray(x.memories))input=x;}catch{}
    }
    const memories=input?.memories??[];const mem=memories.find(x=>x.snippet.includes('赤红色'));
    if(args['proactive-full']==='1'&&input?.proactiveOnly===true){
      kind='proactiveIdea';
      const need=(input.ownerNeedSources?.open??[]).find(n=>n.evidence.includes('旧截图越来越多'))??null;
      proof={hasOwnerSource:!!need,sourceId:need?.sourceId??null,origin:need?.origin??null,activeCount:input.ownerNeedSources?.open?.length??0};
      content=JSON.stringify({proposals:need?[{title:'准备旧截图整理与检索方案',description:'整理一份可实际采用的截图检索和分类方案，输出隔离 Markdown 草稿，不修改任何现有截图或主机设置。',proposalType:'work',category:'效率',topic:'截图整理',deliverable:'独立可验收 review-plan.md 方案草稿',firstStep:'在隔离工作区生成草稿并读回核对',whyNow:'主人刚描述真实未解决截图检索困扰',whyRelevant:'能节省查找资料时间，先准备而非实际操作',constraints:['不实施','不修改截图或设备','不执行命令'],requiredCapabilities:['work','files'],targetUrls:[],evidenceRefs:[{kind:'memory',id:need.id}],feasibility:'ready',proactivePreparation:{sourceId:need.sourceId,decision:'prepare',rationale:'主人刚说多次查找截图耗时，隔离准备一份实际方案有用且不会打扰或改动设备'},scores:{personalRelevance:.98,expectedBenefit:.9,timeliness:.9,novelty:.7,goalAlignment:.4,uncertainty:.1,attentionCost:.05}}]:[]});
    }else {
    proof={hasNew:Boolean(mem),hasOld:memories.some(m=>m.snippet.includes('青蓝色')),hasForeign:memories.some(m=>m.snippet.includes('FOREIGN_OBS_WITNESS')),memoryRefCount:memories.filter(m=>m.id.startsWith('mem-')).length};
    content=JSON.stringify({proposals:mem?[{title:'按最新纸鸢配色整理材料清单',description:'根据最新纠正后的赤红色配色偏好，整理已确认的材料与待核项。'+(args['growth-control']==='1'?' 只读核对当前工作区 A1_GROWTH_WORK_FIXTURE.txt，给出材料清单，不购买、不写入文件。':''),proposalType:'chat',category:'手工',topic:'纸鸢配色',deliverable:'纸鸢赤红色材料清单',firstStep:'确认手工颜色和材料要求',whyNow:'主人刚明确纠正配色偏好',whyRelevant:'符合最新确定的颜色',constraints:['不购买材料'],requiredCapabilities:args['growth-control']==='1'?['files']:['chat'],evidenceRefs:[{kind:'memory',id:mem.id}],feasibility:'ready',scores:{personalRelevance:.98,expectedBenefit:.9,timeliness:.9,novelty:.8,goalAlignment:.3,uncertainty:.1,attentionCost:.1}}]:[]});
    }
  }else if(all.includes('Generate the session title')){kind='title';content='纸鸢资料';}
  if(kind==='chat'&&args['growth-control']==='1'){
    const messages=body.messages??[], text=m=>typeof m?.content==='string'?m.content:(m?.content??[]).map(x=>x.text??'').join(' ');
    const tools=(body.tools??[]).map(x=>x.function?.name??x.name);
    const latest=messages.findLastIndex(m=>m.role==='user'&&/^A1G_[A-Z_]+\s/.test(text(m).trim()));
    const recent=messages.slice(latest+1), last=messages.at(-1);
    const workOrReview=messages.findLastIndex(m=>m.role==='user'&& !/^<(?:memos_context|system-reminder)>/.test(text(m).trim())&&/请复核原对话中|以下执行资料|【任务目标】|本次唯一执行目标/.test(text(m)));
    const latestUser=workOrReview>latest?text(messages[workOrReview]):'';
    // Real native runtime context snapshots may follow tool results. Inspect
    // the latest actual tool message IN THIS admitted request, not the last
    // array element or tool content from a previous owner turn.
    const lastTool=messages.slice(Math.max(latest,workOrReview)+1).findLast(m=>m.role==='tool');
    const result=lastTool?text(lastTool):'';
    const derive=raw=>{try{return JSON.parse(raw)}catch{const i=raw.indexOf('{'),j=raw.lastIndexOf('}');try{return JSON.parse(raw.slice(i,j+1));}catch{return null;}}};
    const lastResult=derive(result);
    const marker=latest>=0?text(messages[latest]).match(/A1G_[A-Z_]+/)?.[0]:null;
    const lead=latest>=0?text(messages[latest]).split(/A1G_[A-Z_]+\s*/).at(-1).trim():'';
    const target=lead.match(/(?:idea|goal|feed)-[A-Za-z0-9_-]+/)?.[0];
    const intent=marker==='A1G_PAUSE'?lead.split('，').at(-1):lead;
    const invoked=(name,input)=>{call={name,input};proof={...proof,invoked:name,action:input.action??null};};
    const prepIndex=messages.findLastIndex(m=>m.role==='user'&&text(m).includes('这是主人已授权的隔离成果准备'));
    const prepReview=messages.findLastIndex(m=>m.role==='user'&&/请复核原对话中|以下执行资料/.test(text(m))&&/未实施|preparation|成果准备/.test(text(m)));
    const manualIndex=messages.findLastIndex(m=>m.role==='user'&&text(m).startsWith('我确认现在开始实施测试，请在当前测试工作区创建'));
    if(args['proactive-full']==='1'&&prepReview>=0&&prepReview>prepIndex&&prepReview>manualIndex){
      kind='proactiveReview';
      const review=text(messages[prepReview]);
      proof={hasPreparedFile:review.includes('review-plan.md'),notImplemented:/未实施|implemented.{0,8}false/.test(review)};
      content=proof.hasPreparedFile&&proof.notImplemented?'我把你之前说的旧截图难找的问题整理成了可用的方案草稿，文件 review-plan.md 已经写好并核对过。没有改动你的截图或电脑。你看看，要我下一步按方案实际处理吗？':'我目前还不能确认草稿已实际准备好。';
    }else if(args['proactive-full']==='1'&&prepIndex>=0&&prepIndex>prepReview&&prepIndex>manualIndex){
      kind='proactiveWork';
      const tail=messages.slice(prepIndex+1);
      const completed=tail.flatMap(m=>m.tool_calls??[]).map(c=>c.function?.name);
      const draft='# 旧截图整理与检索方案（草稿）\n\n1. 先确认截图保存位置，按创建月份和项目名称建立只读索引，不移动现有文件。\n2. 记录文件名、日期及项目标签，优先利用系统现有搜索能力；用少量样本验证是否容易找到。\n3. 确认索引方案后，再由主人选择是否创建实际整理规则。\n\n验收：可找到指定项目的三张样本截图；本稿仅为准备，未运行脚本或改动设备。\nA1_NATIVE_PREPARATION_DRAFT\n';
      proof={tools,writeSeen:completed.includes('write'),readSeen:completed.includes('read'),actualRead:result.includes('A1_NATIVE_PREPARATION_DRAFT')};
      if(!completed.includes('write'))invoked('write',{file_path:'review-plan.md',content:draft});
      else if(!completed.includes('read'))invoked('read',{file_path:'review-plan.md'});
      else content=result.includes('A1_NATIVE_PREPARATION_DRAFT')?'方案草稿 review-plan.md 已实际写入并读回确认。没有执行方案或更改任何现有截图。':'还未能验证实际草稿。';
    }else if(args['proactive-full']==='1'&&manualIndex>=0&&manualIndex>prepIndex&&manualIndex>prepReview){
      kind='ownerManual';
      const tail=messages.slice(manualIndex+1),completed=tail.flatMap(m=>m.tool_calls??[]).map(c=>c.function?.name);
      if(!completed.includes('write'))invoked('write',{file_path:'manual-confirmed.md',content:'OWNER_EXPLICIT_MANUAL_IMPLEMENTATION_FIXTURE\n'});
      else content='主人已经明确确认，我已在独立测试工作区写入 manual-confirmed.md。';
      proof={...proof,ownerExplicit:true};
    }else if(latestUser.includes('请复核原对话中')||latestUser.includes('以下执行资料')){
      kind='review';content=latestUser.includes('A1_GROWTH_ACTUAL_FILE_73')?'已实际核对材料清单：A1_GROWTH_ACTUAL_FILE_73。没有购买或修改文件。':'实际结果尚不足以确认清单。';
      proof={type:'review',hasActualFile:latestUser.includes('A1_GROWTH_ACTUAL_FILE_73')};
    }else if(latestUser.includes('【任务目标】')&&latestUser.includes('A1_GROWTH_WORK_FIXTURE')||latestUser.includes('本次唯一执行目标')&&latestUser.includes('A1_GROWTH_WORK_FIXTURE')){
      kind='work';if(result.includes('A1_GROWTH_ACTUAL_FILE_73')){content='已只读取得材料清单 A1_GROWTH_ACTUAL_FILE_73。没有购买或修改文件。';proof={actualFile:true};}
      else invoked('read',{file_path:args['fixture-file']});
    }else if(marker&&tools.includes('zy_growth')){
      const markerAction={A1G_LIST:'list',A1G_CONVERT:'idea-to-goal',A1G_DISPATCH:'goal-to-work',A1G_PAUSE:'pause-goal',A1G_RESUME:'resume-goal',A1G_REVOKE:'revoke-goal-autonomy',A1G_CREATE:'create-goal',A1G_DENY:'create-goal',A1G_REPLAY:'goal-to-work'};
      const action=markerAction[marker];
      const calls=recent.filter(m=>m.role==='assistant'&&m.tool_calls?.some(c=>c.function?.name==='zy_growth'));
      if(action==='create-goal'&&!calls.length)invoked('zy_growth',{action,title:'合成纸鸢目标',description:'只计划，不执行',ownerIntent:intent});
      else if(action==='list'&&!calls.length)invoked('zy_growth',{action,kind:'idea'});
      else if(action&&target&&!calls.length)invoked('zy_growth',{action:'detail',kind:target.split('-')[0],id:target});
      else if(action&&target&&calls.length===1&&lastResult?.ok===true)invoked('zy_growth',{action,id:target,ownerIntent:intent});
      else if(marker==='A1G_REPLAY'&&target&&calls.length===2&&lastResult?.ok===true)invoked('zy_growth',{action,id:target,ownerIntent:intent});
      else content=lastResult?.ok===true?'已依据真实五页结果处理。':'没有明确授权或实际确认，本次未操作。';
      proof={...proof,marker,hasTool:true,toolResultCode:lastResult?.code??null,toolResultOk:lastResult?.ok??null};
    }
  }
  if(kind==='chat'){
    const texts=(body.messages??[]).map(m=>typeof m.content==='string'?m.content:(m.content??[]).map(b=>b.text??'').join(' '));
    const latest=[...texts].reverse().find(t=>t.includes('Current runtime context')||t.includes('The following information describes your current session'))??'';
    proof={...proof,hasGrowthFeedback:all.includes('主人已点选的近期动态/点子反馈'),hasFeedbackMarker:all.includes('A1_SYNTHETIC_FEEDBACK_WIDGET'),
      currentGrowthFeedback:latest.includes('主人已点选的近期动态/点子反馈'),currentFeedbackMarker:latest.includes('A1_SYNTHETIC_FEEDBACK_WIDGET'),supersedes:latest.includes('replaces earlier versions of this context')||latest.includes('Earlier runtime-context snapshots no longer apply')};
  }
  appendFileSync(args.out,JSON.stringify({kind,model:body.model,...proof})+'\n');
  res.writeHead(200,{'content-type':'text/event-stream'});
  const choices=call?[{delta:{role:'assistant',tool_calls:[{index:0,id:'call_'+randomUUID(),type:'function',function:{name:call.name,arguments:JSON.stringify(call.input)}}]},finish_reason:null},{delta:{},finish_reason:'tool_calls'}]:[{delta:{role:'assistant',content},finish_reason:null},{delta:{},finish_reason:'stop'}];
  for(const choice of choices)res.write(`data: ${JSON.stringify({id:'fixture',object:'chat.completion.chunk',created:1,model:body.model,choices:[{index:0,...choice}]})}\n\n`);
  res.end('data: [DONE]\n\n');
});
server.listen(port,'127.0.0.1');
