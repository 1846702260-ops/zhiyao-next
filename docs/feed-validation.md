# 知遥动态独立候选验收

基线为 E 的 cand/ec015-browser-b22，提交 4e3bd35e3d6241828e28cb693da13a23ab9fb7dc。分支 codex/muse-feed 继续使用原 zy-life 存储、调度、授权和原生 Work。未发布、未修改正式 Host，也未更改 Chat 或 Work 的默认模型。

## 提醒限频复验

- 后端 138 项通过（包括公开来源联网测试），Flutter 36 项通过，独立 Host 专项本轮跳过，静态分析通过。本轮未新增模型调用。
- 运行 `node --test --test-name-pattern="goal marks" runtime/tests/zy-life.test.mjs`。受控时钟下，06:00 更新仅未读，08:00 更新获得标记。重开存储重放相同请求，暂停再恢复目标，当天额度未重置。后两天分别验证撤销和急停。Flutter 设置测试核对开启并提交每日上限 1。
- 计数以 owner 存储中版本提交时产生的标记为准。现有 dsh/notify 用于会话与定时器，没有可直接承载独立 Feed 事件的远程投递通道。未复用会话 ID 冒充投递，未建第二个队列。

## 追测结果

[七个追加对照样本](feed-article-replay.json) 来自独立临时 owner 存储、仓库生成器与服务、DSH 原生 HTTP 读取器、公开搜索和 Go DeepSeek V4.1 Flash 中档。测试适配器仅执行模型调用和用量记录，本组没有重跑原生 Work 或手机 UI。追加样本共 19 次模型调用，输入 31810、输出 17346 token。首次接入时两次 HTTP 400 未返回 usage，未计入上述用量。未查询账单。

- 用同一条韦布望远镜指令复测。第一次读到无关空间站新闻，第二次拿到标题，最终结果引用了 [NASA 研究文章](https://science.nasa.gov/missions/webb/evidence-stacks-up-nasas-webb-details-some-of-first-stars-to-form/) 正文及 2026-12-18 发布字段，保留最早一批恒星的可能性表述。最终这轮 3 次调用，输入 5364、输出 2025 token。旧数据里的标题命中不作为最终核实依据。
- 读取 [专题页](https://science.nasa.gov/mission/webb/) 两次，正文提取前 HTML 长 539047 和 539048 字符，原始 SHA-256 分别以 ee589f7e、b1fccc30 开头。正文、日期和候选链接指纹相同，均为 a9d3bb450cfd916da27ca3c8728a31a7a0f7885873aebd7ea1e990c066caeaf5。Feed 单文档上限为宿主字节上限与 1 MiB 中的较小值，其他受控读取仍为原上限。升级后老网页指纹可能触发一次重新检查。
- 在同一个隔离存储中依次指定 [任务开始](https://www.nasa.gov/blogs/spacestation/2026/12/27/second-spacewalk-begins-to-replace-failed-pump-module/) 和 [任务完成](https://www.nasa.gov/blogs/spacestation/2026/12/27/spacewalkers-successfully-install-spare-pump-module/) 两份 NASA 原文。修复前长路径被误拦，修复后两个发布时刻为 2026-12-27 12:21:42 UTC 和 18:56:46 UTC。每轮由模型规划并生成，均未执行额外公共搜索。模型沿用同一事件标识，第二轮新增 0、更新 1。存储仅 1 张卡片，版本 2、历史 1 条、更新未读。两轮各 2 次调用，重放同一请求 ID 没有再调用模型。这是同日多公告实测，单 URL 改稿和倒序到达由回归数据覆盖。
- 复验时在隔离 Host 信任目录中包含 https://science.nasa.gov/ 和 https://www.nasa.gov/ 。输入“跟踪韦布望远镜近期科学发现，解释发现的意义，来源以 NASA Science 官网为准，检索可使用英文，检查 https://science.nasa.gov/feed/ 里的相关条目。”同日回放使用同一个空白档案依次输入“我关注国际空间站 12 月 27 日更换泵模块的舱外活动。请仅根据这篇 NASA 博客正文核实这个阶段的行动和状态，给出时间和证据。检查该文章本身（web），无需搜索别处。”每次在末尾附上对应公告网址。外站更新会影响候选次序，测试不要求模型逐字相同。
- 后端 137 项通过，含三篇 NASA 公开原文的联网检查。Flutter 36 项通过，另有需隔离 Host 的专项在本轮跳过。客户端能区分零新增与有更新，实质更新回到第一页，点赞不改变位置。静态分析通过。

## 首轮实测范围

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

- 真实 RSS 加速测试使用首次实读的指纹与已知初始信号，跨北京时间午夜连续 4 个到期轮次，每轮重开持久存储并重复 tick，模型调用和扣减均为 0。仅时钟加速，同一 URL 的同日改稿、防回滚和故障注入使用受控数据。没有真实多日观察，也没有等到外站原文当天发生修订。
- 已核实、关联活跃目标的实质变化在用户开启标记后保存 eventKey 与版本。标记默认关闭，开启后仅在调度窗口内生成（北京时间，默认 08:00 至 23:00，不含结束时间）。每日默认最多 2 个，可在设置中调为 0–24。静默及超限更新保留未读，不集中补发。已读、关闭、限额调零、急停或最后一个关联活跃目标暂停或完成时清除待通知。未向系统推送，未验证 iOS 通知、后台刷新或真机手势。浏览器后备只给受限或空正文卡片提供待确认草稿，未替用户打开浏览器或登录。
- 无需迁移正式数据库。回滚时停用候选的调度并确认在途任务已结束，保留 owner 存储快照，在独立工作树检出 B22。禁止覆盖正式数据或重发已受理的 requestId。未来合并前另行比较 E 的后续修复，保持本候选与打包分支独立。
