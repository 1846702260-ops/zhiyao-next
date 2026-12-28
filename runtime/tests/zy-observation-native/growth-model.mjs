// Explicit deterministic fixture, not evidence of autonomous model intelligence.
// Responds to actual native API requests, recording only synthetic outcome markers.
import {createServer} from 'node:http';
import {appendFileSync} from 'node:fs';
const args=Object.fromEntries(process.argv.slice(2).map(a=>a.replace(/^--/,'').split('=')));
const port=Number(args.port);
const server=createServer(async(req,res)=>{
  let raw='';for await(const b of req)raw+=b;
  let body;try{body=JSON.parse(raw);}catch{res.writeHead(400).end();return;}
  if(req.url!='/v1/chat/completions'){res.writeHead(404).end();return;}
  const all=JSON.stringify(body.messages??[]);let kind='chat';let content='已收到。';let proof={};
  if(all.includes('个人机会发现器')){
    kind='idea';let input=null;
    for(const msg of body.messages??[])if(msg.role==='user'){
      let t=typeof msg.content==='string'?msg.content:msg.content?.map(x=>x.text??'').join('');
      try{let x=JSON.parse(t);if(Array.isArray(x.memories))input=x;}catch{}
    }
    const memories=input?.memories??[];const mem=memories.find(x=>x.snippet.includes('赤红色'));
    proof={hasNew:Boolean(mem),hasOld:memories.some(m=>m.snippet.includes('青蓝色')),hasForeign:memories.some(m=>m.snippet.includes('FOREIGN_OBS_WITNESS')),memoryRefCount:memories.filter(m=>m.id.startsWith('mem-')).length};
    content=JSON.stringify({proposals:mem?[{title:'按最新纸鸢配色整理材料清单',description:'根据最新纠正后的赤红色配色偏好，整理已确认的材料与待核项。',proposalType:'chat',category:'手工',topic:'纸鸢配色',deliverable:'纸鸢赤红色材料清单',firstStep:'确认手工颜色和材料要求',whyNow:'主人刚明确纠正配色偏好',whyRelevant:'符合最新确定的颜色',constraints:['不购买材料'],requiredCapabilities:['chat'],evidenceRefs:[{kind:'memory',id:mem.id}],feasibility:'ready',scores:{personalRelevance:.98,expectedBenefit:.9,timeliness:.9,novelty:.8,goalAlignment:.3,uncertainty:.1,attentionCost:.1}}]:[]});
  }else if(all.includes('Generate the session title')){kind='title';content='纸鸢资料';}
  if(kind==='chat'){
    const texts=(body.messages??[]).map(m=>typeof m.content==='string'?m.content:(m.content??[]).map(b=>b.text??'').join(' '));
    const latest=[...texts].reverse().find(t=>t.includes('Current runtime context')||t.includes('The following information describes your current session'))??'';
    proof={...proof,hasGrowthFeedback:all.includes('主人已点选的近期动态/点子反馈'),hasFeedbackMarker:all.includes('A1_SYNTHETIC_FEEDBACK_WIDGET'),
      currentGrowthFeedback:latest.includes('主人已点选的近期动态/点子反馈'),currentFeedbackMarker:latest.includes('A1_SYNTHETIC_FEEDBACK_WIDGET'),supersedes:latest.includes('replaces earlier versions of this context')||latest.includes('Earlier runtime-context snapshots no longer apply')};
  }
  appendFileSync(args.out,JSON.stringify({kind,model:body.model,...proof})+'\n');
  res.writeHead(200,{'content-type':'text/event-stream'});
  for(const choice of [{delta:{role:'assistant',content},finish_reason:null},{delta:{},finish_reason:'stop'}])res.write(`data: ${JSON.stringify({id:'fixture',object:'chat.completion.chunk',created:1,model:body.model,choices:[{index:0,...choice}]})}\n\n`);
  res.end('data: [DONE]\n\n');
});
server.listen(port,'127.0.0.1');
