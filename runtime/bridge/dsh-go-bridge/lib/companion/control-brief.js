import {credential,links,purpose} from './control-scope.js';
import {canonicalPublicDestination,containsPrivateReference,usesPrivateEvidence} from './public-web-policy.js';
import {workClaimMode} from './owner-intent.js';

/** Recover a malformed browser brief without changing the owner's objective
 * or granting a new destination. Only a current permitted canonical public
 * website, or a real search result, can become the structured browser URL.
 * An explicit owner URL is never overwritten. The website itself does not
 * authorize external actions, login, private data export, or other work. */
export function repairWorkBrief(args,origin,browser) {
  const original=args;
  let changed=false, selected;
  const steps=Array.isArray(args.steps)?args.steps:[];
  const browserWork=args.action==='standard-work'&&steps.some(s=>s?.proof==='browser');
  if(!browserWork)return {args,selected,changed};
  const ownerText=String(origin.text??'').trim();
  const ownerTargets=Array.isArray(origin.targetUrls)?origin.targetUrls:links(ownerText);
  const candidateUrls=[...new Set([args.url,...steps.filter(s=>s?.proof==='browser').map(s=>s.url),
    ...links(args.objective)].filter(x=>typeof x==='string'&&x))];
  // Never substitute a different site for an actual owner target, or auto
  // resolve a genuinely ambiguous, revoked, consumed, or expired reference.
  if(ownerTargets.length||origin.revokedReference||origin.ambiguousTargets?.length||
      origin.consumedReference||origin.expiredReference||!origin.owner||!origin.id||
      !ownerText||ownerText.length>500||credential.test(ownerText))return {args,selected,changed};
  if(candidateUrls.length!==1)return {args,selected,changed};
  const candidate=candidateUrls[0],quote=purpose(origin,args);
  const explicitScope=typeof quote==='string'&&quote&&!containsPrivateReference(quote);
  const fresh=['fresh','query'].includes(workClaimMode(ownerText,{ownerObjective:args.ownerObjective}));
  // An exact citation can bind a concrete action, but a status question
  // is never authority for a model-invented public destination.
  const browserGoal=/(?:浏览器|网页|网站|网址|公开|公网|browser|website|public)/iu.test(quote||ownerText);
  const standingScope=typeof origin.publicGrant==='function'&&origin.publicGrant('read')===true?purpose(origin,{action:'read',url:candidate}):null;
  const publicGoal=fresh&&(!!standingScope||browserGoal&&(explicitScope||(!origin.needsClarification&&!containsPrivateReference(ownerText)&&!origin.privateWebRead)));
  const effectiveScope=standingScope||quote||ownerText;
  if(!publicGoal||!canonicalPublicDestination(candidate)||usesPrivateEvidence(origin,candidate,effectiveScope))return {args,selected,changed};
  // Existing browser policy is the actual permission boundary. A candidate
  // that isn't allowed is never repaired into an ordinary shell task.
  if(browser?.supports?.([candidate])!==true)return {args,selected,changed,error:'所选公开网站未获当前浏览器权限允许（可视化模式）；未提交。请使用本轮真实公开检索证据的其他合法来源，或按主人设置核对浏览器权限。'};
  selected=candidate;
  const injected=(value)=>typeof value==='string'&&links(value).some(u=>u===candidate&&!links(ownerText).includes(u));
  const strip=value=>typeof value==='string'?value.replaceAll(candidate,'该已选择的公开页面').trim():value;
  const next={...args,url:candidate};
  // Runtime keeps the user's exact text as authorization/goal instead of
  // falsely treating a model-created URL in prose as part of the owner's claim.
  if(injected(args.objective)){next.objective=ownerText;changed=true;}
  if(injected(args.context)){next.context=strip(args.context);changed=true;}
  if(injected(args.criteria)){next.criteria=strip(args.criteria);changed=true;}
  if(typeof next.criteria!=='string'||!next.criteria.trim()){
    next.criteria='按主人实际目标核实公开页面内容及原生浏览器证据，如实报告未完成或未核实的部分。';changed=true;
  }
  next.steps=steps.map(step=>{
    if(!step||step.proof!=='browser')return step;
    const goal=strip(step.goal),expect=strip(step.expect);
    if(goal!==step.goal||expect!==step.expect||!step.url)changed=true;
    return {...step,goal,expect,url:step.url??candidate};
  });
  return {args:next,selected,changed};
}
