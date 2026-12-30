// Native MemOS learning settings: a narrow owner-controlled projection and write
// contract. The native config remains the only source; never proxy raw config,
// credentials, headers, provider errors, paths, or arbitrary native PATCH input.
import { createHash } from 'node:crypto';
import { resolveMemosSubject } from './subject.js';

export const LEARNING_ACTION = 'memory.learning.update';
const PACKAGE = '@memtensor/memos-local-plugin';
const ENTRY = 'memos-local-memory';
const ALLOWED_ORIGINS = ['installed-bundle', 'official-optional-bundle'];
const MODES = ['lightweight', 'full'];
const PROVIDERS = ['', 'local_only', 'openai_compatible', 'gemini', 'anthropic', 'bedrock', 'host', 'chatgpt'];
const isObject = x => !!x && typeof x === 'object' && !Array.isArray(x);
const validModel = x => typeof x === 'string' && /^[A-Za-z0-9_./:-]{1,128}$/.test(x) && !/^(?:sk[-_]|bearer|secret|token[:_-]|key[:_-]|gh[pousr]_|github_pat_|AKIA|AIza|eyJ)/i.test(x);
const safeVersion = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const hash = x => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const MASK = new Set(['__memos_secret__','••••']);

function loopbackViewer(value) {
  try { const x = new URL(value); return ['http:', 'https:'].includes(x.protocol) &&
    ['127.0.0.1','localhost','[::1]'].includes(x.hostname) && !x.username && !x.password && !x.search && !x.hash && x.pathname === '/'; }
  catch { return false; }
}

// Explicit endpoint; never allow the OpenAI provider to default a blank URL to
// an unrelated hosted API. No path with credentials, arbitrary query/header or
// private network probing. Existing local fixture/provider endpoints may be
// displayed/retained, but new endpoint setup accepts explicit HTTPS DNS names.
function safeEndpoint(value, existing = true) {
  if (typeof value !== 'string' || value.length > 256 || !value || /[\u0000-\u0020]/.test(value)) return null;
  try {
    const u = new URL(value);
    if (u.username || u.password || u.search || u.hash || /(?:^|\/)(?:sk[-_]|gh[pousr]_|github_pat_|token[=:_\/-]|secret[=:_\/-]|api[_-]?key[=:_\/-])/i.test(u.pathname) ||
        !/^\/[A-Za-z0-9_./~-]{0,140}$/.test(u.pathname)) return null;
    const loopback = ['127.0.0.1','localhost','[::1]'].includes(u.hostname);
    const dns = /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname) && !/\.(local|internal|localhost|lan|home|onion)$/i.test(u.hostname);
    if (u.protocol === 'https:' && (dns || (existing && loopback))) return u.href;
    if (existing && u.protocol === 'http:' && loopback && u.port) return u.href;
  } catch { /* invalid */ }
  return null;
}
function credential(value) {
  return value === '' ? 'absent' : MASK.has(value) ? 'configured-or-referenced' : 'unknown';
}
const validEvolution=x=>isObject(x)&&typeof x.enabled==='boolean'&&Number.isSafeInteger(x.maxCallsPerDay)&&
  x.maxCallsPerDay>=1&&x.maxCallsPerDay<=1000&&Number.isSafeInteger(x.maxTokensPerDay)&&x.maxTokensPerDay>=10000&&x.maxTokensPerDay<=10000000;
