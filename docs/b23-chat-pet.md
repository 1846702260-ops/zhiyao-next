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

## C 最终浏览器联调（取代前文分段验证结论）

基于 9f1bf6fd6，独立临时 DSH_HOME，Go V4.1 Flash，浏览器策略选公网。没有写入正式 3081。Linux 用户服务运行临时宿主，现有 /usr/local/libexec/zy-browser-launch 自检 uid 997、gid 975，专用 zybrowser 账户，随机隔离 profile。安装的启动器固定使用 /opt/zy-browser-b22/browser 工作进程，本次验证的是公网同源官网，不证明新版跨域逻辑已安装。

实际仅发一条普通 Chat 文本“请用浏览器打开 Python 官方文档，把实时画面给我看，再告诉我版本选择框当前选中的是哪个版本。”模型选择搜索词“Python 官方文档”，选取 https://docs.python.org/zh-cn/3/ ，提出两步 browser 计划。原生 Work 使用 zy_browser.open 和 zy_verify，页面选中 3.15.3。原 Chat 最终答出选中版本，说明未确认手机端是否看见。模型请求共 8 次（含并行请求）。首次尝试选到非官网，另一次多次滚动未核验，均不计成功。改进了搜索和页面核验提示，仍存在模型和实时搜索波动。

[本次 Flutter 竖屏截图](assets/b23-public-browser.png)。隔离 Flutter 绑定点击真实任务卡，WebKitGTK 运行 noVNC，WSS 连接同一浏览器，图像由 Flutter 渲染树捕获。此次走已完成任务的只读保留窗口，点左上关闭回到任务卡。没有把先前的手动接管测试算进本次。非 iPhone 实机或原生 WKWebView。

|事件|相对提交时间|
|---|---:|
|提交时间戳 1798474129955 ms|0|
|创建任务|11.814 秒|
|取得页面结构证据|19.049 秒|
|Work 结束|26.279 秒|
|Flutter 首次观察到 WebKit 像素缓冲（含采样延迟）|29.883 秒|
|原 Chat 模型结果送达|31.376 秒|
|关闭查看页|31.540 秒|

- Chat session-4b46f9cc-b2ca-44ac-b092-5dc2ece58205
- Work session-9773cf5e-35ef-4436-acb7-4d4434ecbe38
- taskId muse-4OfORDdvg24rb6OvIM19PO
- browserId 4aa44e05-688e-43a8-bf42-fe5cb53cda1c
- deliveredMessageId ab633ec5-f640-492c-a2d9-7b816d46baf8

### 复跑与接口

保留上述 GTK 依赖及已配置的 DSH_PREFIX。先确认现有订阅包含调用，专用账户及启动器配置与本机一致。以下入口从标准输入的私有管道读取 Go 凭据，不把凭据放进命令、子进程环境或仓库。GO_SECRET_READER 指本机已授权的只输出该订阅凭据的读取程序。测试路由使用随机回环鉴权，一次最多 18 个模型请求。测试归档时仅保留公开页面截图和脱敏时间线。成功跑使用临时适配脚本，随后整理为仓库复跑入口，未另行重复消耗订阅配额。

~~~bash
export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
systemd-run --user --quiet --wait --pipe --collect /usr/local/libexec/zy-browser-launch --selftest
"$GO_SECRET_READER" | systemd-run --user --quiet --wait --pipe --collect \
  --working-directory="$PWD" --setenv=PATH --setenv=DSH_PREFIX --setenv=DISPLAY \
  --setenv=XAUTHORITY --setenv=DSH_TEST_FONT_DIR --setenv=ZY_GO_INCLUDED=1 \
  --setenv=MUSE_PUBLIC_TEST=1 --setenv=MUSE_CONTROL_TEST=1 --setenv=ZY_PUBLIC_VIEW=1 \
  --setenv=ZY_GTK_CAPTURE="$PWD/public-view.png" timeout 200 node runtime/tests/muse-tasks/e2e.mjs
~~~

D 合并时保留 companion/control.js 中的搜索来源约束、browser_plan_required 和无网址搜索说明；companion/control-plan.js 中保留 browser 证据复用与画面入口提示。standard-work 的 url 单独传入，steps 的 proof 均为 browser。沿用 taskId、browserId、controlEpoch、readOnly、原 Chat 的 deliveredMessageId，未新增协议或第二套权限。其他变更仅在隔离测试、截图与文档。回退本次提交不需迁移正式服务。

### GPT 接手后的独立闭环复核（2026-12-29）

主人指定 GPT 接手 C 未提交的浏览器工作；基于同一 `9f1bf6fd6` 在独立分支保存六处修改与两个新增文件，原 C 工作区完全保留。本次实际回读 C 成功运行的原生会话归档和任务记录，而不仅是文字报告；通过与同一 task/browserId、两个已验收步骤、原 Chat 唯一 `deliveredMessageId`、真实返回版本 3.15.3 及手机画面不确定性的自然答复、公开页面截图 SHA-256 的对应关系确认。证据仅摘取隔离公开样本的结果和状态，不归档模型内部推理、秘密、会话认证或真实个人资料：[机器可核证据](assets/b23-public-browser-evidence.json)。失败的另两次真实请求不计成功；没有再消耗真实模型配额。

复跑入口加强了同一原 Chat 的任务匹配、真实终态、全部步骤通过、browserId 一致、真实官方来源、截图存在且本次生成的断言；隔离测试等待任务记录尚未创建时允许空列表，不掩盖其他读盘异常。通过 opt-in gate 的无凭据调用拒绝测试，没有请求真实模型。注意：新 checkout 必须先在 `runtime/browser` 按锁安装依赖并运行 `node build.mjs` 生成忽略的 `screen.html`，Flutter 依赖应先准备；否则浏览器插件无法加载。或者使用已有相同版本依赖缓存。回放真实 Go 入口仍只允许已授权、确认包含额度的订阅，不能假设免费或在未授权时重跑。

本次真实 rc.4 临时宿主、合成模型、有实际浏览器和 WSS 的独立复核：41/41 定向 Node（Chat dispatch/review、owner-policy、viewer）、21/21 控制 E2E、22/22 浏览器接管/断开/恢复/交还/旧票拒绝与原Chat唯一回报、8/8 快任务只读保留/关闭不取消 Work。源码语法与 docs hygiene 通过。独立候选没有改变正式3081、没有部署、打包或整合上游；运行时授权仍由 D 的统一候选合并验证。原生 iOS WKWebView、4G/真实域名和主人实际交互仍由主人真机验收；本次真实公网保留窗口路径与独立实际接管/交还测试是不同运行，不把二者合称为同一次人工交接。

**补充独立 Flutter 复跑：** 最终以真实 GTK WebKit/noVNC、临时 rc.4 宿主、实际 TLS/WSS、合成模型和公开隔离本地测试页跑过 `browser_host_test.dart`（1/1），随后真实接管交还链22/22。该次生成独立画面（摘要SHA见机器证据），不是另一次公网/付费模型调用。干净工作树曾遇到缺少生成的 screen.html、SQLite缓存首次联网等待、代理误拦127.0.0.1与实际字体目录不匹配；通过重新生成 viewer HTML、复用同 SHA 的已装版本 SQLite 编译缓存、仅在临时回环测试进程禁用代理/设置 NO_PROXY、指定 DSH_TEST_FONT_DIR 后全部解决。未修改主机全局代理、字体或正式服务。D 合并后按真实授权统一做现有能力回归；不再请求 C 返工。
