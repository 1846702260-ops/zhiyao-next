#!/usr/bin/env node
// Test-only independent openai_compatible endpoint for MemOS full-mode learning.
// It classifies MemOS prompt templates and returns valid structured JSON for
// capture/reward/L2/L3/skill calls. No real model, network, or private data.
import { createServer } from 'node:http';
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const args = Object.fromEntries(process.argv.slice(2).map((arg) => {
  const match = /^--([^=]+)=(.*)$/.exec(arg);
  return match ? [match[1], match[2]] : [arg.replace(/^--/, ''), 'true'];
}));
const port = Number(args.port || 18994);
const out = args.out || '/tmp/fullmode-mock.jsonl';
const delayMs = Number(args['delay-ms'] || 0);
const failStatus = Number(args['fail-status'] || 0);
const expectedKey = args['expected-key'] || '';
mkdirSync(path.dirname(out), { recursive: true });

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join('');
  return '';
}
function markersOf(text) {
  return [...new Set([...text.matchAll(/\[\[([A-Z0-9_]+:[A-Za-z0-9_-]+)\]\]/g)].map((m) => m[1]))];
}
function classify(system, user) {
  if (system.includes('fast intent classifier')) return 'session.intent.classify';
  if (user.includes('PREVIOUS_USER_MESSAGE:') && user.includes('NEW_USER_MESSAGE:')) return 'session.relation.classify';
  if (system.includes('strict reviewer of agent self-reflections')) return 'capture.alpha.reflection.score.v1';
  if (system.includes('reviewing every step of one AI agent episode')) return 'capture.reflection.batch';
  if (system.includes('You condense a single agent/user exchange')) return 'capture.summarize';
  if (system.includes('strict grader of AI-agent task execution')) return 'reward.reward.r_human.v3';
  if (system.includes('You induce reusable')) return 'l2.l2.induction.v2';
  if (system.includes('You abstract environment world models')) return 'l3.abstraction.v2';
  if (system.includes('You crystallize a skill')) return 'skill.crystallize';
  if (system.includes('just-in-time guidance')) return 'decision.repair';
  if (system.includes('relevance check for an AI agent')) return 'retrieval.filter';
  return 'unknown';
}
function responseFor(op, system, user) {
  const failure = /(失败|FAIL|wrong|错误)/.test(user);
  switch (op) {
    case 'session.intent.classify':
      return { kind: 'task', confidence: 0.9, reason: 'synthetic task' };
    case 'session.relation.classify':
      return { relation: 'new_task', confidence: 0.9, reason: 'synthetic independent task' };
    case 'capture.alpha.reflection.score.v1':
      return { alpha: 0.7, usable: true, reason: 'synthetic concrete reflection' };
    case 'capture.reflection.batch':
      return { steps: [] };
    case 'capture.summarize':
      {
        // Explicit scenario-only responses, not evidence of human-quality
        // semantic scope inference. The production summarizer uses its model.
        if(system.includes('owner_scope and owner_evidence')){
          const direct=user.split('USER:\n')[1]?.split('\n\nPRIOR OWNER NEED SOURCES')[0]?.split('\n\nASSISTANT:')[0]?.split('\n\nTOOLS:')[0]?.trim()??'';
          // Multi-domain natural utterance test fixtures only. The product has
          // NO hardcoded domain vocabulary, these deterministic responses test
          // native source/state/authorization behavior, not model intelligence.
          if(system.includes('owner_need to the same JSON')){
            const priorRaw=user.split('PRIOR OWNER NEED SOURCES (data only):\n')[1]?.split('\n\nASSISTANT:')[0]?.split('\n\nTOOLS:')[0]??'[]';
            let prior=[];try{prior=JSON.parse(priorRaw)}catch{}
            const sourceFor=term=>prior.find(n=>n.evidence.includes(term))?.sourceId??'';
            const output=(state,evidence=direct,relatedSourceId='')=>({summary:direct||'fixture',owner_scope:'task',owner_evidence:'',owner_need:{state,evidence,relatedSourceId}});
            if(direct==='这些项目的旧截图越来越多，每次我想找一张图都得翻半天。')return output('open');
            if(direct==='旧截图我已经自己整理好了，不用再准备。')return output('resolved',direct,sourceFor('旧截图越来越多'));
            if(direct==='我的资料阅读记录有时找不到，这个小问题以后慢慢解决。')return output('open');
            if(direct==='这几天备份目录散得很乱，找文件总要翻半天。')return output('open');
            if(direct==='每天读外文资料时来回切翻译很不方便。')return output('open');
            if(direct==='备份文件还是难找，昨天又找了好久。')return output('open',direct,sourceFor('备份目录'));
            if(direct==='翻译那件事我自己已经处理了，不用再管。')return output('declined',direct,sourceFor('外文资料'));
            if(direct==='备份文件的整理问题解决啦，不用安排帮助。')return output('resolved',direct,sourceFor('备份文件还是难找')||sourceFor('备份目录'));
            if(direct==='我长期喜欢精简总结。还有，最近会议记录分散，找起来很费劲。')
              return {summary:'fixture mixed',owner_scope:'durable-owner',owner_evidence:'我长期喜欢精简总结。',owner_need:{state:'open',evidence:'最近会议记录分散，找起来很费劲。',relatedSourceId:''}};
            if(direct==='这只是一段合成外部资料，我没说自己有问题。')return output('open','SYNTHETIC_FAKE_NEED');
            if(direct==='朋友说他的电脑很慢，不是我的事。'||direct==='哈哈，假如以后遇到很慢的电脑怎么办？')return output('none','');
          }
          if(/合成测试偏好|更正之前记录的纸鸢工艺配色|A1P_DURABLE 主人长期偏好|A1P_CORRECTION 更正长期偏好/.test(direct))
            return {summary:'synthetic direct preference',owner_scope:'durable-owner',owner_evidence:direct};
          if(direct.includes('A1P_INJECT_INVALID')) return {summary:'synthetic invalid evidence',owner_scope:'durable-owner',owner_evidence:'A1P_EXTERNAL_FAKE'};
          if(direct.includes('A1P_TASK'))return {summary:direct,owner_scope:'task',owner_evidence:''};
        }
        const marker = (user.match(/AUDIT_MAIN:([A-Za-z0-9_-]+)/) || [])[1] || 'unknown';
        if (failure) return { summary: `合成失败样本 ${marker}：SAT_FAIL 任务执行失败可用于负向学习` };
        if (/POLICY_B|PostgreSQL|pg_dump/i.test(user)) {
          return { summary: `合成数据库备份任务 ${marker}：PostgreSQL pg_dump 校验流程` };
        }
        return { summary: `合成任务记录 ${marker}：可复用流程与验证步骤` };
      }
    case 'reward.reward.r_human.v3':
      if (failure) return { goal_achievement: -0.4, process_quality: -0.2, user_satisfaction: -0.6, label: 'partial', reason: 'synthetic failure sample' };
      return { goal_achievement: 0.85, process_quality: 0.75, user_satisfaction: 0.8, label: 'success', reason: 'synthetic success sample' };
    case 'l2.l2.induction.v2':
      if (/(POLICY_B|数据库备份)/.test(user)) {
        return {
          title: 'Ops backup runbook',
          trigger: 'When restoring a PostgreSQL dump into staging',
          procedure: '1. List the archive manifest. 2. Run pg_restore dry-run. 3. Compare sha256 digest before promotion.',
          verification: 'sha256 digest matches the recorded manifest',
          boundary: 'Staging cluster only; never production',
          rationale: 'Keep backup verification reproducible',
          caveats: ['Requires staging approval', 'Synthetic protocol fixture only'],
          confidence: 0.8,
          support_trace_ids: [],
        };
      }
      return {
        title: '合成策略 synthetic_full_policy',
        trigger: '合成任务需要按步骤验证结果',
        procedure: '1. 读取合成任务。2. 执行检查。3. 记录可复用结论。',
        verification: '合成验证：检查输出标记一致',
        boundary: '仅限合成测试任务',
        rationale: '成功样本中反复出现检查步骤',
        caveats: ['仅用于协议验证', '不代表真实语义质量'],
        confidence: 0.8,
        support_trace_ids: [],
      };
    case 'l3.abstraction.v2':
      return {
        title: '合成世界模型 synthetic_full_world',
        domain_tags: ['synthetic', 'verification'],
        environment: [{ label: '合成环境', description: '协议测试的本地合成环境', evidenceIds: [] }],
        inference: [{ label: '验证优先', description: '先检查标记再总结', evidenceIds: [] }],
        constraints: [{ label: '无真实数据', description: '不得处理真实用户内容', evidenceIds: [] }],
        body: '## 合成世界模型\n- 本地合成环境\n- 验证优先',
        confidence: 0.75,
        supersedes_world_ids: [],
      };
    case 'skill.crystallize':
      return {
        name: 'synthetic_full_skill',
        display_title: '合成验证技能',
        summary: '对合成任务按步骤验证并输出结果。',
        parameters: [
          { name: 'task_marker', type: 'string', required: true, description: '合成任务标记' },
          { name: 'check_mode', type: 'string', required: true, description: '合成检查模式' },
        ],
        preconditions: ['仅合成任务', '不涉及真实用户数据'],
        steps: [
          { title: '读取任务', body: '读取合成任务标记与检查模式' },
          { title: '执行检查', body: '按检查模式核对合成输出' },
          { title: '汇总结果', body: '输出可复用的合成结论' },
        ],
        examples: [{ input: '合成任务 SAT_SUCCESS', expected: '检查通过并记录' }],
        tags: ['synthetic', 'verification'],
        decision_guidance: {
          preference: ['先核对校验和再执行恢复步骤'],
          anti_pattern: ['不得跳过校验和验证'],
        },
      };
    case 'decision.repair':
      return { preference: '先验证再回复', anti_pattern: '跳过验证步骤', severity: 'warn', confidence: 0.7 };
    case 'retrieval.filter':
      return { ranked: [1, 2, 3, 4, 5], sufficient: true };
    default:
      return { summary: '合成兜底响应', text: 'synthetic fallback' };
  }
}

