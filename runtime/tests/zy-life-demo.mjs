// Isolated drill for the zy-life MVP (zy-life/1).
//
// Synthetic/simulated data only: no real model call, no external side effect, no
// production host touched. Produces a JSON evidence summary covering:
//   A1 动态→点子→目标→Work→复核反馈 full loop + restart persistence (no dup/loss)
//   A2 scheduler off/pause/resume, due run, budget, foreground skip, emergency stop,
//      restart catch-up without backlog, zero unauthorized paid/external calls
//   A3 contract catalog + candidate/evidence manifest
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createZyStore } from '../bridge/dsh-go-bridge/lib/zy-life/store.js';
import { createZyLife } from '../bridge/dsh-go-bridge/lib/zy-life/service.js';
import { CATALOG } from '../bridge/dsh-go-bridge/lib/zy-life/routes.js';

const outDir = process.argv[2] ?? join(process.cwd(), 'zy-life-demo-out');
mkdirSync(outDir, { recursive: true });
const storeFile = join(outDir, 'owner-state.json');
// Each drill starts from a clean isolated state so evidence is reproducible.
for (const name of ['owner-state.json', 'schedule-state.json', 'paid-state.json']) {
  rmSync(join(outDir, name), { force: true });
}

// --- simulated generator (synthetic data; cost 0 units; not a paid model call)
let genCalls = 0;
async function simulatedGenerator({ instruction, existingKeys, maxItems, now }) {
  genCalls += 1;
  const batch = [
    {
      title: '开源社区发布新的本地推理项目',
      summary: '项目提供量化模型权重与 CPU 推理脚本，许可证为 MIT；属于合成演示数据。',
      whyCreated: '与主人显式指令“关注开源社区 AI 动向”一致，来源可核验（合成演示）。',
      source: { url: 'https://sim.invalid/open-source-inference', title: 'Simulated Source' },
      verification: 'verified',
      evidence: [{ ref: 'https://sim.invalid/open-source-inference', quote: '合成演示：项目说明' }],
      actionSuggestion: { label: '立即开始', kind: 'start' },
      valueScore: 0.9,
    },
    {
      title: '阳江未来三日天气趋势',
      summary: '合成演示：多云为主，气温小幅回升，暂无降雨预警。',
      whyCreated: '命中主人关注的阳江本地信息，时效性高（合成演示）。',
      source: { url: 'https://sim.invalid/weather-yangjiang', title: 'Simulated Weather' },
      verification: 'unverified',
      evidence: [{ ref: 'https://sim.invalid/weather-yangjiang' }],
      actionSuggestion: { label: '讨论', kind: 'discuss' },
      valueScore: 0.7,
    },
    {
      title: '未经核实的某平台优惠传闻',
      summary: '合成演示：传闻某平台将发放优惠券，尚未核实，不应作为事实引用。',
      whyCreated: '属于主人关注的优惠信息类别，但来源为传闻（合成演示）。',
      source: { url: 'https://sim.invalid/rumor-coupon', title: 'Simulated Rumor', publishedAt: '2026-12-25' },
      eventAt: '2026-12-25',
      verification: 'rumor',
      terms: '合成演示：资格为活动期间；截止 2026-12-31；限新用户',
      evidence: [{ ref: 'https://sim.invalid/rumor-coupon' }],
      valueScore: 0.5,
    },
    {
      title: '缺少来源的噪声候选',
      summary: '没有来源与证据，应当被校验丢弃。',
      whyCreated: '负向用例。',
      source: { url: '' },
      evidence: [],
      valueScore: 0.9,
    },
  ];
  return { budgetUsed: 2, items: batch.slice(0, maxItems ?? batch.length), instructionHash: String(instruction.length) };
}

// --- simulated EC0.13 task adapter (no real Work submitted)
const submittedWork = [];
const workAdapter = {
  async createWork({ kind, refId, title }) {
    const taskId = `sim-work-${submittedWork.length + 1}`;
    const record = { taskId, kind, refId, title, status: 'submitted' };
    submittedWork.push(record);
    return { taskId, status: 'submitted' };
  },
};

const checks = [];
const check = (name, pass, detail) => { checks.push({ name, pass: Boolean(pass), ...(detail === undefined ? {} : { detail }) }); };

