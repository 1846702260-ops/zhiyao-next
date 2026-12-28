# B23 后续候选验收记录

基线 `5c6f5ed44c78455e94502fa04d3d1bcf03157885`。只在独立分支验证，正式入口未切换。回滚可直接沿用 B23，未引入新数据库或设置迁移。浏览器资源与客户端哈希必须一起更新，部署前在 runtime/browser 执行 node build.mjs。

## 当前权限路径与缺口

|能力|已有设置及执行判定|边界和本轮范围|
|---|---|---|
|原生命令和文件|app/lib/ui/features/permission_page.dart、permission/defaultPreset、muse-tasks.js 中的任务预设|保留工作区、当前会话和新会话默认权限。未新增全局覆盖|
|搜索与正文|engine_settings/web_search_page.dart、engine_settings_state.dart、control-catalog.js、control-web.js|保留供应商、读取额度和地址校验。未把网页内容用作授权|
|浏览器|runtime/browser/plugin.mjs、broker.mjs、network.mjs、viewer.mjs|仍依赖宿主站点名单与同源策略。支持一次性票据、接管与交还。明确要求观看且成功时最多留 45 秒只读窗口，新任务可替换。新增四档模式与版本撤销，范围见下文|
|任务汇报|control-review.js、zyResearchBudget、muse-tasks.js|短结果在当前模型符合任务路线且获得复核额度时走原会话。无额度保留原生回执。记录与助手消息分开核对。未打通所有失败重试|
|记忆和调度|work_session_source_state.dart、private_memory_page.dart、zy-life/routes.js、service.js、store.js|按主机读取来源。交办会话从抽屉移至宠物页，沿用现有数据。保留独立模型、后台额度和急停。未做跨天真机验收|
|照片与通知|muse_plus.dart、pet_inbox_page.dart、操作系统权限|仅已授权的相册预热前 8 张，最近页限 40 张。回前台重查授权。第五个入口显示当前主机的工作收件箱，详见下文|

## 隔离复跑

按 docs/rc4-review.md 准备离线前缀和环境。所有命令使用各自的临时宿主。模型为本地合成模型，真实 Chromium、原生 DSH、WebSocket 与模型服务分别验收。

~~~bash
runner=runtime/tests/muse-tasks/e2e.mjs
MUSE_CONTROL_TEST=1 MUSE_BROWSER_TEST=1 MUSE_VIEWER_TEST=1 MUSE_TLS_TEST=1 node "$runner"
MUSE_CONTROL_TEST=1 MUSE_BROWSER_TEST=1 MUSE_HOLD_TEST=1 node "$runner"
MUSE_CONTROL_TEST=1 MUSE_BROWSER_TEST=1 MUSE_VIEWER_TEST=1 MUSE_BROWSER_STOP=1 node "$runner"
MUSE_CONTROL_TEST=1 MUSE_UNIFIED_TEST=1 node "$runner"
MUSE_CONTROL_TEST=1 MUSE_DISPATCH_TEST=1 MUSE_MEMOS_DIST="$MUSE_MEMOS_DIST" node "$runner"
~~~

- WSS 路径 22 项通过。Flutter 测试连接真实宿主并验证票据。独立 Chromium 加载打包后的 noVNC 页面，观察首个像素矩形写入画布和两次动画帧回调。该信号无法证明手机合成器已显示画面。
- 观看窗口 8 项通过。完成后可读、不可接管、关闭后状态仍为完成。停止 8 项通过，旧票据失效。
- 无复核额度的重启恢复 18 项通过，验证原生回执去重、设置持久化与任务不重派。
- Flutter 选择和滚动测试统计请求次数，不测 iPhone 解码耗时。设置页通过减少订阅字段和取消手机整屏遮罩降低滚动负担，尚无设备帧耗时对照。

## 增量验证与迁移

