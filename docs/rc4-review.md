# 统一候选补充验收 · DSH 0.3.0-rc.4

[任务 8140070048](https://github.com/1846702260-ops/zhiyao-workspace/issues/133#issuecomment-8140070048) 补充 [统一复审](muse-unified-review.md)。本页替代上轮跨版本的引擎结论。固定代码 SHA 为 **5d2126e3be096313b80d138f751ddfd72f1d9f0c**。最终头部另附文档。GitHub 回执给出两者及差异。

## 只读检查与版本边界

2026-12-28 在 Mint 只读检查监听进程、入口路径、包清单和源码摘要。3081 的启动入口指向本机安装的 @deepseek-ai/dsh/lib/bin.js，清单为 rc.4。公共链涉及 205 个文件，其中 204 个是补丁前原像，1 个 phone-runs.js 由补丁创建、当前不存在，**不符合候选终态**。此比较仅针对 npm 引擎文件，不推断额外加载的 bridge 功能。3080 当时没有本机监听，不能确认其版本。未读令牌、修改正式配置、重启服务或更换宿主。

|入口|本次结论|
|---|---|
|runtime/build-runtime.sh|Android 版本改为 rc.4，拒绝非指定版本和缺锁，取消临时 npm install 生成发行锁的回退。|
|runtime/ohos/package/composition.json|OHOS 与 iOS 共用 rc.4。tooling/ios/prepare-engine.sh 走 prepare-inputs.py，按 composition 选锁并指定 ohos 补丁，compose-runtime.py 检查指纹。|
|.github/workflows|ios-unsigned 手动指定 40 位 SHA，调用 iOS 准备链。publish-agent-host 不承担本宿主补丁验收。docs/upstream-workflows-frozen/ci.yml 为上游参考。仓内 deploy/zy-life 是检查和回放工具，未发现可直接给 3081 自动换引擎的部署流水线。|
|原锁和历史|保留 runtime/locks 的 rc.2 和更早资产。完整旧链在 1d099718487f6d6ee343e1bded056406fb53aff5，回滚须整体检出，不能将旧锁配新 diff。迁移注释、历史 slot 样本、插件兼容矩阵、旧主机模拟与上轮报告不选择当前引擎。|
|依赖与客户端|比较新旧 lock.packages，@deepseek-ai 以外的包条目无变更。PiAI 已在旧锁为 1.10.0，纠正指向 1.9.1 的测试。按 rc.4 client runner 提取 152 个插槽，新增 app-cast.overlay，另保留一个 App 专属位。|

## 字节校验与语义复审

- 锁 SHA256 为 `0c0a1d8baa5473a19244ca4955b19f463cfc8a07cfcd99ebcdc981cb92f5a907`。pins.json 为 `55af7fd602abb5d79321c5b22e324b6c431084b61e887fec6531cd74655c6d7f`。series 为 `c4c114d3a129a9888101b7624ec784caae621c0cb4365840c9c2f52c6a784f9e`。
- Android 公共链含 companion，共 119 个补丁，inputSha256 为 `ca5db8776566fdc735d621eaecae466213544307c4068564131f6974c3880935`。OHOS/iOS 共 151 个，inputSha256 为 `557f9e6dff306906f088097120256aab7d6369142592ea7e2e980102c20012ea`。各自从未修改的 npm 安装副本开始。第二次正常应用的补丁清单和报告与首次逐字节一致。两套终态各核 221 个路径，含排除的特化原像和删除模块。
- 重新核对每个旧 hunk，保留严格唯一匹配和整条 before/after 哈希链。重合并 remotes 浏览器 bundle 和 source map，保留技能变化事件、发现请求头和默认模型回执。Bash 在 rc.4 组装 description 与 command 必填参数之后再包执行结果，平台补丁继续附加虚拟子进程能力。其余 148 个 diff 可按原逻辑应用。发行复验严禁使用 --record。
- 调整了插件历史测试，验证普通 batch 拒绝插件记录且不部分写入，专用 appendPluginRecord 正常发布。插件重载用真实 loader 重建，核对旧句柄作废。更新来源与整模块夹具的精确散列，保持审批、检索目的地、沙箱和真实 MemOS 路径。
- 负例均拒绝。错 SHA、未打补丁、两种平台互换、未知引擎版本和 Bash 单文件漂移都不能通过终态检查。未知版本与漂移也在补丁器写入前失败。
- 同版回归暴露两处时序问题。一次十分钟离线模拟产生两次连接，重跑虽恢复一次，但仍重新列主机。纠正 Relay 退避时的客户端归属，保留原 mux 并增加单客户端、零重列的断言。一次浏览器在对端已收到 close、服务端尚未收到 TCP close 时恢复失败。现在先注销处于关闭状态的输入路径再轮换租约，活动控制端仍拒绝并发接管。未放宽来源、票据或权限。

## 复跑环境与命令

使用新检出目录、Node 24.22.3、npm 11.19.1、Flutter 3.47.7、Python 3、Chromium、OpenSSL、测试字体和本地显示服务。预置与锁匹配的 npm 和 pub 缓存。临时区和 Linux ext4 上的存储测试目录均须隔离。设置 DSH_TEST_FONT_DIR 和指向 MemOS 2.0.16-beta.1 插件 dist 代码的 MUSE_MEMOS_DIST。模型决策只走回环脚本，使用新 DSH_HOME，不接私人记忆或正式账号。

~~~bash
set -eu
unset DSH_LIVE_URL
REV=5d2126e3be096313b80d138f751ddfd72f1d9f0c
test "$(git rev-parse HEAD)" = "$REV"
D=$(mktemp -d)
mkdir "$D/clean"
cp runtime/locks/dsh-0.3.0-rc.4/*.json "$D/clean/"
(cd "$D/clean" && npm ci --offline --ignore-scripts --no-audit --no-fund)
for target in android ohos; do
  cp -a "$D/clean" "$D/$target"
  for i in 1 2; do
    python3 -IB runtime/lib/rtbuild.py patch-dsh --prefix "$D/$target" --target "$target" \
      --dsh-version 0.3.0-rc.4 --patches runtime/patches --out "$D/$target.$i.list" --target-report "$D/$target.$i.report"
  done
  cmp "$D/$target.1.list" "$D/$target.2.list"
  cmp "$D/$target.1.report" "$D/$target.2.report"
  python3 -IB runtime/lib/verify_candidate.py --prefix "$D/$target" --target "$target" --revision "$REV"
done
export DSH_PREFIX=$D/android DSH_TEST_PREFIX=$D/android DSH_SYSTEM_PROMPT_PREFIX=$D/android
export DSH_FILE_OPERATIONS_ORIGINAL_DIR=$D/clean/node_modules/@deepseek-ai/dsh-util-file-operations/lib DSH_DELETION_SOURCE=$D/clean
export COMPANION_TASK_HARNESS=$D/src COMPANION_TASK_STORAGE_HARNESS=$D/storage DSH_COMPANION_TASK_IO_ROOT=$PWD COMPANION_J_OWNER_ROOT=$PWD
export MEMOS_DSH_BRIDGE="$MUSE_MEMOS_DIST/adapters/deepseek-harness/bridge.js"
for p in AUX_GATES DEEPSEEK HISTORY LLM LOOKUP PHONE_OWNERSHIP PIAI RECALL TOOLS; do export "DSH_COMPANION_${p}_PREFIX=$DSH_PREFIX"; done
(cd runtime/browser && npm ci --offline && node build.mjs)
npm ci --prefix runtime/bridge/dsh-go-bridge --offline --ignore-scripts --omit=optional --no-audit --no-fund
test ! -e runtime/node_modules
ln -s "$DSH_PREFIX/node_modules" runtime/node_modules
trap 'unlink runtime/node_modules' EXIT
python3 -I runtime/tests/fixtures/prepare-companion-task-source.py --prefix "$DSH_PREFIX" --bridge-prefix runtime/bridge/dsh-go-bridge --out "$COMPANION_TASK_HARNESS"
python3 -I runtime/tests/fixtures/prepare-companion-task-storage-runtime.py --prefix "$DSH_PREFIX" --out "$COMPANION_TASK_STORAGE_HARNESS"
(cd app && flutter pub get --offline)
ZY_FEED_LIVE=1 node --test --test-concurrency=2 runtime/browser/*.test.mjs runtime/tests/{chat-*,muse-*,zy-life*,zy-ideas,bridge-package}.test.mjs
node --test --test-concurrency=2 runtime/tests/{plan-*,companion-task-*,companion-tool-boundary,companion-full-host-tools,companion-session-tools,bridge-occupancy-reconnect}.test.mjs
node --test --test-concurrency=2 $(git diff --name-only 1d0997184 "$REV" | grep 'runtime/tests/.*\.test.mjs$') runtime/tests/{model-defaults,skill-catalog-remote-change,provider-discovery-headers,companion-receipts-*}.test.mjs
for t in patch_dsh android_recipe bridge_dependencies runtime_layers session_deletion_generator provider_discovery_generator provider_discovery_publish; do python3 -IB runtime/tests/test_$t.py; done
python3 -IB runtime/provider-discovery/generate.py --prefix "$D/clean" --output "$D/provider"
node --test runtime/media/dsh-media/test/compatibility.test.js sdk/plugin-kit/test/host-compatibility.test.js
(cd app && flutter test --no-pub --concurrency=2 -r expanded test/ui_config/schema_sync_test.dart test/plugins/seams/slot_catalog_test.dart test/plugins/connectors_mcp_test.dart test/home test/zy_life test/settings/index test/companion/{muse_*,chat_recovery,ux_polish_chat_model,browser_host,companion_host_model_route_recovery}_test.dart test/chat/tool_view_test.dart test/shell/{home_tabs,home_shell_perf}_test.dart)
~~~

然后沿用 [上轮原生进程的五条命令](muse-unified-review.md#rc4-回环原生进程)，保持本页的 DSH_PREFIX。每条命令使用独立的临时目录。执行 [重连文档](reconnect-lifecycle.md) 中两条 flutter test 和 node app/test/remote/reconnect_live.mjs。私有测试目录含短期登录材料，只留脱敏结果。不要将临时目录上传。

## 验收记录

|组别|结果与边界|
|---|---|
|公共链 Node|主组 195，原生计划、工具、审批和存储 128，变更测试及远程、发现和回执 308。三组均 0 失败、0 跳过。包括受控回放、真实公开源读取和本地 HTTP，未经模型计费。|
|原生进程|兼容 23，统一 18，手动及委派加 MemOS 17，浏览器 23，停止 8。各组全过，部分检查重叠。以原生进程和真实协议运行，模型决策合成。|
|Chat 与三页|真实 TLS 登录、WS、companion 两次发起、两个 standard 会话和两份文件读回。两条原日志、原锚点和控件在两次独立 Flutter 测试中恢复。HTTP 复验独立设置、并发转目标、急停、重启去重。MemOS 命中两次后删除无匹配，手动及委派各有真实拒批。|
|浏览器|合成登录站，Flutter 真实卡片和 WSS，3 次 noVNC 首帧分别为 128、130、126 ms。活动连接禁止恢复，关闭后成功换租约，旧票及错误租约拒绝，交还核实并回原 Chat 一条，停止后旧票撤销。|
|连接|真实隔离 HTTPS/WSS 恢复 107 ms、停滞升级 8194 ms、401 冷同步 238 ms。模拟 SSH 控制面和真实 TCP 8108 ms，游标 [3,3]，增量 1，意外写入 0。两组 Flutter 重连 191 和 15 通过，0 失败或跳过。十分钟离线后只建一次连接、一次事件订阅，重新列主机 0 次。|
|附加检查|补丁器 40、Android 配方 3、桥依赖 6、分层 16、删除生成器 4、发现生成及发布 4+1、媒体与 SDK 17。用未修改的 rc.4 生成 3 个发现候选补丁。Flutter 联合 201 通过、3 项原专用夹具跳过。5 个变更 Dart 文件静态分析通过。|

Python、媒体及 Flutter 联合组在 1d871374e5af1eaf5c2ecd052d02a4e7d8cbd99e 执行。上述三组 Node、五组宿主和实际重连在修正时序后的 5d2126e3be096313b80d138f751ddfd72f1d9f0c 重新安装和运行。上轮 rc.2 的 128 项仅作历史记录，未混入本次计数。未追加模型调用、真机或生产验证。

### 移动端兼容边界

在 Linux 隔离目录用 Node 24.22.1 和 npm 11.9.0 按 composition 的 ci 参数复装，省略可选包后 650 个包，完整平台链两遍校验一致。此子集仅供平台预处理，直接运行 Linux web 时因没有 node-addon-require-builtin-linux-x64-gnu 失败。另在相同 Node 下使用含锁定 Linux 可选依赖的 OHOS 终态跑原生桥接 23 项通过。没有将 Linux 绑定加入手机依赖。

rc.2 和 rc.4 的 npm 元数据均要求 Node ^24.22.3 或 >=26.13.1。现有 NodeMobile 24.22.1 触发 EBADENGINE 警告，未修改引擎版本要求，未改上游版本或声称已获官方支持。Linux 结果不能证明 iOS 原生绑定可用。发行前须单列核验 NodeMobile 兼容性与手机原生模块，不可把该警告当作已解除。

## E 的发行前核验

1. GPT 核对远端代码和报告，待主人另行授权。选择同一个完整候选 SHA 用于前端和宿主。检出后检查 git status 和 git rev-parse HEAD，确保所有差异均为可解释的本地构建产物。发行时将 REV 设置为实际批准的 SHA。
2. 从该 SHA 的锁重新安装到空暂存目录。Linux 宿主用公共链，在未裁剪的前缀运行 verify_candidate.py。iOS/OHOS 用平台链并核对 prepare-inputs 的 target report。两侧引擎同为 rc.4，锁一致，分别对照本页对应指纹。保留命令退出码和输出。另核对 overlay 及 bridge 来自同一 SHA。脚本验证本地 checkout 和暂存引擎，不代替对启动服务实际路径或 IPA 的核验。
3. 任一版本、SHA、平台指纹、最终文件摘要、实际入口路径不符，停止发行并保留旧服务。不得在正式目录现场套补丁或退回 rc.2。后续如获授权，沿用公仓 Actions、私仓/NAS、同 SHA 同步流程，切换前保留原引擎、配置及服务入口，切换后只读复核运行进程及能力。此轮没有触发构建、部署或修改生产。
