# EC0.13 主控隔离候选与 E 接口

基线 17596ea74。未部署。Mint 安装前缀 @deepseek-ai/dsh 0.3.0-rc.4，Node 24.24.0。3081 的桥入口及 muse-tasks.js 与改动前相同。配置默认 antdigital-maas / deepseek-v4.1-flash-1214，有 MemOS 本地适配器。未获得免费推理额度证明。后续经主人单次授权进行了隔离实测，见下文。现有 3081 公网固定令牌与文件相符，旧值 401，新值 DshHealth.ok 且 bridge=true。没有重启 3081 或切换入口。

## 实施范围

- 原生 Chat 预设未声明业务工具。实测只注册一个工具仍可见额外工具，所以通过 dsh-tool-registry-native 在 Chat 仅允许 zy_read，在新建 zy-analysis 允许空集。只在隔离 overlay 使用 controlOverlay(shared, bridgeDir)，见测试。原生 web、子智能体、agent-team、Hive、会话控制与权限预设存在，未验证能同时强制隔离凭据、记忆和费用，未暴露给自动调度。普通 Work 的原生会话、独立选模及审批保留。没有第二套运行时或记忆。
- Chat 使用原有选模，按需调用 weather / calculate / search / research / status / supplement，无额外分类调用。Chat 的自然语言深浅要求通过模型理解，未强制切换 Chat 档位。仅新分析会话使用宿主提供的免费或显式计量授权列表，逐项比对 DSH resolveModelInfo 返回的 reasoning.efforts 并用 resolveCallConfig 校验后 select。深入优先 high、medium、low，普通优先 low、medium、off。只有显式允许 default 才可退回默认。现有 antdigital-maas 的 deepseek-v4.1-flash-1214 在本机声明 off/low/medium/high，未做供应商实调。配置里有其他模型名和试用条目，不代表额度授权。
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

- node --test runtime/tests/{*muse*,*owner-context*,bridge-auth*,bridge-package*,companion-legacy-memory*,*model-selection*}.test.mjs 通过 42/42。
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

合成模型根据固定测试标记返回预定文本，断言补充条件到达、复核与执行回复不同、重启后原 Chat 只有一条复核回复。本节仅统计合成测试。

回滚时移除临时 overlay，沿用 17596ea74 原配置，保留会话和任务数据。未修改正式域名、固定令牌、客户端或发行包。

## 2026-12-24 主人授权的真实模型隔离实测

唯一模型 antdigital-maas / deepseek-v4.1-flash-1214。临时 DSH_HOME，无个人历史、MemOS、自动标题或计费搜索。临时串行回环网关限制模型、调用次数、请求估算字节和输出上限，未部署日常计费服务。一次授权用毕，不能续用。计量许可 meteredGrant 仅由受信宿主提供，布尔标记本身不能代替预算网关。

|调用|场景|输入|输出|上游耗时秒|结果|
|---|---|---:|---:|---:|---|
|1|闲聊|1103|21|3.811|stop|
|2|天气决策|1196|64|2.458|tool_calls|
|3|天气回答|1309|48|18.266|stop|
|4|复杂任务初试|1502|850|6.614|length|
|5|调整说明后发起|1204|592|5.084|tool_calls|
|6|确认交办|1813|109|2.716|stop|
|7|无工具分析 medium|282|2400|17.154|length|
|8|补充决策|1998|105|6.575|tool_calls|
|9|补充回答|2122|160|3.362|stop|
|10|复核|2567|1650|10.645|length|
|11|简报回放 off|257|940|11.85|length|
|12|回放复核|6138|1050|52.568|SSL 中断，仅列预留|

前 11 次服务商回执合计输入 15353、输出 6939 token。第 12 次 HTTP 200 后 SSL 中断，无最终 usage，按请求体字节加余量预估输入 6138、输出上限 1050 预留。含预留分别 21491、7989，不能视作实际账单。自动重试在本机被拒绝。