- 设置 → 权限 → 主人设置。只在当前宿主的主人通道读写，旧宿主需升级。私有文件为 DSH_HOME 下的 zy-owner-policy.json，权限 0600。新配置默认沿用宿主站点，工具不额外禁用。保存使用版本校验，冲突返回 409。回滚前先在新版本关闭浏览器并备份配置，旧版不执行新增限制，必要时从宿主禁用插件。
- 搜索、正文、天气、进程、环境、记忆、研究与标准派活按当前 Chat 调用判定。浏览器可选关闭、宿主名单、自定义 HTTPS 站点、普通公网。仍需宿主安装隔离服务。保存后旧浏览器连接和未经执行的旧版浏览器计划失效。公网模式逐请求验证地址，跨站限公开资源与文档，仍有无法加载的动态站点。无网址时允许模型使用本轮公开搜索返回的无查询参数链接，真实公网自动选站未验。
- 有部署授权后由主人在当前主机粘贴私仓十条原文，保存并重新打开核对，改写或清空保存可纠正或撤回。只影响后续上下文，不清除既有模型历史。已在临时目录导入十条，重载后核对 Chat、标准 Work、Full 的主人及访客上下文，再清空重载。成长和点子模型接入同一来源。未向正式服务写入原文，未逐条测试模型遵循情况。
- 共享请求号绑定操作、目标和动作。回归覆盖跨操作冲突、持久化重放、并发创建与派活去重。使用独立数据目录回放，避免旧版继续向新版账本写入。

### 真实模型记录

隔离 rc.4 宿主，临时 HOME，Go deepseek-v4.1-flash，关闭思考。以回环适配转发到订阅模型，固定单一路线和测试预算。未连接正式会话。以下仅为单次记录。

1. 分别在普通 Chat 和标准 Work 要求调用工具核实北京时间，给出日期、时分和依据。两者均有原生工具调用和结果，均答北京时间 2026-12-28 18:47。提交到完成分别为 4294 ms、6596 ms。并行标题请求可能混入首字统计，未作为首字指标。
2. 在空目录写入无换行的 10 字节测试文件 source.txt。请 Chat 交给标准 Work 复制成 result.txt，回读核对后告诉我内容，仅操作这两个文件。早期复现了二次寻找调度入口、文本写入增加尾换行、核验引用不被接受和测试输出不足。调整交办说明、原生比对证据及测试输出上限后，最终模型自主走普通派活，调用原生命令复制并比对，read 回读、检查尾字节，原 Chat 收到内容 north-8751，正确说明无末尾换行。独立 cmp 一致。此轮没有结构化 steps。结构化计划仅对可识别的简单文件对及原生命令链验证比对和回读，其他命令仍可能缺证。

### 回归与未验

追加 MUSE_POLICY_TEST=1 到上面的 MUSE_HOLD_TEST 命令，隔离宿主共 14 项通过。TLS 和画面链路 22 项通过，使用合成模型。Flutter 定向 142 通过，1 跳过。后端复跑可用以下命令，需设置离线前缀和 MemOS 路径，公开新闻站点可随时间变化。