// ---------------------------------------------------------------- A1 loop
const clockStart = Date.parse('2026-12-25T02:00:00.000Z'); // 10:00 CST
const store = createZyStore({ filePath: storeFile, owner: 'owner' });
const demo = createZyLife({ store, generator: simulatedGenerator, workAdapter, now: () => clockStart });
await demo.updateSchedule({ budget: { maxModelUnitsPerDay: 60 } });

const instruction = await demo.setFeedInstruction({
  text: '保持内容简洁直接、可快速浏览、避免点击诱饵；关注开源社区AI动向、重要热点、阳江新闻、各平台吃瓜新闻、各大模型免费API。新闻/优惠核对来源和时效，传闻标注未核实。',
});
const explored = await demo.explore({ requestId: 'demo-explore-1' });
const feedItem = explored.items.find((i) => i.title.includes('开源社区'));
const weatherItem = explored.items.find((i) => i.title.includes('阳江'));
const rumorItem = explored.items.find((i) => i.title.includes('传闻'));
check('A1 动态生成校验：有效候选入库、无来源被丢弃', explored.items.length === 3 && explored.run.invalid === 1, { produced: explored.run.produced, invalid: explored.run.invalid });
check('A1 传闻标注未核实，whyCreated/证据齐全', rumorItem?.verification === 'rumor' && explored.items.every((i) => i.whyCreated && i.evidence.length > 0 && i.source.url));

await demo.feedbackFeedItem(weatherItem.id, 'like');
await demo.feedbackFeedItem(feedItem.id, 'discuss');
const { idea } = await demo.feedItemToIdea(feedItem.id, { requestId: 'demo-idea-1' });
await demo.updateIdea(idea.id, { status: 'adopted' });
const { goal } = await demo.ideaToGoal(idea.id, { requestId: 'demo-goal-1' });
const { work } = await demo.goalToWork(goal.id, { requestId: 'demo-work-1' });
const outcome = await demo.recordWorkOutcome({
  goalId: goal.id, taskId: work.taskId,
  outcome: { status: 'completed', summary: '已完成推理脚本试用并记录结论（合成演示）', nextStep: '决定是否长期跟进' },
  requestId: 'demo-outcome-1',
});
check('A1 全链路 动态→点子→目标→Work→复核', outcome.goal.stage === 'review' && outcome.goal.evidence.length === 1 && outcome.work.status === 'completed', { ideaStatus: (await demo.getIdea(idea.id)).status, workTaskId: work.taskId });
const itemAfter = await demo.getFeedItem(feedItem.id);
check('A1 动态收到 Work 反馈并保留关联任务/目标', itemAfter.linkedTaskIds.includes(work.taskId) && itemAfter.linkedGoalIds.includes(goal.id) && itemAfter.updates.some((u) => u.kind === 'work-outcome'));
const done = await demo.completeGoal(goal.id, { actor: 'owner', note: '主人确认结果' });
check('A1 目标完成需证据，不伪造百分比', done.goal.phase === 'completed' && done.goal.progress.evidenceCount >= 1 && 'percent' in done.goal === false);

// restart: fresh store/service instance over the same file
const restarted = createZyLife({ store: createZyStore({ filePath: storeFile, owner: 'owner' }), generator: simulatedGenerator, workAdapter });
const restartedGoal = await restarted.getGoal(goal.id);
const restartedItem = await restarted.getFeedItem(feedItem.id);
const restartedItems = await restarted.listFeedItems();
check('A1 重启后状态不丢不重', restartedGoal.phase === 'completed' && restartedItem.updates.length === 1 && restartedItems.items.length === 3, { items: restartedItems.items.length });