- 宿主 turn/start 至首段可见文字和结束，闲聊 4135/4153 ms，称呼主人。广州天气 22069/22310 ms，调用 weather 获取 Open-Meteo 12:15 UTC 17°C、WMO 51，回答毛毛雨并提醒带伞。两轮共 0 个 Work。
- 虚构的 22 天三方案通勤比较首次达到 850 输出限制，无可见文本。调整工具说明并扩大单次上限后在新会话复测，同一需求自动形成目标、背景、交付标准并委派一项，确认 8128/8142 ms。执行端 medium 19923 ms 截断，无可见报告。复核 10686 ms 截断。调整了两个变量，不能单独归因。
- 运行中发出四个雨天的补充。网关串行，模型实际调用 supplement 时已入复核，未写入，模型却确认已记录。补充轮 26762/27034 ms，不能证明并行时延。已强化拒绝提示并让自动分析截断显示 failed/max_tokens，不回传残缺摘要。42 项定向测试通过，拒绝后的自然措辞未再实测。
- 最后两次通过临时夹具在新宿主直接重放先前模型生成的简报，非再次自然委派。选择 off，网关请求禁用思考，供应商是否实际关闭未核实。执行端 7033/12080 ms 截断，新逻辑未将残缺报告当作成功。复核连接中断。没有可验收的完整报告，不能据此宣称真实语义复核、回写、并行、真机或唯一 MemOS 联调通过。

## 2026-12-24 动态测试额度复测（05fa046c 后）

同一真实 antdigital-maas / deepseek-v4.1-flash-1214，隔离 DSH，两个新会话，未接个人记忆、搜索或手机。每个会话只创建一个 Work，重启后 taskId 和 Chat 文字一致。与上节分开计量。

- 明确以“补充：”开头的输入现在在 agent/pre-step 里先写入任务索引，写入和复核占位串行。当前 Chat 最近的可补充任务仍只接受一项，影响最终复核，原 Work 不重跑。相同请求重放复用回执。E 可读 control.supplementAccepted，代表该任务已有补充，不能作为另一条新补充成功的凭证。自由表达仍靠工具识别。
- 复杂通勤报告自动派单 14.421 秒。执行中断重试后 medium 共 109.262 秒，生成 2410 字符报告。即时聊天的连接中断，补充已写入，原 Chat 复核 11.370 秒，给出 18 天步行、4 天公交的 16 元、1420 分钟。首次回复还出现无依据的多日未联系寒暄，不能视为记忆验收。
- 第二轮直接连接同一服务商，简化为步行和公交两方案，授权 low，Chat 侧请求关闭思考。派单 3.032 秒，补充确认首字 1.116 秒、结束 1.124 秒，当时 Work 仍运行。执行 4.522 秒，复核 1.665 秒。报告金额正确，时间误写为 1180 分钟。原 Chat 另发一次明确复核请求，7.066 秒内纠正并交叉验证 18×70+4×40=1420 分钟=23 小时 40 分。未重派任务。已经把列式、单位和交叉核对要求加入后续复核提示。首次自动复核仍可能出错，未再次付费验证新提示。
- 临时并发计量网关测试上限 12 次、60000 输入估算、32000 输出。先锁定额度，再按回执释放；缺失回执保留原预留。第一组默认 Chat 4096，分析和复核各至多 12288，实际按余额缩减。第二组按剩余和目标长度压低分配，最后一次独立纠错至多 4800。分配参考代码和边界测试在 runtime/tests/muse-tasks/live_budget.py 和 test_live_budget.py，不是常驻计费服务。真实调用共 12 次，10 次有回执合计 15021 输入、11393 输出。两次断连按预留计入后 26558 输入、27777 输出，不能视为实际账单。未修改正式服务。44 项 Node 定向、14 项合成宿主检查和 2 项额度测试通过。

|调用|输入|输出|输出上限|结束|
|---|---:|---:|---:|---|
|1|1202|523|4096|tool_calls|
|2|1745|57|4096|stop|
|3|2514|12288|12288|连接中断，仅预留|
|4|9023|4096|4096|连接中断，仅预留|
|5|286|7366|12288|stop|
|6|3578|1511|7670|stop|
|7|1152|183|1450|tool_calls|
|8|1352|22|1450|stop|
|9|211|583|2950|stop|
|10|1498|22|1450|stop|
|11|1870|103|2100|stop|
|12|2127|1023|4800|stop|
