# zy-life/1 接口契约与原生能力核实（D 侧候选）

> 基线：`12ad487dc0323bc42f142670c694e0d26c2cf80e`（D 宿主已交付）。
> 候选分支：`d/zy-feed-goals-mvp-01`（独立候选；不修改 3080/3081、E 分支或共享运行配置；未部署、未出 IPA）。
> 业务状态独立持久化于 `<DSH_HOME>/zy-life/<owner>/state.json`；**不是**第二记忆系统，MemOS 仍是唯一长期记忆真源。
> 适用：E 后续接入参考。当前不要求 E 本轮追加 UI 工作。

## 1. 版本化能力发现

`GET /dsh-go/v1/zy/catalog`（或 `/dsh-go/v1/zy`）→

```json
{
  "v": 1,
  "contract": "zy-life/1",
  "capabilities": [
    "feed-instruction", "feed-explore", "feed-items", "feed-photos", "feed-feedback", "feed-to-idea",
    "ideas", "ideas-to-goal", "ideas-to-work",
    "goals", "goals-evidence", "goals-to-work", "work-outcome", "work-links",
    "schedule"
  ],
  "enums": {
    "feedVerifications": ["verified", "unverified", "rumor"],
    "feedActions": ["read", "like", "dislike", "discuss"],
    "ideaStatuses": ["open", "adopted", "parked", "converted", "archived"],
    "goalPhases": ["active", "paused", "completed"],
    "goalStages": ["planned", "in_progress", "review", "done", "blocked"],
    "scheduleModes": ["off", "eco", "balanced", "active", "custom"]
  }
}
```

共性约定：
- 所有路由都在 `/dsh-go` 前缀下，由宿主 owner 鉴权统一守护（非 owner 由既有 guard 拒绝）。
- 请求/响应 `content-type: application/json`；请求体上限 64KB。
- 错误统一封套：`{"v":1,"error":{"code":"zy/...","message":"..."}}`。
  错误码：`zy/invalid-request` 400、`zy/unsupported-media-type` 415、`zy/invalid-json` 400、`zy/too-large` 413、
  `zy/not-found` 404、`zy/conflict` 409（可带 `details`）、`zy/unsupported` 501（能力未配置，明确不可用、不造假数据）、
  `zy/method-not-allowed` 405（带 `allow`）、`zy/work-unavailable` 502。
- 分页：`?cursor=<不透明串>&limit=1..50`（默认 20），响应 `{ "items": [...], "nextCursor": "..." | null }`。
- 幂等：优先请求头 `Idempotency-Key`，其次请求体 `requestId`（1..120 字符）。同一 `requestId` 重复提交返回同一结果并置 `deduplicated:true`；
  `feed/items/:id/to-idea`、`ideas/:id/to-goal|to-work`、`goals/:id/to-work` 对同一来源天然幂等（不重复建）。
- 数据隔离：按 owner 分文件持久化；不读写 MemOS。

## 2. 动态（Feed）

字段（动态对象）：
`id`（稳定，`feed-0001` 递增）、`title`、`summary`、`source{url,title,publishedAt}`、`verification`（`verified|unverified|rumor`）、
`whyCreated`（简短自然语言理由，必有）、`evidence[{ref,quote}]`、`actionSuggestion{label,kind:discuss|start}|null`、
`createdAt`、`updatedAt`、`status{read,feedback:like|dislike|null,discussed}`、`linkedIdeaId`、
`linkedGoalIds[]`、`linkedTaskIds[]`、`updates[{at,kind,taskId?,text}]`、`dedupeKey`、`runId`。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/dsh-go/v1/zy/feed/instruction` | 当前自然语言指令 `{text,version,updatedAt}` + `defaultExample`（主人截图示例，仅作候选示例，未核实不作事实）+ `note` |
| PUT | `/dsh-go/v1/zy/feed/instruction` | 体 `{text,expectedVersion?}`；版本递增；`expectedVersion` 不符 409；保存不触发付费任务、不重写历史动态 |
| POST | `/dsh-go/v1/zy/feed/explore` | 体 `{requestId?,maxItems?}` → `{run,items,deduplicated}`；生成候选逐条校验（来源 URL、证据、`whyCreated`、价值分 ≥ 0.3），不合格/重复/低价值丢弃并计数；重启与预算约束见 §5 |
| GET | `/dsh-go/v1/zy/feed/items` | 查询 `cursor,limit,status=unread|liked|disliked|discussed,read=true|false`；按创建时间倒序 |
| GET | `/dsh-go/v1/zy/feed/items/:id` | 单条详情（含关联任务/目标与 `updates`） |
| POST | `/dsh-go/v1/zy/feed/items/:id/feedback` | 体 `{action:read|like|dislike|discuss}`；like/dislike 可切换；`discuss` 响应附 `discuss.feedItemId` 与 `discuss.contextRef{kind:"feed_item",id}` 供 Chat 回写 |
| POST | `/dsh-go/v1/zy/feed/items/:id/to-idea` | 体 `{requestId?}` → `{idea,deduplicated}` |

示例：

```http
POST /dsh-go/v1/zy/feed/explore
Idempotency-Key: explore-20261225-01
{"maxItems":5}
```
```json
{
  "v": 1,
  "run": {"id":"run-0001","kind":"explore","trigger":"manual","result":"ok","candidateCount":4,"produced":3,"duplicates":0,"invalid":1,"overLimit":0,"budgetUsed":0,"itemIds":["feed-0003","feed-0002","feed-0001"]},
  "items": [{"id":"feed-0003","title":"…","summary":"…","verification":"unverified","whyCreated":"…","evidence":[{"ref":"https://…","quote":null}],"actionSuggestion":{"label":"讨论","kind":"discuss"},"status":{"read":false,"feedback":null,"discussed":false},"linkedIdeaId":null,"linkedGoalIds":[],"linkedTaskIds":[],"updates":[]}],
  "deduplicated": false
}
```

## 3. 点子（Ideas）

字段：`id`（`idea-0001`）、`title`、`description`、`source{kind:"manual"|"feed",feedItemId?}`、`status`（`open|adopted|parked|converted|archived`）、
`relatedFeedId`、`convertedTo{kind:"goal"|"work",id,taskId?}|null`、`discussed`、`createdAt`、`updatedAt`。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/dsh-go/v1/zy/ideas` | `cursor,limit,status` |
| POST | `/dsh-go/v1/zy/ideas` | 体 `{title,description?,source?,relatedFeedId?,requestId?}`；同标题/同来源幂等不重复 |
| GET | `/dsh-go/v1/zy/ideas/:id` | 详情 |
| PATCH | `/dsh-go/v1/zy/ideas/:id` | 可改 `title,description,status(open|adopted|parked|archived),discussed`；`converted` 只能经转化达成，已转化点子不可直接改状态（409） |
| POST | `/dsh-go/v1/zy/ideas/:id/to-goal` | 体 `{requestId?,title?,important?}` → `{goal}`；点子置 `converted`，`convertedTo.kind="goal"`，并回写关联动态 `linkedGoalIds` |
| POST | `/dsh-go/v1/zy/ideas/:id/to-work` | 经 EC0.13 适配提交 Work；未配置适配时返回 `zy/unsupported` 501（不造假） |

## 4. 目标（Goals）

字段：`id`（`goal-0001`）、`title`、`description`、`category`、`phase`（`active|paused|completed`）、`stage`（`planned|in_progress|review|done|blocked`）、
`nextStep`、`important`、`requiresOwnerConfirm`、`source{kind:"manual"|"idea",ideaId?,feedItemId?}`、
`evidence[{id,kind:owner|work|research|review,text,source,taskId,at}]`、`progress{evidenceCount,lastEvidenceAt}`（**无伪造百分比**）、
`works[{linkId,taskId,status,submittedAt}]`、`createdAt`、`updatedAt`、`completedAt`、`completedBy`。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/dsh-go/v1/zy/goals` | `cursor,limit,phase`（或 `status`） |
| POST | `/dsh-go/v1/zy/goals` | 体 `{title,description?,category?,nextStep?,important?,source?,requestId?}`；手建或点子转入 |
| GET/PATCH | `/dsh-go/v1/zy/goals/:id` | PATCH 可改 `title,description,category,nextStep,stage,important,expectedUpdatedAt`；`expectedUpdatedAt` 不符 409 |
| POST | `/dsh-go/v1/zy/goals/:id/evidence` | 体 `{text,kind?,source?,requestId?}`；同文本同 kind 幂等 |
| POST | `/dsh-go/v1/zy/goals/:id/pause` … `/resume` | 暂停/恢复；已完成不可暂停/恢复（409） |
| POST | `/dsh-go/v1/zy/goals/:id/complete` | 体 `{actor:"owner"|"auto",note?,requestId?}`；`auto` 完成必须已有证据（否则 409），重要目标须主人确认；`owner` 可附 `note` 并记为证据 |
| POST | `/dsh-go/v1/zy/goals/:id/to-work` | 经 EC0.13 适配提交独立 Work；重复提交幂等；目标 `stage→in_progress`，关联动态补 `linkedTaskIds` |
| POST | `/dsh-go/v1/zy/goals/:id/work-outcome` | 体 `{taskId,outcome:{status:completed|failed|running|cancelled,summary?,nextStep?},requestId?}`；复核结果回写：`evidence(kind=work|review)`、`stage→review`（完成时）、动态 `updates` 追加 `work-outcome` 反馈 |
| POST | `/dsh-go/v1/zy/goals/:id/work-sync` | 体 `{taskId,requestId?}`；经 EC0.13 适配器读取任务状态：运行中返回 `pending:true`，到终态自动执行回写（等价 work-outcome）。**E 接入推荐用此接口取回复核结果** |
| GET | `/dsh-go/v1/zy/work-links` | `goalId|ideaId,cursor,limit` 查 Work 关联台账 |

闭环串联：`feed/items/:id/to-idea` → `ideas/:id/to-goal` → `goals/:id/to-work` → `goals/:id/work-outcome` → 动态 `updates`/`linkedTaskIds` + 目标证据/阶段；`goals/:id/complete`。

## 5. 调度（Schedule）

`GET/PUT /dsh-go/v1/zy/schedule`；`POST /dsh-go/v1/zy/schedule/stop|resume|tick`；`GET /dsh-go/v1/zy/schedule/runs`。

设置字段：
- `mode`：`off|eco|balanced|active|custom`（默认 `off`，候选环境默认关闭自主定时）。
  有效参数：eco 360 分钟/2 次/3 条；balanced 120 分钟/6 次/5 条；active 30 分钟/16 次/5 条；custom 取 `custom{intervalMinutes(5..1440),maxRunsPerDay(1..96),maxItemsPerRun(1..20)}`；并受 `budget{maxRunsPerDay,maxItemsPerRun}` 上限约束。
- `timeWindow{startHour,endHour}`：北京时间窗口（如 `{8,23}`）。
- `budget{maxRunsPerDay,maxItemsPerRun,maxModelUnitsPerDay}`。
- `approvals{paidModel,externalSideEffects,unattendedRun}`：**默认全 false**；未显式批准时需付费模型的生成器**不会被调用**；带外部副作用的能力要求同时声明 `unattendedRun`。
- 派生：`enabled`、`emergencyStopped`、`nextRunAt`、`lastRunAt`、`lastResult`、`runsToday{date,count,modelUnits}`、`effective`。

调度语义：
- `nextRunAt` 持久化；到期才运行；同一日程重启后**只补最近一次到期**，下一次时点严格在未来（不补跑积压）。
- 前台优先：`isForegroundBusy` 为真时跳过本次、`nextRunAt` 顺延 5 分钟、不消耗配额。
- 预算：`runsToday.count≥maxRunsPerDay` 时跳过并顺延到下一窗口；生成器回报 `budgetUsed` 超出剩余额度时整批拒绝（`result:"rejected-budget"`），不落库。
- 时间窗外：不运行，顺延到下一窗口开始。
- 紧急停止：`POST /schedule/stop` 置 `emergencyStopped=true, enabled=false, nextRunAt=null`，停止状态下修改 `mode` 返回 409；`POST /schedule/resume` 由主人恢复并重算下一时点。
- 运行台账：`runs[]`（`kind,trigger,result:ok|failed|skipped|rejected-budget,reason,produced,duplicates,invalid,budgetUsed,itemIds,at,requestId`），最多保留 200 条。

## 6. 原生能力核实与缺口（核 rc.4 实际代码）

| 原生包 | 实际能力 | 与本任务关系 |
|---|---|---|
| `@deepseek-ai/dsh-goal`（dsh-base 默认加载） | 每会话**至多一个**当前 goal；事件溯源、跨多轮/重启保留；`create/edit/pause/resume/complete/block/clear`；`ctx.goals.get(agent)` 取视图，变更需 `{id,revision}`；续行需同进程 armed，重启后需显式 resume；不调度工作 | 不适合本任务的多目标列表/阶段/证据模型；未复用到"目标"业务列表（仅作为会话内单目标能力存在，留待后续映射） |
| `@deepseek-ai/dsh-schedule`（dsh-web-app 默认加载） | 宿主级持久化定时指令（after/at/every/daily/weekly/cron/rrule），重启保留、只补最近一次错过的发生时点，投递到已有/新建 Session | 行为语义与任务书一致，但无"模式/预算/危险操作审批/紧急停止/去重键"，本 MVP 以自有调度核心实现同等语义（持久化+单次补跑），后续可将本调度与原生 schedule 任务互映射 |
| `dsh-jobs` / `dsh-api-job-controller` | 后台任务登记与观察 | 未直接使用（EC0.13 Work 走既有 muse-tasks） |
| 桥接 `lib/hive/{feed,node,room}.js` | 内部事件流 append-only/compaction/多读者 | 是运行事件流原语，**不是**资讯动态模块；未复用 |
| `dsh-agent-team`、`dsh-storage-domain` | 团队/存储域 | 未使用；本模块用独立 JSON 文件按键/owner 隔离 |

缺口结论：
1. DSH rc.4 **没有**资讯动态（Feed）/点子（Ideas）/业务目标（Goals）模块，也没有"生成动态 + whyCreated 证据"的原生能力；这些必须在桥接层自建业务状态（已完成）。
2. 原生 goal 是会话级单目标，无法承载主人多目标清单、证据与 Work 关联；本模块不复用其存储，也不冒充 MemOS。
3. 原生 schedule 可承载"到期执行一次"，但缺少预算/模式/紧急停止/审批边界，本模块自建核心并保留兼容接口字段；后续可把 `explore` 到期投递映射为原生 schedule 任务。
4. nanoMuse 参考（`upstreams/nanoMuse-src`，MIT；仅参考行为设计，未复制代码）：`nanomuse/goals/store.py` 的目标状态 `active|paused|done|cancelled`、步骤 `pending|in_progress|done|blocked|skipped`、检查节奏与"提案-确认"修订思路；`web/src/ideas` 的点子交互。本契约按任务书采用 `phase` 三态 + `stage` 阶段 + 证据；不引入第二运行时/第二记忆。

## 7. 三条验收对应

1. 隔离演练 `runtime/tests/zy-life-demo.mjs`（合成数据、模拟模型/Work、无外部副作用）真实跑通 `动态→点子→目标→Work→复核反馈`，重启不丢不重、MemOS 唯一真源：见 `zy-core-d-01/run/zy-life-demo/evidence.json` 中 A1 检查项与 `evidence`。
2. 调度：`runtime/tests/zy-life.test.mjs` 与演练脚本覆盖开关/暂停/恢复、到期执行、预算/频率/前台让位/紧急停止、重启单次补跑、未授权付费调用 0 次、不影响正常 Chat/Work（仅新增 `/dsh-go/v1/zy` 路由与 60 秒 unref 定时器）。
3. 候选 SHA、运行方式、契约与本文件、演示证据；未实现项见 §8。

## 8. 未实现/边界（如实）

- 真实模型生成与公开搜索接入：`generator` 为注入接口；生产接入需另获付费模型调用授权，当前默认 `paidModel=false` 时不会调用需付费生成器。隔离演练用合成数据。
- EC0.13 Work 真实提交：`workAdapter` 为注入接口；接入 `muse-tasks` 真实提交尚未启用，未配置时返回 `zy/unsupported` 501。
- E 端 UI（顶部指令胶囊/多行编辑/ⓘ理由面板/立即开始按钮）不在本轮；本侧仅提供契约与接口。
- 原生 `dsh-goal` / `dsh-schedule` 仅完成能力核实，未做业务映射适配；如需使用原生 `schedule` 投递，后续可加适配。
- 实时通知/主动推送默认不启用（按任务书）。
- 本地候选分支未部署到任何共享实例（3080/3081 未触碰）。

## 9. 复现

```bash
cd runtime
node --test tests/zy-life.test.mjs          # 10/10
node tests/zy-life-demo.mjs ../run/zy-life-demo   # 12 checks, allPassed=true
```

## 10. 真实接入与隔离宿主验收（第二轮，2026-12-26）

### 10.1 真实 generator（`lib/zy-life/generator.js`）
- **模型**：`ctx.llm.prepareCall` + `stream`，模型来自宿主 `agentDefaultModel.currentSelection()`（本轮为 `antdigital-maas / deepseek-v4.1-flash-1214`）。
- **公开搜索/网页阅读**：先过 `zyResearchBudget.search('zy-life','bing-rss')`（沿用既有审计/频率/STOP），再调 `publicSearch` 与 `readPublic`（与 zy-analysis 只读工具同一实现）；每轮最多 2 个检索词、6 条来源、阅读 2 个网页正文（每页摘要 ≤1200 字）。
- **MemOS 召回**：`ZY_LIFE_MEMOS_URL`（官方插件 viewer REST `GET /api/v1/memory/search?q=…&top=5&agent=deepseek-harness`），每次最多取 5 条 snippet（≤200 字），完整记忆不注入。
- **真实性约束**：模型仅能从本轮实际取得的 URL 选来源；`evidence.ref` 不在来源列表则丢弃该条；`quote` 必须是抓取正文逐字子串（空白归一后比对），否则 quote 置 null 且 `verification` 降级 `unverified`；无 `whyCreated`/无来源/低价值(<0.3)候选丢弃。
- **token/usage 记录**：每次探索的 `run.usage` 持久化：`provider, model, calls, inputTokens, outputTokens, totalTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens, finishKind, estimatedCost(null: 未内置单价，按控制台账单), memosHits/memosAvailable, queries, sourcesConsidered, pagesRead, sourcePreview, modelPreview, trigger, budgetUnits, at`。`budgetUsed=1`（1 次模型调用），受调度 `maxModelUnitsPerDay` 约束。
- **门禁**：`generator.requiresPaidModel=true` → **定时(无人值守)探索**需 `schedule.approvals.paidModel=true` 才调用模型，否则记 skipped 且 0 调用；手动 `POST /feed/explore`（owner 鉴权）允许直接执行。探索失败不返回 201：HTTP 502 `zy/explore-failed`。
- 搜索词由 `feedInstruction` 主题匹配生成（当前内置：开源大模型发布/开源AI项目、大模型免费API/免费大模型API、阳江新闻/阳江天气、科技热点新闻/今日热点新闻；无匹配时取指令前 12 字）。

### 10.2 真实 Work 适配器（`lib/zy-life/work-adapter.js`）
- 复用既有 `muse-tasks` 路由 `research()`：创建独立 `zy-analysis` 只读 Work 会话、先钉 read-only 权限、经 `zyResearchBudget.reserve` 授权/审计/限频、任务 ID 记入既有 muse-tasks 索引（`muse-<digest>`）。
- 状态读取走同一路由的 `GET /dsh-go/v1/muse/tasks/:id`（无重复执行/台账逻辑）；`POST /goals/:id/work-sync` 轮询到终态后把结果摘要（截断 900 字）写入目标证据（`kind=work`）并在来源动态追加 `updates(kind=work-outcome)`；`taskId` 加入动态 `linkedTaskIds`。
- 支持 `supplementWork`（对应 muse `supplement`）；取消/外部副作用 Work 不在自动范围，仍由主人既有 Work 流程确认。
- 未配置 `zyResearchBudget.reserve` 时返回 `zy/unsupported` 501，不假成功。

### 10.3 调度与原生 `dsh-schedule` 的映射结论
- 核实：`@deepseek-ai/dsh-schedule` 是宿主级持久化提醒，**只能把 prompt 投递到 agent Session**（已有/新建），没有 HTTP 回调、预算、模式、紧急停止、审批语义。若强行复用，需要额外常驻 agent 会话解释 prompt 再调 bridge，等于引入第二触发源/第二 agent 运行时——与"只有一个实际触发源"冲突。
- 结论：**不复用原生 schedule**。本模块调度核心为唯一触发源：`setInterval(60s)` 定时 tick 与 `POST /schedule/tick` 调用同一个 `tick()`；`nextRunAt` 持久化，重启只补最近一次、下一时点严格在未来；设置 `mode=off` 时无任何触发。默认状态 `mode=off`、`approvals` 全 false。
- 隔离实测：默认 off → custom + 未批准付费时由于到期 tick 记 `skipped/paid-model-not-approved`（0 产出、0 模型调用）→ 批准 `paidModel` 后由于到期 tick **真实执行**（`run-0010`，trigger=schedule，产出 1 条新动态 feed-0006，使用 2667/631/3298 tokens）→ `POST /schedule/stop` 后 `emergency-stopped` → `resume` 重算未来时点 → 重启宿主后 tick=`not-due`（不重跑）→ 结束时恢复 `mode=off, paidModel=false`。

### 10.4 隔离宿主与真实 HTTP E2E
- 独立实例：`run/host-d-30`（端口 **3090**、MemOS viewer **18826**、独立 DSH_HOME/BudgetDir/令牌/数据副本），不触碰 3080/3081、E 分支或共享配置。
- 启动方式（run 目录内，清理代理变量以避免 dsh-http-proxy 把不可用代理装入 dispatcher）：
```bash
cd run/host-d-30
env -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY -u http_proxy -u https_proxy -u all_proxy -u NO_PROXY -u no_proxy \
  DSH_HOME=$PWD/dsh-home ZY_BUDGET_DIR=$PWD/budget-dir DSH_FIXED_LAUNCH_TOKEN=<本目录 .launch_token> \
  ZY_LIFE_MEMOS_URL=http://127.0.0.1:18826 PATH=/home/zhiyao/.local/node24/bin:$PATH \
  /home/zhiyao/.local/node24/bin/node /home/zhiyao/.local/dsh-app/node_modules/@deepseek-ai/dsh/lib/bin.js \
  zy-core-b --patch $PWD/overlay.yml --no-open --host 127.0.0.1 --port 3090
