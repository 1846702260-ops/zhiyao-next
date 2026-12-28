// An already owner-authorized native DSH scheduled occurrence, never a new
// authorization from the model or a string pretending to be a reminder.
// DSH itself builds the framing and commits its native delivery history; we
// only correlate the exact native MessageId, destination, time and prompt.
import {createHash} from 'node:crypto';

const SINGLE='[SCHEDULE REMINDER]';
const BATCH='[SCHEDULE REMINDER BATCH]';
const ORIGIN='This is a scheduled message from the user';
const scheduleIdOk=id=>typeof id==='string'&&/^schedule-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id);
const messageIdOk=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{8,80}$/.test(id);
const instantOk=t=>typeof t==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(t)&&Number.isFinite(Date.parse(t));
const valid=x=>x&&typeof x==='object'&&Object.keys(x).length===3&&scheduleIdOk(x.schedule_id)&&instantOk(x.occurrence_at)&&typeof x.reminder_prompt==='string'&&x.reminder_prompt.trim().length>0;

/** The real rc.4 timed-message shapes. Source/change/manual observations
 * cannot inject data into this accepted envelope. Batch payloads remain
 * separate owner-authorized instructions, never one combined authority. */
export function parseScheduleDelivery(message) {
  if(message?.source?.kind!=='schedule'||!messageIdOk(message.id)||!Array.isArray(message.content)||message.content.length!==1||message.content[0]?.type!=='text')return [];
  const text=message.content[0].text;
  if(typeof text!=='string'||text.length>512_000)return [];
  try {
    const lines=text.split('\n');if(lines[1]!==ORIGIN)return [];
    let records;
    if(lines.length===5&&lines[0]===SINGLE&&lines[2].startsWith('schedule_id_json: ')&&lines[3].startsWith('occurrence_at: ')&&lines[4].startsWith('reminder_prompt_json: ')){
      records=[{schedule_id:JSON.parse(lines[2].slice(18)),occurrence_at:lines[3].slice(15),reminder_prompt:JSON.parse(lines[4].slice(22))}];
      const x=records[0];if(!valid(x)||text!==[SINGLE,ORIGIN,`schedule_id_json: ${JSON.stringify(x.schedule_id)}`,`occurrence_at: ${x.occurrence_at}`,`reminder_prompt_json: ${JSON.stringify(x.reminder_prompt)}`].join('\n'))return [];
    }else if(lines.length===3&&lines[0]===BATCH&&lines[2].startsWith('reminders_json: ')){
      records=JSON.parse(lines[2].slice(16));if(!Array.isArray(records)||!records.length||!records.every(valid))return [];
      const canonical=records.map(x=>({schedule_id:x.schedule_id,occurrence_at:x.occurrence_at,reminder_prompt:x.reminder_prompt}));
      if(text!==[BATCH,ORIGIN,`reminders_json: ${JSON.stringify(canonical)}`].join('\n'))return [];
    }else return [];
    // One latest occurrence per native task in a batch. A duplicate or
    // malformed entry invalidates the envelope rather than widening its scope.
    if(new Set(records.map(x=>x.schedule_id)).size!==records.length)return [];
    return records.map(x=>({scheduleId:x.schedule_id,occurrenceAt:x.occurrence_at,prompt:x.reminder_prompt,messageId:message.id}));
  }catch{return [];}
}

export const scheduleOccurrenceRef=x=>createHash('sha256').update(`schedule-occurrence\u0000${x.scheduleId}\u0000${x.occurrenceAt}`).digest('hex');

