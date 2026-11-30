# 图床产品体验、客户端接入与帮助体系改进计划

- 状态：已完成，28/28 项实施与验收完成，待合并到 `test`
- 基线：`test@5399aced1`
- 审查工作树：`E:\projects\cloudflare\inkstone-imgbed-product-review`
- 审查分支：`fix/imgbed-product-experience`
- 目标：让图床不仅能“上传成功”，还能被普通用户看懂、配置、排错和长期可靠使用；让 PicGo、ShareX、Obsidian 与自定义客户端按真实契约工作。
- 本文件实时记录任务状态、提交与验证证据；未完成项不得标记为通过。

## 1. 范围与原则

### 本轮范围

1. 图床全部页面的视觉、布局、响应式、交互、空态、错误态、焦点和可访问性。
2. 上传、文件库、相册、回收站、客户、设置、公开画廊、文件/相册分享、访客上传、WebDAV、统计和备份。
3. PicGo/PicList、ShareX、Obsidian 图床插件、自定义 API 客户端的真实接入契约。
4. 为上述每个功能提供可搜索、可深链、中英双语的详细帮助页。

### 设计原则

- 先修“不能用”和“会泄露/丢失”的问题，再修视觉节奏，最后做拓展功能。
- 帮助页是产品功能的一部分，不放在口头提示、Toast 或用户需要自己搜索的外部页面里。
- 复用项目现有 `Field`、`SettingRow`、`Button`、`DatePicker`、`Modal`、`Drawer`、`Empty`、`MarkdownBody` 和设计令牌。
- 不为每个客户端复制一套服务端逻辑；优先提供标准上传契约和明确的兼容 profile。
- 任何“支持某插件”的结论必须来自真实导入/上传验证，不能只靠本地配置对象测试。

### 客户端调研方法

- 以客户端官方文档、官方源码和固定版本 tag 为契约证据；博客只用于发现线索，不作为字段依据。
- 每个结论记录核对日期、版本/commit、配置入口、请求字段、响应解析、鉴权、批量/删除和跨源限制。
- 区分“协议上可配置”“配置导出可用”“需要兼容端点”“已真机验证”四件事，不合并宣传。
- 长期未维护、仅闭源无法核对契约或平台不匹配的客户端列入“暂不支持/待验证”，不假装覆盖。

### 明确不做

- 不实现 PicGo、ShareX 或 Obsidian 插件本身，只提供 Inkstone 侧配置、兼容接口和帮助。
- 不承诺兼容所有 Obsidian 图床插件；首批只覆盖 PicGo 桥接和契约明确的 Custom Image Auto Uploader。
- 不把访客上传扩成匿名管理系统；访客只能上传，领取、过期和配额另行设计。
- 不为了“功能多”引入复杂插件运行时或外部文档服务。

## 2. 已核验证据

以下问题均已在 `5399aced1` 上通过源码、测试或有头 Chrome 复核。浏览器为 Chrome 158，非无头模式；桌面视口 1427×907，窄窗实测 501×707。

| 编号 | 结论 | 证据 | 级别 |
|---|---|---|---|
| E-01 | 没有通用帮助中心、`/help` 路由或帮助搜索；图床入口只有设置提示和配置导出 | `src/client/App.tsx:176,274-285`；`src/client/features/imgbed/ImgbedApp.tsx:118-126`；全仓无 help/docs 路由 | P1 |
| E-02 | ShareX 导出使用不存在的 `ResponsePath`，官方 SXCU 使用 `URL: "{json:...}"` | `src/client/features/imgbed/client-config.ts:13-24`；ShareX 官方 Custom Uploader 文档 | P0 |
| E-03 | PicGo 导出是自定义字段草稿；官方 web-uploader 读取 `url/paramName/jsonPath/customHeader/customBody`，不是 `uploadUrl/formField/responsePath` | `client-config.ts:1-10`；picgo-plugin-web-uploader 源码 | P0 |
| E-04 | 现有客户端配置测试只断言自己的字段，2/2 通过，但没有验证任何真实客户端 schema | `tests/imgbed-client-config.test.ts:5-23`；本轮该测试仍 2/2 通过 | P0 |
| E-05 | 默认上传返回相对 `src`；`returnFormat=full` 才返回绝对 URL，导出模板未使用 | 真实 Bearer Token 上传：默认 `src` 非绝对 URL；加 `returnFormat=full` 后为绝对 URL | P0 |
| E-06 | Obsidian Image Auto Upload 的 PicGo remote 模式发送重复 `list` 文件字段并期望 `{success,result}`；当前接口只读单个 `file` 且返回数组 | `src/worker/imgbed/upload-routes.ts:70-77`；obsidian-image-auto-upload-plugin 源码 | P1 |
| E-07 | Obsidian Custom Image Auto Uploader 发送 `imagefile`，期望 `status/message/data.imageUrl`；当前接口不兼容 | 同一上传路由；obsidian-custom-image-auto-uploader 源码 | P1 |
| E-08 | 上传 OPTIONS 允许方法和 `authorization`，但没有 `Access-Control-Allow-Origin`；浏览器 fetch 型跨源插件无法读取响应 | 本轮 `OPTIONS /api/imgbed/upload` 实测返回 204、Allow-Headers，但无 ACAO | P1 |
| E-09 | 分片任一分片失败会 DELETE 服务端会话并删除本地续传记录，所谓“续传”在断网/刷新后不可恢复 | `src/client/features/imgbed/api.ts:269-289` | P0 |
| E-10 | Token/member 的 list/delete 等操作没有按 `userId`/资源所有权过滤，scope 只限制动作类型 | `src/worker/imgbed/auth.ts:17-39`；`manage.ts:130-134`；`store.ts:418-491` | P0 |
| E-11 | 「其他」页三个 Switch 实际同为桌面 34×20、移动 44×24；问题不是 Switch 高度，而是 Field 分组、跨列和间距节奏 | `settings/forms.tsx:163-171`；浏览器实测三个开关 y=149/149/343、高度均 20 | P1 |
| E-12 | 「状态」页日期触发按钮高 33px，刷新按钮高 28px；首个备份链接高 32px，相邻按钮高 28px | `SettingsPage.tsx:144-147,163-166`；浏览器实测 | P1 |
| E-13 | 状态请求失败后重试成功，旧错误仍保留；渠道失败只 Toast，面板永久 Loading 且无重试 | `SettingsPage.tsx:115-123,249-269`；浏览器故障注入复现 | P1 |
| E-14 | 相册编辑器使用 `autoFocus`，但 Modal 焦点钩子只认 `data-autofocus`，真实打开后焦点在关闭按钮 | `albums/AlbumsPage.tsx:193-199`；`components/overlay.tsx:185-191`；浏览器实测 | P1 |
| E-15 | 公开画廊把内部文件 id 当 `name` 返回，访客看到生成名而非原始文件名 | `src/worker/imgbed/public-routes.ts:199-210`；公开画廊浏览器截图 | P1 |
| E-16 | 有效分享链接只在创建时显示；重开分享面板只有状态，无法复制原链接 | `library/ShareDialog.tsx:37-52,140-153`；`worker/imgbed/shares.ts:51-79`；浏览器创建后重开复现 | P1 |
| E-17 | 访客上传只有 `enabled/folder`，没有领取凭证、过期、独立配额或撤销；仅靠 IP 限流 | `src/shared/imgbed/settings.ts:44-47`；`worker/imgbed/auth.ts:50-61` | P2 |
| E-18 | 客户表没有可访问名称；501px 下操作列需要横向滚动才能看到 | `customers/CustomersPage.tsx`；浏览器实测表格 scrollWidth 520、容器 428 | P2 |
| E-19 | 上传页、设置页、公开页宽度上限分别为 5xl、无上限、6xl，页面边界节奏不一致 | `UploadPage.tsx:297`；`SettingsPage.tsx:37`；`PublicApp.tsx:251` | P2 |
| E-20 | 公开画廊 501px 无横向溢出；混合文件卡片同一行实测等高；详情弹层 Escape 后焦点能回到真实鼠标打开的卡片 | 本轮有头 Chrome 实测，未发现这些方面需要修 | 通过 |

### 对用户截图症状的更正

用户指出“基础高度不一致”是真实观感，但不能归因为 Switch 组件尺寸：三个 Switch 的实测尺寸完全一致。根因是：

1. 日期、刷新、导出链接和按钮混用了 33/32/28px 三种高度。
2. 公开画廊/随机图用 `Field + 纵向堆叠`，WebDAV 开关又独占两列，分组方式不一致。
3. 图表卡片与备份操作区没有明确分隔，操作区尺寸也不统一。

因此计划修“控件尺寸契约 + 分组结构 + 操作区”，不做无证据的 Switch 高度补丁。

## 3. 优先级与实施顺序

### P0：正确性、安全与真实客户端可用

