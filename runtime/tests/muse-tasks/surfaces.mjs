import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';

const cases=[
 '请交给当前宿主的 Work 在工作区生成一个可离线筛选方案的交互比较表。数据来源为我提供的虚构报价单：松林每月28元、容量50GB、支持邮件，云海每月46元、容量120GB、支持电话。只交付一个文件，不要静态报告。',
 '请交给当前宿主的 Work 在工作区生成一个可离线修改数量并即时重算总价的试算器。来源是我的虚构采购清单：台灯2件单价120.50元，灯泡3件单价19.90元。只交付一个文件。',
 '请交给当前宿主的 Work 在工作区生成一份可离线改数量的运费试算器，数据来自本条虚构报价：同城7箱每箱6.35元，外地4箱每箱18.15元，保温袋5只每只2元。只交付一个文件。'
];
export async function exercise({api,workRoot,homeDir,dshHome,check,sleep,setSession}){
  console.log('isolated',workRoot);
  const dir=join(homeDir,'work');
  for(const [i,text] of cases.entries()){
    if(process.env.ZY_CASE && String(i+1)!==process.env.ZY_CASE)continue;
    const {sessionId}=await api.rpc('session/create',{request:{agentPreset:'dsh-go-companion',cwd:dir}});
    setSession(sessionId);
    await api.rpc('session/prompt',{request:{sessionId,requestId:crypto.randomUUID(),mode:'queue',content:[{type:'text',text}]}});
    let row;
    for(let n=0;n<180;n++){
      await sleep(500);
      const index=await readFile(join(dshHome,'dsh-go','muse-tasks.json'),'utf8').catch(()=>null);
      row=index&&JSON.parse(index).tasks.find(t=>t.chat.sessionId===sessionId);
      if(row?.review==='delivered')break;
    }
    console.log('case',i+1,row?.taskId,row?.lastStatus,row?.review,row?.plan?.stopReason);
    check('completed Work',row?.lastStatus==='completed'&&row.review==='delivered');
    const task=(await api.get('/dsh-go/v1/muse/tasks/'+row.taskId)).body.task;
    const events=(await api.rpc('session/events',{request:{address:{kind:'session',sessionId},maxMessages:200}})).records.map(r=>r.event);
    const reply=events.find(e=>e.type==='assistant/message'&&e.data.message.id===row.deliveredMessageId);
    check('original Chat',task.chat.sessionId===sessionId&&reply&&task.surfaceReplySeq===reply.seq&&row.reviewMode==='model');
    const proof=task.executionEvidence?.facts.find(f=>f.readback?.artifactPath)?.readback;
    check('verified surface',proof?.status==='matches-write');
    const bytes=await readFile(join(dir,proof.artifactPath));
    check('same SHA',createHash('sha256').update(bytes).digest('hex')===proof.sha256,proof.sha256);
    await writeFile(join(workRoot,'case'+(i+1)+'.json'),JSON.stringify({text,task,reply,bytes:bytes.toString('base64')}));
  }
}
