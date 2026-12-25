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
    "feed-instruction", "feed-explore", "feed-items", "feed-feedback", "feed-to-idea",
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