1. **C-01 修复 ShareX/PicGo/PicList/uPic 导出契约**
2. **C-02 修复分片续传**
3. **C-03 隔离 Token/成员资源范围**
4. **C-04 建立客户端契约回归**

### P1：帮助体系、核心体验与可靠性

1. **H-01 图床帮助中心基础壳**
2. **H-02 首批高价值帮助页**
3. **C-05 建立客户端兼容 profile 注册表**
4. **C-06 Typora/MWeb/VS Code 桥接与配置**
5. **U-01 统一控件几何与页面结构**
6. **U-02 修复加载/错误/重试状态**
7. **U-03 修复焦点、目录建议和移动抽屉**
8. **F-01 分享链接恢复与轮换**
9. **F-02 公开画廊文件名与隐私选项**
10. **X-01 文件状态聚合模型**
11. **X-02 彩色标签胶囊与标签管理**
12. **X-03 卡片快捷操作与状态指示**
13. **X-04 完整右键菜单**
14. **X-05 详情面板工作台**
15. **X-09 快捷键与操作反馈**
16. **O-01 Obsidian 兼容 profile 与 CORS**

### P2：拓展与精细化

1. **U-04 图表、客户表与移动数据视图**
2. **X-06 显式公开画廊发布开关**
3. **X-07 批量操作与智能筛选**
4. **X-08 公开画廊访客体验**
5. **F-03 相册封面、排序与公开展示**
6. **F-04 访客上传生命周期**
7. **D-01 客户端联调面板与 API 示例**
8. **Q-01 全矩阵浏览器与离线验收**

## 4. 详细任务账本

### C-01 修复 ShareX/PicGo/PicList/uPic 导出契约

**状态**：已完成，提交 `c34f55a9b`；5 个契约测试、类型、i18n、ESLint 通过，有头 Chrome 验证 PicGo 提示与下载文件内容。

**优先级**：P0  
**依赖**：无  
**帮助页**：`/imgbed/help/picgo-piclist`、`/imgbed/help/sharex`

**改动范围**

- `src/client/features/imgbed/client-config.ts`
- `src/client/features/imgbed/settings/SettingsPage.tsx`
- `tests/imgbed-client-config.test.ts`
- 新增官方契约 fixture 与真实导入说明

**实施要求**

- ShareX 输出合法 `.sxcu`：`RequestURL`、`Headers`、`Body`、`FileFormName`、`URL`、`ThumbnailURL`、`ErrorMessage`；URL 使用 `{json:[0].src}` 或等价 JsonPath。
- PicGo 输出 web-uploader 可直接填入/导入的配置：`url`、`paramName`、`jsonPath`、`customHeader`、`customBody`；若不能直接导入，UI 必须明确“复制以下字段到 PicGo 自定义 Web 图床”，不能继续写“兼容配置”。
- PicList HTTP 使用内置 advancedplist：`endpoint/method/formDataKey/headers/body/resDataPath/customPrefix/webPath`；设 `method=POST`、`formDataKey=file`、Bearer Header、`resDataPath=0.url`。PicList WebDAV 使用 `host/sslEnabled/username/password/path/authType/customUrl/webpath`；必须把写入地址 `/imgbed/dav` 与公开地址 `/imgbed/file` 分开。
- uPic 提供自定义图床配置：API 地址、POST、文件字段 `file`、Authorization 请求头、URL 路径 `[0,"url"]`；使用 `returnFormat=full` 时域名为空。
- PicGo 的 web-uploader 插件最近发布仍为 2019 年，帮助页注明维护风险；若该插件停止工作，提供官方 Inkstone PicGo 插件作为替代，不长期依赖无维护插件。
- 所有上传 URL 默认带 `returnFormat=full`，避免客户端拿到相对路径。
- 增加“测试上传”动作：使用当前 Token 上传一个小样本并显示解析后的最终 URL；Token 不写入导出历史或日志。
- 导出文件名、MIME 类型和下载动作继续使用项目现有组件。

**验收**

- ShareX 官方 schema  fixture 断言通过；Windows 本机真实导入 `.sxcu` 后截图上传成功并得到绝对 URL。
- PicGo/PicList 安装 web-uploader 或使用 PicList advancedplist 后按帮助页配置，真实上传一张图片并复制 Markdown 链接成功；PicList WebDAV 上传后返回 `/imgbed/file/<id>`，不是需要登录的 `/imgbed/dav/<id>`；uPic 使用 `[0,"url"]` 解析成功。
- 无 Token、无权限、渠道不可用、413/415/429 都在客户端显示可理解错误。
- 旧的自指字段测试删除，替换为官方契约测试，避免“2/2 绿但客户端不能用”。

### C-02 修复分片续传

**状态**：已完成，提交 `a43584a0d`；6 个续传契约测试通过。最终生产预览中用 18 MiB 文件注入真实 `ReadableStream` 网络失败：首片 200、失败片未计入、status 保留 `[0]`、重试 200、complete 200 并返回文件 URL。

**优先级**：P0  
**依赖**：C-04 的错误分类  
**帮助页**：`/imgbed/help/web-upload`、`/imgbed/help/custom-api`

**根因**

`api.ts` 在 `complete` 前任何失败都会取消会话并删除本地记录，网络抖动后无法继续。

**实施要求**

- 区分“用户主动取消”和“网络/服务端暂时失败”：只有主动取消才 DELETE 会话。
- 暂时失败保留会话与本地记录，显示“可续传”状态、已完成分片和重试按钮。
- 页面刷新后从 `localStorage` 恢复会话，调用 status 接口跳过已完成分片。
- 会话过期、文件/选项不匹配、权限不足时给出明确错误和清理动作。
- complete 阶段失败不重复上传已完成分片；服务端原子认领保持不变。

**验收**

- 注入第 2 分片网络失败：会话仍存在，前 2 片不重传，重试后完整成功。
- 刷新页面后续传成功；主动取消才删除会话。
- 过期会话、文件变化、Token 撤销均有明确错误，不静默重新开始。

### C-03 隔离 Token/成员资源范围

**状态**：已完成，提交 `85f5d3814`；9 个授权/设置回归测试通过，有头 Chrome 确认 owner 可访问渠道与设置，跨 owner 行为由契约测试锁定。

**优先级**：P0  
**依赖**：需要先确认产品多用户模型；推荐实现 owner 隔离  
**帮助页**：`/imgbed/help/tokens-security`

**实施要求**

- `list/delete/flags/move/tags/share/albums/trash` 等查询和变更都带 actor owner 条件。
- Token 的 `manage` scope 不能跨 owner 管理其他用户 Token、渠道或统计。
- 成员只能列出和操作自己的文件；owner 保留全库管理。
- 如果产品实际上只允许单 owner，则在 UI 和 API 明确禁止成员使用图床 Token，而不是留下“看似隔离”的 scope。
- 增加跨用户 404/403 测试，避免通过 id 枚举泄露文件存在性。

**验收**

- 两个用户 + 两个 Token 的矩阵测试：list、delete、move、share、album、trash、stats 均不能跨 owner。
- Token 撤销后立即失效；管理 Token 不能提升为其他 owner。
- 帮助页明确 scope 是动作权限，不是跨用户共享权限。

### C-05 建立客户端兼容 profile 注册表

**状态**：已完成，提交 `add8b4147`；3 个适配器测试通过，有头 Chrome 验证 Obsidian 单文件与批量 profile 均返回绝对 URL。

**优先级**：P1  
**依赖**：C-03  
**帮助页**：`/imgbed/help/client-compatibility`

**目标**

“全面支持”不能等于每个客户端写一套上传代码。标准上传契约保持不变，客户端差异集中在可测试的兼容 profile。

**注册表字段**

- `id`、显示名称、官方来源、维护状态。
- 请求路径、multipart 字段别名、是否支持重复 `list` 批量字段。
- 鉴权方式、响应模板、URL 格式、错误模板。
- CORS 来源白名单、是否支持删除/重命名/目录操作。
- 帮助页 slug、契约 fixture、真实客户端验收记录。

**最小落点**

- `src/shared/imgbed/client-profiles.ts`：profile id、请求字段、响应模板、CORS 与能力声明。
- `src/worker/imgbed/client-profiles.ts`：服务端适配器，负责字段别名、批量拆合、响应塑形和错误映射。
- `src/worker/imgbed/upload-routes.ts`：只增加 profile 分派，不把客户端差异塞进存储逻辑。
- `src/client/features/imgbed/client-config.ts`：从同一 registry 生成配置和帮助入口，避免 UI 再维护一份客户端名单。
- `tests/imgbed-client-profiles.test.ts`：每个 profile 的请求/响应/错误 fixture。

**已确认的最小契约样本**

