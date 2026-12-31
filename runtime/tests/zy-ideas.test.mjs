import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createZyStore } from '../bridge/dsh-go-bridge/lib/zy-life/store.js';
import { createZyLife, ROOT } from '../bridge/dsh-go-bridge/lib/zy-life/service.js';
import { createZyLifeRoutes } from '../bridge/dsh-go-bridge/lib/zy-life/routes.js';
import { opportunityKeyOf, buildIdeaSignalFingerprint, validateIdeaProposals, createIdeaEngine } from '../bridge/dsh-go-bridge/lib/zy-life/idea-engine.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'zy-ideas-'));

const CAPS = [
  { id: 'chat', available: true },
  { id: 'goals', available: true },
  { id: 'work', available: true },
  { id: 'web-read', available: false, reason: 'not-configured' },
  { id: 'search', available: false, reason: 'not-configured' },
  { id: 'memory', available: false, reason: 'memos-not-configured' },
  { id: 'browser', available: false, reason: 'requires-explicit-grant' },
  { id: 'files', available: false, reason: 'not-enabled' },
];

function mockIdeaGenerator(producer) {
  async function gen(input) {
    gen.calls += 1;
    gen.inputs.push(input);
    const produced = typeof producer === 'function' ? producer(input) : producer;
    return {
      budgetUsed: 1, calls: 1, usage: { calls: 1, inputTokens: 120, outputTokens: 80, totalTokens: 200 },
      proposals: [], ...produced,
    };
  }
  gen.calls = 0;
  gen.inputs = [];
  return gen;
}

function mockFeedGenerator(overrides = {}) {
  async function gen({ maxItems }) {
    gen.calls += 1;
    return {
      budgetUsed: 2,
      usage: { calls: 2, inputTokens: 100, outputTokens: 50, totalTokens: 150 },
      items: [
        {
          title: '宿主 2.1 发布', summary: '官方博客公布 2.1 版本升级说明与验收要点。', whyCreated: '与活跃目标直接相关，来源为官方一手。',
          source: { url: 'https://example.org/news/host21', title: 'Example' }, verification: 'verified',
          evidence: [{ ref: 'https://example.org/news/host21', quote: '2.1 升级说明' }],
          actionSuggestion: { label: '查看', kind: 'discuss' }, valueScore: 0.9, entity: 'host-21', topic: '升级',
        },
      ].slice(0, maxItems ?? 5),
      ...overrides,
    };
  }
  gen.calls = 0;
  return gen;
}

function mockAdapter() {
  let n = 0;
  const adapter = {
    calls: [],
    failMode: null,
    async createWork(args) {
      adapter.calls.push(args);
      if (adapter.failMode === 'unconfirmed') {
        const err = new Error('native unconfirmed'); err.code = 'zy/work-unconfirmed'; throw err;
      }
      if (adapter.failMode === 'boom') throw new Error('native boom');
      n += 1;
      const taskId = `task-${n}`;
      adapter.tasks.set(taskId, { taskId, status: 'submitted' });
      return { taskId, status: 'submitted' };
    },
    async findWorkByRequest() { return null; },
    async getWork(taskId) {
      return { taskId, status: 'completed', summary: '已核对并交付升级验收检查表', review: 'delivered', rawStatus: 'completed' };
    },
    tasks: new Map(),
  };
  return adapter;
}

const freeInspector = {
  async inspect(selection) {
    return {
      configured: Boolean(selection), selection: selection ?? null, available: Boolean(selection),
      costClass: 'free', costSource: 'test-free', reason: selection ? null : 'growth-model-not-configured',
    };
  },
};

async function makeLife({ ideas, feed = null, adapter = null, inspector = null, budget = 20, nowRef = null, caps = CAPS, signalProbe = null, chatValidator = null, personaGrowthCommit = null } = {}) {
  const dir = tmp();
  const store = createZyStore({ filePath: join(dir, 'state.json') });
  const clock = nowRef ?? { t: Date.parse('2026-12-28T02:00:00.000Z') };
  const life = createZyLife({
    store, now: () => clock.t, generator: feed, ideaGenerator: ideas, ideaCapabilities: caps,
    signalProbe, workAdapter: adapter, modelInspector: inspector, chatValidator, personaGrowthCommit,
    contextLoader: async () => ({ available: false, items: [], evidenceIds: [], degradedReason: 'unit-no-session' }),
  });
  await life.updateSchedule({ budget: { maxModelUnitsPerDay: budget } });
  return { life, store, clock };
}

async function seedContext(store) {
  const goal = await store.mutate((doc) => {
    const g = {
      id: 'goal-0001', title: '完成宿主升级验证', description: '核对升级兼容性与验收项', category: 'other', phase: 'active', stage: 'planned',
      nextStep: '核对升级说明', important: false, requiresOwnerConfirm: false, source: { kind: 'manual' }, chatSessionId: null,
      evidence: [], progress: { evidenceCount: 0, lastEvidenceAt: null }, works: [], createdAt: '2026-12-27T00:00:00.000Z', updatedAt: '2026-12-27T00:00:00.000Z', completedAt: null, completedBy: null,
    };
    doc.goals.unshift(g);
    // Direct fixture insert must advance the normal allocator. Otherwise a
    // subsequent real conversion creates a second goal-0001 and masks identity bugs.
    doc.counters.goal = Math.max(doc.counters.goal,1);
    doc.counters.feed = Math.max(doc.counters.feed,1);
    const at = '2026-12-27T01:00:00.000Z';
    doc.feedItems.unshift({
      id: 'feed-0001', title: '宿主 2.1 发布', summary: '官方博客公布 2.1 版本升级说明与验收要点。', whyCreated: '官方一手来源。',
      source: { url: 'https://example.org/news/host21', title: 'Example' }, canonicalUrl: 'https://example.org/news/host21', dedupeKey: 'd1',
      verification: 'verified', evidence: [{ ref: 'https://example.org/news/host21', quote: '2.1 升级说明' }],
      eventVersion: 1, linkedIdeaId: null, linkedGoalIds: [], linkedTaskIds: [], updates: [], revisions: [],
      status: { read: false, feedback: null, discussed: false }, freshness: 'fresh', createdAt: at, updatedAt: at,
    });
    return g;
  });
  return goal;
}

function proposal(over = {}) {
  return {
    title: '核对宿主 2.1 升级验收项并整理检查表',
    description: '根据已核实的宿主 2.1 发布动态和活跃目标，整理可核对的升级验收检查表并标注尚未确认的项。',
    proposalType: 'work', category: '工程', topic: '宿主升级',
    deliverable: '宿主升级验收检查表',
    firstStep: '读取已核实动态中的 2.1 升级说明',
    whyNow: '动态出现已核实的 2.1 升级说明，目标仍处于计划阶段',
    whyRelevant: '与活跃目标“完成宿主升级验证”直接相关，且可基于本地资料完成',
    constraints: ['只读核对'],
    requiredCapabilities: ['work'],
    evidenceRefs: [{ kind: 'feed', id: 'feed-0001' }, { kind: 'goal', id: 'goal-0001' }],
    feasibility: 'ready', relatedGoalId: 'goal-0001',
    scores: { personalRelevance: 0.9, expectedBenefit: 0.85, timeliness: 0.7, novelty: 0.5, goalAlignment: 0.9, uncertainty: 0.2, attentionCost: 0.2 },
    ...over,
  };
}

test('idea-engine pure helpers: deterministic fingerprint/key and strict validation', () => {
  const a = { proposalType: 'work', title: 'A', deliverable: '检查表', evidenceRefs: [{ kind: 'feed', id: 'feed-0001' }] };
  const b = { proposalType: 'work', title: 'B', deliverable: '检查表', evidenceRefs: [{ kind: 'feed', id: 'feed-0001' }] };
  assert.equal(opportunityKeyOf(a), opportunityKeyOf(b), 'same type+deliverable+entity keeps one opportunity key');
  assert.notEqual(opportunityKeyOf(a), opportunityKeyOf({ ...a, proposalType: 'goal' }));
  const doc = { feedInstruction: { version: 1 }, ideaPreferences: { version: 0 }, feedItems: [], goals: [], workLinks: [], ideas: [] };
  assert.equal(buildIdeaSignalFingerprint(doc), buildIdeaSignalFingerprint({ ...doc }));
  assert.notEqual(buildIdeaSignalFingerprint(doc), buildIdeaSignalFingerprint({ ...doc, feedInstruction: { version: 2 } }));

  const refs = new Map([
    ['feed-0001', { kind: 'feed', id: 'feed-0001', version: 1, observedAt: 'x' }],
    ['goal-0001', { kind: 'goal', id: 'goal-0001', version: 1, observedAt: 'x' }],
    ['ctx-01-aaaa1111', { kind: 'chat', id: 'ctx-01-aaaa1111', version: 1, observedAt: 'y' }],
  ]);
  const out = validateIdeaProposals([
    { ...proposal(), title: '  伪造证据的提案  ', evidenceRefs: [{ kind: 'feed', id: 'feed-9999' }] },
    { ...proposal(), title: '未知能力的提案', requiredCapabilities: ['nuclear'] },
    { ...proposal(), title: '缺少证据的提案', evidenceRefs: [] },
    { ...proposal(), title: '只有会话证据的提案', evidenceRefs: ['ctx-01-aaaa1111'], requiredCapabilities: ['browser'], feasibility: 'ready' },
  ], { allowedRefs: refs, capabilities: CAPS, maxItems: 3 });
  assert.equal(out.accepted.length, 1);
  assert.equal(out.accepted[0].feasibility, 'needs-permission', 'unavailable known capability downgrades claimed ready');
  assert.deepEqual(out.rejected.map((r) => r.reason).sort(), ['capability-unknown', 'evidence:unknown-ref', 'missing-evidence']);
  // redaction on displayed text (synthetic token split so secret scanners do not flag the fixture)
  const fakeToken = ['sk', 'testtesttesttesttesttesttest'].join('_');
  const secret = validateIdeaProposals([proposal({ description: `合并前先清理 token ${fakeToken} 再继续核对升级项。` })],
    { allowedRefs: refs, capabilities: CAPS, maxItems: 1 });
  assert.ok(!secret.accepted[0].description.includes(fakeToken));
});

test('generateIdeas validates evidence/capability, ranks, records usage in the shared ledger and replays idempotently', async () => {
  const gen = mockIdeaGenerator({
    proposals: [
      proposal(),
      proposal({
        title: '用浏览器核对升级兼容性', deliverable: '兼容性核对报告', topic: '兼容性', category: '工程',
        requiredCapabilities: ['browser'], evidenceRefs: [{ kind: 'chat', id: 'ctx-01-aaaa1111' }],
      }),
      proposal({ title: '伪造动态来源的提案', evidenceRefs: [{ kind: 'feed', id: 'feed-9999' }], scores: { personalRelevance: 1, expectedBenefit: 1 } }),
      proposal({ title: '乱写能力的提案', requiredCapabilities: ['nuclear'] }),
    ],
  });
  const { life, store } = await makeLife({ ideas: gen });
  await seedContext(store);
  // bind a context loader with a real evidence id for the chat-ref proposal
  life.store.read; // keep reference
  const storeWrap = createZyStore({ filePath: join(tmp(), 'state2.json') });
  void storeWrap;

  const out = await life.generateIdeas({ requestId: 'gen-1', intent: '看看能帮我做什么' });
  assert.equal(out.run.kind, 'ideas');
  assert.equal(out.run.result, 'ok');
  assert.equal(out.run.reservedUnits, 1);
  assert.equal(out.run.budgetUsed, 1);
  assert.equal(out.run.produced, 1, 'only the grounded proposal is persisted (chat ref requires real context evidence)');
  assert.ok(out.run.invalid >= 3, 'fabricated/unknown/unsupported candidates are rejected, not patched');
  const idea = out.ideas[0];
  assert.equal(idea.source.kind, 'assistant');
  assert.equal(idea.status, 'open');
  assert.equal(idea.proposalVersion, 1);
  assert.equal(idea.conversionState, 'idle');
  assert.equal(idea.generationRunId, out.run.id);
  assert.equal(idea.opportunityKey, opportunityKeyOf({ proposalType: 'work', title: idea.title, deliverable: idea.deliverable, evidenceRefs: idea.evidenceRefs }));
  assert.deepEqual(idea.evidenceRefs.map((r) => r.kind).sort(), ['feed', 'goal']);
  assert.ok(idea.expiresAt && Date.parse(idea.expiresAt) > Date.parse(idea.createdAt));
  assert.equal(idea.unreadUpdate, true);
  assert.equal(gen.calls, 1);
  const ledger = (await life.getSchedule()).runsToday;
  assert.equal(ledger.modelUnits, 1);
  assert.equal(ledger.reservedUnits, 0);

  const replay = await life.generateIdeas({ requestId: 'gen-1' });
  assert.equal(replay.deduplicated, true);
  assert.equal(gen.calls, 1, 'replay never calls the model again');
  assert.deepEqual(replay.ideas.map((i) => i.id), out.ideas.map((i) => i.id));
  const lookup = await life.lookupIdeaGeneration('gen-1');
  assert.equal(lookup.state, 'done');
  assert.equal(lookup.run.id, out.run.id);
});

