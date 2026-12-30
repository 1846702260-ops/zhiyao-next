# 私人空间 · 自由小应用（Rich Space App v1）

本扩展保留私人空间V1的现有原生清单/图表/表格能力，但**不再将所有创建请求降级到固定模板**。Chat（同一唯一主聊天）可按主人真实意图生成自包含HTML/CSS/JavaScript，任意设计多页导航、地图SVG、表格、搜索筛选、表单、图表Canvas、计算器/小游戏及其他交互。它仍是同一宿主、同一个SpaceID、多端共享的数据小应用；模型能力改变会影响它创作的源码与设计，而不是应用只能选择几个预制页面。此处不是声称掌握Meta Muse私有实现，也不启用公开分享/跨用户协作。

## 一、主人使用

- 在主Chat说“帮我做一个交互旅行规划小应用，要地图、行程、预算和可勾选记录”，或“在开发看板增加冲刺数据分析页面，保留所有已有记录”。知遥调用真实工具 `zy_space` 的 `app-create`、`app-detail`、`app-publish`、`app-mutate`；返回确切宿主空间引用，而非一段不能使用的HTML。
- Chat真实卡片打开已发布小应用。空间详情也可打开运行，查看实际版本、数据、权限、原生引用、历史回滚和导出。在不支持安全WebView或主人关闭脚本时，可继续通过原生记录界面读/改同一份数据，不盲目执行脚本。
- 小应用源代码与当前主人数据分开。代码成功发布表示宿主真的保存了代码/schema；实际WebView运行结果另报客户端状态。未来更强模型能自由编写更复杂的程序，前提是遵守实际SDK与私有隔离。
- 手动在小应用点击/填写后，只有主人明确开启「允许小应用交互写入」才可提交本空间类型化数据。默认关闭脚本写入，不是每次点击都要重复申请。主人可关脚本/关写入；关脚本立即退回原生记录界面。应用记录不是长期记忆。用户手动原生编辑仍由主人直接决定。
- 工作任务复用既有原生Work：普通授权可一次更新确切空间的记录；若主人在该小应用额外开启「允许指定Work发布小应用代码」且Work空间写入权限开启，主Chat能依据主人明确针对当前真实任务的代码发布要求授予单次 `app-publish` 范围，绑定spaceID、task、prompt、原appRevision。不能把数据授权升级成代码权限，不自动启用该开关；完成后源代码保存与原始数据回读，实际运行另验。
- 日程复用原DSH native schedule经主人授权的真正发生。只更新当前空间的记录；默认不能归档/恢复记录，除非真实原生日程提示明确授权该动作。不能发布代码、自开权限或建立第二调度器；撤权/急停/错误状态真实反映，不改业务数据冒充成功。
- 主人明确关联的动态/点子/目标可在应用内读到其真实当前标题、状态及时间，不复制独立数据库；JS没有任意创建目标、运行Work、访问MemOS或对外通信的接口。复杂任务仍通过知遥主控在真正授权范围办理。

## 二、宿主契约

复用同一 owner zy-life 原子事务状态与V1空间ID/权限。追加 `richSpaceApps` 数据，不另建数据库/Agent/模型/调度服务。空间目录只投射应用摘要（不是任意代码或全文数据）。

- `GET /dsh-go/v1/zy/spaces/:spaceId/app`：固定主人认证，`{v:1,ok:true,space,app:null|{spaceId,appRevision,schemaRevision,dataRevision,sourceHash,source,schema,records,deletedIds,permissions,status,lastUpdate,runtimeStatus,versions}}`。
- `POST /dsh-go/v1/zy/spaces/apps` owner明确原子新建源码、schema、初始数据；原生主Chat也使用同一事务能力。新建过程中校验失败不留下空空间。数据源与版本保存至同一 owner store。
- `POST /dsh-go/v1/zy/spaces/:spaceId/app`：
  - `publish`：`requestId,expectedRevision,expectedAppRevision,source,schema,migrations?,initialRecords?`。首次可初始化，后续不能覆盖记录。原V1空间发布首版要求 expectedAppRevision=0。
  - `mutate`：`operations:[{op:'insert'|'update'|'delete'|'restore',collectionId,recordId?,values?}]`；`interactive:true`用于Native脚本桥，主人手动原生编辑或已核实的Chat/Work/日程操作不是伪造点击；批次原子，真实双版本CAS、幂等。删除为可恢复业务归档。
  - `configure`：仅主人界面明确控制 `permissions:{runScripts?,interactiveWrite?,workPublish?}`，不由应用JS决定。归档停用交互写入/Work代码发布、原日程，不偷偷恢复旧权限。
  - `rollback`：主人选择 `versionRevision`，生成新的递增appRevision；恢复曾发布源码/旧结构但保留现有全部记录（包括隐去字段与更新后的记录）。旧版本若有不可满足的必填字段，拒绝破坏性变更，先迁移数据；不恢复旧授权。
  - `runtime-state`：主人客户端确切代码hash和appRevision的最近运行观测 `ready|failed`，不授予权限、不增加业务数据版本；不把DOM加载等同全功能实测。