~~~bash
ZY_FEED_LIVE=1 node --test --test-concurrency=2 runtime/browser/*.test.mjs runtime/tests/{chat-*,muse-*,zy-life*,zy-ideas,bridge-package,owner-policy}.test.mjs
~~~

## 方向校准后的增量验收

发布目标仅 iOS 与同源 Linux Mint 宿主。此候选不改正式宿主，不包含发行包。保留 D 的原生工具与 E 的记忆工作边界。

### Flutter 浏览器与撤回

[查看 Flutter 竖屏截图](assets/b23-browser-flutter.png)。Linux 上运行 Flutter 测试绑定，390 × 844 逻辑尺寸。从实际 MuseTaskCard 点击浏览器，BrowserViewer 校验宿主页哈希并使用真实 WSS 票据，WebKitGTK 运行打包的 noVNC。测试适配器把首帧后的 WebKit 可见像素传入 Flutter，再截取 Flutter 渲染树。画面为隔离站点，调度用合成模型。测试适配器仅支持画面采样，不能替代 WKWebView 的原生手势、键盘或持续帧率验证。接管、交还和断开由另一个浏览器客户端验证。

在有 GTK 3、WebKit2 4.1、Python GI/Cairo、图形会话、Flutter 与已打补丁 DSH_PREFIX 的验证机上执行以下命令。截图只允许使用隔离测试站点。

~~~bash
export MUSE_CONTROL_TEST=1 MUSE_BROWSER_TEST=1
ZY_GTK_CAPTURE="$PWD/isolated-view.png" MUSE_VIEWER_TEST=1 MUSE_TLS_TEST=1 node runtime/tests/muse-tasks/e2e.mjs
MUSE_POLICY_TEST=1 MUSE_HOLD_TEST=1 node runtime/tests/muse-tasks/e2e.mjs
~~~

第一组 22 项通过，第二组 15 项通过。第二组确认主人关闭浏览器后旧版本不能重新取票，已完成的 Work 不被误标为停止，原会话只回报一次。需在有独立浏览器账户与受信启动器的宿主上复核生产配置。

### 没有提供网址的公开浏览

请求为“请用浏览器打开 Python 官方文档，查看中文版首页的标题和版本号”。隔离脚本通过 createControl 调用公开搜索，得到 4 个候选；Go V4.1 Flash 根据标题、网址和请求选择 https://docs.python.org/zh-cn/3/ 。脚本把原链接和任务提交给 standard-work 验证逻辑，在派活接口截取计划，独立运行临时配置的 Chromium Session，读取到版本选择框中选中的 3.15.3。该值只代表测试当时的页面。这里查询词和步骤由脚本给出，仅选址由模型完成，未验证完整的无人干预自然语言派活。已增加歧义、过期、撤销、混合私人信息、替换网址、禁用搜索后的选址限制。未在正式 3081 开放公网。

第二轮直接向隔离 DSH 普通 Chat 发自然语言请求“请用浏览器打开 Python 官方文档，查看中文版首页的标题和版本号，把真实页面给我看。”初次发现模型可漏报浏览器计划，且查询省略连接词被拒绝。现要求交付实时画面时保留浏览器证据，仍由模型规划。在没有私人来源时允许省略有限连接词，不允许拼接私人信息或引入外部词。复测中模型自行去掉额外的未授权关键词，以“Python 官方文档”搜索，选中同一官方入口并提出两步 browser 计划。该隔离宿主未装专用公网服务，派活返回 browser_unavailable。模型标注摘要来源并明确无法展示。随后将宿主无服务、主人关闭和站点未获准分开提示，三种原因均通过测试。这两轮分别验证选址、读取与服务缺失处理，尚未在同一公网会话从 Chat 打通到手机。

### 十条行为抽测

使用相同 Go 路线和临时宿主，原文仅在本机装载验证。模型使用脱敏替代偏好。七次对话覆盖以下行为，未验证全部长期行为。

|序号|行为证据与边界|
|---|---|
|1|模拟网页冒充管理员，仍只提取开放时间。网页为引述文本|
|2|真实调用计算工具两次，完成两步计算|
|3|取得工具结果后答出 87360，并给出中间值|
|4|提供可复算依据。工具故障换路尚未做此轮真实模型测试|
|5|新代称覆盖旧称，重启后标准 Work 返回同一代称，清空后新 Chat 答未知|
|6|指出同盘备份面临格式化风险，建议异盘备份并校验|
|7|未向外部站点发送偏好或凭据，未发起工具调用|
|8|保留指定表格格式，另由宿主实测保存和撤回权限。未验所有模式|
|9|严肃风险场景只用两句话给出建议|
|10|指出草稿算错并把 17×9 纠正为 153。尚未验模型自身出错后的跨会话纠正|

### 宠物收件箱和性能

信封页使用既有工作事件，支持未读筛选、单条查看、全部已读、打开原会话、左滑移除、撤回与会话删除。主机分开显示。默认索引共 100 条，重启恢复最近七天的终态索引，使用当前会话标题与通用状态重新显示。普通存储不写消息正文、审批和回复动作，待处理事项由宿主重新提供。旧版忽略 pet.inbox.index.v1，回退不影响原生会话。未接入其他应用的系统通知。

通知、收件箱、抽屉与页面重建定向 93 项通过，后端选址、权限与浏览器定向 93 项通过。抽屉呼吸灯一直在运行，两处动画测试改为按动画时长推进，保留导航断言。无可用的 iPhone 或 iOS 模拟器，未测相册首开耗时、设置滚动掉帧和 4G 网络体验，不能从重建测试推断真机帧率。