test('generateIdeas: duplicate suppression, in-place proposalVersion update and active-Work suppression', async () => {
  const adapter = mockAdapter();
  const base = { proposals: [proposal()] };
  const gen = mockIdeaGenerator(() => base);
  const { life, store } = await makeLife({ ideas: gen, adapter });
  await seedContext(store);

  const first = await life.generateIdeas({ requestId: 'g1' });
  const ideaId = first.ideas[0].id;

  const same = await life.generateIdeas({ requestId: 'g2' });
  assert.equal(same.run.updated, 0);
  assert.equal(same.run.duplicates, 1);
  assert.equal(same.ideas.length, 0);
  assert.equal((await life.listIdeas()).items.length, 1);

  // Material change: goal updatedAt changes (new ref version) + whyNow differs -> same idea, version+1.
  await life.updateGoal('goal-0001', { nextStep: '先核对 2.1 升级说明' });
  base.proposals = [proposal({ whyNow: '目标刚更新了下一步，且动态有新的已核实升级说明', description: '根据已核实动态与目标更新，整理升级验收检查表并给出核对顺序。' })];
  const updated = await life.generateIdeas({ requestId: 'g3' });
  assert.equal(updated.run.updated, 1);
  assert.equal(updated.run.produced, 0);
  assert.equal(updated.ideas.length, 1);
  assert.equal(updated.ideas[0].id, ideaId);
  assert.equal(updated.ideas[0].proposalVersion, 2);
  assert.equal(updated.ideas[0].unreadUpdate, true);

  // Active Work on the same goal suppresses a different proposal ([goal] ref matches running link).
  await life.goalToWork('goal-0001', { requestId: 'gw-1' });
  base.proposals = [proposal({ title: '给升级验证目标补一份风险清单', deliverable: '风险清单', topic: '风险', evidenceRefs: [{ kind: 'goal', id: 'goal-0001' }], relatedGoalId: null })];
  const suppressed = await life.generateIdeas({ requestId: 'g4' });
  assert.equal(suppressed.run.suppressed, 1);
  assert.equal(suppressed.run.produced, 0);
  assert.equal(suppressed.ideas.length, 0);
});

test('feedback loop: more/save/read/discuss, idea-level and topic-level rejection, revoke restores generation', async () => {
  const base = { proposals: [proposal()] };
  const gen = mockIdeaGenerator(() => base);
  const { life, store } = await makeLife({ ideas: gen });
  await seedContext(store);
  const idea = (await life.generateIdeas({ requestId: 'f1' })).ideas[0];

  const more = await life.feedbackIdea(idea.id, { action: 'more', requestId: 'fb-more' });
  assert.equal(more.idea.feedback.decision, 'more');
  assert.equal(more.preferences.moreLike.length, 1);
  assert.equal(more.preferences.moreLike[0].key, idea.opportunityKey);
  const moreReplay = await life.feedbackIdea(idea.id, { action: 'more', requestId: 'fb-more' });
  assert.equal(moreReplay.deduplicated, true);

  const saved = await life.feedbackIdea(idea.id, { action: 'save' });
  assert.equal(saved.idea.feedback.decision, 'saved');
  assert.equal(saved.idea.status, 'open');

  const rejected = await life.feedbackIdea(idea.id, { action: 'not-interested', scope: 'topic', reason: '不想整理这类' });
  assert.equal(rejected.idea.status, 'archived');
  assert.equal(rejected.idea.feedback.decision, 'rejected');
  assert.equal(rejected.idea.feedback.scope, 'topic');
  assert.equal(rejected.preferences.rejectedTopics[0].key, rejected.preferences.rejectedTopics[0].key.toLowerCase());
  assert.ok(rejected.preferences.version >= 2);

  // Topic-level rejection suppresses even a materially different proposal in the same topic.
  base.proposals = [proposal({ deliverable: '另一份升级检查清单', title: '换一种方式整理升级检查清单', description: '把升级验收项按风险分级整理成另一份核对清单，仍需只读核对。' })];
  const blocked = await life.generateIdeas({ requestId: 'f2' });
  assert.equal(blocked.run.suppressed, 1);
  assert.equal(blocked.ideas.length, 0);

  const revoked = await life.feedbackIdea(idea.id, { action: 'revoke', scope: 'topic' });
  assert.equal(revoked.idea.status, 'open');
  assert.equal(revoked.idea.feedback.decision, null);
  assert.equal(revoked.preferences.rejectedTopics.length, 0);
  const allowed = await life.generateIdeas({ requestId: 'f3' });
  assert.equal(allowed.ideas.length, 1, 'after revoking the topic rejection, generation resumes');

  const discussed = await life.discussIdea(idea.id, { chatSessionId: 'chat-real-1', requestId: 'fb-discuss' });
  assert.equal(discussed.idea.discussed, true);
  assert.equal(discussed.idea.chatSessionId, 'chat-real-1');
  assert.equal(discussed.contextRef.kind, 'idea');
  assert.equal(discussed.contextRef.ideaId, idea.id);
  assert.equal(discussed.contextRef.proposalVersion, 1);

  const read = await life.feedbackIdea(idea.id, { action: 'read' });
  assert.equal(read.idea.unreadUpdate, false);
  await assert.rejects(() => life.feedbackIdea(idea.id, { action: 'more', expectedVersion: 99 }), (e) => e.code === 'zy/idea-stale');
});

test('conversion state machine: archived/expired/stale rejected; to-goal/to-work race has exactly one winner; retry semantics', async () => {
  const adapter = mockAdapter();
  const { life } = await makeLife({ ideas: null, adapter });
  const { idea } = await life.createIdea({ title: '手工整理升级清单', description: '把升级验收项整理成清单', requestId: 'ci-1' });

  await assert.rejects(() => life.ideaToWork(idea.id, { expectedVersion: 2 }), (e) => e.code === 'zy/idea-stale');
  await life.updateIdea(idea.id, { status: 'archived' });
  await assert.rejects(() => life.ideaToWork(idea.id), (e) => e.code === 'zy/idea-archived');
  await life.updateIdea(idea.id, { status: 'open' });

  const { idea: expiring } = await life.createIdea({ title: '会过期的点子', description: '到期后不能执行' });
  await storeMutate(life, (doc) => { doc.ideas.find((i) => i.id === expiring.id).expiresAt = '2020-01-01T00:00:00.000Z'; });
  await assert.rejects(() => life.ideaToGoal(expiring.id), (e) => e.code === 'zy/idea-expired');

  // concurrent to-work / to-goal: only one conversion wins
  const results = await Promise.allSettled([
    life.ideaToWork(idea.id, { requestId: 'race-w' }),
    life.ideaToGoal(idea.id, { requestId: 'race-g' }),
  ]);
  const fulfilled = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1, `only one conversion may win: ${JSON.stringify(results.map((r) => r.status))}`);
  assert.equal(rejected.length, 1);
  const doc = await life.store.read();
  const after = doc.ideas.find((i) => i.id === idea.id);
  const goalCount = doc.goals.length;
  const linkCount = doc.workLinks.length;
  if (fulfilled[0].value.work) {
    assert.equal(goalCount, 0);
    assert.equal(linkCount, 1);
    assert.equal(after.convertedTo.kind, 'work');
    assert.equal(after.conversionState, 'converted');
    assert.equal(fulfilled[0].value.work.taskId, 'task-1');
  } else {
    assert.equal(goalCount, 1);
    assert.equal(linkCount, 0);
    assert.equal(after.convertedTo.kind, 'goal');
  }

  // unconfirmed -> locked/converting; explicit retry=true dispatches the same link again and binds.
  const adapter2 = mockAdapter();
  const { life: life2 } = await makeLife({ ideas: null, adapter: adapter2 });
  const { idea: i2 } = await life2.createIdea({ title: '需要重试的点子', description: '第一次受理结果未知，重试后成功' });
  adapter2.failMode = 'unconfirmed';
  await assert.rejects(() => life2.ideaToWork(i2.id, { requestId: 'tw-1' }), (e) => e.code === 'zy/work-unconfirmed');
  let state = (await life2.store.read()).ideas.find((i) => i.id === i2.id);
  assert.equal(state.conversionState, 'converting');
  assert.equal(state.convertedTo, null);
  const pending = await life2.ideaToWork(i2.id, { requestId: 'tw-1' });
  assert.equal(pending.pending, true);
  assert.equal(pending.deduplicated, true);
  adapter2.failMode = null;
  const retried = await life2.ideaToWork(i2.id, { requestId: 'tw-1', retry: true });
  assert.ok(retried.work.taskId);
  state = (await life2.store.read()).ideas.find((i) => i.id === i2.id);
  assert.equal(state.conversionState, 'converted');
  assert.equal(state.convertedTo.kind, 'work');

  // failed-retriable -> failed state, next call re-dispatches the same link.
  const adapter3 = mockAdapter();
  const { life: life3 } = await makeLife({ ideas: null, adapter: adapter3 });
  const { idea: i3 } = await life3.createIdea({ title: '失败可重试的点子', description: '首次派发失败但可重试' });
  adapter3.failMode = 'boom';
  await assert.rejects(() => life3.ideaToWork(i3.id, { requestId: 'tw-3' }), (e) => e.code === 'zy/work-unavailable');
  state = (await life3.store.read()).ideas.find((i) => i.id === i3.id);
  assert.equal(state.conversionState, 'failed');
  adapter3.failMode = null;
  const recovered = await life3.ideaToWork(i3.id, { requestId: 'tw-3' });
  assert.ok(recovered.work.taskId);
  assert.equal(adapter3.calls.length, 2, 'same link is retried without creating a second task');
});

async function storeMutate(life, fn) { return life.store.mutate(fn); }