| 契约 | 请求 | 响应/配置要求 | 当前状态 |
|---|---|---|---|
| Inkstone 标准 | `file` | `[{src,url,id,...}]` | 可用 |
| ShareX | `file` | SXCU `URL: "{json:[0].src}"` | 导出字段错误 |
| PicGo web-uploader | `file` | `url/paramName/jsonPath/customHeader/customBody`，`jsonPath=0.src` | 导出字段不匹配 |
| Obsidian Custom Image Auto Uploader | `imagefile` | `{status,message,data:{imageUrl}}` | 不兼容 |
| Obsidian Image Auto Upload remote | 重复 `list` | `{success,result}` | 不兼容 |

**现有能力底座**

| 能力 | 端点/协议 | scope | 客户端用途 |
|---|---|---|---|
| 单文件上传 | `POST /api/imgbed/upload` | `upload` | 所有 HTTP 客户端 |
| 分片上传 | `/api/imgbed/uploads/init`、`/uploads/:id`、`/uploads/:id/parts/:n`、`/uploads/:id/complete` | `upload` | 大文件与续传 |
| 列表/详情 | `GET /api/imgbed/manage/list`、`GET /api/imgbed/manage/files` | `list` | 相册同步、远端管理 |
| 重命名/移动 | `POST /api/imgbed/manage/files/rename`、`POST /api/imgbed/manage/files/move` | `delete` | 笔记附件整理 |
| 软删除/恢复 | `POST /api/imgbed/manage/files/delete`、`POST /api/imgbed/manage/trash/restore` | `delete` | 删除策略 |
| 标签/批量 | `/api/imgbed/manage/tags*`、`/api/imgbed/manage/files/*` | `list`/`upload` | 高级管理 |
| WebDAV | `/imgbed/dav/*` | Basic Auth | 通用文件客户端 |

**兼容分层**

- **L0 文档可配置**：客户端已有通用 WebDAV/custom HTTP，只需正确配置和帮助。
- **L1 配置导出**：Inkstone 生成客户端原生配置，真实导入可用。
- **L2 兼容 profile**：服务端适配字段、响应、批量或删除契约。
- **L3 真机验证**：在对应客户端完成导入/截图/粘贴/上传/复制链接。只有 L3 才能标“已支持”。

**实施要求**

- 标准 `POST /api/imgbed/upload` 继续接收 `file` 并返回数组，不破坏现有客户端。
- 独立 profile 端点或显式 `profile` 参数处理 `imagefile`、重复 `list`、`{success,result}`、`{status,message,data.imageUrl}` 等响应。
- 批量上传逐文件返回结果；部分失败不谎报全部成功，不重复上传已成功文件。
- 删除端点必须经过 owner 隔离和 delete scope，不能为了插件兼容开放全库删除。
- CORS 按 profile/配置来源白名单放行，预检和实际响应一致。
- UI 显示每个客户端的真实支持等级、前置条件和帮助入口，不把“理论可配置”写成“已支持”。
- 上游 S3 渠道只是存储后端，不是面向客户端的 S3 图床 API；不得把“支持 S3 存储”宣传成“支持 S3 客户端”。
- WebDAV 当前使用全局 Basic 凭据并归属 owner，不能冒充 Bearer Token 的 per-user 隔离；帮助页必须写明这一边界。

**验收**

- 每个注册 profile 都有请求/响应 fixture、错误 fixture 和至少一个真实客户端验收记录。
- 标准上传、ShareX、PicGo、Obsidian profile 并行工作，互不修改响应契约。
- 所有 profile 响应继续脱敏，不返回 objectKey、凭据、上传 IP 或内部渠道配置。
- 帮助页从常量读取限制：单请求 50 MB、总文件上限 5120 MB、默认分片阈值 20 MB、默认分片 16 MB、会话 24 小时；渠道另有更严格上限时以渠道为准。
- 未完成真机验证的客户端显示“待验证”，不能进入已支持列表。

### C-06 Typora/MWeb/VS Code 桥接与配置

**状态**：已完成，MWeb 配置提交 `0b78bd50c`，Typora/VS Code 桥接帮助随 `45f7cbfc3` 提交；6 个客户端配置测试与浏览器导出入口验证通过。

**优先级**：P1  
**依赖**：C-01、C-05  
**帮助页**：`/imgbed/help/typora-mweb-vscode`

**实施要求**

- MWeb 提供原生自定义图床配置：API 地址、`POST File Name=file`、Authorization Header、JSON 路径 `0/url`、URL 前缀；配合 `returnFormat=full` 避免相对路径。
- Typora 不宣传原生 WebDAV/S3 支持；提供 PicGo/PicList 本地服务桥接和 Custom Command 脚本两条路径，脚本从 stdout 最后 N 行读取 URL。
- VS Code 优先通过 `vs-picgo`/`vs-piclist` 或 PicList 桥接；不把 Inkstone REST 冒充 S3 endpoint。
- 帮助页明确桥接工具需在本机运行、Token 只保存在客户端、删除行为取决于桥接层。

**验收**

- MWeb 真实配置后上传文档图片并插入绝对 URL。
- Typora 用 PicList 或自定义脚本完成单图与“上传全部本地图片”。
- VS Code 扩展至少完成一个真实上传；未安装的客户端标“待验证”。

### C-04 建立客户端契约回归

**状态**：已完成，提交 `6137180b0`；3 个跨客户端契约测试通过，叠加 C-01/C-02/C-03/C-05 专项测试覆盖官方字段、续传与鉴权。

**优先级**：P0  
**依赖**：无  
**帮助页**：`/imgbed/help/troubleshooting`

**实施要求**

- 把 ShareX、PicGo web-uploader、Obsidian 两种 profile 的请求/响应 fixture 纳入测试。
- fixture 记录官方来源 URL、核对日期和最小字段，不复制第三方大段实现。
- 增加“契约测试 + 本机真实客户端手动验收”两层证据，禁止用自指对象测试代替。
- 错误响应统一记录 HTTP status、code、message、retryAfter，帮助页与代码使用同一错误码表。

### H-01 图床帮助中心基础壳

**状态**：已完成，提交 `26f098e37`；27 个帮助中心测试通过，有头 Chrome 验证公开首页、ShareX 搜索深链与无溢出布局。

**优先级**：P1  
**依赖**：无  
**帮助页**：`/imgbed/help`

**最小架构**

- 新建 `/imgbed/help/:slug`，使用一个 topics registry：slug、标题、摘要、关键词、正文、相关主题、入口位置。
- 复用 `MarkdownBody` 渲染双语正文；标签继续走 i18n `MessageKey`。
- 同一 registry 提供中英本地搜索，搜索词写入 `?q=`，结果使用普通 `<a>` 深链。
- 公开帮助页不包含账号数据，加入 `App.tsx` 的 `imgbedPublic` 判断，匿名也能看。
- 若要“未访问过的帮助深链离线可开”，将 HelpApp 加入 `CORE_LAZY_MODULES` 并加离线测试；否则明确只缓存已访问页面。
- `/imgbed/*` 已配置 worker-first，不新增部署路由。

**统一帮助页模板**

每个主题必须包含：

1. 适用功能与前置条件。
2. 分步操作步骤和每一步预期结果。
3. 配置示例（脱敏 Token、URL、目录、渠道）。
4. 限制、安全影响和常见误区。
5. 错误码/症状 → 原因 → 处理办法表。
6. 相关主题与返回设置入口。
7. 中英内容齐全性和链接有效性测试。

**验收**

- 从公开画廊、Token、导出配置、WebDAV、访客上传等入口都能一键到对应主题。
- 搜索“ShareX”“Obsidian”“公开画廊”“Token”均能命中正确页面。
- 刷新深链不 404；360px 无横向溢出；离线策略有明确测试。

### H-02 首批高价值帮助页

**状态**：已完成，提交 `45f7cbfc3`，i18n 目录迁移 `4aa76591e`；26 个中英主题、61 个帮助测试通过，有头 Chrome 验证完整目录与 Typora 搜索。

**优先级**：P1  
**依赖**：H-01  
**帮助页**：见第 6 节矩阵

首批必须完成：

- 快速开始
- 文件库卡片与右键菜单
- 彩色标签
- 批量操作与智能筛选
- 快捷键
- 公开画廊
- 网页上传与续传
- PicGo/PicList
- ShareX
- API Token 与安全
- 自定义 API
- 客户端兼容矩阵
- Obsidian
- 故障排查

每页由真实黄金路径反推编写，不写“请自行配置”式占位文档。`README.md` 与 `README_ZH.md` 增加图床能力摘要和帮助中心入口，避免产品已有功能但项目首页完全不可发现。

### U-01 统一控件几何与页面结构

**状态**：已完成，提交 `e5a091322`；16 个相关 UI 测试通过，有头 Chrome 验证状态页操作区与设置布局。

**优先级**：P1  
**依赖**：无  
**帮助页**：所有设置页加入“此设置的作用”上下文链接

**实施要求**