const timeout=Symbol('timeout');
async function bounded(read,ms,signal){
  if(signal?.aborted)return timeout;
  let timer,abort;
  try{return await Promise.race([Promise.resolve().then(read),new Promise(resolve=>{timer=setTimeout(()=>resolve(timeout),ms);abort=()=>resolve(timeout);signal?.addEventListener('abort',abort,{once:true});})]);}
  catch{return timeout;}
  finally{clearTimeout(timer);if(abort)signal?.removeEventListener('abort',abort);}
}
function taskAllows(task,entry,sessionId){
  if(task?.code==='schedule_not_found')return 'schedule_revoked';
  if(!task||task.id!==entry.scheduleId||typeof task.prompt!=='string'||!['active','paused','ended'].includes(task.status))return 'schedule_unverified';
  // Pause, delete or changed prompt/target cannot be used to admit fresh
  // delegated work, even if an earlier message was already in the inbox.
  if(task.status==='paused'||task.prompt!==entry.prompt)return 'schedule_revoked';
  const target=task.target;
  if(!target||!['session','new_once','new'].includes(target.kind))return 'schedule_unverified';
  if((target.kind==='session'||target.kind==='new_once')&&typeof target.sessionId==='string'&&target.sessionId!==sessionId)return 'schedule_revoked';
  if(target.kind==='session'&&target.sessionId!==sessionId)return 'schedule_revoked';
  return null;
}

/** Resolve the native committed delivery at execution time, not inbox claim.
 * Native scheduler queues first and saves history only after inbox flush. A
 * short, bounded wait is necessary for that race; no new model call, store or
 * scheduling service. Never accept matching text/lastDelivery alone. */
export async function verifyScheduleDelivery(schedule,entry,sessionId,{signal,waitMs=1800}={}){
  if(!schedule||typeof schedule.history!=='function'||typeof schedule.view!=='function'||!entry||typeof sessionId!=='string')return {ok:false,kind:'schedule_unverified'};
  const deadline=Date.now()+Math.max(0,waitMs);
  do{
    if(signal?.aborted)return {ok:false,kind:'user_cancelled'};
    const budget=Math.max(1,Math.min(300,deadline-Date.now()));
    const [view,history]=await Promise.all([
      bounded(()=>schedule.view({id:entry.scheduleId}),budget,signal),
      bounded(()=>schedule.history({id:entry.scheduleId,limit:100}),budget,signal),
    ]);
    // Do not pile up outstanding reads if the native service itself is slow.
    // A later tool attempt can retry the same native occurrence.
    if(view===timeout||history===timeout)return {ok:false,kind:signal?.aborted?'user_cancelled':'schedule_delivery_pending'};
    if(view!==timeout){const invalid=taskAllows(view,entry,sessionId);if(invalid)return {ok:false,kind:invalid};}
    if(history!==timeout&&history?.code==='schedule_not_found')return {ok:false,kind:'schedule_revoked'};
    if(view!==timeout&&history!==timeout&&history?.id===entry.scheduleId&&Array.isArray(history.records)){
      const receipt=history.records.find(r=>r?.messageId===entry.messageId&&r.targetSessionId===sessionId&&r.scheduledAt===entry.occurrenceAt);
      if(receipt){
        if(receipt.prompt!==entry.prompt||!instantOk(receipt.deliveredAt))return {ok:false,kind:'schedule_unverified'};
        // Recheck current native task before giving this occurrence authority;
        // that closes ordinary pause/modify/delete races without changing the
        // scheduler or claiming transactional execution across its own API.
        const latest=await bounded(()=>schedule.view({id:entry.scheduleId}),Math.max(1,Math.min(300,deadline-Date.now())),signal);
        if(latest!==timeout){const invalid=taskAllows(latest,entry,sessionId);if(!invalid)return {ok:true,ref:scheduleOccurrenceRef(entry)};return {ok:false,kind:invalid};}
      }
    }
    if(Date.now()>=deadline)break;
    await bounded(()=>new Promise(r=>setTimeout(r,50)),Math.min(60,Math.max(1,deadline-Date.now())),signal);
  }while(Date.now()<deadline);
  return {ok:false,kind:signal?.aborted?'user_cancelled':'schedule_delivery_pending'};
}