test('budget, paid/unknown authorization, emergency stop and opt-in ideas schedule with zero-call skips', async () => {
  const adapter = mockAdapter();
  // zero approved budget: no model call is made
  const zeroGen = mockIdeaGenerator({ proposals: [proposal()] });
  const zero = await makeLife({ ideas: zeroGen, budget: 0 });
  await seedContext(zero.store);
  await assert.rejects(() => zero.life.generateIdeas({ requestId: 'b0' }), (e) => e.code === 'zy/model-budget-exhausted' && e.status === 409);
  assert.equal(zeroGen.calls, 0, 'budget rejection makes zero model calls');

  // approvedAdditionalUnits is recorded once per requestId in the shared ledger.
  const addGen = mockIdeaGenerator({ proposals: [proposal()] });
  const add = await makeLife({ ideas: addGen, budget: 0 });
  await seedContext(add.store);
  const added = await add.life.generateIdeas({ requestId: 'b1', approvedAdditionalUnits: 1 });
  assert.equal(added.run.result, 'ok');
  const s = await add.life.getSchedule();
  assert.equal(s.runsToday.modelUnits, 1);
  assert.equal(s.runsToday.additions.length, 1);
  assert.equal(s.runsToday.additions[0].requestId, 'b1');

  // paid model requires explicit authorization; zero calls when missing.
  const paidGen = mockIdeaGenerator({ proposals: [proposal()] });
  const paidInspector = { async inspect(sel) { return { configured: Boolean(sel), selection: sel, available: true, costClass: 'paid', costSource: 'test-paid' }; } };
  const { life: paidLife } = await makeLife({ ideas: paidGen, inspector: paidInspector, budget: 5 });
  await seedContext(paidLife.store);
  await paidLife.updateSchedule({ growthModelSelection: { provider: 'p', model: 'm' } });
  await assert.rejects(() => paidLife.generateIdeas({ requestId: 'p1' }), (e) => e.code === 'zy/model-authorization-required');
  assert.equal(paidGen.calls, 0);
  const paidOk = await paidLife.generateIdeas({ requestId: 'p1', authorizePaidModel: true });
  assert.equal(paidOk.run.growthModel.costClass, 'paid');
  assert.equal(paidOk.run.authorization, 'manual-explicit-paid');
  assert.equal(paidGen.calls, 1);

  // emergency stop: zero calls.
  const stopGen = mockIdeaGenerator({ proposals: [proposal()] });
  const { life: stopLife } = await makeLife({ ideas: stopGen });
  await seedContext(stopLife.store);
  await stopLife.emergencyStop('test');
  await assert.rejects(() => stopLife.generateIdeas({ requestId: 's1' }), (e) => e.status === 409);
  assert.equal(stopGen.calls, 0);

  // schedule: ideas is opt-in; off by default -> tick uses feed generator, ideas never called.
  const feedGen = mockFeedGenerator();
  const ideaGen = mockIdeaGenerator({ proposals: [proposal()] });
  const { life: sched, store, clock } = await makeLife({ ideas: ideaGen, feed: feedGen, budget: 10 });
  await seedContext(store);
  await sched.updateSchedule({ mode: 'custom', custom: { intervalMinutes: 60, maxRunsPerDay: 10, maxItemsPerRun: 3 }, timeWindow: { startHour: 0, endHour: 24 } });
  await store.mutate((doc) => { doc.schedule.nextRunAt = new Date(Date.parse('2026-12-28T01:30:00.000Z')).toISOString(); });
  const t0 = await sched.tick({ nowMs: clock.t });
  assert.equal(feedGen.calls, 1, 'default mode keeps original Feed tick behavior');
  assert.equal(ideaGen.calls, 0);

  // enable ideas; due slot runs ideas once through the same scheduler/budget.
  await sched.updateSchedule({ ideas: { enabled: true } });
  await store.mutate((doc) => { doc.schedule.nextRunAt = new Date(Date.parse('2026-12-28T01:30:00.000Z')).toISOString(); });
  const t1 = await sched.tick({ nowMs: clock.t });
  assert.equal(t1.ran, true);
  assert.equal(t1.run.kind, 'ideas');
  assert.equal(t1.runKind, 'ideas');
  assert.equal(ideaGen.calls, 1);
  assert.equal(feedGen.calls, 1);
  const ledgerAfter = (await sched.getSchedule()).runsToday;
  assert.equal(ledgerAfter.modelUnits, 1 + 2, 'feed(2 units) + ideas(1 unit) share one ledger');
  assert.equal((await sched.getSchedule()).lastRunKind, 'ideas', 'scheduler records which run kind used the slot');

  // Both enabled -> next slot alternates back to Feed (fairness, no Feed starvation);
  // Ideas has no new signal so it makes zero extra model calls.
  await store.mutate((doc) => { doc.schedule.nextRunAt = new Date(Date.parse('2026-12-28T01:30:00.000Z')).toISOString(); });
  const t2 = await sched.tick({ nowMs: clock.t + 60e3 });
  assert.equal(t2.ran, true);
  assert.equal(t2.runKind, 'feed');
  assert.equal(ideaGen.calls, 1, 'Ideas with unchanged inputs makes no model call');
  assert.equal(feedGen.calls, 2, 'Feed is not starved when both toggles are on');

  // After the explicit refresh window expires, unchanged inputs may wake again (refresh-due).
  clock.t += 7 * 3600e3;
  await store.mutate((doc) => { doc.schedule.nextRunAt = new Date(Date.parse('2026-12-28T01:30:00.000Z')).toISOString(); });
  const t3 = await sched.tick({ nowMs: clock.t });
  assert.equal(t3.ran, true);
  assert.equal(t3.runKind, 'ideas');
  assert.equal(ideaGen.calls, 2);
  const schedView = await sched.getSchedule();
  assert.equal(schedView.runKinds.feed.enabled, true);
  assert.equal(schedView.runKinds.ideas.enabled, true);
  assert.equal(schedView.runKinds.feed.lastResult.result, 'ok');
  assert.equal(schedView.runKinds.ideas.lastResult.result, 'ok');

  // Ideas-only scheduling: unchanged inputs within refresh window skip with ZERO model calls.
  const onlyGen = mockIdeaGenerator({ proposals: [proposal()] });
  const only = await makeLife({ ideas: onlyGen, feed: null, budget: 10 });
  await seedContext(only.store);
  await only.life.updateSchedule({ mode: 'custom', custom: { intervalMinutes: 60, maxRunsPerDay: 10, maxItemsPerRun: 3 }, timeWindow: { startHour: 0, endHour: 24 }, ideas: { enabled: true } });
  await only.store.mutate((doc) => { doc.schedule.nextRunAt = new Date(Date.parse('2026-12-28T01:30:00.000Z')).toISOString(); });
  const o1 = await only.life.tick({ nowMs: only.clock.t });
  assert.equal(o1.ran, true);
  assert.equal(o1.runKind, 'ideas');
  assert.equal(onlyGen.calls, 1);
  await only.store.mutate((doc) => { doc.schedule.nextRunAt = new Date(Date.parse('2026-12-28T01:30:00.000Z')).toISOString(); });
  const o2 = await only.life.tick({ nowMs: only.clock.t + 60e3 });
  assert.equal(o2.ran, false);
  assert.equal(o2.reason, 'no-new-signal');
  assert.equal(onlyGen.calls, 1, 'unchanged signal => zero model call');
  // Turning Ideas off restores original Feed behavior separately.
  await sched.updateSchedule({ ideas: { enabled: false } });
  await store.mutate((doc) => { doc.schedule.nextRunAt = new Date(Date.parse('2026-12-28T01:30:00.000Z')).toISOString(); });
  const t4 = await sched.tick({ nowMs: clock.t });
  assert.equal(t4.runKind, 'feed');
  assert.equal(ideaGen.calls, 2, 'disabling Ideas does not affect Feed and makes no Ideas calls');

  // remaining 1 unit allows ideas (min 1) but feed (min 2) is rejected by the shared ledger
  const mixed = await makeLife({ ideas: mockIdeaGenerator({ proposals: [] }), feed: mockFeedGenerator(), budget: 1 });
  await seedContext(mixed.store);
  await assert.rejects(() => mixed.life.explore({ requestId: 'f-min' }), (e) => e.code === 'zy/model-budget-exhausted');
  const ideaOnly = await mixed.life.generateIdeas({ requestId: 'i-min' });
  assert.equal(ideaOnly.run.result, 'ok');
  void adapter;
});

