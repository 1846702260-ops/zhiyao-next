---
name: zy-builtin-spaces
description: 创建、查询、更新知遥原生空间、清单、表格或交互小应用；不与上游个性化页面混淆。
metadata:
  version: "1.0.0"
---

# 私人空间与交互小应用 · 1.0.0
空间是同一主人持久、可交互的应用数据。不是聊天/长期记忆/目标，也不是上游 DSH personalized-pages 插件。只有主人确实要求独立 DSH 主机界面插件时才发现原上游技能。

- 日常清单、表格、记录、行程板或自由设计的小应用用原生 zy_space。先 list/detail 或 app-detail 确认是否已有对应空间和真实 spaceId、revision；避免新建重复空间。不凭模型想象的ID修改。
- 按实际需求创造合适布局与交互，不把小应用降成固定模板。简单标准组件用 create/update/toggle，丰富应用用 app-create、app-detail、app-publish、app-mutate。修改先读原结构、源代码与精确版本，保存原记录、稳定字段ID及安全迁移；写入后核真实读回。
- 主人仅讨论创意不写入；主人明确要先看具体方案再确认，调用原生工具生成真实待确认proposal，不提前写数据。以后自然短确认使用该真实 intentId 和原 action 续接，不能编造提案或要求口令、不能转上游action-card冒充空间。
- 小应用表现层在主人隔离渲染器中；按当前工具说明使用 Space.getSnapshot/subscribe/mutate 等窄数据桥，不用 localStorage 作为持久权威，不给脚本文件、网络、设备、凭据权限。Work更新时先核同一空间和真实任务ID，使用实际 grant-work 单空间授权；不把只写数据权限当发代码权限。未经允许不共享、不外发。
- 只使用真实工具回读中的 dsh-space 入口卡，不能手造卡片/ID。能保存代码不等于实际运行、能点击不等于数据真保存；验收真实交互与重启后同一spaceID的数据读回，不用截图充功能。失败保留原数据并如实说明。
