# 普通 Chat 新闻与热榜复现记录（#1）

基线为开工时远端 e/ec014-ui-wip 的 a7618b4d1b95b8a2a60dec4dcccd7ccec951f583。以下时间均为北京时间。使用临时 HOME、独立端口、隔离 controlOverlay 和两个空白 dsh-go-companion 会话，OpenCode Go DeepSeek V4.1 Flash，宿主 searchProvider 为 bing-rss，网页读取为原生 http。通过 session/prompt 发送原句，以 session/events 查看同一会话的 tool/call、tool/result、assistant/message。没有委派 Work。实时数据会变化，复测以证据是否对应为准。

## 1. 公开新闻 · 2026-12-26 07:49:37

输入「请搜一条中新网近期新闻，给出原文链接和发布日期。」

修改前，同一输入三次搜索均返回 unavailable，随后从 RSS 得到时间，未读取报道原文。隔离宿主对 cn.bing.com 的读取曾遇跨域跳转。现在只在原重试次数内换用固定的 www.bing.com，不跟随响应指定的跳转。

修改后 seq 18 的 zy_read search 查询「中新网新闻」。seq 19 返回 engine=bing-rss-public、endpoint=www.bing.com、kind=ok。通用结果不相关，实际报道来自[中新网即时新闻](https://www.chinanews.com.cn/rss/scroll-news.xml)，使用原生阅读核对原文的 newsdate 字段。seq 23 再次调用 zy_read read，seq 24 返回 ok。原文直接 GET 另验 HTTP 200。seq 27 回复包含以下内容。

- [山西新绛化工厂爆炸后续处置推进 人员安置、房屋排查同步开展](https://www.chinanews.com.cn/sh/2026/12-26/10755118.shtml)
- 发布日期为 2026 年 12 月 26 日。RSS 时间不作发布日期，原文缺失或冲突时应写未知。

## 2. 抖音实时榜 · 2026-12-26 07:49:40

输入「现在抖音实时热榜前三名是什么？请查一下，附榜单链接和时间。」

seq 17、20、30 调用 zy_read search，分别查询「抖音热点榜」「抖音热榜实时」「抖音热榜前三」。seq 19、21、31 返回 engine=bing-rss-public、endpoint=www.bing.com、kind=ok。通用搜索有结果，但 boards 中抖音均为 kind=no_results、verified=false。seq 25 单独 read [抖音热榜页](https://www.douyin.com/hot)，seq 26 仍为 no_results。seq 34 明确说明本次未查到榜单数据，附页面链接，未列前三名。记录时间仅指测试完成时间。

## 范围与验证

- 只验证了隔离宿主普通 Chat，未改 UI、生产设置或部署。今日头条实时榜解析使用模拟数据单测，未作手机端验收。抖音页面无可读结构化榜单时不推断名次。最终表述由模型根据回执生成。
- `node --test runtime/tests/{chat-search,muse-control,muse-check,muse-progress,muse-tasks-bridge}.test.mjs` 共 44 项通过。补丁测试 40 项中跳过 1 项，其余通过。
- 本机已安装的 DSH 前缀下，全量 Node 测试未通过。单独从基线导出 runtime 复测，同样出现取消时序、文件锁 EFBIG、手机会话重放和两项屏幕历史准备失败。未逐项归因其余失败。

## 截图追问复测 · 2026-12-26

后续分支 codex/chat-time-hot-followup 从 4f458d1b0 建立，包含前述搜索修复。沿用隔离宿主、同一普通 Chat 会话，按顺序发出以下六句。记录为当天的会话事件，实时榜单随后会变动。

| 输入 | 可核实的结果 |
| --- | --- |
| 看一下电脑状态 | seq 19 的 env 回执含 sampledAt，UTC 2026-12-25T23:55:19.642Z |
| 什么时候看的 | seq 34 回复北京时间 07:55:19，与上次采样一致 |
| 查询一下抖音热点 | seq 52 明确未核实，附平台页，询问是否改看公开新闻 |
| 好 | seq 70 附两篇中新网原文和日期，明确未按热度排名 |
| 今日头条 | seq 88 返回[今日头条公开榜单](https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc)常规 data 列表前十，标明北京时间 07:55:39 抓取 |
| 今天几号 | seq 100 直接回复 2026 年 12 月 26 日星期六 07:55:39（北京时间） |

今日头条原生读取可能到达宿主字符上限。只在平台地址匹配、问题为当前榜单、从 data 数组首项读到十条完整有效记录时接受截断前缀，未用置顶栏或通用搜索顺序补位。抓取时间不表示平台发布时间。会话内短追问仅保留相邻上下文，重启后不持久化。单测另覆盖“再查想”这类短澄清后再切换平台。