test('growth snapshot: generated idea inherits approved background model; missing/revoked/changed snapshot blocks Work dispatch', async () => {
  const adapter = mockAdapter();
  let proposals7 = [proposal()];
  const gen = mockIdeaGenerator(() => ({ proposals: proposals7 }));
  const { life, store } = await makeLife({ ideas: gen, adapter, inspector: freeInspector, budget: 10 });
  await seedContext(store);
  await life.updateSchedule({ growthModelSelection: { provider: 'free-p', model: 'free-m' } });
  const out = await life.generateIdeas({ requestId: 'gs-1' });
  const idea = out.ideas[0];
  assert.equal(out.run.growthModel.selection.model, 'free-m');
  assert.equal(idea.generatedBy.model, 'free-m');
  const work = await life.ideaToWork(idea.id, { requestId: 'gs-w1', chatSessionId: 'chat-valid-gs' });
  assert.ok(work.work.taskId);
  const doc = await store.read();
  const link = doc.workLinks.find((l) => l.id === work.work.id);
  assert.equal(link.growthSnapshot.selection.model, 'free-m');
  assert.equal(link.growthSnapshot.costClass, 'free');
  assert.equal(adapter.calls[0].growthSnapshot.selection.provider, 'free-p');
  assert.equal(adapter.calls[0].growthSnapshot.selection.model, 'free-m');

  // model selection changed before a second generated idea is delegated -> explicit revocation block
  proposals7 = [proposal({ title: '给升级验证补一份风险清单', deliverable: '升级风险清单', topic: '风险', evidenceRefs: [{ kind: 'goal', id: 'goal-0001' }], relatedGoalId: null })];
  const out2 = await life.generateIdeas({ requestId: 'gs-2', intent: '再来一个' });
  const idea2 = out2.ideas[0];
  await life.updateSchedule({ growthModelSelection: { provider: 'free-p', model: 'other-m' } });
  await assert.rejects(() => life.ideaToWork(idea2.id, { requestId: 'gs-w2', chatSessionId: 'chat-valid-gs' }), (e) => e.code === 'zy/work-model-revoked');
  assert.equal(adapter.calls.length, 1, 'no native Work call on revoked snapshot');

  // generated idea with no generation run/snapshot never falls back to host default
  await life.updateSchedule({ growthModelSelection: { provider: 'free-p', model: 'free-m' } });
  await store.mutate((d) => {
    d.ideas.unshift({
      id: 'idea-orphan', title: '没有生成快照的自动点子', description: '应由预检阻止', source: { kind: 'assistant' },
      status: 'open', proposalVersion: 1, opportunityKey: 'k-orphan', conversionState: 'idle', convertedTo: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
  });
  await assert.rejects(() => life.ideaToWork('idea-orphan', { requestId: 'gs-w3', chatSessionId: 'chat-valid-gs' }), (e) => e.code === 'zy/work-model-unavailable');

  // cost class changes at execution time without approval -> blocked
  let currentCost = 'free';
  const flipInspector = { async inspect(sel) { return { configured: Boolean(sel), selection: sel, available: true, costClass: currentCost, costSource: 'test' }; } };
  const adapter2 = mockAdapter();
  const gen2 = mockIdeaGenerator({ proposals: [proposal()] });
  const { life: life2, store: store2 } = await makeLife({ ideas: gen2, adapter: adapter2, inspector: flipInspector, budget: 10 });
  await seedContext(store2);
  await life2.updateSchedule({ growthModelSelection: { provider: 'free-p', model: 'free-m' } });
  const out3 = await life2.generateIdeas({ requestId: 'gs-3' });
  currentCost = 'paid';
  await assert.rejects(() => life2.ideaToWork(out3.ideas[0].id, { requestId: 'gs-w4', chatSessionId: 'chat-valid-gs' }), (e) => e.code === 'zy/work-model-cost-changed');
  assert.equal(adapter2.calls.length, 0);
});

test('goal-adjustment updates the existing goal; idea Work outcome writes back to the idea and original-Chat review state', async () => {
  const adapter = mockAdapter();
  const { life, store } = await makeLife({ ideas: null, adapter });
  const { goal } = await life.createGoal({ title: '持续改进升级验证流程', description: '原描述', nextStep: '原下一步' });
  await store.mutate((d) => {
    d.ideas.unshift({
      id: 'idea-adj', title: '为目标补充可验收的升级检查步骤', description: '把升级检查步骤补进现有目标，不新建第二个目标。',
      source: { kind: 'assistant' }, status: 'open', proposalVersion: 1, proposalType: 'goal-adjustment',
      category: '工程', topic: '目标改进', topicKey: '目标改进', opportunityKey: 'adj-key',
      whyNow: '目标停滞', whyRelevant: '直接改进当前目标', deliverable: '更新后的下一步', firstStep: '按版本逐项核对并记录结果',
      constraints: [], requiredCapabilities: ['goals'], evidenceRefs: [{ kind: 'goal', id: goal.id, version: goal.updatedAt, observedAt: goal.updatedAt }],
      feasibility: 'ready', relatedGoalId: goal.id, conversionState: 'idle', convertedTo: null,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
  });
  const adjusted = await life.ideaToGoal('idea-adj', { requestId: 'adj-1', expectedVersion: 1 });
  assert.equal(adjusted.adjusted, true);
  assert.equal(adjusted.goal.id, goal.id);
  const afterAdjust = await store.read();
  assert.equal(afterAdjust.goals.length, 1, 'no duplicate goal is created');
  assert.equal(afterAdjust.goals[0].nextStep, '按版本逐项核对并记录结果');
  assert.ok(afterAdjust.goals[0].evidence.some((e) => e.text.includes('目标改进·idea-adj')));
  assert.equal(afterAdjust.ideas.find((i) => i.id === 'idea-adj').convertedTo.adjustment, true);

  // Idea -> Work -> completed outcome; original chat result state comes from the native review pipeline.
  const { idea } = await life.createIdea({ title: '整理升级检查表并交付', description: '核对升级项并交付一份检查表', chatSessionId: 'chat-real-9' });
  const bound = await life.ideaToWork(idea.id, { requestId: 'ow-w1' });
  assert.ok(bound.work.taskId);
  const synced = await life.syncWorkOutcome({ ideaId: idea.id, taskId: bound.work.taskId, requestId: 'ow-sync' });
  assert.equal(synced.idea.result.status, 'completed');
  assert.equal(synced.idea.result.summary, '已核对并交付升级验收检查表');
  assert.equal(synced.idea.result.review, 'delivered');
  assert.equal(synced.idea.unreadUpdate, true);
  assert.equal(synced.idea.convertedTo.status, 'completed');
  assert.equal(synced.idea.chatWriteback.state, 'delivered');
  assert.equal(synced.idea.chatWriteback.sessionId, 'chat-real-9');
  const replay = await life.syncWorkOutcome({ ideaId: idea.id, taskId: bound.work.taskId, requestId: 'ow-sync' });
  assert.equal(replay.deduplicated, true);
});

test('routes: ideas generate/feedback/discuss/work-outcome, expectedVersion and catalog capabilities', async () => {
  const adapter = mockAdapter();
  const gen = mockIdeaGenerator({ proposals: [proposal()] });
  const { life, store } = await makeLife({ ideas: gen, adapter, budget: 10 });
  await seedContext(store);
  const send = (res, status, body) => { res.status = status; res.body = body === undefined ? undefined : JSON.stringify(body); };
  const routes = createZyLifeRoutes({ get: () => undefined }, {
    send,
    readBody: async (req) => Buffer.from(req.__payload ?? ''),
    service: life,
    tickIntervalMs: 0,
  });
  const call = async (method, path, body) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = { method, headers: payload === undefined ? {} : { 'content-type': 'application/json' }, resume() {}, __payload: payload };
    const res = { status: 0, headers: {}, body: undefined, setHeader(k, v) { this.headers[k] = v; }, writeHead(s) { this.status = s; }, end(t) { this.body = t; } };
    const url = new URL(path, 'http://x.invalid');
    const handled = await routes.handle(req, res, url.pathname, url);
    return { status: res.status, handled, body: res.body ? JSON.parse(res.body) : undefined };
  };

  const catalog = await call('GET', `${ROOT}/catalog`);
  assert.equal(catalog.status, 200);
  for (const cap of ['ideas-generate', 'ideas-feedback', 'ideas-discuss', 'ideas-work-outcome', 'ideas-conversion-state']) {
    assert.ok(catalog.body.capabilities.includes(cap), `catalog declares ${cap}`);
  }
  assert.deepEqual(catalog.body.enums.ideaProposalTypes, ['chat', 'work', 'goal', 'goal-adjustment']);

  const genRes = await call('POST', `${ROOT}/ideas/generate`, { requestId: 'r-gen-1', intent: '给点建议' });
  assert.equal(genRes.status, 201);
  assert.equal(genRes.body.run.kind, 'ideas');
  const ideaId = genRes.body.ideas[0].id;
  const genReplay = await call('POST', `${ROOT}/ideas/generate`, { requestId: 'r-gen-1' });
  assert.equal(genReplay.status, 200);
  assert.equal(genReplay.body.deduplicated, true);
  const genLookup = await call('GET', `${ROOT}/ideas/generate/r-gen-1`);
  assert.equal(genLookup.status, 200);
  assert.equal(genLookup.body.state, 'done');

  const more = await call('POST', `${ROOT}/ideas/${ideaId}/feedback`, { action: 'more', requestId: 'r-fb-1' });
  assert.equal(more.status, 200);
  assert.equal(more.body.idea.feedback.decision, 'more');

  const discuss = await call('POST', `${ROOT}/ideas/${ideaId}/discuss`, { chatSessionId: 'chat-route-1' });
  assert.equal(discuss.status, 200);
  assert.match(discuss.body.contextRef.key, /^[0-9a-f-]{36}$/);
  const ctx = await routes.discussion(discuss.body.contextRef.key, 'chat-route-1');
  assert.equal(ctx.kind, 'idea');
  assert.equal(ctx.ideaId, ideaId);
  assert.equal(ctx.version, 1);

  const stale = await call('POST', `${ROOT}/ideas/${ideaId}/to-work`, { requestId: 'r-tw-1', expectedVersion: 9 });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error.code, 'zy/idea-stale');

  const toWork = await call('POST', `${ROOT}/ideas/${ideaId}/to-work`, { requestId: 'r-tw-2', expectedVersion: 1 });
  assert.equal(toWork.status, 201);
  assert.ok(toWork.body.work.taskId);

  // Forged external outcome/delivery is rejected; owner note only.
  const forged = await call('POST', `${ROOT}/ideas/${ideaId}/work-outcome`, {
    taskId: toWork.body.work.taskId, requestId: 'r-ow-forged',
    outcome: { status: 'completed', summary: '伪造结果', review: 'delivered' },
  });
  assert.equal(forged.status, 400);
  assert.equal(forged.body.error.code, 'zy/owner-note-only');
  const noted = await call('POST', `${ROOT}/ideas/${ideaId}/owner-note`, { taskId: toWork.body.work.taskId, note: '我稍后确认结果', requestId: 'r-note-1' });
  assert.equal(noted.status, 201);
  assert.equal(noted.body.idea.ownerNotes.length, 1);
  assert.equal(noted.body.idea.result, undefined, 'owner note is not execution evidence');

  // Real outcome/delivery state comes from the native adapter readback.
  const outcome = await call('POST', `${ROOT}/ideas/${ideaId}/work-sync`, { taskId: toWork.body.work.taskId, requestId: 'r-sync-1' });
  assert.equal(outcome.status, 200);
  assert.equal(outcome.body.idea.result.status, 'completed');
  assert.equal(outcome.body.idea.chatWriteback.state, 'delivered');

  const list = await call('GET', `${ROOT}/ideas?source=assistant`);
  assert.equal(list.status, 200);
  assert.equal(list.body.items.length, 1);
  const prefs = await call('GET', `${ROOT}/ideas/preferences`);
  assert.equal(prefs.status, 200);
  assert.equal(prefs.body.preferences.moreLike.length, 1);
});

// ---------------------------------------------------------------- round 8 review fixes

function taskAdapter(overrides = {}) {
  const adapter = mockAdapter();
  let info = { status: 'completed', summary: '真实原生结果', review: 'waiting', reviewState: 'waiting', reviewId: null, deliveredAt: null, deliveredMessageId: null, ...overrides };
  adapter.setWork = (patch) => { info = { ...info, ...patch }; };
  adapter.getWork = async (taskId) => ({ taskId, ...info });
  return adapter;
}

test('trusted outcomes: external status/review forgery rejected; native readback monotonic; delivery advances separately', async () => {
  const adapter = taskAdapter();
  const { life, store } = await makeLife({ ideas: null, adapter });
  const { idea } = await life.createIdea({ title: '整理升级检查表', description: '交付升级验收检查表', chatSessionId: 'chat-real-7' });
  const bound = await life.ideaToWork(idea.id, { requestId: 'trust-w1' });
  const taskId = bound.work.taskId;

  // Service-level forged call is rejected; route-level tested too.
  await assert.rejects(() => life.recordWorkOutcome({ ideaId: idea.id, taskId, outcome: { status: 'completed', summary: '伪造', review: 'delivered' } }),
    (e) => e.code === 'zy/owner-note-only' && e.status === 400);
  let doc = await store.read();
  let cur = doc.ideas.find((i) => i.id === idea.id);
  assert.equal(cur.result, undefined, 'forged outcome writes nothing');

  // Owner note is a note only.
  const noted = await life.noteIdea(idea.id, { taskId, note: '我稍后自己核对', requestId: 'note-1' });
  assert.equal(noted.note.note, '我稍后自己核对');
  doc = await store.read();
  cur = doc.ideas.find((i) => i.id === idea.id);
  assert.equal(cur.result, undefined);
  assert.equal(cur.chatWriteback, undefined);

  // Cross-task / unknown task cannot be read back into this idea.
  const { idea: other } = await life.createIdea({ title: '另一件点子', description: '与第一个任务无关' });
  await assert.rejects(() => life.syncWorkOutcome({ ideaId: idea.id, taskId: 'task-does-not-exist' }), (e) => e.status === 404);
  await assert.rejects(() => life.syncWorkOutcome({ ideaId: other.id, taskId }), (e) => e.status === 404);

  // Native readback: queued review is pending, NOT delivered.
  adapter.setWork({ review: 'queued', reviewState: 'queued' });
  let synced = await life.syncWorkOutcome({ ideaId: idea.id, taskId, requestId: 'sync-q' });
  assert.equal(synced.idea.result.status, 'completed');
  assert.equal(synced.idea.result.reviewState, 'queued');
  assert.equal(synced.idea.chatWriteback.state, 'pending');
  assert.equal(synced.idea.chatWriteback.review, 'queued');
  assert.equal(synced.idea.chatWriteback.deliveredAt, undefined);

  // Same requestId replayed after the native review revision advances to delivered -> updates
  // delivery state even though the Work outcome itself is unchanged (no duplicate outcome).
  adapter.setWork({ review: 'queued', reviewState: 'delivered', deliveredAt: '2026-12-27T18:30:00.000Z', deliveredMessageId: 'msg-9' });
  const replayed = await life.syncWorkOutcome({ ideaId: idea.id, taskId, requestId: 'sync-q' });
  assert.equal(replayed.idea.chatWriteback.state, 'delivered');
  assert.equal(replayed.idea.chatWriteback.deliveredAt, '2026-12-27T18:30:00.000Z');
  assert.equal(replayed.idea.chatWriteback.deliveredMessageId, 'msg-9');
  assert.equal(replayed.idea.result.summary, synced.idea.result.summary);

  // Terminal status never regresses on a late running readback; delivered never reverts.
  adapter.setWork({ status: 'running', review: 'waiting', reviewState: 'waiting' });
  const late = await life.syncWorkOutcome({ ideaId: idea.id, taskId, requestId: 'sync-late' });
  assert.equal(late.idea.result.status, 'completed');
  assert.equal(late.idea.chatWriteback.state, 'delivered');

  // Native unknown status is rejected rather than persisted.
  adapter.setWork({ status: 'banana' });
  await assert.rejects(() => life.syncWorkOutcome({ ideaId: idea.id, taskId, requestId: 'sync-bad' }), (e) => e.code === 'zy/work-status-invalid');
  doc = await store.read();
  assert.equal(doc.ideas.find((i) => i.id === idea.id).result.status, 'completed');
});

test('Chat delivery reconciliation: terminal idea links stay eligible after re-open; no duplicate report', async () => {
  const adapter = taskAdapter({ review: 'waiting', reviewState: 'waiting' });
  const { life, store } = await makeLife({ ideas: null, adapter });
  const chatSessionId = 'chat-reopen-1';
  const { idea } = await life.createIdea({ title: '离线重开汇报测试', description: 'Work 完成后原 Chat 非活跃', chatSessionId });
  const bound = await life.ideaToWork(idea.id, { requestId: 'reopen-w1' });
  const taskId = bound.work.taskId;
  // Work completes while Chat is inactive: result written, delivery pending.
  const first = await life.syncWorkOutcome({ ideaId: idea.id, taskId, requestId: 'reopen-sync-1' });
  assert.equal(first.idea.result.status, 'completed');
  assert.equal(first.idea.chatWriteback.state, 'pending');
  assert.equal(first.idea.chatWriteback.review, 'waiting');

  doc: {
    const d = await store.read();
    const link = d.workLinks.find((l) => l.taskId === taskId);
    assert.equal(link.status, 'completed');
  }
  // Chat is re-opened; native review later becomes delivered. turn/end on the CHAT session must
  // reconcile the terminal link's chatWriteback (previously terminal links were skipped).
  adapter.setWork({ review: 'queued', reviewState: 'delivered', deliveredAt: '2026-12-27T19:00:00.000Z', deliveredMessageId: 'm-final' });
  const auto = await life.autoSyncForSession(chatSessionId);
  assert.ok(auto.updated >= 1, `chat reopen reconciliation updated=${auto.updated} pending=${auto.pending}`);
  const doc = await store.read();
  const cur = doc.ideas.find((i) => i.id === idea.id);
  assert.equal(cur.result.status, 'completed');
  assert.equal(cur.chatWriteback.state, 'delivered');
  assert.equal(cur.chatWriteback.deliveredMessageId, 'm-final');
  // Replaying the same auto-sync does not create duplicate evidence/result or regress state.
  const again = await life.autoSyncForSession(chatSessionId);
  assert.equal(again.checked, 0, 'already delivered links are no longer eligible');
  assert.equal(again.updated, 0);
  const doc2 = await store.read();
  assert.equal(doc2.ideas.find((i) => i.id === idea.id).chatWriteback.state, 'delivered');
});

test('Idea → Goal → Work keeps generation model snapshot; goal-adjustment and manual goals keep original rules', async () => {
  const adapter = mockAdapter();
  let proposals8 = [proposal()];
  const gen = mockIdeaGenerator(() => ({ proposals: proposals8 }));
  const { life, store } = await makeLife({ ideas: gen, adapter, inspector: freeInspector, budget: 10 });
  await seedContext(store);
  await life.updateSchedule({ growthModelSelection: { provider: 'free-p', model: 'free-m' } });
  const generated = await life.generateIdeas({ requestId: 'ig-1' });
  const idea = generated.ideas[0];

  // Idea → Goal → Work inherits the SAME generation run/model/cost snapshot (even without feed ref).
  const { goal } = await life.ideaToGoal(idea.id, { requestId: 'ig-g1' });
  assert.notEqual(goal.id,'goal-0001','fixture and converted goal must have distinct identities');
  assert.equal(goal.source.ideaId, idea.id);
  assert.equal(goal.source.generationRunId, generated.run.id);

  // Revocation before Goal→Work is blocked (no legacy/default fallback).
  proposals8 = [proposal({ title: '给升级目标补一份风险清单', deliverable: '升级风险清单', topic: '风险', evidenceRefs: [{ kind: 'goal', id: 'goal-0001' }], relatedGoalId: null })];
  const generated2 = await life.generateIdeas({ requestId: 'ig-2', intent: '再来一个' });
  const idea2 = generated2.ideas[0];
  assert.ok(idea2, `second generation produced an idea: ${JSON.stringify({ produced: generated2.run.produced, suppressed: generated2.run.suppressed, duplicates: generated2.run.duplicates, invalid: generated2.run.invalid })}`);
  const { goal: goal2 } = await life.ideaToGoal(idea2.id, { requestId: 'ig-g2' });
  const goalWork = await life.goalToWork(goal.id, { requestId: 'ig-w1', chatSessionId: 'chat-valid-ig' });
  assert.ok(goalWork.work.taskId);
  const doc = await store.read();
  const gLink = doc.workLinks.find((l) => l.id === goalWork.work.id);
  assert.equal(gLink.growthSnapshot.runId, generated.run.id);
  assert.equal(gLink.growthSnapshot.selection.model, 'free-m');
  assert.equal(adapter.calls[0].growthSnapshot.selection.model, 'free-m');
  await life.updateSchedule({ growthModelSelection: { provider: 'free-p', model: 'changed-m' } });
  await assert.rejects(() => life.goalToWork(goal2.id, { requestId: 'ig-w2', chatSessionId: 'chat-valid-ig' }), (e) => e.code === 'zy/work-model-revoked');
  assert.equal(adapter.calls.length, 1, 'no native dispatch after revocation');

  // Missing generation snapshot for an assistant-derived goal blocks Goal→Work.
  await life.updateSchedule({ growthModelSelection: { provider: 'free-p', model: 'free-m' } });
  await store.mutate((d) => {
    d.goals.unshift({
      id: 'goal-orphan', title: '无快照的自动目标', description: '应被阻止', category: 'other', phase: 'active', stage: 'planned',
      nextStep: '', important: false, requiresOwnerConfirm: false,
      source: { kind: 'idea', ideaId: 'idea-ghost', assistantIdea: true, generationRunId: 'run-ghost' },
      chatSessionId: null, evidence: [], progress: { evidenceCount: 0, lastEvidenceAt: null }, works: [],
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), completedAt: null, completedBy: null,
    });
  });
  await assert.rejects(() => life.goalToWork('goal-orphan', { requestId: 'ig-w3', chatSessionId: 'chat-valid-ig' }), (e) => e.code === 'zy/work-model-unavailable');

  // Manual goal adjusted by an assistant idea keeps its original manual provenance/model rules.
  const { goal: manual } = await life.createGoal({ title: '主人手工目标', description: '手工目标', nextStep: '手工下一步' });
  await store.mutate((d) => {
    d.ideas.unshift({
      id: 'idea-adjust', title: '调整手工目标', description: '给手工目标补充下一步', source: { kind: 'assistant' },
      status: 'open', proposalVersion: 1, proposalType: 'goal-adjustment', category: '工程', topic: '目标', topicKey: '目标',
      opportunityKey: 'adjust-key', whyNow: '停滞', whyRelevant: '适用', deliverable: '下一步', firstStep: '补充核对步骤',
      evidenceRefs: [{ kind: 'goal', id: manual.id }], feasibility: 'ready', relatedGoalId: manual.id,
      generationRunId: generated.run.id, conversionState: 'idle', convertedTo: null,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
  });
  const adjusted = await life.ideaToGoal('idea-adjust', { requestId: 'ig-adj' });
  assert.equal(adjusted.adjusted, true);
  const d2 = await store.read();
  const manualAfter = d2.goals.find((g) => g.id === manual.id);
  assert.equal(manualAfter.source.kind, 'manual', 'adjustment never overwrites original goal provenance');
  assert.equal(manualAfter.adjustments.at(-1).ideaId, 'idea-adjust');
  const manualWork = await life.goalToWork(manual.id, { requestId: 'ig-manual-w' });
  const linkManual = (await store.read()).workLinks.find((l) => l.id === manualWork.work.id);
  assert.equal(linkManual.growthSnapshot, undefined, 'manual goal keeps legacy rules (no silent background model switch)');
});

test('conversion freeze: converting idea cannot be edited/regenerated/re-discussed; retry uses approved snapshot; races stay consistent', async () => {
  const adapter = mockAdapter();
  const { life, store } = await makeLife({ ideas: null, adapter });
  const { idea } = await life.createIdea({ title: '原始批准的方案A', description: '原始描述内容A' });
  adapter.failMode = 'unconfirmed';
  await assert.rejects(() => life.ideaToWork(idea.id, { requestId: 'freeze-w1', expectedVersion: 1 }), (e) => e.code === 'zy/work-unconfirmed');
  let doc = await store.read();
  let cur = doc.ideas.find((i) => i.id === idea.id);
  assert.equal(cur.conversionState, 'converting');
  const approvedTitle = cur.conversion.snapshot.title;
  assert.equal(approvedTitle, '原始批准的方案A');

  // While converting: PATCH/feedback/discuss/data mutation APIs are rejected.
  await assert.rejects(() => life.updateIdea(idea.id, { title: '偷偷改成方案B' }), (e) => e.code === 'zy/idea-converting');
  await assert.rejects(() => life.updateIdea(idea.id, { status: 'archived' }), (e) => e.code === 'zy/idea-converting');
  await assert.rejects(() => life.feedbackIdea(idea.id, { action: 'more' }), (e) => e.code === 'zy/idea-converting');
  await assert.rejects(() => life.feedbackIdea(idea.id, { action: 'not-interested', scope: 'topic' }), (e) => e.code === 'zy/idea-converting');
  await assert.rejects(() => life.discussIdea(idea.id, { chatSessionId: 'chat-other' }), (e) => e.code === 'zy/idea-converting');
  await assert.rejects(() => life.ideaToGoal(idea.id, { requestId: 'freeze-g1' }), (e) => e.code === 'zy/idea-converting' || e.code === 'zy/conflict');

  // Generation cannot overwrite the converting card either.
  const approvedDesc = '原始描述内容A：仅整理升级验收项，不改动任务范围';
  const gen = mockIdeaGenerator({ proposals: [proposal({ title: '原始批准的方案A', description: approvedDesc, deliverable: '交付A', topic: '冻结', category: '工程', evidenceRefs: [{ kind: 'goal', id: 'goal-1' }] })] });
  const { life: lifeGen, store: storeGen } = await makeLife({ ideas: gen });
  // Build a converting idea in that store and attempt regeneration.
  await storeGen.mutate((d) => {
    d.ideas.unshift({
      id: 'idea-conv', title: '原始批准的方案A', description: approvedDesc, source: { kind: 'assistant' },
      status: 'open', proposalVersion: 1, proposalType: 'work', category: '工程', topic: '冻结', topicKey: '冻结',
      opportunityKey: 'freeze-key', whyNow: '理由', whyRelevant: '适合', deliverable: '交付A', firstStep: '第一步',
      evidenceRefs: [{ kind: 'goal', id: 'goal-1' }], feasibility: 'ready', conversionState: 'converting', convertedTo: null,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
  });
  await storeGen.mutate((d) => { d.goals.unshift({
    id: 'goal-1', title: '目标', description: '', category: 'other', phase: 'active', stage: 'planned', nextStep: '', important: false,
    requiresOwnerConfirm: false, source: { kind: 'manual' }, chatSessionId: null, evidence: [], progress: { evidenceCount: 0, lastEvidenceAt: null }, works: [],
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), completedAt: null, completedBy: null,
  }); });
  const regen = await lifeGen.generateIdeas({ requestId: 'freeze-gen', intent: '改写成方案B' });
  assert.equal(regen.run.suppressed, 1, `converting card is suppressed, not rewritten: ${JSON.stringify({ result: regen.run.result, produced: regen.run.produced, duplicates: regen.run.duplicates, suppressed: regen.run.suppressed, invalid: regen.run.invalid, filtered: regen.run.filtered, error: regen.run.error })}`);
  const conv = (await storeGen.read()).ideas.find((i) => i.id === 'idea-conv');
  assert.equal(conv.proposalVersion, 1);
  assert.equal(conv.title, '原始批准的方案A');

  // Even if state is tampered with during the crash window, retry executes the APPROVED snapshot.
  doc = await store.read();
  cur = doc.ideas.find((i) => i.id === idea.id);
  cur.title = '被篡改的方案B';
  cur.description = '被篡改的描述B';
  await store.mutate((d) => {
    const it = d.ideas.find((i) => i.id === idea.id);
    it.title = '被篡改的方案B'; it.description = '被篡改的描述B';
  });
  adapter.failMode = null;
  const retried = await life.ideaToWork(idea.id, { requestId: 'freeze-w1', retry: true, expectedVersion: 1 });
  assert.ok(retried.work.taskId);
  assert.equal(adapter.calls.at(-1).title, '原始批准的方案A', 'native Work receives the approved snapshot title');
  assert.equal(adapter.calls.at(-1).description, '原始描述内容A');

  // Concurrent to-work vs archive: conversion lock wins; no archived idea is converted.
  const adapter2 = mockAdapter();
  let release;
  const gate = new Promise((r) => { release = r; });
  adapter2.createWork = async (args) => { await gate; return mockAdapterCreate(adapter2, args); };
  const { life: life2, store: store2 } = await makeLife({ ideas: null, adapter: adapter2 });
  const { idea: i2 } = await life2.createIdea({ title: '并发点子', description: '并发测试描述' });
  const workPromise = life2.ideaToWork(i2.id, { requestId: 'race-w1', expectedVersion: 1 });
  await new Promise((r) => setTimeout(r, 10));
  await assert.rejects(() => life2.updateIdea(i2.id, { status: 'archived' }), (e) => e.code === 'zy/idea-converting');
  release();
  const done = await workPromise;
  assert.ok(done.work.taskId);
  const finalDoc = await store2.read();
  assert.equal(finalDoc.ideas.find((i) => i.id === i2.id).status, 'converted');
});

function mockAdapterCreate(adapter, args) {
  adapter.calls.push(args);
  const taskId = `task-${adapter.tasks.size + 1}`;
  adapter.tasks.set(taskId, { taskId, status: 'submitted' });
  return { taskId, status: 'submitted' };
}

test('input signals: Chat/MemOS fingerprints trigger changes, own output does not, pre-run snapshot is not swallowed', async () => {
  // Pure fingerprint: only inputs count; own cards/runs are outputs.
  const baseDoc = { feedInstruction: { version: 1 }, ideaPreferences: { version: 0 }, feedItems: [], goals: [], workLinks: [], ideas: [] };
  const f1 = buildIdeaSignalFingerprint(baseDoc, { chatFingerprint: 'chat-a', memoryFingerprint: 'mem-a' });
  assert.equal(buildIdeaSignalFingerprint({ ...baseDoc, ideas: [{ id: 'idea-1', status: 'open', proposalVersion: 1 }] }, { chatFingerprint: 'chat-a', memoryFingerprint: 'mem-a' }), f1, 'own new idea cards do not create a fake new signal');
  assert.notEqual(buildIdeaSignalFingerprint(baseDoc, { chatFingerprint: 'chat-b', memoryFingerprint: 'mem-a' }), f1, 'Chat change changes fingerprint');
  assert.notEqual(buildIdeaSignalFingerprint(baseDoc, { chatFingerprint: 'chat-a', memoryFingerprint: 'mem-b' }), f1, 'MemOS change changes fingerprint');

  // Service schedule: changed Chat input triggers a run; unchanged Chat yields zero model calls.
  const gen = mockIdeaGenerator({ proposals: [proposal()] });
  let probeCalls = 0;
  let chatFp = 'chat-v1';
  const probe = async () => {
    probeCalls += 1;
    return {
      chat: { available: true, items: [{ evidenceId: 'ctx-01-aaaa1111', role: 'user', text: `聊天变更${chatFp}`, at: null }], evidenceIds: ['ctx-01-aaaa1111'], fingerprint: chatFp },
      memory: { available: false, memories: [], refs: [], reason: 'memos-not-configured', memoryFingerprint: 'unavailable' },
      chatFingerprint: chatFp, memoryFingerprint: 'unavailable',
    };
  };
  const { life, store, clock } = await makeLife({ ideas: gen, budget: 10, signalProbe: probe });
  await seedContext(store);
  await life.updateSchedule({ mode: 'custom', custom: { intervalMinutes: 60, maxRunsPerDay: 10, maxItemsPerRun: 3 }, timeWindow: { startHour: 0, endHour: 24 }, ideas: { enabled: true, refreshMinutes: 360 } });
  const due = () => store.mutate((d) => { d.schedule.nextRunAt = new Date(Date.parse('2026-12-28T01:30:00.000Z')).toISOString(); });
  await due();
  const r1 = await life.tick({ nowMs: clock.t });
  assert.equal(r1.ran, true);
  assert.equal(gen.calls, 1);
  assert.equal(r1.run.inputFingerprint, buildIdeaSignalFingerprint(await store.read(), { chatFingerprint: 'chat-v1', memoryFingerprint: 'unavailable' }), 'stored fingerprint is the PRE-run input snapshot');

  // Unchanged inputs within refresh window -> skip with zero model call.
  await due();
  const r2 = await life.tick({ nowMs: clock.t + 60e3 });
  assert.equal(r2.ran, false);
  assert.equal(r2.reason, 'no-new-signal');
  assert.equal(gen.calls, 1);

  // Chat changes (new message) -> signal-changed wake, even within refresh window.
  chatFp = 'chat-v2';
  await due();
  const r3 = await life.tick({ nowMs: clock.t + 120e3 });
  assert.equal(r3.ran, true);
  assert.equal(gen.calls, 2);
  assert.equal(r3.run.triggerReason, 'signal-changed');

  // Simulate an event arriving DURING the run: probe A is consumed, afterwards probe returns B.
  // The next tick must see B as unconsumed and run again (not swallowed).
  let seq = ['chat-v3', 'chat-v4', 'chat-v4'];
  const seqProbe = async () => {
    const fp = seq.length > 1 ? seq.shift() : seq[0];
    return {
      chat: { available: true, items: [{ evidenceId: 'ctx-01-aaaa1111', role: 'user', text: fp, at: null }], evidenceIds: ['ctx-01-aaaa1111'], fingerprint: fp },
      memory: { available: false, memories: [], refs: [], reason: 'memos-not-configured', memoryFingerprint: 'unavailable' },
      chatFingerprint: fp, memoryFingerprint: 'unavailable',
    };
  };
  const gen2 = mockIdeaGenerator({ proposals: [proposal()] });
  const { life: life2, store: store2, clock: clock2 } = await makeLife({ ideas: gen2, budget: 10, signalProbe: seqProbe });
  await seedContext(store2);
  await life2.updateSchedule({ mode: 'custom', custom: { intervalMinutes: 60, maxRunsPerDay: 10, maxItemsPerRun: 3 }, timeWindow: { startHour: 0, endHour: 24 }, ideas: { enabled: true, refreshMinutes: 360 } });
  await store2.mutate((d) => { d.schedule.nextRunAt = new Date(Date.parse('2026-12-28T01:30:00.000Z')).toISOString(); });
  const s1 = await life2.tick({ nowMs: clock2.t });
  assert.equal(s1.ran, true);
  assert.equal(gen2.calls, 1);
  const stored = (await store2.read()).ideaSignal;
  assert.equal(stored.chatFingerprint, 'chat-v3', 'consumed snapshot was chat-v3');
  // Probe now reports chat-v4 (event arrived during/after run): still unconsumed.
  await store2.mutate((d) => { d.ideaSignal.chatFingerprint = 'chat-v3'; d.schedule.nextRunAt = new Date(Date.parse('2026-12-28T01:30:00.000Z')).toISOString(); });
  const s2 = await life2.tick({ nowMs: clock2.t + 60e3 });
  assert.equal(s2.ran, true, 'new input after the consumed snapshot triggers the next run');
  assert.equal(gen2.calls, 2);
  void probeCalls;
});

test('semantic opportunity dedupe: same task reworded updates same card; same topic different task stays distinct; topic aliases suppress', async () => {
  const { ideaEquivalent, findEquivalentIdea, ideaTokens, matchesTopicRejection } = await import('../bridge/dsh-go-bridge/lib/zy-life/idea-engine.js');
  const a = { proposalType: 'work', title: '把宿主升级验收清单做成可复用模板', deliverable: '可复制保存的升级验收清单模板', description: '整理每次升级都会重复核对的验收项并形成模板', evidenceRefs: [{ kind: 'goal', id: 'goal-1' }], topicKey: '宿主升级' };
  const b = { proposalType: 'work', title: '整理一份可复用的宿主升级验收模板', deliverable: '宿主升级验收清单模板', description: '把每次升级重复核对的验收项整理成可复用模板', evidenceRefs: [{ kind: 'goal', id: 'goal-1' }], topicKey: '宿主升级' };
  const c = { proposalType: 'work', title: '核对升级回滚条件并列出风险清单', deliverable: '回滚风险清单', description: '逐项列出升级失败时的回滚判断条件和风险点', evidenceRefs: [{ kind: 'goal', id: 'goal-1' }], topicKey: '宿主升级' };
  assert.ok(ideaTokens(a.title).size >= 4);
  assert.equal(ideaEquivalent(a, b), true, 'reworded same task is equivalent');
  assert.equal(ideaEquivalent(a, c), false, 'different task under same topic is not merged');

  const genBase = { proposals: [proposal({ title: '把宿主升级验收清单做成可复用模板', deliverable: '可复制保存的升级验收清单模板', description: '整理每次升级都会重复核对的验收项并形成可复用模板', topic: '宿主升级', topicAliases: ['升级验收'] })] };
  const gen = mockIdeaGenerator(() => genBase);
  const { life, store } = await makeLife({ ideas: gen });
  await seedContext(store);
  const first = await life.generateIdeas({ requestId: 'sem-1' });
  const id1 = first.ideas[0].id;
  // Same task with different wording -> updated in place, not a new card.
  genBase.proposals = [proposal({ title: '整理一份可复用的宿主升级验收模板', deliverable: '宿主升级验收清单模板', description: '把每次升级重复核对的验收项整理成可复用模板，减少重复劳动', topic: '宿主升级', topicAliases: ['升级验收'] })];
  const second = await life.generateIdeas({ requestId: 'sem-2', intent: '换个说法再给一次' });
  assert.equal(second.run.updated, 1);
  assert.equal(second.run.produced, 0);
  assert.equal(second.ideas[0].id, id1);
  assert.equal(second.ideas[0].proposalVersion, 2);

  // Same topic, genuinely different task -> new card, not deleted as duplicate.
  genBase.proposals = [proposal({ title: '核对升级回滚条件并列出风险清单', deliverable: '回滚风险清单', description: '逐项列出升级失败时的回滚判断条件和风险点，供升级前确认', topic: '宿主升级', topicAliases: ['升级验收'] })];
  const third = await life.generateIdeas({ requestId: 'sem-3', intent: '再给一个不同任务' });
  assert.equal(third.run.produced, 1);
  assert.notEqual(third.ideas[0].id, id1);

  // Topic-level rejection with aliases suppresses reworded topic variants.
  const rejected = await life.feedbackIdea(third.ideas[0].id, { action: 'not-interested', scope: 'topic' });
  assert.equal(rejected.preferences.rejectedTopics[0].aliases.includes('升级验收') || rejected.preferences.rejectedTopics[0].aliases.includes('宿主升级'), true);
  const aliasMatch = matchesTopicRejection(rejected.preferences.rejectedTopics[0], { topic: '宿主升级验收优化', topicKey: '宿主升级验收优化' });
  assert.equal(aliasMatch, true, 'topic alias/substring match suppresses variant');
  genBase.proposals = [proposal({ title: '优化宿主升级验收的步骤说明', deliverable: '升级验收步骤说明', description: '把升级验收的步骤改写成更清晰的说明文档', topic: '宿主升级验收优化' })];
  const suppressed = await life.generateIdeas({ requestId: 'sem-4', intent: '同主题变体' });
  assert.equal(suppressed.run.suppressed, 1);
  assert.equal(suppressed.run.produced, 0);
});

test('explicit delegation chat overrides inherited idea chat for delivery projection', async () => {
  const adapter = taskAdapter({ review: 'queued', reviewState: 'delivered', deliveredAt: '2026-12-27T20:00:00.000Z', deliveredMessageId: 'm-explicit' });
  const { life } = await makeLife({ ideas: null, adapter });
  const { idea } = await life.createIdea({ title: '跨会话派发测试', description: '原 Chat 与派发 Chat 不同', chatSessionId: 'chat-origin-A' });
  const bound = await life.ideaToWork(idea.id, { requestId: 'cross-chat-w1', chatSessionId: 'chat-target-B' });
  const synced = await life.syncWorkOutcome({ ideaId: idea.id, taskId: bound.work.taskId, requestId: 'cross-sync-1' });
  assert.equal(synced.idea.chatSessionId, 'chat-target-B');
  assert.equal(synced.idea.chatWriteback.sessionId, 'chat-target-B', 'delivery state follows the real Work link chat, not the inherited idea chat');
  assert.equal(synced.idea.chatWriteback.state, 'delivered');
  assert.equal(synced.idea.chatWriteback.deliveredMessageId, 'm-explicit');
});

// ---------------------------------------------------------------- round 8 second review wrap-up

test('server chat binding: autonomous idea/goal new dispatch requires verified same-owner companion Chat; frozen retry never rebinds; legacy no-chat has explicit no delivery', async () => {
  const CHAT_A = 'session-aaaa1111-0000-4000-8000-000000000001';
  const CHAT_B = 'session-bbbb2222-0000-4000-8000-000000000002';
  const CHAT_NON_COMPANION = 'session-cccc3333-0000-4000-8000-000000000003';
  const CHAT_OTHER_OWNER = 'session-dddd4444-0000-4000-8000-000000000004';
  const validator = (id) => {
    if (id === CHAT_A || id === CHAT_B) return { ok: true, sessionId: id };
    if (id === CHAT_NON_COMPANION) return { ok: false, reason: 'not-a-companion-chat-session' };
    if (id === CHAT_OTHER_OWNER) return { ok: false, reason: 'session-not-found-in-owner-scope' };
    return { ok: false, reason: 'session-not-found-in-owner-scope' };
  };
  let proposalsBatch = [proposal()];
  const gen = mockIdeaGenerator(() => ({ proposals: proposalsBatch }));
  const adapter = mockAdapter();
  const { life, store } = await makeLife({ ideas: gen, adapter, inspector: freeInspector, budget: 10, chatValidator: validator });
  await seedContext(store);
  await life.updateSchedule({ growthModelSelection: { provider: 'free-p', model: 'free-m' } });

  // --- autonomous idea: absent / invalid format / rejected (non-companion or other owner)
  const out = await life.generateIdeas({ requestId: 'cb-1' });
  const idea = out.ideas[0];
  await assert.rejects(() => life.ideaToWork(idea.id, { requestId: 'cb-w1' }), (e) => e.code === 'zy/chat-ref-required' && e.status === 409);
  await assert.rejects(() => life.ideaToWork(idea.id, { requestId: 'cb-w2', chatSessionId: 'bad id!' }), (e) => e.status === 400);
  await assert.rejects(() => life.ideaToWork(idea.id, { requestId: 'cb-w3', chatSessionId: CHAT_NON_COMPANION }), (e) => e.code === 'zy/chat-ref-rejected' && e.status === 409);
  await assert.rejects(() => life.ideaToWork(idea.id, { requestId: 'cb-w4', chatSessionId: CHAT_OTHER_OWNER }), (e) => e.code === 'zy/chat-ref-rejected' && e.status === 409);
  let doc = await store.read();
  assert.equal(doc.workLinks.length, 0, 'rejected/absent chat creates no assistant placeholder');
  assert.equal(adapter.calls.length, 0, 'no native Work call before chat binding is verified');
  assert.equal(doc.ideas.find((i) => i.id === idea.id).conversionState, 'idle', 'failed preflight does not lock the idea');

  // valid same-owner companion chat -> work created with real chat; replay never rebinds or duplicates
  const bound = await life.ideaToWork(idea.id, { requestId: 'cb-w5', chatSessionId: CHAT_A });
  assert.ok(bound.work.taskId);
  assert.equal(bound.work.chatSessionId, CHAT_A);
  assert.equal(bound.work.chatRequirement, 'verified-companion-chat');
  assert.equal(bound.work.chatDelivery, 'original-chat');
  assert.equal(adapter.calls[0].chatSessionId, CHAT_A);
  assert.equal(adapter.calls[0].requireChatSession, true);
  // S10: identical request replays reuse the same link; same requestId with a different
  // chat (or parameters) is rejected as an idempotency conflict instead of silently rebinding.
  const replay = await life.ideaToWork(idea.id, { requestId: 'cb-w5', chatSessionId: CHAT_A });
  assert.equal(replay.work.id, bound.work.id);
  assert.equal(replay.work.chatSessionId, CHAT_A, 'replay returns the same link and never rebinds chat');
  assert.equal(adapter.calls.length, 1);
  await assert.rejects(() => life.ideaToWork(idea.id, { requestId: 'cb-w5', chatSessionId: CHAT_B }), (e) => e.code === 'zy/idempotency-conflict' && e.status === 409);
  await assert.rejects(() => life.ideaToWork(idea.id, { requestId: 'cb-w5' }), (e) => e.code === 'zy/idempotency-conflict' && e.status === 409);
  assert.equal(adapter.calls.length, 1);

  // --- frozen link retry never rebinds chat: failed-retriable keeps original chat even if caller passes another
  const adapter2 = {
    calls: [], fail: true, tasks: new Map(),
    async createWork(args) {
      this.calls.push(args);
      if (this.fail) { this.fail = false; const err = new Error('native transient'); err.code = 'zy/work-unavailable'; throw err; }
      return { taskId: 'task-frozen', status: 'submitted', workSessionId: 'ws-frozen' };
    },
    async findWorkByRequest() { return null; },
    async getWork() { return { taskId: 'task-frozen', status: 'completed', summary: '完成' }; },
  };
  proposalsBatch = [proposal({ title: '冻结重试不重绑Chat的提案', deliverable: '只读结论二', evidenceRefs: [{ kind: 'goal', id: 'goal-0001' }], relatedGoalId: null })];
  const { life: life2, store: store2 } = await makeLife({ ideas: gen, adapter: adapter2, inspector: freeInspector, budget: 10, chatValidator: validator });
  await seedContext(store2);
  await life2.updateSchedule({ growthModelSelection: { provider: 'free-p', model: 'free-m' } });
  const out2 = await life2.generateIdeas({ requestId: 'cb-2' });
  const idea2 = out2.ideas[0];
  await assert.rejects(() => life2.ideaToWork(idea2.id, { requestId: 'cb-w6', chatSessionId: CHAT_A }), (e) => e.code === 'zy/work-unavailable');
  doc = await store2.read();
  let frozen = doc.workLinks.find((l) => l.refId === idea2.id);
  assert.equal(frozen.status, 'failed-retriable');
  assert.equal(frozen.chatSessionId, CHAT_A);
  const retried = await life2.ideaToWork(idea2.id, { requestId: 'cb-w7', chatSessionId: CHAT_B, retry: true });
  assert.equal(retried.work.id, frozen.id, 'retry reuses the frozen link');
  assert.equal(retried.work.chatSessionId, CHAT_A, 'frozen retry keeps the originally bound chat (never CHAT_B)');
  assert.equal(adapter2.calls.length, 2);
  assert.equal(adapter2.calls[1].chatSessionId, CHAT_A);
  doc = await store2.read();
  assert.equal(doc.workLinks.filter((l) => l.refId === idea2.id).length, 1);

  // --- idea-derived goal: new Goal→Work also requires verified chat; explicit invalid chat never falls back
  proposalsBatch = [proposal({
    title: '来源点子目标Chat绑定测试', description: '为宿主升级目标整理一份独立的风险检查要点，仅基于公开资料并标注待核实项。',
    deliverable: '风险检查要点', topic: '风险检查', category: '风险',
    evidenceRefs: [{ kind: 'goal', id: 'goal-0001' }], relatedGoalId: null,
  })];
  const out3 = await life.generateIdeas({ requestId: 'cb-3' });
  const idea3 = out3.ideas[0];
  assert.ok(idea3, 'third generated idea exists');
  const { goal } = await life.ideaToGoal(idea3.id, { requestId: 'cb-g1' });
  assert.equal(goal.chatSessionId, null);
  await assert.rejects(() => life.goalToWork(goal.id, { requestId: 'cb-gw1' }), (e) => e.code === 'zy/chat-ref-required');
  await assert.rejects(() => life.goalToWork(goal.id, { requestId: 'cb-gw2', chatSessionId: CHAT_OTHER_OWNER }), (e) => e.code === 'zy/chat-ref-rejected');
  const goalWork = await life.goalToWork(goal.id, { requestId: 'cb-gw3', chatSessionId: CHAT_B });
  assert.ok(goalWork.work.taskId);
  assert.equal(goalWork.work.chatSessionId, CHAT_B);
  assert.equal(goalWork.work.growthSnapshot.runId, out3.run.id, 'goal work still inherits the generating run snapshot');

  // manual goal with stored verified chat: explicit rejected chat -> 409, no silent fallback to stored chat
  const { goal: manualChatGoal } = await life.createGoal({ title: '手工带Chat目标', description: '明确输入非法不回落', chatSessionId: CHAT_A });
  assert.equal(manualChatGoal.chatSessionId, CHAT_A);
  await assert.rejects(() => life.goalToWork(manualChatGoal.id, { requestId: 'cb-mw1', chatSessionId: CHAT_OTHER_OWNER }), (e) => e.code === 'zy/chat-ref-rejected');
  doc = await store.read();
  assert.ok(!doc.workLinks.some((l) => l.refId === manualChatGoal.id), 'explicit invalid chat does not silently fall back to stored chat');

  // --- legacy manual idea without Chat keeps legacy path and explicitly records no report
  const { idea: legacy } = await life.createIdea({ title: '旧手工无Chat点子', description: '沿用旧路径，明确无原对话回报' });
  const legacyWork = await life.ideaToWork(legacy.id, { requestId: 'cb-lw1' });
  assert.ok(legacyWork.work.taskId);
  assert.equal(legacyWork.work.chatSessionId, null);
  assert.equal(legacyWork.work.chatDelivery, 'none');
  assert.equal(legacyWork.work.chatRequirement, 'legacy-optional');
  const synced = await life.syncWorkOutcome({ ideaId: legacy.id, taskId: legacyWork.work.taskId, requestId: 'cb-ls1' });
  assert.equal(synced.idea.result.status, 'completed');
  assert.equal(synced.idea.chatWriteback.state, 'none');
  assert.equal(synced.idea.chatWriteback.reason, 'no-original-chat');
});

test('native projection monotonic: stale terminals/summaries never overwrite; delivered/reviewState irreversible; newer native revision allows correction', async () => {
  const adapter = taskAdapter({
    status: 'completed', summary: '真实原生结果', review: 'waiting', reviewState: 'waiting',
    nativeRevision: 10, nativeUpdatedAt: '2026-12-28T02:00:10.000Z',
  });
  const { life } = await makeLife({ ideas: null, adapter });
  const { idea } = await life.createIdea({ title: '单调终态测试', description: '终态与投递不回退', chatSessionId: 'chat-mono-1' });
  const bound = await life.ideaToWork(idea.id, { requestId: 'mono-w1' });
  const taskId = bound.work.taskId;

  let s = await life.syncWorkOutcome({ ideaId: idea.id, taskId, requestId: 'mono-1' });
  assert.equal(s.idea.result.status, 'completed');
  assert.equal(s.idea.result.summary, '真实原生结果');
  assert.equal(s.idea.chatWriteback.reviewState, 'waiting');

  // stale older terminal cannot overwrite completed
  adapter.setWork({ status: 'failed', summary: '较旧的失败摘要', nativeRevision: 9, nativeUpdatedAt: '2026-12-28T02:00:09.000Z' });
  s = await life.syncWorkOutcome({ ideaId: idea.id, taskId, requestId: 'mono-2' });
  assert.equal(s.idea.result.status, 'completed', 'older terminal readback is ignored');
  assert.equal(s.idea.result.summary, '真实原生结果');

  // same/unknown revision conflicting terminal cannot overwrite either
  adapter.setWork({ status: 'cancelled', summary: '同版本冲突终态', nativeRevision: 10 });
  s = await life.syncWorkOutcome({ ideaId: idea.id, taskId, requestId: 'mono-3' });
  assert.equal(s.idea.result.status, 'completed');
  assert.equal(s.idea.result.summary, '真实原生结果');

  // stale summary for the same terminal status cannot overwrite a stored summary
  adapter.setWork({ status: 'completed', summary: '迟到的旧摘要', nativeRevision: 8, nativeUpdatedAt: '2026-12-28T02:00:08.000Z' });
  s = await life.syncWorkOutcome({ ideaId: idea.id, taskId, requestId: 'mono-4' });
  assert.equal(s.idea.result.summary, '真实原生结果');
  assert.equal(s.idea.result.status, 'completed');

  // delivered review sticks: later queued/waiting readbacks never regress review/reviewState
  adapter.setWork({ status: 'completed', summary: '真实原生结果', review: 'delivered', reviewState: 'delivered', deliveredAt: '2026-12-28T02:01:00.000Z', deliveredMessageId: 'm-1', nativeRevision: 10 });
  s = await life.syncWorkOutcome({ ideaId: idea.id, taskId, requestId: 'mono-5' });
  assert.equal(s.idea.chatWriteback.state, 'delivered');
  assert.equal(s.idea.chatWriteback.reviewState, 'delivered');
  assert.equal(s.idea.chatWriteback.deliveredMessageId, 'm-1');
  adapter.setWork({ review: 'queued', reviewState: 'queued', deliveredAt: null, deliveredMessageId: null, nativeRevision: 10 });
  s = await life.syncWorkOutcome({ ideaId: idea.id, taskId, requestId: 'mono-6' });
  assert.equal(s.idea.chatWriteback.state, 'delivered');
  assert.equal(s.idea.chatWriteback.reviewState, 'delivered', 'reviewState never shows waiting/queued after delivered');
  assert.equal(s.idea.chatWriteback.review, 'delivered');
  assert.equal(s.idea.chatWriteback.deliveredMessageId, 'm-1', 'delivery evidence retained');
  assert.equal(s.idea.result.reviewState, 'delivered');
  // stale queued readback with an older revision is also ignored
  adapter.setWork({ review: 'waiting', reviewState: 'waiting', deliveredAt: null, deliveredMessageId: null, nativeRevision: 7, nativeUpdatedAt: '2026-12-28T02:00:07.000Z' });
  s = await life.syncWorkOutcome({ ideaId: idea.id, taskId, requestId: 'mono-6b' });
  assert.equal(s.idea.chatWriteback.state, 'delivered');
  assert.equal(s.idea.chatWriteback.reviewState, 'delivered');

  // genuinely newer native revision permits a compliant terminal correction
  adapter.setWork({ status: 'failed', summary: '新版本复核为失败', review: 'delivered', reviewState: 'delivered', nativeRevision: 12, nativeUpdatedAt: '2026-12-28T02:05:00.000Z' });
  s = await life.syncWorkOutcome({ ideaId: idea.id, taskId, requestId: 'mono-7' });
  assert.equal(s.idea.result.status, 'failed');
  assert.equal(s.idea.result.summary, '新版本复核为失败');
  assert.equal(s.idea.chatWriteback.state, 'delivered');
});

test('research-only delegated work: capability catalog declares mode; inconsistent work+files/memory cards are downgraded and dispatch is blocked honestly', async () => {
  const { defaultIdeaCapabilities } = await import('../bridge/dsh-go-bridge/lib/zy-life/idea-engine.js');
  const { createMuseWorkAdapter } = await import('../bridge/dsh-go-bridge/lib/zy-life/work-adapter.js');
  const defaultCaps = defaultIdeaCapabilities({ webCtx: null, workAvailable: true });
  const workCap = defaultCaps.find((c) => c.id === 'work');
  assert.equal(workCap.mode, 'research-only');
  assert.equal(workCap.available, true);

  // Research-only validation: requiring files/memory with work is a gap -> feasibility downgraded.
  const memAvailableCaps = defaultCaps.map((c) => (c.id === 'memory' ? { id: 'memory', available: true } : c));
  const refs = new Map([
    ['feed-0001', { kind: 'feed', id: 'feed-0001', version: 1, observedAt: 'x' }],
    ['goal-0001', { kind: 'goal', id: 'goal-0001', version: 1, observedAt: 'x' }],
  ]);
  const checked = validateIdeaProposals([
    { ...proposal(), title: '用工作记忆整理升级结论', deliverable: '升级结论清单', requiredCapabilities: ['work', 'memory'], feasibility: 'ready' },
    { ...proposal(), title: '写文件导出升级清单', deliverable: '本地文件', requiredCapabilities: ['work', 'files'], feasibility: 'ready' },
    { ...proposal(), title: '只读研究升级要点', deliverable: '只读结论摘要', requiredCapabilities: [], feasibility: 'ready' },
  ], { allowedRefs: refs, capabilities: memAvailableCaps, maxItems: 3 });
  assert.equal(checked.accepted.length, 3);
  const byTitle = (t) => checked.accepted.find((p) => p.title === t);
  assert.equal(byTitle('用工作记忆整理升级结论').feasibility, 'needs-permission');
  assert.ok(byTitle('用工作记忆整理升级结论').capabilityGaps.some((g) => g.id === 'work' && g.reason === 'research-only-cannot-deliver-requested-capability'));
  assert.equal(byTitle('写文件导出升级清单').feasibility, 'needs-permission');
  assert.ok(byTitle('写文件导出升级清单').requiredCapabilities.includes('work'), 'work proposal always declares work capability');
  assert.ok(byTitle('写文件导出升级清单').capabilityGaps.some((g) => g.id === 'files'));
  assert.equal(byTitle('只读研究升级要点').feasibility, 'ready', 'pure read-only research stays ready (work capability auto-declared)');
  assert.ok(byTitle('只读研究升级要点').requiredCapabilities.includes('work'));

  // Service dispatch gate for a generated card that declares unsupported capabilities.
  const gatedAdapter = mockAdapter();
  gatedAdapter.unsupportedCapabilities = ['files', 'browser', 'memory'];
  gatedAdapter.workMode = 'research-only';
  const gen = mockIdeaGenerator({ proposals: [proposal({ title: '写文件导出升级清单', deliverable: '本地文件清单', requiredCapabilities: ['work', 'files'] })] });
  const { life, store } = await makeLife({ ideas: gen, adapter: gatedAdapter, inspector: freeInspector, budget: 10 });
  await seedContext(store);
  await life.updateSchedule({ growthModelSelection: { provider: 'free-p', model: 'free-m' } });
  const out = await life.generateIdeas({ requestId: 'rc-1' });
  const idea = out.ideas[0];
  assert.equal(idea.feasibility, 'needs-permission');
  assert.ok(idea.requiredCapabilities.includes('files'));
  await assert.rejects(() => life.ideaToWork(idea.id, { requestId: 'rc-w1', chatSessionId: 'chat-valid-rc' }), (e) => e.code === 'zy/work-capability-unavailable' && e.status === 409);
  const doc = await store.read();
  assert.equal(doc.workLinks.length, 0, 'capacity-blocked card never creates a placeholder');
  assert.equal(gatedAdapter.calls.length, 0);

  // Adapter-level defense + real readback revision fields.
  const museTaskRoutes = {
    handle: async (req, res, path, url) => {
      if (req.method === 'GET' && path.endsWith('/task-rev')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          task: {
            taskId: 'task-rev', status: 'completed', outcome: 'completed', detail: null,
            receipt: { summary: '原生摘要', seq: 41 }, updatedAt: '2026-12-28T02:10:00.000Z',
            work: { sessionId: 'ws-rev' },
            control: { mode: 'analysis', review: 'queued', reviewState: 'delivered', reviewId: 'rev-1', deliveredAt: '2026-12-28T02:11:00.000Z', deliveredMessageId: 'msg-9' },
            native: { endSeq: 42 },
          },
        }));
        return true;
      }
      return false;
    },
    index: { get: async () => null },
    research: async () => 'ok',
  };
  const webCtx = { get: (name) => (name === 'zyResearchBudget' ? { reserve: async () => true } : undefined) };
  const realAdapter = createMuseWorkAdapter({ webCtx, museTaskRoutes });
  assert.equal(realAdapter.workMode, 'research-only');
  assert.ok(realAdapter.unsupportedCapabilities.includes('files'));
  await assert.rejects(() => realAdapter.createWork({ kind: 'idea', refId: 'idea-x', title: '写文件', description: 'x', requiredCapabilities: ['work', 'files'] }), (e) => e.code === 'zy/work-capability-unavailable');
  await assert.rejects(() => realAdapter.createWork({ kind: 'idea', refId: 'idea-x', title: '无 Chat 自动项', description: 'x', requireChatSession: true }), (e) => e.code === 'zy/chat-ref-required');
  const read = await realAdapter.getWork('task-rev');
  assert.equal(read.nativeRevision, 42);
  assert.equal(read.nativeUpdatedAt, '2026-12-28T02:10:00.000Z');
  assert.equal(read.reviewState, 'delivered');
  assert.equal(read.deliveredMessageId, 'msg-9');
});

test('same requestId cannot cross Feed/Ideas in flight or overwrite durable replay', async () => {
  const ideas = mockIdeaGenerator({ proposals: [proposal()] });
  const feed = mockFeedGenerator();
  const {life, store} = await makeLife({ideas, feed});
  await seedContext(store);
  for (const kind of ['explore', 'generateIdeas']) {
    const other = kind === 'explore' ? 'generateIdeas' : 'explore';
    const args = {requestId:'joint-'+kind};
    const pending = life[kind](args);
    await assert.rejects(life[other](args), e => e.status === 409);
    const original = await pending;
    await assert.rejects(life[other](args), e => e.status === 409);
    const replay = await life[kind](args);
    assert.equal(replay.run.id, original.run.id);
  }
  assert.equal(feed.calls,1);
  assert.equal(ideas.calls,1);
  await life.emergencyStop();
  for(const op of ['explore','generateIdeas']){
    assert.equal((await life[op]({trigger:'schedule'})).skipped,'emergency-stopped');
  }
  assert.equal(feed.calls+ideas.calls,2);
});

test('one requestId stays bound to action, entity and canonical parameters across Ideas and Goals', async () => {
  const adapter = mockAdapter();
  const { life } = await makeLife({ ideas: null, adapter });

  const ci = await life.createIdea({ title: '同一请求编号', description: '描述甲', requestId: 'x-create-idea' });
  assert.equal((await life.createIdea({ title: '同一请求编号', description: '描述甲', requestId: 'x-create-idea' })).deduplicated, true);
  await assert.rejects(() => life.createIdea({ title: '同一请求编号', description: '描述换了', requestId: 'x-create-idea' }), (e) => e.status === 409);
  await assert.rejects(() => life.createGoal({ title: '串用目标', requestId: 'x-create-idea' }), (e) => e.status === 409);
  await assert.rejects(() => life.ideaToGoal(ci.idea.id, { requestId: 'x-create-idea' }), (e) => e.status === 409);

  const fb = await life.feedbackIdea(ci.idea.id, { action: 'more', requestId: 'x-feedback', reason: '有用' });
  assert.equal(fb.deduplicated, false);
  assert.equal((await life.feedbackIdea(ci.idea.id, { action: 'more', requestId: 'x-feedback', reason: '有用' })).deduplicated, true);
  await assert.rejects(() => life.feedbackIdea(ci.idea.id, { action: 'save', requestId: 'x-feedback', reason: '有用' }), (e) => e.status === 409);
  await assert.rejects(() => life.feedbackIdea(ci.idea.id, { action: 'more', requestId: 'x-feedback', reason: '换了理由' }), (e) => e.status === 409);

  const conv = await life.createIdea({ title: '转目标幂等', description: '描述', requestId: 'x-conv-idea' });
  const g1 = await life.ideaToGoal(conv.idea.id, { requestId: 'x-conv-goal', title: '目标丙' });
  assert.equal(g1.deduplicated, false);
  assert.equal((await life.ideaToGoal(conv.idea.id, { requestId: 'x-conv-goal', title: '目标丙' })).deduplicated, true);
  await assert.rejects(() => life.ideaToGoal(conv.idea.id, { requestId: 'x-conv-goal', title: '目标丁' }), (e) => e.status === 409);
  await assert.rejects(() => life.createIdea({ title: '目标丙', requestId: 'x-conv-goal' }), (e) => e.status === 409);

  const w1 = await life.createIdea({ title: '派工甲', description: '文件任务', requestId: 'x-work-idea' });
  const first = await life.ideaToWork(w1.idea.id, { requestId: 'x-to-work' });
  assert.ok(first.work.taskId);
  assert.equal((await life.ideaToWork(w1.idea.id, { requestId: 'x-to-work', retry: false })).work.id, first.work.id);
  await assert.rejects(() => life.ideaToWork(w1.idea.id, { requestId: 'x-to-work', confirmedTargets: ['https://example.org/a'] }), (e) => e.status === 409);
  await assert.rejects(() => life.ideaToGoal(w1.idea.id, { requestId: 'x-to-work' }), (e) => e.status === 409);
  const w2 = await life.createIdea({ title: '派工乙', description: '另一个文件任务', requestId: 'x-work-idea-2' });
  await assert.rejects(() => life.ideaToWork(w2.idea.id, { requestId: 'x-to-work' }), (e) => e.status === 409);

  const g = await life.createGoal({ title: '目标幂等', requestId: 'x-create-goal' });
  assert.equal((await life.createGoal({ title: '目标幂等', requestId: 'x-create-goal' })).deduplicated, true);
  await assert.rejects(() => life.createGoal({ title: '目标换内容', requestId: 'x-create-goal' }), (e) => e.status === 409);
  const ev = await life.addGoalEvidence(g.goal.id, { text: '证据甲', kind: 'owner', requestId: 'x-goal-ev' });
  assert.equal(ev.deduplicated, false);
  assert.equal((await life.addGoalEvidence(g.goal.id, { text: '证据甲', kind: 'owner', requestId: 'x-goal-ev' })).deduplicated, true);
  await assert.rejects(() => life.addGoalEvidence(g.goal.id, { text: '证据乙', kind: 'owner', requestId: 'x-goal-ev' }), (e) => e.status === 409);
  await assert.rejects(() => life.completeGoal(g.goal.id, { actor: 'owner', requestId: 'x-create-goal' }), (e) => e.status === 409);
  const done = await life.completeGoal(g.goal.id, { actor: 'owner', note: '完成', requestId: 'x-goal-done' });
  assert.equal(done.deduplicated, false);
  assert.equal((await life.completeGoal(g.goal.id, { actor: 'owner', note: '完成', requestId: 'x-goal-done' })).deduplicated, true);
  await assert.rejects(() => life.completeGoal(g.goal.id, { actor: 'owner', note: '换了', requestId: 'x-goal-done' }), (e) => e.status === 409);
 });

test('shared request ledger binds action, target and Work across restart without spending twice', async () => {
  const adapter = mockAdapter();
  const feed = mockFeedGenerator();
  const {life,store} = await makeLife({adapter,feed});
  const a = (await life.createIdea({title:'整理付款凭据',description:'按项目归类'})).idea.id;
  const b = (await life.createIdea({title:'整理会议纪要',description:'按日期归类'})).idea.id;
  const collision = promise => assert.rejects(promise,e=>e.status===409);
  const key = {requestId:'shared-1'};
  await life.feedbackIdea(a,{...key,action:'more'});
  await collision(life.feedbackIdea(a,{...key,action:'save'}));
  await collision(life.feedbackIdea(b,{...key,action:'more'}));
  await collision(life.createGoal({...key,title:'其他目标'}));
  await collision(life.ideaToWork(b,key));
  await collision(life.explore(key));
  assert.equal(feed.calls,0);
  assert.equal(adapter.calls.length,0);
  const convert = {requestId:'convert-1'};
  const goal = (await life.ideaToGoal(a,convert)).goal;
  await collision(life.ideaToGoal(b,convert));
  const evidence = {requestId:'evidence-1',text:'原件已核对'};
  await life.addGoalEvidence(goal.id,evidence);
  await collision(life.completeGoal(goal.id,evidence));
  const work = {requestId:'dispatch-1'};
  await life.ideaToWork(b,work);
  const original = (await store.read()).idem;
  const restarted = createZyLife({store:createZyStore({filePath:store.path}),workAdapter:adapter});
  await collision(restarted.goalToWork(goal.id,work));
  await restarted.ideaToWork(b,work);
  assert.equal(adapter.calls.length,1);
  assert.equal((await restarted.ideaToGoal(a,convert)).goal.id,goal.id);
  assert.deepEqual((await store.read()).idem,original);
});

test('racing creates cannot replace a ledger entry or mutate a second collection',async()=>{
  const {life,store}=await makeLife();
  const args={title:'项目记录',description:'记录进展',requestId:'shared-race'};
  const results=await Promise.allSettled([life.createGoal(args),life.createIdea(args)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(results.find(r=>r.status==='rejected').reason.status,409);
  const doc=await store.read();
  assert.equal(doc.goals.length+doc.ideas.length,1);
 });

test('optional persona growth shares existing scheduled model call and exact evidence only',async()=>{
 const entry={id:'synthetic-trace',version:'1234567890abcdef',category:'preference',text:'Synthetic preference',observedAt:'2026-12-28T02:00:00Z'};
 const proposal={type:'interest',proposal:'Synthetic astronomy interest',sourceId:entry.id,sourceVersion:entry.version};
 const calls=[];
 const engine=createIdeaEngine({personaGrowthEvidence:async()=>[entry],callModel:async({selection,system,input,state})=>{
  calls.push({system,input,selection});state.calls++;
  return JSON.stringify({proposals:[],personaGrowth:proposal});
 }});
 const base={modelSelection:{provider:'synthetic',model:'synthetic'},inputProbe:{memory:{available:false,memories:[],refs:[]}}};
 const scheduled=await engine({...base,trigger:'schedule'});
 assert.equal(scheduled.budgetUsed,1);assert.deepEqual(scheduled.personaGrowth,proposal);
 assert.equal(calls.length,1);assert.equal(calls[0].input.personaGrowthEvidence[0].id,entry.id);
 const manual=await engine({...base,trigger:'manual'});assert.equal(manual.personaGrowth,undefined);assert.equal(calls.length,2);
 assert.equal(calls[1].input.personaGrowthEvidence,undefined);
 const fake=createIdeaEngine({personaGrowthEvidence:async()=>[entry],callModel:async({state})=>{state.calls++;return JSON.stringify({proposals:[],personaGrowth:{...proposal,sourceVersion:'not-proven'}});}});
 assert.equal((await fake({...base,trigger:'schedule'})).personaGrowth,undefined);
 const commits=[],ideas=mockIdeaGenerator({personaGrowth:proposal});
 const {life,store,clock}=await makeLife({ideas,personaGrowthCommit:async p=>commits.push(p)});
 await seedContext(store);
 await life.updateSchedule({mode:'custom',custom:{intervalMinutes:60,maxRunsPerDay:10,maxItemsPerRun:3},timeWindow:{startHour:0,endHour:24},ideas:{enabled:true}});
 await store.mutate(doc=>{doc.schedule.nextRunAt=new Date(Date.parse('2026-12-28T01:30:00.000Z')).toISOString();});
 const result=await life.tick({nowMs:clock.t});
 assert.equal(result.run.result,'ok');assert.equal(ideas.calls,1);assert.deepEqual(commits,[proposal]);
 assert.equal((await life.getSchedule()).runsToday.modelUnits,1);
});