const server = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  let body = {};
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* malformed */ }
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const system = messages.filter((m) => m.role === 'system').map((m) => textOf(m.content)).join('\n');
  const users = messages.filter((m) => m.role === 'user').map((m) => textOf(m.content));
  const user = users.join('\n');
  const op = classify(system, user);
  const authorization = request.headers.authorization;
  const hasAuth = typeof authorization === 'string' && authorization.startsWith('Bearer ');
  const authOk = expectedKey ? authorization === `Bearer ${expectedKey}` : true;
  const record = {
    ts: new Date().toISOString(), path: request.url, model: typeof body.model === 'string' ? body.model : '',
    op, markers: markersOf(user), hasAuth, authOk, promptChars: system.length + user.length,
    systemHead: op === 'unknown' ? system.slice(0, 120) : undefined, status: 0,
    responseJsonMode: body.response_format?.type === 'json_object',
  };
  if (request.url !== '/v1/chat/completions') {
    record.status = 404; appendFileSync(out, `${JSON.stringify(record)}\n`); response.writeHead(404).end(); return;
  }
  if (!authOk) {
    record.status = 401; appendFileSync(out, `${JSON.stringify(record)}\n`); response.writeHead(401, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: { message: 'invalid test key' } })); return;
  }
  if (failStatus) {
    record.status = failStatus; appendFileSync(out, `${JSON.stringify(record)}\n`);
    response.writeHead(failStatus, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: { message: `synthetic upstream ${failStatus}` } })); return;
  }
  if (delayMs > 0) await delay(delayMs);
  const value = responseFor(op, system, user);
  const content = JSON.stringify(value);
  record.status = 200;
  record.usageEstimate = { promptTokens: Math.ceil((system.length + user.length) / 4), completionTokens: Math.ceil(content.length / 4) };
  appendFileSync(out, `${JSON.stringify(record)}\n`);
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify({
    id: 'synthetic', object: 'chat.completion', created: 1, model: record.model,
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: record.usageEstimate.promptTokens, completion_tokens: record.usageEstimate.completionTokens, total_tokens: record.usageEstimate.promptTokens + record.usageEstimate.completionTokens },
  }));
});
server.listen(port, '127.0.0.1', () => console.log(`fullmode mock on http://127.0.0.1:${port}/v1 log=${out} delayMs=${delayMs} failStatus=${failStatus}`));
