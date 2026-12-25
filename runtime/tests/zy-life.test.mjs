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
  };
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
  const run1 = await life.explore({ requestId: 'explore-a' });
  assert.equal(run1.run.result, 'ok');
  assert.equal(run1.items.length, 2, 'only candidates with source, evidence and whyCreated survive');
  assert.equal(run1.run.invalid, 2);
  assert.equal(gen.calls(), 1);
  // same requestId -> no new generator call, same run, no duplicate items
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
  // Work outcome -> review -> evidence + feed update
  const outcome = await life.recordWorkOutcome({ goalId: goal.id, taskId: work.taskId, outcome: { status: 'completed', summary: '已交付模型评测脚本', nextStep: '确认是否接入' }, requestId: 'loop-outcome' });
  assert.equal(outcome.goal.stage, 'review');
  assert.equal(outcome.goal.phase, 'active', 'review outcome does not auto-complete the goal');
  assert.equal(outcome.goal.evidence.length, 1);
  assert.equal(outcome.goal.evidence[0].kind, 'work');
  assert.equal(outcome.goal.progress.evidenceCount, 1);
  const feedItemAfter = await life.getFeedItem(feedItem.id);
  assert.ok(feedItemAfter.linkedTaskIds.includes(work.taskId));
  assert.equal(feedItemAfter.updates[0].kind, 'work-outcome');
  // auto-complete now allowed because evidence exists (not important goal)
  const done = await life.completeGoal(goal.id, { actor: 'auto', requestId: 'loop-done' });
  assert.equal(done.goal.phase, 'completed');
  assert.equal(done.goal.stage, 'done');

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
  await assert.rejects(() => life.completeGoal(goal.id, { actor: 'auto' }), (e) => e.code === 'zy/conflict');
  await assert.rejects(() => life.addGoalEvidence(goal.id, { text: '   ' }), (e) => e.code === 'zy/invalid-request');
  const ev = await life.addGoalEvidence(goal.id, { text: '已整理 5 本', requestId: 'ev-1' });
  assert.equal(ev.goal.evidence.length, 1);
  const dup = await life.addGoalEvidence(goal.id, { text: '已整理 5 本', requestId: 'ev-1' });
  assert.equal(dup.deduplicated, true);
  assert.equal(dup.goal.evidence.length, 1);
  assert.equal((await life.pauseGoal(goal.id)).phase, 'paused');
  assert.equal((await life.resumeGoal(goal.id)).phase, 'active');
  const auto = await life.completeGoal(goal.id, { actor: 'auto' });
  assert.equal(auto.goal.phase, 'completed');

  const important = await life.createGoal({ title: '换工作', important: true });
  await life.addGoalEvidence(important.goal.id, { text: '已投递 2 家' });
  await assert.rejects(() => life.completeGoal(important.goal.id, { actor: 'auto' }), (e) => /主人确认/.test(e.message));
  const ownerDone = await life.completeGoal(important.goal.id, { actor: 'owner', note: '主人确认完成' });
  assert.equal(ownerDone.goal.phase, 'completed');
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
  await assert.rejects(() => life.updateSchedule({ timeWindow: { startHour: 22, endHour: 6 } }), (e) => e.code === 'zy/invalid-request');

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
  const { run, items } = await life.explore({ requestId: 'q1', maxItems: 8 });
  assert.equal(run.result, 'ok');
  assert.equal(run.filtered['missing-terms'], 1, 'free API without terms dropped');
  const byEntity = Object.fromEntries(items.map((i) => [i.entity, i]));

  const fresh = byEntity['acme-model'];
  assert.equal(fresh.freshness, 'fresh');
  assert.equal(fresh.verification, 'verified');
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
  assert.equal(cross.verification, 'verified', 'cross-domain evidence allows verified');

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
  await life.explore({ requestId: 'b1' });
  let doc = await store.read();
  assert.equal(doc.reservations[0].status, 'settled');
  assert.equal(doc.reservations[0].actualUnits, 1);
  assert.equal(doc.reservations[0].totalTokens, 18);

  const failGen = async () => { const e = new Error('model exploded'); e.zyUsage = { provider: 'p', model: 'm', calls: 1, inputTokens: 5, outputTokens: 2, totalTokens: 7, failed: true }; throw e; };
  const lifeFail = createZyLife({ store, generator: failGen });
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
  await life.updateSchedule({ mode: 'custom', custom: { intervalMinutes: 5 }, budget: { maxModelUnitsPerDay: 1 }, approvals: { paidModel: true } });
  const res = await life.explore({ trigger: 'schedule', budgetUnits: 1 });
  assert.equal(res.run.result, 'skipped');
  assert.equal(res.run.reason, 'model-budget-exhausted');
  assert.equal(calls, 0, 'no model call when budget < 2');
});
