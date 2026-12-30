import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createZyStore, defaultStorePath, ownerKeyOf } from '../bridge/dsh-go-bridge/lib/zy-life/store.js';
import { createZyLife, ROOT, CONTRACT } from '../bridge/dsh-go-bridge/lib/zy-life/service.js';
import { createZyLifeRoutes } from '../bridge/dsh-go-bridge/lib/zy-life/routes.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'zy-life-'));

function mockGenerator(overrides = {}) {
  let calls = 0;
  const gen = async ({ instruction, maxItems }) => {
    calls += 1;
    return {
      budgetUsed: 0,
      items: [
        {
          title: 'DeepSeek 发布新一代开源模型',
          summary: '官方博客公布新模型权重与许可，配套推理代码已开放。',
          whyCreated: '与主人关注的开源社区 AI 动向直接相关，且为官方一手来源。',
          source: { url: 'https://example.org/news/deepseek', title: 'Example News' },
          verification: 'verified',
          evidence: [{ ref: 'https://example.org/news/deepseek', quote: '官方公布新模型权重' }],
          actionSuggestion: { label: '立即开始', kind: 'start' },
          valueScore: 0.9,
          ...overrides,
        },
        {
          title: '阳江今日天气',
          summary: '本地气象台发布今日多云转晴，气温 18 到 24 度。',
          whyCreated: '属于主人关注的阳江本地新闻，来源为气象台。',
          source: { url: 'https://example.org/weather/yangjiang', title: '阳江气象' },
          verification: 'verified',
          evidence: [{ ref: 'https://example.org/weather/yangjiang' }],
          actionSuggestion: { label: '讨论', kind: 'discuss' },
          valueScore: 0.7,
        },
        { title: '无来源传闻', summary: '这条没有来源证据，应当被丢弃。', whyCreated: '测试无效候选。', source: { url: '' }, evidence: [] },
        { title: '低价值内容', summary: '低价值候选，应当被过滤掉。', whyCreated: '测试低价值过滤。', source: { url: 'https://example.org/low' }, evidence: [{ ref: 'https://example.org/low' }], valueScore: 0.05 },
      ].slice(0, maxItems ?? 10),
      ...gen.extra,
    };
  };
  gen.extra = {};
  gen.calls = () => calls;
  return gen;
}

function mockWorkAdapter() {
  let n = 0;
  const tasks = new Map();
  return {
    tasks,
    async createWork({ kind, refId, title }) {
      n += 1;
      const taskId = `task-${n}`;
      tasks.set(taskId, { taskId, kind, refId, title, status: 'submitted' });
      return { taskId, status: 'submitted' };
    },
    async getWork(taskId) {
      const t = tasks.get(taskId);
      if (!t) throw new Error('task not found');
      return {
        taskId, status: t.status ?? 'running', summary: t.summary ?? '',
        nativeRevision: t.nativeRevision ?? null, nativeUpdatedAt: t.nativeUpdatedAt ?? null,
        reviewState: t.reviewState ?? null,
      };
    },
  };
}

async function fundManual(life, units = 60) {
  await life.updateSchedule({ budget: { maxModelUnitsPerDay: units } });
}

test('store: owner paths stay isolated and atomic persistence survives a new instance', async () => {
  const dir = tmp();
  const storeOwnerA = createZyStore({ home: dir, owner: 'owner:alice' });
  const storeOwnerB = createZyStore({ home: dir, owner: 'owner:bob' });
  assert.notEqual(storeOwnerA.path, storeOwnerB.path);
  await storeOwnerA.mutate((doc) => { doc.ideas.push({ id: 'idea-x' }); });
  const bDoc = await storeOwnerB.read();
  assert.equal(bDoc.ideas.length, 0, 'owner B must not see owner A data');
  // Simulated restart: fresh store instance on the same path.
  const restarted = createZyStore({ home: dir, owner: 'owner:alice' });
  const doc = await restarted.read();
  assert.equal(doc.ideas[0].id, 'idea-x');
  assert.equal(doc.v, 1);
  assert.ok(defaultStorePath({ home: dir, owner: 'owner:alice' }).includes(ownerKeyOf('owner:alice')));
  // File is mode 0600
  const disk = JSON.parse(readFileSync(storeOwnerA.path, 'utf8'));
  assert.equal(disk.ideas[0].id, 'idea-x');
});

test('feed instruction: versioned, conflict-checked, never rewrites history items', async () => {
  const dir = tmp();
  const store = createZyStore({ home: dir, owner: 'owner' });
  const life = createZyLife({ store, generator: mockGenerator() });
  await fundManual(life);
  const first = await life.setFeedInstruction({ text: '关注开源 AI 动向，简洁直接' });
  assert.equal(first.version, 1);
  const explored = await life.explore({ requestId: 'req-explore-1' });
  assert.equal(explored.items.length, 2);
  const second = await life.setFeedInstruction({ text: '关注阳江新闻', expectedVersion: 1 });
  assert.equal(second.version, 2);
  await assert.rejects(() => life.setFeedInstruction({ text: 'x', expectedVersion: 1 }), (e) => e.code === 'zy/conflict');
  const items = await life.listFeedItems();
  // history item keeps original whyCreated; instruction change does not rewrite it
  assert.equal(items.items[0].whyCreated, '属于主人关注的阳江本地新闻，来源为气象台。');
});

