# EC0.13 主控隔离候选与 E 接口

基线 17596ea74。未部署。Mint 安装前缀 @deepseek-ai/dsh 0.3.0-rc.4，Node 24.24.0。3081 的桥入口及 muse-tasks.js 与改动前相同。配置默认 antdigital-maas / deepseek-v4.1-flash-1214，有 MemOS 本地适配器。未获得免费推理额度证明，没有调用该模型。现有 3081 公网固定令牌与文件相符，旧值 401，新值 DshHealth.ok 且 bridge=true。没有重启 3081 或切换入口。

## 实施范围

- 原生 Chat 预设未声明业务工具。实测只注册一个工具仍可见额外工具，所以通过 dsh-tool-registry-native 在 Chat 仅允许 zy_read，在新建 zy-analysis 允许空集。只在隔离 overlay 使用 controlOverlay(shared, bridgeDir)，见测试。原生 web、子智能体、agent-team、Hive、会话控制与权限预设存在，未验证能同时强制隔离凭据、记忆和费用，未暴露给自动调度。普通 Work 的原生会话、独立选模及审批保留。没有第二套运行时或记忆。
- 沿用已有 Chat 请求，模型直接回答或选用 weather / calculate / research / status，未加分类调用。工具描述约束深浅与不委派，额外拦截部分明确拒绝，无法保证理解所有表达。DSH 模型配置有 reasoningEffort，未确认当前服务商支持动态逐轮选择，保持原值。没有自动升级或跨模型择优。
- 每轮至多两次工具执行。天气限广州、深圳、北京、上海，须当轮出现城市名，仅向 Open-Meteo 发送固定坐标查询，拒绝重定向和过期数据。2026-12-24 12:00 UTC 广州实测工具返回 17.2°C，WMO 3。此为接口单测，未通过真实模型。通用网页搜索未启用。
- 依赖受信 Chat 的 user RPC，沿用 DSH 省略 owner principal 的约定，进程内代码也可能省略，不能用作独立身份凭据。模型只能提供目标、背景、交付要求。限制长度和常见敏感内容，无法保证任意自由文本脱敏。只向新 Work 发送裁剪指令，原话留在原 Chat。未经本地受信预算服务 reserve 明确许可不派单。仅测试装配提供一次合成额度，禁止把测试服务装到真实环境。额度控制任务准入，不控制供应商实际计费、重试或工具续轮。真实模型、MemOS 对分析会话的注入范围及完整预算控制未验证前禁止上线。
- 单宿主自动分析一次一个。原 Chat 会话和用户 RPC ID 的 SHA-256（作为 requestId）关联原始消息。沿用任务索引、原生事件与 taskId。重放不再派单。异常停在 submitting 时需核查，不能盲重试。未新增自动补充、纠偏、无人值守或语义验收。没有自动唤醒模型复述结果。

## E 集成

1. 登录后探测 GET /dsh-go/v1/capabilities，只有 zy-control-v1 才启用。muse_chat.dart 让普通输入走现有 Chat session/prompt，保留同一 requestId 重试，跳过 museNaturalWorkIntent 与 showDialog 分流。该配置 POST /dsh-go/v1/muse/tasks 返回 403 muse/manual-work-required，不能回退自动提交标准 Work。手动 Work 独立进入原生会话。
2. 按现有前台刷新及进行中轮询 GET /dsh-go/v1/muse/tasks?chatSessionId=…&limit=50，首次发送后和 Chat 回合结束也刷新。按 host、chat.sessionId、taskId 去重，追问只读 GET /dsh-go/v1/muse/tasks/{taskId}，不要创建。control.mode=analysis，control.source=zhiyao，work.created=true，work.sessionId 关联执行记录。取消由明确用户操作调用原生 session/cancel，先核对仍在原任务的运行回合，不能取消已复用会话的新回合。取消未做真机验收。
3. control.reply 进行中为 null，终态为原工作回复摘要（上限 2000 字符）或失败说明。按同一 taskId 就地更新一个聊天气泡，作纯文本显示，不把回复作为命令。不要渲染 museCompleted、muse_progress.dart 技术状态或裸 ID。Work 保留详情。接口是由原生事件推导的读视图，尚无推送、Chat 历史写回或主控语义复核。E 尚未接入，不能声称真机已移除弹窗。

## 复验

从仓库根目录设置 DSH_PREFIX 为已安装 DSH 前缀、PATH 包含 Node 24 和 npm。

- node --test runtime/tests/{*muse*,*owner-context*,bridge-auth*,bridge-package*,companion-legacy-memory*,*model-selection*}.test.mjs 通过 38/38。
- MUSE_CONTROL_TEST=1 node runtime/tests/muse-tasks/e2e.mjs 通过 13/13，含旧 POST 拦截、后台期间下一轮 Chat 完成、一次额度耗尽拒绝、重启恢复及无工具执行端。
- node runtime/tests/muse-tasks/e2e.mjs 原路径 21/21，含审批等待、重启中断和幂等重放。
- 以下为临时 DSH_HOME、本地合成模型固定延迟下的事件统计，未接入真实 MemOS。分片时间从 turn/start 起算，消息数仅计本轮 assistant/message，不含标题生成，不是线上费用统计。

|合成场景|助手消息数|首字 ms|结束 ms|
|---|---:|---:|---:|
|闲聊|1|1351|1361|
|计算|2|1336|1346|
|委派发起|2|1387|1390|
|后台分析|1|5551|5559|
|同时聊天|1|1236|1239|
|额度拒绝|2|1335|1340|

回滚时移除临时 overlay，沿用 17596ea74 原配置，保留会话和任务数据。未修改正式域名、固定令牌、客户端或发行包。