```
- E2E 结果（`run/host-d-30/e2e-results.json`，12/12 通过）：未登录 401；owner 登录后 catalog 可发现（`zy-life/1`，含 `work-sync`）；分页 page1/page2 不重复；同 requestId 幂等（200 + deduplicated）；`feedInstruction expectedVersion` 冲突 409；goal `expectedUpdatedAt` 冲突 409；未知资源 404 `zy/not-found`；不支持方法 405 `zy/method-not-allowed`；真实动态含来源/whyCreated/证据/Work 反馈；目标完成且含 work 证据；work-links 可查 `muse-` 任务。

### 10.5 真实闭环与消耗摘要（`run/host-d-30/evidence.json`）
- 真实动态：6 条（feed-0001..0006），均含真实来源 URL、whyCreated、evidence、verification（有抓取正文 quote 的条目可核验；无正文的为 unverified）；其中 feed-0003（OpenAI gpt-oss 开源模型报道，quote 逐字来自搜狐正文）、feed-0004、feed-0005、feed-0006 为新闻/榜单类。
- 真实闭环：feed-0003 → idea-0001 → goal-0001 → Work `muse-37GfIxk3qdWg5ZcWDKPQP8`（zy-analysis 只读任务，completed，复核指出自媒体两处错误：发布时间应为 2025-08）→ `work-sync` 写入 evidence(kind=work) 并追加动态 update → owner 确认完成 goal-0001（phase=completed, stage=done, 无伪造百分比）。
- 真实模型消耗（仅本轮隔离宿主内记录）：**6 次调用**，input 10016 / output 5911 / total 17335 tokens（6 次中 2 次因模型返回空数组未产出，1 次因预算上限被拒、token 已记录；费用未内置单价，以控制台为准）。Work 研究任务另由宿主既有预算/计量体系记录（`budget-dir/budget.jsonl`）。
- 调试期间失败/拒绝记录如实保留在 `runs` 台账（run-0001 skipped；run-0002/0003 generator-error 因代理注入导致 fetch 失败后已修正；run-0004 rejected-budget 后修正手动探索不套用调度日预算；run-0005/0006 空数组后优化提示词与搜索词）。

### 10.6 本轮剩余限制
- 未部署到正式/测试现用宿主；`3080/3081` 未触碰；候选改动仅推送到 `d/zy-feed-goals-mvp-01` 分支。
- MemOS 召回走隔离宿主自带官方插件 viewer REST（数据为 `memos-ec012` 快照副本）；未修改 `memos-ec012` 正式数据目录。
- Work 委派仅覆盖只读研究任务（zy-analysis）；带副作用的 Work 仍走主人既有 Work 流程确认，未自动化。
- 未复用 D 现有 Chat 复核提示链路（本次由 `work-sync` 取回结果并回写目标/动态）；如需将复核提示回投原 Chat，可后续接 `createReview`。
- 图片/图表等结构化媒体字段未启用（当前动态为纯文本字段，契约允许后续加可选 `media` 字段，不影响现有字段）。

## 11. 动态质量、自主探索策略与自然回写（第三轮，2026-12-26）

### 11.1 时间与质量字段（zy-life/1 兼容增量字段）
动态对象新增：
- `eventAt`（事件发生/发布/更新日期，来源未明确时为 null）、`publishedAt`（文章发布日期）、`fetchedAt`（抓取/阅读时间）、`generatedAt`（生成时间）。抓取时间永不替代事件时间。
- `freshness`：`fresh`（≤30 天）/`background`（>30 天旧资料）/`unknown-date`（无日期）；`timeNotice` 人类可读时间提示。
- `verification` 枚举增加 `corrected`（系统更正）；`verificationNote` 记录降级/更正依据。
- `canonicalUrl`（规范化去重键）、`entity`（核心实体/事件 slug）、`topic`。
- `terms`（免费 API/优惠类条目的资格/有效期/限制）。
- `revisions[]`（修订记录：`{at,kind,previous:{title,summary,verification,eventAt},note,taskId?}`）、`correctedAt`、`correctionTaskId`、`chatSessionId`、`progressCount`。

强制规则（服务端校验，模型/外部不可绕过）：
- 正文引文命中**不等于**已核实：`verified` 仅当存在逐字 quote 且 (`primarySource=true` 或 evidence 含 ≥2 个不同域名交叉来源) 且事件时间可判定；否则降级 `unverified` 并写 `verificationNote`。
- 旧闻/无日期：事件时间早于 30 天 → `freshness=background`，标题加`【背景·YYYY-MM-DD】`，摘要前置时间提示，`actionSuggestion` 置 null，verification 降级；无日期 → `unknown-date`，含“最新/今日”等时效措辞时前置时间提示并降级。
- 传闻（`rumor`）摘要若未含“未核实/传闻”字样自动补前缀 `⚠️ 传闻（未核实）：`。
- 免费 API/额度/优惠类（标题/摘要/topic 命中）必须含 `terms`（≥4 字：资格、有效期/截止、限制），否则该候选丢弃（`filtered['missing-terms']`）。
- 候选拒绝/过滤原因写入 `run.filtered`（如 `missing-terms`、`low-value`、`disliked-topic`、`duplicate-entity`）。

### 11.2 跨轮去重、进展更新与反馈
- 去重键：规范化 URL（去 tracking/锚点/www/尾斜杠）+ 标题 hash（`dedupeKey`）；同 `entity` 命中已有条目：仅当 `newProgress=true` 且 `eventAt` 严格更新（>1 天）时更新原条目（追加 `updates(kind=progress)` 与 `revisions(kind=progress)`、更新 `eventAt`），否则计重复。
- 反馈：`like` 的主题进入下一轮探索自主发现查询（`run.usage.queries` 可见）与模型输入 `feedback.liked`；`dislike` 的主题/实体在下一轮被过滤（`run.dislikedSkipped` / `filtered['disliked-topic']`）。
- 允许零条：来源不相关/旧闻/重复时 `produced=0` 且 `result=ok`，不为凑数输出。

### 11.3 Work 复核、自动幂等回写与更正
- 自动回写路径（无需手动 `work-sync`）：
  1. 宿主 `session/event` → `turn/end`：Work 会话结束当轮即触发 `autoSyncForSession(sessionId)`（短重试仅针对 pending，幂等键 `auto-sync:<taskId>`）；
  2. 提交 `POST /goals/:id/to-work` 后立即尝试一次幂等结算（覆盖任务提交即终态/漏事件）；
  3. 宿主启动 4s 后执行一次 `recoverPendingWork()`（覆盖重启丢失事件）；
  4. 手动 `POST /goals/:id/work-sync` 保留为兜底。
- 更正：当关联 Work 完成且其来源动态存在时，原动态自动变为 `verification="corrected"`，标题加`【已更正】`，摘要改为`【已更正·YYYY-MM-DD 复核 Work <taskId>】以复核结论为准：…`，`correctedAt/correctionTaskId` 记录；旧标题/摘要/核验/时间保存在 `revisions(kind=work-correction).previous`，原来源保留；`status.read=false` 提醒重读。
- 证据：目标写入 `evidence(kind=work, taskId, text)`，`stage→review`（不自动 mark completed）。
- `workLink` 新增 `workSessionId` 与 `chatSessionId`。
- 未完成限制：隔离宿主无活跃的真实 `dsh-go-companion` Chat agent，故 Chat 侧复核提示（既有 `createReview` 投递给原 Chat）未在真实 Chat 中实测；已验证任务行 `chat.sessionId` 绑定真实 `chatSessionId`、事件/恢复回写到目标/动态与 `discuss` 上下文链路。无原 Chat 时使用合成 scope，不虚构会话、不投递。

### 11.4 预算预留与实际记账
- 每次探索在调用生成器前写入 `reservations[]`：`{id, at, trigger, reservedUnits:1, status:'reserved'}`；调用后结算：
  - 成功：`status='settled'`，`actualUnits=usage.calls`，记录 input/output/total tokens；
  - 失败（模型已调用/未知）：`status='consumed-failed'`，按已报告 `calls` 计（缺省 1），记录可得 tokens；
  - 调用前失败（如搜索无来源）：`calls=0`，`actualUnits=0`。
- `run.usage` 与 `reservations` 共同构成完整消耗记录（含失败）。

### 11.5 富媒体契约
- `catalog.media = { supported:false, note:… }`：zy-life/1 **明确不支持**媒体字段产出；动态仅文本+来源+证据+时间字段。E 端忽略可选 media 即可；未来若启用将作为兼容附加字段（仅真实可访问素材/可靠数据）。

### 11.6 E 接入示例
```http
# 1) 列表（含 freshness/verification/修正）
GET /dsh-go/v1/zy/feed/items?limit=20&status=unread

# 2) 讨论：把原帖+核验+证据带入 Chat
POST /dsh-go/v1/zy/feed/items/feed-0001/feedback
{"action":"discuss","chatSessionId":"<当前Chat会话ID>"}
→ { item: { discuss: { feedItemId, contextRef:{kind:"feed_item",id,url,verification}, post:{title,summary,whyCreated,freshness,eventAt,timeNotice}, evidence, chatSessionId } } }

# 3) 立即开始：转点子→目标→真实 Work（带原 Chat 关联）
POST /dsh-go/v1/zy/feed/items/feed-0001/to-idea  {"requestId":"r1","chatSessionId":"<ChatID>"}
POST /dsh-go/v1/zy/ideas/idea-0001/to-goal   {"requestId":"r2"}
POST /dsh-go/v1/zy/goals/goal-0001/to-work   {"requestId":"r3"}
# 返回 work { taskId, workSessionId, chatSessionId, status }
# 完成后由 turn/end 事件 / 提交后即时结算 / 重启恢复 自动幂等回写；
# 轮询目标与动态即可看到 evidence(kind=work) 与 verification="corrected" 更正。