- `GET /spaces/:spaceId/export` 继承既有明确主人导出，rich app追加私有备份 `backup:{format,catalog,canonicalRecords,codeVersions}`，包含保存的隐去集合/软删除记录与历史代码，但不含内部请求账本、Work grant、调度许可/凭据。仅主人出口，不暴露给应用JS/模型详情。
- 稳定字段ID和不可变类型，不由代码修改清空数据。新增字段用默认值、nullable或明确迁移；省略字段/集合只隐藏、仍保留记录。欲改类型时创建新字段ID并 `migrations:[{op:'copyField',collectionId,from,to,convert:'identity'|'string'|'number'|'boolean'|'json'}]`，旧值保留，无损转换失败不修改任何记录。保留最近六个旧代码版本，容量技术边界明确；不执行Host-side JS或任意迁移脚本。
- 数据 `schema:{collections:[{id,label,fields:[{id,label,type:'string'|'number'|'boolean'|'date'|'json',required:boolean,default?}]}]}`；可任意组合多个集合、嵌套有界JSON、稳定记录ID。渲染器自由设计界面而非宿主固定页面模板。上限128KiB源码、256KiB canonical records/1000行、24集合、每集合48字段、有限历史及12MiB主人rich数据总量。所有错误有诚实状态；旧版客户端不新造另一份数据。
- 失效连接和跨设备并发绝不静默覆盖；请求ID上报不确定则用相同请求复核，不自动制造新请求。宿主命名域和主人作用域在各主机独立，同一宿主重新登录/重启继续原ID。没有公开分享入口。

## 三、唯一窄 JavaScript SDK

程序在宿主上的源码是**不可信资料**。实际查看时使用独立的原生WebView，受信外层文档+opaque iframe `sandbox="allow-scripts"`，不使用主人Host URL、认证Cookie、令牌、原生命令或文件能力。外层生成分离，child CSP 限定本地嵌入HTML/CSS/JS/data资源，禁止网络、外部frame、表单导航、workers、插件、base、动态eval。拒绝静态活动嵌套frame/object等；动态新realm额外防护。原生iOS/Android per-WebView网络资源拦截和权限/导航锁须成功后才加载生成代码；锁不支持或失败时退回原生记录界面，不退回原Work宽权限dsh-app。实际试图外发的脚本在独立WebKit测试中集体被拦；这不是宣称整个OS隔离命名空间或所有浏览器未来漏洞均已排除。

```js
const snapshot = await Space.getSnapshot();
Space.subscribe(s => render(s));  // actual current snapshot; no credentials
await Space.mutate([{op:"update",collectionId:"items",recordId:"row-1",values:{done:true}}]);
```

快照仅当前应用 `schema,records,deletedIds,appRevision,schemaRevision,dataRevision,canWrite` 与主人明确关联的当前原生引用 `links`（只读）。任意页面/筛选/图表/本地算法由模型编写；**无任意外网、localStorage权威持久、其他space、密钥、命令、文件、模型调用或Goal/Work修改**。公开资料可先由知遥现有授权工具获取，再录入该应用的结构化数据。所有请求源、空间ID、宿主认证、版本和幂等号由受信Flutter握持；JS只提交该空间允许的记录操作，且绑定它实际读取的最新代码/数据版本。编辑授权撤销、旧源/Host切换、错误退出、离屏与重连处理不能扩大范围。原生Work普通dsh-app路径和原有Work能力保持。

## 四、验收边界

仓库测试运行实际固定rc.4原生宿主和真实HTTP/WS、三种独立编写的合成HTML/CSS/JS应用，实际WebKitGTK渲染**与Flutter共用的真实Dart文档生成器**，真实交互点击驱动已授权实际Host记录，实际恶意代码探针及原生支持的网络规则验证。Flutter移动布局、native DshClient真连接分别验证；iOS/Android平台安全锁合约测试与实际WebKitGTK content filter编译测试。没有在Linux冒充Apple SDK编译/真机执行；iOS平台需18.4以上的原生文件选择拦截能力，Android需document-start原生能力，缺失 fail-closed。真实模型创作质量、iPhone/4G/多日生产、实时地图提供商、用户选择跨用户分享仍属另验，不自动接外网或建立账户服务。