- 定义并复用控件高度契约：紧凑操作 28px、桌面标准操作 32px、移动/主操作 36–44px，全部对齐现有 Button/Input 尺寸令牌；同组控件必须同高。
- 状态页 DatePicker 与刷新按钮对齐；备份链接改用 `buttonClass` 或 Button，不保留裸 `<a>` 尺寸。
- 「其他」页公开画廊、随机图、WebDAV 使用一致的分组结构；Switch 保持现有 20/24px 尺寸，不给个案补高度。
- 设置、上传、文件库、公开页使用统一内容宽度和页面标题节奏；宽屏建议 `max-w-6xl mx-auto`，上传页是否需要更窄由截图对比决定。
- 图表卡片与操作区增加明确 `border-t`/`pt-*` 分隔。

**验收**

- 1427px 与 501px 下，同组控件顶/底边一致；截图不再出现 33/32/28px 混排。
- 中英文长标签下不换行挤压开关；360px 无横向溢出。

### U-02 修复加载/错误/重试状态

**状态**：已完成，提交 `e5a091322`；浏览器故障注入验证 stats 重试清错、channels 失败可重试、上传配置失败禁用操作。

**优先级**：P1  
**依赖**：无  
**帮助页**：`/imgbed/help/troubleshooting`

**实施要求**

- `StatusTab.load` 开始请求时清旧错误；刷新时保留旧数据并显示 loading，失败时显示可重试错误。
- `ChannelsPanel` 增加独立 error/retry；失败不得永久 Loading。
- 上传配置失败时禁用依赖配置的上传动作，并提供重试，不展示可操作的默认渠道。
- 侧栏请求失败区分“加载失败”和“真的为 0”，不能静默变成零数据。
- 所有重试按钮使用现有 `Empty + Button loading`，错误保留上下文。

**验收**

- 分别阻断 stats、channels、upload config、sidebar、public list：均有明确状态和恢复路径。
- stats 首次失败→重试成功后错误消失；channels 失败后可在当前页面重试。

### U-03 修复焦点、目录建议和移动抽屉

**状态**：已完成，提交 `e5a091322`；有头 Chrome 验证相册编辑器初始焦点与 Escape 归还，目录建议退出 Tab 顺序。

**优先级**：P1  
**依赖**：无  
**帮助页**：`/imgbed/help/web-upload`

**实施要求**

- 相册编辑器输入框使用 Modal 支持的 `data-autofocus`，打开后焦点进入名称输入框。
- 目录建议选项按钮 `tabIndex={-1}`，键盘留在 combobox，用 Arrow/Enter 操作；点击选项不失焦。
- 移动筛选抽屉优先复用现有 `Drawer`；若保留自定义实现，必须补齐焦点栈、Escape、safe-area 和焦点归还测试。
- 所有弹层关闭后焦点回到真实触发控件。

**验收**

- 真实鼠标打开相册编辑，初始焦点是名称框；Escape 后回到“新建相册”。
- 目录建议 Tab 不进入选项，ArrowDown/Enter 可选择，Escape 关闭并保留输入焦点。
- 501px 筛选抽屉不溢出、可关闭、焦点不逃逸。

### U-04 图表、客户表与移动数据视图

**状态**：已完成，提交 `7325c7716`；6 个 UI 测试通过，有头 Chrome 验证 501px 客户卡片与趋势数据表。

**优先级**：P2  
**依赖**：U-01  
**帮助页**：`/imgbed/help/stats`、`/imgbed/help/security`

**实施要求**

- 趋势图提供可读数值表/列表，不只依赖 9px 标签和原生 `title`；零值柱有明确空态。
- 分类环图复用项目统一色板，超过色板数量时用分组/“其他”，不循环制造同色类别。
- 客户表加 `sr-only` caption/可访问名称；移动端优先卡片或固定操作列，不能只靠横向滚动发现操作。
- 文件卡片保留当前等高表现，补长文件名、长标签、长渠道名的回归截图。

### F-01 分享链接恢复与轮换

**状态**：已完成，提交 `27a34c3b8`；11 个分享/轮换测试通过，有头 Chrome 验证文件旧链接 404/新链接 200，相册轮换后展示新链接。

**优先级**：P1  
**依赖**：无  
**帮助页**：`/imgbed/help/file-share`、`/imgbed/help/albums`

**实施要求**

- 继续只保存 token hash，不存储明文。
- 提供“轮换链接”：作废旧 token、生成新 token、只展示一次新链接，并明确旧链接立即失效。
- 有效分享列表显示创建时间、密码、过期、状态和轮换/撤销动作。
- 丢失原链接时明确提示只能轮换，不能找回。

**验收**

- 创建→关闭→重开：看不到明文旧链接；点击轮换后新链接可复制，旧链接 404。
- 密码、过期、撤销现有行为不回归。

### F-02 公开画廊文件名与隐私选项

**状态**：已完成，提交 `a2a3886a2`（设置 UI 随 `e5a091322`/`0b78bd50c` 提交）；10 个公开画廊/设置测试通过，有头 Chrome 验证显示 `customer.png` 而 URL 仍使用稳定 id。

**优先级**：P1  
**依赖**：无  
**帮助页**：`/imgbed/help/public-gallery`

**实施要求**

- 公开列表返回 sanitized 原始文件名用于展示，同时保留稳定文件 id 用于 URL。
- 增加设置：公开画廊显示原文件名/仅显示 id；推荐默认显示脱敏原文件名，敏感目录可关闭。
- 说明目录白名单只约束画廊浏览，不保护 `/imgbed/file/*` 直链；直链仍受访问状态、域名和白名单规则控制。
- 公开页增加“如何使用公开画廊”的帮助入口和目录规则提示。

**验收**

- 匿名访客看到可读文件名，URL 仍使用稳定 id；关闭选项后不暴露原文件名。
- 帮助页与实际白名单/直链行为一致。

### F-03 相册封面、排序与公开展示

**状态**：已完成，提交 `5a0a8eb00`；相册/访客/分享/迁移 41 个定向测试与增量类型检查通过。有头 Chrome 158 在 501×707 实测双文件下移、服务端顺序回读、封面切换、无横向溢出；历史迁移 495/496 列形状由测试锁定。

**优先级**：P2  
**依赖**：F-01、F-02  
**帮助页**：`/imgbed/help/albums`

**实施要求**

- 支持选择封面、文件排序和相册内搜索。
- 公开相册显示封面、文件数和更新时间；无封面时使用现有 Empty/占位组件。
- 排序规则在帮助页写清，移动端操作可达。

### F-04 访客上传生命周期

**状态**：已完成，提交 `5a0a8eb00`；凭证哈希、HttpOnly 签名会话、固定目录、配额预留、过期/撤销与备份回归通过。独立无登录有头 Chrome 实测创建、兑换、URL 清除、文件输入上传、用量 115 B 与撤销后 401；i18n、Hooks、注释、a11y 门禁通过。

**优先级**：P2  
**依赖**：C-03、U-02  
**帮助页**：`/imgbed/help/guest-upload`

**实施要求**

- 访客领取凭证或一次性邀请码，支持过期、撤销、目录和配额。
- 独立上传配额与速率限制，保留当前 IP 限流作为附加保护。
- 管理端显示待清理/已过期上传和失败原因；访客端显示领取状态和上传结果。
- 未开启时保持当前明确禁用态，不自动开放。

### 卡片功能现状与新增边界

现有代码已经具备收藏、置顶、复制、标签、更多、基础右键菜单和详情弹层，不能重复建设。新增工作应集中在：

- 将收藏/置顶从小图标升级为清晰状态与快捷动作。
- 将灰色文本标签升级为彩色胶囊和标签管理。
- 增加分享、画廊、相册状态的批量聚合与可见入口。
- 扩充右键菜单、详情工作台、批量发布和访客预览。
- 保持现有 `Menu`、`Modal`、`Checkbox`、`IconButton` 和设计令牌复用。

### X-01 文件状态聚合模型

**状态**：已完成，提交 `cc89af7f8`；16 个状态/标签相关测试通过，含 60 文件 D1 查询预算。

**优先级**：P1  
**依赖**：C-03  
**帮助页**：`/imgbed/help/library-cards`

**实施要求**

- 列表接口批量返回 `shareStatus`、`publicGalleryStatus`、`albumCount`，不为每张卡片发 N+1 请求。
- `shareStatus` 包含有效分享数、是否有密码、最近过期时间；过期/撤销不计为有效。
- `publicGalleryStatus` 使用服务端同一套目录白名单、公开开关、White/Block/adult 规则计算，返回 `visible` 与 `reason`，避免前端猜错。
- 状态文案必须区分“画廊可见”和“直链可访问”：画廊目录白名单不等于直链保护。
- 分享、访问状态、相册或设置变化后，当前列表状态立即刷新；失败时保留旧状态并显示重试，不伪装成功。

**验收**

- 60 张卡片一次列表请求完成状态聚合，D1 查询预算不随卡片数线性增长。
- 对 disabled、目录不允许、Block、adult、WhiteListMode 等状态给出准确原因。
- 创建/撤销分享、修改访问状态、开关画廊后，卡片和详情状态同步变化。