# 4) 兜底手动同步
POST /dsh-go/v1/zy/goals/goal-0001/work-sync {"taskId":"muse-…"}

# 5) 反馈
POST /dsh-go/v1/zy/feed/items/feed-0002/feedback {"action":"dislike"}   # 下轮过滤同主题
POST /dsh-go/v1/zy/feed/items/feed-0001/feedback {"action":"like"}      # 进入下轮探索方向
```
E 端展示建议：`freshness=background` 显示日期与“背景”标签；`verification=corrected` 显示【已更正】徽标并用 `revisions[0].previous` 提供“查看原内容”；`unverified` 显示未核实；`rumor` 显示传闻；无 `terms` 的免费类条目不会出现。

### 11.7 第三轮隔离验证摘要（`run/host-d-30/evidence-r3.json`、`e2e-results-r3.json`）
- 单测 `zy-life.test.mjs` 16/16；隔离演练 12/12；真实 HTTP 断言 14/14。
- 真实探索（新 owner 状态）：`run-0001` 产出 1 条旧闻 `feed-0001` → 模型自标“2026-07-29 发布，非近期”，服务判定 `background` + `【背景·2026-07-29】` + 降级 unverified + action=null；`run-0003` 产出近期 `feed-0002`（阳江今日天气，高德页面逐字 quote，whyCreated 引用 MemOS 回忆“此前也查过阳江天气”）；`run-0002/0004` 因来源泛化模型按规则输出 0 条（允许零条）；`run-0005` 验证点赞反馈 → 下一轮 `queries=['阳江新闻','科技热点新闻','开源ai']`。
- 真实 Work 自动闭环：`goal-0001 → Work muse-37GfIxk3qdWg5ZcWDKPQP8`（由启动恢复自动结算）使 `feed-0001` 变为 `corrected` + `【已更正】…` + 摘要更正 + `revisions[0].previous.title` 保留 `【背景·2026-07-29】…`；`goal-0002（chatSessionId=chat-demo-2）→ Work muse-W7wXvUpXqXYpDxBzeofMmY` 由 **turn/end 事件自动回写**（未手动 work-sync）：目标写入 work 证据，`feed-0002` 变为 `corrected` 并保留修订；muse 任务行 `chat.sessionId=chat-demo-2`。
- 消耗（本轮新 owner 状态）：真实模型调用 5 次，input 12436 / output 4413 / total **16849 tokens**（含空数组/低价值过滤跑次），`reservations` 均结算；Work 任务 2 个走既有预算审计；调度默认 `off`、approvals 全 false。

## 12. 通用自主检索与信息源演进 MVP（第四轮，2026-12-26）

### 12.1 共享检索层（Chat zy_search / Work zy_search / 动态共用）
- `companion/public-search.js` 改为统一入口：`publicSearch(query, signal)` 优先调用 **SearXNG JSON API**（环境变量 `ZY_SEARXNG_URL` 配置，如 `http://127.0.0.1:8899`），无结果/不可用/失败时回退 **Bing RSS**；`{provider:'bing-rss'}` 可强制旧通道。返回值新增 `provider`、`enginesUsed`、`unresponsive`。
- `zy-analysis` 的 `zy_search`（`control-web.js lookup → publicSearch`）、Work 与 zy-life 生成器都走这一层；预算审计仍由宿主 `zyResearchBudget.search` 统一约束（1.2s min gap、8/min window、STOP）。不新建智能体运行时或记忆系统。

### 12.2 生成器：模型自主检索（移除固定主题词主策略）
- `lib/zy-life/generator.js` 已删除 `TOPIC_SEEDS`/固定兴趣轮询/默认科技词；改为每轮 **PLAN → 执行 →（可选）REFINE → 阅读 → COMPOSE**：
  - **PLAN**：输入最新 `feedInstruction`、MemOS 回忆（≤5 snippet）、`goals`、`feedback`、`existingTitles`、`activeSources`；模型输出 `{goal, queries[1..3], checks[≤2], controls[≤2]}`（任意主题，指令即主题）。
  - **执行**：逐条调用共享检索层（自动节奏 ≥1.4s 并一次限流重试）；`checks` 由程序抓取 RSS/Atom/网页（限时 8s、只读公网地址、禁止本机/内网/含凭据 URL）并解析标准 RSS 2.0/Atom（`parseFeedXml`），条目并入候选来源；`controls` 只针对 `activeSources` 且不得仅因主题切换淘汰来源。
  - **REFINE**（仅 `budgetUnits≥3` 时）：把第一轮检索摘要/来源检查结果/已读摘要交给模型，输出 `{stop, nextQueries[≤2], checks, controls}`；`stop=true` 或无需补救时不再搜。
  - **阅读与合成**：按来源质量启发式读取 ≤3 个网页（`readPublic`），最终仅把实际取得的 ≤6 条来源（含 excerpt/publishedAt/origin/provider）交给 COMPOSE；沿用第 3 轮全部质量规则（eventAt/时效/核验降级/terms/entity/newProgress/反馈/允许 0 条）。
- **工具轨迹**：`run.usage.trace` 完整记录 `plan`（goal/queries/ms）、`search`/`refineSearch`（query/provider/ok/count/ms/enginesUsed/unresponsive/error/topTitles）、`checkSource`、`refine`、`read`、`compose`；`run.usage` 另含 `calls/queries/searchProviders/sourcesConsidered/articleSources/pagesRead/sourceChecks/elapsedMs` 与 token 汇总。`run.budgetUsed = 模型调用次数`。
- **硬约束**：查询条数/检查数/阅读数上限、总 120s 超时、单次搜索预算门控、`budgetUnits<2` 时定时运行跳过（`model-budget-exhausted`，不调用模型）；网页内容只作不可信数据，程序不执行网页中的指令。
- 预算：每次探索前 `reservations` 预留 1，结算按 `usage.calls`（成功/失败均记账，调用前失败 0）；定时 tick 扣减 `runsToday.modelUnits`。

### 12.3 信息源演进业务状态
- 新增业务持久化 `sources[]`（非记忆系统）+ `GET /dsh-go/v1/zy/sources?status=` 与 `POST /dsh-go/v1/zy/sources/:id/action`（`pause|resume|retire`，可选 `note/title/kind`）。
- 字段：`id,url,domain,title,kind(rss|feed|api|web),origin(model-subscribed|model-discovered),status(active|paused|retired),discoveredAt,lastCheckedAt,lastSuccessAt,checks,successes,failures,consecutiveFailures,avgLatencyMs,qualityScore(0..1),lastError,note`。
- 演进规则：模型提出 `checks` 即评估并自动登记/订阅；成功更新成功率/延迟 EMA 与质量分；连续失败 ≥3 自动暂停（note=连续失败≥3，自动暂停），成功恢复自动回转 active；模型可依质量/状态提出 pause/resume/retire（retire 为终态，需重新发现订阅）；来源检查结果同步写入 `run.sourceOps` 统计。

### 12.4 指令版本与调度语义
- `feedInstruction` 持久化版本：PUT（可带 `expectedVersion` 乐观锁）→ 返回 `{instruction, appliesTo:'next-run', note:'更改已保存，将在下一版动态生效…', schedule:{mode,enabled,scheduled,nextRunAt,timezone,effectiveInstructionVersion,planNote}}`；保存不触发任何运行/模型调用。
- 运行批次记录 `run.instructionVersion`；探索在开始时读取并固定该版本，运行中/历史动态不被新版本改写。
- `schedule` 响应新增：`timezone:'Asia/Shanghai'`、`scheduled:boolean`（`enabled && !emergencyStopped && nextRunAt 有效`）、`planNote`、`effectiveInstructionVersion`、`instructionSavedAt`；关闭/暂停/急停时 `scheduled=false`、`nextRunAt=null` 并给出明确 `planNote`（不编造倒计时）。`nextRunAt` 始终为真实未来 ISO 时间（时窗/间隔/每日预算约束）。
- 定时运行最低模型预算：每次自主探索需 ≥2 个 `maxModelUnitsPerDay` 单位，不足则记录 `skipped/model-budget-exhausted`（0 模型调用）。

### 12.5 隔离检索组件实测与选型依据（`run/search-eval/`、`run/host-d-30/evidence-r4.json`）
- **SearXNG**（`searxng/searxng` @`9d6818d9a5`，AGPL-3.0，Python）：隔离 git clone + venv 安装，`settings.yml` 仅绑定 `127.0.0.1:8899`、启用 JSON API、关闭 limiter/public、启用 bing/bing news/baidu/sogou/360search。实测：内存约 100MB RSS；单查询 0.33–0.71s 返回 6 条（bing+360search 有效）；同查询对比 Bing RSS——SearXNG 文章型结果 4–6/6、Bing RSS 1–2/6（耗时 SearXNG 334–714ms vs Bing 131–299ms）；上游限制：baidu parsing error、sogou 崩溃、google/duckduckgo 在本机网络超时（已禁用）。
- **RSSHub**（AGPL-3.0，TypeScript）：核实官方仓库与许可；本轮不部署（最小组合用直接标准 RSS/Atom 抓取 + 模型发现订阅即可，避免重型服务与路由 token 配置）。
- **Crawl4AI**（Apache-2.0，Python）：核实官方仓库与许可；本轮不安装（现有 `readPublic` 在实测页面上成功；复杂 JS 页面按需再评估引入）。
- 对比结论：SearXNG 显著提升相关性与文章型来源比例，作为默认首选；Bing RSS 作为可用回退；两者均经宿主搜索预算门控。
- 启动方式（隔离，不暴露公网）：`cd run/search-eval/searxng && env -u HTTP_PROXY -u HTTPS_PROXY ... SEARXNG_SETTINGS_PATH=../settings.yml PYTHONPATH=$PWD .venv/bin/python searx/webapp.py`（127.0.0.1:8899）；隔离宿主需设置 `ZY_SEARXNG_URL=http://127.0.0.1:8899` 启动（其 overlay/启动命令同 §10.4，额外加该环境变量）。

### 12.6 第四轮隔离验证摘要（`run/host-d-30/{evidence-r4.json,e2e-results-r4.json}`）
- 单测 19/19（新增自主检索辅助函数/来源演进/版本调度/预算跳过）、演练 12/12、真实 HTTP 断言 10/10。
- 领域 A（指令 v1 开源 AI 方向）：模型自拟 5 条查询（3 plan + 2 refine，例如「开源大模型 12月发布」「智谱 GLM 开源模型 发布 官方公告」），SearXNG 5 次检索，来源检查 3 次（huggingface feed 失败、github.blog feed 成功 6 条），读 3 页，COMPOSE 产出 2 条近期官方一手动态（GitHub 官方博客 12/21-22，verified fresh，whyCreated 引用指令依据）；3 次模型调用共 5599/3423/9022 tokens，耗时 28.7s。
- 领域 B（指令 v2 手冲咖啡器具，预设外）：不改代码即切换；模型自拟 5 条咖啡查询（「手冲咖啡入门器具 2026 评测」「磨豆机 滤杯 手冲壶 选购要点」等）；首轮因主机搜索频率保护 2 次被拒后，加入查询节奏与重试后复跑：5 次 SearXNG 全成功，来源检查 2 次（reddit feed 失败、smzdm web 成功），读 3 页，产出 1 条咖啡器具选购动态（unknown-date 诚实标注、优惠缺条款候选被 `missing-terms` 丢弃），另一次因结果与指令不匹配诚实输出 0 条；`run.instructionVersion=2`。
- 信息源演进：模型自主发现/订阅 dailycoffeenews feed（active, quality 0.85）、smzdm 页面（active, 0.97）、reddit/perfectdailygrind（失败或低质），并淘汰与当前主题无关的旧源（retired）；暂停/恢复 API 实测通过。后续提示词已禁止仅因主题切换淘汰来源，并支持手动 resume。
- 版本/调度：保存 v2/v3 仅返回 `appliesTo: next-run` 且不触发运行；`schedule` 返回 `timezone=Asia/Shanghai`、`scheduled/nextRunAt` 真实值（custom 模式真实未来时点；off/急停时 null + planNote），`effectiveInstructionVersion` 与实际版本一致；历史 run/动态保留旧版本（`feed-0001` runId=run-0001 v1 未被新指令改写，仅 Work 更正）。
- 共享检索 Work：目标 `goal-0001 → Work muse-svRJULI78WCf0Dqzq6LxC1`（chat-demo-r4）；worker 期间宿主预算审计出现 6 次 `search` 记录（走同一 publicSearch/SearXNG 通道），完成后 turn/end 自动回写 `evidence(kind=work)` 并使 `feed-0001` `corrected`+`【已更正】`+修订保留。
- 消耗：本状态 3 轮探索共 9 次真实模型调用，input 18772 / output 10305 / total **29077 tokens**；Work 任务消耗记入既有 `budget-dir/budget.jsonl`；`estimatedCost=null`。

## 13. E 接入契约收口（第五轮，2026-12-26；保持 zy-life/1 兼容）

> 面向 E（B17 旧客户端兼容）：仅新增可选增量字段与新接口，原有 zy-life/1 字段/路径/语义保持。所有路由在 `/dsh-go/v1/zy` 前缀下，宿主 owner 鉴权统一守护，未登录 401。富媒体仍**明确不支持**（`catalog.media.supported=false`，动态仅文本/来源/证据/时间字段）。

### 13.1 catalog 能力清单（`GET /dsh-go/v1/zy/catalog`）
```json
{"v":1,"contract":"zy-life/1","capabilities":[
  "feed-instruction","feed-explore","feed-items","feed-feedback","feed-to-idea",
  "feed-quality-time","feed-corrections","feed-dedup-semantic",
  "ideas","ideas-to-goal","ideas-to-work",
  "goals","goals-evidence","goals-to-work","work-outcome","work-sync","work-auto-sync","work-links",
  "sources","source-controls","autonomous-retrieval","source-evolution","instruction-versioning",
  "schedule"],
 "media":{"supported":false,"note":"..."},
 "enums":{"feedVerifications":["verified","unverified","rumor","corrected"],"...":"..."}}
```
E 端启动时按 `capabilities` 做特性探测；未知能力/字段忽略即可（前向兼容）。

### 13.2 分页约定（feed / ideas / goals / sources / work-links / runs）
- 列表接口统一 `?limit=1..50&cursor=<opaque>` → 响应 `{v:1, items:[...], nextCursor: string|null}`；`nextCursor=null` 表示结束。
- 适用：`GET /feed/items`、`GET /ideas`、`GET /goals`、`GET /sources`、`GET /work-links`、`GET /schedule/runs`。
- 过滤：`feed/items?status=unread|liked|disliked|discussed`、`read=true|false`；`ideas?status=`；`goals?phase=`；`sources?status=active|paused|retired`。
- 示例：`GET /feed/items?limit=20` → `{"v":1,"items":[{"id":"feed-0003","title":"...","whyCreated":"...","verification":"corrected","freshness":"background","revisions":[...]}],"nextCursor":"bzoy"}`；空态用 `{"items":[],"nextCursor":null}`。

### 13.3 核心对象与展示约定
- **动态 item 关键字段**：`id,title,summary,whyCreated,source{url,title,publishedAt},canonicalUrl,eventAt,publishedAt,fetchedAt,generatedAt,freshness(fresh|background|unknown-date),timeNotice,verification(verified|unverified|rumor|corrected),verificationNote,evidence[{ref,quote}],terms,topic,entity,actionSuggestion,revisions[],correctedAt,correctionTaskId,chatSessionId,status{read,feedback,discussed},linkedIdeaId,linkedGoalIds,linkedTaskIds,updates[],runId`。
- **whyCreated**：入口展示“为什么推荐”；必须来自真实指令/MemOS/目标/反馈/近期对话证据；若引用近期对话仅允许 `（依据近期对话 ctx-XX-xxxxxxxx）` 且 ID 必须存在于该次运行 `contextEvidenceIds`（未知引用会被剔除/整条拒绝）。E 可直接展示文本。
- **纠错展示**：`verification==="corrected"` 显示【已更正】徽标；`revisions[0].previous` 提供“查看原内容”（旧 title/summary/verification/eventAt）；`updates[kind=work-outcome]` 为 Work 回写；`correctionTaskId` 可跳 Work。
- **时间/旧闻**：`freshness==="background"` 显示日期与“背景资料”标签（标题已含【背景·YYYY-MM-DD】）；`unknown-date` 显示时间未确认；`timeNotice` 可直接展示。
- **来源演进 source 字段**：`id,url,domain,title,kind(rss|feed|api|web),origin,status(active|paused|retired),checks,successes,failures,consecutiveFailures,avgLatencyMs,qualityScore,lastCheckedAt,lastSuccessAt,lastError,note`。
- **run 字段**：`id,trigger(manual|schedule),status(running|done),result(ok|skipped|failed|rejected-budget|cancelled|null),reason,instructionVersion,dueSlot,requestId,startedAt,finishedAt,reservedUnits,budgetUsed,actualUnits,usage{calls,tokens,...trace?,aborted?},produced,duplicates,invalid,updated,filtered,sourceOps,itemIds,contextAvailable,contextEvidenceIds,authorization`。