const evolutionConfig=x=>({enabled:x.enabled,maxCallsPerDay:x.maxCallsPerDay,maxTokensPerDay:x.maxTokensPerDay});
const noHeaders = slot => slot?.headers == null || (isObject(slot.headers) && Object.keys(slot.headers).length === 0);
const inherited = slot => slot == null || (isObject(slot) && !slot.provider && !slot.model && !slot.endpoint && !slot.apiKey && noHeaders(slot));
function snapshot(raw, adapter, subject) {
  const llm = raw?.llm;
  const lightweight = raw?.algorithm?.lightweightMemory?.enabled;
  if (!isObject(llm) || typeof lightweight !== 'boolean' || !PROVIDERS.includes(llm.provider) || typeof llm.fallbackToHost !== 'boolean') return null;
  const endpoint = safeEndpoint(llm.endpoint);
  const model = validModel(llm.model) ? llm.model : '';
  // Refuse to copy even an unexpected unmasked native credential into any
  // result, fingerprint or plan. Hash only this fixed-schema projection.
  return {
    profile: subject.profileId, mode: lightweight ? 'lightweight' : 'full',
    provider: llm.provider || 'default', model, endpoint,
    endpointPresent: typeof llm.endpoint === 'string' && llm.endpoint.length > 0,
    credential: credential(llm.apiKey), noHeaders: noHeaders(llm), fallbackToHost: llm.fallbackToHost,
    inheritL3: inherited(raw.l3Llm), inheritSkill: inherited(raw.skillEvolver),
    hostLlm: adapter?.hostLlmEnabled ?? null,
    ...(validEvolution(raw.algorithm?.zyLearning)?{evolution:evolutionConfig(raw.algorithm.zyLearning)}:{}),
  };
}
export const memoryLearningVersion = snapshot => hash(snapshot);
function ready(s) {
  return s.hostLlm === false && s.provider === 'openai_compatible' && !!s.endpoint && !!s.model &&
    !s.fallbackToHost && s.inheritL3 && s.inheritSkill && s.credential === 'configured-or-referenced';
}
function reasons(s) {
  const out=[];
  if(s.hostLlm!==false)out.push(s.hostLlm===null?'host-bridge-unverified':'host-bridge-enabled');
  if(s.provider!=='openai_compatible'||!s.endpoint||!s.model)out.push('independent-route-unconfigured');
  if(s.fallbackToHost)out.push('host-fallback-enabled');
  if(!s.inheritL3||!s.inheritSkill)out.push('dedicated-slot-override');
  if(s.credential!=='configured-or-referenced')out.push('credential-unverified');
  return out;
}
export function publicMemoryLearning(s, adapter) {
  // Endpoint is shown as origin only. Model, provider, mode are saved config,
  // not effective runtime values: native health mirrors saved model names.
  const depth=s.mode==='lightweight'?'disabled-in-saved-lightweight-mode':ready(s)?(s.evolution?.enabled===false?'learning-budget-not-authorized':'configured-awaiting-eligible-experience'):'full-mode-route-not-confirmed';
  return { learningLayers:{policies:depth,worldModel:depth,skills:depth,evidence:'saved-settings-not-execution'}, version:memoryLearningVersion(s), mode:s.mode, provider:s.provider, model:s.model || null,
    endpointOrigin:s.endpoint ? new URL(s.endpoint).origin : null, credential:s.credential,
    fallbackToHost:s.fallbackToHost, hostLlmEnabled:s.hostLlm, profile:s.profile,
    independentConfigured:ready(s), reasons:reasons(s), needsRestartOnSave:true,
    runtimeApplied:'not-proven-by-config-or-health', hardQuota:'not-verified-by-host',
    ...(s.evolution?{evolution:s.evolution,evolutionScope:'additional-native-skill-learning-only',billingVerified:false}:{}),
    canPrepareEndpoint:s.hostLlm===false && s.mode==='lightweight' && s.credential==='absent' && s.noHeaders && s.inheritL3 && s.inheritSkill,
    canChangeModel:ready(s), canEditMode:!!adapter,
    pluginConfigAvailable:!!adapter, pluginConfigWritable:adapter?.writable===true,
  };
}
async function adapterState(ctx, subject) {
  try {
    const [list,get]=await Promise.all([ctx.bridge.get('/v1/plugin-config',{timeoutMs:4000}),ctx.bridge.get('/v1/plugin-config/'+ENTRY,{timeoutMs:4000})]);
    const row=list.status===200&&Array.isArray(list.data?.entries) ? list.data.entries.find(r=>r.entryId===ENTRY) : null;
    if (!row || row.package!==PACKAGE || row.bundle!==PACKAGE || row.state!=='active'||row.configurable!==true||!ALLOWED_ORIGINS.includes(row.source)) return null;
    const d=get.data;
    if(get.status!==200||d?.entryId!==ENTRY||d.bundle!==row.bundle||d.source!==row.source||
       d.value?.profileId!==subject.profileId||typeof d.value?.hostLlmEnabled!=='boolean') return null;
    return {hostLlmEnabled:d.value.hostLlmEnabled,writable:d.writable===true};
  } catch { return null; }
}
export async function readMemoryLearning(ctx, trustedSubject) {
  if(!loopbackViewer(ctx.config?.memosUrl))return {ok:false,reason:'viewer-not-loopback'};
  const subject=trustedSubject??await resolveMemosSubject(ctx.memos,4000);
  if(!subject.ok||subject.agentKind!=='deepseek-harness')return {ok:false,reason:'subject-unverified'};
  try {
    const [view,adapter]=await Promise.all([ctx.memos.get('/api/v1/config',{timeoutMs:4000}),adapterState(ctx,subject)]);
    if(!view.ok)return {ok:false,reason:view.status===401||view.status===403?'native-auth-required':'config-unavailable'};
    const setting=snapshot(view.data,adapter,subject);
    if(!setting)return {ok:false,reason:'config-unsupported'};
    return {ok:true,setting,public:publicMemoryLearning(setting,adapter)};
  } catch { return {ok:false,reason:'config-unavailable'}; }
}
// Validate before hashing request or accepting a durable ledger entry. The API
// never accepts any raw secret, native options, arbitrary headers or token URL.
export function validLearningRequest(body) {
  if(!isObject(body)||Object.keys(body).some(k=>!['action','requestId','expectedVersion','mode','model','newEndpoint','confirm','quotaConfirmed','evolution'].includes(k))||
     !safeVersion(body.expectedVersion)||!MODES.includes(body.mode)||body.confirm!==true) return false;
  if(body.quotaConfirmed!==undefined&&typeof body.quotaConfirmed!=='boolean')return false;
  if(body.evolution!==undefined&&(!validEvolution(body.evolution)||Object.keys(body.evolution).some(k=>!['enabled','maxCallsPerDay','maxTokensPerDay'].includes(k))||(body.mode==='lightweight'&&body.evolution.enabled)))return false;
  if(body.model!==undefined&&!validModel(body.model))return false;
  if(body.newEndpoint!==undefined&&(!safeEndpoint(body.newEndpoint,false)||!body.model||body.mode!=='lightweight'))return false;
  return true;
}
export function memoryLearningPlan(body, before) {
  if(!validLearningRequest(body))return {ok:false,code:'invalid-learning-settings'};
  if(memoryLearningVersion(before)!==body.expectedVersion)return {ok:false,code:'version-conflict'};
  if(before.hostLlm===null)return {ok:false,code:'subject-verification-required'};
  const next={...before,mode:body.mode}; const patch={algorithm:{lightweightMemory:{enabled:body.mode==='lightweight'}}};
  if(body.evolution!==undefined){
    if(!before.evolution)return {ok:false,code:'learning-budget-unsupported'};
    if(body.evolution.enabled&&body.quotaConfirmed!==true)return {ok:false,code:'quota-confirmation-required'};
    next.evolution=evolutionConfig(body.evolution);patch.algorithm.zyLearning=next.evolution;
  }else if(before.evolution&&body.mode==='lightweight'){
    next.evolution={...before.evolution,enabled:false};patch.algorithm.zyLearning=next.evolution;
  }
  const changingEndpoint=body.newEndpoint!==undefined;
  const changingModel=body.model!==undefined&&body.model!==before.model;
  const stoppingEvolution=before.mode==='full'&&body.mode==='full'&&before.evolution?.enabled===true&&body.evolution?.enabled===false&&!changingModel&&!changingEndpoint;
  // Saving light mode restricts reward/L2/L3/skill, not all model use. Changing
  // an independent model/route, even in light mode, may therefore incur cost.
  if((body.mode==='full'&&!stoppingEvolution)||changingModel||changingEndpoint){if(body.quotaConfirmed!==true)return {ok:false,code:'quota-confirmation-required'};}
  if(changingEndpoint){
    if(!(before.hostLlm===false&&before.mode==='lightweight'&&before.credential==='absent'&&before.noHeaders&&before.inheritL3&&before.inheritSkill))return {ok:false,code:'endpoint-change-unsafe'};
    next.provider='openai_compatible';next.endpoint=safeEndpoint(body.newEndpoint,false);next.endpointPresent=true;
    next.model=body.model;next.fallbackToHost=false;
    patch.llm={provider:'openai_compatible',endpoint:next.endpoint,model:next.model,fallbackToHost:false};
  }else if(changingModel){
    if(!ready(before))return {ok:false,code:'independent-route-unverified'};
    next.model=body.model;patch.llm={model:next.model};
  }
  if(body.mode==='full'&&!stoppingEvolution&&!ready(next))return {ok:false,code:'independent-route-unverified'};
  return {ok:true,patch,next,target:memoryLearningVersion(next)};
}
