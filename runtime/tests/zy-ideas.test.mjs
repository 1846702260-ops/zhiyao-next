import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createZyStore } from '../bridge/dsh-go-bridge/lib/zy-life/store.js';
import { createZyLife, ROOT } from '../bridge/dsh-go-bridge/lib/zy-life/service.js';
import { createZyLifeRoutes } from '../bridge/dsh-go-bridge/lib/zy-life/routes.js';
import { opportunityKeyOf, buildIdeaSignalFingerprint, validateIdeaProposals } from '../bridge/dsh-go-bridge/lib/zy-life/idea-engine.js';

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

async function makeLife({ ideas, feed = null, adapter = null, inspector = null, budget = 20, nowRef = null, caps = CAPS } = {}) {
  const dir = tmp();
  const store = createZyStore({ filePath: join(dir, 'state.json') });
  const clock = nowRef ?? { t: Date.parse('2026-12-28T02:00:00.000Z') };
  const life = createZyLife({
    store, now: () => clock.t, generator: feed, ideaGenerator: ideas, ideaCapabilities: caps,
    workAdapter: adapter, modelInspector: inspector,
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
  assert.equal(ideaGen.calls, 1);
  assert.equal(feedGen.calls, 1);
  const ledgerAfter = (await sched.getSchedule()).runsToday;
  assert.equal(ledgerAfter.modelUnits, 1 + 2, 'feed(2 units) + ideas(1 unit) share one ledger');

  // same signal, within cooldown -> skip with zero model calls.
  await store.mutate((doc) => { doc.schedule.nextRunAt = new Date(Date.parse('2026-12-28T01:30:00.000Z')).toISOString(); });
  const t2 = await sched.tick({ nowMs: clock.t + 60e3 });
  assert.equal(t2.ran, false);
  assert.equal(t2.reason, 'no-new-signal');
  assert.equal(ideaGen.calls, 1);

  // after cooldown, unchanged signal may run again; new signal also re-runs.
  clock.t += 7 * 3600e3;
  await store.mutate((doc) => { doc.schedule.nextRunAt = new Date(Date.parse('2026-12-28T01:30:00.000Z')).toISOString(); });
  const t3 = await sched.tick({ nowMs: clock.t });
  assert.equal(t3.ran, true);
  assert.equal(ideaGen.calls, 2);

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
  const work = await life.ideaToWork(idea.id, { requestId: 'gs-w1' });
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
  await assert.rejects(() => life.ideaToWork(idea2.id, { requestId: 'gs-w2' }), (e) => e.code === 'zy/work-model-revoked');
  assert.equal(adapter.calls.length, 1, 'no native Work call on revoked snapshot');

  // generated idea with no generation run/snapshot never falls back to host default
  await life.updateSchedule({ growthModelSelection: { provider: 'free-p', model: 'free-m' } });
  await store.mutate((d) => {
    d.ideas.unshift({
      id: 'idea-orphan', title: '没有生成快照的自动点子', description: '应由预检阻止', source: { kind: 'assistant' },
      status: 'open', proposalVersion: 1, opportunityKey: 'k-orphan', conversionState: 'idle', convertedTo: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
  });
  await assert.rejects(() => life.ideaToWork('idea-orphan', { requestId: 'gs-w3' }), (e) => e.code === 'zy/work-model-unavailable');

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
  await assert.rejects(() => life2.ideaToWork(out3.ideas[0].id, { requestId: 'gs-w4' }), (e) => e.code === 'zy/work-model-cost-changed');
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

  const outcome = await call('POST', `${ROOT}/ideas/${ideaId}/work-outcome`, {
    taskId: toWork.body.work.taskId, requestId: 'r-ow-1',
    outcome: { status: 'completed', summary: '已交付检查表', review: 'queued' },
  });
  assert.equal(outcome.status, 200);
  assert.equal(outcome.body.idea.result.status, 'completed');
  assert.equal(outcome.body.idea.chatWriteback.state, 'pending');

  const list = await call('GET', `${ROOT}/ideas?source=assistant`);
  assert.equal(list.status, 200);
  assert.equal(list.body.items.length, 1);
  const prefs = await call('GET', `${ROOT}/ideas/preferences`);
  assert.equal(prefs.status, 200);
  assert.equal(prefs.body.preferences.moreLike.length, 1);
});