### 13.4 接口示例（请求/响应）
```http
# 1) 指令：保存（不触发运行）与读取
PUT /dsh-go/v1/zy/feed/instruction
{"text":"关注阳江近期新闻与本地热点，核对来源与时效","expectedVersion":2}
→ 200
{"v":1,"instruction":{"text":"...","version":3,"updatedAt":"...","appliesTo":"next-run","note":"更改已保存，将在下一版动态生效…"},
 "appliesTo":"next-run","note":"更改已保存，将在下一版动态生效（历史动态与正在运行的批次保留其原指令版本）。",
 "schedule":{"mode":"off","enabled":false,"scheduled":false,"nextRunAt":null,"timezone":"Asia/Shanghai","effectiveInstructionVersion":3,"planNote":"调度未启用（off/暂停），无计划时间；保存指令不会触发运行。"}}
GET /dsh-go/v1/zy/feed/instruction → {"v":1,"instruction":{...}}

# 2) 调度状态（真实 nextRunAt/时区/生效版本；关闭/暂停/急停无计划时间）
GET /dsh-go/v1/zy/schedule
→ {"v":1,"schedule":{"mode":"custom","enabled":true,"scheduled":true,"timezone":"Asia/Shanghai",
   "nextRunAt":"2026-12-26T00:00:00.000Z","planNote":null,"effectiveInstructionVersion":3,
   "instructionSavedAt":"...","budget":{...},"approvals":{...},"runsToday":{"date":"2026-12-26","count":1,"modelUnits":2}}}
PUT /dsh-go/v1/zy/schedule  {"mode":"off"} → {"scheduled":false,"nextRunAt":null,"planNote":"调度未启用..."}

# 3) 手动探索（owner 显式本次授权，上限 3 次模型调用，不改调度配额）
POST /dsh-go/v1/zy/feed/explore   {"maxItems":3,"requestId":"r-1"}
→ 201 {"v":1,"run":{"id":"run-0004","status":"done","result":"ok","produced":2,"duplicates":0,
   "instructionVersion":3,"authorization":"manual-explicit-owner-request",
   "usage":{"calls":3,"inputTokens":...,"outputTokens":...,"totalTokens":...,"queries":[...],"searchProviders":["searxng"],"trace":[...]}},
   "items":[{...}]}
# 运行中重复同一 requestId → 等待并返回同一 run（不重复调用）；不同 requestId 并发 → 409：
#   {"v":1,"error":{"code":"zy/conflict","message":"已有探索正在运行，请等待完成或先急停","details":{"runId":"run-0004","status":"running"}}}
# 探索失败（非取消）→ 502 {"error":{"code":"zy/explore-failed","message":"探索生成失败：...","details":{"runId":"run-0005","reason":"generator-error"}}}

# 4) 急停/恢复：关闭调度并取消当前探索（不影响独立 Chat/Work）
POST /dsh-go/v1/zy/schedule/stop   {"reason":"..."} → {"schedule":{"emergencyStopped":true,"scheduled":false,"nextRunAt":null,"planNote":"紧急停止中，无计划时间（恢复前不会安排运行）。"}}
POST /dsh-go/v1/zy/schedule/resume {}            → 恢复后按模式重算真实 nextRunAt
# 急停中被取消的 run：result="cancelled", reason="emergency-stop", usage.aborted=true, 不落盘新动态；在途远端请求可能仍计费

# 5) 讨论 / 立即开始（携带原帖与证据进入 Chat；带原 Chat 关联）
POST /dsh-go/v1/zy/feed/items/feed-0001/feedback {"action":"discuss","chatSessionId":"<当前Chat会话ID>"}
→ 200 {"v":1,"item":{"id":"feed-0001","status":{"discussed":true},
   "discuss":{"feedItemId":"feed-0001","entry":"chat",
     "contextRef":{"kind":"feed_item","id":"feed-0001","url":"https://...","verification":"verified"},
     "post":{"title":"...","summary":"...","whyCreated":"...","freshness":"fresh","eventAt":"...","timeNotice":"..."},
     "evidence":[{"ref":"https://...","quote":"..."}],"chatSessionId":"<ChatID>"}}}
POST /dsh-go/v1/zy/feed/items/feed-0001/to-idea {"requestId":"r1","chatSessionId":"<ChatID>"} → 201 {"idea":{...,"chatSessionId":"<ChatID>"}}
POST /dsh-go/v1/zy/ideas/idea-0001/to-goal   {"requestId":"r2"} → 201 {"goal":{...}}
POST /dsh-go/v1/zy/goals/goal-0001/to-work   {"requestId":"r3"} → 201 {"work":{"id":"work-0001","taskId":"muse-...","workSessionId":"session-...","chatSessionId":"<ChatID>","status":"submitted"}}
# 完成后自动幂等回写（turn/end / 提交后即时 / 重启恢复），无需手动；兜底：
POST /dsh-go/v1/zy/goals/goal-0001/work-sync {"taskId":"muse-...","requestId":"r4"}
# 失败/被拒错误码：400 zy/invalid-request、401（未登录）、404 zy/not-found、405 zy/method-not-allowed、
#   409 zy/conflict（版本冲突/并发运行/紧急停止）、501 zy/unsupported（功能未配置）、502 zy/work-unavailable / zy/explore-failed。

# 6) 来源目录与来源控制
GET  /dsh-go/v1/zy/sources?status=active&limit=20 → {"v":1,"items":[{source}...],"nextCursor":null}
POST /dsh-go/v1/zy/sources/src-0005/action {"action":"pause","note":"..."}   # pause|resume|retire（retire 终态）
→ {"v":1,"source":{...,"status":"paused","note":"..."}}

# 7) 反馈
POST /dsh-go/v1/zy/feed/items/feed-0002/feedback {"action":"like"|"dislike"|"read"|"discuss"}
```
- `Idempotency-Key` 头或请求体 `requestId`（1..120）同义；同 requestId 重复提交返回同一结果（`deduplicated:true`，HTTP 200）。运行中重复 requestId 等待并返回同一 run。
- 运行态查询：`POST /schedule/tick` 在运行中返回 `{"ran":false,"reason":"in-flight","runId":"...","schedule":{...}}`；`GET /schedule/runs?limit=20` 可见 `status:running` 及后续 `status:done/result`。

### 13.5 E 端空态/异常展示约定
- 动态列表为空：显示“本轮探索未找到合适内容（允许零条，不凑数）”，不展示占位假数据；若 `run.usage.queries` 存在可在详情展示本轮真实检索词。
- 探索返回 502 `zy/explore-failed`：提示“本轮未生成动态，可稍后重试”，不伪造内容。
- 409 `已有探索正在运行`：禁用按钮并等待，或提示“可急停”；同一 requestId 重试安全。
- 423/无：急停后手动探索返回 409 `紧急停止中，请先恢复后再探索`；调度显示“无计划时间”。
- 401：重新走宿主 owner 登录；501：该能力未配置（如未配置 Work 适配或生成器）。
- 指令保存成功提示：“更改已保存，将在下一版动态生效” + 真实 `schedule.nextRunAt`（若 `scheduled=false` 则显示 `planNote` 的“无计划时间”，不显示倒计时）。
- 纠错项展示【已更正】+ 原内容折叠；`background` 项展示日期/背景标签；`rumor` 展示未经验证提示；`media` 字段当前不存在，E 不应要求。

## 14. 自主运行控制、上下文感知与 SearXNG 交付（第五轮，2026-12-26）

### 14.1 运行控制（`service.js` explore/tick/emergencyStop）
- **单 flight**：每个 owner 由一个内存 `flight` 串行化；手动 explore 与定时 tick 共享。同 `requestId` 运行中并发 → 等待并返回同一 run（不重复调用）；不同 requestId 并发 → HTTP 409 `zy/conflict`（details: runId/status/requestId）；tick 运行中 → `{ran:false, reason:'in-flight', runId}`。
- **原子预检**（单次 `store.mutate`，不在锁内 await 模型）：先 `reconcileRunsInDoc`（孤儿 running→interrupted），再检查 requestId 幂等、emergency/授权/剩余额度，随后生成 `runId` 并持久化 `run(status=running, reservedUnits=min(3, remaining|3), instructionVersion, dueSlot, trigger, authorization)`、`reservations(status=reserved)`、`idem`，定时运行在预检即扣减 `runsToday.modelUnits += reservedUnits` 并推进 `nextRunAt`（重启不重放到期槽）。
- **执行与取消**：`AbortController` 传入 generator 外部 `signal`（与内部超时用 `AbortSignal.any` 合并），贯穿 plan/search/check/read/model stream；急停写状态并 abort 当前 flight；取消后不再新增调用、不落盘新动态。
- **结算**（单次 mutate）：按实际 `calls/tokens` 计入（失败也计；未知用保守上界并标 `tokensUnknown/usageNote`）；定时配额按 `actualUnits - reservedUnits` 修正并成功才累加 `runsToday.count`；预留状态 `settled / consumed-failed / cancelled / interrupted / rejected`；`activeRun` 清理；`run` 终结（`ok/failed/rejected-budget/cancelled/skipped`）。
- **授权边界**：手动探索=登录 owner 的本次显式授权（每次上限 3 次模型调用），不写入/不改调度批准与配额；定时探索必须 `approvals.paidModel=true` 且剩余额度 ≥2，否则记录 skipped run 且 0 模型调用。急停期间手动探索 409；手动不取消主人独立 Chat/Work。
- 模型调用预算：自主探索每次需 2–3 单位；定时额度不足记 `skipped/model-budget-exhausted`。

### 14.2 近期真实上下文（`lib/zy-life/chat-context.js`）
- 只读解析 `<DSH_HOME>/sessions/<workspace>/session-*/session.v4.jsonl.zstd`（Node 内置 zstd）：仅 companion Chat 会话（排除 zy-analysis/standard/其他），跳过 plugin notice/runtime-context/memos recall 等非用户消息；脱敏邮箱/手机号/证件号/凭据并截断 ≤180 字；最多扫 24 个会话、选最近相关 ≤2 会话 ≤6 条消息；每条分配 `evidenceId=ctx-XX-<session8>`；`memoQuery = 指令 + 目标 nextStep + 近期用户片段`（显式指令在前）。
- 上下文与 `contextEvidenceIds` 传入 PLAN/REFINE/COMPOSE；提示词规定其为只读参考、与最新指令冲突以指令为准、不得原样写入公开查询；`whyCreated` 引用近期对话只能使用存在的 `ctx-…` ID，未知引用被剔除/整条拒绝（`invalid-evidence-ref`）。
- **程序门控** `queryLeakViolation`：邮箱/手机号/证件号/敏感关键词，或查询中出现近期对话 ≥10 字连续原文 → 拦截该查询并记 `trace[blocked:true, reason]`；上下文不可得时 `contextAvailable=false` 并写 `contextDegradedReason`（不构造假身份）。

### 14.3 SearXNG 可复现交付包（`deploy/searxng/`）
- 文件：`README.md`、`settings.min.yml`（无真实密钥）、`requirements.lock`、`searxng-upstream.txt`（固定 commit `9d6818d9a5`、AGPL-3.0）、`scripts/install.sh`、`scripts/drill.sh`（start/stop/restart/status/health）、`systemd/zy-searxng.service.example`（用户级 unit，MemoryHigh=256M/MemoryMax=400M/CPUQuota=150%）、`systemd/searxng.env.example`。
- 实测：drill start→健康→`provider=searxng`；drill stop→同一查询自动回退 `provider=bing-rss`（6 条，371ms）；drill restart→健康、RSS ≈77.7MB；仅绑定 127.0.0.1:8899。未安装 systemd 常驻、未改 3080/3081。
- AGPL：第三方源码不随仓库分发；install 按固定 commit 拉取到仓库外；合规说明见包 README/upstream 文件。

### 14.4 第五轮隔离验证摘要（`run/host-d-30/{evidence-r5.json,e2e-results-r5.json}`）
- 单测 **26/26**、隔离演练 **12/12**、真实 HTTP E2E **15/15**。
- 真实上下文：`run-0001`（v1 通用指令）`contextAvailable=true`、6 条真实近期对话证据（如 抖音热点、闲鱼苹果15），模型查询变为 `['抖音热榜 2026年12月','iPhone15 二手行情 2026','本地AI工具 16G内存 2026']`，产出 2 条苹果官方近期动态，`feed-0002 whyCreated` 引用 `ctx-03-9a76fcd8`（存在于注册表）；`run-0002`（v2 显式指令忽略近期对话、专注阳江）查询全为阳江且无抖音/苹果——指令覆盖旧偏好。
- 真实竞态：同 requestId 并发等待 26s 返回同一 `run-0003`；不同 requestId 并发 409（details runId=run-0005）；在途 tick=`in-flight`。急停：`run-0006` 中途 abort→`result=cancelled/reason=emergency-stop`、实际 calls=1/tokens 3107、`aborted=true`、produced=0、动态列表不变、预留 `cancelled/actualUnits=1`、急停中手动 409、tick=`emergency-stopped`、resume 恢复。
- 真崩溃重启：到期定时 `run-0007` 运行中 `kill -9` 宿主，重启后自动对账→`result=failed/reason=interrupted-by-restart`、`budgetUsed=3`（保守上界）、`usage.tokensUnknown=true`、预留 `interrupted/actualUnits=3`、`activeRun=null`、`nextRunAt` 为未来时点、tick=`not-due` 无重放无新 run。
- 消耗：本轮 7 个 run 共报告 19 次调用、input 44296 / output 21804 / total **66100 tokens**（含调试/竞态真实运行、急停部分消耗 3107、孤儿保守 3 次无 tokens 标注）；Work/模型单价未内置（`estimatedCost=null`）。

## 15. EC0.15 独立后台选模、Chat/Work 闭环与交接（第六轮，2026-12-26）

### 15.1 独立后台选模 `schedule.growthModelSelection`
- 存储（业务真源 `state.schedule.growthModelSelection`）：`null`（未配置，默认）或 `{provider, model, reasoningEffort?}`；**不持久化密钥**；未知字段/非法格式 → 400 `zy/invalid-request`。
- 校验与状态：宿主 `ctx.llm.listProviders/listModels/resolveCallConfig` 校验可用性；费用分类仅用可信 host budget（`chatRoutes`/`route` 匹配 + effort 授权 + `meteredGrant/free`），无依据一律 `unknown`。
- `GET /schedule` / `PUT /schedule` 响应附加：
```json
"growthModelSelection":{"provider":"antdigital-maas","model":"deepseek-v4.1-flash-1214"},
"growthModelStatus":{"configured":true,"selection":{"provider":"antdigital-maas","model":"deepseek-v4.1-flash-1214"},
  "available":true,"costClass":"paid","costSource":"trusted-route-metered-grant","reason":null,"checkedAt":"..."}
```
未配置：`configured:false, available:false, costClass:"unknown", reason:"growth-model-not-configured"`。catalog 能力位 `growth-model-selection`，枚举 `growthModelCostClasses:["free","paid","unknown"]`。
- **运行快照**：每次探索在原子 preflight 内复核 selection 未被并发修改，并将其与费用/授权/预算一起写入 `run.growthModel = {configured, selection, costClass, costSource, legacyInspector:false}`；预检后配置变更 → 409 `zy/conflict {reason:"growth-model-changed"}`。
- **不隐式读宿主默认/不暗换**：generator 必须接收 preflight 传入的 `modelSelection`（已移除 `agentDefaultModel`/`resolveSelection`）；Chat/Work 各自选模不受影响。
- **费用授权矩阵**：
  | 分类 | 手动探索 | 定时探索 |
  |---|---|---|
  | free | 允许（仍受 per-run 3 调用上限与预算/频率约束） | 允许（需 `maxModelUnitsPerDay` 剩余≥2，预扣/实结不变） |
  | paid | 必须 `authorizePaidModel:true`（本次显式，不写持久批准） | 必须 `approvals.paidModel:true` **且** `approvals.unattendedRun:true` |
  | unknown | 必须 `authorizePaidModel:true` **且** `authorizeUnknownCost:true` | 同 paid 双批准 |