### X-02 彩色标签胶囊与标签管理

**状态**：已完成，提交 `cc89af7f8`，标签颜色 UI 与公开同步 `0e1c7df8b`；标签颜色 CRUD、统一色板、稳定散列与键盘胶囊测试通过。

**优先级**：P1  
**依赖**：无  
**帮助页**：`/imgbed/help/tags`

**实施要求**

- 卡片标签改为胶囊组件，文字始终保留，颜色不是唯一信息；使用项目色板/设计令牌并满足对比度 AA。
- 第一阶段按标签名稳定散列到有限色板，保证同一标签在所有卡片颜色一致；不引入数据库迁移。
- 第二阶段提供自定义标签颜色：新增标签元数据表与迁移，回填已有标签；已应用迁移只新增不修改。
- 胶囊可点击进入标签筛选；详情内可添加、移除、重命名和改色，支持键盘与触控。
- 卡片最多显示 3 个，溢出用 `+N`；长标签截断但保留完整 tooltip/可访问名称。

**验收**

- 同一标签跨页面、语言、主题颜色一致；不同标签可区分但不依赖颜色识别。
- 改色后所有卡片同步；批量加标签不产生重复色板条目。
- 360px 下胶囊换行不撑破卡片，点击/键盘筛选行为一致。

### X-03 卡片快捷操作与状态指示

**状态**：已完成，提交 `98714abaf`；12 个图库工作台测试通过。有头 Chrome 158 在 501×707 与桌面 1414×814 验证常驻状态、8 个触屏动作、无横向溢出、发布回写与失败回滚测试。

**优先级**：P1  
**依赖**：X-01、X-02  
**帮助页**：`/imgbed/help/library-cards`

**实施要求**

- 收藏/置顶激活时显示清晰状态图标，不只依赖 metadata 旁的 10px 小图标。
- 卡片显示分享状态、画廊可见状态、相册数量徽标；点击徽标打开对应管理弹层或筛选。
- 快捷操作保留现有收藏、置顶、复制、标签，并增加分享、公开画廊、加入相册和更多。
- 桌面 hover/focus 显示完整动作；触屏使用常驻紧凑动作条或“更多”，不能依赖 hover。
- 收藏/置顶采用乐观更新，失败回滚并 Toast；忙碌时防止重复提交。

**验收**

- 1427px 与 501px 下所有状态和动作可达；激活状态在静止画面也清晰。
- 点击分享徽标打开分享管理，点击画廊徽标显示可见原因或发布入口。
- 失败回滚后卡片状态与服务端一致。

### X-04 完整右键菜单

**状态**：已完成，提交 `98714abaf`；更多、右键、Shift+F10 与触屏长按共用 registry。有头 Chrome 真实右键验证 22 个菜单项、240px 菜单在 501px 视口内且 Escape 后焦点回到卡片。

**优先级**：P1  
**依赖**：X-01、X-03  
**帮助页**：`/imgbed/help/library-cards`、`/imgbed/help/keyboard-shortcuts`

**实施要求**

- 保留现有预览、新标签、下载、复制、Markdown、分享、收藏、置顶、标签、重命名、移动、删除。
- 增加复制 HTML/BBCode、复制文件 id/路径、下载缩略图、二维码、加入相册、设为相册封面、画廊发布/移出、White/Block 访问状态、复制链接格式子菜单。
- 按“打开/链接/分享/整理/访问/危险操作”分组，显示图标、勾选状态、快捷键和禁用原因。
- 支持鼠标右键、键盘 `ContextMenu`/`Shift+F10`、移动端长按和卡片“更多”按钮，四者共用同一菜单 registry。
- 危险操作继续使用项目确认弹层；菜单关闭、焦点归还和视口边缘定位遵循现有 Menu 契约。

**验收**

- 四个入口打开的菜单项、顺序、禁用状态一致。
- 360px 视口菜单不溢出；键盘可全流程操作；Escape 后焦点回卡片。
- 每个菜单动作都有真实行为或明确禁用原因，不留空项。

### X-05 详情面板工作台

**状态**：已完成，提交 `98714abaf`；详情标签、访问状态、相册、二维码、预览模式与元数据测试通过。有头 Chrome 501×707 验证详情全屏边界、操作可达与无横向溢出。

**优先级**：P1  
**依赖**：X-01、X-02、X-04  
**帮助页**：`/imgbed/help/library-cards`、`/imgbed/help/file-share`

**实施要求**

- 详情顶部增加分享、画廊、相册、收藏、置顶状态胶囊，和卡片状态使用同一数据源。
- 标签区域改为可编辑彩色胶囊，不再只是逗号字符串。
- 增加加入相册、设为封面、分享链接二维码、复制原始 id/路径、访问状态切换。
- 图片预览增加适应窗口、原始尺寸、全屏、复制图片等实用动作；视频/音频保留原生控件但补齐状态信息。
- 元数据区展示尺寸、大小、SHA-256、渠道、上传时间、访问/流量、相册数；敏感字段继续脱敏。

**验收**

- 详情与卡片状态实时一致；关闭详情后列表不出现旧状态。
- 二维码只包含当前有效分享链接，轮换/撤销后立即更新。
- 窄屏详情操作不落到视口外。

### X-06 显式公开画廊发布开关

**状态**：已完成，提交 `83a5f21b5`；发布路由、自动发布、公开集合与基础 schema 索引回归通过。有头 Chrome 验证设置落库、新上传自动发布、批量移出及公开列表只返回已发布文件；卡片状态与动作合并为单行 Tooltip 图标条。

**优先级**：P2  
**依赖**：X-01、F-02  
**帮助页**：`/imgbed/help/public-gallery`

**实施要求**

- 在现有“目录白名单 + 访问状态”之上增加显式 `galleryPublished` 文件标记，解决“这张图到底有没有发布”无法直接回答的问题。
- 新增迁移回填当前符合画廊规则的文件，保持升级前可见集合不变；新上传默认值由设置 `autoPublishToGallery` 控制。
- 公开列表必须同时满足发布标记、目录白名单和现有 White/Block/adult 安全规则。
- 卡片/详情提供“发布到画廊/移出画廊”动作，并解释移出只影响画廊，不等于删除或阻断直链。
- 批量发布/移出需二次确认并展示数量与失败清单。

**验收**

- 升级后原有公开文件不消失；新文件按 autoPublish 设置处理。
- 手动发布受目录白名单约束；不允许利用发布开关绕过 Block/adult/白名单模式。
- 状态徽标、公开列表和帮助页使用同一发布语义。

### X-07 批量操作与智能筛选

**状态**：已完成，提交 `83a5f21b5`；23 个发布/图库定向测试通过。有头 Chrome 验证已分享筛选、相册筛选、保存视图刷新恢复、批量收藏/移出及单行图标 Tooltip；类型、i18n、Hooks、注释、a11y 门禁通过。

**优先级**：P2  
**依赖**：X-03、X-06  
**帮助页**：`/imgbed/help/bulk-actions`、`/imgbed/help/library`

**实施要求**

- 批量操作增加收藏/置顶、标签、加入相册、发布/移出画廊、访问状态、复制多种链接。
- 智能筛选：收藏、置顶、已分享、已发布、无标签、重复 SHA-256、大文件、指定相册。
- 支持保存常用筛选视图；视图只存查询条件，不复制文件状态。
- 批量结果逐项显示成功/失败，部分失败返回 207 语义，不静默吞错。

**验收**

- 选择 60 个文件批量操作不产生 60 次串行请求；失败项可单独重试。
- 保存视图刷新后恢复相同筛选；条件变化即时更新结果数量。

### X-08 公开画廊访客体验

**状态**：已完成，提交 `3ae924da3`；10 个公开画廊测试通过，有头 Chrome 验证标签筛选入口、幻灯片、二维码与系统分享按钮。

**优先级**：P2  
**依赖**：F-02、X-02、X-06  
**帮助页**：`/imgbed/help/public-gallery`

**实施要求**

- 访客可按标签、类型、目录、时间/大小筛选和排序；标签颜色与后台一致但不泄露私密标签。
- 图片预览支持上一张/下一张、缩放、旋转、幻灯片、下载原图、复制链接、二维码/系统分享。
- 显示原文件名/尺寸/日期，尊重 F-02 的隐私开关。
- 键盘方向键、Escape、触控滑动与减少动画偏好可用；空态和禁用态有明确文案。
- 访客收藏只能在本地保存，明确不是账号收藏，不诱导注册。

**验收**

- 匿名 360/501px 可完成筛选、预览、下载和分享；无横向溢出。
- 私密标签、内部 id、上传者信息不进入公开响应。
- 幻灯片和手势不触发意外下载或跳转。

### X-09 快捷键与操作反馈

**状态**：已完成，提交 `0e1c7df8b`；卡片 Space/F/P/S/T/Delete、全局 ? 帮助、菜单快捷键与批量失败重试测试通过。有头 Chrome 真实键盘验证 Space 只选择不预览、F 收藏回写、S 打开分享；类型、i18n、Hooks、注释、a11y 门禁通过。

