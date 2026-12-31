// Native synthetic OpenAI loopback model; use actual tool output for CAS version.
import {createServer} from 'node:http';
import {readFileSync,appendFileSync} from 'node:fs';
const port=+process.argv[2], targetFile=process.argv[3], logFile=process.argv[4];
const content=m=>typeof m?.content==='string'?m.content:JSON.stringify(m?.content??'');
const phases=new Map();
const server=createServer(async(req,res)=>{
 const chunks=[];for await(const c of req)chunks.push(c);
 if(req.url==='/v1/models'){res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify({object:'list',data:[{id:'deepseek-v4.1-flash',object:'model'}]}));}
 if(req.url!=='/v1/chat/completions'){res.writeHead(404);return res.end();}
 const body=JSON.parse(Buffer.concat(chunks));const messages=body.messages??[], tools=body.tools??[], main=tools.length>0;
 const userCases=messages.filter(m=>m.role==='user'&&/OWNER_CASE_[A-Z_]+/.test(content(m))&&!content(m).includes('<memos_context>'));
 const newest=userCases.at(-1);
 const scenario=content(newest).match(/OWNER_CASE_([A-Z_]+)/)?.[1];
 const key=String(req.headers['x-opencode-session']??'')+'|'+content(newest)+'|'+userCases.length;
 const phase=main?(phases.get(key)??0):0;if(main)phases.set(key,phase+1);
 const last=messages.findLast(m=>m.role==='tool')??messages.at(-1), lastContent=content(last);
 let call=null,text='已结束合成测试。';
 const target=(()=>{try{return JSON.parse(readFileSync(targetFile,'utf8'));}catch{return {};}})();
 const findVersion=lastContent.match(/version=([a-f0-9]{16})/)?.[1];
 if(main){
   if(phase===1&&findVersion&&['CORRECT','FORGET','STALE','WRONG_TARGET'].includes(scenario)){
     const forget=scenario==='FORGET',stale=scenario==='STALE',wrong=scenario==='WRONG_TARGET';
     call={name:'memos_manage_owner_memory',args:{action:forget?'forget':'correct',category:'preference',confidence:'explicit',
       ...(forget?{}:{quote:'我长期喜欢珊瑚绿色'}),instruction:forget?'请忘记珊瑚绿色':wrong?'请更正另一个爱好':'请更正星空灰色',
       reference:forget?'珊瑚绿色':wrong?'另一个爱好':'星空灰色',targetId:target.id,expectedVersion:stale?'0000000000000000':findVersion}};
   }else if(phase>0){
     text=lastContent.includes('"verified":true')?'原生记录已核实。':'按真实工具结果报告，不伪称成功。';
   }else if(['CORRECT','FORGET','STALE','WRONG_TARGET','ACTIVE_GET'].includes(scenario)){
     call={name:'memos_get',args:{kind:'trace',id:target.id}};
   }else if(scenario==='ACTIVE_RECALL'){
     call={name:'memos_search',args:{query:'我长期喜欢珊瑚绿色',maxResults:5}};
    }else if(scenario==='NEED'){
     call={name:'memos_manage_owner_memory',args:{action:'remember',category:'need',needState:'open',quote:'我一直需要更可靠的备份方案',confidence:'explicit'}};
   }else if(scenario==='FACT'){
     call={name:'memos_manage_owner_memory',args:{action:'remember',category:'fact',quote:'我的固定设备代号是晨星',confidence:'explicit'}};
   }else if(scenario==='FOREIGN'){
     call={name:'memos_manage_owner_memory',args:{action:'forget',instruction:'请忘记外部偏好',reference:'外部偏好',targetId:target.id,expectedVersion:'0000000000000000'}};
   }else if(scenario==='ACTIVE_REMEMBER'||scenario==='INFERRED'||scenario==='EXTERNAL'||scenario==='WORK'){
     call={name:'memos_manage_owner_memory',args:{action:'remember',category:'preference',quote:scenario==='EXTERNAL'?'我长期喜欢虚构蓝色':'我长期喜欢星空灰色',confidence:scenario==='INFERRED'?'inferred':'explicit'}};
   }
 }
 if(!main)text=lastContent.includes('CANDIDATES:')?'{"ranked":[1,2,3],"sufficient":true}':'{"summary":"合成测试记录","relevance":1}';
 appendFileSync(logFile,JSON.stringify({main,scenario,model:body.model,tools:tools.map(t=>t.function?.name??t.name),call:call?.name??null,hasHelper:String(req.headers['x-opencode-session']??'').startsWith('memos-helper-')})+'\n');
 res.writeHead(200,{'content-type':'text/event-stream'});
 const send=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',created:1,model:body.model,choices:[{index:0,delta,finish_reason}]})+'\n\n');
 if(call){send({role:'assistant',tool_calls:[{index:0,id:'call_'+Date.now(),type:'function',function:{name:call.name,arguments:JSON.stringify(call.args)}}]});send({},'tool_calls');}
 else {send({role:'assistant',content:text});send({},'stop');}
 res.end('data: [DONE]\n\n');
});server.listen(port,'127.0.0.1');