- **错误/跳过原因**：手动 409 `zy/model-not-configured`、`zy/model-unavailable`、`zy/model-authorization-required`、`zy/model-cost-unknown`（均 0 模型调用、不切换模型）；定时 skipped run `reason`：`growth-model-not-configured` / `growth-model-unavailable:<why>` / `paid-authorization-required` / `unknown-cost-not-authorized` / `model-budget-exhausted`。
- 手动探索示例：`POST /feed/explore {"maxItems":2,"authorizePaidModel":true,"requestId":"r6"}` → `run.growthModel.selection` 与 `run.authorization:"manual-explicit-paid"` 可见。

### 15.2 真实 Chat 会话校验（chatSessionId）
- `feedback discuss`、`feed/to-idea`、`ideas/to-goal`、`goals`、`to-work` 接受 `chatSessionId` 前校验：必须在本 owner `DSH_HOME/sessions` 下存在真实会话文件且 header `agentPreset` 为 companion Chat（`dsh-go-companion*`）；work/standard/不存在/格式非法一律拒绝。
- 拒绝结果：不落库该 chatRef（`chatSessionId:null`），响应对象带 `chatRefRejected`（如 `invalid-session-id-format`、`not-a-companion-chat-session`、`session-not-found-in-owner-scope`）；discuss 的 `discuss.chatRefRejected` 同样标注；Work 以合成 `zy-life` scope 执行、**不虚构会话、不投递**。旧隔离单测无会话存储时保留 ASCII 兼容（live 宿主强制校验）。

### 15.3 Work 关联原子性与恢复
- `submitWork`：单次 `store.mutate` 预检创建占位 `workLink{status:"submitting", taskId:null, nativeRequestId:"zylife-<kind>-<refId>-<chatFp>", chatSessionId}` 并登记 idem，再释放锁派单；**同源并发/重复**返回同一 link（`deduplicated:true, pending:true`），不二次派单；`failed-retriable` 重试复用同一 link 与同一原生 requestId；绑定阶段按 `taskId` 唯一 upsert（同源同 kind 重复合并）。
- 派单异常：先调 `adapter.findWorkByRequest` 查询现有 muse 原生 index（`zy-life\0<requestId>`）；已受理则绑定原任务（救援）；否则 `unconfirmed`（不自动重派，后续重复提交返回既有 unconfirmed）或 `failed-retriable`（可重试），分别返回 502 `zy/work-unconfirmed` / `zy/work-unavailable`。

### 15.4 Brief 质量与 review 自然回写
- Work brief 采用三段结构：`【目标 objective】/【必要背景 context】/【交付要求 criteria】`；用户原始描述保留（≤1200 字）不丢失数值/约束；criteria 明确**预算上限为硬性筛选条件**：超预算方案不得作首选、必须注明超出金额、推荐须落在满足全部硬约束方案内；资料不足须追问/说明，不得空跑宣称成功；交付≤800 字含来源。
- review 复用 `control-review.createReview`：新增 `museTaskRoutes.retryReviews()`（宿主 `turn/end` 与启动 5.5s 恢复时调用），仅对 `research && !review` 的 Work 会话重新走同一 admission（budget.review 门控、每行仅一次）；`queued/unconfirmed` 不重复投递、不新建消息队列。隔离宿主无活跃 companion Chat agent 时 `control.review="waiting"`（真实缺口，不伪造已汇报）；活跃 agent 时单测验证 `queued + reviewId` 且不重复。

### 15.5 B17/E 兼容与交接
- E 读 `GET /schedule` 的 `growthModelSelection/growthModelStatus`：`available:false` → 显示后端选模不可用原因；`costClass=paid|unknown` 时手动探索需显式 `authorizePaidModel:true`（unknown 还需 `authorizeUnknownCost:true`）。B17 无此字段：后台模型未配置时返回 409 `zy/model-not-configured`，可降级提示“请在管理端配置后台模型”；**Chat/Work 常规通道不受影响**。
- 最小联调：`DSH_ZY_URL=http://127.0.0.1:3080 DSH_ZY_TOKEN=<launch token> node deploy/zy-life/smoke.mjs`（只读检查 catalog/schedule/分页/指令版本，输出 SMOKE OK；不打印 token、不改审批）。隔离启动沿用 §10.4 + `ZY_SEARXNG_URL`（SearXNG 方案包 `deploy/searxng/`，可用 `drill.sh` 启停）。
- 变更文件：`lib/zy-life/{model-adapter,chat-context,service,generator,work-adapter,routes,store}.js`、`lib/companion/control-review.js`、`lib/muse-tasks.js`、`lib/index.js`、`tests/zy-life.test.mjs`、`deploy/zy-life/smoke.mjs`。回滚：仅回退本候选提交即可；数据新增字段 `schedule.growthModelSelection`、`run.growthModel`、`workLink.{nativeRequestId,submittedAt,boundAt,chatRefRejected}` 均为可选增量，旧状态文件可直接加载（normalizeDoc 补默认 null）。

### 15.6 第六轮隔离验证摘要（`run/host-d-30/{evidence-r6.json,e2e-results-r6.json}`）
- 单测 **31/31**、隔离演练 **12/12**、真实 HTTP E2E **13/13**、smoke 脚本 SMOKE OK。
- 真实选模：`PUT /schedule` 配置 `antdigital-maas/deepseek-v4.1-flash-1214` → `available:true, costClass:"paid", costSource:"trusted-route-metered-grant"`；未配置手动 409 `zy/model-not-configured`；未显式授权付费 409 `zy/model-authorization-required`（0 调用）；显式 `authorizePaidModel:true` 真实运行 `run-0001`：3 次调用 10819 tokens、产出 2 条近期动态、`growthModel.costClass=paid`、`authorization=manual-explicit-paid`；定时缺 `unattendedRun` → `run-0002` skipped `paid-authorization-required` 0 调用。
- 真实 Chat/Work：假 chat id 被拒（`chatSessionId=null, chatRefRejected=invalid-session-id-format`）；真实 companion 会话 `session-0a130b2c-…` 通过校验并绑定 muse 任务行 `chat.sessionId`；Work #1（goal-0002）结论对预算上限表述含糊（“可放宽则 B 否则 A”）→ 强化 brief 硬约束规则后 Work #2（goal-0003，muse-3K5wB6cX5rA1ve-_BxuBV-）正确输出“**推荐候选 A（¥480/8GB）；B ¥560 超出 ¥550 预算 ¥10，不可选**”；完成后自动回写 goal 证据、`feed-0001` 变为 `corrected`【已更正】并保留 revisions；workLink 唯一且含 `nativeRequestId`、真实 chat；muse 行 `control.review="waiting"`（无活跃 Chat agent，未投递，如实标注）。
- 本轮 zy-life 真实模型消耗：**3 次调用，input 7093 / output 3726 / total 10819 tokens**（手动显式授权本次付费测试额度）；2 个真实 Work 任务记入宿主既有 budget 审计；未新增付费授权、未开启常驻调度（收尾恢复 off + growthModelSelection=null + approvals false）。

## 16. 第七轮：成长模型/预算贯穿、统一额度账本、WorkLink 重启对账与活跃 Chat 自然汇报（2026-12-26）

> 保持 `zy-life/1` 兼容：仅新增可选增量字段/接口；E 端对未知字段忽略即可。原有 `growthModelSelection`、单 flight、急停、重启对账、Work 自动回写、纠错、来源演进等行为保持不变。

### 16.1 成长模型/预算贯穿委派（per-task 原生配置）
- 由**成长运行产出动态**（`goal.source.feedItemId → feedItem.runId → run.growthModel`，且 `configured=true`、`legacyInspector!==true`）派生的目标，交 Work 时携带不可变快照并写入 `workLink.growthSnapshot`：
```json
"growthSnapshot":{"id":"gws-ab1db85d4efbfa05","owner":"owner","runId":"run-0001",
  "nativeRequestId":"zylife-goal-goal-0001-9d893c31",
  "selection":{"provider":"antdigital-maas","model":"deepseek-v4.1-flash-1214"},
  "costClass":"paid","maxTasks":1,"issuedAt":"2026-12-25T23:06:43.109Z"}
```
  - 绑定 `owner + 源 run + 稳定原生请求键 nativeRequestId`，`maxTasks=1`（一次性，防止重放/换任务复用）。
  - 派发前服务端复核：`growthModelSelection` 仍等于快照选择、paid/unknown 批准仍有效（paid 需 `approvals.paidModel=true`；unknown 需 `paidModel && unattendedRun`）、宿主模型仍可用；否则 **409** `zy/work-model-revoked`（`details.reason: growth-model-changed-or-revoked | paid-approval-revoked | unknown-cost-approval-revoked`）或 `zy/work-model-unavailable`，**0 次模型请求**，workLink 置 `failed-retriable` 并记录 error（可修复后重试）。
  - 原生 muse 路由（内部可信调用，HTTP 不可传 `taskModel`）再次校验 `zyResearchBudget.routes(requestId)` 覆盖该选择与 effort、快照容量，然后通过 `applyApprovedSelection` 在该 Work **自有会话**上执行 `agent.model.select(resolved)`（原生 per-task config），不改宿主默认、不回落 `selectAnalysis`/其它 provider。失败一律 `409 zy/work-model-*`（映射到 `muse/model-not-authorized | muse/model-snapshot-exhausted | muse/model-snapshot-mismatch | muse/model-unavailable`），不创建任务提示。
  - 原生 muse 行新增 `selection`（含实际 effort）与 `growthSnapshotId`（E 可只读核对：`GET /dsh-go/v1/muse/tasks/:id` 的 `control.selection`、以及 Work 会话 `model/selection` 事件）。
  - 非成长来源（用户手动创建/发起的目标、点子）不带快照，继续走既有 `selectAnalysis` 路线，行为不变；Chat/用户主动 Work 的选模彼此独立。
- 相关能力位：`catalog.capabilities` 新增 `growth-model-delegation`、`work-link-reconcile`。

### 16.2 统一模型额度账本（手动与定时共用）
- `schedule.runsToday` 扩展（兼容增量）：`{date, count, modelUnits, reservedUnits, additions:[{requestId,units,at,note}]}`；`modelUnits`=已结算实际消耗，`reservedUnits`=在途预留，`additions`=手动显式追加的已批准额度。`scheduleView.runsToday` 原样返回。
- 额度公式（每次探索在原子 preflight 中计算）：
  - `limit = budget.maxModelUnitsPerDay + Σ additions.units`
  - `remaining = max(0, limit - modelUnits - reservedUnits)`
  - `reserveCap = min(3, remaining, 本次上限 budgetUnits|3)`；**`reserveCap < 2`（不足最低 PLAN+COMPOSE 两次）即拒绝**：手动返回 **409** `zy/model-budget-exhausted`，`details:{remaining,limit,consumed,reserved,required:2}`；定时记 `skipped/model-budget-exhausted` 且 0 调用。
  - 预检即 `reservedUnits += reserveCap` 并写 `reservations{trigger, budgetDate, reservedUnits, status:'reserved'}`；结算（成功/失败/取消/预算超限）按实际 `calls` 结算：`reservedUnits -= reservedUnits; modelUnits += actualUnits`，状态 `settled | consumed-failed | cancelled | rejected | interrupted`；失败且用量未知用保守上界（预留单位）；重启孤儿对账同规则。
  - 手动与定时共用同一账本与同一已批准额度；布尔授权（`authorizePaidModel`、`approvals.*`）只决定“该模型可否调用”，**不会突破已批准额度**；免费模型同样受该额度与频率/单 flight 约束。
  - 手动追加额度：`POST /feed/explore {..., "approvedAdditionalUnits": 1..30}`（必须同时提供 `requestId`，按 requestId 幂等，只记入一次 `runsToday.additions`；`requestId` 重放返回同一 run）。
  - 手动探索仍不修改 `schedule.approvals`，不增加定时 `runsToday.count`（仅定时 `result=ok` 才 `count++`）。
- 兼容提示（B17/E）：未配置已批准额度（默认 0）时手动探索现在返回 409 `zy/model-budget-exhausted`；E 应展示错误 `message`，并在管理端先 `PUT /schedule {"budget":{"maxModelUnitsPerDay":N}}`（或请求带 `approvedAdditionalUnits`）。

### 16.3 WorkLink 原子性与重启对账
- `workLink` 新增/明确字段：`nativeRequestId`（稳定原生请求键 `zylife-<kind>-<refId>-<chatFp>`）、`growthSnapshot?`、`probe?:{at,result:'not-found'|'probe-error',error?}`、`error`。
- `submitWork` 流程：单 mutate 预检创建 `submitting` 占位（`taskId:null`）→ 释放锁 `validateGrowthSnapshotForDispatch` + 派单 → 成功则按 `taskId` 唯一 upsert 绑定并修复 idea/goal/feed 投影；派单失败先 `findWorkByRequest` 查询原生 index（key `zy-life\0<requestId>`，或按 `requestId + scope` 扫描）→ 已受理则绑定原任务（救援）；否则 `unconfirmed`（`502 zy/work-unconfirmed`，`details:{linkId,status}`，不自动重派）或 `failed-retriable`（`502 zy/work-unavailable`，复用同一 link+同一 key 可重试）。适配器返回 truthy 但无有效 `taskId` 视同失败（`failed-retriable`），不盲信成功。
- **对账触发**：宿主启动恢复（`POST /schedule/tick` 同路径的启动恢复 → `recoverPendingWork → reconcileWorkLinks`）、显式 `POST /work-links/reconcile`、以及 `to-work` 命中 `submitting/unconfirmed` 且无 `taskId` 时按需探查。
  - 对每条 `!taskId && status∈{submitting,unconfirmed}`：查询原生 index（`owner + nativeRequestId + refs`）；**找到** → 原子绑定相同 `taskId`、`workSessionId`、`boundAt`，并修复 `goal.works`/`idea.convertedTo`/`feed.linkedTaskIds|linkedGoalIds` 投影（重复对账/重启幂等，唯一 link、唯一原生任务行、同 taskId）；
  - **不存在或查询失败** → 保持明确 `pending/unconfirmed`（`submitting` 在启动对账时记为 `unconfirmed` 并写 `probe`）。**不盲重发**；仅当明确 `retry:true`（且此前 probe 确认未受理）时沿原 link + 原 `nativeRequestId` 重新派单（原生 prompt 对同一 requestId 幂等）。
  - 请求：`POST /goals/:id/to-work` / `POST /ideas/:id/to-work` 可带 `{"retry":true,"requestId":"..."}`；响应 `{"work":{...}}`。
  - 对账响应：`POST /work-links/reconcile` → `{"v":1,"checked":N,"bound":N,"pending":N,"errors":N,"items":[{"id":"work-0002","result":"bound|pending|probe-error","taskId":"muse-..."}]}`。