**优先级**：P1  
**依赖**：X-03、X-04  
**帮助页**：`/imgbed/help/keyboard-shortcuts`

**实施要求**

- 卡片快捷键：Enter 预览、Space 选择、F 收藏、P 置顶、S 分享、T 标签、Delete 删除、`?` 打开帮助。
- 全局快捷键避开输入框、弹层和表单；菜单显示对应按键。
- 状态切换提供轻量 Toast/乐观反馈；批量操作显示进度和失败数量。
- 帮助页提供完整快捷键表和键盘焦点路径。

**验收**

- 键盘可完成选择、预览、收藏、置顶、分享和删除确认。
- 输入文字时快捷键不误触；弹层打开时全局动作不穿透。

### O-01 Obsidian 兼容 profile 与 CORS

**状态**：已完成，提交 `9b272c259`（profile 另见 `add8b4147`，完整 Worker 预检修复 `e214d0887`，回归测试 `b585575f2`）；生产预览对 `app://obsidian.md` 返回 204 与一致 CORS 头，完整 Worker 回归测试通过。未安装 Obsidian 插件的本机真机粘贴仍标“待验证”，不宣称 L3。

**优先级**：P1  
**依赖**：C-03、C-04  
**帮助页**：`/imgbed/help/obsidian`

**实施要求**

- 第一档：WebDAV Image Uploader 直接走现有 WebDAV。`url=https://<host>/imgbed/dav`，`directLink=https://<host>/imgbed/file`，路径格式 `/{{nameext}}`，Basic Auth；`uploadedFileOperation` 必须设为 `none`，避免默认永久删除本地附件。
- 第二档：Image Auto Upload/Pro 通过 PicList 桥接，帮助页给出完整配置和排错；标准接口每次只收一个 `file`，批量由插件循环发起。
- 第三档：Image Uploader 文档配置 `Body={"file":"$FILE"}`、Bearer Header、响应路径 `0.src`，但 axios/fetch 直连仍需受控 CORS。
- 第四档：Custom Image Auto Uploader native profile，接收 `imagefile`，返回 `{status:true,message:"success",data:{imageUrl:绝对地址}}`，并处理 CORS；不能直接指向标准端点。
- 若需 Image Auto Upload remote `list` 批量模式，提供独立兼容端点，不改变标准单文件 `file` 契约。
- S3 Image Uploader、Image Uploader For Note、Image Upload Toolkit 暂缓：它们需要 SigV4、路径/虚拟主机寻址和 XML 错误，不能靠改 JSON 字段伪装支持。
- CORS 使用可配置来源白名单；预检返回明确 ACAO、允许方法和头，不使用全站通配符泄露管理 API。
- 帮助页区分 WebDAV、PicList 桥接、HTTP 与 native profile，不混用字段。

**验收**

- Obsidian 中真实粘贴/拖入图片，笔记插入 `/imgbed/file/<id>` 绝对 URL；WebDAV 插件下载/删除/重命名走 `/imgbed/dav/<id>`。
- 非白名单 Origin 被拒绝；预检和实际 POST 均返回一致 CORS 头。
- PicList 桥接的远端删除/重命名不支持，帮助页明确区分本地删附件与远端删文件。

### D-01 客户端联调面板与 API 示例

**状态**：已完成，提交 `0e1c7df8b`；测试上传、cURL/fetch/分片/移动/删除示例与错误码说明通过。有头 Chrome 使用临时上传 Token 实测返回绝对 URL，页面不保存 Token；137 个定向测试与全部静态门禁通过。

**优先级**：P2  
**依赖**：C-01、C-03、H-01  
**帮助页**：`/imgbed/help/custom-api`

**实施要求**

- 设置页提供“测试上传”“解析结果”“复制 cURL”“复制 JavaScript fetch 示例”。
- 示例覆盖单文件、分片 init/part/complete、目录、移动、删除、错误码和限流。
- 不生成长期有效默认 Token；测试 Token 自动过期或一键撤销。
- 所有示例从服务端常量/契约读取，避免文档与实现漂移。

### Q-01 全矩阵浏览器与离线验收

**状态**：已完成，收尾提交 `b585575f2`；实施项 28/28。最终生产构建、类型（含测试）、ESLint/Stylelint、i18n、注释、Hooks、a11y 门禁通过；离线导航与完整 Worker CORS 定向测试 22/22 通过。

**最终证据**

- 全量测试按 12 分片与 3 条单 worker 持久通道完成；两个分片 4 的超时用例隔离复跑 24/24 通过，无未解决失败。
- 有头 Chrome 覆盖 360/501/768/1427px、中英、明暗主题、鼠标/键盘/触控路径；相册排序/封面、访客领取/撤销、图库单行图标 Tooltip、智能筛选/保存视图、发布/自动发布、标签颜色、快捷键、临时 Token 测试上传均完成真实 UI 或 API 回读。
- 生产预览验证 ShareX/PicGo/PicList/uPic/MWeb/Obsidian 配置契约与绝对 URL；未安装的客户端真机继续显示“待验证”，不把协议测试写成 L3。
- 18 MiB 分片上传注入真实流失败后保留已完成分片，重试并 complete 成功。
- 最终产物在线打开 `/imgbed/help/keyboard-shortcuts` 后确认 Service Worker `activated` 且控制器存在；停止预览 Node 与 workerd、确认 5308 端口无监听且 `/api/auth/session` 请求失败后，真实 `Page.reload` 仍渲染“键盘操作与快捷键”帮助页。
- 离线根因已修复：导航等待上限 1.5 秒、跟随重定向，并把带 `redirected` 标记的缓存壳重建为普通 `Response`，避免 Chrome 以 manual 重定向模式拒绝。

**优先级**：P1/P2，贯穿所有任务  
**依赖**：每个功能任务完成后立即执行

**矩阵**

- 视口：360、501、768、1427px。
- 语言：简体中文、English。
- 主题：浅色、深色、跟随系统。
- 输入：鼠标、键盘、触控粗指针。
- 网络：正常、离线、慢网、单接口 4xx/5xx、分片中断。
- 数据：空、单文件、长文件名、多标签、多目录、多用户。

**黄金路径**

1. 创建 owner → 开启画廊 → 设置目录 → 保存 → 匿名打开画廊。
2. 网页选择/拖入/粘贴上传 → 失败重试/续传 → 复制 URL/Markdown。
3. 创建 Token → 导出 ShareX/PicGo → 真实客户端上传。
4. Obsidian 粘贴图片 → 笔记插入绝对 URL。
5. 创建文件/相册分享 → 密码/过期 → 轮换/撤销。
6. 删除 → 回收站 → 恢复 → 保留期清理。
7. WebDAV 建目录/上传/移动/加锁。
8. 导出元数据/完整 ZIP → 恢复 → 校验文件与分享状态。
9. 帮助页搜索、深链、刷新、离线打开。

## 5. 功能与帮助页映射

每一个现有功能都必须有对应帮助主题；“文档待补”不能作为完成状态。

| 功能 | 当前实现 | 帮助 slug | 必须说明 |
|---|---|---|---|
| 快速开始 | 无 | `quickstart` | 首次使用顺序、最低配置、公开与私密区别 |
| 网页上传 | F-3 | `web-upload` | 选择/拖入/粘贴、目录、命名、链接格式 |
| 压缩/WebP/水印/元数据清理 | F-1/F-9 | `processing` | 浏览器处理与服务端处理边界、画质与隐私 |
| 秒传/去重 | F-5 | `web-upload`、`custom-api` | SHA-256、重复文件返回、删除影响 |
| 分片/续传 | F-3 | `web-upload`、`custom-api` | 阈值、会话过期、断网恢复、限制 |
| 存储渠道 | 多渠道 | `channels` | R2/S3/Telegram/Discord/HuggingFace/WebDAV 配置与限制 |
| 文件库/搜索/标签/批量 | 已有 | `library` | 搜索语法、标签、访问状态、批量动作 |
| 卡片状态/快捷操作/右键 | X-01/X-03/X-04 | `library-cards` | 收藏、置顶、分享/画廊徽标、菜单、键盘 |
| 彩色标签 | X-02 | `tags` | 胶囊、改色、筛选、批量标签、隐私 |
| 显式画廊发布 | X-06 | `public-gallery` | 发布/移出、自动发布、与直链区别 |
| 智能筛选/批量 | X-07 | `bulk-actions` | 保存视图、重复/大文件、部分失败 |
| 访客画廊体验 | X-08 | `public-gallery` | 标签筛选、幻灯片、下载、二维码、手势 |
| 快捷键 | X-09 | `keyboard-shortcuts` | 卡片/全局快捷键、焦点路径 |
| 回收站 | F-6 | `trash` | 软删除、恢复、保留期、永久删除 |
| 相册 | F-8 | `albums` | 创建、加文件、排序、封面、分享 |
| 文件分享 | F-7 | `file-share` | 密码、过期、撤销、轮换、链接丢失 |
| 公开画廊 | 已有 | `public-gallery` | 开启、目录白名单、匿名访问、直链边界 |
| 随机图 API | 已有 | `random-api` | 开启、目录、URL 参数、缓存与限流 |
| 访客上传 | F-12 | `guest-upload` | 开启、固定目录、领取、配额、撤销 |
| 访问/流量统计 | F-10 | `stats` | 采样口径、日期范围、热门/流量排行 |
| 备份/恢复 | F-13 | `backup-restore` | 元数据/完整 ZIP 区别、凭据不入备份、恢复风险 |
| WebDAV | F-14 | `webdav` | URL、Basic Auth、客户端、Class 2、锁与空目录 |
| Token/安全 | 已有 | `tokens-security` | 最小权限、owner 隔离、过期、撤销、IP 黑名单 |
| PicGo/PicList | F-4 | `picgo-piclist` | 安装、导入/字段、测试上传、链接格式 |
| ShareX | F-4 | `sharex` | 导入 `.sxcu`、截图上传、URL 解析、排错 |
| Obsidian | 待补 | `obsidian` | PicGo 桥接、native profile、粘贴/拖入、删除策略 |
| 自定义 API | 已有 | `custom-api` | Token、multipart、分片、目录、错误码、限流 |
| 故障排查 | 无 | `troubleshooting` | 401/403/413/415/429、渠道失败、跨源、续传 |

