# 唯一宿主研究/委派预算服务（候选）

本包将原宿主外置 `zy-budget-live.mjs` 服务纳入仓库，**替代原服务，不叠加第二实例**。原始纯代码参考 SHA-256 `7de30c30415f7ab6bed19715756f6592b39d119cdbfbba1d8adc7beac1139588`。本包不是自动安装、开通模型、正式迁移或发布。不要与旧预算脚本同时加载。

## 兼容与接线

仍 `ctx.provide('zyResearchBudget', ...)`。原默认 provider/model、`autoModel:false`、`chatRoutes`、`allowChat`、`routes(requestId)`、`reserve(requestId)`、`review(taskId,selection)`、`search(requestId,provider)` 保留；原 Chat/手动 Work/独立后台模型选择不由本包全局替改。原路由标记 `legacy-metered`，不伪称免费或已验证供应商余额。

配置优先读取原环境变量：`ZY_BUDGET_PROVIDER`、`ZY_BUDGET_MODEL`、`ZY_BUDGET_DIR`、`ZY_SEARCH_WINDOW_MS`、`ZY_MAX_SEARCHES_PER_WINDOW`、`ZY_SEARCH_MIN_GAP_MS`、`ZY_TASK_WINDOW_MS`、`ZY_MAX_TASKS_PER_WINDOW`。搜索默认8次/60秒、最短间隔1.2秒；自动委派默认8次/10分钟。`ZY_BUDGET_DIR` 未指定的**新隔离环境**使用 `$DSH_HOME/budget-live`（无 DSH_HOME 则 `~/.dsh/budget-live`）。正式旧宿主不能靠这个默认值迁移：E 必须显式复用当前原目录和环境值，防止另建空账本或错误默认模型。既有 `state.json` 顶层 `searchesTotal/tasksTotal/reviewsTotal`、`budget.jsonl` 审计、`STOP` 文件保留；不读取供应商账单。新版本原子扩展同一 state，STOP 同时约束新委派、复核、公开检索与新 grant 模型请求（修复旧 search 漏查）。不发真实模型请求进行授权验证。

## 主人授权与实际请求

- `snapshot()` 安全投影授权、状态、UTC 当日已准入调用数、总计数；未知账本状态不得显示为已核实的零账单。`update(input,validateSelection)` 只允许显式 owner 已确认的 provider hard cap/额度、原生真实模型、用途及期限。调用方必须先通过原 owner 认证/明确确认，并提供原生模型选择验证回调（不传密钥、不传原始 adapter config）。异步验证后再次做 revision CAS。`grant` 设定 1..100 次/UTC日、1..30 日期限；`revoke` 即撤销新准入，不声称中断已发出的请求。相同模型/用途可有多条独立档位授权，每档由主人单独明确批准、独立计数和撤销；同一授权续期不清当日次数。未核供应商真实余额，所有新授权均标记 `owner-approved-metered` / `verifiedProviderBalance:false`，请求次数非金额或Token预算。
- `routes(requestId,{purpose:'work'|'work-fallback'|'growth',parentRequestId?})` 默认保留 legacy 路线，新增路线仅在明确用途且未过期、未撤销、当日有余量时出现。显式配额与原生选模可用性仍须调用者复核。`costClass/isAuthorized` 不将备用 grant 当 Chat/growth 通用授权。未显式指定档位的 grant 只允许 native default（若实际 adapter 会物化其他显式档位，调用方需先明确展示并让主人授权该档位；不放宽成任意档位）。
- `reserve(requestId,{purpose,selection?})` 同一原生请求、同用途、同选择只计一次；同ID异参拒绝。新 grant 默认必须在 reserve 时指定精确选择；仅标准 Work 的首次无选择准入允许读回真实新原生会话模型后迟绑定一次有效 work grant，原选择及原生会话身份原子固定，同请求重放不增加计数，异参/其他会话拒绝，growth 与 work-fallback 不放宽。已走 legacy 的无选择请求不能再迟绑定。 `bindSession` 再核本地准入与当下批准。`bindSession({requestId,sessionId,promptRequestId,selection,purpose})` 仅绑定自动新 grant Work。旧 legacy 不新增绑定限制。原生 claimed prompt/turn 证明与 `llm/stream` hook 保留真实选模，并在即将发出的新 grant 模型调用前持久计数，撤销、过期、STOP、档位变化和达到上限均拒绝。`releaseSession` 在原生对应 turn/end 后解除。不同真实主人手工 turn 不受陈旧绑定限制。若绑定丢失，宿主可通过 `zyResearchBudgetSessionLookup` 读取已有任务索引的精确自动 Work 记录（非新存储）；已确认后续手工 owner turn 可继续。非受控手工工作和其他 preset 无全局模型过滤。
- `nativeReviewBudget:true` 表示桥接方可使用 `review(taskId,selection,{purpose,requestId,reviewId,sessionId})`。原任务用途仅 `work` / `growth`，不能借用 `work-fallback` 授权；精确回报 ID 必须是原生桥生成的 `zy-review-<UUID>`。同 state.json 的有界 `reviewAdmissions` 保存预准入身份散列，同 ID 同参数重放不重复增加 reviewsTotal，预准入不扣模型调用次数。只有原生 `agent/inbox/claimed` 中可信 bridge notice、同一会话的 `zyResearchBudgetReviewLookup(sessionId, reviewIds)` 对全部 ID 逐项精确核对、选模与授权在实际 `llm/stream` 调用前仍有效，才可外发。新 grant 精确档位；原 legacy 允许原计算复核流程在同 provider/model 的既有批准档位间调整。合并多条回报的一次物理调用计一次；不同用途均须当前有效，并稳定按字典序首个 notice 的用途计一次。原生真实主人手动消息合入同 turn 时继续原普通 Chat 调用，不另扣自动回报额度或额外外发；撤销、过期、STOP、未知/丢失/异参身份不得自动外发。旧两个参数的 `review` 仍只支持 legacy。
- `authorizeCall({selection,purpose,callId?})` 对调用者明确接入的独立后台请求也可使用：成功结果表示**本次请求准入次数**，绝非供应商扣费或余额。重复的显式调用 ID 拒绝第二次外发，不另计。UTC 时钟回退保守拒绝，跨日不清旧调用 ID。持久记录有界；容量满停止新准入，不默默丢弃可能未确认的记录。