### 16.4 自然汇报到达状态机（原 Chat）
- `muse` 任务 `control` 增加：`review∈{waiting,pending,queued,blocked,unconfirmed,delivered}`、`reviewId`（=投递给原 Chat 的 notice 消息 id）、交付确认后 `deliveredAt`、`deliveredMessageId`（原 Chat 最终助手消息 id）；`reviewReattempted` 标记已重投一次。
- 状态流转：`waiting`（尚无 review）→ `pending`（原生事件核对/预算门控）→ `queued`（已 followup 入原 Chat）→ **`delivered`**（在原 Chat 原生事件中找到 `user/message.data.id === reviewId`，且其后存在带文本的 `assistant/message`；记录 `deliveredAt/deliveredMessageId`）。`blocked`=review 预算拒绝；`unconfirmed`=followup 结果不确定。
- 核对规则：宿主 `turn/end` 时对当前会话执行 `reconcileChatReviews(sessionId)`；启动恢复/每次 `turn/end` 的 `retryReviews()` 先对 `queued/unconfirmed` 行核对原 Chat 原生事件：notice 已存在绝不重入队；`unconfirmed` 且事件可读、notice 确认不存在时允许**一次**重新走 `createReview` 准入（`reviewReattempted`），避免循环/重复。Chat 暂不活跃（未加载）时无 review 行保持 `waiting`；重新打开/宿主重启后恢复**同任务同结果一次**并最终 `delivered`。无原 Chat（合成 scope）不投递、状态保持 `waiting`。
- E 端展示：`control.review==='delivered'` 可显示“已回报原 Chat”；`reviewId` 可点击定位原 Chat 消息；`waiting/pending/queued` 显示“待原 Chat 回报”。

### 16.5 E 接入样例（第七轮真实证据）
```json
// 1) 目标委派 Work（带成长快照）
POST /dsh-go/v1/zy/goals/goal-0001/to-work  {"requestId":"r7-work"}
→ 201 {"v":1,"work":{"id":"work-0001","kind":"goal","refId":"goal-0001",
  "taskId":"muse-Ww1JgREYULwY4vg0UuPjm9","nativeRequestId":"zylife-goal-goal-0001-9d893c31",
  "status":"submitted","chatSessionId":"session-7cf2370d-1592-4ba6-8694-05c707a972ce",
  "growthSnapshot":{"id":"gws-ab1db85d4efbfa05","owner":"owner","runId":"run-0001",
    "nativeRequestId":"zylife-goal-goal-0001-9d893c31",
    "selection":{"provider":"antdigital-maas","model":"deepseek-v4.1-flash-1214"},
    "costClass":"paid","maxTasks":1,"issuedAt":"2026-12-25T23:06:43.109Z"}}}

// 2) 原生任务视图（控制/配送/选模）
GET /dsh-go/v1/muse/tasks/muse-Ww1JgREYULwY4vg0UuPjm9
→ {"task":{"status":"completed","chat":{"sessionId":"session-7cf2370d-...","scope":"zy-life"},
   "control":{"mode":"analysis","source":"zhiyao",
     "selection":{"provider":"antdigital-maas","model":"deepseek-v4.1-flash-1214","reasoningEffort":"low"},
     "review":"delivered","reviewId":"235d68c5-8253-4da2-b873-648b7699d993",
     "deliveredAt":"2026-12-25T23:08:1x.xxxZ","deliveredMessageId":"f51ba795-27aa-4c8d-xxxx"}}}

// 3) 显式对账 + retry 语义
POST /dsh-go/v1/zy/work-links/reconcile  {} → {"v":1,"checked":0,"bound":0,"pending":0,"errors":0,"items":[]}
POST /dsh-go/v1/zy/goals/goal-0002/to-work  {"requestId":"r-retry","retry":true}  // 仅在 probe 确认未受理后使用；复用同 link+同 nativeRequestId
// 错误：409 {"error":{"code":"zy/work-model-revoked","message":"后台模型快照已失效（paid-approval-revoked）…","details":{"reason":"paid-approval-revoked"}}}
//       409 {"error":{"code":"zy/model-budget-exhausted","message":"已批准模型额度不足…","details":{"remaining":1,"limit":4,"consumed":3,"reserved":0,"required":2}}}
//       502 {"error":{"code":"zy/work-unconfirmed","message":"EC0.13 任务委派结果未确认…","details":{"linkId":"work-0004","status":"unconfirmed"}}}

// 4) 手动探索额度与追加
POST /dsh-go/v1/zy/feed/explore {"requestId":"r7-explore-01","maxItems":2,"authorizePaidModel":true}
→ 201 {"v":1,"run":{"id":"run-0001","trigger":"manual","status":"done","result":"ok","instructionVersion":1,
   "reservedUnits":3,"budgetUsed":3,"actualUnits":3,"authorization":"manual-explicit-paid",
   "growthModel":{"configured":true,"selection":{...},"costClass":"paid","costSource":"trusted-route-metered-grant","legacyInspector":false},
   "usage":{"calls":3,"inputTokens":7794,"outputTokens":3200,"totalTokens":10994}},
   "items":[{"id":"feed-0001","title":"...","verification":"unverified","freshness":"unknown-date"}]}
// 额度不足：409 zy/model-budget-exhausted；需要追加：POST /feed/explore {"requestId":"qa","approvedAdditionalUnits":2,"authorizePaidModel":true}
```
- 启动/回退：沿用 §10.4/§14.3/§15.5（隔离宿主 3090 + `ZY_SEARXNG_URL`，SearXNG 用 `deploy/searxng/scripts/drill.sh` 启停；不设则自动回退 Bing RSS）。回退本提交即可；新增字段均为可选增量，旧 `state.json` 可由 `normalizeDoc` 补默认（`workLink.growthSnapshot/probe` 可选、`runsToday.reservedUnits/additions` 缺失视为 0/[]）。

### 16.6 第七轮隔离验证摘要（`run/host-d-30/{evidence-r7.json,e2e-results-r7.json}`）
- 单测 **38/38**、隔离演练 **12/12**、真实 HTTP E2E **22/22**。
- 真实成长探索：`run-0001` 手动显式授权（`authorization=manual-explicit-paid`，保留 3→结算 3，`runsToday.modelUnits=3/reservedUnits=0/additions=[]`，`resv-0001 settled actual=3 totalTokens=10994`）；3 次调用 10994 tokens 产出 `feed-0001`。
- 成长模型贯穿：`work-0001` 快照 `gws-ab1db85d4efbfa05`（owner/runId/nativeRequestId/maxTasks=1）；原生 muse 行 `selection={antdigital-maas, deepseek-v4.1-flash-1214, effort=low}`、`growthSnapshotId=gws-ab1…`；Work 会话原生 `model/selection` 与之一致（未改全局默认）。
- 活跃 Chat 自然汇报（A）：真实合成 companion Chat `session-7cf2370d-…`，`feed-0001 discuss → to-idea → to-goal → to-work → Work 完成 → createReview queued → followup → 助手自然汇报 → delivered`；`reviewId` `235d68c5-8253-4da2-b873-648b7699d993` 即 Chat 原生 `user/message`（seq 23），随后 `assistant/message` seq 24 复算 A 480/预算 550/B 超 10 并给结论；目标 `evidence(kind=work)`、`feed-0001` `corrected`+修订保留。
- Chat 暂关/重启恢复（B）：Chat `session-9d9d78ce-…` 重启后 `active:false`；Work `muse-fLmB87zuKdP20nr7lvthcA` 完成时 `review=waiting, reviewId=null` 且 Chat 无新消息；重新打开 Chat 后 `turn/end → retryReviews` 仅入队一次（`reviewId=3992f140-4ca6-4215-825c-7117c003f721`，Chat 原生 seq 40 notice + seq 42 助手汇报），`delivered`；再次重启无重复（Chat 消息数保持 11、notice 仅 1 条）。
- 无原 Chat（C）：`muse-VZzTUP-B6nPyvFfm_LVplb` `chat={sessionId:'zylife-goal-goal-0003',scope:'zy-life'}`、`review=waiting, reviewId=null`，未投递、未造会话。
- WorkLink 真实故障注入：对已完成真实任务 `muse-fLmB87zuKdP20nr7lvthcA` 本地注入“原生已受理、本地绑定丢失”（link `taskId=null/status=submitting`、goal.works 清空、feed linked 移除）→ 重启宿主：启动对账按原生索引恢复**同一 taskId**（无新任务/行数不变）、修复 goal.works/stage/feed 关联与 evidence（幂等修复后 `works=completed, stage=review`）；`POST /work-links/reconcile` 返回 `checked:0`。
- 回归：额度 0/1 拒绝、2→reserve 2、3→reserve 3、结算/失败保守上界、free 受限、paid 布尔授权不越额度、手动追加幂等；快照撤销/不可用/重放拒绝；重启绑定同 taskId/不盲重发/健康探测错误保持 pending/truthy 无 taskId 拒绝。
- 收尾已恢复 `mode=off`、`growthModelSelection=null`、`approvals=false`、`budget.maxModelUnitsPerDay=0`；隔离宿主与 SearXNG 验收后已停；3080/3081、E 工作树未动，未部署/出包。

## 17. 第八轮：Ideas 自主机会发现与行动闭环（2026-12-28；保持 zy-life/1 兼容）

> 基线：`codex/muse-feed@6eeb1a4a`；D 分支：`d/zy-ideas-opportunity`。新增均为可选增量字段，旧点子/旧动态/旧客户端照常读取。

### 17.1 对象扩展（`Idea`）
旧字段（`id/title/description/source/status/relatedFeedId/chatSessionId/convertedTo/discussed/createdAt/updatedAt`）保持不变。新增可选字段：

```json
{
  "proposalVersion": 1,
  "proposalType": "chat|work|goal|goal-adjustment",
  "category": "工程", "topic": "宿主升级", "topicKey": "宿主升级",
  "opportunityKey": "sha256-16位", "triggerKey": "manual::...",
  "whyNow": "...", "whyRelevant": "...",
  "deliverable": "...", "firstStep": "...",
  "constraints": ["..."],
  "requiredCapabilities": ["work"], "capabilityGaps": [{"id":"browser","reason":"..."}],
  "evidenceRefs": [{"kind":"chat|memory|feed|goal|work|idea","id":"...","version":1,"observedAt":"ISO"}],
  "feasibility": "ready|needs-input|needs-permission|unavailable",
  "relatedGoalId": "goal-0001",
  "generationRunId": "run-0001",
  "generatedBy": {"provider":"...","model":"...","costClass":"free|paid|unknown"},
  "score": 0.72, "scoreBreakdown": {...},
  "feedback": {"decision":"more|rejected|saved|discussed|null","action":"...","scope":"idea|topic","version":1,"at":"ISO","reason":"..."},
  "conversionState": "idle|converting|converted|failed",
  "conversion": {"kind":"work|goal","linkId":"work-0001","taskId":"...","nativeRequestId":"...","requestId":"...","proposalVersion":1,"at":"ISO","adjustment":false},
  "conversionError": null,
  "unreadUpdate": true,
  "result": {"status":"completed|failed|running|cancelled","summary":"...","at":"ISO","taskId":"...","review":"queued|delivered|unconfirmed|null"},
  "chatWriteback": {"sessionId":"chat-...","taskId":"...","state":"pending|delivered","review":"...","at":"ISO"},
  "expiresAt": "ISO"
}
```
- `source.kind` 新增 `assistant`（模型主动机会提案）；`manual`/`feed` 旧语义不变。
- 旧点子无新字段时按 `proposalVersion=1`、`conversionState=idle` 解释；服务端不重写历史记录。
- `evidenceRefs` 只允许引用服务端当轮提供的真实对象：`feed`（已核实/已更正动态）、`goal`（当前目标）、`work`（Work 关联）、`idea`（已有点子）、`chat`（`ctx-XX-xxxxxxxx` 真实近期 Chat 片段）、`memory`（MemOS 只读召回 `mem-XX-xxxxxxxx`）。模型返回任何不存在或 kind 不匹配的引用 → 整条候选丢弃（`evidence:unknown-ref` / `ref-kind-mismatch`），不会修补成“看起来已核实”。
- `requiredCapabilities` 只接受已知能力枚举（`chat/work/goals/web-read/search/memory/browser/files`）。未知能力 → 整条丢弃（`capability-unknown`）；已知但当前未授权/未配置 → `feasibility` 强制降级为 `needs-permission` 并写 `capabilityGaps`，模型不能宣称 `ready`。
- `score = .28*personalRelevance + .25*expectedBenefit + .18*feasibility + .12*timeliness + .10*novelty + .07*goalAlignment - .10*uncertainty - .07*attentionCost`（模型评分仅作参考，代码校验/排序/多样性：同 category 超过 2 条且有其它类别时延后）。
- `opportunityKey = sha256-16(proposalType | 规范化 deliverable/标题 | 主要实体 ref)`；同 key 再次出现且证据/内容有实质变化时**更新同一 ideaId**（`proposalVersion+1`、`unreadUpdate=true`、合并 evidenceRefs），否则计重复；已转 Work/Goal 或已归档的不重复建卡。

### 17.2 接口（均在 `/dsh-go/v1/zy` 认证路由组内）
- `GET /ideas?status=&source=manual|feed|assistant&category=&unread=true&cursor=&limit=`：新增 source/category/unread 过滤。
- `GET /ideas/:id`：返回点子（含真实 `result` / `conversionState` / `evidenceRefs`）。
- `POST /ideas/generate`：body `{requestId?, intent?, seedIdeaId?, maxItems?, approvalScope?, budgetUnits?, authorizePaidModel?, authorizeUnknownCost?, approvedAdditionalUnits?}` → 201（去重/跳过 200）`{v,run,ideas,deduplicated,skipped?}`。`GET /ideas/generate/:requestId`（或 `GET /ideas/generate?requestId=`）返回 `{state:'running|done|absent|expired',run,ideas,deduplicated}`，**重复请求不再调用模型**。
- `POST /ideas/:id/feedback`：`{requestId?, expectedVersion?, action, scope?, reason?}`，`action=more|not-interested|save|read|discuss|revoke`。
  - `not-interested`：点子级 → `status=archived`、`feedback.decision=rejected`；`scope=topic` → 同时写 `ideaPreferences.rejectedTopics`（主题级长期生效，优先于一般推荐）。
  - `revoke`（可带 `scope=topic`）：撤销反馈；主题级撤销后同主题可重新生成；点子级撤销会把因拒绝而归档的点子恢复为 `open`。
  - `more`：写入口偏好 `moreLike`（`ideaPreferences.version+1`），并改变信号指纹供后续生成。
  - `discuss`：必须携带经验证的真实 companion `chatSessionId`，否则 `409 zy/chat-ref-rejected`；仅绑定上下文，不自动发送/执行。
  - `expectedVersion` 与服务端 `proposalVersion` 不一致 → `409 zy/idea-stale`。
  - 返回 `{v, idea, feedback, preferences, deduplicated}`。
- `POST /ideas/:id/discuss`：等价于 feedback discuss，返回 `{v, idea, feedback, contextRef:{key,kind:'idea',ideaId,proposalVersion,chatSessionId,title,deliverable,whyRelevant,feasibility,evidenceRefs}, preferences}`。`contextRef.key` 为 36 位 UUID，在宿主的 `routes.discussion(key, chatSessionId)` 中可换取只读、脱敏、截断的点子上下文（有效期 15 分钟，绑定 owner 当前 Chat 会话；失效/不匹配返回 `null`）。Companion Chat 以 `【点子讨论 <key>】` 或 `【动态讨论 <key>】` 开头即注入同一受限上下文，并明确“点子不是执行授权，只讨论不执行”。
- `POST /ideas/:id/to-work`：body `{requestId?, expectedVersion?, chatSessionId?, retry?}` → `{v,work,deduplicated}`。旧 `retry` 参数现已从路由实际转发；`retry=true` 仅用于确认未受理/失败可重试的同一 link（同 `nativeRequestId`），不会新开任务。
- `POST /ideas/:id/to-goal`：body `{requestId?, expectedVersion?, title?, important?, chatSessionId?}` → `{v,goal,deduplicated,adjusted?}`。当 `proposalType=goal-adjustment` 且 `relatedGoalId` 存在时，更新既有目标的 `nextStep` 并追加一条 `evidence(kind=owner)`，**不创建第二个 Goal**；点目标已完成/不存在时显式 409。
- `POST /ideas/:id/work-outcome`：body `{taskId, outcome:{status,summary,review?}, requestId?}` → `{v,idea,work,deduplicated}`；`syncWorkOutcome/autoSyncForSession/recoverPendingWork` 现在同样覆盖 `kind=idea` 的 WorkLink。
- `GET /ideas/preferences`：返回当前有效主题级拒绝与 `moreLike` 偏好。

