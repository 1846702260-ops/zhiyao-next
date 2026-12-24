# EC0.13 主控隔离候选与 E 接口

基线 17596ea74。未部署。Mint 安装前缀 @deepseek-ai/dsh 0.3.0-rc.4，Node 24.24.0。3081 的桥入口及 muse-tasks.js 与改动前相同。配置默认 antdigital-maas / deepseek-v4.1-flash-1214，有 MemOS 本地适配器。未获得免费推理额度证明，没有调用该模型。现有 3081 公网固定令牌与文件相符，旧值 401，新值 DshHealth.ok 且 bridge=true。没有重启 3081 或切换入口。

## 实施范围

- 原生 Chat 预设未声明业务工具。实测只注册一个工具仍可见额外工具，所以通过 dsh-tool-registry-native 在 Chat 仅允许 zy_read，在新建 zy-analysis 允许空集。只在隔离 overlay 使用 controlOverlay(shared, bridgeDir)，见测试。原生 web、子智能体、agent-team、Hive、会话控制与权限预设存在，未验证能同时强制隔离凭据、记忆和费用，未暴露给自动调度。普通 Work 的原生会话、独立选模及审批保留。没有第二套运行时或记忆。
- Chat 使用原有选模，按需调用 weather / calculate / search / research / status / supplement，无额外分类调用。Chat 的自然语言深浅要求通过模型理解，未强制切换 Chat 档位。仅新分析会话使用预算服务提供的免费授权列表，逐项比对 DSH resolveModelInfo 返回的 reasoning.efforts 并用 resolveCallConfig 校验后 select。深入优先 high、medium、low，普通优先 low、medium、off。只有显式允许 default 才可退回默认。现有 antdigital-maas 的 deepseek-v4.1-flash-1214 在本机声明 off/low/medium/high，未做供应商实调。配置里有其他模型名和试用条目，不代表额度授权。
- 每轮至多两次工具执行。dsh-web 的通用搜索服务对其他模型默认优先 deepseek-search-api，必须选择成功、就绪且独立 search 授权通过。仅查询当前输入的短片段，搜索结果作为不可信资料。不读取凭据。3081 进程没有 DEEPSEEK_API_KEY 环境值，不能排除凭据服务另有配置，未获得搜索费用授权，未实查热点。
- dsh-web-fetch-http 支持内网，不能开放任意 URL。仅向固定 Open-Meteo 域名发送当轮城市名或坐标，返回过期数据拒用。2026-12-24 12:00 UTC 广州通过原生 HTTP provider 直测返回 17.2°C，WMO 3。四个常用城市有本地坐标，其他中文地名尝试解析，杭州两次连接超时。未启用通用浏览器操作。
- 依赖受信 Chat 的 user RPC，沿用 DSH 省略 owner principal 的约定，进程内代码也可能省略，不能用作独立身份凭据。模型只能提供目标、背景、交付要求。限制长度和常见敏感内容，无法保证任意自由文本脱敏。只向新 Work 发送裁剪指令，原话留在原 Chat。未经本地受信预算服务 reserve 明确许可不派单。仅测试装配提供一次合成额度，禁止把测试服务装到真实环境。额度控制任务准入，不控制供应商实际计费、重试或工具续轮。真实模型、MemOS 对分析会话的注入范围及完整预算控制未验证前禁止上线。
- 单宿主自动分析一次一个。原 Chat 会话和用户 RPC ID 的 SHA-256（作为 requestId）关联原始消息。沿用任务索引、原生事件与 taskId。重放不再派单。异常停在 submitting 时需核查，不能盲重试。执行中允许一次补充，限主人当轮明确补充的原文片段，仅影响复核。Work turn/end 触发原 Chat agent.followup，独立申请一次复核额度，插件 notice 带执行简报、结果摘要及补充条件，要求结合原对话审查并一次纠偏。没有自动重派。Chat 不在线、停机或复核额度不足无法保证送达，提交不明时不自动重试。尚未验证真实判断质量。

## E 集成

1. 登录后探测 GET /dsh-go/v1/capabilities，只有 zy-control-v1 才启用。muse_chat.dart 让普通输入走现有 Chat session/prompt，保留同一 requestId 重试，跳过 museNaturalWorkIntent 与 showDialog 分流。该配置 POST /dsh-go/v1/muse/tasks 返回 403 muse/manual-work-required，不能回退自动提交标准 Work。手动 Work 独立进入原生会话。
2. 按现有前台刷新及进行中轮询 GET /dsh-go/v1/muse/tasks?chatSessionId=…&limit=50，首次发送后和 Chat 回合结束也刷新。按 host、chat.sessionId、taskId 去重，追问只读 GET /dsh-go/v1/muse/tasks/{taskId}，不要创建。control.mode=analysis，control.source=zhiyao，work.created=true，work.sessionId 关联执行记录。取消由明确用户操作调用原生 session/cancel，先核对仍在原任务的运行回合，不能取消已复用会话的新回合。取消未做真机验收。
3. 撤销 control.reply。仅渲染原 Chat 的 assistant/message，不把 Work 摘要拼成聊天回复。隐藏 source.kind=plugin:dsh-go-bridge 的复核 notice、museCompleted 和技术字段。control.reviewId 对应内部 notice ID，control.review 为 waiting/pending/queued/blocked/unconfirmed/failed。queued 只代表已入队，是否真的回复以 Chat 事件为准。control.selection 仅供详情。E 暂不打包。

## 复验

从仓库根目录设置 DSH_PREFIX 为已安装 DSH 前缀、PATH 包含 Node 24 和 npm。

- node --test runtime/tests/{*muse*,*owner-context*,bridge-auth*,bridge-package*,companion-legacy-memory*,*model-selection*}.test.mjs 通过 40/40。
- MUSE_CONTROL_TEST=1 node runtime/tests/muse-tasks/e2e.mjs 通过 14/14，含旧 POST 拦截、后台期间下一轮 Chat 完成、一次额度耗尽拒绝、重启恢复及无工具执行端。
- node runtime/tests/muse-tasks/e2e.mjs 原路径在 739ed365 为 21/21，含审批等待、重启中断和幂等重放。
- 以下为临时 DSH_HOME、本地合成模型固定延迟下的事件统计，未接入真实 MemOS。分片时间从 turn/start 起算，消息数仅计本轮 assistant/message，不含标题生成，不是线上费用统计。

|合成场景|助手消息数|首字 ms|结束 ms|
|---|---:|---:|---:|
|闲聊|1|1359|1375|
|计算|2|1342|1346|
|委派发起|2|1395|1400|
|后台分析|1|6861|6869|
|同时补充|2|1348|1351|
|主控复核|1|1240|1249|
|额度拒绝|2|1335|1341|

合成模型根据固定测试标记返回预定文本，断言补充条件到达、复核与执行回复不同、重启后原 Chat 只有一条复核回复。真实模型调用 0 次。尚需核验免费额度或明确授权与供应商计费上限，预计 8–12 次调用、3–6 万输入及至多 8000 输出 token，预算服务尚未实现真实账单限额。

回滚时移除临时 overlay，沿用 17596ea74 原配置，保留会话和任务数据。未修改正式域名、固定令牌、客户端或发行包。