## 旧账迁移和恢复（E 后续获授权实施）

1. 核对持有原目录的当前唯一运行实例和原环境值；在已批准维护窗口等待任务安全结束，备份实际旧脚本、原 budget 目录、state/STOP/审计与宿主配置，保护 `0600`。绝不以缺失目录作为新的生产账本。停止旧实例后方能切换替代脚本的原生加载指向。此包没有后台自动加载、发布、重启或正式环境变更。
2. 隔离从精确快照验证旧计数、STOP、owner 默认路线、原频率和新授权均符合；唯一状态写入使用同目录临时文件、fsync、原子 rename。旧滚动频率只在内存，不能伪造重建；旧累计计数只提供最后 `updatedAt`，过近/未知时按相应原窗口保守等待，真实较老的窗口已过不再阻塞。损坏、不明写入、非正常文件均 fail closed，不用空计数覆盖。账本已提交而确认丢失时重启读回同一 request ID 后才可判断准入，不重复计数。服务每次只有一个实例/预算目录，不能多个主机并发共享同一 JSON。
3. 未来回退旧脚本前备份扩展 state；旧脚本会忽略新 grants/绑定/窗口但保留顶层累计计数，旧写盘也可能丢弃扩展字段。回退使新授权停止生效；对账累计计数并留存新旧记录，不恢复旧数字假装新消耗未发生。损坏状态和任务索引双重不可用时停止自动业务、恢复账本，精确已 claimed 自动提示不透传；无法确认身份的普通手工任务不做全局过滤。真正已经发送且在途的请求不假称被撤回。

## 隔离验证

`node --test runtime/plugins/zy-research-budget/test/budget.test.mjs` 使用合成模型名和临时目录，覆盖原计数/旧窗口迁移、CAS/明确授权、用途、持久准入/异参拒绝、STOP、损坏、授权撤销/过期/每日上限/回退时钟、绑定、native hook 形状、真实手工 turn、不明写入、独立多档授予及真实 native review hook 准入/合并/撤销/记账。主控集成的真实 rc.4 原生宿主、请求路由和 owner UI 仍由统一候选联合验收，不能以本文件的合成测试替代真实宿主/供应商额度/真机验收。

### E 的静态接线示例（非自动执行）

在已授权维护窗口中，**替换**宿主现有 `zy-budget-live` 行的 `name`（保留原行 ID），不要新增同名或其他预算行：

```yaml
# 这是占位示例，不是可直接覆写的宿主配置。
- id: zy-budget-live
  name: /absolute/path/to/verified-fixed-release/runtime/plugins/zy-research-budget/index.mjs
```

E 固定统一候选 SHA 后，核对 `index.mjs` 的 SHA-256 与源仓对应文件，确认仅一个预算服务加载；实际环境变量必须显式沿用既有值，尤其 `ZY_BUDGET_DIR`（不换目录）、`ZY_BUDGET_PROVIDER`、`ZY_BUDGET_MODEL` 和全部原限频变量。回读三个累计数字、STOP 状态与原审计文件仍在，核对实际 `snapshot.available`、用途目录默认无新增 grant、容量/健康字段与已有路线，且不主动发起模型请求。既有手写脚本和原状态只保留为受保护的回滚材料，不再同时加载。

费用类别与授权状态分别显示：曾获主人确认的计量路线即使过期、撤销或当日次数用完，仍是已知计量类别；`isAuthorized`/`routes` 才表示当前用途可准入。容量上限（授权、请求、正在绑定、显式模型调用 ID）在 `snapshot.capacity` 公开聚合数字，满后拒绝新增而不是重置计数。账本异常 `snapshot.available=false`，聚合计数为未知，必须修复及对账后才继续自动执行。

实际新 grant 模型请求在发出前被 hook 拒绝，才把精确原因、时间、session hash 记入同一个已存在准入记录；内部 `denial(requestId,sessionId)` 只返回身份匹配的记录，不以事后当前授权状态猜测失败原因。后续同一绑定如成功准入，会清除先前拒绝因果证据；账本损坏不伪造成功写入。