// ---------------------------------------------------------------- A2 scheduler
let clock = clockStart;
let busy = false;
let scheduleGenCalls = 0;
async function scheduleGenerator(args) {
  scheduleGenCalls += 1;
  return simulatedGenerator(args);
}
const sched = createZyLife({
  store: createZyStore({ filePath: join(outDir, 'schedule-state.json'), owner: 'owner' }),
  generator: scheduleGenerator,
  workAdapter,
  isForegroundBusy: () => busy,
  now: () => clock,
});
const offView = await sched.getSchedule();
check('A2 默认候选环境调度关闭', offView.mode === 'off' && offView.enabled === false && offView.approvals.paidModel === false);
const configured = await sched.updateSchedule({
  mode: 'custom',
  custom: { intervalMinutes: 60, maxRunsPerDay: 3, maxItemsPerRun: 2 },
  budget: { maxRunsPerDay: 3, maxItemsPerRun: 2, maxModelUnitsPerDay: 12 },
  timeWindow: { startHour: 8, endHour: 23 },
});
const notDue = await sched.tick();
busy = true; clock = Date.parse(configured.nextRunAt);
const busySkip = await sched.tick();
busy = false;
clock = Date.parse(busySkip.schedule.nextRunAt) + 1000;
const dueRun = await sched.tick();
check('A2 模拟到期执行、前台优先让路', notDue.reason === 'not-due' && busySkip.reason === 'foreground-busy' && dueRun.ran === true && dueRun.items.length === 2, { busySkip: busySkip.reason, dueRunItems: dueRun.items?.length });
const stop = await sched.emergencyStop('演练急停');
const afterStop = await sched.tick();
check('A2 紧急停止有效', stop.emergencyStopped === true && afterStop.reason === 'emergency-stopped');
const resumed = await sched.clearEmergencyStop();
check('A2 可暂停/恢复（恢复后下一时点在未来）', resumed.emergencyStopped === false && Date.parse(resumed.nextRunAt) > clock);

// restart after missed slots: at most one catch-up, no backlog
const past = Date.parse(resumed.nextRunAt);
clock = past + 26 * 3600e3;
const crashRestart = createZyLife({
  store: createZyStore({ filePath: join(outDir, 'schedule-state.json'), owner: 'owner' }),
  generator: scheduleGenerator, workAdapter, now: () => clock,
});
const catchUp = await crashRestart.tick();
const afterCatchUp = await crashRestart.tick();
check('A2 重启只补最近一次、不补跑积压', catchUp.ran === true && Date.parse(catchUp.schedule.nextRunAt) > clock && afterCatchUp.ran === false && afterCatchUp.reason === 'not-due', { nextRunAt: catchUp.schedule.nextRunAt });

// paid gate: generator requires paid model → never invoked without approval
let paidCalls = 0;
async function paidGenerator() { paidCalls += 1; return { items: [] }; }
paidGenerator.requiresPaidModel = true;
let paidClock = Date.parse('2026-12-25T02:00:00.000Z');
const paidSched = createZyLife({
  store: createZyStore({ filePath: join(outDir, 'paid-state.json'), owner: 'owner' }),
  generator: paidGenerator, now: () => paidClock,
});
await paidSched.updateSchedule({ mode: 'balanced', budget: { maxModelUnitsPerDay: 10 } });
paidClock = Date.parse((await paidSched.getSchedule()).nextRunAt) + 1000;
const paidTick = await paidSched.tick();
check('A2 未授权真实付费/外部副作用为零', paidTick.reason === 'paid-model-not-approved' && paidCalls === 0, { paidCalls });

// ---------------------------------------------------------------- summary
const summary = {
  contract: CATALOG.contract,
  mode: 'isolated-simulated',
  simulated: true,
  generatedAt: new Date().toISOString(),
  storeFile,
  checks,
  allPassed: checks.every((c) => c.pass),
  evidence: {
    instructionVersion: instruction.version,
    feedItems: (await restarted.listFeedItems()).items.map((i) => ({ id: i.id, title: i.title, verification: i.verification, whyCreated: i.whyCreated, status: i.status, linkedGoalIds: i.linkedGoalIds, linkedTaskIds: i.linkedTaskIds, updates: i.updates })),
    idea: { id: idea.id, status: (await restarted.getIdea(idea.id)).status, convertedTo: (await restarted.getIdea(idea.id)).convertedTo },
    goal: { id: restartedGoal.id, phase: restartedGoal.phase, stage: restartedGoal.stage, evidence: restartedGoal.evidence, progress: restartedGoal.progress },
    work: { taskId: work.taskId, submitted: submittedWork },
    schedule: { mode: resumed.mode, nextRunAt: catchUp.schedule.nextRunAt, runsToday: catchUp.schedule.runsToday },
    paidModelCalls: paidCalls,
    scheduleGeneratorCalls: scheduleGenCalls,
  },
  catalog: CATALOG,
};
writeFileSync(join(outDir, 'evidence.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
process.exit(summary.allPassed ? 0 : 1);
