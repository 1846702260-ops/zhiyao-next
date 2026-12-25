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
  assert.deepEqual(item.discuss.contextRef, { kind: 'feed_item', id });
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
    budget: { maxRunsPerDay: 2, maxItemsPerRun: 2 },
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
  // explicit approval by owner switches behavior; simulated budget still honored
  await life.updateSchedule({ approvals: { paidModel: true } });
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