test('explore: validates candidates (source + evidence + whyCreated), filters low-value, dedupes across runs, honors idempotency', async () => {
  const dir = tmp();
  const store = createZyStore({ home: dir, owner: 'owner' });
  const gen = mockGenerator();
  const life = createZyLife({ store, generator: gen });
  await fundManual(life);
  const run1 = await life.explore({ requestId: 'explore-a' });
  assert.equal(run1.run.result, 'ok');
  assert.equal(run1.items.length, 2, 'only candidates with source, evidence and whyCreated survive');
  assert.equal(run1.run.invalid, 2);
  assert.equal(gen.calls(), 1);
  // same requestId -> no new generator call, same run, no duplicate items
  assert.equal((await life.lookupExplore('explore-a')).run.id,run1.run.id);
  assert.equal((await life.lookupExplore('explore-a')).state,'done');
  assert.equal((await life.lookupExplore('missing')).state,'absent');
  const run1Again = await life.explore({ requestId: 'explore-a' });
  assert.equal(run1Again.deduplicated, true);
  assert.equal(run1Again.run.id, run1.run.id);
  assert.equal(gen.calls(), 1);
  // second run with fresh requestId: all candidates duplicate
  const run2 = await life.explore({ requestId: 'explore-b' });
  assert.equal(run2.items.length, 0);
  assert.equal(run2.run.duplicates, 2);
  const all = await life.listFeedItems();
  assert.equal(all.items.length, 2);
  // every persisted item has source url, evidence, whyCreated and stable id
  for (const item of all.items) {
    assert.match(item.id, /^feed-\d{4}$/);
    assert.match(item.source.url, /^https:\/\//);
    assert.ok(item.evidence.length > 0);
    assert.ok(item.whyCreated.length > 0);
    assert.ok(item.createdAt);
  }
});

test('feed feedback: read/like/dislike toggle and discuss carries chat context', async () => {
  const dir = tmp();
  const store = createZyStore({ home: dir, owner: 'owner' });
  const life = createZyLife({ store, generator: mockGenerator() });
  await fundManual(life);
  const { items } = await life.explore({ requestId: 'fb' });
  const id = items[0].id;
  let item = await life.feedbackFeedItem(id, 'like');
  assert.equal(item.status.feedback, 'like');
  assert.equal(item.status.read, true);
  item = await life.feedbackFeedItem(id, 'like');
  assert.equal(item.status.feedback, null, 'second like toggles off');
  item = await life.feedbackFeedItem(id, 'dislike');
  assert.equal(item.status.feedback, 'dislike');
  item = await life.feedbackFeedItem(id, 'discuss');
  assert.equal(item.discuss.contextRef.kind, 'feed_item');
  assert.equal(item.discuss.contextRef.id, id);
  assert.match(item.discuss.contextRef.url, /^https:\/\//);
  assert.ok(item.discuss.contextRef.verification);
  assert.equal(item.discuss.post.title.includes('DeepSeek'), true);
  assert.ok(Array.isArray(item.discuss.evidence) && item.discuss.evidence.length > 0);
  assert.equal(item.status.discussed, true);
  await assert.rejects(() => life.feedbackFeedItem(id, 'nope'), (e) => e.code === 'zy/invalid-request');
});

test('full loop: feed → idea → goal → Work → outcome review → goal progress & feed feedback; survives restart', async () => {
  const dir = tmp();
  const store = createZyStore({ home: dir, owner: 'owner' });
  const adapter = mockWorkAdapter();
  const life = createZyLife({ store, generator: mockGenerator(), workAdapter: adapter });
  await fundManual(life);
  const { items } = await life.explore({ requestId: 'loop-1' });
  const feedItem = items.find((i) => i.title.includes('DeepSeek'));
  // feed -> idea
  const { idea } = await life.feedItemToIdea(feedItem.id, { requestId: 'loop-idea' });
  assert.equal(idea.status, 'open');
  assert.equal(idea.relatedFeedId, feedItem.id);
  const again = await life.feedItemToIdea(feedItem.id, { requestId: 'loop-idea-2' });
  assert.equal(again.deduplicated, true);
  assert.equal(again.idea.id, idea.id);
  // idea adopt / park
  const parked = await life.updateIdea(idea.id, { status: 'parked' });
  assert.equal(parked.status, 'parked');
  const adopted = await life.updateIdea(idea.id, { status: 'adopted', discussed: true });
  assert.equal(adopted.status, 'adopted');
  assert.equal(adopted.discussed, true);
  // idea -> goal
  const { goal } = await life.ideaToGoal(idea.id, { requestId: 'loop-goal' });
  assert.equal(goal.phase, 'active');
  assert.equal(goal.source.kind, 'idea');
  assert.equal(goal.source.feedItemId, feedItem.id);
  const ideaAfter = await life.getIdea(idea.id);
  assert.equal(ideaAfter.status, 'converted');
  assert.equal(ideaAfter.convertedTo.kind, 'goal');
  const feedAfterConvert = await life.getFeedItem(feedItem.id);
  assert.deepEqual(feedAfterConvert.linkedGoalIds, [goal.id]);
  // goal -> Work (EC0.13 adapter)
  const { work } = await life.goalToWork(goal.id, { requestId: 'loop-work' });
  assert.match(work.taskId, /^task-\d+$/);
  const goalInProgress = await life.getGoal(goal.id);
  assert.equal(goalInProgress.stage, 'in_progress');
  assert.equal(goalInProgress.works.length, 1);
  // duplicate Work submission is idempotent
  const workAgain = await life.goalToWork(goal.id, { requestId: 'loop-work-2' });
  assert.equal(workAgain.deduplicated, true);
  assert.equal(workAgain.work.taskId, work.taskId);
  assert.equal(adapter.tasks.size, 1);
  // External outcome writes are rejected; the ONLY trusted path is native adapter readback.
  await assert.rejects(() => life.recordWorkOutcome({ goalId: goal.id, taskId: work.taskId, outcome: { status: 'completed', summary: '伪造结果' } }),
    (e) => e.code === 'zy/owner-note-only');
  const taskRow = adapter.tasks.get(work.taskId);
  taskRow.status = 'completed'; taskRow.summary = '已交付模型评测脚本'; taskRow.nativeRevision = 7; taskRow.nativeUpdatedAt = '2026-12-28T01:00:00.000Z'; taskRow.reviewState = 'delivered';
  const outcome = await life.syncWorkOutcome({ goalId: goal.id, taskId: work.taskId, requestId: 'loop-outcome' });
  assert.equal(outcome.goal.stage, 'review');
  assert.equal(outcome.goal.phase, 'active', 'native outcome does not auto-complete the goal without autonomy acceptance policy');
  assert.equal(outcome.goal.evidence.length, 1);
  assert.equal(outcome.goal.evidence[0].kind, 'work');
  assert.equal(outcome.goal.evidence[0].provenance.verifiedBy, 'native-adapter');
  assert.equal(outcome.goal.evidence[0].provenance.nativeRevision, 7);
  assert.equal(outcome.goal.progress.evidenceCount, 1);
  const feedItemAfter = await life.getFeedItem(feedItem.id);
  assert.ok(feedItemAfter.linkedTaskIds.includes(work.taskId));
  assert.equal(feedItemAfter.updates[0].kind, 'work-outcome');
  // External actor=auto is rejected; the owner completes manually (distinct from native verification).
  await assert.rejects(() => life.completeGoal(goal.id, { actor: 'auto', requestId: 'loop-done' }), (e) => e.code === 'zy/auto-complete-internal-only');
  const done = await life.completeGoal(goal.id, { actor: 'owner', requestId: 'loop-done' });
  assert.equal(done.goal.phase, 'completed');
  assert.equal(done.goal.stage, 'done');
  assert.equal(done.goal.completedBy, 'owner');
  assert.equal(done.goal.completion.mode, 'owner-manual');

  // Simulated restart: new store + service over the same directory.
  const store2 = createZyStore({ home: dir, owner: 'owner' });
  const life2 = createZyLife({ store: store2 });
  const restarted = await life2.getGoal(goal.id);
  assert.equal(restarted.phase, 'completed');
  assert.equal(restarted.evidence.length, 1);
  const restartedIdea = await life2.getIdea(idea.id);
  assert.equal(restartedIdea.convertedTo.kind, 'goal');
  const restartedItem = await life2.getFeedItem(feedItem.id);
  assert.equal(restartedItem.updates.length, 1);
  // list pagination
  const page1 = await life2.listFeedItems({ limit: 1 });
  assert.equal(page1.items.length, 1);
  assert.ok(page1.nextCursor);
  const page2 = await life2.listFeedItems({ limit: 1, cursor: page1.nextCursor });
  assert.equal(page2.items.length, 1);
  assert.notEqual(page2.items[0].id, page1.items[0].id);
  assert.equal(page2.nextCursor, null);
});

test('goals: evidence required for auto-complete, important goals need owner confirmation, pause/resume', async () => {
  const dir = tmp();
  const store = createZyStore({ home: dir, owner: 'owner' });
  const life = createZyLife({ store, generator: mockGenerator() });
  const { goal } = await life.createGoal({ title: '整理年度阅读清单', nextStep: '列出十本书' });
  await assert.rejects(() => life.completeGoal(goal.id, { actor: 'auto' }), (e) => e.code === 'zy/auto-complete-internal-only');
  await assert.rejects(() => life.addGoalEvidence(goal.id, { text: '   ' }), (e) => e.code === 'zy/invalid-request');
  await assert.rejects(() => life.addGoalEvidence(goal.id, { text: '伪造系统证据', kind: 'work', source: { kind: 'native-work' } }), (e) => e.code === 'zy/owner-note-only');
  const ev = await life.addGoalEvidence(goal.id, { text: '已整理 5 本', requestId: 'ev-1' });
  assert.equal(ev.goal.evidence.length, 1);
  assert.equal(ev.evidence.kind, 'owner');
  assert.equal(ev.evidence.provenance.verifiedBy, 'owner');
  const dup = await life.addGoalEvidence(goal.id, { text: '已整理 5 本', requestId: 'ev-1' });
  assert.equal(dup.deduplicated, true);
  assert.equal(dup.goal.evidence.length, 1);
  assert.equal((await life.pauseGoal(goal.id)).phase, 'paused');
  assert.equal((await life.resumeGoal(goal.id)).phase, 'active');
  const auto = await life.completeGoal(goal.id, { actor: 'owner' });
  assert.equal(auto.goal.phase, 'completed');
  assert.equal(auto.goal.completion.mode, 'owner-manual');

  const important = await life.createGoal({ title: '换工作', important: true });
  await life.addGoalEvidence(important.goal.id, { text: '已投递 2 家' });
  await assert.rejects(() => life.completeGoal(important.goal.id, { actor: 'auto' }), (e) => e.code === 'zy/auto-complete-internal-only');
  const ownerDone = await life.completeGoal(important.goal.id, { actor: 'owner', note: '主人确认完成' });
  assert.equal(ownerDone.goal.phase, 'completed');
  assert.equal(ownerDone.goal.completedBy, 'owner');
  // idempotent createGoal with same requestId
  const c1 = await life.createGoal({ title: '目标幂等', requestId: 'goal-idem' });
  const c2 = await life.createGoal({ title: '目标幂等', requestId: 'goal-idem' });
  assert.equal(c2.deduplicated, true);
  assert.equal(c2.goal.id, c1.goal.id);
  // Work unavailable without adapter
  const bare = createZyLife({ store: createZyStore({ home: tmp(), owner: 'owner2' }) });
  const bareGoal = await bare.createGoal({ title: '无适配' });
  await assert.rejects(() => bare.goalToWork(bareGoal.goal.id), (e) => e.code === 'zy/unsupported');
});

test('schedule: modes, budget, time window, foreground priority, emergency stop, paid model gate, restart without backlog', async () => {
  const dir = tmp();
  const store = createZyStore({ home: dir, owner: 'owner' });
  const gen = mockGenerator();
  let busy = false;
  // 2026-12-25 10:00 CST = 02:00 UTC
  let clock = Date.parse('2026-12-25T02:00:00.000Z');
  const life = createZyLife({ store, generator: gen, isForegroundBusy: () => busy, now: () => clock });

  const initial = await life.getSchedule();
  assert.equal(initial.mode, 'off');
  assert.equal(initial.approvals.paidModel, false);

  // invalid values rejected
  await assert.rejects(() => life.updateSchedule({ mode: 'turbo' }), (e) => e.code === 'zy/invalid-request');
  await assert.rejects(() => life.updateSchedule({ timeWindow: { startHour: 22, endHour: 22 } }), (e) => e.code === 'zy/invalid-request');

  // custom mode
  const custom = await life.updateSchedule({
    mode: 'custom',
    custom: { intervalMinutes: 60, maxRunsPerDay: 2, maxItemsPerRun: 2 },
    budget: { maxRunsPerDay: 2, maxItemsPerRun: 2, maxModelUnitsPerDay: 12 },
    timeWindow: { startHour: 8, endHour: 23 },
  });
  assert.equal(custom.enabled, true);
  assert.equal(custom.nextRunAt, '2026-12-25T03:00:00.000Z');

  // not due yet
  let tick = await life.tick();
  assert.equal(tick.ran, false);
  assert.equal(tick.reason, 'not-due');

  // foreground busy -> skipped without consuming budget
  clock = Date.parse('2026-12-25T03:00:00.000Z');
  busy = true;
  tick = await life.tick();
  assert.equal(tick.ran, false);
  assert.equal(tick.reason, 'foreground-busy');
  assert.equal(gen.calls(), 0);
  busy = false;

  // now due -> runs, produces at most 2 items
  clock = Date.parse('2026-12-25T03:06:00.000Z');
  tick = await life.tick();
  assert.equal(tick.ran, true);
  assert.equal(tick.items.length, 2);
  assert.equal(tick.run.trigger, 'schedule');
  assert.equal(tick.schedule.runsToday.count, 1);
  assert.ok(Date.parse(tick.schedule.nextRunAt) > clock);

  // second run same day allowed (maxRunsPerDay=2)
  clock = Date.parse(tick.schedule.nextRunAt) + 1000;
  // ensure inside window: 04:06 CST ok
  tick = await life.tick();
  assert.equal(tick.ran, true);
  assert.equal(tick.schedule.runsToday.count, 2);
  // third run same day blocked by daily budget
  clock = Date.parse(tick.schedule.nextRunAt) + 1000;
  tick = await life.tick();
  assert.equal(tick.ran, false);
  assert.equal(tick.reason, 'daily-budget');

  // emergency stop blocks everything until resumed by owner
  const stopped = await life.emergencyStop('主人急停');
  assert.equal(stopped.emergencyStopped, true);
  tick = await life.tick();
  assert.equal(tick.reason, 'emergency-stopped');
  await assert.rejects(() => life.updateSchedule({ mode: 'balanced' }), (e) => e.code === 'zy/conflict');
  const resumed = await life.clearEmergencyStop();
  assert.equal(resumed.emergencyStopped, false);

  // restart simulation: missed slot runs at most once and next is in the future (no backlog)
  const store2 = createZyStore({ home: dir, owner: 'owner' });
  let clock2 = Date.parse('2026-12-26T10:00:00.000Z'); // next day, long past due
  const life2 = createZyLife({ store: store2, generator: gen, now: () => clock2 });
  const tick1 = await life2.tick();
  assert.equal(tick1.ran, true);
  assert.ok(Date.parse(tick1.schedule.nextRunAt) > clock2, 'next run is strictly in the future after catch-up');
  const tick2 = await life2.tick();
  assert.equal(tick2.ran, false);
  assert.equal(tick2.reason, 'not-due');

  // outside-window: set nextRunAt to 23:30 CST then tick at 23:40 CST -> pushed to next window start
  await life2.updateSchedule({ mode: 'custom', custom: { intervalMinutes: 60, maxRunsPerDay: 24, maxItemsPerRun: 2 }, budget: { maxRunsPerDay: 24 } });
  await life2.emergencyStop();
  await life2.clearEmergencyStop();
  const docStore = createZyStore({ home: dir, owner: 'owner' });
  await docStore.mutate((d) => { d.schedule.nextRunAt = '2026-12-26T15:20:00.000Z'; }); // 23:20 CST
  clock2 = Date.parse('2026-12-26T15:40:00.000Z'); // 23:40 CST
  const outTick = await life2.tick();
  assert.equal(outTick.ran, false);
  assert.equal(outTick.reason, 'outside-window');
  assert.equal(outTick.schedule.nextRunAt, '2026-12-27T00:00:00.000Z'); // 08:00 CST next day
});

test('schedule: paid model calls are never made without explicit owner approval', async () => {
  const dir = tmp();
  const store = createZyStore({ home: dir, owner: 'owner' });
  let called = 0;
  const paidGen = async () => { called += 1; return { items: [] }; };
  paidGen.requiresPaidModel = true;
  let clock = Date.parse('2026-12-25T02:00:00.000Z');
  const life = createZyLife({ store, generator: paidGen, now: () => clock });
  await life.updateSchedule({ mode: 'balanced' });
  clock = Date.parse((await life.getSchedule()).nextRunAt) + 1000;
  // make sure within window (08:00-23:00 CST): nextRunAt 05:00 CST -> fine
  const tick = await life.tick();
  assert.equal(tick.ran, false);
  assert.equal(tick.reason, 'paid-model-not-approved');
  assert.equal(called, 0, 'paid generator must not be invoked without approval');
  const runs = await life.listRuns();
  assert.equal(runs.items[0].result, 'skipped');
  assert.equal(runs.items[0].reason, 'paid-model-not-approved');
  // explicit approval by owner switches behavior; explicit model budget unit is set
  await life.updateSchedule({ budget: { maxModelUnitsPerDay: 10 }, approvals: { paidModel: true } });
  clock = Date.parse((await life.getSchedule()).nextRunAt) + 1000;
  const tick2 = await life.tick();
  assert.equal(called, 1);
  assert.equal(tick2.ran, true);
});

test('budget overrun from generator rejects the whole batch (no items persisted)', async () => {
  const dir = tmp();
  const store = createZyStore({ home: dir, owner: 'owner' });
  const gen = mockGenerator();
  gen.extra = {}; // redefined below
  const overGen = async () => ({ budgetUsed: 999, items: [{ title: '超预算', summary: '不应被保存的候选内容', whyCreated: '测试预算', source: { url: 'https://example.org/x' }, evidence: [{ ref: 'https://example.org/x' }], valueScore: 1 }] });
  const life = createZyLife({ store, generator: overGen });
  await fundManual(life);
  await life.updateSchedule({ mode: 'custom', custom: { intervalMinutes: 60 }, budget: { maxModelUnitsPerDay: 10 } });
  const res = await life.explore({ requestId: 'over', budgetUnits: 10 });
  assert.equal(res.run.result, 'rejected-budget');
  assert.equal(res.items.length, 0);
  const items = await life.listFeedItems();
  assert.equal(items.items.length, 0);
});

test('HTTP routes: catalog, JSON checks, methods, idempotency and error envelope', async () => {
  const dir = tmp();
  const store = createZyStore({ home: dir, owner: 'owner' });
  const service = createZyLife({ store, generator: mockGenerator(), workAdapter: mockWorkAdapter() });
  await fundManual(service);
  const routes = createZyLifeRoutes({ get: () => undefined }, { send, readBody, service, tickIntervalMs: 0 });

  async function call(method, path, body, headers = {}) {
    const payload = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
    const req = {
      method,
      url: path,
      headers: { ...(payload === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      resume() {},
      [Symbol.asyncIterator]: undefined,
    };
    // readBody consumes via events; our fake exposes the payload through a side channel.
    req.__payload = payload;
    const res = { status: 0, headers: {}, body: undefined, setHeader(k, v) { this.headers[k] = v; }, writeHead(s) { this.status = s; }, end(t) { this.body = t; } };
    const url = new URL(path, 'http://x.invalid');
    await routes.handle(req, res, url.pathname, url);
    return { status: res.status, body: res.body ? JSON.parse(res.body) : undefined };
  }
  // fake readBody injected by overriding module? Instead pass custom deps:
  // (createZyLifeRoutes captures readBody at construction, so build a dedicated instance)
  const routes2 = createZyLifeRoutes({ get: () => undefined }, {
    send,
    readBody: async (req) => Buffer.from(req.__payload ?? ''),
    service,
    tickIntervalMs: 0,
  });
  const call2 = async (method, path, body, headers = {}) => {
    const payload = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
    const req = { method, headers: { ...(payload === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, resume() {}, __payload: payload };
    const res = { status: 0, headers: {}, body: undefined, setHeader(k, v) { this.headers[k] = v; }, writeHead(s) { this.status = s; }, end(t) { this.body = t; } };
    const url = new URL(path, 'http://x.invalid');
    const handled = await routes2.handle(req, res, url.pathname, url);
    return { status: res.status, handled, body: res.body ? JSON.parse(res.body) : undefined };
  };

  const catalog = await call2('GET', `${ROOT}/catalog`);
  assert.equal(catalog.status, 200);
  assert.equal(catalog.body.contract, CONTRACT);
  assert.ok(catalog.body.capabilities.includes('goals'));

  const wrongMethod = await call2('POST', `${ROOT}/catalog`, {});
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.body.error.code, 'zy/method-not-allowed');

  // non-JSON content type rejected on mutating route
  const badCt = await routes2.handle(
    { method: 'POST', headers: { 'content-type': 'text/plain' }, resume() {} },
    { status: 0, headers: {}, setHeader() {}, writeHead(s) { this.status = s; }, end(t) { this.body = t; } },
    `${ROOT}/feed/explore`, new URL(`http://x${ROOT}/feed/explore`),
  );
  assert.equal(badCt, true);

  const explored = await call2('POST', `${ROOT}/feed/explore`, { requestId: 'http-1' }, { 'idempotency-key': 'http-1' });
  assert.equal(explored.status, 201);
  assert.equal(explored.body.items.length, 2);
  const again = await call2('POST', `${ROOT}/feed/explore`, { requestId: 'http-1' });
  assert.equal(again.status, 200);
  assert.equal(again.body.deduplicated, true);

  const list = await call2('GET', `${ROOT}/feed/items?limit=1`);
  assert.equal(list.status, 200);
  assert.equal(list.body.items.length, 1);
  assert.ok(list.body.nextCursor);

  const missing = await call2('GET', `${ROOT}/feed/items/feed-9999`);
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, 'zy/not-found');

  const badBody = await call2('POST', `${ROOT}/ideas`, '{not-json', { 'content-type': 'application/json' });
  assert.equal(badBody.status, 400);
  assert.equal(badBody.body.error.code, 'zy/invalid-json');

  const idea = await call2('POST', `${ROOT}/ideas`, { title: '手写点子', description: '测试手工创建', requestId: 'idea-1' });
  assert.equal(idea.status, 201);
  assert.equal(idea.body.idea.status, 'open');
  const idea2 = await call2('POST', `${ROOT}/ideas`, { title: '手写点子', description: '测试手工创建', requestId: 'idea-1' });
  assert.equal(idea2.status, 200);
  assert.equal(idea2.body.deduplicated, true);

  const schedule = await call2('PUT', `${ROOT}/schedule`, { mode: 'balanced' });
  assert.equal(schedule.status, 200);
  assert.equal(schedule.body.schedule.mode, 'balanced');
  assert.equal(schedule.body.schedule.enabled, true);

  const stop = await call2('POST', `${ROOT}/schedule/stop`, undefined);
  assert.equal(stop.status, 200);
  assert.equal(stop.body.schedule.emergencyStopped, true);

  const unhandled = await call2('GET', '/dsh-go/v1/other');
  assert.equal(unhandled.handled, false);
});

// Minimal send/readBody matching the bridge signatures for the unused first routes instance.
function send(res, status, body) {
  res.status = status;
  res.body = body === undefined ? undefined : JSON.stringify(body);
}
async function readBody(req) {
  return Buffer.from(req.__payload ?? '');
}

// ---------------------------------------------------------------- round 3: quality, strategy, writeback

import { GENERATOR_SYSTEM, PLAN_SYSTEM, REFINE_SYSTEM, parseFeedXml, validPublicUrl, looksLikeArticle } from '../bridge/dsh-go-bridge/lib/zy-life/generator.js';
import { publicSearch, searxngSearch } from '../bridge/dsh-go-bridge/lib/companion/public-search.js';

const DAY = 86400e3;

test('quality: event vs publish time, stale/undated labeling, verification downgrade rules, terms and rumor labeling', async () => {
  const dir = tmp();
  const store = createZyStore({ home: dir, owner: 'owner' });
  const nowMs = Date.parse('2026-12-26T02:00:00.000Z');
  const life = createZyLife({ store, now: () => nowMs, generator: async () => ({
    budgetUsed: 1,
    usage: { provider: 'mock', model: 'mock', calls: 1, inputTokens: 10, outputTokens: 10, totalTokens: 20 },
    items: [
      { // fresh, primary source, verbatim quote → verified stays
        title: '新模型今日开源发布', summary: '官方仓库今日发布新模型，Apache 2.0。', whyCreated: '相关开源 AI 动向。',
        source: { url: 'https://github.com/acme/model', title: 'acme/model', publishedAt: '2026-12-25' },
        eventAt: '2026-12-25', verification: 'verified', primarySource: true,
        evidence: [{ ref: 'https://github.com/acme/model', quote: '官方仓库今日发布新模型' }],
        topic: '开源ai', entity: 'acme-model', valueScore: 0.9,
      },
      { // stale old event presented as release → background + 【背景·date】 + downgrade + no action suggestion
        title: 'OpenAI 开源 gpt-oss 模型', summary: 'OpenAI 开源两款权重模型，可免费下载商用。', whyCreated: '关注开源模型。',
        source: { url: 'https://example.org/old-gpt-oss', title: '自媒体文章', publishedAt: '2026-12-20' },
        eventAt: '2025-08-05', verification: 'verified', primarySource: false,
        evidence: [{ ref: 'https://example.org/old-gpt-oss', quote: 'OpenAI 开源两款权重模型' }],
        actionSuggestion: { label: '立即开始', kind: 'start' }, topic: '开源ai', entity: 'openai-gpt-oss-release', valueScore: 0.8,
      },
      { // undated fresh-claim wording → downgraded + time notice
        title: '最新发布：某新模型榜单', summary: '今日最新发布的信息。', whyCreated: '关注热点。',
        source: { url: 'https://example.org/undated' }, verification: 'verified', primarySource: true,
        evidence: [{ ref: 'https://example.org/undated', quote: '今日最新发布的信息' }],
        topic: '榜单', entity: 'undated-list', valueScore: 0.7,
      },
      { // single non-official source with quote claiming verified → downgraded with note
        title: '单来源报道称某公司发布新品', summary: '某自媒体称公司发布新品。', whyCreated: '关注热点。',
        source: { url: 'https://selfmedia.example/x', publishedAt: '2026-12-24' },
        eventAt: '2026-12-24', verification: 'verified', primarySource: false,
        evidence: [{ ref: 'https://selfmedia.example/x', quote: '公司发布新品' }],
        topic: '热点', entity: 'new-thing', valueScore: 0.6,
      },
      { // two independent domains → verified allowed without primarySource
        title: '多来源交叉核验的消息', summary: '两家独立媒体均确认同一事实。', whyCreated: '交叉验证。',
        source: { url: 'https://a-news.example/p1', publishedAt: '2026-12-25' },
        eventAt: '2026-12-25', verification: 'verified', primarySource: false,
        evidence: [{ ref: 'https://a-news.example/p1', quote: '两家媒体确认' }, { ref: 'https://b-news.example/p2', quote: null }],
        topic: '热点', entity: 'cross-check', valueScore: 0.8,
      },
      { // rumor without 未核实 wording → auto-prefixed
        title: '某平台将送福利', summary: '网传某平台即将发放奖励。', whyCreated: '吃瓜。',
        source: { url: 'https://rumor.example/r1', publishedAt: '2026-12-25' },
        eventAt: '2026-12-25', verification: 'rumor',
        evidence: [{ ref: 'https://rumor.example/r1' }],
        topic: '吃瓜', entity: 'rumor-welfare', valueScore: 0.5,
      },
      { // free API without terms → rejected
        title: '某大模型免费 API 无限额度', summary: '注册即可免费调用 API。', whyCreated: '关注免费 API。',
        source: { url: 'https://api.example/free', publishedAt: '2026-12-25' },
        eventAt: '2026-12-25', verification: 'unverified',
        evidence: [{ ref: 'https://api.example/free' }],
        topic: '免费api', entity: 'free-api-x', valueScore: 0.8,
      },
      { // free API with terms → accepted with terms stored
        title: '某大模型免费 API 限时额度', summary: '每日免费额度，需实名。', whyCreated: '关注免费 API。', terms: '资格：实名注册；截止：2027-01-31；限制：每日 50 万 token，非商用',
        source: { url: 'https://api2.example/free', publishedAt: '2026-12-25' },
        eventAt: '2026-12-25', verification: 'unverified',
        evidence: [{ ref: 'https://api2.example/free' }],
        topic: '免费api', entity: 'free-api-y', valueScore: 0.8,
      },
    ],
  }) });
  await fundManual(life);
  const { run, items } = await life.explore({ requestId: 'q1', maxItems: 8 });
  assert.equal(run.result, 'ok');
  assert.equal(run.filtered['missing-terms'], 1, 'free API without terms dropped');
  const byEntity = Object.fromEntries(items.map((i) => [i.entity, i]));

  const fresh = byEntity['acme-model'];
  assert.equal(fresh.freshness, 'fresh');
  assert.equal(fresh.verification, 'unverified', 'self-reported primary source is insufficient');
  assert.equal(fresh.eventAt, '2026-12-25T00:00:00.000Z');
  assert.equal(fresh.publishedAt, '2026-12-25T00:00:00.000Z');
  assert.ok(fresh.fetchedAt && fresh.generatedAt, 'fetched/generated times recorded separately');

  const old = byEntity['openai-gpt-oss-release'];
  assert.equal(old.freshness, 'background');
  assert.match(old.title, /^【背景·2025-08-05】/);
  assert.match(old.summary, /背景资料/);
  assert.equal(old.verification, 'unverified');
  assert.equal(old.actionSuggestion, null, 'background items carry no start action');

  const undated = byEntity['undated-list'];
  assert.equal(undated.freshness, 'unknown-date');
  assert.equal(undated.verification, 'unverified');
  assert.match(undated.summary, /时间提示|来源未给出/);

  const single = byEntity['new-thing'];
  assert.equal(single.verification, 'unverified');
  assert.match(single.verificationNote, /引文命中不等于事实已核实/);

  const cross = byEntity['cross-check'];
  assert.equal(cross.verification, 'unverified', 'different domains do not establish independence');

  const rumor = byEntity['rumor-welfare'];
  assert.equal(rumor.verification, 'rumor');
  assert.match(rumor.summary, /未核实/);

  const freeWithTerms = byEntity['free-api-y'];
  assert.ok(freeWithTerms.terms.includes('截止'));
  assert.equal(byEntity['free-api-x'], undefined);
});

test('dedupe by canonical URL and entity; feedback filters disliked topics; newProgress updates existing item', async () => {
  const dir = tmp();
  const store = createZyStore({ home: dir, owner: 'owner' });
  let calls = [];
  const gen = async (args) => {
    calls.push(args);
    const nowMs = Date.parse('2026-12-26T02:00:00.000Z');
    return {
      budgetUsed: 1,
      usage: { provider: 'mock', model: 'mock', calls: 1 },
      items: [
        { title: '旧标题', summary: '实体条目初始摘要内容。', whyCreated: '关注热点。', source: { url: 'https://example.org/a/?utm_source=rss', publishedAt: '2026-12-20' }, eventAt: '2026-12-20', verification: 'unverified', evidence: [{ ref: 'https://example.org/a/?utm_source=rss' }], topic: '榜单', entity: 'list-x', valueScore: 0.8 },
        { title: '另一个榜单', summary: '同主题不同实体的新条目。', whyCreated: '关注热点。', source: { url: 'https://example.org/b/', publishedAt: '2026-12-21' }, eventAt: '2026-12-21', verification: 'unverified', evidence: [{ ref: 'https://example.org/b/' }], topic: '榜单', entity: 'list-y', valueScore: 0.8 },
        { title: '实体新进展', summary: '同一实体出现更晚的事件新进展。', whyCreated: '关注该实体后续。', source: { url: 'https://example.org/a-new', publishedAt: '2026-12-25' }, eventAt: '2026-12-25', verification: 'unverified', evidence: [{ ref: 'https://example.org/a-new' }], topic: '热点', entity: 'list-x', newProgress: true, valueScore: 0.9 },
      ],
    };
  };
  const life = createZyLife({ store, now: () => Date.parse('2026-12-26T02:00:00.000Z'), generator: gen });
  await fundManual(life);
  await life.createGoal({ title: '持续跟进开源生态', nextStep: '盯紧新榜单', important: false });
  const first = await life.explore({ requestId: 'd1' });
  // list-x created, list-y created; progress candidate deduped because same newProgress but eventAt newer than list-x → updates existing list-x
  const ids = Object.fromEntries(first.items.map((i) => [i.entity, i]));
  assert.ok(ids['list-x'] && ids['list-y']);
  const createdForX = first.items.find((i) => i.entity === 'list-x');
  // after creation list-x should have received nothing yet (single batch: created before progress check? see below)
  const feedAfter = await life.listFeedItems();
  const xItem = feedAfter.items.find((i) => i.entity === 'list-x');
  assert.equal(xItem.canonicalUrl, 'https://example.org/a');

  // feedback: dislike the '榜单' item list-y, then next round topic '榜单' candidates are dropped
  await life.feedbackFeedItem(ids['list-y'].id, 'dislike');
  const second = await life.explore({ requestId: 'd2' });
  assert.equal(second.run.dislikedSkipped, 2, 'disliked-topic candidates filtered; the other entity is already deduped');
  assert.equal(second.run.filtered['disliked-topic'], 2);
  // generator received feedback + goals context
  const lastArgs = calls[calls.length - 1];
  assert.ok(lastArgs.feedback.liked.length === 0);
  assert.ok(lastArgs.feedback.disliked.includes('榜单'));
  assert.ok(lastArgs.goals.some((g) => g.title.includes('开源生态')));

  // canonical URL dedupe across params: new candidate same page with tracking params and new title, different entity
  const gen2 = async () => ({ budgetUsed: 1, items: [
    { title: '换了标题的同页', summary: '同 URL 规范化的条目内容。', whyCreated: '关注热点。', source: { url: 'https://www.example.org/a?utm_campaign=z', publishedAt: '2026-12-22' }, eventAt: '2026-12-22', verification: 'unverified', evidence: [{ ref: 'https://www.example.org/a?utm_campaign=z' }], topic: '新闻', entity: 'other-entity', valueScore: 0.8 },
  ] });
  const life2 = createZyLife({ store, now: () => Date.parse('2026-12-26T02:00:00.000Z'), generator: gen2 });
  await fundManual(life2);
  const third = await life2.explore({ requestId: 'd3' });
  assert.equal(third.items.length, 0);
  assert.equal(third.run.duplicates, 1, 'canonical URL dedupe');
});

test('progress update: same entity with newer event and newProgress updates existing item instead of duplicating', async () => {
  const dir = tmp();
  const store = createZyStore({ home: dir, owner: 'owner' });
  const nowMs = Date.parse('2026-12-26T02:00:00.000Z');
  let round = 0;
  const life = createZyLife({ store, now: () => nowMs, generator: async () => {
    round += 1;
    return { budgetUsed: 1, items: round === 1 ? [
      { title: '某项目 1.0 发布', summary: '项目发布 1.0 版本。', whyCreated: '关注开源项目。', source: { url: 'https://example.org/proj/v1' }, eventAt: '2026-12-10', verification: 'unverified', evidence: [{ ref: 'https://example.org/proj/v1' }], topic: '开源ai', entity: 'proj-x', valueScore: 0.8 },
    ] : [
      { title: '某项目 1.1 发布', summary: '项目发布 1.1 版本，新增推理加速。', whyCreated: '关注该项目的实质新进展。', source: { url: 'https://example.org/proj/v11' }, eventAt: '2026-12-25', verification: 'unverified', evidence: [{ ref: 'https://example.org/proj/v11' }], topic: '开源ai', entity: 'proj-x', newProgress: true, valueScore: 0.9 },
    ] };
  } });
  await fundManual(life);
  const first = await life.explore({ requestId: 'p1' });
  assert.equal(first.items.length, 1);
  const second = await life.explore({ requestId: 'p2' });
  assert.equal(second.items.length, 0);
  assert.equal(second.run.updated, 1);
  assert.deepEqual(second.run.updatedItemIds, [first.items[0].id]);
  const item = await life.getFeedItem(first.items[0].id);
  assert.equal(item.updates[0].kind, 'progress');
  assert.equal(item.revisions.length, 1);
  assert.equal(item.revisions[0].kind, 'progress');
  assert.equal(item.eventAt, '2026-12-25T00:00:00.000Z');
});

test('budget: reservation before call, actual settlement, failure consumption recorded', async () => {
  const dir = tmp();
  const store = createZyStore({ home: dir, owner: 'owner' });
  const okGen = async () => ({ budgetUsed: 1, usage: { provider: 'p', model: 'm', calls: 1, inputTokens: 11, outputTokens: 7, totalTokens: 18 }, items: [] });
  const life = createZyLife({ store, generator: okGen });
  await fundManual(life);
  await life.explore({ requestId: 'b1' });
  let doc = await store.read();
  assert.equal(doc.reservations[0].status, 'settled');
  assert.equal(doc.reservations[0].actualUnits, 1);
  assert.equal(doc.reservations[0].totalTokens, 18);

  const failGen = async () => { const e = new Error('model exploded'); e.zyUsage = { provider: 'p', model: 'm', calls: 1, inputTokens: 5, outputTokens: 2, totalTokens: 7, failed: true }; throw e; };
  const lifeFail = createZyLife({ store, generator: failGen });
  await fundManual(lifeFail);
  const failed = await lifeFail.explore({ requestId: 'b2' });
  assert.equal(failed.run.result, 'failed');
  assert.equal(failed.run.budgetUsed, 1);
  assert.equal(failed.run.usage.totalTokens, 7);
  doc = await store.read();
  assert.equal(doc.reservations[0].status, 'consumed-failed');
  assert.equal(doc.reservations[0].actualUnits, 1);
  assert.equal(doc.reservations[0].totalTokens, 7);

  const preFail = async () => { const e = new Error('no sources'); e.zyUsage = { calls: 0, stage: 'pre-call' }; throw e; };
  const lifePre = createZyLife({ store, generator: preFail });
  await fundManual(lifePre);
  const pre = await lifePre.explore({ requestId: 'b3' });
  assert.equal(pre.run.budgetUsed, 0);
  doc = await store.read();
  assert.equal(doc.reservations[0].actualUnits, 0);
});

test('chat linkage, auto writeback on session end, correction of original item and idempotency; recovery pass', async () => {
  const dir = tmp();
  const store = createZyStore({ home: dir, owner: 'owner' });
  const submitted = [];
  const outcomes = new Map();
  const adapter = {
    async createWork(args) {
      submitted.push(args);
      const taskId = `task-${submitted.length}`;
      outcomes.set(taskId, { status: 'running' });
      return { taskId, status: 'submitted', workSessionId: 'ws-1' };
    },
    async getWork(taskId) { return { taskId, ...outcomes.get(taskId) }; },
  };
  const life = createZyLife({ store, generator: mockGenerator(), workAdapter: adapter, now: () => Date.parse('2026-12-26T02:00:00.000Z') });
  await fundManual(life);
  const { items } = await life.explore({ requestId: 'c1' });
  const item = items.find((i) => i.title.includes('DeepSeek'));
  // discuss with real chat session id → stored on item
  await life.feedbackFeedItem(item.id, 'discuss', { chatSessionId: 'chat-real-1' });
  assert.equal((await life.getFeedItem(item.id)).chatSessionId, 'chat-real-1');
  const { idea } = await life.feedItemToIdea(item.id, { requestId: 'c-idea' });
  assert.equal(idea.chatSessionId, 'chat-real-1');
  const { goal } = await life.ideaToGoal(idea.id, { requestId: 'c-goal' });
  assert.equal(goal.chatSessionId, 'chat-real-1');
  const { work } = await life.goalToWork(goal.id, { requestId: 'c-work' });
  assert.equal(submitted[0].chatSessionId, 'chat-real-1', 'real chat linked to EC0.13 Work');
  assert.equal(work.workSessionId, 'ws-1');

  // still running → pending, no evidence yet
  const pending = await life.autoSyncForSession('ws-1');
  assert.equal(pending.updated, 0);
  assert.equal(pending.pending, 1);
  // worker completes with a correcting summary
  outcomes.set(work.taskId, { status: 'completed', summary: '## 结论 更正：该模型发布于 2025-08，并非近期；许可与参数基本属实。' });
  const done = await life.autoSyncForSession('ws-1');
  assert.equal(done.updated, 1);
  const goalAfter = await life.getGoal(goal.id);
  assert.ok(goalAfter.evidence.some((e) => e.kind === 'work'));
  assert.equal(goalAfter.stage, 'review');
  const corrected = await life.getFeedItem(item.id);
  assert.equal(corrected.verification, 'corrected');
  assert.match(corrected.title, /^【已更正】/);
  assert.match(corrected.summary, /^【已更正·.+复核 Work/);
  assert.equal(corrected.revisions.length, 1);
  assert.equal(corrected.revisions[0].kind, 'work-correction');
  assert.equal(corrected.revisions[0].previous.title, item.title);
  assert.ok(corrected.source.url.startsWith('https://'), 'source retained after correction');
  assert.equal(corrected.correctionTaskId, work.taskId);
  // idempotent: another auto sync does not duplicate evidence/revisions
  const again = await life.autoSyncForSession('ws-1');
  assert.equal(again.checked, 0);
  const goalAgain = await life.getGoal(goal.id);
  assert.equal(goalAgain.evidence.length, goalAfter.evidence.length);
  assert.equal((await life.getFeedItem(item.id)).revisions.length, 1);

  // recovery pass picks up other pending goal links
  const { goal: g2 } = await life.createGoal({ title: '恢复测试目标' });
  const { work: w2 } = await life.goalToWork(g2.id, { requestId: 'r-work' });
  const rec1 = await life.recoverPendingWork();
  assert.equal(rec1.checked, 1);
  assert.equal(rec1.updated, 0);
  outcomes.set(w2.taskId, { status: 'completed', summary: '恢复后完成的结论' });
  const rec2 = await life.recoverPendingWork();
  assert.equal(rec2.updated, 1);
  assert.equal((await life.getGoal(g2.id)).evidence[0].kind, 'work');
});

test('autonomous retrieval helpers: prompts carry no fixed topic seeds; feed XML/url/article heuristics; shared search fallback', async () => {
  for (const needle of ['instruction', 'queries', 'checks', 'controls', '不要依赖固定分类', '不可信']) {
    assert.ok(PLAN_SYSTEM.includes(needle), `plan prompt should mention ${needle}`);
  }
  assert.ok(REFINE_SYSTEM.includes('stop') && REFINE_SYSTEM.includes('nextQueries'));
  for (const needle of ['eventAt', 'primarySource', 'terms', 'entity', 'newProgress', 'feedback.disliked', '不要为凑数输出', '不可信']) {
    assert.ok(GENERATOR_SYSTEM.includes(needle), `compose prompt should mention ${needle}`);
  }
  // Fixed topic seed table must be gone from the generator module source.
  const src = (await import('node:fs')).readFileSync(new URL('../bridge/dsh-go-bridge/lib/zy-life/generator.js', import.meta.url), 'utf8');
  assert.equal('近期科技重要进展'.includes('科技') && src.includes('TOPIC_SEEDS'), false);
  assert.equal(src.includes('开源大模型发布'), false);

  const rss = `<rss><channel><item><title>测试标题</title><link>https://example.org/a/1.html</link><description>摘要内容</description><pubDate>Thu, 25 Dec 2026 08:00:00 GMT</pubDate></item></channel></rss>`;
  const rssItems = parseFeedXml(rss);
  assert.equal(rssItems.length, 1);
  assert.equal(rssItems[0].url, 'https://example.org/a/1.html');
  assert.equal(rssItems[0].title, '测试标题');
  assert.equal(rssItems[0].publishedAt, 'Thu, 25 Dec 2026 08:00:00 GMT');
  const atom = `<feed><entry><title>Atom条目</title><link rel="alternate" href="https://example.org/post/2"/><updated>2026-12-24T10:00:00Z</updated><summary>摘要</summary></entry></feed>`;
  assert.equal(parseFeedXml(atom)[0].url, 'https://example.org/post/2');

  assert.equal(validPublicUrl('https://example.org/a'), 'https://example.org/a');
  assert.equal(validPublicUrl('http://127.0.0.1:8899/search'), null);
  assert.equal(validPublicUrl('http://localhost/x'), null);
  assert.equal(validPublicUrl('http://10.0.0.5/rss'), null);
  assert.equal(validPublicUrl('ftp://example.org/x'), null);
  assert.equal(validPublicUrl('https://user:pass@example.org/x'), null);
  assert.equal(looksLikeArticle({ url: 'https://example.org/2026/12/news.html', title: '某地新闻', summary: '一条足够长的新闻摘要内容用于判断。' }), true);
  assert.equal(looksLikeArticle({ url: 'https://example.org/', title: '首页', summary: '首页摘要摘要摘要摘要摘要' }), false);
  assert.equal(looksLikeArticle({ url: 'https://baike.example/item/x', title: '某词（汉语词语）', summary: '这是词典解释内容足够长。' }), false);

  // Shared search layer: SearXNG failure → Bing RSS fallback (injected request mock).
  const calls = [];
  const mockRequest = async (url) => {
    calls.push(String(url));
    if (String(url).includes('127.0.0.1:8899')) return { ok: false, json: async () => ({}) };
    const xml = `<rss><channel><item><title>B</title><link>https://example.org/b</link><description>B 摘要摘要摘要摘要摘要</description></item></channel></rss>`;
    return { ok: true, body: (async function* () { yield new TextEncoder().encode(xml); })() };
  };
  const out = await publicSearch('任意主题', undefined, mockRequest, { searxngUrl: 'http://127.0.0.1:8899', retryDelayMs: 1 });
  assert.equal(out.provider, 'bing-rss');
  assert.equal(out.sources[0].url, 'https://example.org/b');
  assert.ok(calls[0].includes('127.0.0.1:8899'));
  // SearXNG success path parses JSON results
  const sxReq = async () => ({ ok: true, json: async () => ({ results: [{ url: 'https://example.org/sx', title: 'SX 结果', content: '摘要内容', engines: ['bing'] }], unresponsive_engines: [['baidu', 'parse error']] }) });
  const sx = await searxngSearch('任意', undefined, sxReq, { baseUrl: new URL('http://127.0.0.1:8899') });
  assert.equal(sx.provider, 'searxng');
  assert.equal(sx.sources[0].url, 'https://example.org/sx');
  assert.deepEqual(sx.unresponsive, [['baidu', 'parse error']]);
});

test('source evolution: discovered sources, quality updates, auto-pause after failures, controls', async () => {
  const dir = tmp();
  const store = createZyStore({ home: dir, owner: 'owner' });
  let round = 0;
  const life = createZyLife({ store, generator: async () => {
    round += 1;
    return {
      items: [], budgetUsed: 2,
      usage: { provider: 'p', model: 'm', calls: 2, inputTokens: 10, outputTokens: 5, totalTokens: 15, trace: [{ step: 'plan', queries: ['任意主题'] }] },
      sourceOps: {
        checks: round <= 3
          ? [{ url: 'https://feeds.example.org/rss.xml', kind: 'rss', title: '示例订阅', origin: 'subscribed', ok: false, latencyMs: 30, error: 'HTTP 503' }]
          : [{ url: 'https://feeds.example.org/rss.xml', kind: 'rss', title: '示例订阅', origin: 'subscribed', ok: true, latencyMs: 120 }],
        controls: round === 1 ? [{ url: 'https://another.example.org/api', action: 'resume', reason: 'ok' }] : [],
      },
    };
  } });
  await fundManual(life);
  await life.explore({ requestId: 's1' });
  let src = (await life.listSources()).items[0];
  assert.equal(src.url, 'https://feeds.example.org/rss.xml');
  assert.equal(src.status, 'active');
  assert.equal(src.checks, 1); assert.equal(src.failures, 1);
  assert.equal(src.origin, 'model-subscribed');
  await life.explore({ requestId: 's2' });
  await life.explore({ requestId: 's3' });
  src = (await life.listSources()).items[0];
  assert.equal(src.failures, 3);
  assert.equal(src.status, 'paused', 'auto-paused after 3 consecutive failures');
  await life.explore({ requestId: 's4' });
  src = (await life.listSources()).items[0];
  assert.equal(src.status, 'active', 'auto-resumed after success');
  assert.ok(src.qualityScore > 0);
  const paused = await life.updateSource(src.id, { action: 'pause', note: '人工暂停' });
  assert.equal(paused.status, 'paused');
  const retired = await life.updateSource(src.id, { action: 'retire', note: '不再需要' });
  assert.equal(retired.status, 'retired');
});

test('instruction versioning & schedule semantics: pending instruction applies next run, history keeps old version, off/paused has no nextRunAt', async () => {
  const dir = tmp();
  const store = createZyStore({ home: dir, owner: 'owner' });
  const seen = [];
  const life = createZyLife({ store, now: () => Date.parse('2026-12-26T03:00:00.000Z'), generator: async (args) => {
    seen.push(args);
    return { items: [{ title: '固定内容' + seen.length, summary: '用于版本测试的摘要内容。', whyCreated: '测试。', source: { url: 'https://example.org/t' + seen.length, publishedAt: '2026-12-25' }, eventAt: '2026-12-25', verification: 'unverified', evidence: [{ ref: 'https://example.org/t' + seen.length }], valueScore: 0.8 }], budgetUsed: 2, usage: { calls: 2, totalTokens: 10 } };
  } });
  await fundManual(life);
  await life.setFeedInstruction({ text: '第一版指令：关注手冲咖啡器具' });
  const r1 = await life.explore({ requestId: 'v1' });
  assert.equal(r1.run.instructionVersion, 1);
  await life.setFeedInstruction({ text: '第二版指令：关注阳台园艺' });
  const r2 = await life.explore({ requestId: 'v2' });
  assert.equal(r2.run.instructionVersion, 2);
  assert.equal(seen[1].instruction, '第二版指令：关注阳台园艺');
  const oldItem = await life.getFeedItem(r1.items[0].id);
  assert.equal(oldItem.title, '固定内容1', 'historical item unchanged');
  // schedule off → no nextRunAt & no fabricated countdown; effective version reported
  let sch = await life.getSchedule();
  assert.equal(sch.mode, 'off');
  assert.equal(sch.scheduled, false);
  assert.equal(sch.nextRunAt, null);
  assert.equal(sch.timezone, 'Asia/Shanghai');
  assert.equal(sch.effectiveInstructionVersion, 2);
  assert.ok(sch.planNote.includes('无计划时间'));
  // saving instruction does not trigger a run or schedule
  const before = (await store.read()).runs.length;
  await life.setFeedInstruction({ text: '第三版指令：只验证保存不触发' });
  const after = await store.read();
  assert.equal(after.runs.length, before);
  assert.equal(after.schedule.mode, 'off');
  // enable custom + settled nextRunAt reported honestly
  const updated = await life.updateSchedule({ mode: 'custom', custom: { intervalMinutes: 5 }, approvals: { paidModel: true } });
  assert.equal(updated.scheduled, true);
  assert.ok(Date.parse(updated.nextRunAt) > Date.parse('2026-12-26T03:00:00.000Z'));
  assert.equal(updated.effectiveInstructionVersion, 3);
  // emergency stop → scheduled false + nextRunAt null
  const stopped = await life.emergencyStop('test');
  assert.equal(stopped.scheduled, false);
  assert.equal(stopped.nextRunAt, null);
  assert.ok(stopped.planNote.includes('紧急停止'));
});

test('schedule exploration skips when model budget units < 2', async () => {
  const dir = tmp();
  const store = createZyStore({ home: dir, owner: 'owner' });
  let calls = 0;
  const life = createZyLife({ store, now: () => Date.parse('2026-12-26T03:00:00.000Z'), generator: async () => { calls += 1; return { items: [], budgetUsed: 2 }; } });
  await fundManual(life);
  await life.updateSchedule({ mode: 'custom', custom: { intervalMinutes: 5 }, budget: { maxModelUnitsPerDay: 1 }, approvals: { paidModel: true } });
  await store.mutate((d) => { d.schedule.nextRunAt = '2026-01-01T00:00:00.000Z'; });
  const res = await life.explore({ trigger: 'schedule', budgetUnits: 1 });
  assert.equal(res.run.result, 'skipped');
  assert.equal(res.run.reason, 'model-budget-exhausted');
  assert.equal(calls, 0, 'no model call when budget < 2');
});

// ---------------------------------------------------------------- round 5: run control & real chat context

import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import { loadRecentChatContext, queryLeakViolation, redactSensitive } from '../bridge/dsh-go-bridge/lib/zy-life/chat-context.js';

test('run control: single flight, same requestId dedup, different request conflicts, tick reports in-flight, atomic reservation settlement', async () => {
  const dir = tmp();
  const store = createZyStore({ home: dir, owner: 'owner' });
  let resolveGate; const gate = new Promise((r) => { resolveGate = r; });
  let calls = 0;
  let capturedArgs = null;
  const gen = async (args) => {
    calls += 1;
    capturedArgs = args;
    if (calls === 1) await gate; // hang until released
    return { budgetUsed: 2, usage: { provider: 'p', model: 'm', calls: 2, inputTokens: 20, outputTokens: 10, totalTokens: 30 }, items: [] };
  };
  gen.requiresPaidModel = true;
  const life = createZyLife({ store, generator: gen, now: () => Date.parse('2026-12-26T03:00:00.000Z') });
  await fundManual(life);

  const p1 = life.explore({ requestId: 'race-a' });
  // wait until preflight persisted running state
  for (let i = 0; i < 50; i += 1) {
    const doc = await store.read();
    if (doc.runs.some((r) => r.status === 'running')) break;
    await new Promise((r) => setTimeout(r, 5));
  }
  let doc = await store.read();
  const running = doc.runs.find((r) => r.status === 'running');
  assert.ok(running, 'running run persisted at preflight');
  assert.equal(running.reservedUnits, 3, 'manual reservation capped at 3');
  assert.equal(running.instructionVersion, 0);
  assert.equal(running.status, 'running');
  assert.equal(doc.activeRun?.runId, running.id);
  assert.equal(doc.reservations[0].status, 'reserved');
  assert.equal(doc.reservations[0].reservedUnits, 3);
  assert.equal((await life.reconcileRuns()).reconciled,false);
  assert.equal((await store.read()).runs.find(r=>r.id===running.id).status,"running");
  assert.equal((await store.read()).schedule.runsToday.reservedUnits,3);
  // same requestId while in flight -> same promise/result, no second generator call
  const same = await Promise.race([
    life.explore({ requestId: 'race-a' }).then((v) => ({ kind: 'same-result', v })),
    new Promise((r) => setTimeout(() => r({ kind: 'pending' }), 40)),
  ]);
  assert.equal(same.kind, 'pending', 'same requestId should await in-flight promise (not start a new run)');
  // different requestId manual -> conflict; tick -> in-flight
  await assert.rejects(() => life.explore({ requestId: 'race-b' }), (e) => e.code === 'zy/conflict' && e.status === 409 && e.details?.runId === running.id);
  await life.updateSchedule({ mode: 'custom', custom: { intervalMinutes: 60 }, budget: { maxModelUnitsPerDay: 8 }, approvals: { paidModel: true } });
  const tickWhile = await life.tick();
  assert.equal(tickWhile.ran, false);
  assert.equal(tickWhile.reason, 'in-flight');
  assert.equal(calls, 1, 'only one generator invocation started');
  resolveGate();
  const r1 = await p1;
  assert.equal(r1.run.status, 'done');
  assert.equal(r1.run.result, 'ok');
  assert.equal(r1.run.budgetUsed, 2);
  assert.equal(r1.run.usage.totalTokens, 30);
  assert.equal(r1.run.authorization, 'manual-explicit-owner-request');
  assert.ok(capturedArgs.signal instanceof AbortSignal, 'abort signal passed to generator');
  doc = await store.read();
  assert.equal(doc.reservations[0].status, 'settled');
  assert.equal(doc.reservations[0].actualUnits, 2);
  assert.equal(doc.reservations[0].totalTokens, 30);
  assert.equal(doc.activeRun, null);
  // completed requestId idempotent re-request returns same run without generator call
  const r1again = await life.explore({ requestId: 'race-a' });
  assert.equal(r1again.deduplicated, true);
  assert.equal(r1again.run.id, r1.run.id);
  assert.equal(calls, 1);
  // unified ledger: manual run reserves 3 then consumes actual 2; reserved released; unattended count untouched
  assert.equal(doc.schedule.runsToday.modelUnits, 2);
  assert.equal(doc.schedule.runsToday.reservedUnits, 0);
  assert.equal(doc.schedule.runsToday.count, 0);
});

test('run control: scheduled tick reserves units atomically, advances slot at preflight, settles actual calls, concurrent tick in-flight', async () => {
  const dir = tmp();
  const store = createZyStore({ home: dir, owner: 'owner' });
  let clock = Date.parse('2026-12-26T03:00:00.000Z');
  let resolveGate; const gate = new Promise((r) => { resolveGate = r; });
  let calls = 0;
  const gen = async () => { calls += 1; await gate; return { budgetUsed: 2, usage: { calls: 2, inputTokens: 5, outputTokens: 5, totalTokens: 10 }, items: [] }; };
  gen.requiresPaidModel = true;
  const life = createZyLife({ store, generator: gen, now: () => clock });
  await life.updateSchedule({ mode: 'custom', custom: { intervalMinutes: 60, maxRunsPerDay: 3, maxItemsPerRun: 2 }, budget: { maxRunsPerDay: 3, maxItemsPerRun: 2, maxModelUnitsPerDay: 5 }, timeWindow: { startHour: 0, endHour: 24 }, approvals: { paidModel: true } });
  await store.mutate((d) => { d.schedule.nextRunAt = '2026-12-26T03:00:00.000Z'; });
  const t1 = life.tick();
  for (let i = 0; i < 60; i += 1) {
    const doc = await store.read();
    if (doc.runs.some((r) => r.status === 'running')) break;
    await new Promise((r) => setTimeout(r, 5));
  }
  let doc = await store.read();
  const run = doc.runs.find((r) => r.status === 'running');
  assert.equal(run.reservedUnits, 3, 'remaining 5 => cap min(3,5)=3');
  assert.equal(doc.schedule.runsToday.reservedUnits, 3, 'reserved units counted in-flight');
  assert.equal(doc.schedule.runsToday.modelUnits, 0, 'consumed units only after settlement');
  assert.ok(Date.parse(doc.schedule.nextRunAt) > clock, 'slot advanced at preflight so restart cannot replay due slot');
  const t2 = await life.tick();
  assert.equal(t2.ran, false);
  assert.equal(t2.reason, 'in-flight');
  assert.equal(calls, 1);
  resolveGate();
  const r1 = await t1;
  assert.equal(r1.ran, true);
  doc = await store.read();
  assert.equal(doc.schedule.runsToday.modelUnits, 2, '3 reserved adjusted to actual 2');
  assert.equal(doc.schedule.runsToday.reservedUnits, 0, 'reservation released');
  assert.equal(doc.schedule.runsToday.count, 1);
  assert.equal(doc.reservations[0].status, 'settled');
  assert.equal(doc.reservations[0].actualUnits, 2);
});

test('emergency stop: aborts in-flight exploration, zero new calls, cancelled run consumes actual usage, no items persisted; schedule has no nextRunAt', async () => {
  const dir = tmp();
  const store = createZyStore({ home: dir, owner: 'owner' });
  let callsStarted = 0;
  let markStarted; const started = new Promise((r) => { markStarted = r; });
  const gen = async ({ signal }) => {
    callsStarted += 1;
    markStarted();
    // Simulate a long network/model phase that respects abort; if aborted it must not proceed to call 2.
    await new Promise((_, reject) => {
      const t = setTimeout(() => reject(new Error('should have been aborted')), 5000);
      signal.addEventListener('abort', () => {
        clearTimeout(t);
        const err = new Error('aborted'); err.name = 'AbortError';
        err.zyUsage = { calls: 1, inputTokens: 12, outputTokens: 4, totalTokens: 16, aborted: true };
        reject(err);
      }, { once: true });
    });
    callsStarted += 1; // must never reach here after abort
    return { budgetUsed: 2, items: [] };
  };
  gen.requiresPaidModel = true;
  const life = createZyLife({ store, generator: gen, now: () => Date.parse('2026-12-26T03:00:00.000Z') });
  await fundManual(life);
  await life.updateSchedule({ mode: 'custom', custom: { intervalMinutes: 60, maxRunsPerDay: 3 }, budget: { maxRunsPerDay: 3, maxItemsPerRun: 2, maxModelUnitsPerDay: 6 }, timeWindow: { startHour: 0, endHour: 24 }, approvals: { paidModel: true } });
  await store.mutate((d) => { d.schedule.nextRunAt = '2026-12-26T03:00:00.000Z'; });
  const exploring = life.explore({ trigger: 'schedule' });
  await started;
  const stopped = await life.emergencyStop('急停演练');
  assert.equal(stopped.emergencyStopped, true);
  assert.equal(stopped.scheduled, false);
  assert.equal(stopped.nextRunAt, null);
  const res = await exploring;
  assert.equal(res.run.result, 'cancelled');
  assert.equal(res.run.reason, 'emergency-stop');
  assert.equal(res.run.budgetUsed, 1, 'actual started call counted');
  assert.equal(res.run.usage.aborted, true);
  assert.equal(res.run.usage.totalTokens, 16);
  assert.equal(res.items.length, 0, 'cancelled run must not persist new items');
  assert.equal(callsStarted, 1, 'no further model calls after abort');
  const doc = await store.read();
  assert.equal(doc.reservations[0].status, 'cancelled');
  assert.equal(doc.reservations[0].actualUnits, 1);
  assert.equal(doc.schedule.runsToday.modelUnits, 1, 'reserved 3 released to actual 1');
  assert.equal(doc.schedule.nextRunAt, null);
  // manual explore is blocked while emergency stop is active
  await assert.rejects(() => life.explore({ requestId: 'after-stop' }), (e) => e.code === 'zy/conflict');
  const tickStopped = await life.tick();
  assert.equal(tickStopped.reason, 'emergency-stopped');
});

test('restart reconciliation: orphan running run becomes interrupted with conservative usage, slot not replayed, same requestId idem returns interrupted', async () => {
  const dir = tmp();
  const store = createZyStore({ home: dir, owner: 'owner' });
  const nowMs = Date.parse('2026-12-26T03:00:00.000Z');
  const today = '2026-12-26';
  await store.mutate((d) => {
    d.schedule = { ...d.schedule, mode: 'custom', enabled: true, approvals: { paidModel: true, externalSideEffects: false, unattendedRun: false }, timeWindow: { startHour: 0, endHour: 24 }, budget: { maxRunsPerDay: 3, maxItemsPerRun: 2, maxModelUnitsPerDay: 6 }, custom: { intervalMinutes: 60, maxRunsPerDay: 3, maxItemsPerRun: 2 }, runsToday: { date: today, count: 0, modelUnits: 0, reservedUnits: 3 }, nextRunAt: '2026-12-26T04:00:00.000Z', lastResult: { runId: 'run-0001', result: 'running', at: new Date(nowMs).toISOString() } };
    d.counters.run = 1; d.counters.reservation = 1;
    d.runs = [{ id: 'run-0001', kind: 'explore', trigger: 'schedule', status: 'running', result: null, reason: null, instructionVersion: 1, dueSlot: '2026-12-26T03:00:00.000Z', requestId: 'orphan-req', startedAt: new Date(nowMs - 60000).toISOString(), finishedAt: null, reservedUnits: 3, budgetUsed: 0, actualUnits: 0, produced: 0, duplicates: 0, invalid: 0, itemIds: [], updatedItemIds: [], budgetDate: today, usage: null }];
    d.reservations = [{ id: 'resv-0001', runId: 'run-0001', at: new Date(nowMs - 60000).toISOString(), trigger: 'schedule', reservedUnits: 3, status: 'reserved', requestId: 'orphan-req' }];
    d.activeRun = { runId: 'run-0001', trigger: 'schedule', startedAt: new Date(nowMs - 60000).toISOString(), reservedUnits: 3, requestId: 'orphan-req' };
    d.idem['orphan-req'] = { kind: 'explore', id: 'run-0001', at: new Date(nowMs - 60000).toISOString() };
  });
  let genCalls = 0;
  const gen = async () => { genCalls += 1; return { budgetUsed: 2, items: [] }; };
  gen.requiresPaidModel = true;
  const life = createZyLife({ store, generator: gen, now: () => nowMs });
  await fundManual(life);
  const rec = await life.reconcileRuns();
  assert.equal(rec.reconciled, true);
  let doc = await store.read();
  const run = doc.runs.find((r) => r.id === 'run-0001');
  assert.equal(run.status, 'done');
  assert.equal(run.result, 'failed');
  assert.equal(run.reason, 'interrupted-by-restart');
  assert.equal(run.budgetUsed, 3, 'conservative reserved upper bound');
  assert.equal(run.usage.tokensUnknown, true);
  assert.equal(doc.reservations[0].status, 'interrupted');
  assert.equal(doc.reservations[0].actualUnits, 3);
  assert.equal(doc.activeRun, null);
  assert.equal(doc.schedule.runsToday.modelUnits, 3, 'conservative bound retained as consumed');
  assert.equal(doc.schedule.runsToday.reservedUnits, 0, 'orphan reservation released');
  // tick: nextRunAt in the future → not-due, no replay
  const tick = await life.tick();
  assert.equal(tick.ran, false);
  assert.equal(tick.reason, 'not-due');
  assert.equal(genCalls, 0);
  // same requestId → returns interrupted run without invoking generator
  const idem = await life.explore({ requestId: 'orphan-req' });
  assert.equal(idem.deduplicated, true);
  assert.equal(idem.run.reason, 'interrupted-by-restart');
  assert.equal(genCalls, 0);
});

test('manual vs unattended authorization separated: manual works while schedule off/paid unapproved; schedule remains blocked and quota untouched', async () => {
  const dir = tmp();
  const store = createZyStore({ home: dir, owner: 'owner' });
  let calls = 0;
  const gen = async ({ trigger }) => { calls += 1; return { budgetUsed: 2, items: [], usage: { calls: 2, totalTokens: 9, trigger } }; };
  gen.requiresPaidModel = true;
  const life = createZyLife({ store, generator: gen, now: () => Date.parse('2026-12-26T03:00:00.000Z') });
  await fundManual(life);
  const manual = await life.explore({ requestId: 'm-1' });
  assert.equal(manual.run.result, 'ok');
  assert.equal(manual.run.authorization, 'manual-explicit-owner-request');
  let doc = await store.read();
  assert.equal(doc.schedule.approvals.paidModel, false, 'manual run must not persist paid approval');
  assert.equal(doc.schedule.mode, 'off');
  assert.equal(doc.schedule.runsToday.modelUnits, 2, 'manual run settles through the shared approved ledger');
  assert.equal(doc.schedule.runsToday.reservedUnits, 0);
  assert.equal(doc.schedule.runsToday.count, 0, 'manual run never increments unattended run count');
  await assert.rejects(() => life.explore({ requestId: 'm-2', authorizePaidModel: false }), (e) => e.code === 'zy/conflict');
  // scheduled due without paid approval → skipped run, zero model calls
  await life.updateSchedule({ mode: 'custom', custom: { intervalMinutes: 60 }, budget: { maxModelUnitsPerDay: 5 }, timeWindow: { startHour: 0, endHour: 24 } });
  await store.mutate((d) => { d.schedule.nextRunAt = '2026-12-26T03:00:00.000Z'; });
  const tick = await life.tick();
  assert.equal(tick.ran, false);
  assert.equal(tick.reason, 'paid-model-not-approved');
  assert.equal(calls, 1, 'only the manual call happened');
  assert.equal(tick.run.status, 'done');
  assert.equal(tick.run.result, 'skipped');
  assert.equal(tick.run.authorization ?? null, null);
});

function writeSession(dir, { id, preset, messages, mtimeMs }) {
  const d = path.join(dir, 'sessions', '--workspace--', `session-${id}`);
  fs.mkdirSync(d, { recursive: true });
  const lines = [JSON.stringify({ type: 'session', version: 4, id: `session-${id}`, createdAt: mtimeMs, cwd: '/tmp/ws', agentPreset: preset })];
  for (const m of messages) {
    if (m.role === 'user') {
      lines.push(JSON.stringify({ type: 'user/message', seq: lines.length, time: m.at, data: { id: m.id, role: 'user', source: { kind: m.sourceKind ?? 'user' }, content: [{ type: 'text', text: m.text }] } }));
    } else {
      lines.push(JSON.stringify({ type: 'assistant/message', seq: lines.length, time: m.at, data: { turn: 1, step: 1, message: { id: m.id, role: 'assistant', content: [{ type: 'text', text: m.text }, { type: 'tool-call', name: 'zy_read', arguments: '{}' }] }, usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } } }));
    }
  }
  const file = path.join(d, 'session.v4.jsonl.zstd');
  fs.writeFileSync(file, zlib.zstdCompressSync(Buffer.from(lines.join('\n') + '\n')));
  fs.utimesSync(file, new Date(mtimeMs), new Date(mtimeMs));
}

test('recent chat context: reads only companion chat, redacts sensitive data, bounds items with evidence ids, feeds MemOS query; leak gate blocks PII/verbatim', async () => {
  const dir = tmp();
  const nowMs = Date.parse('2026-12-26T03:00:00.000Z');
  writeSession(dir, { id: 'aaaa1111-0000-4000-8000-000000000001', preset: 'dsh-go-companion', mtimeMs: nowMs - 3600e3, messages: [
    { role: 'user', id: 'u1', at: nowMs - 3500e3, text: '帮我看看苹果15二手价格，我邮箱 test.person@example.com 手机 13800138000' },
    { role: 'assistant', id: 'a1', at: nowMs - 3400e3, text: '好的，我可以帮你查一下苹果15的二手行情价格范围。' },
  ] });
  writeSession(dir, { id: 'bbbb2222-0000-4000-8000-000000000002', preset: 'dsh-go-companion', mtimeMs: nowMs - 7200e3, messages: [
    { role: 'user', id: 'u2', at: nowMs - 7100e3, text: '今天阳江天气怎么样，要不要带伞' },
    { role: 'assistant', id: 'a2', at: nowMs - 7000e3, text: '阳江今天多云转晴，气温 18 到 24 度。' },
  ] });
  writeSession(dir, { id: 'cccc3333-0000-4000-8000-000000000003', preset: 'zy-analysis', mtimeMs: nowMs - 1000e3, messages: [
    { role: 'user', id: 'u3', at: nowMs - 900e3, text: '这是工作分析会话里的私密内容 apple 价格 不应进入 chat context 12345678' },
  ] });
  writeSession(dir, { id: 'dddd4444-0000-4000-8000-000000000004', preset: 'dsh-go-companion', mtimeMs: nowMs - 100e3, messages: [
    { role: 'user', id: 'u4', at: nowMs - 90e3, sourceKind: 'plugin:dsh-go-bridge', text: 'plugin notice 不应进入上下文' },
    { role: 'user', id: 'u5', at: nowMs - 80e3, text: '<system-reminder>runtime hidden</system-reminder> 只看真实用户消息' },
  ] });
  const ctx = loadRecentChatContext({ home: dir, instruction: '关注苹果手机 二手 价格', goals: [], nowMs });
  assert.equal(ctx.available, true);
  assert.ok(ctx.items.length >= 2);
  assert.ok(ctx.items.every((i) => i.evidenceId.startsWith('ctx-')));
  const allText = ctx.items.map((i) => i.text).join(' ');
  assert.ok(!allText.includes('test.person@example.com'), 'email redacted');
  assert.ok(!allText.includes('13800138000'), 'phone redacted');
  assert.ok(!allText.includes('工作分析会话'), 'zy-analysis work session excluded');
  assert.ok(!allText.includes('plugin notice'), 'plugin notices excluded');
  assert.ok(!allText.includes('runtime hidden'), 'system reminder stripped');
  assert.ok(ctx.items.some((i) => i.role === 'user' && i.text.includes('苹果15')));
  assert.ok(ctx.memoQuery.startsWith('关注苹果手机'), 'explicit instruction first in MemOS query');
  // leak gate
  assert.equal(queryLeakViolation('苹果15 二手 价格 2026', ctx.items), null);
  assert.equal(queryLeakViolation('我的邮箱 test.person@example.com', ctx.items), 'email');
  assert.equal(queryLeakViolation('13800138000', ctx.items), 'phone');
  assert.equal(queryLeakViolation('帮我看看苹果15二手价格', ctx.items), 'verbatim-recent-chat');
  assert.equal(queryLeakViolation('我的秘密密码是多少', ctx.items), 'sensitive-keyword');
  assert.ok(redactSensitive('key sk_test_abcdefghijklmnopqrstuvwxyz end').includes('[脱敏凭据]'));
  // degraded when no sessions dir
  const none = loadRecentChatContext({ home: path.join(dir, 'missing'), instruction: 'x' });
  assert.equal(none.available, false);
});

test('Chat evidence IDs follow actual messages; recent correction in a second session is not displaced by rank/ordinal',()=>{
  const dir=tmp(), nowMs=Date.parse('2026-12-29T00:00:00Z');
  const a='aaaa1111-0000-4000-8000-000000000001',b='aaaa1111-0000-4000-8000-000000000002';
  const old=Array.from({length:4},(_,i)=>({role:i%2?'assistant':'user',id:`a-${i}`,text:'稳定版 工具链 正式发行 检查清单 版本发布',at:nowMs-50000+i*1000}));
  writeSession(dir,{id:a,preset:'dsh-go-companion',mtimeMs:nowMs-40000,messages:old});
  const first=loadRecentChatContext({home:dir,instruction:'稳定版 工具链 正式发行 检查清单',nowMs});
  const stable=first.items.find(x=>x.messageIdShort==='a-3').evidenceId;
  const latest=Array.from({length:4},(_,i)=>({role:i%2?'assistant':'user',id:`b-${i}`,text:i===2?'更正：正式发行之外不推荐预览版。':'讨论版本',at:new Date(nowMs-9000+i*1000).toISOString()}));
  writeSession(dir,{id:b,preset:'dsh-go-companion',mtimeMs:nowMs-5000,messages:latest});
  const both=loadRecentChatContext({home:dir,instruction:'稳定版 工具链 正式发行 检查清单',nowMs});
  assert.equal(both.items.find(x=>x.messageIdShort==='a-3').evidenceId,stable);
  assert(both.items.some(x=>x.text.includes('更正：正式发行之外不推荐预览版')));
  assert.equal(new Set(both.evidenceIds).size,both.evidenceIds.length);
  assert(both.memoQuery.includes('更正'));
  assert(both.items.every(x=>x.at!==null));
});

test('context awareness in service: recentContext/evidence ids passed to generator; whyCreated may only cite existing evidence ids', async () => {
  const dir = tmp();
  const store = createZyStore({ home: dir, owner: 'owner' });
  let captured = null;
  const life = createZyLife({
    store,
    now: () => Date.parse('2026-12-26T03:00:00.000Z'),
    contextLoader: async () => ({ available: true, items: [{ evidenceId: 'ctx-01-abcd1234', role: 'user', text: '最近在看苹果15二手价格', at: null }], evidenceIds: ['ctx-01-abcd1234'], degradedReason: null }),
    generator: async (args) => {
      captured = args;
      const base = { summary: '苹果 15 二手行情近期动态摘要。', source: { url: 'https://example.org/iphone15', publishedAt: '2026-12-25' }, eventAt: '2026-12-25', verification: 'unverified', evidence: [{ ref: 'https://example.org/iphone15' }], valueScore: 0.8, topic: '数码', entity: 'iphone15-used' };
      return { budgetUsed: 2, items: [
        { ...base, title: '苹果 15 二手价格观察', whyCreated: '你近期在关注苹果 15 二手价格，这条行情可作参考（依据近期对话 ctx-01-abcd1234）。' },
        { ...base, title: '引用不存在证据的条目', entity: 'iphone15-badref', whyCreated: '（依据近期对话 ctx-99-deadbeef）' },
      ] };
    },
  });
  await fundManual(life);
  const res = await life.explore({ requestId: 'ctx-1' });
  assert.ok(captured, 'generator called');
  assert.equal(captured.recentContext.length, 1);
  assert.equal(captured.recentContext[0].evidenceId, 'ctx-01-abcd1234');
  assert.deepEqual(captured.contextEvidenceIds, ['ctx-01-abcd1234']);
  assert.equal(captured.contextAvailable, true);
  assert.equal(res.run.contextAvailable, true);
  assert.deepEqual(res.run.contextEvidenceIds, ['ctx-01-abcd1234']);
  const okItem = res.items.find((i) => i.title === '苹果 15 二手价格观察');
  assert.ok(okItem, 'valid item kept');
  assert.ok(okItem.whyCreated.includes('ctx-01-abcd1234'));
  assert.equal(res.items.some((i) => i.title === '引用不存在证据的条目'), false, 'unknown evidence ref stripped -> whyCreated empty -> rejected');
  assert.equal(res.run.filtered['invalid-evidence-ref'], 1);
});

// ---------------------------------------------------------------- round 6: growth model selection & Chat/Work loop

import { createHostModelInspector, normalizeGrowthSelection, classifySelectionCost } from '../bridge/dsh-go-bridge/lib/zy-life/model-adapter.js';
import { buildWorkBrief, nativeWorkRequestId, createMuseWorkAdapter } from '../bridge/dsh-go-bridge/lib/zy-life/work-adapter.js';
import { pendingReviewWorkSessions, createReview } from '../bridge/dsh-go-bridge/lib/companion/control-review.js';

test('model-adapter: selection normalization, registry availability, free/paid/unknown from trusted sources only', async () => {
  assert.deepEqual(normalizeGrowthSelection({ provider: 'p1', model: 'm1', reasoningEffort: 'low' }), { provider: 'p1', model: 'm1', reasoningEffort: 'low' });
  assert.equal(normalizeGrowthSelection(null), null);
  assert.throws(() => normalizeGrowthSelection({ provider: 'p1', model: 'm1', apiKey: 'x' }), /不支持字段/);
  assert.throws(() => normalizeGrowthSelection({ provider: 'p1' }), /provider\/model/);
  assert.throws(() => normalizeGrowthSelection({ provider: 'p 1', model: 'm1' }), /provider\/model/);

  // cost classification uses only trusted budget route / explicit classifier
  const sel = { provider: 'p1', model: 'grant-m' };
  assert.equal(classifySelectionCost(null, sel).costClass, 'unknown');
  assert.equal(classifySelectionCost({ route: { provider: 'p1', model: 'grant-m', meteredGrant: false } }, sel).costClass, 'free');
  assert.equal(classifySelectionCost({ route: { provider: 'p1', model: 'grant-m', meteredGrant: true } }, sel).costClass, 'paid');
  assert.equal(classifySelectionCost({ route: { provider: 'p1', model: 'grant-m', free: true } }, sel).costClass, 'free');
  assert.equal(classifySelectionCost({ route: { provider: 'p1', model: 'other' } }, sel).costClass, 'unknown');
  assert.equal(classifySelectionCost({ route: { provider: 'p1', model: 'grant-m', meteredGrant: true }, isAuthorized: () => false }, sel).costClass, 'unknown');
  assert.equal(classifySelectionCost({ route: { provider: 'p1', model: 'grant-m', meteredGrant: true, efforts: ['low'] } }, { provider: 'p1', model: 'grant-m', reasoningEffort: 'high' }).costClass, 'unknown');
  assert.equal(classifySelectionCost({ costClass: () => 'paid', route: { provider: 'p1', model: 'grant-m', free: true } }, sel).costClass, 'paid');
  assert.equal(classifySelectionCost({ chatRoutes: [{ provider: 'p1', model: 'grant-m', meteredGrant: true, efforts: ['low'] }] }, sel).costClass, 'paid');
  assert.equal(classifySelectionCost({ chatRoutes: [{ provider: 'p1', model: 'grant-m', meteredGrant: true, efforts: ['low'] }] }, { provider: 'p1', model: 'grant-m', reasoningEffort: 'high' }).costClass, 'unknown');

  let configMode = 'ok';
  const webCtx = { get(name) {
    if (name === 'llm') return {
      listProviders: () => [{ id: 'p1' }, { id: 'p2' }],
      listModels: async (provider) => provider === 'p1' ? [{ id: 'grant-m' }, { id: 'free-m' }, { id: 'broken' }] : [],
      resolveCallConfig: async (s) => { if (configMode === 'throw' || s.model === 'broken') throw new Error('route down'); return {}; },
    };
    if (name === 'zyResearchBudget') return {
      route: { provider: 'p1', model: 'grant-m', meteredGrant: true, efforts: ['low'] },
      isAuthorized: (s) => s.provider === 'p1' && s.model === 'grant-m' && (s.reasoningEffort === undefined || s.reasoningEffort === 'low'),
    };
    return undefined;
  } };
  const insp = createHostModelInspector({ webCtx, now: () => Date.parse('2026-12-26T03:00:00.000Z') });
  const none = await insp.inspect(null);
  assert.equal(none.configured, false);
  assert.equal(none.reason, 'growth-model-not-configured');
  const good = await insp.inspect({ provider: 'p1', model: 'grant-m', reasoningEffort: 'low' });
  assert.equal(good.available, true);
  assert.equal(good.costClass, 'paid');
  assert.equal(good.costSource, 'trusted-route-metered-grant');
  const notGranted = await insp.inspect({ provider: 'p1', model: 'free-m' });
  assert.equal(notGranted.available, true);
  assert.equal(notGranted.costClass, 'unknown', 'no trusted cost basis => unknown');
  const badModel = await insp.inspect({ provider: 'p1', model: 'nope' });
  assert.equal(badModel.available, false);
  assert.match(badModel.reason, /model-not-in-provider-catalog/);
  configMode = 'throw';
  const broken = await insp.inspect({ provider: 'p1', model: 'grant-m' });
  assert.equal(broken.available, false);
  assert.match(broken.reason, /model-unavailable/);
  const badProv = await insp.inspect({ provider: 'nope', model: 'grant-m' });
  assert.equal(badProv.available, false);
  assert.match(badProv.reason, /provider-not-registered/);
});

test('growth model policy: no implicit host default, no silent switch, explicit authorization per cost class, schedule needs unattended approval', async () => {
  const dir = tmp();
  const store = createZyStore({ home: dir, owner: 'owner' });
  let genArgs = null; let calls = 0;
  const gen = async (args) => { calls += 1; genArgs = args; return { budgetUsed: 2, items: [], usage: { calls: 2, totalTokens: 10 } }; };
  gen.requiresPaidModel = true;
  // inspector reflects the persisted selection (like the real host adapter)
  const inspector = { async inspect(sel) {
    if (!sel) return { configured: false, selection: null, available: false, costClass: 'unknown', reason: 'growth-model-not-configured' };
    if (sel.model === 'missing') return { configured: true, selection: sel, available: false, costClass: 'unknown', reason: 'model-not-in-provider-catalog' };
    if (sel.model === 'paid-m') return { configured: true, selection: sel, available: true, costClass: 'paid', costSource: 'trusted-route', reason: null };
    if (sel.model === 'unknown-m') return { configured: true, selection: sel, available: true, costClass: 'unknown', costSource: 'no-basis', reason: null };
    return { configured: true, selection: sel, available: true, costClass: 'free', costSource: 'trusted-free', reason: null };
  } };
  const life = createZyLife({ store, generator: gen, modelInspector: inspector, now: () => Date.parse('2026-12-26T03:00:00.000Z') });
  await fundManual(life);
  // null selection: manual rejected, schedule skipped, zero calls, never falls back to host default
  await assert.rejects(() => life.explore({ requestId: 'g0' }), (e) => e.code === 'zy/model-not-configured' && e.status === 409);
  await life.updateSchedule({ mode: 'custom', timeWindow: { startHour: 0, endHour: 24 }, budget: { maxModelUnitsPerDay: 9, maxRunsPerDay: 3 }, custom: { intervalMinutes: 60, maxRunsPerDay: 3, maxItemsPerRun: 2 }, approvals: { paidModel: true, unattendedRun: true } });
  await store.mutate((d) => { d.schedule.nextRunAt = '2026-12-26T03:00:00.000Z'; });
  const tick0 = await life.tick();
  assert.equal(tick0.ran, false);
  assert.equal(tick0.reason, 'growth-model-not-configured');
  assert.equal(calls, 0);
  // invalid model selection stored via PUT is rejected by shape; unavailable model returns clear reason, 0 calls
  await assert.rejects(() => life.updateSchedule({ growthModelSelection: { provider: 'p', model: 'm', token: 'x' } }), (e) => e.code === 'zy/invalid-request');
  await life.updateSchedule({ growthModelSelection: { provider: 'p', model: 'missing' } });
  const stMissing = await life.getSchedule();
  assert.equal(stMissing.growthModelStatus.available, false);
  assert.equal(stMissing.growthModelStatus.reason, 'model-not-in-provider-catalog');
  await assert.rejects(() => life.explore({ requestId: 'g1' }), (e) => e.code === 'zy/model-unavailable');
  assert.equal(calls, 0);
  // paid model: manual requires explicit this-time authorization
  await life.updateSchedule({ growthModelSelection: { provider: 'p', model: 'paid-m' } });
  const stPaid = await life.getSchedule();
  assert.equal(stPaid.growthModelStatus.costClass, 'paid');
  assert.equal(stPaid.growthModelStatus.available, true);
  await assert.rejects(() => life.explore({ requestId: 'g2' }), (e) => e.code === 'zy/model-authorization-required' && e.status === 409);
  assert.equal(calls, 0);
  const paidRun = await life.explore({ requestId: 'g3', authorizePaidModel: true });
  assert.equal(paidRun.run.result, 'ok');
  assert.equal(calls, 1);
  assert.deepEqual(genArgs.modelSelection, { provider: 'p', model: 'paid-m' });
  assert.equal(paidRun.run.growthModel.selection.model, 'paid-m');
  assert.equal(paidRun.run.growthModel.costClass, 'paid');
  assert.equal(paidRun.run.authorization, 'manual-explicit-paid');
  // unknown cost: requires both explicit flags
  await life.updateSchedule({ growthModelSelection: { provider: 'p', model: 'unknown-m' } });
  await assert.rejects(() => life.explore({ requestId: 'g4', authorizePaidModel: true }), (e) => e.code === 'zy/model-cost-unknown');
  assert.equal(calls, 1);
  await assert.rejects(life.explore({requestId:'wrong-scope',budgetUnits:3,authorizePaidModel:true,authorizeUnknownCost:true,
    approvalScope:{provider:'wrong',model:'wrong',costClass:'unknown',budgetUnits:3}}),{code:'zy/approval-changed'});
  assert.equal((await life.lookupExplore('wrong-scope')).state,'absent');
  const unknownRun = await life.explore({ requestId: 'g5', authorizePaidModel: true, authorizeUnknownCost: true });
  assert.equal(unknownRun.run.result, 'ok');
  assert.equal(genArgs.modelSelection.model, 'unknown-m');
  assert.equal(unknownRun.run.authorization, 'manual-explicit-unknown-cost');
  // free model works without paid flags; still limited by per-run cap & schedule quota
  await life.updateSchedule({ growthModelSelection: { provider: 'p', model: 'free-m' } });
  const freeRun = await life.explore({ requestId: 'g6' });
  assert.equal(freeRun.run.result, 'ok');
  assert.equal(freeRun.run.growthModel.costClass, 'free');
  assert.equal(freeRun.run.authorization, 'manual-explicit-owner-request');
  // scheduled paid model requires approvals.paidModel AND approvals.unattendedRun
  await life.updateSchedule({ growthModelSelection: { provider: 'p', model: 'paid-m' }, approvals: { paidModel: true, unattendedRun: false } });
  await store.mutate((d) => { d.schedule.nextRunAt = '2026-12-26T03:00:00.000Z'; });
  const tickNoUnattended = await life.tick();
  assert.equal(tickNoUnattended.ran, false);
  assert.equal(tickNoUnattended.reason, 'paid-authorization-required');
  await life.updateSchedule({ approvals: { paidModel: true, unattendedRun: true } });
  await store.mutate((d) => { d.schedule.nextRunAt = '2026-12-26T03:00:00.000Z'; });
  const tickOk = await life.tick();
  assert.equal(tickOk.ran, true);
  assert.equal(genArgs.modelSelection.model, 'paid-m');
  await life.updateSchedule({growthModelSelection:{provider:'p',model:'unknown-m'}});
  assert.equal((await life.getSchedule()).approvals.paidModel,false);
  // generator module must no longer read agentDefaultModel (no implicit host default)
  const src = fs.readFileSync(new URL('../bridge/dsh-go-bridge/lib/zy-life/generator.js', import.meta.url), 'utf8');
  assert.equal(src.includes("get('agentDefaultModel')"), false);
  assert.equal(src.includes('resolveSelection'), false);
});

test('atomic workLink: submitting placeholder + single active link, native-index rescue, unconfirmed vs retriable, unique taskId upsert', async () => {
  const dir = tmp();
  const store = createZyStore({ home: dir, owner: 'owner' });
  let release; const gate = new Promise((r) => { release = r; });
  let adapterCalls = 0; let seenNative = [];
  let behavior = 'normal';
  const adapter = {
    async createWork(args) {
      adapterCalls += 1; seenNative.push(args.nativeRequestId);
      if (behavior === 'normal') { await gate; return { taskId: 'task-1', status: 'submitted', workSessionId: 'ws-1' }; }
      if (behavior === 'throw-but-accepted') { throw Object.assign(new Error('network reset'), { code: 'zy/work-unconfirmed' }); }
      if (behavior === 'unconfirmed') { throw Object.assign(new Error('no accept'), { code: 'zy/work-unconfirmed' }); }
      if (behavior === 'retriable') { throw Object.assign(new Error('budget temp'), { code: 'zy/work-unavailable' }); }
      return null;
    },
    async findWorkByRequest({ nativeRequestId }) { return behavior === 'throw-but-accepted' ? { taskId: 'task-1', status: 'submitted', workSessionId: 'ws-1', requestId: nativeRequestId } : null; },
    async getWork() { return { status: 'completed', summary: 'ok' }; },
  };
  const life = createZyLife({ store, generator: mockGenerator(), workAdapter: adapter, now: () => Date.parse('2026-12-26T03:00:00.000Z') });
  const { goal } = await life.createGoal({ title: '原子占位测试目标' });
  const p1 = life.goalToWork(goal.id, { requestId: 'w-1' });
  for (let i = 0; i < 50; i += 1) { const d = await store.read(); if (d.workLinks.some((l) => l.status === 'submitting')) break; await new Promise((r) => setTimeout(r, 5)); }
  let doc = await store.read();
  assert.equal(doc.workLinks.length, 1);
  assert.equal(doc.workLinks[0].status, 'submitting');
  assert.equal(doc.workLinks[0].taskId, null);
  assert.ok(doc.workLinks[0].nativeRequestId.length >= 8);
  // concurrent duplicate submits (different requestId) do not create another link or dispatch
  const dup1 = await life.goalToWork(goal.id, { requestId: 'w-1-dup' });
  assert.equal(dup1.deduplicated, true);
  assert.equal(dup1.work.id, doc.workLinks[0].id);
  assert.equal(dup1.pending, true);
  assert.equal(adapterCalls, 1);
  release();
  const bound = await p1;
  assert.equal(bound.work.taskId, 'task-1');
  assert.equal(bound.work.status, 'submitted');
  doc = await store.read();
  assert.equal(doc.workLinks.length, 1, 'no duplicate workLink');
  const g = doc.goals.find((x) => x.id === goal.id);
  assert.equal(g.works.length, 1);
  assert.equal(g.works[0].taskId, 'task-1');
  // same requestId after completion returns same link dedup
  const again = await life.goalToWork(goal.id, { requestId: 'w-1' });
  assert.equal(again.deduplicated, true);
  assert.equal(adapterCalls, 1);

  // rescue: adapter threw unconfirmed but native index already accepted -> bind existing native task, no retry dispatch
  behavior = 'throw-but-accepted';
  const { goal: g2 } = await life.createGoal({ title: '救援目标' });
  const rescued = await life.goalToWork(g2.id, { requestId: 'w-2' });
  assert.equal(rescued.work.taskId, 'task-1');
  assert.equal(rescued.deduplicated, false);
  doc = await store.read();
  const l2 = doc.workLinks.find((l) => l.refId === g2.id);
  assert.equal(l2.status, 'submitted');
  assert.equal(l2.taskId, 'task-1');

  // unconfirmed (not accepted): link marked unconfirmed; retry returns existing unconfirmed, no new dispatch
  behavior = 'unconfirmed';
  const { goal: g3 } = await life.createGoal({ title: '未确认目标' });
  const callsBefore = adapterCalls;
  await assert.rejects(() => life.goalToWork(g3.id, { requestId: 'w-3' }), (e) => e.code === 'zy/work-unconfirmed');
  doc = await store.read();
  const l3 = doc.workLinks.find((l) => l.refId === g3.id);
  assert.equal(l3.status, 'unconfirmed');
  const retryUnc = await life.goalToWork(g3.id, { requestId: 'w-3-retry' });
  assert.equal(retryUnc.deduplicated, true);
  assert.equal(retryUnc.work.status, 'unconfirmed');
  assert.equal(adapterCalls, callsBefore + 1, 'unconfirmed link is not blindly re-dispatched');

  // retriable failure: same link reused on retry with same stable native request key
  behavior = 'retriable';
  const { goal: g4 } = await life.createGoal({ title: '可重试目标' });
  await assert.rejects(() => life.goalToWork(g4.id, { requestId: 'w-4' }), (e) => e.code === 'zy/work-unavailable');
  doc = await store.read();
  const l4 = doc.workLinks.find((l) => l.refId === g4.id);
  assert.equal(l4.status, 'failed-retriable');
  const nativeKey = l4.nativeRequestId;
  behavior = 'normal';
  release = () => {};
  const retried = await life.goalToWork(g4.id, { requestId: 'w-4-retry' });
  assert.equal(retried.work.id, l4.id, 'retry reuses the same local link');
  assert.equal(retried.work.taskId, 'task-1');
  doc = await store.read();
  assert.equal(doc.workLinks.filter((l) => l.refId === g4.id).length, 1);
  assert.equal(seenNative[seenNative.length - 1], nativeKey, 'stable native request key reused on retry');
});

test('chatSessionId must be a real companion Chat session in owner scope; invalid/other-preset is rejected and never fabricated', async () => {
  const dir = tmp();
  const nowMs = Date.parse('2026-12-26T03:00:00.000Z');
  writeSession(dir, { id: 'aaaa1111-0000-4000-8000-000000000001', preset: 'dsh-go-companion', mtimeMs: nowMs - 3600e3, messages: [{ role: 'user', id: 'u1', at: nowMs - 3500e3, text: '真实 companion 对话' }] });
  writeSession(dir, { id: 'cccc3333-0000-4000-8000-000000000003', preset: 'zy-analysis', mtimeMs: nowMs - 1800e3, messages: [{ role: 'user', id: 'u3', at: nowMs - 1700e3, text: '工作会话' }] });
  const store = createZyStore({ home: dir, owner: 'owner' });
  let captured = [];
  const adapter = { async createWork(args) { captured.push(args); return { taskId: 'task-chat', status: 'submitted', workSessionId: 'ws-chat' }; }, async getWork() { return { status: 'completed', summary: 'ok' }; } };
  const life = createZyLife({ store, generator: mockGenerator(), workAdapter: adapter, dshHome: dir, now: () => nowMs });
  await fundManual(life);
  // valid companion session (with or without 'session-' prefix)
  const g1 = await life.createGoal({ title: '带真实Chat目标', chatSessionId: 'session-aaaa1111-0000-4000-8000-000000000001' });
  assert.equal(g1.goal.chatSessionId, 'session-aaaa1111-0000-4000-8000-000000000001');
  const w1 = await life.goalToWork(g1.goal.id, { requestId: 'cw-1' });
  assert.equal(captured[0].chatSessionId, 'session-aaaa1111-0000-4000-8000-000000000001');
  assert.equal(w1.work.chatSessionId, 'session-aaaa1111-0000-4000-8000-000000000001');
  // work-session preset rejected -> no original Chat, goal chatSessionId null + reason noted, Work still created with synthetic scope
  const g2 = await life.createGoal({ title: '非Chat会话目标', chatSessionId: 'session-cccc3333-0000-4000-8000-000000000003' });
  assert.equal(g2.goal.chatSessionId, null);
  assert.equal(g2.goal.chatRefRejected, 'not-a-companion-chat-session');
  await life.goalToWork(g2.goal.id, { requestId: 'cw-2' });
  assert.equal(captured[1].chatSessionId, undefined, 'no fabricated chat ref passed to Work');
  // non-existent / fake chat id rejected
  const g3 = await life.createGoal({ title: '假会话目标', chatSessionId: 'chat-demo-1' });
  assert.equal(g3.goal.chatSessionId, null);
  assert.equal(g3.goal.chatRefRejected, 'invalid-session-id-format');
  await life.goalToWork(g3.goal.id, { requestId: 'cw-3' });
  assert.equal(captured[2].chatSessionId, undefined);
  // discuss on item with fake chat id: rejected, discuss view notes rejection, item chatSessionId not set
  const feed = await life.explore({ requestId: 'cw-feed' });
  const item = feed.items[0];
  const disc = await life.feedbackFeedItem(item.id, 'discuss', { chatSessionId: 'session-cccc3333-0000-4000-8000-000000000003' });
  assert.equal(disc.chatSessionId, null);
  assert.equal(disc.discuss.chatSessionId, null);
  assert.equal(disc.discuss.chatRefRejected, 'not-a-companion-chat-session');
});

test('brief quality: structured objective/context/criteria carries user data & constraints to Work; review retry helper + active-agent admission', async () => {
  const brief = buildWorkBrief({ kind: 'goal', refId: 'goal-1', title: '帮我比较推荐', description: '候选 A ¥480/8GB，候选 B ¥560/16GB，预算 ¥550。后续：帮我比较推荐。' });
  for (const needle of ['目标 objective', '必要背景 context', '交付要求 criteria', '¥480/8GB', '¥560/16GB', '预算 ¥550', '逐一核对', '不得遗漏', '比较类问题', '硬性筛选条件', '超出预算的方案不得作为推荐首选']) {
    assert.ok(brief.includes(needle), `brief should include ${needle}`);
  }
  assert.ok(brief.length < 2600);
  // adapter passes the structured brief to muse research (captured) and looks up the row by stable key
  let capturedInput = null;
  const museTaskRoutes = {
    handle: async () => true,
    index: { get: async (key) => key === `zy-life\u0000${nativeWorkRequestId({ kind: 'goal', refId: 'goal-1', chatSessionId: 'session-real-1' })}` ? { taskId: 'task-brief', work: { sessionId: 'ws-brief' } } : null },
    research: async (input) => { capturedInput = input; return '已开始后台分析'; },
  };
  const webCtx = { get: (name) => name === 'zyResearchBudget' ? { reserve: async () => true } : undefined };
  const adapter = createMuseWorkAdapter({ webCtx, museTaskRoutes });
  const reqKey = nativeWorkRequestId({ kind: 'goal', refId: 'goal-1', chatSessionId: 'session-real-1' });
  const out = await adapter.createWork({ kind: 'goal', refId: 'goal-1', title: '帮我比较推荐', description: '候选 A ¥480/8GB，候选 B ¥560/16GB，预算 ¥550。后续：帮我比较推荐。', chatSessionId: 'session-real-1', nativeRequestId: reqKey });
  assert.equal(out.taskId, 'task-brief');
  assert.equal(capturedInput.requestId, reqKey);
  assert.ok(capturedInput.goal.includes('¥480/8GB') && capturedInput.goal.includes('预算 ¥550'));
  assert.ok(capturedInput.goal.startsWith('【目标 objective】'));
  assert.equal(await adapter.findWorkByRequest({ kind: 'goal', refId: 'goal-1', chatSessionId: 'session-real-1', nativeRequestId: reqKey }).then((r) => r.taskId), 'task-brief');
  assert.equal(await adapter.findWorkByRequest({ kind: 'goal', refId: 'goal-x', chatSessionId: 'session-real-1' }), null);

  // review retry: reuse createReview; inactive chat agent => review stays unset (pending retry), active agent => queued once
  let active = false; const followups = [];
  const rows = [{ key: 'k1', taskId: 'task-1', research: true, goal: '比较 A/B', chat: { sessionId: 'chat-1', scope: 'zy-life' }, work: { sessionId: 'ws-1' }, review: undefined, reviewId: null }];
  const index = {
    list: async () => rows,
    mutate: async (fn) => fn({ tasks: rows }),
  };
  // Complex result (long receipt) keeps the model-review path; simple verified results now use deterministic receipts.
  const liveView = async () => ({ status: 'completed', outcome: 'done', receipt: { summary: 'A 更合适，B 超预算 10 元。' + '详细复核说明。'.repeat(120) } });
  const ctx = {
    get(name) {
      if (name === 'agents') return { get: (sid) => sid === 'chat-1' && active ? { session: { id: 'chat-1' }, model: { current: () => ({ provider: 'p', model: 'm' }) }, followup: (msg) => followups.push(msg) } : undefined };
      if (name === 'agentPresets') return { presetForSession: () => 'dsh-go-companion' };
      if (name === 'zyResearchBudget') return { review: async () => true };
      return undefined;
    },
  };
  const onEnd = createReview(ctx, index, liveView);
  assert.deepEqual(pendingReviewWorkSessions(rows), ['ws-1']);
  await onEnd('ws-1');
  assert.equal(rows[0].review, undefined, 'inactive chat agent: no review admitted yet');
  assert.equal(followups.length, 0);
  assert.deepEqual(pendingReviewWorkSessions(rows), ['ws-1'], 'still pending retry');
  active = true;
  await onEnd('ws-1');
  assert.equal(rows[0].review, 'queued');
  assert.ok(rows[0].reviewId);
  assert.equal(followups.length, 1);
  assert.ok(followups[0].content[0].text.includes('比较 A/B') || followups[0].content[0].text.includes('A 更合适'));
  assert.deepEqual(pendingReviewWorkSessions(rows), [], 'queued row not retried');
  await onEnd('ws-1');
  assert.equal(followups.length, 1, 'no duplicate review delivery');
});

// ---------------------------------------------------------------- round 7: growth model/budget propagation & workLink reconciliation

import { applyApprovedSelection } from '../bridge/dsh-go-bridge/lib/companion/control-model.js';
import { buildGrowthWorkSnapshot, growthSnapshotPolicy } from '../bridge/dsh-go-bridge/lib/zy-life/model-adapter.js';
import { createMuseTaskRoutes } from '../bridge/dsh-go-bridge/lib/muse-tasks.js';

test('growth snapshot helpers: stable binding to owner/run/native key, policy rejects revoked model or approval', () => {
  const snap = buildGrowthWorkSnapshot({ owner: 'owner', runId: 'run-0007', nativeRequestId: 'zylife-goal-goal-0009-abcd1234', selection: { provider: 'p', model: 'm', reasoningEffort: 'low' }, costClass: 'paid', issuedAt: '2026-12-26T03:00:00.000Z' });
  assert.ok(snap.id.startsWith('gws-'));
  assert.equal(snap.owner, 'owner');
  assert.equal(snap.runId, 'run-0007');
  assert.equal(snap.nativeRequestId, 'zylife-goal-goal-0009-abcd1234');
  assert.equal(snap.maxTasks, 1);
  assert.deepEqual(snap.selection, { provider: 'p', model: 'm', reasoningEffort: 'low' });
  const snap2 = buildGrowthWorkSnapshot({ owner: 'owner', runId: 'run-0007', nativeRequestId: 'zylife-goal-goal-0009-abcd1234', selection: { provider: 'p', model: 'm', reasoningEffort: 'low' }, costClass: 'paid', issuedAt: '2026-12-26T03:00:00.000Z' });
  assert.equal(snap.id, snap2.id, 'id is deterministic for the same binding tuple');
  assert.equal(buildGrowthWorkSnapshot({ owner: 'owner', runId: 'r', nativeRequestId: 'zylife-x-1-abcd1234', selection: { provider: 'p' }, costClass: 'free' }), null);
  const schedule = { growthModelSelection: { provider: 'p', model: 'm', reasoningEffort: 'low' }, approvals: { paidModel: true, unattendedRun: false } };
  assert.deepEqual(growthSnapshotPolicy(snap, schedule), { ok: true });
  assert.equal(growthSnapshotPolicy(snap, { ...schedule, growthModelSelection: null }).reason, 'growth-model-changed-or-revoked');
  assert.equal(growthSnapshotPolicy(snap, { ...schedule, growthModelSelection: { provider: 'p', model: 'other' } }).reason, 'growth-model-changed-or-revoked');
  assert.equal(growthSnapshotPolicy(snap, { ...schedule, approvals: { paidModel: false, unattendedRun: false } }).reason, 'paid-approval-revoked');
  const unknownSnap = { ...snap, costClass: 'unknown' };
  assert.equal(growthSnapshotPolicy(unknownSnap, schedule).reason, 'unknown-cost-approval-revoked');
  assert.equal(growthSnapshotPolicy(unknownSnap,{...schedule,approvals:{paidModel:true,unattendedRun:true}}).ok,false);
  assert.deepEqual(growthSnapshotPolicy(unknownSnap, { ...schedule, approvals: { paidModel: true, unattendedRun: true,unknownCost:true } }), { ok: true });
  assert.deepEqual(growthSnapshotPolicy({ ...snap, costClass: 'free' }, { ...schedule, approvals: { paidModel: false, unattendedRun: false } }), { ok: true });
});

test('control-model applyApprovedSelection: explicit approved selection as per-session config, effort checked, unavailable/revoked throws with no select', async () => {
  const selected = [];
  const llm = {
    resolveModelInfo: async () => ({ reasoning: { efforts: [{ id: 'low' }, { id: 'medium' }] } }),
    resolveCallConfig: async (sel) => { if (sel.model === 'broken') throw new Error('route down'); return {}; },
  };
  const agent = { loopCtx: { get: (k) => (k === 'llm' ? llm : undefined) }, model: { select: (s) => selected.push(s) } };
  const routes = [{ provider: 'p', model: 'm', meteredGrant: true, efforts: ['low', 'medium'] }];
  const chosen = await applyApprovedSelection(agent, routes, { provider: 'p', model: 'm' });
  assert.deepEqual(chosen, { provider: 'p', model: 'm', reasoningEffort: 'low' });
  assert.deepEqual(selected[0], chosen);
  const chosenHigh = await applyApprovedSelection(agent, routes, { provider: 'p', model: 'm', reasoningEffort: 'medium' });
  assert.deepEqual(chosenHigh, { provider: 'p', model: 'm', reasoningEffort: 'medium' });
  await assert.rejects(() => applyApprovedSelection(agent, routes, { provider: 'p', model: 'm', reasoningEffort: 'high' }), /effort/);
  await assert.rejects(() => applyApprovedSelection(agent, routes, { provider: 'p', model: 'nope' }), /not in the approved route/);
  await assert.rejects(() => applyApprovedSelection(agent, [{ provider: 'p', model: 'm', meteredGrant: true, efforts: ['low'] }], { provider: 'p', model: 'broken' }), /not in the approved route/);
  await assert.rejects(() => applyApprovedSelection(agent, [{ provider: 'p', model: 'broken', meteredGrant: true, efforts: ['low'] }], { provider: 'p', model: 'broken' }), /route down/);
  await assert.rejects(() => applyApprovedSelection(agent, [], { provider: 'p', model: 'm' }), /not in the approved route/);
  assert.equal(selected.length, 2, 'rejections never call agent.model.select');
});

test('muse-tasks research per-task snapshot: applies approved growth selection on the Work agent, rejects revoked/exhausted/mismatch before prompt, never falls back to selectAnalysis', async () => {
  const dir = tmp();
  const selected = [];
  let promptCalls = 0; let followupCalls = 0;
  const llm = {
    resolveModelInfo: async () => ({ reasoning: { efforts: [{ id: 'low' }, { id: 'medium' }] } }),
    resolveCallConfig: async (sel) => { if (sel.model === 'down') throw new Error('adapter down'); return {}; },
  };
  const agent = { session: { id: 'ws-1' }, loopCtx: { get: (k) => (k === 'llm' ? llm : undefined) }, model: { select: (s) => selected.push(s) }, followup: () => { followupCalls += 1; } };
  let routesList = [{ provider: 'antdigital-maas', model: 'deepseek-v4.1-flash-1214', meteredGrant: true, efforts: ['low', 'medium'] }];
  const webCtx = { get(name) {
    if (name === 'sessionController') return {
      create: async (target) => ({ sessionId: 'ws-1', agentPreset: target.agentPreset }),
      resolveAgent: async () => ({ agent }),
      rename: async () => {},
      prompt: async () => { promptCalls += 1; return { accepted: true }; },
      events: async () => ({ records: [] }),
      state: async () => ({ cursor: 0, running: false, active: false }),
    };
    if (name === 'agentPresets') return { presetForSession: () => 'zy-analysis' };
    if (name === 'zyControlPolicy') return { enabled: true };
    if (name === 'zyResearchBudget') return { routes: async () => routesList, reserve: async () => true };
    if (name === 'workspaceRegistry') return { list: () => [{ id: 'ws-root' }] };
    return undefined;
  } };
  const taskRoutes = createMuseTaskRoutes(webCtx, { send: () => {}, readBody: async () => ({}), filePath: path.join(dir, 'muse-tasks.json') });
  const reserve = async () => true;
  const snap = buildGrowthWorkSnapshot({ owner: 'owner', runId: 'run-0001', nativeRequestId: 'zylife-goal-goal-0001-11112222', selection: { provider: 'antdigital-maas', model: 'deepseek-v4.1-flash-1214' }, costClass: 'paid', issuedAt: '2026-12-26T03:00:00.000Z' });
  const msg = await taskRoutes.research({
    chat: { sessionId: 'chat-x', scope: 'zy-life' }, requestId: snap.nativeRequestId, goal: '研究目标', depth: 'normal',
    taskModel: { snapshot: snap },
  }, reserve);
  assert.equal(msg, '已开始后台分析，可以继续聊天。');
  assert.equal(followupCalls, 1, 'native prompt submitted once');
  assert.deepEqual(selected[0], { provider: 'antdigital-maas', model: 'deepseek-v4.1-flash-1214', reasoningEffort: 'low' });
  const row = await taskRoutes.index.get(`zy-life\u0000${snap.nativeRequestId}`);
  assert.ok(row, 'native row created');
  assert.equal(row.growthSnapshotId, snap.id);
  assert.deepEqual(row.selection, selected[0]);
  // replay of the same snapshot id for another requestId is rejected as exhausted, before any prompt
  const replaySnap = { ...snap, nativeRequestId: 'zylife-goal-goal-0002-33334444' };
  await assert.rejects(() => taskRoutes.research({
    chat: { sessionId: 'chat-y', scope: 'zy-life' }, requestId: replaySnap.nativeRequestId, goal: '重放目标', depth: 'normal',
    taskModel: { snapshot: replaySnap },
  }, reserve), (e) => e.code === 'muse/model-snapshot-exhausted');
  // mismatched snapshot binding
  await assert.rejects(() => taskRoutes.research({
    chat: { sessionId: 'chat-z', scope: 'zy-life' }, requestId: 'zylife-goal-goal-0003-55556666', goal: '错配', depth: 'normal',
    taskModel: { snapshot: snap },
  }, reserve), (e) => e.code === 'muse/model-snapshot-mismatch');
  // authorization revoked (route list changed): rejected before prompt, explicit reason
  const snap2 = buildGrowthWorkSnapshot({ owner: 'owner', runId: 'run-0002', nativeRequestId: 'zylife-goal-goal-0004-77778888', selection: { provider: 'antdigital-maas', model: 'down' }, costClass: 'free', issuedAt: '2026-12-26T03:00:00.000Z' });
  routesList = [{ provider: 'antdigital-maas', model: 'other-model', meteredGrant: true, efforts: ['low'] }];
  await assert.rejects(() => taskRoutes.research({
    chat: { sessionId: 'chat-w', scope: 'zy-life' }, requestId: snap2.nativeRequestId, goal: '撤销', depth: 'normal',
    taskModel: { snapshot: snap2 },
  }, reserve), (e) => e.code === 'muse/model-not-authorized');
  assert.equal(await taskRoutes.index.get(`zy-life\u0000${snap2.nativeRequestId}`), undefined, 'no native row on rejection');
  assert.equal(followupCalls, 1, 'no extra prompt on rejected snapshots');
  // route authorized but model route config fails: rejected before prompt (fresh index so the
  // earlier pending row does not short-circuit admission)
  routesList = [{ provider: 'antdigital-maas', model: 'down', meteredGrant: true, efforts: ['low'] }];
  const taskRoutes2 = createMuseTaskRoutes(webCtx, { send: () => {}, readBody: async () => ({}), filePath: path.join(dir, 'muse-tasks-2.json') });
  await assert.rejects(() => taskRoutes2.research({
    chat: { sessionId: 'chat-v', scope: 'zy-life' }, requestId: snap2.nativeRequestId, goal: '不可用', depth: 'normal',
    taskModel: { snapshot: snap2 },
  }, reserve), (e) => e.code === 'muse/model-not-authorized' && /后台模型不可用/.test(e.message));
  assert.equal(followupCalls, 1);
  assert.equal(promptCalls, 0, 'HTTP prompt path never used for research');
});

test('growth delegation: goal from growth run carries approved snapshot to Work; revoked selection/approval or unavailable model fails before adapter; non-growth goal untouched', async () => {
  const dir = tmp();
  const store = createZyStore({ home: dir, owner: 'owner' });
  let inspectorAvailable = true;
  const inspector = { async inspect(sel) {
    if (!sel) return { configured: false, selection: null, available: false, costClass: 'unknown', reason: 'growth-model-not-configured' };
    if (!inspectorAvailable) return { configured: true, selection: sel, available: false, costClass: 'unknown', costSource: 'x', reason: 'model-unavailable: adapter down' };
    if (sel.model === 'free-m') return { configured: true, selection: sel, available: true, costClass: 'free', costSource: 'trusted-route-free', reason: null };
    return { configured: true, selection: sel, available: true, costClass: 'paid', costSource: 'trusted-route-metered-grant', reason: null };
  } };
  const gen = async () => ({ budgetUsed: 2, items: [{ title: '成长来源动态', summary: '用于快照贯穿测试的摘要。', whyCreated: '测试生成，附来源与证据。', source: { url: 'https://example.org/feed-r7', publishedAt: '2026-12-25' }, eventAt: '2026-12-25', verification: 'unverified', evidence: [{ ref: 'https://example.org/feed-r7' }], valueScore: 0.8, topic: 'ai', entity: 'growth-entity' }], usage: { calls: 2, inputTokens: 9, outputTokens: 3, totalTokens: 12 } });
  gen.requiresPaidModel = true;
  const adapterCalls = [];
  const adapter = {
    async createWork(args) { adapterCalls.push(args); return { taskId: `muse-r7-${adapterCalls.length}`, status: 'submitted', workSessionId: `ws-${adapterCalls.length}` }; },
    async getWork() { return { status: 'completed', summary: 'ok' }; },
  };
  const life = createZyLife({ store, generator: gen, workAdapter: adapter, modelInspector: inspector, now: () => Date.parse('2026-12-26T03:00:00.000Z') });
  await life.updateSchedule({ growthModelSelection: { provider: 'antdigital-maas', model: 'deepseek-v4.1-flash-1214' }, budget: { maxModelUnitsPerDay: 20 }, approvals: { paidModel: true, unattendedRun: true } });
  const run = await life.explore({ requestId: 'gr-1', authorizePaidModel: true });
  assert.equal(run.run.result, 'ok');
  assert.equal(run.run.growthModel.configured, true);
  assert.equal(run.run.growthModel.legacyInspector, false);
  const item = run.items[0];
  const { goal } = await life.createGoal({ title: '成长目标核实', description: '核实动态结论', source: { kind: 'idea', feedItemId: item.id } });
  const w = await life.goalToWork(goal.id, { requestId: 'gw-1' });
  assert.equal(adapterCalls.length, 1);
  const snap = adapterCalls[0].growthSnapshot;
  assert.ok(snap && snap.id.startsWith('gws-'));
  assert.equal(snap.owner, 'owner');
  assert.equal(snap.runId, run.run.id);
  assert.equal(snap.nativeRequestId, w.work.nativeRequestId);
  assert.deepEqual(snap.selection, { provider: 'antdigital-maas', model: 'deepseek-v4.1-flash-1214' });
  assert.equal(snap.costClass, 'paid');
  assert.equal(snap.maxTasks, 1);
  let doc = await store.read();
  assert.equal(doc.workLinks.find((l) => l.id === w.work.id).growthSnapshot.id, snap.id, 'snapshot persisted on workLink');
  // revoke growth model selection -> next growth-delegated goal fails clearly before adapter
  await life.updateSchedule({ growthModelSelection: null });
  const { goal: g2 } = await life.createGoal({ title: '撤销后目标', description: '不应委派', source: { kind: 'idea', feedItemId: item.id } });
  await assert.rejects(() => life.goalToWork(g2.id, { requestId: 'gw-2' }), (e) => e.code === 'zy/work-model-revoked' && e.status === 409 && e.details?.reason === 'growth-model-changed-or-revoked');
  assert.equal(adapterCalls.length, 1, 'no adapter dispatch after revocation');
  // selection restored but paid approval revoked -> rejected
  await life.updateSchedule({ growthModelSelection: { provider: 'antdigital-maas', model: 'deepseek-v4.1-flash-1214' }, approvals: { paidModel: false } });
  const { goal: g3 } = await life.createGoal({ title: '撤授权后目标', description: '不应委派', source: { kind: 'idea', feedItemId: item.id } });
  await assert.rejects(() => life.goalToWork(g3.id, { requestId: 'gw-3' }), (e) => e.code === 'zy/work-model-revoked' && e.details?.reason === 'paid-approval-revoked');
  assert.equal(adapterCalls.length, 1);
  // approvals restored but inspector says model unavailable -> explicit failure before adapter
  await life.updateSchedule({ approvals: { paidModel: true, unattendedRun: true } });
  inspectorAvailable = false;
  const { goal: g4 } = await life.createGoal({ title: '模型不可用目标', description: '不应委派', source: { kind: 'idea', feedItemId: item.id } });
  await assert.rejects(() => life.goalToWork(g4.id, { requestId: 'gw-4' }), (e) => e.code === 'zy/work-model-unavailable' && /adapter down/.test(e.message));
  assert.equal(adapterCalls.length, 1, 'no adapter dispatch when model unavailable');
  doc = await store.read();
  assert.equal(doc.workLinks.find((l) => l.refId === g4.id).status, 'failed-retriable');
  // non-growth goal keeps legacy path: no growthSnapshot passed
  const { goal: g5 } = await life.createGoal({ title: '普通手动目标', description: '用户主动发起' });
  await life.goalToWork(g5.id, { requestId: 'gw-5' });
  assert.equal(adapterCalls.length, 2);
  assert.equal(adapterCalls[1].growthSnapshot, undefined);
});

test('unified model quota ledger: remaining 0/1 reject, 2/3 reserve=min(3,remaining,cap), settle actual & release, free bounded, paid boolean auth never exceeds approved amount, manual additional recorded idempotently', async () => {
  const dir = tmp();
  const store = createZyStore({ home: dir, owner: 'owner' });
  let calls = 0; let lastArgs = null;
  const gen = async (args) => { calls += 1; lastArgs = args; return { budgetUsed: 2, items: [], usage: { calls: 2, inputTokens: 4, outputTokens: 2, totalTokens: 6 } }; };
  gen.requiresPaidModel = true;
  const life = createZyLife({ store, generator: gen, now: () => Date.parse('2026-12-26T03:00:00.000Z') });
  // remaining 0 and 1 -> explicit reject, zero model calls
  await life.updateSchedule({ budget: { maxModelUnitsPerDay: 0 } });
  await assert.rejects(() => life.explore({ requestId: 'q0' }), (e) => e.code === 'zy/model-budget-exhausted' && e.status === 409 && e.details?.remaining === 0 && e.details?.required === 2);
  await life.updateSchedule({ budget: { maxModelUnitsPerDay: 1 } });
  await assert.rejects(() => life.explore({ requestId: 'q1' }), (e) => e.code === 'zy/model-budget-exhausted' && e.details?.remaining === 1);
  assert.equal(calls, 0);
  // remaining 2 -> reserves 2 (not 3), settles actual 2, releases reservation
  await life.updateSchedule({ budget: { maxModelUnitsPerDay: 2 } });
  const r2 = await life.explore({ requestId: 'q2' });
  assert.equal(r2.run.reservedUnits, 2);
  assert.equal(lastArgs.budgetUnits, 2);
  assert.equal(r2.run.budgetUsed, 2);
  let doc = await store.read();
  assert.equal(doc.schedule.runsToday.modelUnits, 2);
  assert.equal(doc.schedule.runsToday.reservedUnits, 0);
  assert.equal(doc.reservations.find((x) => x.runId === r2.run.id).actualUnits, 2);
  await assert.rejects(() => life.explore({ requestId: 'q3' }), (e) => e.code === 'zy/model-budget-exhausted', 'remaining 0');
  // remaining 3 -> reserves 3, generator uses 2 -> 1 released; remaining 1 -> next rejects
  await life.updateSchedule({ budget: { maxModelUnitsPerDay: 5 } });
  const r4 = await life.explore({ requestId: 'q4' });
  assert.equal(r4.run.reservedUnits, 3);
  doc = await store.read();
  assert.equal(doc.schedule.runsToday.modelUnits, 4);
  assert.equal(doc.schedule.runsToday.reservedUnits, 0);
  await assert.rejects(() => life.explore({ requestId: 'q5' }), (e) => e.code === 'zy/model-budget-exhausted' && e.details?.remaining === 1);
  // unknown usage on failure -> conservative reserved upper bound consumed
  await life.updateSchedule({ budget: { maxModelUnitsPerDay: 10 } });
  const failing = createZyLife({ store, generator: async () => { throw new Error('boom'); }, now: () => Date.parse('2026-12-26T03:00:00.000Z') });
  const rf = await failing.explore({ requestId: 'q6' }).catch((e) => e);
  doc = await store.read();
  const failedRun = doc.runs.find((r) => r.requestId === 'q6');
  assert.equal(failedRun.budgetUsed, 3, 'unknown usage => conservative reserved bound');
  assert.equal(doc.schedule.runsToday.modelUnits, 7);
  assert.equal(doc.schedule.runsToday.reservedUnits, 0);

  // manual additional: explicit approvedAdditionalUnits recorded in same ledger, idempotent per requestId
  const store2 = createZyStore({ home: tmp(), owner: 'owner' });
  let calls2 = 0;
  const gen2 = async () => { calls2 += 1; return { budgetUsed: 2, items: [], usage: { calls: 2, totalTokens: 6 } }; };
  gen2.requiresPaidModel = true;
  const life2 = createZyLife({ store: store2, generator: gen2, now: () => Date.parse('2026-12-26T03:00:00.000Z') });
  await life2.updateSchedule({ budget: { maxModelUnitsPerDay: 4 } });
  const ra = await life2.explore({ requestId: 'qa', approvedAdditionalUnits: 2 });
  assert.equal(ra.run.reservedUnits, 3);
  let d2 = await store2.read();
  assert.equal(d2.schedule.runsToday.additions.length, 1);
  assert.equal(d2.schedule.runsToday.additions[0].requestId, 'qa');
  assert.equal(d2.schedule.runsToday.additions[0].units, 2);
  assert.equal(d2.schedule.runsToday.modelUnits, 2);
  // same requestId repeat is idempotent: no duplicate addition, same run
  const raAgain = await life2.explore({ requestId: 'qa', approvedAdditionalUnits: 2 });
  assert.equal(raAgain.deduplicated, true);
  assert.equal(raAgain.run.id, ra.run.id);
  d2 = await store2.read();
  assert.equal(d2.schedule.runsToday.additions.length, 1);
  // remaining = 4 + 2 - 2 = 4 -> next reserves 3, settles 2 -> remaining 2 -> next reserves 2 -> settles 2 -> 0 -> reject
  const rb = await life2.explore({ requestId: 'qb' });
  assert.equal(rb.run.reservedUnits, 3);
  const rc = await life2.explore({ requestId: 'qc' });
  assert.equal(rc.run.reservedUnits, 2);
  await assert.rejects(() => life2.explore({ requestId: 'qd' }), (e) => e.code === 'zy/model-budget-exhausted' && e.details?.remaining === 0);
  assert.equal(calls2, 3);

  // free model is bounded by the same approved amount; paid boolean authorization never exceeds it
  const store3 = createZyStore({ home: tmp(), owner: 'owner' });
  let calls3 = 0;
  const gen3 = async () => { calls3 += 1; return { budgetUsed: 2, items: [], usage: { calls: 2, totalTokens: 4 } }; };
  gen3.requiresPaidModel = true;
  const inspector = { async inspect(sel) { return sel.model === 'paid-m'
    ? { configured: true, selection: sel, available: true, costClass: 'paid', costSource: 'trusted-route', reason: null }
    : { configured: true, selection: sel, available: true, costClass: 'free', costSource: 'trusted-route-free', reason: null }; } };
  const life3 = createZyLife({ store: store3, generator: gen3, modelInspector: inspector, now: () => Date.parse('2026-12-26T03:00:00.000Z') });
  await life3.updateSchedule({ growthModelSelection: { provider: 'p', model: 'free-m' }, budget: { maxModelUnitsPerDay: 2 } });
  const f1 = await life3.explore({ requestId: 'f1' });
  assert.equal(f1.run.result, 'ok');
  assert.equal(f1.run.growthModel.costClass, 'free');
  await assert.rejects(() => life3.explore({ requestId: 'f2' }), (e) => e.code === 'zy/model-budget-exhausted', 'free model still bounded by approved amount/frequency');
  await life3.updateSchedule({ growthModelSelection: { provider: 'p', model: 'paid-m' }, budget: { maxModelUnitsPerDay: 4 } });
  const p1 = await life3.explore({ requestId: 'p1', authorizePaidModel: true });
  assert.equal(p1.run.result, 'ok');
  await assert.rejects(() => life3.explore({ requestId: 'p2', authorizePaidModel: true }), (e) => e.code === 'zy/model-budget-exhausted', 'paid authorization must not bypass approved amount');
  assert.equal(calls3, 2);
});

test('workLink restart reconciliation: accepted-before-bind restart binds same taskId & repairs projections, unique link, outcome writeback; absent/error keep pending; truthy-no-taskId rejected', async () => {
  const dir = tmp();
  const store = createZyStore({ home: dir, owner: 'owner' });
  const gen = mockGenerator();
  let probeMode = 'found'; let createCalls = [];
  const adapter = {
    async createWork(args) { createCalls.push(args); return { taskId: 'muse-retried-1', status: 'submitted', workSessionId: 'ws-retry' }; },
    async findWorkByRequest({ nativeRequestId }) {
      if (probeMode === 'error') throw new Error('native index unavailable');
      if (probeMode === 'found') return { taskId: 'muse-restarted-1', status: 'submitted', workSessionId: 'ws-restarted', requestId: nativeRequestId };
      return null;
    },
    async getWork(taskId) { return { taskId, status: 'completed', summary: taskId === 'muse-restarted-1' ? '重启救援后的任务结论：推荐 A' : '重试后的任务结论' }; },
  };
  const life = createZyLife({ store, generator: gen, workAdapter: adapter, now: () => Date.parse('2026-12-26T03:00:00.000Z') });
  await fundManual(life);
  const { items } = await life.explore({ requestId: 'wr-feed' });
  const { goal } = await life.createGoal({ title: '重启对账目标', description: '故障注入：原生受理后本地绑定前进程退出', source: { kind: 'idea', feedItemId: items[0].id } });
  const nativeKey = nativeWorkRequestId({ kind: 'goal', refId: goal.id, chatSessionId: null });
  // simulate crash window: placeholder persisted as submitting, native accepted, local never bound
  await store.mutate((d) => {
    d.counters.work = 1;
    d.workLinks.unshift({ id: 'work-0001', kind: 'goal', refId: goal.id, title: goal.title, taskId: null, status: 'submitting', nativeRequestId: nativeKey, workSessionId: null, chatSessionId: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), submittedAt: null, boundAt: null, outcome: null });
  });
  // restart: new service instance; startup recovery reconciles against native index
  const lifeRestarted = createZyLife({ store, generator: gen, workAdapter: adapter, now: () => Date.parse('2026-12-26T03:00:00.000Z') });
  const rec = await lifeRestarted.reconcileWorkLinks();
  assert.equal(rec.checked, 1);
  assert.equal(rec.bound, 1);
  assert.equal(createCalls.length, 0, 'reconcile never re-dispatches');
  let doc = await store.read();
  let link = doc.workLinks.find((l) => l.id === 'work-0001');
  assert.equal(link.taskId, 'muse-restarted-1');
  assert.equal(link.status, 'submitted');
  assert.equal(link.workSessionId, 'ws-restarted');
  assert.ok(link.boundAt);
  assert.equal(doc.workLinks.filter((l) => l.refId === goal.id).length, 1, 'unique link');
  const g = doc.goals.find((x) => x.id === goal.id);
  assert.ok(g.works.some((w) => w.taskId === 'muse-restarted-1'), 'goal projection repaired');
  assert.equal(doc.feedItems.find((i) => i.id === items[0].id).linkedTaskIds.includes('muse-restarted-1'), true, 'feed projection repaired');
  // repeated reconcile is a no-op
  const rec2 = await lifeRestarted.reconcileWorkLinks();
  assert.equal(rec2.checked, 0);
  assert.equal(rec2.bound, 0);
  doc = await store.read();
  assert.equal(doc.workLinks.filter((l) => l.refId === goal.id).length, 1);
  // outcome still writes back after rescue
  const synced = await lifeRestarted.syncWorkOutcome({ goalId: goal.id, taskId: 'muse-restarted-1', requestId: 'sync-rescued' });
  assert.equal(synced.pending, false);
  assert.ok((await lifeRestarted.getGoal(goal.id)).evidence.some((e) => e.kind === 'work' && e.taskId === 'muse-restarted-1' && e.text.includes('推荐 A')));

  // absent: keeps explicit unconfirmed with probe metadata, no blind dispatch; explicit retry=true re-dispatches with same key/link
  const { goal: g2 } = await life.createGoal({ title: '未受理目标', description: 'probe absent then explicit retry' });
  const key2 = nativeWorkRequestId({ kind: 'goal', refId: g2.id, chatSessionId: null });
  await store.mutate((d) => {
    d.counters.work += 1;
    d.workLinks.unshift({ id: `work-${String(d.counters.work).padStart(4, '0')}`, kind: 'goal', refId: g2.id, title: g2.title, taskId: null, status: 'submitting', nativeRequestId: key2, workSessionId: null, chatSessionId: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), submittedAt: null, boundAt: null, outcome: null });
  });
  probeMode = 'absent';
  const recAbsent = await lifeRestarted.reconcileWorkLinks();
  assert.equal(recAbsent.pending, 1);
  doc = await store.read();
  let l2 = doc.workLinks.find((l) => l.refId === g2.id);
  assert.equal(l2.status, 'unconfirmed');
  assert.equal(l2.taskId, null);
  assert.equal(l2.probe.result, 'not-found');
  assert.equal(createCalls.length, 0);
  // default goalToWork on unconfirmed (no retry) probes again, stays pending, no dispatch
  const pendingRes = await lifeRestarted.goalToWork(g2.id, { requestId: 'wr-pending' });
  assert.equal(pendingRes.pending, true);
  assert.equal(createCalls.length, 0);
  // explicit retry=true after confirming absent: same link + same native key dispatched once
  const retried = await lifeRestarted.goalToWork(g2.id, { requestId: 'wr-retry', retry: true });
  assert.equal(createCalls.length, 1);
  assert.equal(createCalls[0].nativeRequestId, key2, 'same stable native request key reused');
  assert.equal(retried.work.id, l2.id, 'same local link reused');
  assert.equal(retried.work.taskId, 'muse-retried-1');
  doc = await store.read();
  assert.equal(doc.workLinks.filter((l) => l.refId === g2.id).length, 1, 'unique link after retry');

  // probe error: keeps pending/unconfirmed with probe-error, no dispatch
  const { goal: g3 } = await life.createGoal({ title: '探测异常目标', description: 'native index down' });
  await store.mutate((d) => {
    d.counters.work += 1;
    d.workLinks.unshift({ id: `work-${String(d.counters.work).padStart(4, '0')}`, kind: 'goal', refId: g3.id, title: g3.title, taskId: null, status: 'unconfirmed', nativeRequestId: nativeWorkRequestId({ kind: 'goal', refId: g3.id, chatSessionId: null }), workSessionId: null, chatSessionId: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), submittedAt: null, boundAt: null, outcome: null });
  });
  probeMode = 'error';
  const recErr = await lifeRestarted.reconcileWorkLinks();
  assert.equal(recErr.errors, 1);
  doc = await store.read();
  const l3 = doc.workLinks.find((l) => l.refId === g3.id);
  assert.equal(l3.status, 'unconfirmed');
  assert.equal(l3.taskId, null);
  assert.equal(l3.probe.result, 'probe-error');
  assert.equal(createCalls.length, 1, 'no dispatch on probe error');

  // truthy adapter return without a real taskId is rejected, link becomes failed-retriable (no blind success)
  const weirdAdapter = { async createWork() { return { ok: true, taskId: '' }; }, async findWorkByRequest() { return null; }, async getWork() { return { status: 'completed' }; } };
  const lifeWeird = createZyLife({ store, generator: gen, workAdapter: weirdAdapter, now: () => Date.parse('2026-12-26T03:00:00.000Z') });
  const { goal: g4 } = await life.createGoal({ title: '异常返回目标', description: 'truthy without taskId' });
  await assert.rejects(() => lifeWeird.goalToWork(g4.id, { requestId: 'wr-weird' }), (e) => e.code === 'zy/work-unavailable');
  doc = await store.read();
  const l4 = doc.workLinks.find((l) => l.refId === g4.id);
  assert.equal(l4.taskId, null);
  assert.equal(l4.status, 'failed-retriable');
});