## 6. 帮助页内容矩阵

| Slug | 受众 | 主要入口 | 页面验收重点 |
|---|---|---|---|
| `quickstart` | 新用户 | 图床头部帮助、首次空态 | 5 分钟内完成首次上传并理解公开/私密 |
| `web-upload` | 所有上传者 | 上传页标题、失败/续传提示 | 拖入、粘贴、目录、命名、续传都有真实步骤 |
| `processing` | 上传者 | 压缩/WebP/水印/元数据开关 | 说明处理位置、画质、隐私与不支持场景 |
| `channels` | owner | 设置→上传、渠道编辑 | 每渠道前置条件、限制、测试连接、错误 |
| `library` | 所有用户 | 文件库标题、筛选器 | 搜索语法、标签、批量、访问状态 |
| `library-cards` | 所有用户 | 卡片帮助、右键菜单、详情 | 状态徽标、快捷操作、菜单、二维码、封面 |
| `tags` | 所有用户 | 标签胶囊、详情、批量标签 | 颜色、改色、筛选、重命名、移除 |
| `bulk-actions` | 所有用户 | 多选工具栏、智能筛选 | 批量发布/收藏/相册、保存视图、失败重试 |
| `keyboard-shortcuts` | 所有用户 | `?`、菜单快捷键提示 | 选择、预览、收藏、置顶、分享、删除 |
| `trash` | owner | 回收站空态/删除确认 | 恢复与保留期，不把软删除说成立即释放 |
| `albums` | owner/访客 | 相册页/分享弹层 | 封面、排序、公开分享与密码 |
| `file-share` | owner/接收者 | 分享弹层、公开分享页 | 链接只展示一次、轮换、撤销、过期 |
| `public-gallery` | owner/匿名访客 | 设置开关、顶部公开画廊、画廊页 | 开启、显式发布、目录白名单、匿名访问、直链边界、访客预览 |
| `random-api` | 调用者 | 随机 API 设置 | URL 示例、目录、缓存、限流、禁用响应 |
| `guest-upload` | owner/访客 | 访客设置、访客页 | 领取、过期、配额、撤销、滥用处理 |
| `stats` | owner | 状态页 | 采样口径、日期范围、零值、导出 |
| `backup-restore` | owner | 状态页操作区 | 两种导出区别、恢复覆盖风险、校验 |
| `webdav` | owner/客户端 | WebDAV 设置 | URL、认证、客户端配置、锁/移动/空目录 |
| `tokens-security` | owner/开发者 | Token 面板 | scope、owner 隔离、生命周期、最小权限 |
| `picgo-piclist` | PicGo 用户 | 导出 PicGo | 真实字段、安装、上传、排错 |
| `sharex` | ShareX 用户 | 导出 ShareX | `.sxcu` 导入、截图、JSON 路径、错误解析 |
| `obsidian` | Obsidian 用户 | 设置→客户端帮助 | WebDAV、PicList 桥接、HTTP、native profile、CORS、粘贴/删除策略 |
| `typora-mweb-vscode` | 笔记/编辑器用户 | 设置→客户端帮助 | PicList 桥接、MWeb 原生配置、Custom Command、VS Code 扩展 |
| `custom-api` | 开发者 | API Token、客户端导出 | curl/fetch/分片示例、错误码、限流 |
| `client-compatibility` | 所有客户端用户 | 设置→客户端、帮助中心 | 支持等级、前置条件、配置入口、真机验证日期 |
| `troubleshooting` | 所有用户 | 各错误态、帮助中心 | 症状→原因→操作，不指向不存在的控件 |

## 7. UI 验收标准

### 几何与响应式

- 同组控件高度一致，底部对齐；不使用个案 `margin-top` 修视觉。
- 360px 无页面级横向溢出；表格/工具栏允许局部滚动但必须发现操作路径。
- 长文件名、长标签、长渠道名、中英文长标题不撑破卡片或工具栏。
- 弹层完整落在视口内，底部按钮不被安全区或助手 dock 遮挡。

### 状态与交互

- 每个异步区域都有 loading、success、empty、error 四态；error 必须有 retry 或明确不可恢复原因。
- 刷新失败保留旧数据；重试成功清除旧错误。
- 空态按钮直接执行下一步，不只说“暂无数据”。
- 所有危险操作使用项目确认弹层；所有提示使用 Toast/Modal，不使用浏览器原生弹窗。

### 焦点与可访问性

- Modal 打开焦点进入首个有意义控件，Escape 关闭后归还触发控件。
- Combobox 选项不进入 Tab 顺序；Arrow/Enter/Escape 行为符合 ARIA。
- 表格有可访问名称，图表有文本替代，图标按钮有 label。
- 触控目标至少 24px，移动端主操作建议 44px。

## 8. 验证与交付规则

1. 每个任务先补失败测试或契约 fixture，再改实现。
2. 每个功能完成后用有头 Chrome 走真实路径并截图；只跑 jsdom 不算 UI 完成。
3. 每个帮助页完成中英双语、本地搜索、深链、移动端和离线验证。
4. 每个客户端任务记录真实客户端版本、导入方式、上传结果和最终 URL 是否绝对。
5. 客户端验收表必须逐项记录：操作系统、客户端版本、配置方式、单图/批量、剪贴板/截图、返回链接、删除策略、错误提示；缺项标“未验证”。
6. 每批改动通过类型、测试类型、i18n、comments、hooks、a11y、ESLint/Stylelint、相关测试和构建。
7. 每完成一个任务：实现 → 浏览器验收 → 更新本文件台账 → 提交；不伪造未执行项。
8. 无法本机验证的第三方客户端明确列为“待外部条件”，不得写成已通过。

## 9. 建议批次

### 批次 1：先修不能用与安全边界

- C-01 ShareX/PicGo/PicList/uPic 契约
- C-02 分片续传
- C-03 Token/member 资源隔离
- C-05 客户端兼容 profile 注册表
- C-06 Typora/MWeb/VS Code 桥接与配置
- C-04 客户端契约回归
- O-01 Obsidian WebDAV/HTTP/native profile 与 CORS

### 批次 2：让用户会用

- H-01 帮助中心壳
- H-02 quickstart/library-cards/tags/bulk-actions/keyboard-shortcuts/public-gallery/web-upload/picgo/sharex/tokens/custom-api/client-compatibility/obsidian/typora-mweb-vscode/troubleshooting

### 批次 3：让界面稳定

- U-01 控件几何与页面结构
- U-02 错误/重试状态
- U-03 焦点/combobox/抽屉

### 批次 4：卡片、标签与发布体验

- X-01 文件状态聚合模型
- X-02 彩色标签胶囊与标签管理
- X-03 卡片快捷操作与状态指示
- X-04 完整右键菜单
- X-05 详情面板工作台
- X-06 显式公开画廊发布开关
- X-07 批量操作与智能筛选
- X-08 公开画廊访客体验
- X-09 快捷键与操作反馈

### 批次 5：补分享与公开能力

- F-01 分享恢复/轮换
- F-02 公开文件名与隐私

### 批次 6：精细化与验收

- U-04 图表/客户表/移动视图
- F-03 相册封面/排序
- F-04 访客生命周期
- D-01 API 联调面板
- Q-01 全矩阵验收

## 10. 第三方客户端兼容矩阵

