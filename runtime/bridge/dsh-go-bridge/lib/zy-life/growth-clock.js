// Owner-local civil day/window math; UTC instants remain the durable schedule.
// No additional timer, OS clock change or network dependency.
export const DEFAULT_GROWTH_ZONE='Asia/Shanghai';
const fmtCache=new Map();
export function normalizeGrowthZone(value=DEFAULT_GROWTH_ZONE){
  if(typeof value!=='string'||value.length>100||!value.trim())throw Error('timezone 必须是有效的 IANA 时区');
  try{return new Intl.DateTimeFormat('en-US',{timeZone:value}).resolvedOptions().timeZone;}
  catch{throw Error('timezone 必须是有效的 IANA 时区');}
}
export function growthZone(schedule){
  // Legacy records had the explicit Asia/Shanghai contract. Do not silently
  // change them to the server OS, nor infer a zone from network location.
  return normalizeGrowthZone(schedule?.timezone??DEFAULT_GROWTH_ZONE);
}
function formatter(zone){
  if(!fmtCache.has(zone)){
    if(fmtCache.size>=32)fmtCache.delete(fmtCache.keys().next().value);
    fmtCache.set(zone,new Intl.DateTimeFormat('en-GB',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',calendar:'gregory',numberingSystem:'latn'}));
  }
  return fmtCache.get(zone);
}
export function localParts(ms,zone=DEFAULT_GROWTH_ZONE){
  const p=Object.fromEntries(formatter(zone).formatToParts(new Date(ms)).filter(x=>x.type!=='literal').map(x=>[x.type,x.value]));
  return {date:p.year+'-'+p.month+'-'+p.day,year:Number(p.year),month:Number(p.month),day:Number(p.day),hour:Number(p.hour),minute:Number(p.minute),second:Number(p.second)};
}
function civilNumber(p){return Date.UTC(p.year,p.month-1,p.day,p.hour??0,p.minute??0,p.second??0);}
function addCivilDays(p,delta){const d=new Date(Date.UTC(p.year,p.month-1,p.day+delta));return {year:d.getUTCFullYear(),month:d.getUTCMonth()+1,day:d.getUTCDate()};}
// IANA wall clock conversion. Candidates use offsets around the target civil
// day, so the repeated clock chooses its first occurrence; a missing hour/day
// advances to the first actual valid instant rather than looping or double-running.
function civilAt(date,hour,zone){
  const target=civilNumber({...date,hour}), samples=[];
  for(let h=-48;h<=48;h+=6){
    const t=target+h*3600e3;
    samples.push(civilNumber(localParts(t,zone))-t);
  }
  const candidates=[...new Set(samples)].map(offset=>target-offset).sort((a,b)=>a-b);
  const exact=candidates.filter(t=>civilNumber(localParts(t,zone))===target);
  if(exact.length)return exact[0];
  // Search only the gap between offset candidates, with a bounded binary
  // search for the transition; works for half-hour changes and skipped dates.
  const later=candidates.filter(t=>civilNumber(localParts(t,zone))>=target);
  if(!later.length)throw Error('growth-clock-unresolved');
  let hi=later[0],lo=hi-48*3600e3;
  for(let i=0;i<56&&hi-lo>1000;i++){
    const mid=Math.floor((lo+hi)/2000)*1000;
    if(mid<=lo)break;
    if(civilNumber(localParts(mid,zone))>=target)hi=mid;else lo=mid;
  }
  return hi;
}
export function inWindow(ms,window,zone=DEFAULT_GROWTH_ZONE){
  const {hour}=localParts(ms,zone);
  return window.startHour<window.endHour
    ? hour>=window.startHour&&hour<window.endHour
    : hour>=window.startHour||hour<window.endHour;
}
export function windowStartAfter(ms,window,zone=DEFAULT_GROWTH_ZONE){
  const day=localParts(ms,zone);
  for(let n=0;n<4;n++){
    const t=civilAt(addCivilDays(day,n),window.startHour,zone);
    if(t>ms&&inWindow(t,window,zone))return t;
  }
  throw Error('growth-window-unresolved');
}
export function nextCivilMidnight(ms,zone=DEFAULT_GROWTH_ZONE){
  const day=localParts(ms,zone);
  for(let n=1;n<4;n++){
    const t=civilAt(addCivilDays(day,n),0,zone);
    if(t>ms)return t;
  }
  throw Error('growth-midnight-unresolved');
}
export function scheduleLocalDate(schedule,ms){return localParts(ms,growthZone(schedule)).date;}
export function budgetDate(schedule,ms){
  // Owner changes timezone without manufacturing new daily spending capacity.
  // The carried day remains charged through the later of old/new reset instants.
  const carry=Date.parse(schedule?.budgetCarryUntil??'');
  return Number.isFinite(carry)&&ms<carry&&typeof schedule?.runsToday?.date==='string'
    ? schedule.runsToday.date : scheduleLocalDate(schedule,ms);
}
export function nextBudgetWindow(schedule,ms){
  const zone=growthZone(schedule);
  const carry=Date.parse(schedule?.budgetCarryUntil??'');
  const carriedDay=schedule?.runsToday?.date;
  const carryActive=Number.isFinite(carry)&&ms<carry;
  const regular=nextCivilMidnight(ms,zone);
  const next=carryActive&&scheduleLocalDate(schedule,ms)!==carriedDay?carry:Math.max(regular,carryActive?carry:0);
  return inWindow(next,schedule.timeWindow,zone)?next:windowStartAfter(next,schedule.timeWindow,zone);
}
export function ownerWindowStartAfter(schedule,ms){return windowStartAfter(ms,schedule.timeWindow,growthZone(schedule));}
export function ownerInWindow(schedule,ms){return inWindow(ms,schedule.timeWindow,growthZone(schedule));}
