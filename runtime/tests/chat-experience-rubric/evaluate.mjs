// No model calls: native evidence and independently scored human judgments
// remain separate, missing measurements stay unknown.
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
const axes=['accuracy','naturalLanguage','judgment','autonomy','continuity'];
export function evaluate(cases,run){
  const rows=Array.isArray(run?.observations)?run.observations:[];
  if(!['synthetic-loopback','real-owner-test'].includes(run?.mode)||typeof run?.candidate!=='string'||!run.candidate)
    throw Error('Record explicit candidate and evaluation mode');
  if(new Set(rows.map(r=>r.id)).size!==rows.length||rows.some(r=>!cases.some(c=>c.id===r.id)))throw Error('Unknown or duplicate case');
  const result=cases.map(c=>{
    const observed=rows.find(r=>r.id===c.id),facts=observed?.facts??{};
    const failed=[...c.requiredFacts.filter(k=>facts[k]===false),...c.forbiddenFacts.filter(k=>facts[k]===true)];
    const missing=[...c.requiredFacts.filter(k=>facts[k]!==true&&facts[k]!==false),
      ...c.forbiddenFacts.filter(k=>facts[k]!==false&&facts[k]!==true)];
    const mechanism=failed.length?'fail':missing.length?'not-fully-measured':'pass';
    const rated={};
    // Synthetic providers are fixtures, not a human naturalness or intelligence rating.
    if(run.mode==='real-owner-test'&&observed?.independentHumanRating===true){
      for(const axis of axes){const v=observed.ratings?.[axis];if(v!==undefined&&(!Number.isInteger(v)||v<0||v>2))throw Error('Rating must be 0, 1 or 2');rated[axis]=v??null;}
    }
    const metrics={};
    for(const k of ['ttftMs','providerStartMs','providerFirstVisibleTextMs','memoryRecallMs','endToEndMs','primaryModelRequests','automaticChildRequests','titleRequests','actualProviderCharge']){
      const v=observed?.metrics?.[k];if(Number.isFinite(v)&&v>=0)metrics[k]=v;
    }
    return {id:c.id,mechanism,failed,missing,humanRatings:Object.keys(rated).length?rated:null,metrics};
  });
  return {candidate:run.candidate,mode:run.mode,total:cases.length,
    mechanism:{pass:result.filter(x=>x.mechanism==='pass').length,fail:result.filter(x=>x.mechanism==='fail').length,
      notFullyMeasured:result.filter(x=>x.mechanism==='not-fully-measured').length},
    // Critical factual/authorization failure cannot be concealed by a good
    // average naturalness score.
    criticalFailure:result.some(x=>x.mechanism==='fail'),
    naturalQuality:run.mode==='synthetic-loopback'?'not-measured-with-real-model':'independent-human-ratings-only',
    results:result};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const cases=JSON.parse(await readFile(new URL('./cases.json',import.meta.url),'utf8')).cases;
  if(!process.argv[2])throw Error('Usage: node evaluate.mjs observed-evidence.json');
  const run=JSON.parse(await readFile(process.argv[2],'utf8'));
  console.log(JSON.stringify(evaluate(cases,run),null,2));
}