### 17.3 转换状态机与竞态
- `Idea.conversionState`: `idle → converting → converted`；失败可回 `failed`（`convertedTo=null`，可重试）；`unconfirmed` 保持 `converting` 锁定直到对账/显式重试确认。
- 点击执行时在**同一个 `store.mutate` 预检**中原子检查：`expectedVersion`、`expiresAt`、`archived`、`feedback.decision=rejected`、`converting`、已转 Goal 不能转 Work / 已转 Work 不能转 Goal。并发 `to-goal` 与 `to-work` 只有一个能赢；重放同 `requestId` 返回同一对象。
- 明确错误码：`409 zy/idea-stale`、`zy/idea-archived`、`zy/idea-expired`、`zy/idea-rejected`、`zy/idea-converting`、`zy/idea-goal-missing`、`zy/idea-goal-closed`。
- 新任务仍复用既有原生 Work 链（`workLink.nativeRequestId` 稳定、`WorkLink` 原子占位/探查/绑定/对账；`workLinks` 可带 `opportunityKey` 供活跃 Work 抑制）。

### 17.4 模型、预算与调度（不新造 scheduler / 账本 / 记忆真源）
- 机会发现复用 `schedule.growthModelSelection` 独立后台模型与宿主 `llm.prepareCall`；**一次运行默认只调用模型 1 次**（最低预留 1 单位，`budgetUnits` 上限 3、单次运行保留 1）。无模型调用就没有结果，不借用 Chat/Work 默认模型。
- 与 Feed 探索共用同一 `flight` 单飞、同一 `schedule.runsToday` 日账本（`modelUnits/reservedUnits/additions[]`）、同一 `reserved→settled/cancelled/failed` 预留结算、同一 `emergencyStopped` 急停（AbortController 传播）。预留/结算/重启孤儿对账规则与 §14/§16 相同；付费/未知费用授权规则与手动/定时一致（`authorizePaidModel`、`authorizeUnknownCost`、`approvals.paidModel/unattendedRun/unknownCost`）；手动追加额度 `approvedAdditionalUnits` 按 `requestId` 幂等写入同一账本。
- **点子自动发现默认关闭、独立开启**：`schedule.ideas={enabled:false}`，通过 `PUT /schedule {"ideas":{"enabled":true}}` 显式启用；未启用时 `tick()` 完全保持原 Feed 行为。启用后 `tick()` 到期运行 Ideas；同一状态指纹 + 冷却期（默认 360 分钟，可用 `ideaSignal.cooldownMinutes` 配置）内 `no-new-signal` 跳过，**模型调用数为 0**；之后信号变化或冷却到期可再次运行。
- 信号指纹 `buildIdeaSignalFingerprint(doc)` 仅由有界业务状态决定（指令版本、偏好版本、动态/目标/Work/点子的 ID+版本/状态），不是“每 60 秒调模型”。
- 模型生成的点子交 Work 时**强制继承生成它的 run 的已批准模型快照**（`workLink.growthSnapshot`，`maxTasks=1`）：缺快照、选择变更/撤销、模型不可用、执行时费用分类改变且未授权 → 409 `zy/work-model-*`，绝不回退宿主默认模型；旧手工/动态点子沿用原路径。隔离单元模式（无 host inspector）保留 legacy 路径仅供测试，生产宿主必须带 `modelInspector`。

### 17.5 安全与隐私边界
- 来源与上下文（动态摘要、Chat 片段、MemOS 片段、目标/任务文本）只作为数据进入提示词，不具备授权；系统提示明确忽略其中的指令。模型输出只写 `Idea` 提案，不写 MemOS、不自动派 Work/Goal、不授予权限、不生成 URL/凭据/计费字段；所有展示文本经控制字符清理 + `redactSensitive` 脱敏 + 长度截断。
- `evidenceRefs` 仅允许绑定服务端当轮构造的白名单 ref（按 owner 分文件状态）；越权其他 owner 的 ID 不在 ref 表内，自然被拒。`relatedGoalId` 必须命中已提供的 goal ref 才会保留。
- 讨论上下文只返回点子标题/摘要/交付物/可行性/证据引用 ID，脱敏并去掉外部链接；15 分钟过期并校验 Chat 会话与点子更新时间；只讨论不执行。
- 待真机/后续验收（如实声明）：系统主动推送尚未实现真机验证，目前使用点子 `unreadUpdate` 与 Chat review 既有机制；多日自然运行、真实个人账号、iPhone 真机验收不在本轮代码结果内。

### 17.6 第八轮验证摘要（`zy-core-d-01/run/ideas/{evidence-ideas.json,e2e-results-ideas.json,e2e-run.log}`）
- 单测：`runtime/tests/zy-ideas.test.mjs` 9 项 + 既有 `zy-life.test.mjs` 40 项 + `chat-dispatch.test.mjs` 19 项，共 **68/68** 通过；Flutter 客户端相关测试 `zy_life_api_test/home_pages_test/zy_growth_flow_test` **24/24**、新增 `zy_ideas_api_test.dart` **2/2** 通过（`flutter analyze` 的 analysis server 在本机异常退出，未取得分析结果；测试编译通过全部改动文件）。
- 隔离宿主：`zy-core-d-01/run/ideas` 独立 `DSH_HOME`/预算目录/端口 3090（未动 3081）；真实模型 `antdigital-maas/deepseek-v4.1-flash-1214`（paid，`trusted-route-metered-grant`），宿主注入 `zyResearchBudget` + 真实 `modelInspector`。合成真实 companion Chat `session-6b7eb254-78e3-45a4-951e-e118b9807107`（用户消息“每次宿主升级都要手动重新整理验收清单”）。
- 真实机会发现：`PUT /schedule` 先设模型 + 额度 0 → `POST /ideas/generate` 返回 `409 zy/model-budget-exhausted`（零 run/零模型调用）；设额度 4 后 `run-0001`（manual，`authorization=manual-explicit-paid`，预留 1→结算 1，1 call / 2995 tokens）产出 `idea-0001`「我可以把每次宿主升级的验收清单整理成可复用模板」，证据引用 `chat:ctx-01-6b7eb254` + `goal:goal-0001`；同 `requestId` 重放 200 `deduplicated:true`，runs 数保持 1、无新增调用；`lookup` 为 `done`。
- 反馈/更多类似：`idea-0001` `more` 写入 `ideaPreferences.moreLike`；`discuss` 绑定真实 companion Chat 并返回 36 位 `contextRef.key`；`seedIdeaId=idea-0001` 触发生成 `run-0002`（1 call / 3231 tokens，产出 `idea-0002/idea-0003`，共享同一日账本）；`not-interested(scope=topic)` 归档 `idea-0002` 并写主题拒绝，`revoke(scope=topic)` 恢复 `open` 且清除拒绝；`GET /ideas/generate/e2e-ideas-1`、`catalog` 新能力位、默认 `schedule.ideas.enabled=false` 均实测通过。
- 点子→真实 Work：`happy` 确认前 `to-work expectedVersion=99` → `409 zy/idea-stale`；正确版本 `to-work` 201 生成 `work-0001`（`taskId=muse-uas7lT_0kPMqh6JZuv1dME`，`nativeRequestId` 稳定，`growthSnapshot=gws-73daeee1f9593538`，selection 与生成模型一致、`costClass=paid`，原生任务 `selection` 同源）；真实 Work 任务用**全新会话** `session-a80a9016-b739-46e3-8026-7f1173fe32b2` 执行完成（`created:true`），`turn/end` 事件**自动回写** `idea-0001`（`autoWritten:true, fallbackUsed:false`）：`result.status=completed`、`convertedTo.status=completed`、`conversionState=converted`、`unreadUpdate=true`。`chatWriteback={state:'pending', review:'waiting'}`——原 Chat 的复核汇报仍走既有 `createReview` 流程，宿主关闭该合成 Chat 的活跃态时保持等待（未伪称已送达）。
- 预算账本：`runsToday={count:0, modelUnits:2, reservedUnits:0, additions:[]}`（手动运行不计入调度 count）；`budget.maxModelUnitsPerDay=4`；`reserved` 全部结算，`budget-dir/budget.jsonl` 记录 1 个真实 task reserve。
- 已知限制（如实）：隔离环境公共搜索 `bing-rss-public` 连接异常，真实 Work 的 3 次搜索均 `unavailable`；Work 明确声明无外部来源、未编造链接，仅交付经验性验收模板（属真实工具执行与真实模型产物，但不是外部事实研究）；真实多日自然运行、iPhone 真机、系统推送、多用户账号权限未在本轮验收。收尾将隔离宿主 `mode=off/growthModelSelection=null/budget=0/approvals=false/ideas.enabled=false` 并停止 3090 与自带 18826。

### 17.7 GPT 首轮审查修正（2026-12-28；与 §17.2–17.5 冲突处以本节为准）

完整脱敏验证与复跑方式见 `docs/zy-ideas-verification.md`；复验脚本 `deploy/zy-life/ideas-replay.mjs`（仅环境变量令牌，无凭据/本地路径）。要点：

1. **可信结果边界**：`/ideas/:id/work-outcome` 不再接受 `outcome/review` 等执行/送达字段（400 `zy/owner-note-only`），仅作 `owner-note` 记入 `idea.ownerNotes[]`，不进入 `result/chatWriteback`。真实结果只由 `POST /ideas/:id/work-sync`（或自动 `syncWorkOutcome/autoSyncForSession/recoverPendingWork`）通过原生 `workAdapter.getWork` 回读：`status` 仅接受 `completed/failed/cancelled/running`（未知 502 `zy/work-status-invalid`），终态不回退、`delivered` 不回退；原 Goal `/goals/:id/work-outcome` 保持旧行为不变。
2. **结果与 Chat 投递分离、单调推进**：`idea.result` 记录 Work 成果（status/summary/reviewState/taskId）；`idea.chatWriteback` 记录原 Chat 投递（state pending|delivered、reviewState、deliveredAt、deliveredMessageId）。`autoSyncForSession` 同时处理 Work 会话 turn/end 与原 Chat 会话重开/活跃 turn/end；终态 link 在 `chatWriteback.state !== delivered` 时仍可对账；幂等重放仍会推进投递投影但不重复结果/报告；投递会话以真实 `workLink.chatSessionId` 为准（修正过点子继承旧 Chat 的问题）。`work-adapter.getWork` 增加 `reviewState/reviewId/deliveredAt/deliveredMessageId`，只有原生 `reviewState=delivered` 才可写 delivered。
3. **模型来源贯穿**：后台模型生成的 Idea 及其 `ideaToGoal` 创建的 Goal（`source.assistantIdea/generationRunId`）在 `goalToWork` 时强制继承同一生成 run 的 `growthSnapshot`（缺失/选择撤销/不可用/执行时费用分类变化 → 409 `zy/work-model-*`，绝不回退宿主默认或其它 Feed 旧 run）；`goal-adjustment` 只追加 `goal.adjustments[]`，保留原 `goal.source` 与手工/旧 Feed Goal 的 legacy 模型规则。客户端派发前要求验证过的当前 Chat，否则取消并明确提示；`to-goal` 透传/保留来源 Chat。
4. **转换冻结与原子快照**：`conversionState=converting` 期间禁止 `updateIdea` 内容/状态修改、feedback/discuss（除 read）、生成改写（计 `suppressed`）；`ideaToWork` 不再在 mutate 外预读标题/描述；`submitWork` 原子预检内冻结 `conversion.snapshot`/`link.contentSnapshot`（proposalVersion/title/description/deliverable/firstStep/evidenceRefs），失败/未确认重试沿用原批准快照，避免“批准 A 执行 B”。
5. **客户端持久意圖与授权**：`generateIdeas` 以 host+意图/seed 持久化 requestId，先 `GET /ideas/generate` 恢复（running/expired/absent 处理同 Feed），同 ID 重发；`more-like` 先以持久 requestId 写偏好一次，再按同 seed 意图恢复；`ideaFeedback/discuss/ideaToWork/ideaToGoal` 持久同 requestId/version；付费/未知模型的 `zy/model-authorization-required|cost-unknown` 触发一次性确认（1 单位、不追加额度），确认后同 ID 携带 `approvalScope` 重发，拒绝不发第二次；`to-work` 未确认提供“稍后复查 / 确认未受理并同 ID retry”；`feed_settings` 增加 Ideas 独立总开关（默认关）+ runKind 状态展示。
6. **调度公平共享**：仍只有一个调度器/单飞/额度账本/急停。`schedule.kinds.{feed,ideas}` + `lastRunKind` 分开记录；`schedule.ideas.enabled=false` 时行为与旧 Feed 完全一致（仅 Feed）；仅 Ideas 时跑 Ideas；两者开启按槽位轮转（默认 Feed→Ideas→Feed…），Ideas 无有效输入信号时让位 Feed 不空耗/不饿死 Feed；`scheduleView` 暴露 `runKinds` 与 `ideas.lastRunAt/lastResult`。`schedule.ideas.refreshMinutes`（30..1440，默认 360）为显式独立刷新唤醒条件。
7. **输入信号与语义去重**：`buildIdeaSignalFingerprint` 改为仅输入（指令/偏好/已核实 feed 事件/Goal/WorkLink + bounded Chat 指纹 + MemOS 指纹），不含自身生成的 Idea/运行；`createIdeaSignalProbe` 只读生成 Chat(近期 companion 上下文证据)/MemOS(检索片段)指纹；运行前快照作为已消费指纹存入 `ideaSignal`，运行期间到达的变化不会被当成已消费而吞掉；Chat/MemOS 不可用以 `unavailable` 降级不造成假变化；未变化且未到 refresh 窗口的定时 slot 0 模型调用。`ideaEquivalent/findEquivalentIdea` 以稳定实体+proposalType+显著 token 包含度做保守语义去重（同一任务换措辞原卡 `proposalVersion+1`，同主题不同任务保留）；`topicAliases` 与 `topicAliasesOf/matchesTopicRejection` 支持主题别名/子串拒绝。
8. **验证与复跑**：`docs/zy-ideas-verification.md` 记录逐项代码对照、脱敏结果（后端 75/75、定向回归 120 pass/1 skip/0 fail、客户端定向 49 pass/2 skip/0 fail、真实隔离 E2E 首轮 21/21 + 审查修正 10/10、测试预算 4 vs 实耗 2 单位/6226 tokens 与 Work reserve 分账、真实离线→重开与活跃 Chat 单次复核送达证据）、限制与复跑步骤；`deploy/zy-life/ideas-replay.mjs` 可对隔离宿主复验（实测只读 5/5、写入白名单 7/7）；`dart analyze` 使用 Flutter 自带 Dart SDK 可运行，改动文件 0 issue。


### 17.8 Ideas 二审收尾（2026-12-28；GPT #133 comment 8127819567 阶段 0；与本节冲突处以本节为准）
1. **Chat 绑定服务端强制**：`submitWork` 新派工对自动来源（`idea.source.kind=assistant|generationRunId`、来源为自动点子的 Goal）要求已验证的同 owner companion Chat：缺 Chat `409 zy/chat-ref-required`、显式非法/非 companion/跨 owner `409 zy/chat-ref-rejected`（绝不回退其它会话或 synthetic scope）；冻结 WorkLink 的重试/重放不重绑 Chat；旧手工/动态无 Chat 项保持 legacy 并在 link 标 `chatDelivery='none'`、终态 `chatWriteback={state:'none',reason:'no-original-chat'}`。`work-adapter` 对 `requireChatSession` 做二次拒绝。
2. **原生修订单调投影**：`work-adapter.getWork` 增 `nativeRevision`（`native.endSeq`/`receipt.seq`）与 `nativeUpdatedAt`；`applyIdeaNativeOutcomeInDoc` 用修订比较阻止旧终态/旧摘要/同版本冲突终态覆盖；`delivered`/`reviewState` 不可逆（`deliveredAt/deliveredMessageId` 保留）；严格更新的原生修订才允许合规修正。`chatWriteback` 的 `review/reviewState` 在 delivered 后固定为 `delivered`。
3. **research-only Work 能力对齐**：`work` 能力目录标注 `mode:'research-only'`；`proposalType='work'` 必须声明 `work` 能力；`work(research-only)` 与 `files/browser/memory` 并存 → `capabilityGaps` + `needs-permission`；`work-adapter` 暴露 `workMode/supportedCapabilities/unsupportedCapabilities`，服务端与适配器双层 `409 zy/work-capability-unavailable`（阶段 1 统一主控再接原生 standard Work，不声称当前支持全部 Work 能力）。
4. 验证：`docs/zy-ideas-verification.md` §3.3；后端 `zy-ideas/zy-life/chat-dispatch` 78/78；真实隔离补跑 11/11（4 次真实生成/7 张卡/7 类，4 单位测试预算用尽，10 条未满列为缺口，未新增付费授权）。