test('review delivery confirmation & active-Chat admission: native notice+assistant reply => delivered; queued/unconfirmed checked in events first (no duplicate enqueue); inactive Chat retried later once; unconfirmed absent re-admitted once', async () => {
  const dir = tmp();
  const eventsByChat = {
    'chat-2': [
      { seq: 0, type: 'turn/start', data: {turn: 1} },
    { seq: 1, type: 'user/message', data: { id: 'rv-2', source: { kind: 'plugin:dsh-go-bridge', form: 'notice' } } },
      { seq: 2, type: 'assistant/message', data: { turn: 1, message: { id: 'am-2', content: [{ type: 'text', text: '复核结论：推荐 A（¥480/8GB），B 超预算 ¥10。' }] } } },
    { seq: 3, type: 'turn/end', data: {turn: 1, reason: {kind:'completed'}} },
    ],
    'chat-4': [{ seq: 1, type: 'user/message', data: { id: 'rv-4', source: { kind: 'plugin:dsh-go-bridge', form: 'notice' } } }],
    'chat-3': [],
    'chat-1': [],
  };
  const workEvents = (promptRequestId) => [
    { seq: 1, type: 'agent/inbox/spliced', data: { inserted: [{ id: promptRequestId, role: 'user', source: { kind: 'plugin:dsh-go-bridge', plugin: 'dsh-go-bridge', form: 'notice' } }] } },
    { seq: 2, type: 'turn/start', data: { turn: 1 } },
    { seq: 3, type: 'assistant/message', data: { turn: 1, message: { id: 'am-w', content: [{ type: 'text', text: 'Work 结论：A 更合适。' + '复杂复核细节。'.repeat(120) }] } } },
    { seq: 4, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ];
  const makeRow = (key, taskId, chatId, workSessionId, extra = {}) => ({
    taskId, key, requestId: `req-${taskId}`, chat: { sessionId: chatId, scope: 'zy-life' }, research: true,
    selection: { provider: 'p', model: 'm' }, goal: `目标 ${taskId}`, title: `t-${taskId}`,
    work: { sessionId: workSessionId, promptRequestId: `prompt-${taskId}`, created: true }, phase: 'submitted',
    anchorSeq: 1, lastStatus: 'completed', lastOutcome: 'completed', lastError: null,
    createdAtMs: 1, updatedAtMs: 1, ...extra,
  });
  const rows = [
    makeRow('k1', 'task-1', 'chat-1', 'ws-1'),
    makeRow('k2', 'task-2', 'chat-2', 'ws-2', { review: 'queued', reviewId: 'rv-2' }),
    makeRow('k3', 'task-3', 'chat-3', 'ws-3', { review: 'unconfirmed', reviewId: 'rv-3' }),
    makeRow('k4', 'task-4', 'chat-4', 'ws-4', { review: 'queued', reviewId: 'rv-4' }),
  ];
  const indexPath = path.join(dir, 'muse-tasks.json');
  fs.writeFileSync(indexPath, JSON.stringify({ v: 1, tasks: rows }));
  let activeChats = new Set();
  const followups = [];
  const budgetReviewCalls = [];
  const webCtx = { get(name) {
    if (name === 'agents') return { get: (sid) => activeChats.has(sid) ? { session: { id: sid }, model: { current: () => ({ provider: 'p', model: 'm' }) }, followup: (msg) => followups.push({ sid, msg }) } : undefined };
    if (name === 'agentPresets') return { presetForSession: (s) => (String(s?.id ?? '').startsWith('ws') ? 'zy-analysis' : 'dsh-go-companion') };
    if (name === 'zyResearchBudget') return { review: async (taskId) => { budgetReviewCalls.push(taskId); return true; } };
    if (name === 'sessionController') return {
      events: async ({ address }) => { const events=String(address.sessionId).startsWith('ws') ? workEvents(`prompt-${address.sessionId.replace('ws-', 'task-')}`) : (eventsByChat[address.sessionId] ?? []);return {cursor:events.at(-1)?.seq??-1,records:events.map(event=>({event})),hasMore:false}; },
      state: async ({sessionId}) => ({ cursor:String(sessionId).startsWith('ws')?4:(eventsByChat[sessionId]?.at(-1)?.seq??-1), running:false, active:activeChats.has(sessionId), queue:activeChats.has(sessionId)?followups.filter(f=>f.sid===sessionId&&!(eventsByChat[sessionId]??[]).some(e=>e.type==='user/message'&&e.data?.id===f.msg.id)).map(f=>({id:f.msg.id,placement:'queued',content:f.msg.content})):null, pendingInput:[] }),
    };
    if (name === 'zyControlPolicy') return { enabled: true };
    return undefined;
  } };
  const taskRoutes = createMuseTaskRoutes(webCtx, { send: () => {}, readBody: async () => ({}), filePath: indexPath });
  // 1) queued + native notice + assistant reply => delivered (not re-queued)
  assert.deepEqual(await taskRoutes.reconcileChatReviews('chat-2'), { checked: 1, delivered: 1, readmitted: 0 });
  let r2 = await taskRoutes.index.get('k2');
  assert.equal(r2.review, 'delivered');
  assert.equal(r2.deliveredMessageId, 'am-2');
  assert.ok(r2.deliveredAt);
  assert.equal(followups.length, 0);
  // 2) queued + notice present but no assistant reply yet => stays queued, no re-queue
  assert.deepEqual(await taskRoutes.reconcileChatReviews('chat-4'), { checked: 1, delivered: 0, readmitted: 0 });
  assert.equal((await taskRoutes.index.get('k4')).review, 'queued');
  assert.equal(followups.length, 0);
  // 3) unconfirmed + notice confirmed absent in readable native events => reset once for re-admission
  assert.deepEqual(await taskRoutes.reconcileChatReviews('chat-3'), { checked: 1, delivered: 0, readmitted: 1 });
  let r3 = await taskRoutes.index.get('k3');
  assert.equal(r3.review, null);
  assert.equal(r3.reviewId, null);
  assert.equal(r3.reviewReattempted, true);
  // second reconcile does not reset again (bounded)
  assert.deepEqual(await taskRoutes.reconcileChatReviews('chat-3'), { checked: 0, delivered: 0, readmitted: 0 });

  // 4) Chat inactive => retryReviews admits nothing and queues nothing
  await taskRoutes.retryReviews();
  assert.equal((await taskRoutes.index.get('k1')).review, undefined);
  assert.equal((await taskRoutes.index.get('k3')).review, null);
  assert.equal(followups.length, 0);
  assert.equal(budgetReviewCalls.length, 0);
  // 5) Chat active again (restart/reopen) => each pending row admitted once via createReview, real followup queued
  activeChats = new Set(['chat-1', 'chat-3']);
  await taskRoutes.retryReviews();
  const k1 = await taskRoutes.index.get('k1');
  const k3b = await taskRoutes.index.get('k3');
  assert.equal(k1.review, 'queued');
  assert.ok(k1.reviewId);
  assert.equal(k3b.review, 'queued');
  assert.ok(k3b.reviewId);
  assert.equal(followups.length, 2);
  assert.deepEqual(budgetReviewCalls.sort(), ['task-1', 'task-3']);
  // 6) repeated retry/turn does not duplicate queue (queued rows are reconciled by events first)
  await taskRoutes.retryReviews();
  assert.equal(followups.length, 2);
  // 7) once the original Chat records the review notice + assistant reply, status becomes delivered (same task/result, once)
  eventsByChat['chat-1'] = [
    { seq: 0, type: 'turn/start', data: {turn: 1} },
    { seq: 1, type: 'user/message', data: { id: k1.reviewId, source: { kind: 'plugin:dsh-go-bridge', form: 'notice' } } },
    { seq: 2, type: 'assistant/message', data: { turn: 1, message: { id: 'am-1', content: [{ type: 'text', text: '最终答复：推荐 A，B 超预算 ¥10 不可选。' }] } } },
    { seq: 3, type: 'turn/end', data: {turn: 1, reason: {kind:'completed'}} },
  ];
  assert.deepEqual(await taskRoutes.reconcileChatReviews('chat-1'), { checked: 1, delivered: 1, readmitted: 0 });
  const k1d = await taskRoutes.index.get('k1');
  assert.equal(k1d.review, 'delivered');
  assert.equal(k1d.deliveredMessageId, 'am-1');
  assert.equal(followups.length, 2, 'no duplicate delivery after confirmation');
  await taskRoutes.retryReviews();
  assert.equal(followups.length, 2);
});

test('same-day revisions require new evidence, retain identity and reject rollback',async()=>{
  const store=createZyStore({home:tmp(),owner:'reader'});
  const url='https://example.org/live';
  let version=1;
  const life=createZyLife({store,now:()=>Date.parse('2026-12-26T12:00Z'),generator:async()=>({
    budgetUsed:2,items:[{title:'版本 '+version,summary:'稳定版本已更新至 '+version,entity:'pkg',whyCreated:'追踪升级',
      source:{url,publishedAt:'2026-12-26'},newProgress:true,verification:'unverified',
      evidence:[{ref:url,quote:'stable release number '+version,fingerprint:String(version).repeat(64)}]}]
  })});
  await fundManual(life);
  const [item]=(await life.explore({requestId:'one'})).items;
  await life.feedbackFeedItem(item.id,'like');
  version=2;
  const next=await life.explore({requestId:'two'});
  assert.deepEqual(next.run.updatedItemIds,[item.id]);
  assert.equal((await life.explore({requestId:'two'})).deduplicated,true);
  version=1;
  assert.equal((await life.explore({requestId:'three'})).run.duplicates,1);
  const current=await life.getFeedItem(item.id);
  assert.equal(current.eventVersion,2);
  assert.equal(current.title,'版本 2');
  assert.equal(current.status.feedback,'like');
  assert.equal(current.status.read,false);
  assert.equal(current.unreadUpdate,true);
  await life.feedbackFeedItem(item.id,'read');
  assert.equal((await life.getFeedItem(item.id)).unreadUpdate,false);
  assert.equal((await life.listFeedItems()).items.length,1);
});

test('only opted-in verified goal updates enter the versioned inbox and newer instructions supersede negatives', async () => {
  const store = createZyStore({home:tmp(), owner:'inbox'});
  const url = 'https://example.org/releases';
  let version = 1;
  const life = createZyLife({store, now:()=>Date.parse('2026-12-26T12:00Z'), generator:async()=>({
    budgetUsed:2, items:[{title:'正式版 '+version, summary:'发布新版本 '+version, entity:'sdk', whyCreated:'跟踪',
      source:{url,publishedAt:'2026-12-26'}, newProgress:true, verification:'verified',
      evidence:[{ref:url,quote:'stable release number '+version,fingerprint:String(version).repeat(64),
        official:true,fetchedAt:'2026-12-26T11:00Z',publishedAt:'2026-12-26'}]}]
  })});
  await fundManual(life);
  const [item] = (await life.explore({requestId:'initial'})).items;
  assert.equal(item.pendingNotification, undefined);
  const {idea} = await life.feedItemToIdea(item.id, {requestId:'save'});
  await life.ideaToGoal(idea.id, {requestId:'track'});
  await life.feedbackFeedItem(item.id, 'dislike');
  version++;
  assert.equal((await life.explore({requestId:'ignored'})).run.dislikedSkipped, 1);
  await life.setFeedInstruction({text:'重新跟踪 SDK 的正式版发布'});
  await life.updateSchedule({approvals:{majorUpdates:true}});
  await life.explore({requestId:'new'});
  const changed = await life.getFeedItem(item.id);
  assert.equal(changed.eventVersion, 2);
  assert.equal(changed.pendingNotification?.eventVersion, 2);
  await assert.rejects(life.feedbackFeedItem(item.id,'read',{eventVersion:1}),e=>e.code==='zy/conflict');
  assert.equal((await life.getFeedItem(item.id)).unreadUpdate,true);
  await life.feedbackFeedItem(item.id, 'read');
  assert.equal((await life.getFeedItem(item.id)).pendingNotification, undefined);
});

test('a later same-day announcement updates one event and a previously unseen earlier report cannot roll it back',async()=>{
  const store=createZyStore({home:tmp(),owner:'announcements'});
  let hour=12;
  const life=createZyLife({store,now:()=>Date.parse('2026-12-27T20:00Z'),generator:async()=>{
    const url='https://example.org/news/'+hour;
    const publishedAt='2026-12-27T'+hour+':21:42Z';
    return {budgetUsed:2,items:[{title:'公告 '+hour,summary:'任务进展 '+hour,whyCreated:'持续追踪',
      source:{url,publishedAt},entity:'one-event',newProgress:true,verification:'verified',
      evidence:[{ref:url,official:true,quote:'A new milestone at '+hour,fingerprint:(hour+'').repeat(32),
        publishedAt,fetchedAt:'2026-12-27T20:00Z'}]}]};
  }});
  await fundManual(life);
  const [item]=(await life.explore({requestId:'start'})).items;
  hour=18;
  assert.equal((await life.explore({requestId:'finish'})).run.updated,1);
  hour=13;
  assert.equal((await life.explore({requestId:'late-arrival'})).run.updated,0);
  const updated=await life.getFeedItem(item.id);
  assert.equal(updated.eventVersion,2);
  assert.equal(updated.source.url,'https://example.org/news/18');
  assert.equal(updated.verification,'verified');
  assert.equal((await life.listFeedItems()).items.length,1);
});

test('the newest real progress returns to page one and a like does not displace it',async()=>{
  const store=createZyStore({home:tmp(),owner:'ordering'});
  let clock=Date.parse('2026-12-27T20:00Z'), revision=0;
  const life=createZyLife({store,now:()=>clock,generator:async()=>{
    const entity=revision===1?'other':'original';
    const url='https://example.org/'+entity;
    return {budgetUsed:2,items:[{title:entity+' '+revision,summary:'progress milestone '+revision,whyCreated:'track',
      source:{url,publishedAt:'2026-12-27'},entity,newProgress:revision===2,
      evidence:[{ref:url,quote:'Progress stage '+revision,fingerprint:String(revision+1).repeat(64)}]}]};
  }});
  await fundManual(life);
  const first=async()=> (await life.listFeedItems({limit:1})).items[0].id;
  const [original]=(await life.explore({requestId:'original'})).items;
  clock+=60000; revision++;
  const [other]=(await life.explore({requestId:'other'})).items;
  assert.equal(await first(),other.id);
  clock+=60000; revision++;
  await life.explore({requestId:'progress'});
  assert.equal(await first(),original.id);
  clock+=60000;
  await life.feedbackFeedItem(other.id,'like');
  assert.equal(await first(),original.id);
});

test('goal marks respect CST quiet hours, durable daily cap, pause, opt-out and emergency stop', async () => {
  const home = tmp();
  let clock = Date.parse('2026-12-26T22:00Z'); // 06:00 CST
  let version = 1;
  const url = 'https://example.org/releases';
  const open = () => createZyLife({
    store: createZyStore({home, owner:'quiet'}), now: () => clock,
    generator: async () => ({
      budgetUsed:2, items:[{title:'正式版 '+version, summary:'发布新版本 '+version, entity:'sdk', whyCreated:'跟踪',
        source:{url,publishedAt:'2026-12-26'}, newProgress:true, verification:'verified',
        evidence:[{ref:url,quote:'stable release number '+version,fingerprint:String(version).repeat(64),
          official:true,fetchedAt:new Date(clock).toISOString(),publishedAt:'2026-12-26'}]}]
    })
  });
  let life = open();
  await fundManual(life);
  const [item] = (await life.explore({requestId:'start'})).items;
  const {idea} = await life.feedItemToIdea(item.id, {requestId:'save'});
  const {goal} = await life.ideaToGoal(idea.id, {requestId:'track'});
  await assert.rejects(life.updateSchedule({budget:{maxRemindersPerDay:25}}), /0\.\.24/);
  await life.updateSchedule({approvals:{majorUpdates:true},budget:{maxRemindersPerDay:1}});
  async function check(marked) {
    const latest = await life.getFeedItem(item.id);
    assert.equal(latest.eventVersion, version);
    assert.equal(latest.unreadUpdate, true);
    assert.equal(latest.pendingNotification?.eventVersion, marked ? version : undefined);
  }
  async function advance(marked) {
    version++;
    await life.explore({requestId:'change-'+version});
    await check(marked);
  }
  await advance(false);
  clock += 2 * 3600e3;
  await advance(true);
  life = open();
  await life.explore({requestId:'change-3'});
  await check(true);
  await life.pauseGoal(goal.id);
  await check(false);
  await life.resumeGoal(goal.id);
  await advance(false);
  clock += 86400e3;
  await advance(true);
  await life.updateSchedule({approvals:{majorUpdates:false}});
  await check(false);
  await life.updateSchedule({approvals:{majorUpdates:true}});
  await advance(false);
  clock += 86400e3;
  await advance(true);
  await life.emergencyStop();
  await check(false);
});

test('Feed/Ideas/Goals pagination is stable across front insertion, deletion and cursor kind', async () => {
  let t = Date.parse('2026-12-28T02:00:00.000Z');
  const dir = tmp();
  const store = createZyStore({ home: dir, owner: 'owner' });
  let calls = 0;
  const generator = async () => {
    calls += 1;
    if (calls === 1) return { budgetUsed: 0, items: [
      { title: '动态甲', summary: '这是甲的完整摘要内容', whyCreated: '甲理由', source: { url: 'https://example.org/a', title: 'A' }, verification: 'verified', evidence: [{ ref: 'https://example.org/a', quote: '甲引文内容' }], valueScore: 0.9 },
      { title: '动态乙', summary: '这是乙的完整摘要内容', whyCreated: '乙理由', source: { url: 'https://example.org/b', title: 'B' }, verification: 'verified', evidence: [{ ref: 'https://example.org/b', quote: '乙引文内容' }], valueScore: 0.8 },
    ] };
    return { budgetUsed: 0, items: [
      { title: '动态丙', summary: '这是丙的完整摘要内容', whyCreated: '丙理由', source: { url: 'https://example.org/c', title: 'C' }, verification: 'verified', evidence: [{ ref: 'https://example.org/c', quote: '丙引文内容' }], valueScore: 0.7 },
    ] };
  };
  const life = createZyLife({ store, generator, now: () => t });
  await fundManual(life);

  const i1 = await life.createIdea({ title: '想法一' }); t += 1000;
  const i2 = await life.createIdea({ title: '想法二' }); t += 1000;
  const i3 = await life.createIdea({ title: '想法三' });
  const ip1 = await life.listIdeas({ limit: 1 });
  assert.equal(ip1.items[0].id, i3.idea.id);
  t += 1000;
  await life.createIdea({ title: '想法四' });
  const ip2 = await life.listIdeas({ limit: 1, cursor: ip1.nextCursor });
  assert.equal(ip2.items[0].id, i2.idea.id, 'new front item is not repeated and older page is not skipped');
  await store.mutate((doc) => { doc.ideas = doc.ideas.filter((x) => x.id !== i3.idea.id); });
  const ip2AfterDelete = await life.listIdeas({ limit: 1, cursor: ip1.nextCursor });
  assert.equal(ip2AfterDelete.items[0].id, i2.idea.id, 'deleting the cursor row does not shift the page');
  assert.equal(new Set([ip1.items[0].id, ip2.items[0].id]).size, 2);

  const g1 = await life.createGoal({ title: '目标一' }); t += 1000;
  const g2 = await life.createGoal({ title: '目标二' });
  const gp1 = await life.listGoals({ limit: 1 });
  assert.equal(gp1.items[0].id, g2.goal.id);
  t += 1000;
  await life.createGoal({ title: '目标三' });
  const gp2 = await life.listGoals({ limit: 1, cursor: gp1.nextCursor });
  assert.equal(gp2.items[0].id, g1.goal.id);
  await assert.rejects(() => life.listGoals({ limit: 1, cursor: ip1.nextCursor }), (e) => e.status === 400);
  await assert.rejects(() => life.listIdeas({ limit: 1, cursor: gp1.nextCursor }), (e) => e.status === 400);

  await life.explore({ requestId: 'pg-explore-1' });
  const fp1 = await life.listFeedItems({ limit: 1 });
  assert.ok(fp1.nextCursor);
  t += 1000;
  await life.explore({ requestId: 'pg-explore-2' });
  const fp2 = await life.listFeedItems({ limit: 1, cursor: fp1.nextCursor });
  assert.equal(fp2.items.length, 1);
  assert.notEqual(fp2.items[0].id, fp1.items[0].id, 'front insertion is not repeated');
  const all = await life.listFeedItems({ limit: 50 });
  const seen = new Set([fp1.items[0].id, fp2.items[0].id]);
  assert.equal(seen.size, 2);
  assert.equal(all.items.length, 3);
  const fpAfterDelete = await life.listFeedItems({ limit: 50, cursor: fp1.nextCursor });
  assert.ok(!fpAfterDelete.items.some((item) => item.id === fp1.items[0].id));
  await store.mutate((doc) => { doc.feedItems = doc.feedItems.filter((x) => x.id !== fp2.items[0].id); });
  const empty = await life.listFeedItems({ limit: 1, cursor: fp1.nextCursor });
  assert.deepEqual(empty.items, []);
  assert.equal(empty.nextCursor, null);
});

test('manual goal lost-result intent stays idempotent and missing recorded goal is not silently recreated', async () => {
  const store=createZyStore({home:tmp(),owner:'owner'});
  const life=createZyLife({store});
  const input={title:'Synthetic durable intent',requestId:'synthetic-durable-goal-intent'};
  const replies=await Promise.all([life.createGoal(input),life.createGoal(input)]);
  assert.equal(replies[0].goal.id,replies[1].goal.id);
  assert.equal((await life.listGoals()).items.length,1);
  await assert.rejects(()=>life.createGoal({...input,title:'Other payload'}),e=>e.code==='zy/idempotency-conflict');
  assert.equal((await createZyLife({store}).createGoal(input)).goal.id,replies[0].goal.id);
  await store.mutate(d=>{d.goals=[];});
  await assert.rejects(()=>createZyLife({store}).createGoal(input),e=>e.code==='zy/idempotency-result-missing');
  assert.equal((await life.listGoals()).items.length,0);
});