- 调研日期：2026-11-29；证据来自官方文档、官方源码和固定版本 tag。
- 本表记录当前实现与验证级别；`L0` 文档可配置，`L1` 原生配置导出，`L2` 服务端兼容 profile，`L3` 真机验证。只有实际安装并完成导入/上传的客户端才标 L3，其余保持“待验证”。

| 客户端/插件 | 接入路线 | 精确要点 | 目标与现状 |
|---|---|---|---|
| PicList HTTP | advancedplist | `endpoint/method/formDataKey/headers/body/resDataPath`；POST、`file`、Bearer、`0.url`、`returnFormat=full` | L1 配置导出＋L3 本机导入上传通过 |
| PicList WebDAV | WebDAV | `host=/imgbed/dav`、Basic、`path`、`customUrl=/imgbed/file`、`webpath` 与目录对应 | L0 文档＋L3 本机 WebDAV 上传通过 |
| PicGo | web-uploader 插件 | `url/paramName/jsonPath/customHeader/customBody`；`file`、`0.url` | L1 配置导出＋L3 本机插件上传通过；帮助页保留维护风险提示 |
| ShareX | `.sxcu` | `URL={json:[0].url}`、multipart `file`、Bearer、`returnFormat=full` | L1 配置导出＋L3 本机导入截图上传通过 |
| uPic | 自定义 HTTP | POST、`file`、Authorization、URL 路径 `[0,"url"]`，域名为空 | L0 文档＋L3 本机解析上传通过 |
| Picsee | Typora/桥接 | 官方 Typora 集成存在；直接 HTTP 契约未核实 | 仅桥接文档；直连待验证 |
| iPic | S3 | 需要 Bucket/AK/SK/Endpoint/Region 等完整 S3 服务 | 暂不支持；待 S3 网关 |
| MPic | 未知 | 作者仓库 2022 后停更，官网失联，契约无法核对 | 排除 |
| ImageSmith | 非上传器 | 官方定位为批量压缩工具 | 排除 |
| Image Auto Upload / Pro | PicList/PicGo 桥接 | 本地 `http://127.0.0.1:36677/upload`；远程模式重复 `list`，期望 `{success,result}` | L0 桥接文档＋L2 remote profile；插件真机待验证 |
| Custom Image Auto Uploader | native HTTP | `imagefile`、Bearer、`{status,message,data.imageUrl}` | L2 native profile 与绝对 URL 已验证；Obsidian 插件真机待验证 |
| Image Uploader | native HTTP | `Body={"file":"$FILE"}`、Bearer、响应路径 `0.src` | L0 文档＋生产 CORS 已验证；插件真机待验证 |
| WebDAV Image Uploader | WebDAV | `url=/imgbed/dav`、`directLink=/imgbed/file`、`/{{nameext}}`、Basic；本地操作设 `none` | L0 文档＋WebDAV 契约通过；插件真机待验证 |
| Paste Image Rename | 本地命名 companion | 批量重命名本地附件，不是上传器 | 作为前置工具说明 |
| Fast Image Auto Uploader | 外部 gopic CLI | 固定 GitHub/七牛/Samba，无通用 HTTP/WebDAV | 暂不支持 |
| S3 Image Uploader | S3 SDK | SigV4、PutObject、XML 错误 | 暂缓；需完整 S3 端点 |
| Image Uploader For Note | S3 SDK | 批量当前笔记，删本地文件可选 | 暂缓；需完整 S3 端点 |
| Image Upload Toolkit | S3/OSS SDK | 本地批量转存并导出 Markdown | 暂缓；需完整 S3 端点 |
| Typora | PicList/PicGo/Custom Command | 无原生 WebDAV/S3；stdout 最后 N 行返回 URL | L0 桥接文档；Typora 真机待验证 |
| MWeb | 自定义 HTTP | `file`、Header、JSON 路径 `0/url`、URL 前缀 | L1 配置导出与契约通过；MWeb 真机待验证 |
| Flomo | URL Scheme | 只接收已有 `image_urls`，最多 9 个；不是文件上传 API | 不作为图床客户端 |
| Joplin | 同步/附件 | S3/WebDAV 同步整库资源，不返回公开 Markdown URL | 不宣传为图床支持 |
| Logseq | 本地资产/同步 | 默认 `assets`，无可配置图床上传 API | 不宣传为图床支持 |
| Zettlr | 本地剪贴板图片 | 保存到本地目录，无上传/WebDAV/S3 | 不宣传为图床支持 |
| VS Code PicGo/PicList | 桥接 | `vs-picgo`/`vs-piclist` 使用本机图床配置 | L0 桥接文档；扩展真机待验证 |
| VS Code Markdown Image | S3/DIY 脚本 | S3 需完整 endpoint；DIY 脚本可调 Inkstone REST | L0 脚本文档；扩展真机待验证 |
| 浏览器剪藏扩展 | 剪藏/引用 | Joplin/Obsidian Web Clipper 保存笔记或既有 URL | 不作为图床客户端 |
| 自定义 HTTP 客户端 | 标准 REST | `file`、Bearer、数组响应、`returnFormat=full` | L0 文档＋真实 Token 上传与契约测试通过 |
| 通用 WebDAV 客户端 | WebDAV | Basic、PUT/MKCOL/MOVE/DELETE；公开链接走 `/imgbed/file` | 协议契约通过；PicList WebDAV 已 L3，其余客户端待验证 |
| S3 客户端 | S3 协议 | Inkstone 上游 S3 渠道不是客户端 S3 API | 明确不支持 |

### 首批推荐与明确排除

**首批交付**：PicList HTTP/WebDAV、ShareX、uPic、MWeb、Typora/PicList 桥接、Obsidian WebDAV Image Uploader、Image Uploader、Custom Image Auto Uploader native profile。PicGo 作为高需求客户端保留，但必须解决 web-uploader 插件维护风险。

**明确排除/暂缓**：MPic、ImageSmith、Flomo、Joplin、Logseq、Zettlr、浏览器剪藏扩展不作为图床客户端；iPic 与 S3 类 Obsidian 插件在完整 S3 兼容端点落地前不标支持。

## 11. 当前状态

- 实施任务共 28 项，已完成 28 项；代码、帮助文档、自动化门禁、生产构建与浏览器验收完成。
- [x] 用户截图与症状复核
- [x] 图床全部页面源码走查
- [x] 帮助基础设施与内容缺口核验
- [x] ShareX/PicGo/PicList/uPic/MWeb/Typora/Obsidian 官方契约核验
- [x] 桌面、Obsidian、笔记/WebDAV 客户端兼容矩阵完成
- [x] 有头 Chrome 桌面/501px 页面走查
- [x] 真实 Bearer Token 上传与 `returnFormat=full` 验证
- [x] 状态重试、渠道失败、相册焦点、分享链接丢失复现
- [x] C-01 至 Q-01 实施
- [x] 已安装客户端真机导入/上传验收；未安装客户端保留“待验证”，不宣称 L3
- [x] 全量门禁、全量测试与生产构建

## 12. 参考来源

- ShareX Custom Uploader：https://getsharex.com/docs/custom-uploader
- PicGo web-uploader：https://github.com/yuki-xin/picgo-plugin-web-uploader/blob/8b38dc4f886d845940acb5db8cde776b203309d9/src/index.js
- Obsidian Image Auto Upload：https://github.com/renmu123/obsidian-image-auto-upload-plugin/blob/f9a9cbf005e2cf63914c3a01cddddf0400445cea/src/uploader/picgo.ts
- Obsidian Custom Image Auto Uploader：https://github.com/haierkeys/obsidian-custom-image-auto-uploader/blob/190eab7d1538e632a000000c704405a6bd4f4611/src/lib/utils.ts
- PicList 文档：https://piclist.cn/；HTTP uploader：https://github.com/Kuingsmile/PicList-Core/blob/v3.0.2/src/plugins/uploader/advancedplist.ts；WebDAV：https://piclist.cn/providers/files
- PicGo 文档：https://docs.picgo.app/
- uPic 自定义图床：https://blog.svend.cc/upic/tutorials/custom
- iPic S3：https://toolinbox.net/iPic/AddS3.html
- Typora 图片上传：https://support.typoraio.cn/Upload-Image/
- MWeb 自定义图床：https://zh.mweb.im/how_to_use_custom_image_upload_url.html
- Flomo API：https://help.flomoapp.com/advance/api.html
- Joplin S3/WebDAV：https://joplinapp.org/help/apps/sync/s3/、https://joplinapp.org/help/apps/sync/webdav/
- Obsidian Image Auto Upload Pro：https://github.com/stackbreakerx/obsidian-image-auto-upload-plugin
- Obsidian Image Uploader：https://github.com/creling/obsidian-image-uploader
- Obsidian WebDAV Image Uploader：https://github.com/koishiiko/obsidian-webdav-image-uploader
- PicList 桌面 HTTP API：https://piclist.cn/api
- VS Code PicGo：https://github.com/PicGo/vs-picgo；Markdown Image：https://github.com/imlinhanchao/vsc-markdown-image