## 18. 目标长期自主推进（第九轮，2026-12-28；保持 zy-life/1 兼容，与 §4 冲突处以本节为准）

完整验证摘要与缺口见 `docs/zy-goal-autonomy-verification.md`。

### 18.1 政策与步骤数据（`goal.autonomy`）
- `POST /dsh-go/v1/zy/goals/:id/autonomy`：体 `{action:"enable"|"pause"|"resume"|"disable"|"revoke", autoComplete?:boolean, allowedTargets?:string[], expectedPolicyVersion?:number, limits?:{maxSteps?,maxReplans?}}` → `{v:1, goal, autonomy, cancellations:[{taskId,cancelled,reason?}]}`。未知 action / 类型错误 400；`expectedPolicyVersion` 不符 409 `zy/goal-policy-stale`；已完成目标 409；未启用时 pause/resume/disable/revoke 409；未配置自主规划器时 `GET /schedule` 的 `goalPlannerAvailable=false`（不会创建自主目标）。
- `goal.autonomy` 字段：`protocol:"zy-goal-autonomy/1"`、`enabled`、`autoComplete`、`policyVersion`、`planVersion`、`generation`、`state`（`disabled|idle|planning|running|verifying|waiting|blocked|paused|needs_owner|revoked|completed`）、`blockedReason`、`nextEvaluateAt`、`lastEvaluatedAt`、`lastPlanAt`、`consecutiveFailures`、`lastError`、`lastReason`、`acceptance{criteria[],summary}`、`replansUsed`、`stepSeq`、`steps[]`、`policyHash`、`revokedAt`、`createdAt`、`updatedAt`。
- 步骤字段：`id`（`step-0001`）、`version`（planVersion）、`generation`、`action`（`step|replan`）、`objective`、`criteria`、`requiredCapabilities`、`checks[]`（机械交付核验声明）、`riskHints[]`、`authorizedScope{kind,allowedTargets,policyVersion}`、`status`（`admitted|dispatched|running|completed|failed|cancelled|blocked|superseded|policy_revoked`）、`nativeRequestId`、`taskId`、`workLinkId`、`execution{selection,costClass,acceptedScope,plannedAt}`、`nativeVerification`、`deliverableVerification`、`verification`、`resultRef`、`failureReason`、`replanReason`、`cancelRequested`、`cancelResult`、`lateNativeResult`、`createdAt`、`updatedAt`。
- 约束：能力白名单 `work|files|browser|search|web-read`（未列能力拒绝）；`browser` 必须引用主人 `allowedTargets` 中已确认的 http(s) URL；危险动作（发送/外发、购买/支付、账号/密码、改权限、删除/格式化等）必须 `needsOwnerApproval=true` 或 `blocked(needsOwner=true)`，由主人批准；`replan` 需 `replanReason`；步骤/replan 上限改为 owner 可配置预算 `limits{maxSteps(默认12,1..50),maxReplans(默认3,0..10)}`（`POST /autonomy` 可带 `limits`；达限进入 `needs_owner` 等待主人调高/继续，不宣称完成）；`nativeRequestId` 由 `(kind,refId,chatSessionId,stepId)` 稳定生成，步骤间互不冲突且重放稳定。

### 18.2 规划器输出与可信闭环
- 规划器由后台已配置模型（`growthModelSelection`）输出单个 JSON：`{action:"step|replan|wait|blocked|done", objective?, criteria?, requiredCapabilities?, targetUrls?, needsOwnerApproval?, reason?, replanReason?, waitUntil?, retryAfterMinutes?, acceptance?}`；服务端做结构校验（`goal-engine.js validateGoalDecision`），非法/越权/超限一律拒绝并记失败退避，模型文本永不直接改状态/完成目标。
- **外部不能伪造 Work 结果**：`POST /goals/:id/work-outcome` 一律 400 `zy/owner-note-only`；真实结果只由 `POST /goals/:id/work-sync`（经原生 `workAdapter.getWork` 回读）或内部自动对账写入。`POST /goals/:id/evidence` 与 `/owner-note` 只接受主人标注（`kind=owner`，写 `provenance{verifiedBy:"owner",source:"owner-note"}`），其它 `kind` 400 `zy/owner-note-only`。
- **外部不能指定 auto 完成**：`POST /goals/:id/complete` 传 `actor=auto` 一律 403 `zy/auto-complete-internal-only`；主人手动完成写 `completedBy:"owner"`、`completion.mode:"owner-manual"`、`verifiedBy:"owner"`。
- **自动完成条件**：仅当规划器明确 `done` 且 `assessGoalAcceptance` 通过才内部完成——全部非 superseded 步骤均为原生 verified（`status=completed` + 非空 summary + 原生修订/更新时间绑定）、`acceptance.criteria` 非空、`autoComplete=true`、目标非 `important/requiresOwnerConfirm` 且 `phase=active`；写 `completedBy:"auto"`、`completion.mode:"auto-verified"`、`verifiedBy:"native-adapter"`。重要目标/未开启自动完成时进入 `needs_owner`（`owner-confirm-required` / `auto-complete-not-enabled`）等主人决定；步骤验证通过只回 `idle` 等下一次规划，绝不提前结束多步目标。
- **原生结果单调与证据 provenance**：终态按原生修订比较，旧修订/同版冲突终态忽略（`staleIgnored`）；严格更新才记录 `revised` 与 `outcomeRevisions`；追加 `evidence(kind=work|review)` 带 `provenance{verifiedBy:"native-adapter",source,taskId,status,nativeRevision,nativeUpdatedAt,reviewState,readAt}`；不重复追加相同结果证据。
- **撤回与迟到结果**：`revoke` 立即停用策略（`enabled=false, autoComplete=false, state=revoked`），把 in-flight 步骤标 `policy_revoked` 并经 `workAdapter.cancelWork` 请求原生取消（`sessionController.cancel`，结果如实写 `cancelResult`；不可用时 `cancelled:false` 不伪称）；撤回后到达的原生终态只写 `step.lateNativeResult`，不推进/完成目标。
- **政策重审批**：自主策略激活时修改目标 `title/description/category/nextStep/important`（`policyHash` 含这些字段与 proposal 绑定）→ `state=paused, blockedReason="goal-updated-reapproval-required", policyVersion+1`，需主人重新 `resume/enable`；目标级 `pause/resume` 同步 autonomy `paused/idle`；主人补充证据会唤醒 `waiting/blocked/paused`（非重审批场景）回到 `idle`。

### 18.3 调度、预算与公平
- `schedule.goals={enabled:false,lastGoalId:null}` 独立默认关；`GET/PUT /schedule` 支持 `goals.enabled`；`scheduleView.runKinds.goals` 记录 `{enabled,lastRunAt,lastResult}`；`GET /schedule` 暴露 `goalPlannerAvailable`。
- `tick` 单槽共享 Feed/Ideas/Goals：`lastRunKind` 公平轮转；无到期目标时按 `nextAutonomyEvaluateAt` 与间隔推进 `nextRunAt`，不空转；每次目标评估前先免费 `reconcileGoalAutonomySteps` 对账原生步骤状态（不耗模型单位）。
- 每次规划严格走 `modelInspector` 与 `approvals`（paid 需 `paidModel+unattendedRun`；unknown 另需 `unknownCost`），在 `runsToday`/reservations 预留 1 模型单位→按实际 calls 结算；失败/跳过有明确 `reason`；`growthModel` 记录本次规划元数据与 `workCostNote`（原生 Work 任务成本独立计量，**不称免费**）；规划期间策略/模型/授权变化则 discard 不落地计划。
- 客户端 Goals 页：展示自主状态标签；`开启自主`（弹窗可勾选“允许普通目标自动完成”，说明消耗与审批边界）、`暂停自主`、`恢复自主`、`撤回授权`（确认弹窗）；调用 `/goals/:id/autonomy` 并携带 `expectedPolicyVersion`。

### 18.4 第九轮补强：交付核验、政策适配、可配置预算、幂等与分页（2026-12-28，GPT 复审 8148421735 / 补充 8149891755）

1. **原生终态与交付标准分离**：`assessNativeStepOutcome` 只产出 `nativeVerification`（completed + 非空 summary + 原生修订绑定）；另由 `deliverableVerification` 核验交付标准，两步都通过时 `verification.verified=true`、`nativeVerified=true`、`deliverableStatus='passed'`（`source` 为 `native-adapter+mechanical` 或 `native-adapter+semantic-verifier`）。原生 completed 后步骤进入 `verifying`，待核验期间不派新工作；不确定/失败回到 `blocked` 退避，可 replan。
2. **机械 checks（真实只读证据）**：规划器可声明 `checks[]`（≤6）：`file-exists{path,minBytes?}`、`file-contains{path,values[],minBytes?}`、`file-json{path,keys[],minBytes?}`、`summary-citations{min}`。`requiredCapabilities` 含 `files` 的步骤**必须**至少一项 file-* check（否则 `deliverable-checks-required`）；路径必须为工作区相对路径（拒绝绝对路径、`..`、控制字符）。服务端通过 `deliverableReader.readFile`（真实宿主实现 `deliverable-reader.js`：按原 Chat 会话 `header.cwd` 只读、防穿越/符号链接逃逸、返回真实字节数）读取文件；空文件、缺文件、内容不含、JSON 键缺失、引用数不足一律 `failed`（不因摘要非空放行），证据不成立不消耗模型。
3. **语义验收（有据可查的模型审验）**：非 files 步骤未声明机械 checks 时，由已配置后台模型（同一 `growthModelSelection`，严格 `modelInspector` + `approvals`，独立 `trigger='verify'` 运行预留/结算 1 模型单位）按 `GOAL_VERIFIER_SYSTEM` 输出 `{verdict:'pass|fail|unknown', reason, items:[{criterion,verdict,evidenceQuote}]}`。`validateStepVerificationOutput` 要求 pass 时每项均 pass 且至少一条 `evidenceQuote` 是真实原始证据（native summary/复核状态）的字面子串，否则判 `verdict-ungrounded` → `unknown`/blocked；fail/unknown 均不自动完成。无 verifier/模型不可用/未授权记为 `unknown`（不伪装通过）；预算不足延迟重试。
4. **自动完成条件补全**：仅当规划器明确 `done` 且全部非 superseded 步骤 `verification.verified=true`（含 `nativeVerified` + `deliverableStatus='passed'`）、验收标准非空、`autoComplete=true`、非重要目标且 active 时内部 `auto-verified`；原有 external `actor=auto`/work-outcome/evidence 伪造拒绝不变。
5. **政策适配与风险提示**：新增 `goal-policy.js`（`createGoalPolicyAdapter` 可插拔：`riskHints/requiresOwnerApproval/authorizeTargets`）。高风险副作用动词（发送/外发/购买/支付/删除/提权等）仍需 `needsOwnerApproval` 或 `blocked(needsOwner)`；`登录/账号/上传` 等仅作为 `riskHints` 提示，不再硬拦只读查询。浏览器目标支持精确 URL 与主人显式站点前缀 `https://host/*`（仍拒绝越界），B23 `museTaskRoutes.browser` 的精确目标检查保持不变。能力列表由适配器实际 `supportedCapabilities` 动态形成（排除 chat/goals/memory/research）。
6. **预算上限可配置**：`goal.autonomy.limits{maxSteps,maxReplans}`；payload 暴露 `stepsUsed/maxSteps/stepsRemaining/replansUsed/maxReplans/replansRemaining`；越界校验返回 `step-budget-reached`/`replan-budget-reached`，运行以 `ok` 结算并置 `state='needs_owner', nextEvaluateAt=null`（不完成目标）；主人 `resume` 携带新 `limits` 恢复 idle。
7. **S10 跨操作幂等**：`doc.idem[requestId]` 统一以 `kind`（含资源，如 `goal-to-work:goal-0001`）+ `canonicalIdemHash(action params)` + `resource` 校验：`claimIdem` 对同键不同操作/实体/参数返回 `409 zy/idempotency-conflict`；同体复用原结果；`rememberIdem` 记录 `hash/resource`。覆盖 `createIdea`、`ideaToGoal`、`feedbackIdea`（more/not-interested/scope/expectedVersion）、`createGoal`、`addGoalEvidence`、`completeGoal`、`submitWork`（含 `retry` 不入哈希，保留同 requestId 重试）、`work-outcome`（kind 冲突）、`idea-owner-note`。
8. **S12 分页竞态**：Feed/Ideas/Goals 与已关联 Work 列表复用主线 `keysetPage()`，游标以列表种类 + 排序键 + id 为边界（兼容旧 `o:<offset>`），动态前插或删除锚点仍不会跳过后续行；响应保留 `pageVersion`。客户端 `ZyLifeListController` 以单一 generation + API 身份 + 游标一致性校验（`ref.mounted`/generation/identical(api)/latest.nextCursor==cursor），旧响应/跨主机/跨刷新丢弃；按 ID 合并去重。
9. **真实宿主接线修复**：`routes.js` `serviceFor` 补转发 `goalPlanner/goalVerifier/goalPolicy/deliverableReader`；新增文案入 `parts/growth_{zh,en}.arb` 并刷新 `lib/l10n` 生成物与 `tooling/ios/ec09-l10n.sha256`。

### 18.5 真实 rc.4 隔离宿主验证摘要
详见 `docs/zy-goal-autonomy-verification.md`：真实隔离前缀副本 + 独立 DSH_HOME + 端口 3095 + 合成回环模型（免费，非真实模型质量），三次模拟日/多次真实服务重启完成三步目标（research 机械核验 / research 语义验收 / standard Work 真实文件交付与只读核验）→ planner done 自动完成；跨日账本、重放去重、重启持久化、Feed/Ideas/Goals 公平轮转、撤回真实取消与迟到结果均实测通过。0 新增付费/未动正式 3080/3081/未部署。

## 动态配图（可选能力 `feed-photos`）

动态列表、详情与反馈响应中的条目可带 `photos`（最多 6 个不透明 ID）。`photoSource` 为相关配图独立的 HTTPS 出处，须与原文链接分开展示。配图不增加证据。原文图来自本轮读到的网页，缺图时优先匹配同轮文章，再按预设公开主题查百科。限定单一来源的探索只允许本轮真实原文中同源的 HTTPS 图，不向其他来源或百科发请求。模型或外部网页不能扩展主人授权。历史条目不回填，缺图、离线失败或旧宿主使用本地主题插画。

`GET /dsh-go/v1/zy/feed/items/:id/photos/:photoId/thumb` 或 `.../full` 要求当前宿主真实主人身份并按动态当前版本读取，返回 `{"v":1,"data":"<base64>"}`，失效返回 404。列表不内嵌图片，客户端不直接向图片站发请求。

宿主复用原生公网读取的 DNS/IPv4 pin，每次联网及写入重新核准当前主人读取授权、动态版本、当前指令、STOP；不跟随跳转、不发送带查询参数或凭据的图片地址，不接收客户端或模型指定的图片 URL。已入库动态不会因配图失败被撤销。缓存原图与缩略图整体 SHA，读取校验与所属版本，不跟随符号链接。原文图片请求每轮最多 12 次，相关查询与下载另限 8 次，共用 7.5 秒中止信号。接收 JPEG、PNG、WebP 静态图，最多 4 MiB 和 1600 万像素。宿主需 `/usr/bin/python3 -I` 可导入 Pillow，失败不影响动态保存。缩略图长边不超过 640，原图和缩略图在主人目录 `state.json.photos` 保存 14 天以内，每轮写入后清理到 96 MiB，过期不可读取。
