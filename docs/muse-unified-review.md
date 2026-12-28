# EC0.15 后续统一开发候选 · 2026-12-28

> 本文保留首次整合的回归记录。发行版本与补丁以 [rc.4 补充验收](rc4-review.md) 为准。
[任务 8134051370](https://github.com/1846702260-ops/zhiyao-workspace/issues/133#issuecomment-8134051370) · zhiyao-next 的 codex/muse-unified-review。独立 worktree，代码检查点 f66e6089ed27801c67fae31f3eeab2bc9508279f。最终含报告的 SHA 和远端核验随 #133 回执提供。尚未发行。

## 可回退的合并路径

|输入|固定 SHA|处理|
|---|---|---|
|Codex|24f62402a48c9c0cb97587176a143e4babd74da0|新建候选，含 5ee4d208、4e3bd35e 和 9bf0d138|
|D|ae2990b2e3ce628b69fe1aba79c70b685eb4252c|含 38c207be，合并为 cda3b37de9fd3efd401f551bc9a5f0df7a4de6b0|
|E|a43004e60f422b647eafb82d9c2219a28b1938e1|第二次合并为 cf32035c4f45114cc09bf85eb7da753c75df44ca|

前两组以 Codex 为左边，公共祖先 6eeb1a4a，左右独有提交分别为 3/6、3/8。D 对 E 为 95ecf1a5、4/6。两次 --no-ff --no-commit 无文本冲突。逐项检查 feed_settings、zy_life_api、fake_zy_host、service、store、zy-life.test 的提醒和 Ideas 分支同时存在。chat_state 保留前台健康检查和插件回执刷新，清理 muse_model_route 文件末尾多余空行。未引用 E 的本地临时合并。代码相对第二次合并 33 文件 +1062/-201，相对 Codex 57 文件 +11644/-401。复核或回滚时将相应检查点检出到另一隔离目录，无需改动三个源分支或线上历史。

~~~bash
for x in 24f62402a ae2990b2 a43004e60 38c207be 5ee4d208 4e3bd35e 9bf0d138; do
  git merge-base --is-ancestor "$x" HEAD && git rev-parse "$x" || exit 1
done
git diff --check 24f62402 HEAD
git diff --stat 24f62402 HEAD
git status --porcelain
~~~

## B22 对照及复审结论

|问题|当前行为及证据|
|---|---|
|工作完成却未回 Chat，重启时摘要漂移|写前持久化 admission。查原 session 的插件日志，校验 Chat、task、review、原消息与 Work 引用，按原 state、verified、summary、plan、resultRef、seq 和时间还原。即便 append 落盘后抛错，也不能用最新工作视图改写。stateSeq 排任务状态，receiptEventSeq 指向日志，两者不互比。已送达的模型复核优先。失败或未核实也能投递，界面保留失败或核验不足。|
|旧三条 blocked|仅合成旧行重放测试。逐条按同主人的原 Chat 和 task 找原 review 与日志，存在则恢复，之前可能写入且查不到确切结果时保留待核对，确认缺失且原会话可写才补投。重放 retryReviews 和 onEnd 不重复。没有读写正式三条，未来现场先备份并只读核对。|
|连续发送覆盖，切主机误投|按点击顺序保存输入和附件快照，出队及异步返回后复核连接、代际、Chat、scope 和取消代次。失效项回原范围显示草稿，手动取回。结果未知不重发。草稿仅在本进程中保留。未引入第二套任务系统。|
|回执堆到尾部，冷启必须再说一句|rc.4 用户 message.id 可与 requestId 不同。transcript 保留原 ID，绑定 u: 原消息锚点。限制 owner、任务、复核和工作会话，250 ms 尾部刷新，拒绝错误归属、旧 DTO 和重复事件。冷启动直接读取两张卡、两条摘要和查看工作入口。|
|浏览器等待与接管|Chat 真实任务 DTO 渲染接管入口。合成站 Chrome 与 noVNC 验证断开仍暂停、交还后继续并取证、停止撤票。拒绝伪造、匿名、过期、并发、错误或旧租约。未扩大站点许可。|
|回复慢和设置卡顿|普通 Chat 派发后刷新不阻塞输入。真实发送控件配受控 Host，同代 3 次跟随默认，3 次读目录，默认改变只切 1 次。显式模型按会话和代际缓存。10 次无关自启选项写入，SettingsScreen 外层 build 增量 0。补上账号、玻璃、顶栏模糊、云主机、聊天与工作宠物搜索定位和双语关键词。无真机帧耗、首字加速或 20 组付费对照结论。|
|后台重连|保留超时和迟到关闭、15 秒短后台、600 ms 合并、8 秒升级、35 秒登录上限、401 重新登录及同主机刷新。会话断线只读恢复，审批、证书和 SSH 主机验钥规则不变。|

主控沿用同一 DSH 的 catalog、scope、plan、work、review 和原生 standard Work。跨轮、普通对话、外部内容与主人授权、实际能力和计划纠错由控制测试覆盖。真实进程核验工具、文件、拒批、记忆与日志。模型决策由本地脚本输入，本轮不能据此推断付费模型的自主决策质量。

Feed 与 Ideas 同一请求号原可复用另一操作结果。按操作类型隔离运行中和持久化幂等记录，冲突返回 409。工作派发与探索互斥，急停后阻止新派发并保留原任务查询。浏览器提案需 UI 展示并提交本次确认的完整目标与版本。首次、失败重试和未确认重试均核对冻结范围，禁止靠外部正文增加网址。保留 run、模型快照、批准预算、原 Chat、同一原生请求键。覆盖过期、去重、收藏反馈、目标转换、结果与回报分离、后台选模与调用记账。实测 HTTP 修改独立开关和每日提醒上限、重复转目标、急停、重启后复读同一目标。原生 Work 和转目标分别验证，未将两组描述为一次手机操作。

## 本次执行与复跑

新检出目录用 Node 24、Flutter 3.47.7、测试字体、OpenSSL、Chromium 和本地显示服务。使用独立随机回环端口和临时 HOME。DSH_PREFIX 指向已安装 rc.4 的代码前缀，MUSE_MEMOS_DIST 指向已安装 MemOS 插件 dist 的绝对路径。不要传正式连接地址、用户配置或令牌。以下各组独立计数，子集、重复执行、宿主内嵌 Flutter 均不相加。

~~~bash
unset DSH_LIVE_URL
export MEMOS_DSH_BRIDGE="$MUSE_MEMOS_DIST/adapters/deepseek-harness/bridge.js"
(cd runtime/browser && npm ci --offline && node build.mjs)
ZY_FEED_LIVE=1 node --test --test-concurrency=2 runtime/browser/*.test.mjs runtime/tests/{chat-*,muse-*,zy-life*,zy-ideas,bridge-package}.test.mjs
for pkg in dsh_client dsh_remote; do
  (cd packages/$pkg && dart pub get --offline && dart test -j 2 -r expanded)
done
(cd app && flutter pub get --offline)
(cd app && flutter test --no-pub --concurrency=2 -r expanded test/home test/zy_life test/settings/index test/companion/{muse_*,chat_recovery,ux_polish_chat_model,browser_host,companion_host_model_route_recovery}_test.dart test/chat/tool_view_test.dart test/shell/{home_tabs,home_shell_perf}_test.dart)
dart analyze $(git diff --name-only cf32035c4 f66e6089e | grep '\.dart$')
~~~

- Node 195 通过，0 失败或跳过。含公开 HTML/RSS、官方正文与同日时间顺序、加速跨午夜和重开去重、提醒静默与每日上限、弱源与草稿边界、Ideas、Chat 和浏览器。设置与尾部刷新回归初次暴露搜索缺词和测试样本类型错误，已修正并全组重跑。
- dsh_client 3158 通过、34 跳过，dsh_remote 832 通过、4 跳过，均 0 失败。Flutter 联合 165 通过、0 失败、3 跳过。feed_host、muse_core_b_host、browser_host 需特定夹具，后者下方独立实跑，前两项不计通过。变更的 21 个 Dart 文件分析无诊断。
- 另按 [重连复跑段](reconnect-lifecycle.md) 两组 Dart 子集 87、100，Flutter 191、15，均无失败或跳过，含 session_resume_recovery、remote_traffic 和 unknown_results_refresh。node app/test/remote/reconnect_live.mjs 通过 1。TLS/WSS 冻结恢复 179 ms，游标 [3,3]、增量 1，握手停滞 8221 ms，401 冷同步 342 ms。模拟 SSH 控制面配真实 TCP 8191 ms。6 次尝试、4 次接受、意外写入 0。

### rc.4 回环原生进程

每次使用新的 MUSE_E2E_ROOT，默认 mkdtemp。保留脱敏结果后移除个人隔离目录。只对 MemOS 那一组启用插件路径，检索冷启动限时放宽仅在测试夹具生效。

~~~bash
runner=runtime/tests/muse-tasks/e2e.mjs
node "$runner"
MUSE_CONTROL_TEST=1 MUSE_UNIFIED_TEST=1 node "$runner"
MUSE_CONTROL_TEST=1 MUSE_DISPATCH_TEST=1 MUSE_MEMOS_DIST="$MUSE_MEMOS_DIST" node "$runner"
MUSE_CONTROL_TEST=1 MUSE_BROWSER_TEST=1 MUSE_VIEWER_TEST=1 MUSE_TLS_TEST=1 MUSE_BROWSER_EXPIRE=1 node "$runner"
MUSE_CONTROL_TEST=1 MUSE_BROWSER_TEST=1 MUSE_VIEWER_TEST=1 MUSE_BROWSER_STOP=1 node "$runner"
~~~

|组|检查通过数，均 0 失败|观察|
|---|---:|---|
|原桥接|23|含原生审批、并发幂等、停机中断与重放，重启前后会话均为 3|
|统一|18|Flutter DshConnection 真登录、watch、prompt，两次独立进程各 1 项。原生 companion 两次请求，两个 standard 会话，命令复制且读回文件。停机后仅回退夹具中一条索引到 appending，保留原日志。重启无新 prompt 已恢复，原 seq 和 payload 不变。Flutter 以原 session ID 初始化测试偏好，平台通道替身，真实 MuseChat 控件核对。|
|手动及委派|17|两路命令、文件、审批拒绝和同一隔离 MemOS。合成记忆蓝色改红色再删除，命中、命中、无匹配。无插件子集另跑 12，重叠。|
|浏览器|23|真实 broker、独立浏览器、合成登录站，Flutter 卡片与已认证 WSS 另 1 项，三次 noVNC 读帧 127/129/130 ms，交还后任务 verified，原 Chat 一条回执|
|等待中停止|8|原生 aborted，旧票失效、新票拒绝，无 prompt 重放|

### 仓库锁定引擎的追加回归

初次直接用本机 rc.4 跑这组为 16 通过、22 失败、5 跳过，缺 zod、整模块夹具及仓库特定计划和工具补丁。该前缀 plan projection 为 v5，仓库补丁要求 v6。不能拿 rc.4 回环成功担保它支持全部补丁。依照仓库锁文件和测试配置另建 rc.2 目录，真实文件系统使用 ext4 工作区，tmpfs 会被存储检查拒绝。补齐两套夹具后 **128 通过、0 失败、0 跳过**。含真实 JSONL 计划重开、工具作用域退出、审批、进程互斥和存储。发行前需确认实际宿主的补丁集，不可直接以未核对的本机前缀替代。

~~~bash
(
set -e
D=$(mktemp -d)
export DSH_PREFIX=$D/pin COMPANION_TASK_HARNESS=$D/source COMPANION_TASK_STORAGE_HARNESS=$D/storage DSH_COMPANION_TASK_IO_ROOT=$PWD
mkdir "$D/pin"
cp runtime/locks/dsh-0.3.0-rc.2/*.json "$D/pin/"
(cd "$D/pin" && npm ci --ignore-scripts --offline --no-audit --no-fund)
python3 -I runtime/lib/rtbuild.py patch-dsh --prefix "$DSH_PREFIX" --dsh-version 0.3.0-rc.2 --target android --patches runtime/patches --out "$D/patches.json" --target-report "$D/target.json"
test ! -e runtime/node_modules
ln -s "$D/pin/node_modules" runtime/node_modules
trap 'unlink runtime/node_modules' EXIT
npm ci --prefix runtime/bridge/dsh-go-bridge --offline --ignore-scripts --omit=optional --no-audit --no-fund
python3 -I runtime/tests/fixtures/prepare-companion-task-source.py --prefix "$DSH_PREFIX" --bridge-prefix runtime/bridge/dsh-go-bridge --out "$COMPANION_TASK_HARNESS"
python3 -I runtime/tests/fixtures/prepare-companion-task-storage-runtime.py --prefix "$DSH_PREFIX" --out "$COMPANION_TASK_STORAGE_HARNESS"
node --test --test-concurrency=2 runtime/tests/{plan-*,companion-task-*,companion-tool-boundary,companion-full-host-tools,companion-session-tools,bridge-occupancy-reconnect}.test.mjs
)
~~~

### 历史证据和后验边界

- [Feed](feed-validation.md) 既有 Go V4.1 Flash 中档，七轮 21 次请求，含两次闭环的选样共 45 次。8 张中 4 张核实，3/7 轮至少一张核实。NASA 同事件回放及向量失败时的关键词降级见原记录。
- [Ideas](zy-ideas-verification.md) 既有真实 4 次生成、7 张 7 类，距 10 张差 3 张。当前仅补算法与协议测试。未增加付费调用，未触碰正式 3080/3081、凭据或用户数据。

|待主人后验|现场核查|
|---|---|
|B22 冷启和旧任务|同一主机保留两个工作，在审批与完成阶段分别杀 App 重开，不发新话，检查原消息下结果、详情和只投一次。旧三条先只读对账。|
|浏览器|实际授权站登录等待，断网重进接管、交还，再试停止，确认同页继续和无重复。|
|慢回复、设置|同一模型与网络记录发送至首字和目录/切换次数，真机 profile 看设置滚动帧耗。付费对照另行授权。|
|网络与后台|Wi-Fi 切 4G、短后台、长锁屏、真实域名和实际 SSH/VPN 路径、连续重试和换端。核同任务、游标、回报、选模、viewer 与三页刷新。iOS 系统通知及自然多日限额另验。|

仅开发候选。GPT 复核远端和报告后，由主人另行决定是否授权 E 走公仓 Actions、私仓/NAS IPA 和同 SHA 宿主同步流程。没有开构建、改版本或部署。
