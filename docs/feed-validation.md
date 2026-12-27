# 知遥动态独立候选验收

基线为 E 的 cand/ec015-browser-b22，提交 4e3bd35e3d6241828e28cb693da13a23ab9fb7dc。分支 codex/muse-feed 继续使用原 zy-life 存储、调度、授权和原生 Work。未发布、未修改正式 Host，也未更改 Chat 或 Work 的默认模型。

## 实测范围

在 Mint 的随机本地端口运行独立 DSH_HOME。使用 3081 同一 Go DeepSeek V4.1 Flash 路由的中档，测试授权器与回环转发器在隔离环境中限制调用。模型和公共网页实际联网，未向生产服务写入测试状态。MemOS 使用独立临时资料，未接入私人记忆。TLS 客户端使用临时证书及真实 DshConnection 和 ZyLifeApi。

[七轮选样记录](feed-validation.json) 包含中间修复前的失败样本、时间、工具步骤、正文摘录、来源及摘要指纹。sha256 对应受控读取返回的文本，并非整个原始网页。文中 token 数来自模型响应的 usage，包含重复输入和可能命中的缓存。没有查询余额或账单。

|场景|探索秒数|结果|
|---|---:|---|
|Rust 第一次闭环|55.6|原文核实，动态讨论、点子、目标、原生 Work、原 Chat 复核，卡片从第 1 版更新至第 2 版|
|Webb 前两次|36.7 / 37.8|两次空结果，记录抓取失败与无关搜索命中。不能计为有效发现|
|Webb 再查|63.1|NASA RSS 成功，专题页正文仍不可用。ESA 首页一条未核实线索，未取得指定 NASA 原文|
|Python 和 MemOS|63.8|1 条合成记忆命中。向量模型加载失败，关键词召回可用。两条日期不明，后续收紧了标题时效措辞|
|同一档案改变偏好和指令|53.2|对 Python 卡片点踩，改查 Rust。模型用原公告区分 12 月 17 日的 rustup 和 24 日的 Rust 1.101.0，另有一条相关 crates.io 接口变更|
|Rust 空档案重测|53.7|一条已核实和一条背景材料。Work 返回后目标进入 review，关联卡片第 2 版，原 Chat 两次 turn/end 完成。复用同一档案重启后 Flutter 以关联目标定位卡片，提交已读并绑定原会话|

七轮探索合计 21 次模型请求，输入 33255、输出 28494 token。含两次真实 Chat 和 Work 闭环共 45 次，输入 277739、输出 42915 token。两次闭环各 14、16 次请求。这是选样用量，不含早期超时、授权拒绝、单独调试及其他回归。一次独立故障对照达到测试转发器输入保护上限，Work 失败，目标 blocked，动态记录失败，未记为成功。Work 使用独立原生研究额度，探索的每日调用上限不能代表整个 Work 的成本。

来源检查成功 11/14，正文读取成功 13/21，搜索及补查有响应 30/31。产出 8 张，4 张核实，4 张未核实或背景。按每轮至少一张核实卡片计算是 3/7。样本跨多个独立档案，不据此估算生产重复率。请求重放未新增调用、加速 4 轮无重复发卡。没有用户有用性评分，测试点踩不计入评分。第二个闭环运行中每秒采样一次，约 140 秒内 Host 和转发器两个 Node 进程合计 RSS 最高 370 MiB，增量 CPU 约 5.06 秒。未覆盖启动或整机峰值。

## 如何复验

在仓库根使用 Node 24 和已安装补丁的 DSH_PREFIX。MEMOS_DSH_BRIDGE 指向 MemOS 包 dist/adapters/deepseek-harness/bridge.js。以下联网测试读取公开站点，无需模型密钥。

```bash
ZY_FEED_LIVE=1 node --test --test-concurrency=2 runtime/tests/{chat-dispatch,chat-search,chat-relevance,chat-followup,muse-*,zy-life*,bridge-package}.test.mjs
cd app
flutter test --no-pub --concurrency=1 test/home/{home_pages,zy_growth_flow}_test.dart test/zy_life test/companion/{muse_chat_session,muse_control_widget,muse_worklink_widget}_test.dart
```

[真实调用复验函数](../runtime/tests/muse-tasks/feed-replay.mjs) 只供隔离运行器导入。调用者需提供全新随机端口原生 Host 子进程及其内存登录 URL、受控模型路由和受限计数器，不接受 3080 或 3081。work 仅在已有研究授权时显式打开。示例在隔离运行器内执行，退出时由该运行器关闭 Host、转发器并清理临时目录。

```js
const {sessionId} = await replayFeed({
  host, cwd, selection, calls: () => relayCount, work: true,
  text: '查 Rust 官方博客最近一次稳定版的版本、发布日期和迁移风险。'
});
await tlsClient({host, workRoot, repoRoot, sessionId, feed: true});
```

tlsClient 来自 runtime/browser/test-tls.mjs。Flutter 的 feed_host_test 默认跳过，由该运行器单独开启。测试通过动作为真实 Host 的 API 调用，未模拟手机点击。独立记忆样本使用 runtime/tests/muse-tasks/feed-memory.mjs 的 isolatedFeedMemory(dist)，将返回的回环 URL 传给隔离 Host 的 ZY_LIFE_MEMOS_URL，用后调用 close。官方路径由 ZY_LIFE_OFFICIAL_PATHS 显式配置受信 HTTPS 目录，逗号分隔且以斜杠结尾。未配置时不能单靠模型自称官方升级核实。

## 边界及回滚

- 真实 RSS 加速测试使用首次实读的指纹与已知初始信号，跨北京时间午夜连续 4 个到期轮次，每轮重开持久存储并重复 tick，模型调用和扣减均为 0。仅时钟加速，同日改稿、防回滚和故障注入使用受控数据。没有真实多日观察，也没有等到外站原文当天发生修订。
- 已核实、关联活跃目标的实质变化在用户开启标记后保存 eventKey 与版本。已读或关闭会清除待通知。未向系统推送，未验证 iOS 通知、后台刷新或真机手势。浏览器后备只给受限或空正文卡片提供待确认草稿，未替用户打开浏览器或登录。
- 无需迁移正式数据库。回滚时停用候选的调度并确认在途任务已结束，保留 owner 存储快照，在独立工作树检出 B22。禁止覆盖正式数据或重发已受理的 requestId。未来合并前另行比较 E 的后续修复，保持本候选与打包分支独立。
