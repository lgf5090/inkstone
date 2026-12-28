# 音乐模块（Music App）全方位审查报告与解决方案

> **审查日期**：2026-12-27（UTC+8）
> **审查基线**：分支 `test`（`HEAD = af4480bd528b6da38b1edb24399b1760bf206b40`，领先 `origin/test` 57 个提交）
> **交付边界**：按用户要求**仅编写本审查文档，未修改任何业务代码、测试、配置、迁移或依赖锁文件**。报告中所有“解决方案”均为设计、接口契约、伪代码或后续实施步骤，尚未落地到代码。
> **关联资料**：用户提供的 4 张截图；参考项目 `E:\projects\ref\LenoMusic`；仓库 `AGENTS.md` 原则与铁律；网易云音乐、QQ音乐、酷狗、MusicFree 等公开功能资料；仓库历史报告 `docs/MUSIC_APP_REVIEW_REPORT_2026-12-20.md`（已按当前代码重新核实，未照抄旧结论）。

---

## 目录

1. 执行摘要与总体判断
2. 审查范围、方法、证据分级与实测验证
3. 音乐模块现状架构与已有能力基线
4. 用户截图逐图审查（UI / 交互 / 流程闭环）
5. 问题总索引（48 项：2 P0、19 P1、24 P2、3 P3）
6. 详细问题清单与逐项解决方案
   - A. 数据安全与 R2 对象生命周期（`RSK-01` ~ `RSK-05`）
   - B. 多音源搜索、播放、歌词、账号与音质（`SRC-01` ~ `SRC-12`）
   - C. 云盘 CRUD、批量操作、布局响应式与上传联动（`CLD-01` ~ `CLD-12`）
   - D. 上传中心、并发队列、去重与断点续传（`UPL-01` ~ `UPL-06`）
   - E. 搜索结果、曲库、标签与列表逻辑（`LOG-01` ~ `LOG-05`）
   - F. 性能、安全、AGENTS 规范与测试有效性（`ENG-01` ~ `ENG-08`）
7. 多音源专项：为什么“代码有 5 个平台适配器，用户却只能搜网易云”
8. `LenoMusic` 深度调研：可借鉴设计与不可照搬边界
9. 目标架构设计：多音源闭环与跨平台同曲换源
10. 目标产品与技术设计：云盘文件管理与统一上传中心
11. 主流音乐软件功能对比与缺失功能补齐矩阵（24 项）
12. `AGENTS.md` 规范逐条核查
13. 分阶段实施路线图、原子提交建议与回滚策略
14. 验收测试矩阵、质量门禁与性能预算
15. 参考资料、待确认假设与需产品拍板的决策点
16. 附录：核心证据文件速查表

---

## 1. 执行摘要与总体判断

### 1.1 一句话结论

当前音乐模块**绝不是“功能很少的原型”**：它拥有约 253 个非语言资源源码文件（TS/TSX，不含测试；全仓 `tests/` 下另有 106 个 `music-*.test.*` 测试文件）、23 个 `music*.ts` 路由文件，已经实现了网易云登录/歌单/发现/歌词海报/听歌识曲/协作歌单/智能歌单/歌词逐字与偏移/交叉淡入淡出/10 段均衡器/音量均衡/离线下载/一起听房间/Last.fm scrobble/AI 歌词工具等大量高级能力。

但它目前存在两类非常突出的结构性矛盾：

1. **“看起来很完整，关键链路却接错或没接线”**：仓库里已经写了 QQ、酷狗、Bilibili、Subsonic 四个适配器、能力表 `/api/music/providers` 接口以及按音源音质设置 UI，但搜索请求不带音源参数、能力接口前端零调用、音源开关未写进 `.env.example`、非网易云播放/下载/转存仍被只允许 `*.music.126.net / *.music.127.net / *.music.163.com` 的拉流白名单拦截，曲目 ID 查找还写死了 `provider = 'netease'`。因此用户实际体验就是“只能搜网易云”，即使手动打开开关、改 URL 参数搜出 QQ/酷狗曲目，也无法顺利播放或加载歌词。
2. **“存储账本被当成了网盘 UI，回收站/删除却直接动曲目实体”**：云盘“所有文件”直接把 `music_object` 底层对象账本渲染成文件列表，于是封面 `.png` 以 `COVER` 格式和哈希文件名混在音乐里，铅笔按钮对所有有 `trackId` 的对象（包括封面）都去编辑“曲目信息”，而没有重命名、移动、新建文件夹、单行删除、右键菜单和完整批量操作。更严重的是，后端**永久清除封面会连带硬删整首歌曲和音频文件**，**硬删曲目会因漏算封面引用而删掉其他曲目/歌单共用的封面图片**。这属于必须先于任何新功能修复的数据安全问题。

### 1.2 各维度审查评分卡（审查人定性评估，非自动化分数）

| 维度 | 评分（10 分制） | 结论摘要 |
|---|---:|---|
| UI 视觉与样式一致性 | 7.0 | 主色调、圆角、侧边栏、歌词视觉与主流界面基调统一，CSS Modules/工具类与令牌使用较规范；局部小图标按钮、破坏性按钮配色层级弱 |
| UI 布局与响应式设计 | 4.5 | 云盘固定 1:1 双栏展示两套重叠信息，移动端窄高容器内嵌双滚动；播放队列/歌单等主要页面适配尚可，云盘与上传面板明显失衡 |
| 云盘 CRUD 与批量交互 | 3.0 | R2 无重命名/移动/目录，WebDAV/Alist 仅已导入曲目可移动；单行操作极弱，多选后只有回收站/导入；回收站无批量恢复与分页 |
| 上传体验与任务管理 | 4.0 | 独立 `/music/uploads` 有进度条、多选和“导入文件夹”按钮；但云盘内联上传是另一套无字节进度、易被导航取消的上传器，且点“管理上传”会杀死当前上传 |
| 多音源与可扩展性 | 3.5 | 适配器与能力表框架已搭好，但注册、开关、搜索来源、账号、封面、流代理、下载、歌词、跨源跳转均未闭环；自定义源只支持单一全局 URL 模板 |
| 核心音乐功能丰富度 | 7.5 | 发现/推荐/私人 FM/识曲/播客/MV/评论/歌单/歌词/音效/下载/协作/一起听/Last.fm/AI 工具已经很全；缺多源同搜、跨源换源、不喜欢屏蔽、跨平台歌单迁移等主流高频能力 |
| 代码逻辑与数据一致性 | 4.5 | 一般歌单/播放器 store 状态管理有序；但对象账本、曲目行、封面对象、回收站之间引用模型不一致，跨源曲目 ID 双轨 |
| 安全性 | 6.5 | 自定义解析器 SSRF 防护严格、上传容器魔数校验扎实、无 `eval`/`innerHTML`、Cookie 加密存储；但 provider HTTP 自动跟随跨域重定向、封面白名单/多实例限流、缓存键不含音源上下文需加固 |
| 性能 | 6.0 | 播放器 store 对播放进度做了隔离，上传分片/下载队列较成熟；但列表行级订阅数组 `.find`、上游请求不随客户端取消、歌词并发竞态、上传串行影响体验 |
| 规范与工程门禁 | 8.0 | 实测 i18n、注释、file-size、hooks、a11y、feature-boundaries、ESLint、Stylelint、`tsc -b` 全部通过；但门禁无法覆盖跨层行为断链与引用计数错误 |
| 测试有效性 | 6.0 | 音乐测试文件多、本次定向 25 文件 208 用例全绿；但大量单测/mock 绕开真实路由+DB+R2 组合，共享封面账本场景完全漏测 |

### 1.3 问题严重度分布

本报告共收录 **48 项具体代码/交互问题**（另有 24 项主流功能缺口在第 11 章单独编号为 `FG-*`，与缺陷数不重复计数）：

| 严重度 | 定义 | 数量 | 代表问题 |
|---|---|---:|---|
| **P0（紧急止血）** | 可造成用户文件/封面/曲库资产不可逆丢失，必须先修 | **2** | `RSK-01` 回收站清除封面硬删整曲；`RSK-02` 删曲目误删共享封面 |
| **P1（高优先级）** | 核心链路阻断、高频流程必现失败、严重数据一致性问题 | **19** | 搜索仅网易云、非网易云流/歌词 404、点“管理上传”中止上传、刷新后不能续传、上传索引提前落盘跳过错 |
| **P2（中优先级）** | 明显功能缺陷、契约失真、安全/性能隐患、布局与交互不合理 | **24** | 双栏布局失衡、伪进度/假取消、能力表失真、跨页选中残留、缓存键缺上下文 |
| **P3（低优先级）** | 文案/注释/文档过时、性能微调与元数据打磨 | **3** | `trackSource` 相关注释/下载并发文案漂移、播放前 HEAD 探测、标签规范化 |

> 注：最终条目编号与各级数量已按第 5、6 章逐项交叉核对。

### 1.4 最应该先做的 10 件事（按投入产出比排序）

1. **立即封住两个 P0 数据丢失路径**：回收站 `purge` 仅对“主音频对象”允许触发曲目硬删，封面等派生对象绝不调用 `deleteTrack`；`deleteTrack` 所有键统一改用已有的 `objectReferenceCount()` 做最终引用判断（`RSK-01`、`RSK-02`）。
2. **统一回收站恢复/清除判断条件**：恢复/清除曲目时检查 `track.r2Key === object.r2Key`（与软删分支保持一致），并修复同一批 `removed`/`skipped` 重复返回（`RSK-03`）。
3. **把云盘 R2 与上传内联任务从页面局部状态解耦**：在修好之前，先禁止“点管理上传/切目录/切 Tab”无提示杀掉上传；把“管理上传”跳转改为不中止任务，并去掉左侧“权限”恒 `—` 废列（`CLD-07`、`CLD-08`、`CLD-12`）。
4. **把底层已有的上传进度与取消参数接通**：`uploadWithProgress` 本身支持 `onProgress` 和 `signal`，只需让 `driveWebdavUpload`、`alistUpload` 透传即可立刻消除伪进度和假取消（`CLD-09`）。
5. **修复非网易云曲目 ID 查找与流白名单**：让客户端使用 `upsertTracks` 返回的规范 `MusicTrack` 替换队列项；查询回退支持 `(provider, providerId)`；把“按提供方解析出来的流 URL”与“用户自定义解析 URL”分别走各自的受控代理策略（`SRC-03`、`SRC-04`）。
6. **把已有 4 个 provider 真正接入搜索与设置**：搜索 URL 增加可选 `source`/`sources`，前端显示按能力过滤的平台选择器（默认仍可选网易云，支持“全部/多选”），在设置页暴露音源开关状态、账号 Cookie 和 Subsonic 挂载选择；补齐 `.env.example`（`SRC-01`、`SRC-02`、`SRC-06`）。
7. **修正音质与能力表谎言**：酷狗按音质选择 `hash`/`hqHash`/`sqHash`；QQ 无损用 `.flac` 文件名、`comm.uin` 对齐登录态、绝不把回退音质标成用户请求的音质；B 站 `lyrics` 改为 `false` 或补齐歌词实现（`SRC-07`、`SRC-09`）。
8. **云盘 UI 从“双栏账本”重构为“单主列表 + 视图切换 + 浮动/抽屉回收站”**：默认只展示音频与用户文件，封面作为曲目详情属性而非默认列表项；加右键/更多菜单、重命名、移动、批量下载/移动/加歌单（`CLD-01`~`CLD-06`）。
9. **统一上传中心**：云盘上传、WebDAV 上传、独立上传页共享一个全局队列 store，支持真正的暂停/取消/并发控制、拖拽文件夹、失败重试；目录扫描索引只在文件 `complete` 成功后提交（`UPL-01`~`UPL-04`）。
10. **参考 `LenoMusic` 补齐酷我源和两阶段搜索体验，但严守合规与 TLS 底线**：酷我搜索/`MINFO` 解析/逐字歌词有明确参考价值；`setSSLVerify(false,false)`、第三方解析绕过会员权益、Worker 内执行不受信 JS 一律不引入（第 8、9 章）。

---

## 2. 审查范围、方法、证据分级与实测验证

### 2.1 代码范围

- **客户端**：`src/client/features/music/**`（`MusicApp.tsx`、`pages/`、`components/`、`store/`、`player/`、`lyrics/`、`ai/`、`styles/*.css`），以及共享传输工具 `src/client/lib/transfer.ts`。
- **共享模型**：`src/shared/music/**`（`model.ts`、`constants.ts`、`api.ts`、`lyric-decode.ts` 等），语言资源 `src/shared/locales/zh-CN-music.ts`、`en-US-music.ts`。
- **服务端路由**：`src/worker/routes/music*.ts`（23 个文件，挂载于 `/api/music` 及子路由 `/media`、`/settings`、`/drive` 等）。
- **服务端领域逻辑**：`src/worker/music/**`（`providers/` 各音源适配器、`stream.ts`、`r2-trash.ts`、`upload-store.ts`、`download-engine.ts`、`queue.ts`、`repos/`、`cloud/`、`security` 相关）。
- **数据库与存储**：`music_track`、`music_object`、`music_upload*`、`music_download`、`music_cleanup` 等表及 R2 读写路径；`src/worker/db/schema-migrations-6a.ts` 等迁移定义。
- **参考项目**：`E:\projects\ref\LenoMusic`（Leno 语言桌面下载器，重点阅读 `dl_engine.leno`、`musicdl.leno`、`search_page.leno`、`kuwo_core.leno`、`kugou_core.leno`、`qq_core.leno`、`yinyueku_core.leno`、`thirdparty.leno`、`kuwo_lyric.leno`、`lyric_de`/`parsing` 测试）。

### 2.2 审查方法

- **静态证据链追踪**：对用户提出的 3 条主线（云盘 CRUD、拖拽上传、搜索只有网易云）分别从“截图现象 → React 状态/事件 → `musicApi` 封装 → Hono 路由 → Store/SQL/R2/Provider → 播放/歌词消费者”端到端追踪。
- **交叉证伪**：审查过程中多次回读原文纠正初步猜测。例如：
  - 一度怀疑在线搜索曲目播放前都不落库，核实后发现 `player.ts:199-205` 对 `track.updatedAt === 0` 会 `await upsertTracks`，但服务端 `parseMusicTrackInput` 丢弃客户端 `id` 并生成新 ID，而客户端忽略返回值——真正断点因此精确定位到“新 ID 未回写队列 + 查询回退写死 `netease`”。
  - 一度以为 WebDAV/Alist 无法显示进度是因为底层不支持，核实 `src/client/lib/transfer.ts:43-75` 后确认底层 XHR 已完整实现 `onProgress` 与 `signal`，只是 `api.ts` 的两个封装函数没有传参。
  - 歌词偏移（±10s，步长 1s）、歌词海报、交叉淡入淡出、跨源歌词候选搜索（`music.ts:235-253`）等能力经核实已存在，报告中均明确列为“已有基线”，不误报缺失。
- **测试对照反推**：阅读相关 `.test.ts(x)` 断言，解释为什么 208 条测试全绿却没能拦住真实缺陷（测试夹具未构造“封面账本行 + 共享封面”的组合）。

### 2.3 证据置信度标记

报告问题项使用三种置信度：

- **代码链铁证**：当前仓库代码存在明确矛盾或必然执行的调用链，不依赖猜测外部网络状态即可成立（如 `r2-trash.ts:87` 对封面调用 `deleteTrack`、`qq/client.ts:84` 无损文件名后缀写死 `.mp3`）。
- **高概率运行时缺陷**：代码路径明确，但是否触发取决于第三方平台实时接口/版权/风控返回（如 QQ `F000...mp3` 请求触发 M500 回退的概率）。
- **待运行时验证/截图观察**：用户截图直接可见的现象（如 4 张图内的云盘与上传 UI）；或代码上存在多种可能诱因、需浏览器 DevTools Network 抓包确认最终环节（如线上搜索封面偶发加载失败，**注意：本次用户 4 张附件中并没有搜索页截图**，封面占位只作代码隐患审查，不虚构图中有此现象）。

### 2.4 实测验证记录（全部只读，未改源码）

审查前后均执行 `git status --short`，确认仓库起始状态干净；所有验证命令均无 `--fix`，未写入业务代码或锁文件。

| 验证项 | 执行方式（绕过环境中损坏的 `npx`） | 实测结果 |
|---|---|---|
| `git status` / 分支基线 | `git status --short`、`git rev-parse HEAD` | 干净；`test` 分支，`af4480bd...` |
| 类型检查 | `node --max-old-space-size=8092 node_modules/typescript/bin/tsc -b tsconfig.client.json tsconfig.worker.json --pretty false` | **通过（exit 0）**。在当前机器高负载环境下耗时约 15 分钟；中途一次自定义 `tsc -p --composite false --noEmit` 触发 4GB OOM，已停止，不冒充通过 |
| 音乐模块 ESLint | `node node_modules/eslint/bin/eslint.js "src/client/features/music/**/*.{ts,tsx}" ...` | **通过（exit 0）** |
| 音乐模块 Stylelint | `node node_modules/stylelint/bin/stylelint.mjs "src/client/features/music/**/*.css"` | **通过（exit 0）** |
| 规范门禁 6 项 | 直接运行 `scripts/check-i18n.mjs`、`check-comments.mjs`、`check-file-size.mjs`、`check-hooks.mjs`、`check-a11y.mjs`、`check-feature-boundaries.mjs` | **6 项全部 exit 0**；`file-size` 报告全仓 17 个文件超 800 软预算，未超 1200 硬上限（非音乐专属新增违规） |
| 音乐定向测试 | `vitest run --config vitest.config.ts --maxWorkers=4`（25 个测试文件） | **25 文件、208 用例全部通过**。覆盖 sources/settings-source/resolver/stream/redirects/range/search/lyrics/folder-scan/upload/drive/cloud-move/components/player-store/queue/offline/login/recognize/recommendations/settings/batch-edit |

**工具链环境说明（不属于音乐代码缺陷）**：当前机器上直接运行 `npx eslint ...` 报 `Cannot find module '.../cache/policy.js'`，若干次 `npm run` 串联执行子进程长时间挂起；改用 `node node_modules/...` 直接调用本地二进制后全部正常执行。该现象属于本机 Node/npm 安装环境异常，不能据此给仓库判失败，但建议开发者在本机后续执行一次官方 Node 安装器修复 npm 环境。

**未执行的验证（如实说明）**：
- 未使用用户真实网易云/QQ/酷狗 Cookie 或线上部署环境做真实播放、VIP 音质、跨源下载联调。
- 未运行浏览器端到端 Playwright/截图回归；第 4 章 UI 结论来自用户截图 + JSX/布局类名与状态逻辑审查，建议后续按第 14 章用真实浏览器在 1440/1280/768/390px 视口补做视觉回归。

---

## 3. 音乐模块现状架构与已有能力基线

### 3.1 代码分层与数据流现状

```text
React 页面层
  MusicApp / SearchPage / CloudDrivePage / UploadsPage / FavoritesPage / MusicSettingsPage ...
    ├─ 全局状态：store/player.ts、store/settings.ts、store/library.ts、store/uploads.ts（内存 Zustand）
    ├─ 局部状态：页面内 useState / useRef（云盘上传器、R2 选择集、回收站开关都在这里，未进全局队列）
    └─ 组件层：SongList / SongRow / LyricPanel / MusicCard / SourcePicker / CloudTrackMoveDialog ...
                 │
                 ▼  （api.ts 注释约定“页面与 store 只通过 musicApi 访问 /api/music”）
musicApi（src/client/features/music/api.ts）
    ├─ request(...) / uploadWithProgress(...)（XHR 进度与 signal 已具备）
    └─ 问题：search() 无 source 参数；/providers、/settings/sources 在客户端没有封装调用；
             driveWebdavUpload/alistUpload 未把 onProgress/signal 继续传给 uploadWithProgress
                 │
                 ▼ HTTP (/api/music/**)
Hono 路由层（src/worker/routes/music*.ts）
    ├─ 搜索/发现：music-discovery.ts（providerFor(c) 默认 netease；cachedGuarded 缓存）
    ├─ 媒体流/封面/下载：music-files.ts、stream.ts（custom=false 走 NetEase 专属白名单）
    ├─ 曲库/歌词：music.ts、music-library-shared.ts（findTrack('netease', id) 硬编码回退）
    ├─ 账号：music-account.ts（仅 /netease/* 路由）
    ├─ 云盘：music-drive-r2.ts、music-drive-webdav.ts、music-drive-alist.ts、music-drive-transfer.ts
    └─ 设置：music-settings.ts（通用 PUT /settings 与 owner-only PUT /settings/sources 并存）
                 │
                 ▼
领域服务 / Store / Provider
    MusicStore (D1 SQLite + music_object 账本 + music_cleanup 队列)
    R2Bucket (音频按上传任务 ID 独立键；封面按 sha256 内容寻址共享键)
    MusicProvider（netease / qq / kugou / bilibili / subsonic）+ 自定义 HTTP resolver
```

### 3.2 已经具备、不应误判为“缺失”的功能基线

以下能力在当前代码中已找到对应实现或测试，后续补齐方案应建立在它们之上复用而非重写：

- **发现与内容形态**：发现页、每日/推荐歌单、新歌/新专辑、排行榜、私人 FM/心动/相似歌曲/相似艺人、分类歌单、MV 列表与详情、播客/电台与播客进度、听歌识曲（`music-recognize.test.ts`）。
- **歌词能力**：逐行 LRC、逐字歌词（卡拉 OK 行组件）、翻译、歌词海报导出、歌词字号/行距/对齐/模糊背景偏好、每首曲目歌词时间偏移（`LyricPanel.tsx`，当前本地保存、±10s/步长 1s）、内嵌歌词读取与上传缓存、手动歌词匹配候选（跨启用源搜索，但受曲目解析与能力表误标影响，见 `SRC-04`、`SRC-09`）。
- **播放器与音效**：队列/循环/单曲/随机、无缝衔接与交叉淡入淡出（`crossfade.ts`、`gapless.ts`）、倍速、10 段 EQ 与开关/音量均衡/normalize（`store/settings.ts`、`player/engine.ts`）、MediaSession、睡眠定时、播放历史与 scrobble（Last.fm）、一起听/听歌房（`MusicListeningRoom`、`useMusicListeningRoom`）、快捷键面板。
- **音乐库与社交协作**：歌单创建/编辑/歌单文件夹、智能歌单、标签批量编辑（`music-batch-edit`）、歌单导入导出工具（`playlist-export.ts`）、歌单协作邀请与成员、公开分享歌单、收藏、关注艺人、用户主页、评论（含静音评论面板与评论趋势）、曲库备份/导入（`backup.ts`）。
- **离线与云存储**：服务端后台离线下载队列（Durable Object alarm 分片调度，支持多任务并发，见 `queue.ts`）、R2 分片上传与取消/重试核心逻辑、IndexedDB 离线播放缓存与限额（`offline-store.ts`）、本地音乐页面、WebDAV 挂载、Alist 挂载（含公网与私网地址保护）、Subsonic 挂载读取基础。

### 3.3 规模与文件体量观察（物理行数）

音乐非语言资源、非测试的 TS/TSX 文件共 **253 个**；按物理行数统计最大的几个文件如下（AGENTS 铁律 16 软预算 800、硬上限 1200，语言资源 `src/shared/locales/**` 豁免）：

| 文件 | 物理行数 | 审查意见 |
|---|---:|---|
| `components/LyricPanel.tsx` | 800 | 恰好顶在 800 软预算线上；再添加音译/桌面歌词前必须先拆子组件 |
| `store/player.ts` | 797 | 逼近软预算；播放前落库、HEAD 探测、音源解析职责宜拆到独立 service |
| `components/AlistPanel.tsx` | 784 | 同时承担挂载管理、远端浏览、上传、导入、删除、移动，职责过多 |
| `worker/music/upload-store.ts` | 750 | 大文件核心状态机，修改时注意纯函数与 IO 分离 |
| `pages/HistoryPage.tsx` | 734 | 历史页偏大，但与本次核心痛点弱相关，不顺手重构 |
| `worker/music/download-engine.ts` | 729 | 下载解析/拉流/封装逻辑混合，新增音源时注意不要继续加 `if source` 分支 |

---

## 4. 用户截图逐图审查（UI / 交互 / 流程闭环）

本章只描述四张真实附件里能看到的内容，不虚构其他页面截图。

### 4.1 截图 1（`4e005b23...png`）：R2“我的云盘”选中一个 `.png` 封面

**截图直接可见事实**：
- 顶部 Tab 为 `R2 / WebDAV / Alist`；上方搜索框占位为“搜索已导入歌曲和云盘文件”；其下左侧“R2 用量 42 MB / 对象数 6”，右侧“打开回收站 / 上传文件”，页面右上角另有纯文字链接“管理上传”。
- 主体被等分为左右两个大白卡片：左侧“已导入歌曲 1”，右侧“所有文件 6”。左侧表格列是 `# / 标题 / 专辑 / 权限 / 时长`，其中“权限”列值为 `—`。
- 右侧“所有文件”列表中，音频行显示歌名与歌手/格式/大小副标题，同时夹着：
  - `01m5t41b8t79836j2280v2p2za.png` — `COVER · 268 KB`（哈希文件名作为标题）；
  - `彼岸 (苍兰诀吟唱版) - 陈恬` — `陈恬 · COVER · 92 KB`（曲目名作标题）。
- 用户勾选的是这个 `.png` 文件。顶部弹出红框标注的批量条：**“已选 1 项 [回收站] [取消选择]”**——只有“回收站”一个动作。每一行（包括 PNG 封面行）右侧都有一颗**铅笔图标**。

**代码层面对应根因**：
1. `musicApi.driveR2(page)` 返回的是 `music_object` 账本行，不是“用户可管理的文件”视图；`listObjects` 直接 `WHERE user_id = ? AND deleted_at IS NULL`，不过滤 `format = 'cover'`（`objects-repo.ts:69-79`）。
2. 封面的存储键由内容 SHA-256 决定（`musicCoverContentKeyFor`），文件名本来就是哈希/ULID 形态（`upload-store.ts:484`）；当 `music_object.track_id` 指向的 `music_track` 行已不存在或指向错误归属时，`LEFT JOIN music_track t` 得到 `t.title = NULL`，界面回退显示 `r2Key` 末段，于是出现裸 `.png` 文件名；另一个封面的 `track_id` 还能关联到曲目，所以显示歌名。这种“同名封面两种显示”本身是账本归属悬挂的表现（`RSK-04`）。
3. 右侧铅笔逻辑只判断 `entry.trackId` 非空就展示并打开 `editR2Entry(entry)`（内部用该 `trackId` 调 `musicApi.track(...)` 再打开曲目编辑弹窗）：所以封面条目也会去改“歌曲元数据”；如果 `trackId` 是悬挂 ID，点击后会直接报 404/加载失败（`CLD-02`）。
4. 左侧“权限”列来自通用 `SongList` 默认列的 `music.songlist.access`（中文文案为“权限”，`zh-CN-music.ts:341`），对纯上传音乐根本没有权限含义，故整列是 `—`（`CLD-04`）。
5. 只有“回收站”是因为 R2 批量条只实现了 `trashR2Selection`、`importR2Selection` 与清空选择，没有删除单项、重命名、下载、移动、批量加歌单等动作（`CLD-01`、`CLD-03`）。

### 4.2 截图 2（`b16881f7...png`）：云盘内联上传状态条压在列表上方

**截图直接可见事实**：
- 搜索框下方、R2 用量卡片上方，嵌入了一条贯穿内容区的浅灰长条，红框标出：文案只有“正在上传 爱殇（电视剧《东宫》片头曲） - 小时姑娘.flac · R2”，右侧只有一个“取消”按钮；**没有任何百分比、进度条、已传字节数、速度、预计剩余时间、分片号或队列位置**。
- 右上角“上传文件”按钮变为灰色禁用态，但右上角的“管理上传”链接依然可点击。
- 因为这条上传条插在列表和统计卡片之间，下面整张“已导入歌曲 / 所有文件”面板整体向下跳动位移（layout shift）。

**代码层面对应根因**：
- 云盘 R2 上传没有使用 `store/uploads.ts`，而是 `CloudDrivePage.tsx:80-124` 的 `activeUpload` 单个 `useRef` 状态机；UI 只渲染 `<UploadProgress label={uploadTask.label} ... />` 的文本标签（`CloudDrivePage.tsx:427`）。
- R2 内联上传在分片循环中即使拿到了字节进度也只更新“第几个文件/当前文件名”，且 `activeUpload` 同时只允许一批；再次拖入新文件时 `startUpload()` 第一行直接 `cancelUpload()`（`CloudDrivePage.tsx:92-93`）杀掉前一批，不问用户。
- 点“取消”会 `controller.abort()` 中止当前分片请求并 abort 远端分片任务；但如果只是**点击“管理上传”或切换目录/Tab**，组件卸载/副作用同样调用 `cancelUpload()`，效果等同于取消上传（`CLD-07`、`CLD-08`）。

### 4.3 截图 3（`c0e6aa6a...png`）：独立“上传”页——空队列与下方取消记录形成闭环

**截图直接可见事实**：
- 独立上传页标题“上传”，副标题“将本地音频添加到本部署的音乐库”。大块虚线拖放区写着“拖放音频文件到这里”，支持格式文案包含 `MP3, FLAC, M4A, AAC, OGG, OPUS, WAV, MP4`、单文件 300 MB、音乐库 20 GB、8 MiB 分片；下方两个按钮：**“选择文件”和“导入文件夹”**。
- 中间“上传队列”显示**空态**（文件夹图标 +“队列是空的” +“添加的文件会在这里等待上传。”）。
- 下面“已上传文件”列表有 3 条记录：
  1. `爱殇（电视剧《东宫》片头曲） - 小时姑娘.flac` — 32 MB · FLAC · `2026年12月27日 22:23` — **已完成 [播放]**；
  2. 同名文件 — 32 MB · FLAC · `2026年12月27日 22:09` — **已取消**（右侧没有任何操作按钮，不能重试也不能移除记录）；
  3. `彼岸 (苍兰诀吟唱版) - 陈恬.mp3` — 8.3 MB · MP3 · `2025年10月25日 22:57` — **已完成 [播放]**。

**跨截图闭环解释**（高置信度复现路径，与代码一一对应）：
1. 用户在截图 2 的云盘内联上传器里传同一个 `爱殇...flac`（第一次于 22:09 被取消，正好对应截图 3 里的“已取消”记录）。
2. 用户看到截图 2 右上角还有“管理上传”入口，点进去跳到 `/music/uploads`：由于 `/music/uploads` 页面读取的全局队列 `store/uploads.ts` **从未接收过云盘内联上传的任务**，所以“上传队列”必然是空的；而“已上传文件”读的是服务端上传任务表，所以把云盘内联上传留下的“已完成”和“已取消”都显示了出来。如果用户在“正在上传”时点“管理上传”，路由切换触发 `CloudDrivePage.tsx:124` 卸载清理 `cancelUpload()`，正在上传的任务就会立刻被取消，并作为一条“已取消”记录出现在截图 3 中。直到用户再次重新上传（22:23），才产生那条“已完成”记录。
3. 独立上传页本身有“导入文件夹”按钮和 `<progress>`（第 6 章 `UPL-02` 客观肯定），但它不能接管或展示云盘内联任务；“已上传文件”列表把上传历史、已取消记录、上传中任务混在一起，只有首页数据、无删除记录/清理已结束项/重新选择文件续传按钮，对上百次上传的用户会迅速变成噪声堆积区。

### 4.4 截图 4（`9a7db331...png`）：`LenoMusic` 参考界面

**截图直接可见事实**：
- 搜索框输入“东宫”，旁边“格式：全部格式”下拉、“显示未找到直链”复选框（未勾选）、“重试隐藏”按钮、“每源条数 20”。
- 红框一标出音源勾选行：**☑酷我、☑网易云、☑酷狗、☑QQ音乐、☐咪咕（灰置不可选）、☑音乐库**。
- 红框上方操作条：`下载勾选`、`下载选中行`、`☑同时下载歌词`、`全选`、`全不选`；右侧输出目录与“选择目录”，选中统计“已选 0 / 46 首 · 合计约 0 B”（小瑕疵：行有大小但合计显示 0 B，不值得借鉴）。
- 表格列：`勾选框 / 歌名 / 歌手 / 专辑 / 时长 / 格式 / 大小 / 来源`；可见大量酷我、音乐库、网易云、酷狗来源行，格式多为 `flac`、大小 4~62 MB，而 Inkstone 搜索页只有单一来源歌曲、无格式/大小/来源对照表。
- 红框二为右键菜单：`播放（边下边播）`、`下载这一首`、`只下这一首的歌词`、`复制「歌名 - 歌手」`、`全选`、`全不选`、`在资源管理器里定位`、`删除本地文件...`、`打开下载目录`。
- 底部状态栏非常关键：“搜索完成：46 首（默认不勾选）；另 34 首已隐藏（无直链 31 / 试听片段 3）”，下方细绿进度条；提示“双击 = 播放（可边下边播）· 右键 = 更多”。

**对 Inkstone 的启发与不可直接照搬处**：
- **强烈值得借鉴**：来源多选与每源条数；格式筛选、文件大小与来源列；右键菜单的信息密度（播放/下载单曲/只下歌词/复制歌名-歌手/定位）；把“无直链”和“30 秒试听片段”显式识别出来，并给出“为什么少了 34 首”的透明计数与“重试隐藏/显示未找到直链”开关，而不是让用户以为“搜不到这首歌”。
- **不要照搬**：咪咕在 Leno 界面灰置不是“开关没开”，而是代码里明确未移植（`dl_engine.leno:108` 标记 `"0", "待移植"`）；“音乐库”是第三方聚合站（平均 12~16 秒一次请求，见 `dl_engine.leno:417-423`），不能伪装成官方稳定源；“资源管理器定位”是原生桌面专属能力，Web 端应替换为“在云盘中定位 / 查看关联曲目”或下载到浏览器本机；默认把无直链行全部隐藏必须提供可恢复入口（Leno 做了复选框和“重试隐藏”，这个透明度设计很好）。

---

## 5. 问题总索引（48 项）

> 工作量均为“1 名熟悉本仓库前端/React 与服务端 Worker/D1/R2 的工程师”粗略估算，包含必要测试编写，不含真实第三方平台账号审核等待时间。

| 编号 | 级别 | 问题一句话摘要 | 预计工作量 |
|---|---|---|---|
| `RSK-01` | **P0** | 回收站永久清除封面等带 `trackId` 的非音频对象会硬删整首曲目与音频；批量清除响应键集合自相矛盾 | 1 天 |
| `RSK-02` | **P0** | `deleteTrack` 按 `music_object` 账本删键时漏算 `cover_key` 与歌单封面引用，硬删曲目会误删共享封面 | 1 天 |
| `RSK-03` | **P1** | 回收站恢复封面也会无条件复活曲目；移入回收站与队列清理不一致（有时清空整个播放队列） | 1 天 |
| `RSK-04` | **P2** | 云端存储条目与曲库曲目生命周期混同：移除曲目/删文件语义交叉，删除确认未说明歌单/收藏级联影响 | 1~1.5 天 |
| `RSK-05` | **P2** | R2 用量与对象数包含已进回收站对象和派生封面，但 UI 不解释口径，满配额与列表可见占用对不上 | 0.5 天 |
| `SRC-01` | **P1** | 搜索页、`musicApi.search`、发现路由全部默认网易云，无平台选择器；`/providers` 能力接口客户端零调用 | 3~5 天 |
| `SRC-02` | **P2** | QQ/酷狗/B站默认关、Subsonic 默认开；`MUSIC_ENABLE_*` 不在 `.env.example`、wrangler 或 README 中声明 | 0.5 天 |
| `SRC-03` | **P1** | 非网易云官方流（非 custom）被网易云 CDN 白名单拒绝，播放、后台离线下载、转存云盘全被拦截并回落 502 | 3~4 天 |
| `SRC-04` | **P1** | 曲目落库生成新 ID 而客户端队列保留旧 providerId，流/歌词/候选查询回退只认 `netease`，导致非网易云 404 及歌词竞态 | 3~4 天 |
| `SRC-05` | **P1** | 非网易云歌手/专辑跳转丢平台参数；B站与 Subsonic 用歌手名字当 artistId；详情页固定查网易云 | 2~3 天 |
| `SRC-06` | **P1** | 账号/Cookie 路由与登录页仅网易云；B站适配器丢弃已解密 Cookie；Subsonic 固定选第一挂载导致第二挂载曲目必播失败 | 3~5 天 |
| `SRC-07` | **P1** | 音质契约失真：酷狗忽略 quality 固定 standard；QQ 无损 filename 后缀 `.mp3`、`uin=0`、回退标准音质与标签不一致 | 2~3 天 |
| `SRC-08` | **P2** | 非网易云封面代理默认白名单不覆盖 QQ/酷狗/B站 CDN，Subsonic 封面缺鉴权参数且被强制升级 HTTPS，失败后无重试 | 2 天 |
| `SRC-09` | **P2** | 能力矩阵与实现不符（B站 `lyrics:true` 恒返回空、`proxyStream` 声明零消费、酷狗 `sourceQuality` 虚标），污染歌词候选 | 1~2 天 |
| `SRC-10` | **P2** | 酷狗 KRC 有 `yrc` 时把 `lrc` 置空再回退 `tlyric`，存在把译文填进原文行/丢失行级原文歌词的风险 | 1 天 |
| `SRC-11` | **P2** | 自定义解析器无 `{provider}` 占位、按 URL 后缀猜格式、仅支持 443；非 owner 编辑静默被还原；无跨平台换源降级链 | 2~4 天 |
| `SRC-12` | **P1** | 缺少 `LenoMusic` 默认主力源“酷我”；对咪咕（Leno 中未移植）和聚合站的真实成熟度认知需对齐 | 4~6 天（酷我） |
| `CLD-01` | **P1** | R2 无重命名/移动/虚拟目录/单行删除接口与 UI；面包屑在 R2 下禁用，完全扁平化且无法整理 | 4~6 天 |
| `CLD-02` | **P1** | R2 单行只有勾选和铅笔，封面的铅笔也去“编辑曲目”或 404；无右键/更多菜单、行内播放、下载与详情 | 2~3 天 |
| `CLD-03` | **P1** | R2 批量操作只有回收站/导入/清空；翻页与筛选后旧 `selectedKeys` 残留，存在误删不可见已选项风险；无半选态 | 2 天 |
| `CLD-04` | **P2** | 桌面 1:1 双栏“已导入歌曲”与“所有文件”大量重复、左栏混入恒 `—` 的“权限”废列、右栏无表头对齐；移动端双内嵌滚动 | 3~4 天 |
| `CLD-05` | **P2** | 回收站原地挤占右栏，无分页/批量恢复/批量清除/清空回收站；所有类型统一音符图标、永久删除无 danger 色 | 2~3 天 |
| `CLD-06` | **P2** | R2 搜索只过滤当前页却写着“搜索已导入歌曲和云盘文件”；无服务端搜索、排序、格式筛选与页码导航 | 2~3 天 |
| `CLD-07` | **P1** | 云盘切目录、切来源、输入搜索或拖入新批次文件都会静默 `cancelUpload()` 中止正在上传的任务 | 1~2 天 |
| `CLD-08` | **P1** | 上传中点击页面自带的“管理上传”跳转独立上传页，触发卸载清理而立即取消该上传（截图 2→截图 3 直接闭环） | 0.5~1 天（短期止血） |
| `CLD-09` | **P1** | WebDAV/Alist 上传丢弃底层已有的 `onProgress`/`signal`，进度在请求前显示 `index+1`，取消只改布尔值导致远端继续落盘 | 1.5~2 天 |
| `CLD-10` | **P1** | 文件夹拖拽上传全入口不支持；WebDAV 文件夹既不能勾选导入，服务端导入接口也拒绝 `directory` | 3~4 天 |
| `CLD-11` | **P2** | WebDAV/Alist 未导入原文件在 UI 不能移动/重命名；转存目标 Alist 静默选第一挂载根目录，无目录选择与重名策略 | 2~3 天 |
| `CLD-12` | **P2** | 侧边栏无“上传”入口、移动端导航漏“上传/下载”；云盘图标按钮约 20~22px 低于 24px 触控基线，快捷键/读屏公告不足 | 1.5~2 天 |
| `UPL-01` | **P1** | 云盘内联上传与 `store/uploads.ts` 完全割裂：同一文件出现“队列空”但服务端记录里已完成/已取消；历史无清理与分页 | 2~3 天（纳入统一队列） |
| `UPL-02` | **P2** | 独立上传页 `uploadAll` 严格串行 await；无暂停/继续、批量重试失败、清除已完成/失败、总速度/ETA 与总进度条 | 3~4 天 |
| `UPL-03` | **P2** | 去重键 `name+size` 误伤不同目录同名同大小文件；解析串行导致点“全部上传”只挑 `ready`、漏掉仍在 `parsing` 的文件 | 1~2 天 |
| `UPL-04` | **P1** | 刷新后无法恢复未完成上传（File 句柄丢失且服务端 uploading 任务只能取消）；目录增量索引在入队时提前保存导致失败文件下次永久跳过 | 2~3 天 |
| `UPL-05` | **P2** | `parseBlob(duration:true)` 在主线程串行且不可中止，封面 Blob 随队列项常驻内存，多歌手字段未规范化 | 1.5~2 天 |
| `UPL-06` | **P2** | 上传目标目录与同名冲突策略不可选；错误文案大量直接透传英文 `Error.message`，无结构化失败原因 | 1.5~2 天 |
| `LOG-01` | **P2** | `trackSource` 把所有 `r2Key` 为空的曲目归为 `upload`，收藏页“来源”列把在线网易云曲目显示成 R2 | 0.5~1 天 |
| `LOG-02` | **P2** | `SongRow` 的“从这里播放”与普通播放回调契约相同；转存菜单只对网易云显示，与后端声明的支持源不一致 | 1~2 天 |
| `LOG-03` | **P2** | 搜索 Tab `type` 与 `page` 不入 URL，详情页返回后重挂载重置为歌曲第 1 页；替换 `q` 时覆盖整个 query string；非 song 搜索能力未细分 | 1~2 天 |
| `LOG-04` | **P2** | `parseMusicTrackInput` 丢弃 `size` 等字段，在线搜索结果保存为曲库行后体积/部分源元数据退化 | 0.5~1 天 |
| `LOG-05` | **P3** | 上传元数据不读 `albumartist`、不拆分多歌手分隔符，解析阶段格式优先信扩展名（虽完成时服务端魔数会纠正） | 1 天 |
| `ENG-01` | **P2** | 上游 provider 请求不接收客户端取消信号；`providerFetch` 收到响应头就清超时，`arrayBuffer()` 全读进内存后才查大小上限 | 1.5~2 天 |
| `ENG-02` | **P2** | `SongRow` 逐行订阅完整收藏/歌单数组再 `.find`；R2/WebDAV/Alist 大目录全量 DOM 渲染无虚拟化 | 2~3 天 |
| `ENG-03` | **P3** | 网易云未入库曲每次播放前同步 HEAD 探测无短期缓存，多源接入后连续切歌会放大延迟 | 1~2 天 |
| `ENG-04` | **P2** | 安全加固：`providerFetch` 携带 Cookie 时 `redirect:'follow'` 跨域跳转面；Subsonic 内网挂载的权限与元数据 IP 防护待专项核查 | 1~2 天 |
| `ENG-05` | **P1** | `cachedGuarded` 缓存键只含 path+search 且标 `Cache-Control: public`，不含音源/账号上下文；多源接入即串源缓存污染隐患 | 1~1.5 天 |
| `ENG-06` | **P2** | `CloudDrivePage`、`LyricPanel`、`player.ts`、`AlistPanel` 职责与行数逼近/触及上限，两套上传器重复实现，部分魔数内联 | 3~5 天（随重构拆分） |
| `ENG-07` | **P3** | 注释/文档/死契约漂移：Alist“未建模”过时注释、下载并发文案过时、无消费者的字段与接口、未回写历史报告状态 | 1 天 |
| `ENG-08` | **P1** | 测试与真实闭环脱节：现有 208 条用例与全部静态门禁全绿，却漏掉共享封面账本、非网易云流/歌词 ID 与上传取消跳转 | 3~4 天（随修复补齐） |

---

## 6. 详细问题清单与逐项解决方案

### A. 数据安全与 R2 对象生命周期（`RSK-01` ~ `RSK-05`）

#### RSK-01（P0）回收站永久清除封面会硬删整曲；批量清除响应自相矛盾

- **置信度 / 工作量**：代码链铁证 / 1 天
- **证据索引**：
  - `src/worker/music/r2-trash.ts:82-91`：`if (object.trackId)` 即取曲目、先 `UPDATE music_track SET deleted_at = NULL` 再调用 `store.deleteTrack(track.id)`。
  - `src/worker/music/r2-trash.ts:26`（对照）：软删时却有 `track?.r2Key === key` 条件——作者知道只有主音频对应曲目，但恢复和清除分支漏了这个判断。
  - `src/worker/music/upload-store.ts:495-501`：封面对象注册进 `music_object` 时 `trackId: id`（非空）且 `format: 'cover'`。
  - `src/worker/music/repos/tracks-repo.ts:475-505`：`deleteTrack` 硬删歌单条目、收藏、历史、歌词与音源覆盖关系，并返回 `queuedObjects`。
  - `src/worker/music/r2-trash.ts:70-100`：循环内首次 `deleteTrack` 删除该曲全部账本行；若同一批还传入该曲另一键（如主音频+封面），第二次循环 `getObject(key, true)` 返回 `null` 并把该键加入 `skipped(missing)`，最后 `removed.push(...queued)` 又把第一个键所在批次全部加进 `removed`。
  - `tests/music-drive.test.ts`：现有回收站测试只构造纯 MP3 对象（标题含 MP3  fixture），无封面账本键用例。
- **问题与影响**：在截图 1 那种界面里，用户完全可以把一个 `.png` 封面对象移进回收站（或软删主音频时只勾选封面），然后在回收站点“永久清除”。预期是删掉一张图片文件，实际执行的是**硬删整首歌曲**：主音频 R2 对象被排入删除队列，歌单、收藏、播放历史、自定义歌词关联全部被清掉。若同时清除主音频和封面，API 响应的 `removed` 和 `skipped` 里还会出现同一个 key，前端计数和提示不可信。
- **解决方案**：
  1. 对象侧增加明确的“对象角色”判断（首阶段可直接由 SQL 联表判定 `is_primary_audio = EXISTS(SELECT 1 FROM music_track t WHERE t.r2_key = o.r2_key)`，后续再在账本显式存 `kind`：`audio` / `cover` / `lyric`）。
  2. `purgeR2Objects` 只有 `is_primary_audio` 为真时才走“曲目+文件”的显式事务清理，并且必须先明确产品语义：**“清除音频文件”不等于“删除曲目歌单历史”**。推荐：曲目行仅当该曲目是用户上传副本且没有其他播放源时才删除或转为“仅在线源”条目；歌单关联通过引用计数决定是否保留为在线可播条目，而不是静默清空。若确实要硬删曲目，确认弹窗必须列出影响数量。
  3. 封面/附属对象清除只删除该对象本身（走 `removeObject` + 引用计数检查），**绝不调用 `deleteTrack`**，也绝不 `UPDATE music_track SET deleted_at = NULL`。
  4. 先将请求的 keys 去重；按曲目分组一次性计算应删除键集，避免同一曲目在循环里处理两次；`removed` 与 `skipped` 以互斥 key 集合契约输出，并用真实返回渲染结果。
  5. 保留清理队列 `music_cleanup` 做 R2 物理删除兜底；第 100-102 行的 `catch` 应记录原始 error 上下文再抛 `ApiError`（符合铁律 2“带上下文抛出”）。
- **验收标准**：
  - 自动化：曲目 T 拥有主音频 A 和封面对象 C 两个账本行。只将 C 移入回收站并清除后：T 仍存在、`t.deleted_at` 不变、A 的 `music_object` 与 R2 字节仍在、歌单/收藏/历史不变，只有 C 被释放。
  - 自动化：A 与 C 同时进入回收站后同批清除：响应 `removed` 与 `skipped` 的 key 交集为空；若 A、C 均无其他引用，两者只各出现一次结果；若 C 被其他曲目/歌单引用，C 不被删且以明确 reason 列入 `skipped` 或 `referenced`（建议扩展 reason 联合类型）。
  - 手工：在 UI 上传一张封面，将封面移入回收站并清除，播放对应歌曲无影响，专辑封面未被删（若封面被共享则保留原封面）。

#### RSK-02（P0）`deleteTrack` 漏算 `cover_key` 与歌单封面引用，硬删曲目误删共享封面

- **置信度 / 工作量**：代码链铁证 / 1 天
- **证据索引**：
  - `src/worker/music/repos/tracks-repo.ts:423-451`：`keys` 集合先放 `row.r2_key`，再放入 `SELECT r2_key FROM music_object WHERE track_id = ?` 的**所有账本键（含封面）**；循环里对每个键只查 `music_track.r2_key` 与 `music_download.r2_key` 的引用（436-443 行），随后就 `INSERT INTO music_cleanup` 和 `DELETE FROM music_object`。
  - `src/worker/music/repos/tracks-repo.ts:453-470`：后面的 `if (row.cover_key)` 块本来写了更完整的 `coverRefs` 判断，但封面键只要在 `music_object` 里（上传封面都会注册），就已经在前面的循环被无条件推入 `queued` 了——后一段保护根本拦不住。
  - 对照已有正确实现：`src/worker/music/repos/objects-repo.ts:47-55` 的 `objectReferenceCount` 明确同时统计了 `music_track.r2_key`、`music_track.cover_key`、`music_playlist.cover_key` 和 `music_download.r2_key`。
  - 封面上传键是内容哈希共享键：`upload-store.ts:484` `musicCoverContentKeyFor({ userId, sha256, extension })`；而 `registerObject` 的 `ON CONFLICT` 会把 `track_id` 覆盖成最新一次注册者（`objects-repo.ts:16-21`）。
  - 测试盲区：`tests/music-store.test.ts:611-625` 的“leaves a shared object until the last track naming it is gone”只共享 `r2Key`（音频键），没共享 `coverKey` 并注册封面账本行；而 `597-599` 明确断言单曲目删除时 `queuedObjects` 含 `[audioKey, coverKey]`。
- **问题与影响**：曲目 A 和曲目 B（或用户歌单封面）共用同一张图片 `cover_key = K`，账本里 K 的 `track_id` 指向 A（或后来被覆盖成 B）。此时用户执行“从全部音乐移除/硬删 A”（如 `LocalMusicPage` 移除上传曲目、API `DELETE`、后台失败回滚 `upload-store.ts:639`），`deleteTrack(A)` 在账本循环里查到 K，只检查有没有别的曲目的**音频键**等于 K（永远是 0），于是把 K 放入物理删除队列。结果：**B 的专辑封面和歌单封面同时变成裂图/橙色占位**。
  - 截图 1 中 `01m5...png` 裸哈希标题与封面同名不同显示现象，正是这类账本归属与曲目生命周期脱钩的外在表现之一（`track_id` 指向已硬删曲目或单值归属被覆盖，详见 `RSK-04` 前的归属说明）。
- **解决方案**：
  1. **单一引用计数真源**：删除 `tracks-repo.ts` 循环内的手写 `track_refs/download_refs` SQL，对每个候选键统一调用已有的 `store.objectReferenceCount(key)`（或抽出一个纯 SQL 批量统计函数 `SELECT key, COUNT(...) FROM ... GROUP BY key` 一次算出本批所有键的引用，避免 N 次 SQL 往返）。注意引用计数时**排除即将删除/已标记删除的曲目与下载记录**。
  2. 区分“音频主文件”与“共享封面”：封面永不因删除某一首曲目而直接删除，只有 `objectReferenceCount`（含 `cover_key` 与歌单 `cover_key`）降到 0 才允许进 `music_cleanup`。
  3. 数据模型长期修正：`music_object` 的 `track_id` 单值字段不应代表“唯一所有者”（内容寻址对象天然多对多）。新增迁移表 `music_object_ref(object_key, ref_kind, ref_id, user_id)`（仅新增表/索引、不改历史迁移 SQL），或者首阶段不建引用表而**完全以业务表外键字段（`music_track.r2_key/cover_key`、`music_playlist.cover_key`、`music_download.r2_key`）实时聚合计算引用**，账本只负责物理大小/哈希/创建时间/回收时间。推荐后者起步更简单（符合 KISS 与 DRY），`track_id` 仅作“首个关联提示”不可作删除依据。
  4. 修复账本悬挂标题：展示封面等派生对象时若需要关联标题，应按实际引用它的 `music_track.cover_key = o.r2_key` 联表查找任一未删除曲目，而不是只按 `o.track_id` 单值 JOIN。
- **验收标准**：
  - 自动化新增核心用例：曲目 A、B 都设 `coverKey = K` 且 `music_object` 存在 `K` 的账本行（同时再让一个歌单 `cover_key = K`）；`deleteTrack(A.id)` 返回的 `queuedObjects` **不含 K**，`music_object` 中 K 仍在，`listCleanup()` 不含 K，B 与歌单封面可读。
  - 自动化：删除最后一首引用 K 的曲目且解除歌单封面引用后，K 才进入 `queuedObjects` 与 `music_cleanup`；删除后再次删除同一曲目幂等不报错。
  - 回归：原有 `music-store.test.ts:597-625` 用例在不降低断言强度的前提下通过（单曲目独占音频和封面时仍可正常清理）。

#### RSK-03（P1）回收站恢复保护不对称；删除云盘曲目对播放队列处理两极化

- **置信度 / 工作量**：代码链铁证 / 1 天
- **证据索引**：
  - `src/worker/music/r2-trash.ts:26-29` 软删主音频才软删曲目；但 `36-63` 恢复时只要 `object.trackId` 非空就执行 `UPDATE music_track SET deleted_at = NULL`（55-58 行）。
  - `CloudDrivePage.tsx:315-323`：删除（移入回收站）选中项后，如果当前播放曲目在被删列表中，直接调用 `useMusicPlayer.getState().setQueue([])` 清空**整个**播放队列。
  - 如果通过“全部音乐”或 API 移入回收站同一首当前播放曲目，队列不会被移除，直到拖动进度/切下一首才触发取流失败（曲目查询过滤软删行）。
- **问题与影响**：
  1. 场景 A：主音频 A 和封面 C 都在回收站（A 软删时曲目 `deleted_at` 被标记）。用户先只恢复封面 C，`restoreR2Objects` 也会把曲目的 `deleted_at` 清空。结果曲库里这首歌“复活”了，但它的音频文件 A 仍在回收站（`music_object.deleted_at` 非空且可能被后续清除），一点播放就报错或无声。
  2. 场景 B：用户在播放队列有 30 首歌时，去云盘删除了当前正在播放的 1 首歌，结果不是从队列移除这 1 首并顺延下一首，而是**整个 30 首队列被清空**。其他入口删除同一首则完全不清理队列，行为相反。
- **解决方案**：
  1. `restoreR2Objects` 仅在 `track.r2Key === object.r2Key`（恢复的是主音频）时才清除 `music_track.deleted_at`；恢复封面时若关联曲目仍处于回收站状态，只恢复封面文件本身不动曲目状态。
  2. 恢复主音频前检查该曲是否有其他活跃主音频或在线源冲突，保证恢复后的 `track.r2Key` 指向刚刚恢复的键（防止恢复早期旧键覆盖当前新文件引用）。恢复/软删统一走 `MusicStore` 仓储方法 + D1 `batch` 事务。
  3. 播放器 store 提供显式 `removeTracksByIds(ids: string[], options?: { keepCurrentIfPlaying?: boolean })`：删除后只把对应曲目从队列移除并修正 `currentIndex`；若移除的是正在播放项，则顺序播下一首（队列空了才停止）；其余未删曲目必须保留。
  4. 所有软删入口（云盘 R2、全部音乐上传曲目删除、回收站软删 API）共用同一“曲目可用性变更通知”钩子或前端删除成功后调用该 store 方法，避免各页面各写一套。
- **验收标准**：
  - 自动化：A、C 都软删后单独恢复 C，`track.deleted_at` 仍非空；再恢复 A，`track.deleted_at` 变为 NULL 且流路由能正常取回 A 的 R2 字节。
  - 组件/store 测试：30 首队列播放第 5 首时移除第 5 首，队列长度变 29、下一首第 6 首自动播放或处于可播状态；移除未播放的第 20 首时当前播放不中断；移除全部曲目时队列为空且播放停止。

#### RSK-04（P2）存储对象与曲库曲目的生命周期/删除文案耦合不清

- **置信度 / 工作量**：代码链 + 截图观察 / 1~1.5 天
- **证据索引**：
  - `src/client/features/music/pages/parts/CloudDriveR2Pane.tsx` 左栏标题为“已导入歌曲”（曲库实体），右栏“所有文件”（存储账本）；两栏允许同时展示同一首歌。
  - `src/shared/locales/zh-CN-music.ts` 中 `music.local.batch_remove_body` 明确写着移除上传曲目会删除 R2 文件（经全量文案扫描确认存在）。
  - `tracks-repo.ts:475-505` 硬删曲目会级联删歌单条目、收藏、历史、歌词和 `music_source_override`；软删曲目（`r2-trash.ts:26-29`）只打 `deleted_at`，二者业务后果差异很大，但 UI 入口用词相近。
- **问题与影响**：主流音乐软件普遍区分三个动作：①“从当前歌单/列表移除”（不动文件、不动收藏）；②“从音乐库移除”（去掉收藏/曲库记录，可保留云端原始文件）；③“删除云端文件/彻底删除”（释放存储空间）。当前产品在云盘、全部音乐、回收站三个地方把这三层混用，用户无法预判按下去到底丢歌单引用、丢历史还是丢物理文件。
- **解决方案**：
  1. 在产品模型层明确两套 ID 与三层动作，并在弹窗里使用固定术语：
     - **移出歌单/本列表**：只删 `playlist_item` 或清空选择，不动 `music_track` 与 R2。
     - **从音乐库移除**：删除收藏/曲库入口，若有 R2 原文件则默认保留在“云盘文件”中（或给用户复选框“同时删除云盘原文件”，默认不勾）。
     - **移入云盘回收站**：软删对象（主音频才关联标记曲目不可播，但保留歌单/收藏关系以便恢复），明确提示“N 天内可恢复”。
     - **永久删除**：仅清理无引用物理对象；若会删除曲库实体，逐行列出受影响的歌单数、收藏数、封面共享情况。
  2. 删除确认弹窗在确认前调用只读预检接口（或在列表数据已具备时本地计算 + 服务端复核）返回影响摘要：`{ tracksAffected, playlistsAffected, favoritesAffected, sharedObjectsSkipped }`。
- **验收标准**：所有删除入口文案与后端实际动作一一对应；用户选择“从曲库移除但保留云端文件”后，云盘文件仍可播放/可重新导入，而收藏列表不再出现；硬删影响摘要数量与真实级联结果一致。

#### RSK-05（P2）R2 用量与对象数口径不透明

- **置信度 / 工作量**：代码链铁证 / 0.5 天
- **证据索引**：`src/worker/music/repos/objects-repo.ts:40-44`：`SELECT COALESCE(SUM(size),0), COUNT(*) FROM music_object WHERE user_id = ?`（故意不带 `deleted_at IS NULL`），截图 1 顶部直接展示“R2 用量 42 MB / 对象数 6”。
- **问题与影响**：物理配额统计包含回收站软删对象是对的（字节确实还占着 R2），但 UI 只写“R2 用量 / 对象数”，用户看到右边 6 个对象、上传列表 2 首歌、回收站还关着，无法理解为什么 8 MB 的歌占了 42 MB。当配额满时用户不知道“清空回收站”就能立刻释放额度。
- **解决方案**：接口在原有 `quota` 上附加 `breakdown: { activeAudioBytes, coverBytes, trashBytes, objectCount, trashObjectCount, quotaBytes }`（纯增量字段，旧客户端不受影响）。UI 用量卡改成可展开提示或一行副文案：“音乐 32 MB · 封面 0.4 MB · 回收站占用 9.6 MB（清空可回收）”，配额将满时给出直达回收站清理按钮。
- **验收标准**：在存在已删对象与封面时，三项分类字节之和等于物理总用量；清空回收站后 `trashBytes` 归 0、总配额立即释放；文案在 `zh-CN-music.ts` 与 `en-US-music.ts` 同步新增并被引用。

---

### B. 多音源搜索、播放、歌词、账号与音质（`SRC-01` ~ `SRC-12`）

#### SRC-01（P1）搜索链路与 UI 硬编码网易云；多源能力接口与开关完全对普通用户隐藏

- **置信度 / 工作量**：代码链铁证（解释了用户“只有网易云”的现象）/ 3~5 天
- **证据索引**：
  - `src/client/features/music/pages/SearchPage.tsx:85`：`musicApi.search(type, term, page, PAGE_SIZE, signal)`；`163` 行 `fetchPage` 也只传 `(type, term, nextPage, PAGE_SIZE)`。
  - `src/client/features/music/api.ts:226`：`search` 方法签名没有 `source`/`sources` 参数，拼出的 URL 只带 `type/q/page/limit`。
  - `src/worker/routes/music-discovery.ts:223-233`：`/search` 通过 `providerFor(c)` 构造 provider，而 `providerFor` 未传 `source` 时默认 `'netease'`（`src/worker/music/providers/account.ts:34` `const source = options.source ?? 'netease'`）。
  - `src/worker/music/providers/account.ts:34-55` 与 `music.ts:141-147`：后端**其实已经支持**按 `source` 参数选 provider（`isMusicSourceId` 校验），只是搜索前端和搜索路由没传。
  - `src/worker/routes/music.ts:339`：存在 `/providers` 能力路由；但在 `api.ts` 里没有对应方法，客户端全局 `git grep` / 文件核查未发现任何组件请求它。
  - `src/client/features/music/components/SourcePicker.tsx:18-25`：名字叫 `SourcePicker`，但它只提供“官方源（official）/ 自定义源（custom）”两个选项，且只在 `PlayBar.tsx:397` 的当前曲目音源弹层出现——名字误导开发者以为已经有了“平台音源选择器”。
- **问题与影响**：后端的“骨架”做完了，但最后一公里没接 UI。普通用户没有任何按钮或设置项能选择网易云以外的搜索平台，也就形成了“搜索只有网易云”的直接感受。
- **解决方案**：
  1. **能力驱动、数据驱动**：新增 `musicApi.providers(signal)` 请求 `GET /api/music/providers`（检查该接口返回结构并对齐类型，建议直接返回 `{ items: Array<{ id, labelKey, enabled, capabilities, accountConnected }> }`，不要返回硬编码中文以免违反 i18n）。客户端 store `useMusicSources` 在 MusicApp 挂载时拉取一次并缓存。
  2. **搜索请求参数**：`musicApi.search` 与 `/search` 路由新增可选参数 `sources`（逗号分隔合法 `MusicSourceId` 列表，zod/手工白名单校验，限制最多 6 个、只允许 `musicSourceEnabled && capabilities.search` 的源）。不传 `sources` 时保持默认 `netease` 向后兼容，符合铁律 5 弃用/兼容原则。
  3. **单源 vs 多源协议**：第一阶段建议采用**聚合搜索端点** `GET /api/music/search?type=song&q=...&sources=netease,qq,kugou&limit=20` 返回带 `sourceErrors: Record<sourceId, string>` 的分源结果，或并行调用单源端点。考虑 Cloudflare Worker 超时和子请求配额，推荐**单源并行请求由服务端受控执行**（`Promise.allSettled` + 每源独立超时 8s），并在返回每条曲目上保留 `provider` 字段；只要一个源成功就返回 200 + 部分结果与失败源列表（仿照 `music.ts:240-253` 歌词候选的 `Promise.allSettled` 模式）。
  4. **UI 设计**：在 `SearchPage` 搜索框正下方加一行平台胶囊/复选下拉（网易云、QQ音乐、酷狗、酷我、B站、Subsonic……），支持“全部启用源”或勾选特定源；右上角“音源管理”入口跳到设置页的“音源与账号”分区。按 `capabilities.searchTypes` 禁用某平台不支持的搜索 Tab（目前能力表只有粗粒度 `search`）。
  5. **重命名避免歧义**：将现有 `SourcePicker.tsx` 保留文件名兼容导出，但 UI 文案改为“播放解析优先级（官方/自定义解析）”，新增真正的 `ProviderPicker`（平台多选器）组件，避免两个概念都叫 source。
- **验收标准**：
  - 未开启 QQ/酷狗开关时，平台选择器不展示它们（或灰显并提示“管理员未开启”）；开启后无需改代码即可在搜索页勾选它们。
  - 勾选网易云 + 一个已 mock 成功的 QQ provider 搜索“海阔天空”：网络请求带 `sources=netease,qq`；结果中同时出现 `provider: 'netease'` 和 `provider: 'qq'` 的行，每行左侧或来源列明确标注平台徽章。
  - 模拟 QQ 上游超时、网易云正常：页面仍展示网易云结果，顶部非阻断横幅提示“QQ音乐暂时无响应（重试）”，点击重试只重新拉失败源。

#### SRC-02（P2）多源开关默认值不一致且未写进 `.env.example` / 配置文档

- **置信度 / 工作量**：代码链铁证 / 0.5 天
- **证据索引**：`src/worker/music/providers/capabilities.ts:119-129`：`netease` 恒开启；`qq/kugou/bilibili` 只有 `MUSIC_ENABLE_*` 为 `'1'` 或 `'true'`（大小写兼容）才开；`subsonic` 则是 `env.MUSIC_ENABLE_SUBSONIC !== '0'`——默认就是开启。实测 `.env.example`（3669 字节）中 `MUSIC_` 变量数量为 **0**，`wrangler.toml` 中也没有这些键；README 中英文版也未搜到 `MUSIC_ENABLE_*`。
- **问题与影响**：
  - 运维想开 QQ 或酷狗，不知道有这几个环境变量（隐藏功能）。
  - 运维若配置了 Subsonic 挂载却忘了关闭 `MUSIC_ENABLE_SUBSONIC`，Subsonic 默默开启；而 QQ 配置了半天 Cookie 却因没设 `MUSIC_ENABLE_QQ=1` 返回 403 `source_disabled`，排查成本极高。
  - `account.ts:35-36` 对未开启源抛 `403 source_disabled`，如果未来前端直接传 source 而不知道该开关含义，普通用户会看到权限错误而不是“未开启”。
- **解决方案**：
  1. 统一策略建议：显式配置优先；自托管 Subsonic 已有挂载记录时视为已启用，环境变量 `MUSIC_ENABLE_SUBSONIC=0` 仍可强制关闭（保留兼容逻辑但写清优先级）。
  2. 在 `.env.example` 按铁律 4（名称、类型、默认值、说明）补齐 `MUSIC_ENABLE_QQ`、`MUSIC_ENABLE_KUGOU`、`MUSIC_ENABLE_BILIBILI`、`MUSIC_ENABLE_SUBSONIC`、`MUSIC_COVER_HOSTS` 示例；在 README 与 README_ZH 的音乐小节加一张表格说明各源默认状态、功能范围与版权边界。
  3. `musicSourceEnabled` 与 `musicSourceCapabilities` 区分“编译/部署启用状态（enabled）”和“适配器支持能力（capabilities）”，前端拿到两者组合展示。
- **验收标准**：全新按 `.env.example` 配置的部署中，运维仅修改配置即可开启 QQ/酷狗而无需重构建镜像；未配置开关的行为与文档表格完全一致；错误码 `source_disabled` 在前端映射为友好的本地化提示。

#### SRC-03（P1）非网易云官方流被网易云域名白名单拦截，播放、离线下载、转存全部断链

- **置信度 / 工作量**：代码链铁证 / 3~4 天
- **证据索引**：
  - `src/worker/music/stream.ts:54-59`：`isAllowedMusicSourceHost` 只放行 `music.126.net`、`music.127.net`、`music.163.com` 及其子域名；`fetchAllowedMusicUrl`（65-67 行）用它校验每次跳转。
  - `src/worker/music/stream.ts:230`：`const fetchSource = custom ? fetchRelayableMusicSource : fetchAllowedMusicUrl`；`256` 行 403 重试同样选择 `fetchAllowedMusicUrl`。
  - 即便走到网络失败兜底，非 custom 分支返回 `directSourceRedirect(source)`（246/264 行），而 `directSourceRedirect`（507-509 行）第一行 `const url = allowedMusicUrl(source.url); if (!url) throw sourceUnavailable('The music source address is not allowed')` —— 非网易云直接抛 502 `music_source_unavailable`。
  - `src/worker/music/download-engine.ts:416`：`const fetcher = custom ? fetchRelayableMusicSource : fetchAllowedMusicUrl` —— 后台离线下载同样断。
  - `src/worker/routes/music-drive-transfer.ts:129`：转存 WebDAV/Alist 同样写 `custom ? fetchRelayable... : fetchAllowedMusicUrl`，虽然该文件上方白名单显式声称支持 `netease/qq/kugou/bilibili/subsonic`。
  - `capabilities.ts` 中的 `proxyStream`（QQ/B站/Subsonic 为 `true`）在全音乐代码里没有任何消费者，所以并不能改变上述分支。
- **问题与影响**：即使用户手动给 `/search` 加 `?source=qq`，拿到真实 QQ CDN 直链后，播放器请求 `/api/music/media/stream/:id` 也会在发起上游请求前就因 host 校验失败，被 502 拒绝；后台下载到 R2、转存到 WebDAV 也一样失败。**唯一例外**是用户配置了自定义解析器并把优先级切到 `custom`，且曲目查询身份问题也已解决（见 `SRC-04`）——但那是另一套配置，绝大多数用户根本走不到。
- **解决方案**（安全与可用性同时满足，不可粗暴改成放行全网）：
  1. 把“来源信任模型”从“custom 布尔二值”改为明确的策略类型：
     - `official`（由各内置 provider 解析出的流）：走**按平台声明的 CDN 域名策略 + 通用公网地址防 SSRF 校验**；
     - `custom`（来自账号自定义 HTTP resolver 的流）：走现有 `fetchRelayableMusicSource`（公网 HTTPS、防内网、严格跳转校验）。
  2. 新增统一的 `fetchProviderMusicSource(sourceUrl, { providerId, init })`：
     - 先过通用安全底线：仅允许 `https:`（Subsonic 自建内网 HTTP 流按挂载配置单独走受控直连代理，不允许任意 `http:`），解析 IP 防环回/私网/链路本地（除显式绑定的用户自建 Subsonic/WebDAV 挂载目标外），禁止 URL 带 `username/password`。
     - 再做 **provider CDN 域名校验**：为 QQ 配置 `*.qq.com`/`*.qqmusic.qq.com` 等实际音频 CDN 后缀白名单、酷狗 `*.kugou.com`/`*.kugou.net` 等、B站 `*.bilivideo.com`/`*.bilivideo.cn`/`*.biliapi.net` 等（部署者可通过受校验的 `MUSIC_PROVIDER_MEDIA_HOSTS` JSON 覆盖增补，默认值为受维护常量，不含裸 `*`）。
     - 所有 302 跳转逐跳重新执行 `host + scheme + 私网 IP` 检查（复用现有 `fetchWithPolicy` 跳数上限与取消 body 机制），跳转出该 provider 允许域时直接拒绝，不降级开放。
  3. `stream.ts`（230/256 行）、`download-engine.ts:416`、`music-drive-transfer.ts:129` 统一改为使用这个入口（`custom` 分支仍走 `fetchRelayableMusicSource`），消除三处复制粘贴的三元逻辑（DRY）。
  4. `directSourceRedirect` 的浏览器 302 直连兜底同样允许已校验的 provider CDN 域名，并保留 `Content-Disposition`/防盗链头说明（QQ/酷狗直链一般允许浏览器带 `Referer` 播放，需在 E2E 验证 CSP `media-src` 放行或继续走同源代理；优先同源代理，减少跨域播放不确定性）。
  5. `upstreamHeaders`（`stream.ts:168-172`）默认 `Referer: https://music.163.com` 不要无脑发给所有 provider；改为仅 netease 默认，其他 provider 优先使用 `provider.stream()` 返回的 `source.headers`（QQ/B站已返回各自 Referer），没有返回时用平台默认 UA 而非网易 Referer（现有 `{ ...upstreamHeaders, ...source.headers }` 顺序是对的，保留 merge 但清理 base Referer）。
- **验收标准**：
  - 自动化（mock 全局 `fetch`）：当 `track.provider='qq'`、provider 返回 `https://ws.stream.qqmusic.qq.com/xxx.mp3` 时，`GET /api/music/media/stream/:id` 带 `Range: bytes=0-1023` 返回上游 206 并透传 `Content-Range`；不再返回 `music_source_unavailable`。
  - 安全测试：恶意 provider 返回 `https://evil.com/a.mp3` 或重定向到 `http://169.254.169.254/` / `http://127.0.0.1` 时被拒绝且不发出请求；自定义源 URL 仍必须满足 `fetchRelayableMusicSource` 规则。
  - 后台离线下载与 `/transfer` 转存对 mock QQ/酷狗流均能完成字节落盘，大小与哈希一致。

#### SRC-04（P1）曲目 ID 双轨与服务端 `netease` 硬编码查找：非网易云流/歌词 404、歌词并发竞态

- **置信度 / 工作量**：代码链铁证 / 3~4 天
- **证据索引**：
  - `src/worker/music/providers/qq/client.ts` 归一化时 `MusicTrack.id` 直接使用原始 `providerId`（QQ `mid`、酷狗 `hash` 等），`updatedAt = 0`。
  - `src/worker/routes/music-library-shared.ts` 的 `parseMusicTrackInput` 构造服务端输入时**不带 `raw.id`**（只提取 provider/providerId/title 等字段）；`tracks-repo.ts:255` 中 `const id = input.id ?? newId()`，于是通过 `/tracks` 保存后数据库行 `id` 是一个新生成的 nanoid，而 `provider_id` 才是 QQ `mid`。
  - `src/client/features/music/store/player.ts:199-204`：`if (!offline && track.updatedAt === 0)` 会 `await musicApi.upsertTracks([track])`，但**没有接收返回值去更新队列里的 `track`**；随后第 207 行继续使用原 `track.id`（即 `providerId`）生成流地址。`upsertTracks` 失败只 `logger.warn` 后照常继续播放（205 行后无阻断或降级标识）。
  - `src/worker/routes/music-files.ts:77`：`const localTrack = await caller.getTrack(id) ?? await caller.findTrack('netease', id)`（305/309 行下载接口也一样）；`getPlaybackTrack` SQL 也是 `t.id = ? OR (t.provider = 'netease' AND t.provider_id = ?)` 形式。若传来的 `:trackId` 是 QQ 的 `mid` 而数据库行的 `id` 是 nanoid，`getTrack` 和 `findTrack('netease', mid)` 双双落空，路由在播放前直接 404。
  - `src/worker/routes/music.ts:64-75`（`resolveLyricTrack`）、`184-188`（`/library/lyrics/:trackId`）：同样 `getTrack(trackId) ?? findTrack('netease', trackId)`，歌词候选（225 行）和应用匹配（262 行）都经过它。
  - `src/client/features/music/components/SongRow.tsx` 右键菜单里的“下载歌词/匹配歌词”可在**尚未播放、曲目从未落库**的搜索行直接点击，此时 `/library/lyrics/:id` 必查不到曲目。
  - `src/client/features/music/components/LyricPanel.tsx:220-245`：歌词面板在 `trackId` 变化时立即请求 `musicApi.lyrics(trackId)`，若比 `player.ts` 的 `upsertTracks` 先到达并收到 404，歌词请求会结束为“无歌词”状态；曲目落库后 `trackId` 字符串没变，面板不会自动重试。
- **问题与影响**：
  - 非网易云在线结果（QQ、酷狗、B站、Subsonic 第二挂载等）被解析出原始 `providerId` 放进队列后，即使客户端 `upsertTracks` 成功在数据库里生成了新行，流和歌词 URL 仍带着旧的 `providerId`，服务端因为只给 `netease` 做了 `provider_id` 反查而报 404。**这就是多音源即便能搜出来也播不了、看不了词的第二个核心断点。**
  - 网易云虽然 `findTrack('netease', id)` 能兜住，但“搜索出来立刻播放并打开歌词”存在先 404 后落库的竞态，用户看到假“无歌词”；不播放直接在搜索结果右键“匹配歌词”也会 404。
- **解决方案**：
  1. **消灭歧义 ID 语义**：在 `MusicTrack` 契约中区分 `id`（本地 `music_track` 行主键）与 `providerId`（平台曲目 ID），禁止再把原始 `providerId` 当作播放路由的唯一身份。短期兼容：为 API 提供规范的曲目键 `trackKey = musicTrackKey(provider, providerId)`（已有共享函数，形如 `qq:004...`），播放与歌词支持通过查询参数或规范化路径接收明确的 `(provider, providerId)`，例如新增非破坏端点/参数 `GET /api/music/media/stream/by-key/:trackKey`（或 `/stream?provider=qq&providerId=...` 由 `stream` 现有入口判别），服务端先按 `(userId, provider, providerId)` 找已存行，找不到时若是搜索结果允许服务端**惰性落库**（`findOrCreateTrack`）再取流。
  2. 客户端 `player.ts:201` 改为接收 `const saved = await musicApi.upsertTracks([track])`，若返回了带规范 `id` 的曲目，用返回行**原子替换队列中对应项的 `id`、`updatedAt` 等字段**（保持播放索引和当前进度不变）并基于最终解析出的流地址加载。若落库失败，只有在服务端支持按 `(provider, providerId)` 流式解析时才继续，否则给出明确错误而不是静默吞掉后必然 404。
  3. `music-files.ts`、`music.ts` 的所有 `findTrack('netease', id)` 硬编码改为通用 `findTrackByIdentityOrKey({ idOrKey, userId, fallbackProvider?: MusicProviderId })`：先按主键 `id` 精确查 → 若参数带显式 `provider` 或带 `provider:` 前缀则按 `(provider, providerId)` 查 → 仅在明确无 provider 的旧 URL 下保留 `netease` 兼容回退，并在响应头加 `Deprecation`/`Sunset`（复用 `deprecation.ts` 已有常量 `2027-03-31`）提示旧式纯数字无源 ID 将来下线。
  4. 歌词路由支持“未落库在线曲目只读歌词”：只要当前用户有权解析该 provider 的公开歌词，允许 `GET` 歌词按 `(provider, providerId)` 查询并缓存到 `music_lyric(trackKey)`，不强制要求 `music_track` 行已存在（歌词表本来就有 `track_key = musicTrackKey(provider, providerId)`，上传内嵌歌词已经是 `upload:<id>` 键模式，`music.ts:279-285` 应用匹配也用的是 `musicTrackKey(track.provider, track.providerId)`）。这样播放前点“下载歌词/匹配歌词”也可工作。
  5. 歌词面板并发治理：以 `trackKey`（而不是不稳定的行 `id`）作为歌词 effect 主键；收到 404 时若该曲目 `updatedAt === 0`（尚未确认落库），等待播放器 store 中该 `trackKey` 的落库完成信号后自动重试一次（带指数退避最多 2 次），而不是永久显示无歌词。
- **验收标准**：
  - 自动化集成：mock QQ 搜索结果（`providerId='004abc'`，`updatedAt=0`）→ 调用保存接口 → 用返回行 id 和原始 `providerId` 两种方式请求流与歌词，都能定位到同一 `(provider, providerId)` 行并拿到对应 mock QQ 流/歌词，不会串到网易云同数字 ID 曲目。
  - 自动化：全新从未收藏的网易云歌曲点播时，故意让 `/lyrics` 第一次先于 `/tracks` 返回 404，验证面板在落库完成后自动重试并成功显示歌词（无需用户切换歌曲）。
  - 手工：在 QQ 搜索结果行未播放时直接点右键“匹配歌词”和“下载歌词”，接口返回 200 和真实歌词文件而非 404。

#### SRC-05（P1）非网易云歌手/专辑链接丢平台参数，合成歌手 ID 用名字导致详情错乱

- **置信度 / 工作量**：代码链铁证 / 2~3 天
- **证据索引**：
  - `src/client/features/music/pages/SearchPage.tsx`：专辑卡、歌手卡点击通过 `navigate('/music/album/' + ...)`、`navigate('/music/artist/' + ...)` 跳转，URL 不带 `source`；歌曲链接（`SongRow.tsx:325` 等）也只对 `netease` 生成标准外链/内部链接。
  - `ArtistPage.tsx` / `AlbumPage.tsx`：调用详情接口时不带平台参数，服务端路由 `/artists/:id`、`/albums/:id` 通过 `providerFor(c)` 默认网易云查询。
  - `src/worker/music/providers/bilibili/client.ts:41`：`artists: item.author ? [{ id: item.author, name: item.author }] : []` —— 把 B 站 UP 主昵称字符串当作艺人 ID。
  - `src/worker/music/providers/subsonic/client.ts:79`：`artists: song.artist ? [{ id: song.artist, name: song.artist }] : []` —— Subsonic 响应明明有 `artistId` 字段，却把 `song.artist`（歌手名）塞进 `id`。
  - 酷狗部分搜索结果（`kugou` 归一化）和 QQ 部分专辑 ID 在各自平台是 MID（字母数字混合），丢进网易云 `/albums/:mid` 查询必失败。
- **问题与影响**：多源搜索一旦打开，用户点击 QQ 专辑或歌手，会跳到网易云详情页然后报“歌手/专辑不存在”；B 站点歌手“某 UP 主”，会去网易云搜一个歌手 ID 叫“某 UP 主”的对象，结果毫无关联。
- **解决方案**：
  1. URL 携带平台上下文：`/music/artist/:id?source=qq`、`/music/album/:id?source=kugou`（或者路径使用稳定复合键 `/music/provider/qq/artist/:id`）。详情 API `musicApi.artist(id, { source })` / `musicApi.album(id, { source })` 支持 `source` 参数并传入 `providerFor`；无参数默认 netease 兼容。
  2. 能力门控：QQ/酷狗适配器当前 `capabilities.albums = false, artists = false`（`capabilities.ts:52-53,68-69`）——这意味着即便传了 source，详情接口也不会支持完整专辑/歌手页！必须二选一并明示：
     - 方案 A（推荐补齐）：为 QQ/酷狗实现轻量 `albumDetail`/`artistDetail`（若适配器类型已定义这些方法则实现，若未定义按 adapter 契约扩展可选能力），并将能力位改真；
     - 方案 B（诚实降级）：在 `AlbumSummary`/`ArtistSummary` 与曲目 artist/album 对象上附带 `provider`，前端如果该平台 `capabilities.albums === false`，点击后改为**在搜索页打开该平台该歌手/专辑关键词的搜索结果**（或弹提示“该平台暂不支持完整歌手页，已为你搜索同名作品”），绝不跳去网易云查假 ID。
  3. 修正 B 站与 Subsonic 的 artist id：B 站若有 UP 主 `mid` 字段优先用 `mid`（否则置 `id: ''` 空 ID，前端空 ID 不渲染跳转链接，参考 `SongRow` 对无 artist.id 的处理）；Subsonic 改用 `song.artistId`（回退空字符串而非名字）。
  4. QQ `media_mid` 与 `songmid` 区分：曲目 `providerId` 固定为 `songmid`，流文件参数所需的 `media_mid` 从 `providerMeta` 读取（没有时回退 `songmid`），专辑 MID 与歌曲 MID 各自专用，不可混用。
- **验收标准**：mock 多源搜索结果后，点击 QQ 专辑在平台支持时打开 QQ 专辑详情、不支持时跳转到 QQ 平台关键词搜索而非网易云 404；B 站 UP 主无 `mid` 时不生成死链接；Subsonic 点击歌手传的是 `artistId`；URL 复制到新标签页能直接恢复对应音源详情。

#### SRC-06（P1）多平台账号/Cookie 管理断链；B 站丢弃 Cookie；Subsonic 第二挂载无法播放

- **置信度 / 工作量**：代码链铁证 / 3~5 天
- **证据索引**：
  - `src/worker/routes/music-account.ts:55-163`：只有 `/netease/qr`、`/netease/cookie`、`/netease` 等网易云专用路由；`LoginPage.tsx` 只提供网易云扫码与 Cookie 登录。
  - 对照 `src/worker/music/providers/account.ts:40-55`：`musicProviderFor` 对非 subsonic 平台已经会 `getAccountCookie(source)` 解密出 cookie，并对 `qq`、`kugou` 调用 `createQqProvider(cookie)`、`createKugouProvider(cookie)`。也就是说后端读槽位逻辑存在，但没有任何 API/UI 能把 QQ/酷狗 Cookie 写进对应槽位（只有通用存储层支持按 source 存）。
  - `src/worker/music/providers/bilibili/client.ts:112`：`export function createBilibiliProvider(_cookie?: string | null)` —— 参数名前带下划线明确表示故意不用；`account.ts:55` 辛苦传入的解密 Cookie 被直接丢弃，`search`（116 行）与 `bilibiliStream`（91 行）只用固定 `BILI_HEADERS`。B 站搜索/音频接口对未登录/无 buvid Cookie 常触发风控 412 或限制码率，这也是隐患。
  - `src/worker/music/providers/account.ts:38,63+`：`subsonicProviderFor` 固定读取“第一个 active Subsonic 挂载”（文件头注释第 5 行也写明 `reads the first active Subsonic mount`）。
  - `src/worker/music/providers/subsonic/client.ts:77` 把曲目 `providerId` 存为 `${config.mountId}:${song.id}`，`itemIdOf`（64-69 行）检查若前缀不等于当前 provider 的 `config.mountId` 就抛 `400: 'That track belongs to another Subsonic mount'`。`stream` 路由选择 provider 时只看 `track.provider`（值都是 `'subsonic'`），不看 `providerMeta.mountId`。
- **问题与影响**：
  - 用户没法在 UI 给 QQ/酷狗导入 Cookie，高音质设置（`sourceQuality.qq = lossless`）形同虚设，只能听匿名可试听的低档音源。
  - B 站即便管理员通过 DB 手动塞了 Cookie，取流也不带它。
  - 用户挂载了 NAS-A 和 NAS-B 两个 Subsonic 服务：只要搜索或浏览时短暂用到第二个挂载，或者未来开放多挂载搜索，**第二挂载搜出来的每一首歌播放时都会报“不属于当前 Subsonic 挂载”而无法播放**——因为流解析器永远拿第一个挂载去验 `mountId`。
- **解决方案**：
  1. 账号模型参数化：新增通用账号路由（保留旧 `/account/netease/*` 至弃用窗口结束，挂载 `markMusicRouteDeprecated` 符合铁律 5），例如 `/api/music/accounts/:provider`（`GET` 状态、`PUT /cookie` 手工导入、`DELETE` 解绑），`provider` 仅允许 `netease | qq | kugou | bilibili`（Subsonic 走挂载自己的凭据体系，不混用 Cookie）。QQ 可支持二维码登录（若实现）+ Cookie 导入双通道；酷狗支持 Cookie/Token 导入；B 站支持 Cookie（SESSDATA/bili_jct/buvid3）导入。
  2. 安全约束：Cookie 必须服务端加密入库（复用 `encryptMusicCookie`），GET 状态只返回掩码后的用户名/会员等级/到期时间与脱敏标识，绝不回显完整 Cookie；Cookie 字符串长度与字段白名单校验（只允许对应平台的 key，禁止 CRLF 注入请求头）。
  3. 让 B 站真正使用 Cookie：`createBilibiliProvider(cookie)` 内构造按请求合并的 headers（`Cookie: cookie` 或解析关键字段）并传给 `fetchBilibiliSearch`、播放地址、分页 API；搜索接口按 B 站当前风控要求补 WBI 签名或 buvid 初始化（实现时须用真实公开接口验证，失败明确报 `provider_risk_control` 而不是空列表冒充无结果）。修正 `capabilities.bilibili.login` 为 `true`（代表支持 Cookie 账号）或拆分 `login`（扫码登录）与 `cookieAuth` 两个能力位。
  4. Subsonic provider 按挂载上下文解析：
     - 修改 `musicProviderFor` 增加可选参数 `mountId?: string`；`subsonicProviderFor` 优先按显式 `mountId` 找该用户 `status='active'` 的挂载，找不到抛明确 `mount_not_found`。
     - 播放/歌词/详情/下载解析 Subsonic 曲目时，服务端从 `track.providerMeta.mountId` 或 `providerId` 的 `${mountId}:` 前缀提取 mountId 传给 `musicProviderFor`，彻底摆脱“永远用第一个挂载”。
     - 搜索页选择 `subsonic` 时让用户在下拉里指定搜哪个挂载（或勾选“全部挂载”后服务端按挂载分别调用 provider 并在结果中保留 mountId）。
- **验收标准**：
  - 自动化：通过 `PUT /accounts/qq/cookie` 保存加密 Cookie 后，`musicProviderFor(env, userId, { source: 'qq' })` 得到的 provider 发起 vkey 请求头中含对应 Cookie，且 `comm.uin` 与 Cookie 中 uin 一致；非 owner/他人 `userId` 读不到。
  - 自动化：B 站 Cookie 传入 `createBilibiliProvider` 后 mock fetch 断言请求头携带 Cookie。
  - 自动化：同一用户有两个 active Subsonic 挂载 `m1`、`m2`，`m2` 的曲目 `providerId = 'm2:song123'` 请求播放与歌词时，流地址指向 `m2` 的 `baseUrl` 而非 `m1`，`itemIdOf` 不抛错。

#### SRC-07（P1）音质声明与真实请求不一致：酷狗忽略音质、QQ 无损后缀/匿名 uin/假 Hi-Res 标签

- **置信度 / 工作量**：代码链铁证（映射错误）+ 高概率运行时回退（F000 `.mp3`）/ 2~3 天
- **证据索引**：
  - 酷狗 `src/worker/music/providers/kugou/client.ts:61-77`：`async function kugouStream(providerId: string)` 函数签名**根本没有 `quality` 参数**，返回里写死 `quality: 'standard'`、`level: 'standard'`；而搜索/元数据里已收集了 `hqHash`/`sqHash`（用于高品质与无损档位），却完全没在取流时用。`131-132` 行 `stream: async (providerId) => kugouStream(providerId)` 和 `downloadUrl` 都不转发 quality；但 `capabilities.ts:77` 宣称 `kugou.sourceQuality = true`。
  - QQ `src/worker/music/providers/qq/client.ts:18-25`：`hires` 映射为 `'F000'`、`jymaster` 也映射为 `'F000'`（三者全是 F000，HIRES 和母带级根本没区分）；`76-78` 行 `levels` 请求失败直接回退 `'M500'`；`84` 行请求体 `filename: [${prefix}${providerId}.mp3]` 即使是 `F000` 无损也拼 `.mp3`（QQ vkey 对 F000 通常要求 `.flac` 扩展名）；`86` 行 `comm: { uin: 0, ... }` 写死匿名 `uin: 0`、`guid: '10000'`，即便 `headers` 里带了用户 VIP Cookie，请求参数里的身份号仍自称匿名。
  - QQ 搜索结果里通常已带 `file` 信息（`media_mid`、各档大小/有无 VIP 限制），代码取流未利用 `media_mid` 构造文件名（部分 QQ 歌曲 `songmid` 与音频文件 `media_mid` 不同，直接用 `songmid` 拼文件名会拿不到 vkey）。
- **问题与影响**：
  - 用户在设置页给酷狗选“无损”或播放条切音质（`MusicSettingsPage.tsx:123-138` 已经提供按音源覆盖音质 UI），酷狗实际永远请求标准音质，属于功能虚假宣传。
  - QQ 选无损/Hi-Res 时经常因 `.mp3` 后缀或 `uin: 0` 拿不到对应 vkey，循环退到 `M500` 后返回 `quality: 'standard'`，而 UI 或标签上用户以为自己选的是无损；或 `hires` 名义请求拿到 `F000` 后标为 `lossless`，货不对板。
- **解决方案**：
  1. 统一适配器接口契约（`adapter.ts`）：`stream(providerId: string, options?: { quality?: MusicQuality, signal?: AbortSignal, meta?: MusicProviderMeta })` —— 必须显式支持第二参数并向下传递，不允许实现方悄悄吞掉 quality。
  2. **酷狗**：根据目标 `quality` 按优先级选候选 hash：无损 `sqHash`（`quality` 要求 lossless 时首选）→ 高品质 `hqHash`（exhigh）→ 普通 `hash`；请求参数 quality/br 与候选 hash 匹配；返回的 `quality` 与 `format` 必须按实际命中档位/返回格式字段写（不能写死 standard）。
  3. **QQ**：
     - `mediaMid = track.providerMeta?.mediaMid || providerId`（在模型里持久化或从 providerMeta JSON 取 `media_mid`），vkey `filename` 后缀按档位映射：`F000` → `.flac`，`M800`/`M500` → `.mp3`（若平台专用无损/Hi-Res 文件名规则不同则按实测规则）；
     - `comm.uin` 从已解密的 QQ Cookie 中解析 `uin`（去掉前导零/非数字字符，缺失才为 0），`guid` 使用稳定随机设备 ID 并按会话缓存，搜索/取流如使用 QIMEI36 设备指纹需独立持久化生成（Leno 的 `qq_core.leno` 头部与取链函数专门记录了 QIMEI36 对空壳响应的重要性，可参考，但不照搬其关 SSL 验证）；
     - 能力映射保守化：未实现 Hi-Res (`HIRES` 码) 与臻品母带专用请求前，设置页/播放条的该平台音质下拉就只列出平台真实能请求且验证过的档位（例如 standard/exhigh/lossless），不要拿 `F000` 冒充 `hires/jymaster`。
     - 回退透明度：当用户指定 `lossless` 但上游只返回 `standard` 时，响应头和 API 结果必须如实标注 `actualQuality: 'standard', fallbackFrom: 'lossless'`，UI 播放条角标显示实际码率/格式并在首次回退时轻提示一次“该曲无损不可用，已切换高品质/标准”。
  4. 字节格式核验：流响应若带 `Content-Type: audio/flac` 或头部含 `fLaC`（取流首字节校验可用代理首块检查，注意不破坏 Range 流）与声称 format 冲突时，以真实内容修正 `format`/文件名扩展名（Leno 测试里的核心原则就是“按字节头和真实扩展名判，不信标签”）。
- **验收标准**：
  - 自动化：酷狗 `quality='lossless'` 且曲目带 `sqHash` 时请求使用 `sqHash` 而非普通 hash；未登录无 sq 权限返回明确可播回退并如实返回实际 quality。
  - 自动化：QQ `quality='lossless'` 的 vkey 请求 URL decode 后 `filename` 以 `.flac` 结尾，带 Cookie `uin=12345` 时 `comm.uin` 为 `12345`（或平台要求的数值形式），使用 `media_mid` 构造文件名；`hires` 在未接入前不出现在 QQ 可选音质列表中。
  - 手工：网易云/QQ/酷狗切换音源试听同首歌时，播放条音质角标与歌曲详情里显示的编码格式一致。

#### SRC-08（P2）非网易云封面代理白名单、Subsonic 鉴权与缓存/重试问题（静态代码隐患）

> 说明：本节为**代码级静态隐患审查**，不是说用户这 4 张附件里出现了封面裂图（4 张附件均为云盘/上传/Leno 界面，没有搜索页截图）。

- **置信度 / 工作量**：代码链铁证（配置与 URL 生成错误）；具体线上失败率待浏览器 Network 验证 / 2 天
- **证据索引**：
  - 封面代理解析 `src/worker/routes/music-files.ts:407-479`（`proxiedProviderCoverResponse` / `assertAllowedCoverUrl`）：除网易云默认主机外，其他主机必须在环境变量 `MUSIC_COVER_HOSTS` 里精确匹配 host 才能通过（`.env.example` 里没有这个变量的示例）。QQ 常见封面域（如 `y.gtimg.cn`）、酷狗封面 CDN、B站 `*.hdslb.com`、用户自托管 Subsonic 的域名都不在网易云默认白名单里，未配置时返回 403。
  - `src/worker/music/providers/subsonic/client.ts:73-75`：直接拼 `.../rest/getCoverArt?id=...&size=300`，**没有带 `u`/`p` 或 `t`/`s`（用户名与盐/token 鉴权参数）**，就算域名进了白名单，Subsonic 服务端也会因未授权拒绝。同时前端 `Cover.tsx` 最终若直连该 URL，也不应把含密码哈希/token 的查询串暴露在 DOM 和浏览器历史里。
  - `src/worker/routes/music-files.ts:431-438` `coverFetchUrl`：对所有非网易 http URL 一律 `url.protocol = 'https:'`（注释说明“只升级不改缩略图”）。对公网 http 图床是安全提升，但对**只提供内网 HTTP 的 Subsonic/NAS** 会导致 TLS 连接失败。
  - `src/client/features/music/components/Cover.tsx`：`failed` 一旦因单次网络波动/502 变成 `true`，只要 `resolved` 字符串不变就永久渲染占位音符，不提供手动重试或退避重试。
- **问题与影响**：即使非网易云搜索和播放修好，列表封面也会大面积变占位图标；Subsonic 封面则因缺鉴权与私网域名白名单几乎必挂。
- **解决方案**：
  1. 封面按来源走专用安全代理，不要把 Subsonic 鉴权串下发到浏览器 `coverUrl`：
     - Subsonic `coverUrl` 在 provider 归一化时改为同源相对代理地址，例如 `/api/music/media/mount-cover?provider=subsonic&mountId=<id>&coverId=<coverArt>`，服务端按挂载 ID 读取解密凭据，在服务端拼 `u`+`t`/`s`（或 `p` token）请求封面；这样鉴权参数只存在于服务端内存，前端 URL 干净。
  2. 封面代理安全策略分层：
     - 公网 provider CDN（QQ/酷狗/B站）：默认允许各自已审计的图床域名后缀（如 `.gtimg.cn`、`.kugou.com`、`.hdslb.com`，上线前用真实 URL 样本核对完整域名列表），强制 HTTPS；
     - 用户自己的 Subsonic 挂载封面：只允许访问 `music_mount` 表中该用户已登记且启用挂载的精确 origin（自带域名绑定校验，比维护宽泛白名单更安全），允许其配置的协议（HTTP 仅当挂载 baseUrl 本身是显式配置的 HTTP 且通过内网挂载权限策略）；禁止重定向跳出挂载 origin 到非白名单域。
  3. `MUSIC_COVER_HOSTS` 补充到 `.env.example` 作为**额外追加项**而非覆盖默认图床，避免用户加了一个域名反而把默认域名弄丢（注意检查当前 `parseCoverHosts` 是覆盖还是合并，修正为“默认 ∪ 配置”并写测试）。
  4. `Cover.tsx` 对代理返回 5xx/网络错误增加一次自动延迟重试（如 2s 后，最多 1 次），在卡片悬停或占位点击时提供“重试封面”轻量按钮；`resolved` 不变但收到手动 retry 时重置 `failed`。
- **验收标准**：未配置额外环境变量时，QQ `y.gtimg.cn`、酷狗和 B 站受信任图床封面返回 200 `image/*`；未在白名单的任意域名仍 403。两个 Subsonic 挂载封面分别用各自凭据拉取成功，浏览器 HTML 源码与网络请求里看不到 Subsonic 密码或 token 参数；纯 HTTP 测试挂载封面能正常显示。模拟首次 502、二次 200 时封面自动恢复显示。

#### SRC-09（P2）能力矩阵失真与死配置：B 站歌词虚标、`proxyStream` 零消费

- **置信度 / 工作量**：代码链铁证 / 1~2 天
- **证据索引**：
  - `src/worker/music/providers/capabilities.ts:90`：`bilibili.lyrics = true`；而 `bilibili/client.ts:120` 的实现是 `lyrics: async () => ({ lyric: null, hasTranslation: false, hasWordByWord: false })`，永远不给歌词。
  - 后果直接可见于 `src/worker/routes/music.ts:235-239`：歌词候选源筛选条件是 `musicSourceEnabled && capabilities.search && capabilities.lyrics`，于是 **B 站会被当成歌词源去搜视频，列进歌词匹配候选列表**；用户选中后 `apply`（274-278 行）调用 `provider.lyrics` 得到空歌词，永远报 404 `music_lyrics_unavailable`。
  - `capabilities.ts:24,41,60,76,92,108` 的 `proxyStream` 字段在全音乐代码里除声明和常量赋值外**没有任何读取者**（kugou 写 false、其他非网易云写 true，与 stream 实际 `fetchAllowedMusicUrl` 拦截行为还互相矛盾）。
  - `qq.sourceQuality = true`（61 行）虽部分成立，`kugou.sourceQuality = true`（77 行）为虚标（见 `SRC-07`）；`subsonic.lyrics = true`（106 行）依赖 Subsonic 服务端歌词接口（部分老版本 Subsonic 无歌词端点或返回空），属于实例能力差异。
- **问题与影响**：`capabilities.ts` 文件头注释说“UI 和路由读取此表，而不是假设每个源都支持网易云的全部能力”，但表本身写得不准，消费者又太少（前端甚至没读它），造成死配置和错误引导。
- **解决方案**：
  1. 能力位单一真源校验测试：为每个 provider 写契约测试——若 `capabilities.X` 为 true，对应适配器方法必须存在且对至少一个有效测试夹具返回非“假成功”结果；反之实现未就绪则能力位必须设 `false`（B 站 `lyrics` 立即改 `false`；`sourceQuality` 在酷狗修好前改 `false`）。
  2. 将 `proxyStream` 删除（若仅为内部类型）或真正接到流策略判断里（遵循铁律 5：如果它已属于公开 API `/providers` 响应的一部分，先标记 `@deprecated` 并在 deprecation window 后删除，不在客户端发新版前保留两套矛盾含义；推荐在 `/providers` 中不再透出未消费字段）。把 `proxyStream` 这种与代码行为不一致的配置换成有意义的策略字段（如 `streamTransport: 'proxy_required' | 'direct_or_proxy'`）。
  3. 歌词候选源列表在服务端再过滤一层“有歌词能力且歌词接口非空实现”的注册标记，Subsonic 多实例情况下按当前实例 health/探测结果决定是否纳入歌词候选。
- **验收标准**：自动化断言 `bilibili` 不会出现在 `/library/lyrics/:id/candidates` 触发调用的歌词源集合中（可用 mock provider spy 统计 `search` 调用次数验证真实行为，不写源码字符串断言）；`/providers` 返回的每个能力位都有对应契约测试守护；`proxyStream` 不再作为无效配置存在。

#### SRC-10（P2）酷狗 KRC 解码后行级歌词回退逻辑可疑，可能丢原文行

- **置信度 / 工作量**：代码链静态确认，字段语义需真实 KRC 样本回归 / 1 天
- **证据索引**：`src/worker/music/providers/kugou/client.ts:96-103`：
  - `const lrc = decoded?.yrc ? '' : (download.decodeContent ?? '')`
  - 随后返回的 `lyric.lrc` 为 `lrc || decoded?.tlyric || ''` 一类回退。
- **问题与影响**：当 KRC 同时含有逐字时间轴 `decoded.yrc` 和行级文本 `download.decodeContent` 时，代码主动把 `lrc` 设为空字符串，于是 fallback 使用 `decoded.tlyric`（翻译歌词）。这会造成两种异常：
  - 有翻译时，`lrc` 字段里装的是译文行，而 `tlyric` 又是译文，前端“关闭翻译”或部分 LRC 导出路径可能把译文当原文显示；
  - 无翻译时，`lrc` 为空只剩 `yrc`，不支持逐字解析的播放器/导出功能拿到空 `.lrc`。
- **解决方案**：明确三个字段职责：`lrc` = 原文行级时间轴歌词（始终从 KRC 原文行解析生成，若只有逐字则取逐字每行的字拼接后加上句首时间生成行级 LRC），`yrc` = 逐字标签歌词，`tlyric` = 翻译。绝不把 `tlyric` 塞进 `lrc`；若无独立 `decodeContent`，从 `yrc` 行提取纯文本行合成标准 LRC。参考 `LenoMusic` 的 `lyric` 处理测试（`test_lrc_parse.leno`、`test_lyric_mode.leno`）里“原文/译文/逐字分流互不污染”的测试思路。
- **验收标准**：准备 3 份脱敏真实 KRC/QQ 歌词 fixture（①含 yrc + 原文 + 译文；②含 yrc + 原文、无译文；③纯 lrc）：断言模式 1 的 `lrc` 只含原文、`tlyric` 只含译文、`yrc` 保留逐字时间；模式 2 的 `lrc` 非空且不含 `<...>` 逐字标签。

#### SRC-11（P2）自定义 HTTP 解析源契约局限、非 owner 静默保存失败与缺少跨平台换源链

- **置信度 / 工作量**：代码链铁证 / 2~4 天
- **证据索引**：
  - `src/worker/music/providers/custom/resolver.ts:28`：`PLACEHOLDER = /\{(id|quality|title|artist|album)\}/g` —— 不支持 `{provider}`（平台标识）。
  - `resolver.ts:71-76`：强制 `https:` 且非 443 端口拒绝——内网自建的 HTTP 解析服务（如局域网本地代理）不能使用。
  - `resolver.ts:80-83`：`formatFromUrl` 只看 URL pathname 后缀猜音频格式；如果解析接口返回带签名无后缀地址（如 `/play?sign=...`）或重定向后真实文件是 FLAC，`source.format` 可能错误回落成原曲的 mp3 标签。
  - 只提取一个 URL 字符串（`responseUrlPath`），不读取返回 JSON 里常见的真实格式、码率、大小、封面或歌词字段。
  - `src/client/features/music/pages/MusicSettingsPage.tsx:421-451`：自定义解析源表单对所有人渲染并调用 `save({ customResolverUrl, ... })`；`src/worker/routes/music-settings.ts:86-93` 对 `role !== 'owner'` 强制用 `current.customResolver*` 覆盖回旧值，返回 200。专用 `PUT /settings/sources`（105-111 行，owner-only）在前端没有任何调用代码（死接口/旁路）。
  - `src/client/features/music/components/SourcePicker.tsx:18-25` 和 `settings.sourcePriority` 只表达 `official` vs `custom` 二选一，不支持“A 平台无版权自动去 B/C 平台找同曲”。
- **问题与影响**：多源共存时，自定义解析器拿到 `id` 不知道是哪个平台的歌（QQ 与网易 ID 可能同数字或都是短串）；非 owner 用户改了半天 URL，前端乐观更新后收到服务端旧值，看起来“像没保存上但又没报错”；官方源没版权/下架时没有自动跨平台找同曲能力。
- **解决方案**：
  1. 声明式自定义解析源升级：模板占位新增 `{provider}`（值传平台 id 如 `qq`/`kugou`，同时提供常见别名映射选项 `lxSource` 或 `{platform}`），模板映射支持配置“本解析器支持哪些平台”（`platformMap`）。响应 JSON 支持配置多个可选路径：`url`、`format`、`bitrate`、`size`、`duration`（优先级高于 URL 后缀猜测；URL 后缀缺失时回落响应字段再回落原 track.format，并做首块魔数修正）。
  2. 网络边界：默认继续只允许公网 HTTPS（满足安全铁律）；确需本地 HTTP 解析服务的自托管用户，提供明确的**管理员环境变量白名单**（如 `MUSIC_ALLOW_INSECURE_RESOLVER_ORIGIN` 精确 origin，默认关闭），并在 UI 明示安全风险，绝不给普通用户任意绕过内网校验的开关。
  3. 设置页权限 UI：非 owner 的自定义解析源分区直接渲染为只读摘要 + 说明“由部署所有者配置”，禁用输入框并去掉误导性的可编辑按钮；或者若产品决定允许用户配自己的解析器，则放开 owner-only 限制并解决服务端代请求任意 URL 的租户风险（不建议首阶段放开）。
  4. 多源播放回退链（与第 9 章统一）：曲目支持 `sources: Array<{ provider, providerId, quality? }>` 候选列表；播放解析按用户配置的**平台优先级链**（如 `netease → qq → kugou`）加官方/自定义偏好依次尝试，遇到无版权、无 VIP 权限、超时或上游 404/403 自动尝试下一个候选源，每次切换在 UI 非打断提示当前实际来源。
- **验收标准**：配置返回无后缀 FLAC URL 的 JSON 响应时，解析出的 `format` 取自配置 `format` 路径或首块 `fLaC` 魔数而非 mp3；`{provider}` 替换为正确源 id；非 owner 访问设置页看不到可编辑但保存无效的自定义源输入框；模拟主源无版权返回空 URL 时自动切到备选源成功播放且角标显示真实来源。

#### SRC-12（P1）缺少酷我（Kuwo）源；参考 Leno 时须认清咪咕未实现、聚合站非官方的事实

- **置信度 / 工作量**：代码与 Leno 源码双证 / 酷我 4~6 天；咪咕另计 4~6 天
- **证据索引**：
  - 当前 Inkstone `MusicSourceId`（`capabilities.ts:9`）只有 `'netease' | 'qq' | 'kugou' | 'bilibili' | 'subsonic'`，**没有 `kuwo`**。
  - `LenoMusic/dl_engine.leno:102-110` `sources()` 注册表：
    - `kuwo` 酷我（启用 `"1"`，排第一位，说明为官方 `mobi.s` 取链 + 搜索 MINFO 档位）；
    - `netease` 网易云（启用）；
    - `kugou` 酷狗（启用）；
    - `qq` QQ音乐（启用）；
    - `migu` 咪咕（**启用标志 `"0"`，说明为 `"待移植"`**）——与截图 4 中咪咕复选框灰置完全对应；
    - `yinyueku` 音乐库（启用 `"1"`，但 `108` 行说明“聚合站 api.php，列表体积要逐首取直链探出来”，`417-423` 行注释实测单次 POST 12~16 秒、20s 超时常截断为 0 条，特意放宽到 35s）。
- **问题与影响**：
  - 用户特别要求“参考 LenoMusic 增加更多音源”，其中 Leno 默认勾选的第一主力源**酷我**在当前仓库完全缺失；而截图里勾不上的咪咕如果团队误以为“把 Leno 的 migu 文件拷过来就行”，会发现 Leno 里根本没有现成实现。
  - “音乐库（yinyueku）”属于第三方聚合解析站，稳定性差、接口延迟高，还可能绕过平台版权/会员限制。把它当官方源默认打包进 Inkstone 会带来合规风险、外链失效与 Worker 超时风险。
- **解决方案**：
  1. **P1 新增酷我 `kuwo` 适配器**：严格按本仓库 `MusicProvider` 适配器模式新建 `src/worker/music/providers/kuwo/{client.ts,normalize.ts}`，纳入 `MusicSourceId`、`SOURCE_CAPS` 和开关 `MUSIC_ENABLE_KUWO`（默认策略按产品定，建议与其他新源一致需显式开启并在 UI 可见）。接口调研以酷我可公开验证的搜索/歌词接口为准，不依赖随时会失效的个人中转站。
  2. 吸收 Leno 在酷我上沉淀的**防御性解析经验**（这是它源码里最有含金量的部分）：
     - 尺寸/码率字段容错：Leno `kuwo_core.leno:100-125` 记录了 `MINFO` 的 `size` 存在 `"43.64Mb"`、`"137.6Kb"`（千字节不能按 MB 算）、`"zpMb"`（非数字占位）等脏值，一旦直接解析浮点就会把整个搜索炸空。实现时必须写容错 parser，单字段脏值只降级该字段为 null，绝不让单条坏数据让整个搜索 500。
     - 逐字时间标度：Leno `test/test_lrc_parse.leno:152-168` 记录了酷我逐字 `[kuwo:N]` 标签的八进制标度规则（例如 `[kuwo:110]` 按八进制是 72，对应缩放参数 `a=7, b=2`；`[kuwo:0]` 需回退默认值防除零）。新增 `kuwo` 歌词解析时必须内置这组测试向量，保证逐字歌词不错位。
  3. **咪咕 `migu` 放第二阶段（P2）**：作为全新适配器独立立项与实测，搜索、歌词、取流逐项验证版权与登录态边界；未完成前不要在 UI 放一个假复选框（Leno 灰置了但用户会以为是配置问题）。
  4. **第三方聚合站（yinyueku 类）**：不内置为默认平台；如用户确有需要，通过第 9 章的“自定义声明式解析源”由部署者自行配置并承担合规/稳定性责任，界面明确标注“第三方自建端点，稳定性与版权由使用者确认”。
  5. 命名与展示：新源加入 `MusicProviderId`（`src/shared/music/model.ts`）需同步更新所有 `switch`/穷尽性检查、`musicTrackKey`、i18n `zh-CN-music.ts` + `en-US-music.ts`（并运行 `i18n:check`）、数据库 `provider` 字段校验长度白名单（不要对 SQLite TEXT 做修改历史迁移式的约束变更）。
- **验收标准**：开启 `MUSIC_ENABLE_KUWO=1` 后平台选择器出现“酷我”，搜索、歌词（含普通 LRC 和 `[kuwo:N]` 逐字标度）、可播放公开曲目直链与封面均走通；`MINFO` 解析器单测覆盖 `43.64Mb`、`999.06Kb`、`zpMb`、空串、负数与极大数字六种输入，任何一种都不会抛出导致搜索整体失败；UI 不出现写着“咪咕”却永远不可用的占位选项，除非真实适配器已完成并通过测试。

---

### C. 云盘文件管理（WebDAV / Alist / R2）UI 与功能逻辑（`CLD-01` ~ `CLD-12`）

#### CLD-01（P1）R2 缺少重命名、移动、虚拟文件夹、单文件删除与目录管理全套接口和入口

- **置信度 / 工作量**：代码 + 截图 1 铁证 / 4~6 天
- **证据索引**：
  - 截图 1：R2 视图每行只有左侧一个复选框和最右侧一支铅笔；右栏空白处/列表头没有任何“新建文件夹/上传/刷新目录树”操作，顶部操作只有全局的“选择文件、选择文件夹上传、上传、刷新”。
  - 面包屑组件（`CloudDrivePage` 中路径展示按钮）在 `source !== 'webdav'` 时设置 `disabled` 且仅展示静态根节点——用户一旦未来有了 R2 目录也无法在 R2 下前进后退。
  - 路由 `src/worker/routes/` 下与 R2 直接相关的只有分页列表 `GET /drive/r2`（`music-drive-r2` 路由，默认 100、上限 500）、回收站软删/恢复/清除（`/drive/r2/trash*`）；`music-drive-transfer.ts` 中虽然有 `/cloud/move`，但 `25-32` 行明确检查 `source === 'webdav' || source === 'alist'`，其他抛 400 `'Only WebDAV and Alist tracks can be moved'`。
  - 对照 WebDAV 前端还有 `CloudTrackMoveDialog`（移动弹窗）但只针对已导入 track 且经 `/cloud/move` 受限路径。
- **问题与影响**：用户点名“连基本的 CRUD 功能都不全，不能删除、重命名，等等”，这句话完全准确：
  - **Create**：只能往根目录（`R2` key 扁平前缀）塞音乐文件，不能建文件夹/专辑目录归类，不能新建文本歌单目录文件。
  - **Read**：分页 + 文件名列表可看，但封面平铺、字段不对齐、无目录层级浏览（见 `CLD-04/06`）。
  - **Update**：没有任何文件重命名/移动到其他目录的 API 与按钮。唯一的铅笔按钮调用的是**曲目元数据编辑**（修改 `music_track.title/artist/album`），并不是重命名 R2 文件名！而封面的 `trackId` 已被硬删或指向别的曲目时，点铅笔还会直接报“曲目不存在”或编辑到错误的曲目上。
  - **Delete**：单行没有删除按钮，必须先勾选行复选框，再去顶部批量条点“回收站”；这对只想删掉一个传错文件的用户来说心智负担很重。
- **解决方案**：
  1. **明确“改文件名”与“改曲目信息”的区别**：右键菜单/更多菜单必须同时分开两项：“重命名文件”（改云端文件名/目录名）与“编辑歌曲信息”（改曲库 `title/artist/album` 标签，且只有关联了有效曲目 ID 才可用，封面/歌词文件不显示此菜单项）。
  2. **R2 重命名与目录移动推荐“元数据优先”方案**（兼顾 R2 不可变 key 特性与播放不断链）：
     - 给 `music_object` 新增可空列 `display_name TEXT` 和 `folder_path TEXT NOT NULL DEFAULT ''`（通过**新建增量迁移文件**添加，绝不改已应用迁移），并加 `(user_id, folder_path, display_name)` 索引。
     - R2 物理 key 在上传时可继续用内容哈希或原始名唯一键保证去重和寻址稳定；列表“文件名”展示 `display_name ?? 从 r2_key 提取的 basename`。“重命名”只改 `display_name`（服务端校验非空、长度 ≤255、不含控制字符、`/` 与 `\` 路径分隔符按文件名禁掉或明确解析）。“移动到文件夹”只改 `folder_path`（规范化去掉前导/尾随斜杠、禁 `..` 段、防止移入自身子树），**不改 `r2_key`**——因此 `track.r2Key` 不变化、播放 URL 不失效、分片 ETag/Range 不受影响！
     - 若产品坚持物理 key 也要改成对应名字，必须走异步“复制对象到新 key → 校验字节数 → 更新所有引用 `r2_key` 的事务 → 旧 key 入清理队列”流程（成本高、易断引用，首版不推荐，见第 10 章对比表）。
  3. **虚拟目录模型**：`folder_path` 用 `'/'` 分隔的相对路径字符串即可表达树形目录，不必维护额外文件夹实体表；提供 `POST /drive/r2/folders` 校验并规范化目录路径（空目录通过一条零字节的 `.keep` 目录占位账本或独立轻量目录标记记录保留，列表时合并）。列表 API `GET /drive/r2?dir=<folderPath>` 只返回**当前目录直接子级**的文件与子目录汇总，像网盘一样有层级面包屑导航。
  4. **单行与批量 API 统一**：所有删除统一收敛为“移入回收站”（软删 `POST /drive/r2/trash` 接受 1~200 个 key）作为正常列表唯一删除入口；恢复 `POST /drive/r2/trash/restore`、永久删除 `POST /drive/r2/trash/purge`（清理队列物理删除）。重命名 `PATCH /drive/r2/objects` body `{ key, displayName }`（批量移动 `POST /drive/r2/move` body `{ keys, targetDir }`）。请求体一律用 JSON `key` 字段传键值，避免把含 `/` 的 R2 key 拼进 URL path 产生编码/路由匹配坑。
  5. **前端入口补全**：R2 面包屑放开 `disabled`，支持点击上级/任意祖先目录返回 + 键盘左右方向键按目录层级导航；R2 面板工具栏新增“新建文件夹”“上传到当前目录”（当前已固定传给 `r2KeyPrefix`，补上目录选择弹窗或自动跟随当前 `dir`）与“视图切换（列表/网格）”。
- **验收标准**：
  - 集成测试：创建 3 个目录层级 `摇滚/国语/经典`，分别上传同名 `demo.mp3` 到不同目录互不冲突；重命名 `a.mp3` 为 `b.mp3` 后列表显示新名且 `track.r2Key` 与 `/stream` 播放地址保持不变；移动到另一文件夹后从旧目录消失、在新目录出现。
  - 组件测试：选中 2 个文件点行内“更多 → 重命名”弹窗输入后调用 PATCH 接口并更新列表；封面行的“编辑歌曲信息”菜单不显示或禁用，不再因脏 `trackId` 报 404；R2 面包屑各级按钮可点击返回。

#### CLD-02（P1）R2 行交互贫瘠、封面错误挂“编辑歌曲信息”铅笔，缺行内播放与下载

- **置信度 / 工作量**：代码 + 截图 1 铁证 / 2~3 天
- **证据索引**：
  - `src/client/features/music/pages/parts/CloudDriveR2Pane.tsx`：行尾操作区仅有一个铅笔图标按钮，点击回调 `onEdit` 打开 `EditTrackDialog`（曲目信息编辑弹窗），对 `entry.trackId` 存在就传，封面行因为 `registerObject` 给封面也填了 `trackId` 而照样显示铅笔。
  - `objects-repo.ts:75-77`：`LEFT JOIN music_track t ON t.user_id = o.user_id AND t.id = o.track_id` 只按 `track_id` 关联，所以截图 1 里会出现 `01m5v...png` 哈希名那一行竟然有“封面”徽标还可能有铅笔，而另一首真正歌名开头的 `COVER` 行也并列显示——用户根本看不出哪张封面属于哪首歌。
  - R2 行没有任何 `<button>` 可点击播放/预览（只有 checkbox 和铅笔可聚焦/点击），点击行文字空白处没有任何反应；也没有“下载到本机”按钮（`musicApi.driveR2DownloadUrl` 已在 API 层存在，却没在行菜单暴露）。
- **问题与影响**：云盘里的音乐文件**不能直接点文件名播放试听**（需要先点“导入为曲目”进入曲库才能播），传错歌想先听一下再决定也不行；用户看着满屏 `COVER` 和 32 位哈希文件名，无法把封面和歌对应起来，也不知道为什么图片文件旁边有个“编辑歌曲信息”的铅笔。
- **解决方案**：
  1. 行主体（文件名区域）用原生 `<button type="button" className="...text-left">`（不用 `div + onClick`，遵守铁律 10）触发：
     - 音频/视频格式（后端魔数/扩展名确认）：点击直接行内试听（支持预览未导入文件：播放器支持临时云盘 R2 流源 `source: 'r2'` 或专用预览流路由 `/drive/r2/stream?key=...` 带鉴权，不必先写进 `music_track`）；或单击选中行、双击/点击播放按钮播放（Web 端建议单击文件名直接播放预览 + 行首显示悬停播放键，符合云音乐云盘心智）。
     - 非音频（封面/歌词）：点击打开轻量预览弹窗（图片大图 + “所属歌曲”列表链接；`.lrc` 文本预览，纯文本转义渲染，严禁 `innerHTML`）。
  2. 修正封面的行展示：封面行名称优先展示“所属曲目名 - 封面”（用 `music_track.cover_key = o.r2_key` 反查真实引用者标题，查不到才显示原文件名），缩略图直接渲染该图片（`Cover` 组件指向 R2 对象地址），图标区分 `Music` / `Image` / `FileText`；对封面/非音频文件**隐藏“编辑歌曲信息”**，改为“查看所属歌曲 / 用作曲目封面 / 下载图片 / 删除”。
  3. 每行右侧固定提供：播放/暂停按钮（音频）+ 下载按钮 + 更多菜单按钮（`<button aria-label="更多操作">` 触发 DropdownMenu），并支持鼠标右键在整行弹出同一个菜单（监听 `onContextMenu` 时 `preventDefault()`，确保键盘 `Shift+F10` 与 `ContextMenu` 键同样能打开该菜单）。菜单项：
     - 音频：播放 / 下一首播放 / 加入歌单（子菜单）/ 导入或关联到曲库 / 重命名（F2）/ 移动到… / 编辑歌曲信息（仅有曲目关联时）/ 下载到本机 / 移入回收站（Delete）。
     - 封面/其他：预览 / 查看引用它的歌曲 / 下载到本机 / 重命名 / 移入回收站（Delete）。
  4. 列表多选支持 `Shift + 点击` 连续范围选择（记录最后点击索引 `anchorIndex`），`Ctrl/Cmd + A` 在列表容器聚焦时全选当前筛选结果（不要劫持浏览器全局当焦点在输入框时）。
- **验收标准**：点击 R2 音频文件名无需导入即可在播放器预览播放；封面行直接显示缩略图与所属歌曲名，右键菜单没有“编辑歌曲信息”；键盘 Tab 能遍历行操作按钮，`F2` 在选中单行时打开重命名弹窗，`Delete` 打开“移入回收站”确认（不会直接永久删除）；菜单 ESC 关闭且焦点归还触发按钮。

#### CLD-03（P1）R2 批量功能只有回收站/导入/清空；跨页残留选择与无半选态导致误操作风险

- **置信度 / 工作量**：代码 + 截图 1 铁证 / 2 天
- **证据索引**：
  - `CloudDrivePage.tsx:407`：`const r2Selected = r2Entries.filter((entry) => selectedKeys.has(entry.key))`（当前页子集）。
  - 截图 1 底部批量条：显示“已选 1 项”，按钮只有 `已导入 0 · 刷新`、`回收站`（软删）、`清空`（清空选择）；没有批量加入歌单、批量下载、批量移动、批量导入、批量重命名（可选高级）等。
  - 选择集清空时机：仅在切换 `source` 或 `path`（`useEffect` 里 `setSelectedKeys(new Set())`）时清空；**R2 翻页（`r2Page` 改变）或输入关键词筛选时 `selectedKeys` 不会清空**。表头/工具栏全选按钮是简单的三态二元切换（`checked = r2Selected.length === filteredR2Entries.length && > 0`），原生 `<input type="checkbox">` 未设置 DOM `indeterminate` 属性，部分选中与全选 visually 难以区分，且跨页全选逻辑容易把不可见旧选中项一起执行“回收站”。
  - `CloudDriveParts.tsx:74` `SelectionBar` 的 `deleteLabel` 与按钮样式：批量“回收站”只是普通次级按钮样式，和同条上的“清空”视觉权重接近。
- **问题与影响**：用户在第 1 页勾选了 5 首歌，翻到第 2 页又勾选 2 首，屏幕上只看到“已选 7 项”但第 2 页只勾了 2 个勾，再点“回收站”会把第 1 页看不见的 5 首也删掉（且没有列出明细预览）。反过来想批量把 20 首歌加入一个歌单或移动到文件夹，没有任何批量入口。
- **解决方案**：
  1. 明确**选择语义范围并彻底简化心智**：首版推荐“选择只在当前已加载列表（或当前查询结果集）内有效”——切换 `dir`、翻页、`q` 搜索、排序、来源时**显式清空选择并弹非阻断提示**（或者提供显式持久跨页选择模式，但必须在浮动选择栏常驻一个可点击展开的“查看已选 N 项”抽屉，能逐个取消不可见项）。首版从 KISS 与安全出发推荐前者 + 展开已选清单抽屉。
  2. 表头复选框用 `ref={(el) => { if (el) el.indeterminate = selectedCount > 0 && !allPageSelected }}` 同步 DOM `indeterminate`（React 不自动管理该属性），`aria-label="选择本页全部文件"`，旁边用文案写明“已选 X 项 / 当前筛选共 Y 项”。
  3. 浮动批量工具栏（选多项时从列表底部浮起，不推挤列表内容）按选中项构成**动态显示可用操作**：
     - 包含音频：`导入到曲库`、`加入歌单…`、`移动到…`、`下载`（浏览器多文件下载打包或逐个触发，建议后端打包流/前端 JSZip 需评估依赖铁律——不新增依赖时改为逐个触发浏览器下载并提示浏览器允许多文件下载权限）；
     - 全部选中项（文件类型无关）：`移入回收站`（危险色样式 + 二次确认弹窗列出前 5 个文件名与总数）；
     - 全选状态下若用户希望“选中全部匹配搜索结果（跨页）”，提供网盘标准交互：“已选择本页 N 项 [选择全部 M 项搜索结果]”链接，一旦选了跨页集合，操作走服务端按 query 条件筛选或传明确 key 集合并二次确认。
  4. 移动、回收站、恢复、清除等批量接口**返回逐项结果 `{ succeeded: string[], failed: Array<{ key, code, message }> }`**，前端批量结束后用 Toast/结果 Modal 展示“成功 18 项，失败 2 项（查看原因）”，而不是粗暴地成功后全清空/失败后全保留。
- **验收标准**：第 1 页勾选后翻到第 2 页不会出现无提示的不可见选中残留（或跨页抽屉可见）；部分选中时表头 checkbox 的 `indeterminate === true`；批量操作返回部分失败时提示精确到哪几个文件失败及原因；点击“移入回收站”确认弹窗能列出待删文件名，确认后只删这 N 项。

#### CLD-04（P2）云盘双栏布局信息重复、废列占位、右栏无表头对齐；移动端双内嵌滚动

- **置信度 / 工作量**：代码 + 截图 1/2 铁证 / 3~4 天
- **证据索引**：截图 1、截图 2；`CloudDrivePage.tsx` 中主网格类名 `grid-rows-2 lg:grid-cols-2`（上下两栏在窄屏、左右 1:1 两栏在宽屏）。
- **UI 具体问题**：
  1. **左右重复**：截图 1 左栏“已导入歌曲”第一行是《披星戴月的想你》，右栏“所有文件”前三行全是同一个《披星戴月的想你》音频文件（同尺寸重复行）加一堆 `COVER` 和裸哈希 `01m5...png`。用户在窄半屏里看两遍同样内容，真正的“管理文件”目标（右栏）只分到一半宽度，导致文件名、大小、格式列全部挤压换行。
  2. **废列占位**：左栏表头有“标题 / 歌手 / 专辑 / 权限”四列，其中“权限”（`music.songlist.access`，实为歌单权限文案复用到云盘曲目表）对云盘文件恒显示 `—`，白白吃掉约 12% 宽度；“大小”列在移动端宽度下被挤出或挤压标题。
  3. **右栏无表头**：右栏“所有文件”没有列标题栏，条目左侧 checkbox 之后直接是名字，右侧悬浮标签（`MP3`、`COVER`）和大小分布不固定，扫视困难；选中项高亮仅是浅底色，行与行之间密集。
  4. **双面板同时上传/回收站状态冲突**：当右栏打开回收站时（`showTrash`），右栏变成内联回收站列表，左侧仍是“已导入歌曲”，用户想对比“刚删掉的文件”和“左栏已导入歌曲”同时被占位挤窄，而且左侧行与右栏文件之间没有任何同步选中联动。
  5. **响应式嵌套滚动**：左右两个容器各自带 `max-h` 与 `overflow-y-auto`，在移动端窄屏上下堆叠（`grid-rows-2`）时页面滚动 + 两个面板内部滚动三层嵌套，手指滑动极易卡在错误的内滚动区，拖文件经过面板边缘时触发非预期滚动或 `dragleave` 闪烁导致遮罩消失。
- **解决方案**（给出明确的目标布局结构，详见第 10.1 节 ASCII 线框图）：
  1. **改为“主视图 + 顶部标签切换 + 左侧窄目录树（桌面端）”的网盘标准布局**：
     - 桌面宽屏（≥1024px）：左 200px 目录树/分区导航（`全部文件` / `音乐` / `封面与附件` / 文件夹树 / `回收站`），右侧剩余全部宽度作为**单一主内容区**。主内容区顶部用分段控件（Segmented Tabs）切换 `云盘文件` 与 `已导入曲库` 两个视角（如果保留对比需求，提供“并排对比”高级开关默认关闭），绝不再默认同时铺两个各占一半宽度、内容还重复的卡片。
     - 回收站改为全宽 Drawer 或独立子路由视图（`showTrash` 不再是挤占半栏的内联列表），有自己的面包屑/标题“回收站 · 占用 XX MB”、批量恢复、批量永久删除、清空回收站。
  2. 移除云盘曲库表中的“权限”列（它属于歌单协作语境，云盘无意义）；如果保留“已导入”标签视图，列统一为 `选择框 | 封面+歌名(歌手) | 时长 | 大小 | 格式 | 导入状态 | 操作`，全表统一表头网格模板，右对齐数字列（大小/时长）使用 `tabular-nums` 等宽数字。
  3. 移动端（<768px）：单列表全宽、隐藏次要列（大小合并成副标题小字 `MP3 · 9.6 MB`），只保留外层页面一个滚动容器，行列表不设固定像素内 `overflow-y`；底部操作放安全的底部浮动操作栏（避开 `safe-area-inset-bottom`）。
- **验收标准**：1440×900、1280×800、768×1024、390×844 四个视口 Playwright 截图对比：宽屏主列表宽度占比 ≥70%（无并排两个重复文件列表）；列表不再出现“权限”列；390px 宽度下无横向滚动条（`document.documentElement.scrollWidth <= window.innerWidth`）、页面只有一个纵向滚动容器、触摸滑动文件列表不触发内部面板独立滚动。

#### CLD-05（P2）回收站功能残缺：只拉第一页、无批量恢复/清除/清空、图标与危险样式不分

- **置信度 / 工作量**：代码铁证 / 2~3 天
- **证据索引**：
  - `CloudDrivePage.tsx` 拉回收站列表时固定取第 1 页、limit 500（无分页加载更多按钮）。
  - `CloudDriveR2Pane.tsx` 回收站分支：每行只有单个“恢复”和“永久清除”两个小图标按钮，所有文件（包括 `.png` 封面）统一渲染 `<Music>` 音符图标；批量条在回收站模式下只提供“清空”（指清空选择）而没有“批量恢复/批量永久删除”。
  - 永久清除按钮样式：仅灰色文本/图标 hover 变色，没有使用项目的 `variant="danger"`（项目里 `Button` 组件支持 `variant="danger"`，`ConfirmDialog` 也存在但此处的视觉 affordance 极弱）。永久清除确认弹窗存在（值得肯定，遵守了铁律 11 没用原生 `confirm`），但正文只写通用提示，没有明确列出“包含 N 个封面/M 个音频，是否影响原歌曲”。
- **解决方案**：
  1. 回收站独立视图补齐：分页或无限滚动（游标 `cursor` 避免大量删除后页码漂移）、全选/半选、浮动批量操作栏提供 `恢复所选`、`永久删除所选`（danger）、`恢复全部`、`清空回收站`（danger + 输入确认或强确认 Modal）。
  2. 每行用对应 MIME/扩展名图标（音乐/图片/文本），副标题展示“原目录 / 原文件名 · 大小 · 删除时间 · 剩余保留天数”（服务端响应补充 `deletedAt`、`purgeAfter` 字段；保留天数提为具名常量并写入文档）。
  3. 永久删除按钮统一使用 `Button variant="danger"` 或 `text-danger` 设计令牌色，回收站批量条固定在底部并显示预计释放空间 `将释放 XXX MB`。
  4. 针对 `RSK-01` 修复后的语义，确认弹窗分两种文案：纯封面/无曲目引用文件写“永久删除这 N 个文件，不可恢复”；含主音频时额外写“关联曲目 M 首将从曲库移除（或解除云盘播放源）”，绝不悄悄级联。
- **验收标准**：放入 600 个对象到回收站时能分页/滚动加载完全部；多选后点批量恢复只恢复选中项，批量永久清除只清除选中无引用项；危险按钮通过 computed style 对比度与主题 danger 令牌一致，读屏可朗读“永久删除，危险操作”。

#### CLD-06（P2）R2 搜索只搜当前页且文案夸大；缺排序、类型筛选与网格视图

- **置信度 / 工作量**：代码 + 截图铁证 / 2~3 天
- **证据索引**：`CloudDrivePage.tsx` 中 R2 筛选通过 `r2Entries.filter(...)` 对当前页已返回条目做 `title/toLowerCase` 子串匹配，而顶部搜索输入框 placeholder 文案写的是“搜索已导入歌曲和云盘文件”（截图 1 顶部搜索框可见），严重误导用户以为能全局搜 R2。
- **问题与影响**：R2 里有 800 个文件，第 1 页 50 个，用户搜第 600 个文件的名字提示“无匹配文件”，实际上文件就在第 12 页。也无法按“只看音频（隐藏所有封面）”、按大小从大到小、按上传时间排序。截图里 20GB 空间用户传几千首歌后根本找不到文件。
- **解决方案**：
  1. **服务端搜索与筛选**：扩展 `GET /drive/r2` 查询参数 `q`（服务端 SQL 对 `COALESCE(display_name, 从 key 提取的名称)` 和关联曲目 `title/artist` 做 `LIKE ?` 转义参数化匹配，限制最小长度或防抖 300ms）、`kind`（`all | audio | cover | other`，默认列表可设 `all` 但提供一键“隐藏封面”过滤，或者按产品推荐默认只显示音乐/目录，封面收进“封面与派生文件”开关——与第 10 章产品模型对齐）、`dir`（当前目录）、`sort`（`name | size | created_at | artist`）、`order`（`asc | desc`）。
  2. **分页完整化**：返回 `{ items, total, page, pageSize, hasMore }`，底部分页栏显示“共 N 个文件 · 第 X / Y 页”，提供上一页/下一页/页码输入跳转；改变 `q`/`kind`/`sort` 时重置回第 1 页并取消当前页进行中加载请求（用 AbortController 防慢响应覆盖新结果）。
  3. 顶栏搜索 placeholder 按当前激活的数据源和范围准确写文案：在 R2 文件视图写“搜索云盘文件名或歌曲名”，切到“已导入”Tab 写“搜索已导入曲库”；搜索无结果时区分“全局确实没有”和“当前筛选条件过严（清除筛选）”。
  4. 提供列表视图 / 封面网格视图切换（网格视图对封面与音乐卡片很直观，卡片必须有语义 `<button>` 与文件名文本，不能只靠背景图）。
- **验收标准**：构造 120 个对象、目标在第 100 个，在搜索框输入目标文件名（300ms 防抖后）能从服务端全局搜出并跳到对应项；切到“只看音频”后所有封面行消失且 `total` 同步减少；清空搜索恢复完整列表；中文与英文 placeholder 各自准确。

#### CLD-07（P1）云盘局部上传被路由浏览、切来源、切目录、拖新文件、切 Tab 静默取消

- **置信度 / 工作量**：代码链铁证 / 1~2 天（根治见统一上传队列）
- **证据索引**（全部在 `src/client/features/music/pages/CloudDrivePage.tsx` 与 `AlistPanel.tsx`）：
  - `93` 行：`startUpload` 开始新一批上传前先调用 `cancelUpload()`（把上一批还没传完的队列直接取消）。
  - `114` 行：`goToPath(next)`（用户点击目录下钻）第一行调用 `cancelUpload()`。
  - `120-122` 行：`useEffect(() => () => cancelUpload(), [source, path])` —— 只要用户在左侧切换到 WebDAV、R2、Alist，或者在 WebDAV 里进入任何子文件夹，正在上传的文件立刻被取消！
  - `124` 行：组件卸载 `useEffect(() => () => cancelUpload(), [])` —— 用户切去歌曲页看一眼歌词、点“管理上传”跳页、按浏览器后退，全部触发取消。
  - `419` 行：页面上方来源切换 Tab 按钮 `onClick` 里再次显式 `cancelUpload()`。
  - 搜索输入 `setKeyword`（WebDAV/Alist 过滤改变列表）虽不直接 cancel，但用户改完搜索再传、或目录切换必 cancel；`AlistPanel.tsx:285-293` 也在目录/搜索条件变化时中断上传状态。
- **问题与影响**：这是云盘上传**最反直觉的缺陷之一**：用户往 WebDAV 里传一个大专辑（20 个 FLAC，需要 3 分钟），觉得等得无聊，去旁边的 R2 标签看一眼，或者进入子文件夹看看传到哪了，上传就悄无声息地被取消了！没有弹窗问“确定要取消上传吗？”，也没有明确的已取消原因说明。在软件工程上，这是把“上传任务的生存期”错误地绑定到了“浏览目录组件的挂载生命周期”上。
- **解决方案**：
  1. **核心架构修复**：上传任务一律托管到**应用级全局上传 store**（`useMusicUploadStore`，与 `MusicApp` 同生命周期，路由切换和目录浏览不会销毁它），上传控制器（`AbortController`、分片会话 `uploadId`、已完成分片游标）保存在模块级或 store 内部 ref/Map，**绝不放在 React 页面组件的 `useState`/`useRef` 卸载清理里**。
  2. `CloudDrivePage` 里删除所有浏览路径触发的 `cancelUpload()`（去掉 114、120-122、419 行与卸载自动取消；`unmount` 最多只断开 UI 订阅，不动后台 Promise/XHR）。
  3. 用户连续拖入多批文件时默认**追加到队列**（复用 `UPL-03` 防重规则去重），只有用户在队列面板显式点击某一项的“取消”按钮或“取消全部”时才调用取消逻辑。如果用户确实开始另一批到不同目录，允许并行或排队，任务目标 `targetDir` 在入队那一刻就固化在任务对象里（**关键**：之后用户切换到别的目录浏览，已入队任务仍然上传到它入队时的目标目录，不能读取后来变化的 `path` state——当前 `uploadR2Files` 闭包捕获了 `r2KeyPrefix` 尚属安全，但 UI 进度条若共享单一 `label` 会串）。
  4. 浏览器真正离开整个站点/刷新页面时，通过 `beforeunload`（仅在存在 `uploading` 任务时注册监听并解除后清理）弹出浏览器原生离开确认，提示上传未完成；这比静默取消友好得多。
- **验收标准**：开始上传一个模拟耗时 10 秒的文件后：①切换到别的来源 Tab；②进入子目录再返回；③点击“管理上传”打开上传页；④切去“全部音乐”页面再回来——四种情况下文件都持续上传并最终完成，服务端 R2 对象完整落盘且只入曲库一次。只有显式点“取消”按钮才会触发 `abort` 请求且状态变为“已取消”。

#### CLD-08（P1）点页面自带的“管理上传”按钮会杀死当前上传（用户截图 2 → 截图 3 铁证闭环）

- **置信度 / 工作量**：代码链 + 两张截图交叉印证铁证 / 0.5~1 天（止血）/ 纳入 `CLD-07` 根治
- **证据索引**：
  - 截图 2：R2 列表上方内嵌上传条显示“正在上传 爱殇...flac”，右上角同一行右侧紧挨着按钮“管理上传”。用户看到进度条右上角写“管理上传”，自然会点它去看详细进度。
  - 代码闭环：该按钮跳转 `/music/uploads` → 卸载 `CloudDrivePage` → `CloudDrivePage.tsx:124` 卸载 effect cleanup 执行 `cancelUpload()` → 取消信号传给 `uploadCloudR2`（调用服务端 `abortUpload` 终止分片会话并把数据库 `music_upload.status` 置为 `aborted`）→ 新挂载的 `UploadsPage` 从 `store/uploads.ts`（里面根本没这个任务）读到空队列，同时调用 `musicApi.uploads()` 从服务端拉到那条刚被取消的记录。
  - 截图 3 实锤：左侧“上传队列”显示空状态；右侧“已上传文件”列表第一行是 22:09 时间戳、状态“**已取消**”的 `爱殇...flac`；第三行才是 22:23 用户后来重新上传成功的同一个《爱殇...flac》“已完成”。中间隔了 14 分钟，与“传了一半点管理上传被取消、后来又手动重传一遍”的行为完全吻合！
- **问题与影响**：UI 上的一个按钮**字面承诺“管理上传”，实际执行“取消上传”**。这不仅让用户白白浪费上传带宽和时间，而且去独立上传页看到“队列 0 项”后完全不知道刚才的上传去哪了，只能看到一个莫名其妙的“已取消”历史记录。
- **解决方案**：
  1. 紧急止血（若统一上传 store 尚未完成）：`管理上传` 按钮不再通过卸载取消任务，且云盘上传记录直接纳入 `store/uploads.ts` 可见队列；但在止血版里若两 store 未合并前临时跳转，**最低限度**也要去掉卸载 `cancelUpload` 并让上传 Promise 继续在模块级 Promise 集合中运行（挂在 `window` 不可，挂模块闭包 Map + 回调写 store 即可），并在跳转前 Toast 提示“上传将在后台继续”。
  2. 推荐直接做统一 store（见第 10 章）：独立上传页 `/music/uploads` 和云盘右下角 mini 上传浮窗读取**同一个 store 的同一份队列**，点“管理上传”只是把同一个队列在更完整的视图里展开（甚至可以做成全局右侧滑出 Drawer，完全不用离开当前目录！推荐：在应用内提供全局 `UploadCenterDrawer`，点任意页面的“管理上传”都打开抽屉，保留用户当前所在目录上下文；独立 `/music/uploads` 页面保留作为完整管理页，两者数据同源）。
  3. 对服务端 `status='aborted'` 的历史记录，在 UI 显示“已取消（若文件较大可重新选择续传/重传）”，不要把已取消和已完成混在同一个叫“已上传文件”的列表里（见 `UPL-01`）。
- **验收标准**：复现截图场景——开始上传大文件，在上传条还在转圈时点“管理上传”按钮，打开的上传管理视图/抽屉里**该文件处于 uploading 状态且进度持续增长直至 100% 完成**，绝不出现在“已取消”列表；`music_upload` 表里对应记录的 status 最终是 `complete` 而非 `aborted`。

#### CLD-09（P1）WebDAV / Alist 上传伪进度、提前标完成、假取消

- **置信度 / 工作量**：代码链铁证 / 1.5~2 天
- **证据索引**：
  - 底层工具其实已经写好了：`src/client/lib/transfer.ts:43-75` `uploadWithProgress(url, body, { method, headers, onProgress, signal, ... })` 使用 `XMLHttpRequest` 实现，支持精确的 `upload.onprogress` 字节级进度与 `signal` 中止请求。
  - 但封装层漏传参数：`src/client/features/music/api.ts:137-142`（`alistUpload`）和 `156-161`（`driveWebdavUpload`）调用 `uploadWithProgress` 时**只传了 method 和 headers，没有把 `onProgress` 和 `signal` 传进去**。
  - 调用处伪造进度：
    - `src/client/features/music/pages/parts/CloudDriveUpload.tsx`：串行循环 `for (const [index, item] of entries)` 在 `await driveWebdavUpload(...)` **之前**就 `setUploadProgress({ ..., done: index + 1, label: item.path })`——请求刚发出（1 字节还没传），UI 就已经显示“正在上传第 1/N 个，已完成 1 个”，大文件传 5 分钟数字一直停在那个位置不动。
    - `CloudDrivePage.tsx:270`：WebDAV 上传同样在上传每个文件之前 `done: index + 1`；失败后只在循环结束后弹一个泛化错误或中断整个循环（单文件失败策略不一致：Alist 可能记录失败继续，WebDAV 直接 throw 导致后面文件全不传）。
  - 取消逻辑：`CloudDrivePage.tsx:107` 与 `AlistPanel.tsx` 的 `cancelUpload` 只是把闭包布尔变量 `cancelled = true`（或 abort 了未接到 XHR 的 controller signal）——循环下一轮看到 `cancelled` 就不再启动新文件，但**当前正在 PUT 的那个大文件请求根本不会停**，一直传到服务端完整落盘。更糟的是 `driveWebdavUpload` 完成后客户端还可能触发后续导入/刷新，让用户看到“我已经点了取消，为什么过一会儿这个文件还是出现在云盘里？”
- **解决方案**：
  1. `api.ts` 中给 `driveWebdavUpload` 和 `alistUpload` 的 options 参数增加 `onProgress?: (loaded: number, total: number) => void` 与 `signal?: AbortSignal` 并原样传给 `uploadWithProgress`（零新依赖，直接利用已有函数）。`api.ts` 若用 Promise 包装 XHR 错误，捕获到 `err.name === 'AbortError'` 或 axios/xhr status 0 时抛出专用 `UploadAbortedError` 以便上层区分“主动取消”与“网络失败”。
  2. 状态机修正：
     - 每个文件拥有独立的 `loadedBytes` 和 `totalBytes`；进度百分比 = `loadedBytes / totalBytes`，整体进度 = 所有文件 `loadedBytes` 之和 / 总字节数（不要按文件个数平均，否则 1 个 50MB 文件和 19 个 3MB 文件时进度严重失真）。
     - 只有 `await driveWebdavUpload` / `alistUpload` **成功 resolve 之后**，才把 `completedCount + 1` 并标记该文件 `status = 'done'`。`status = 'uploading'` 时计数只用于显示“正在传输第 i / N 个”，绝不写成“已完成”。
     - 用户点取消：立即调用当前任务的 `abortController.abort()` 断开底层 XHR（同时中断分片任务则调对应 abort 端点），UI 状态立即变为 `cancelling`（文案“正在取消…”），待 Promise reject `AbortError` 后确认变为 `cancelled`。对 WebDAV 这类非分片 PUT，远端可能已收到部分字节形成半截文件，取消后提供“刷新远端列表核对 / 清理残留同名文件”提示，不隐瞒远端状态。
  3. 批量容错：单文件失败（413 超限、401 鉴权、网络断开）记录到该项 `{ status: 'failed', error: ... }` 并**继续上传后续文件**，循环结束后统一汇总“成功 X / 失败 Y”，失败项提供一键重试。服务端 401/403 鉴权失败属致命错误时停止整批并提示重新连接账号（区分“文件级错误”与“连接级错误”）。
  4. 抽掉 WebDAV 与 Alist 两套重复的上传循环，统一由第 10 章的上传执行器根据 `target.kind` 分发到底层 API 函数（满足 DRY 和单一职责）。
- **验收标准**：
  - 组件/单元测试（mock `uploadWithProgress` 或 XHR）：文件 10MB，模拟 `onProgress` 触发在 5MB 时，UI 进度条 `value` 为总进度的对应百分比且 `completedCount` 仍为 0；只有 Promise resolve 后才变为 1。
  - 取消测试：上传 3 个文件第 1 个进行中点击“取消全部”，断言 `signal.aborted === true` 且 XHR `abort()` 被调用，第 2、3 个文件从未发起请求，队列项状态显示“已取消”，不会随后冒出“已完成”。

#### CLD-10（P1）文件夹拖拽上传全入口不支持；WebDAV 目录既不能勾选也不能导入

- **置信度 / 工作量**：代码铁证 / 3~4 天
- **证据索引**：
  - 拖拽处理：云盘 `DropOverlay` 的 `onDrop` 与 `UploadsPage.tsx:135` 都是 `event.dataTransfer.files`（取扁平 FileList），没有任何 `dataTransfer.items[i].webkitGetAsEntry()` 递归目录遍历。
  - 文件选择框：云盘 R2 面板（截图 1 顶部的“选择文件”）`<input type="file" multiple>` 只能选多个散文件；云盘也没有独立的 `webkitdirectory` 目录选择 input（只有 `/music/uploads` 独立上传页第 225 行写了 `{...({ webkitdirectory: '', directory: '' } as Record<string, string>)}` 可选目录，但云盘没有，且上传页的拖拽也不支持文件夹——按钮能选目录，拖文件夹进去却失败，两边行为都不一致）。
  - WebDAV 目录导入：`CloudDrivePage.tsx:404` `webdavSelectable = webdavEntries.filter((entry) => !entry.isDirectory)` 把文件夹从可选集合中过滤掉，全选按钮选中的也只是文件；文案提示“文件夹需要逐个文件导入”。服务端 WebDAV 导入接口收到 `isDirectory` 路径直接返回 `{ reason: 'directory' }` 拒绝。
- **用户场景拆解**（回应用户问的“可以多项上传吗？可以拖整个文件夹上传吗？”）：
  - 可以多项上传：目前选多个**散装文件**是可以的（多选文件 input + 多文件同时拖入），但上传执行是严格串行的（见 `UPL-02`），且云盘里一拖入新一批就会把上一批没传完的直接取消（`CLD-07`）。
  - 拖整个文件夹：不可以。Chrome/Edge 下把文件夹拖进页面时，`dataTransfer.files` 在浏览器中可能包含目录的伪 File 项（0 字节）或者为空，直接把这些交给 `upload` 会把 0 字节目录对象传上去报魔数校验失败或上传一个同名垃圾文件，文件夹里真正的 20 首音乐完全丢失。
  - WebDAV 目录导入：不能整目录导入。NAS 上整理好的“周杰伦/专辑 01/...”目录，用户必须一层层点进去逐个文件勾选导入，且导入时目录层级结构丢失。
- **解决方案**（标准 Web 目录遍历算法 + 服务端目录递归）：
  1. **前端统一拖拽入口工具** `extractDroppedFiles(dataTransfer: DataTransfer): Promise<DroppedFile[]>`（`DroppedFile = { file: File, relativePath: string }`）：
     - 优先使用 `DataTransferItem.webkitGetAsEntry()`（TS 类型声明局部 interface 补齐，不引新包）。对 `FileSystemFileEntry` 调 `.file(cb)` 拿 `File` 并组合 `entry.fullPath` 去掉开头的 `/` 作为 `relativePath`；对 `FileSystemDirectoryEntry` 调 `createReader()` 并**循环调用 `readEntries`** 直到返回空数组（**关键工程细节**：Chromium 单次 `readEntries` 最多返回约 100 条，只调一次会静默丢目录里第 101 个以后的文件！）；递归遍历子目录时拼接父目录名。
     - 设置安全上限：最大递归深度（建议常量 `MAX_DROP_DEPTH = 12`）、最大文件总数（建议 `MAX_DROP_FILES = 2000`）、单文件与总字节预检（对照当前剩余配额先提示）；超过限制给出明确可操作的提示“本次拖入超过 2000 个文件，请分批拖入”，不静默截断。
     - 扫描过程中若文件多（几百上千个），在入队前显示扫描进度（“已扫描 N 个文件…”），支持取消扫描；`webkitGetAsEntry` 不可用（如 Safari 部分旧场景/Firefox 部分项）时回退 `item.getAsFile()`。
  2. 文件夹选择 input：在云盘工具栏“选择文件”旁提供下拉或并列按钮“上传文件夹”，input 通过 `ref={(el) => { if (el) { el.setAttribute('webkitdirectory', ''); el.setAttribute('directory', ''); } }}` 设置属性（避免 TS JSX 非标准属性类型报错，同时不再需要 `as Record<string, string>` 临时对象重复造写法），读取 `file.webkitRelativePath` 作为 `relativePath`。独立上传页与云盘共用同一个 `DropZone` 封装和遍历函数。
  3. **目标路径映射**：R2 上传时把 `relativePath` 映射为 `folder_path`（虚拟目录方案下原文件目录结构完整保留在 `folder_path` 里，文件名只取最后一段；开启“保留原文件夹结构”复选框默认勾选，用户也可选择“扁平化导入到当前目录”）。WebDAV 上传时目标远端路径 = `baseRemotePath + '/' + relativePath`，上传前先确保远端子目录存在（WebDAV `MKCOL` 逐层创建，若服务端 WebDAV 上传路由尚未自动 `MKCOL` 父目录，则需在 Worker WebDAV 客户端上传前按相对目录链补 `MKCOL` 并忽略 405 Method Not Allowed 已存在响应）。
  4. WebDAV 整目录导入与 Alist 整目录导入：放开前端 `webdavSelectable` 对 `isDirectory` 的一刀切排除，允许勾选文件夹（显示文件夹图标与“包含子项”提示）；服务端导入路由遇到目录时做**受限深度递归展开**（如最大深度 8、单目录树最多 500 个媒体文件，跳过非音频/图片文件并统计 `skippedNonMedia`），在 D1 中按相对目录组织导入并返回汇总 `{ imported, skippedDirectories, skippedNonMedia, errors }`。这样用户勾选 NAS 上一个歌手文件夹就能一键入库，而不是逐文件点几百次。
  5. 附带 `.lrc` 歌词自动配对（价值高、实现简单）：同一批次拖入的 `.lrc` 文件先单独收集，若存在与音频同 `relativePath` 去扩展名后完全同名的 `.lrc` 文件，音频上传完成后自动读取 UTF-8 文本调用已有歌词保存/导入接口关联，其余 `.lrc` 作为普通附件或跳过并提示（可作为阶段 3 可选增强，默认开启同名配对并在入队预览中列出配对结果）。
- **验收标准**：
  - 单元测试（mock 嵌套 `FileSystemDirectoryEntry`，其中一个目录的 reader 前两次返回 100 条、第三次返回 20 条、第四次返回 `[]`）：遍历结果必须拿到全部 **220** 个文件，且每个文件的 `relativePath` 完整保留多级目录前缀；`.lrc` 同名配对正确。
  - E2E/组件测试：拖入包含子文件夹的目录后，队列显示完整目录树与总大小，上传到 R2 后各文件落在对应 `folder_path` 中，无 0 字节目录伪文件上传；WebDAV 勾选 1 个含 10 首 MP3 的文件夹点导入，10 首全部入库成功且非媒体文件明确列为跳过。

#### CLD-11（P2）WebDAV/Alist 未导入原文件无法移动/重命名；转存目标目录与冲突策略黑盒

- **置信度 / 工作量**：代码链铁证 / 2~3 天
- **证据索引**：
  - `music-drive-transfer.ts:25-32` `/cloud/move` 依赖曲目上下文（`trackId`），且 `CloudDrivePage` 的 `movablePaths` 只包含当前能在已导入 `tracks` 里匹配到的路径——因此 WebDAV 列表里一个**尚未导入曲库**的文件（或纯远程刚传上去的文件）在 UI 根本无法移动/重命名，哪怕后端协议层操作的是远端路径。
  - `music-drive-transfer.ts:166-169`：转存（transfer）到 Alist 的目标位置直接 `mounts.find((entry) => entry.kind === 'alist' && entry.status === 'active') ?? mounts.find((entry) => entry.kind === 'alist')`——**优先取第一个活跃 Alist 挂载，若全未激活还会兜底取第一个非活跃 Alist 挂载**，目标根目录固定且不可选；接口参数不支持用户指定目标 Alist 挂载 ID、子目录或重名策略。
  - 非网易云官方流走 `/transfer` 转存时又被 `music-drive-transfer.ts:129` 的 `fetchAllowedMusicUrl` 白名单阻断（见 `SRC-03`），也就是说虽然文件里声称支持 `qq/kugou`，实际转存 QQ 流也会 502。
- **解决方案**：
  1. 远端路径级移动接口：为 WebDAV/Alist 增加基于 `(mountId, fromPath, toPath)` 的移动/重命名路由（直接调用 WebDAV `MOVE` 方法或 Alist `/api/fs/move` API，带路径遍历校验、必须落在该挂载允许的根路径内、禁 `..` 跳出），不强制要求本地已存在 `trackId`；移动成功后若有关联的 `music_track.r2Key`（webdav/alist 的引用键），在事务中同步更新引用路径。前端 `CloudTrackMoveDialog` 与行菜单“移动到…”对未导入文件同样可用。
  2. 转存配置弹窗：点“转存到云盘”弹出小表单让用户选目标（WebDAV 挂载 / Alist 挂载）、目标目录（支持选择已有目录或输入子目录）、同名冲突策略（`跳过 skip` / `自动重命名 keep_both` / `覆盖 overwrite`，默认 `keep_both` 防误覆盖）。去掉“静默丢进第一个 Alist 根目录”的魔法逻辑。转存完成返回实际落盘路径列表，用户可点击直接跳转对应云盘目录查看。
  3. 转存取流改为使用 `SRC-03` 的统一 `fetchProviderMusicSource`，让 QQ/酷狗等支持源真正可转存；在转存队列里显示实时进度与失败原因。
- **验收标准**：未导入的 WebDAV 文件选中后“移动到…”可用，调用 MOVE 接口后远端路径变更；转存 3 首在线歌曲时弹窗能选第二个 Alist 挂载的指定子目录和 `keep_both` 冲突策略，落盘路径与用户选择完全一致；模拟源为 QQ 时转存不再返回 `music_source_unavailable`。

#### CLD-12（P2）入口导航可达性、触控目标尺寸、键盘快捷键与读屏反馈

- **置信度 / 工作量**：代码 + 截图铁证 / 1.5~2 天
- **证据索引**：
  - `src/client/features/music/MusicApp.tsx:70-82` `NAV_ITEMS` 只有：首页、探索、全部音乐、我喜欢、本地音乐（`/music/local`）、云盘、播放历史——**没有“上传”也没有“下载”**。独立上传页 `/music/uploads` 和下载管理页 `/music/downloads` 存在，但只能从其他页面的零散按钮（如云盘右上角“管理上传”）跳进去，普通用户在左侧导航里根本找不到“上传音乐”功能。
  - 移动端底部导航（`MusicApp` 的 mobile nav 数组）同样不包含上传/下载/云盘快捷项（云盘在侧栏但手机端抽屉层级深）。
  - 触控目标：云盘搜索框右侧清除按钮 `h-5 w-5`（20×20px），行尾铅笔/恢复/永久删除按钮 `p-1` 内嵌 `size-3.5`（14px 图标 + 8px padding = 22×22px）。WCAG 2.2 AA 2.5.8（Target Size Minimum）要求至少 **24×24 CSS px**，移动端最佳实践为 40~44px。本项目铁律 13 明确要求“触控目标合理”。而 `check-a11y.mjs` 只做静态属性扫描，抓不到这种尺寸不达标。
  - 快捷键与公告：`src/client/features/music/shortcuts.ts` 主要覆盖播放器全局快捷键，云盘列表无 `F2` 重命名、`Delete` 移入回收站、`Shift+F10` 上下文菜单、`Esc` 取消选择/关闭回收站的键盘路径；拖拽进入页面出现遮罩时也没有 `<div aria-live="polite" role="status">` 读屏公告“松开以添加文件到上传队列”。
- **解决方案**：
  1. 导航整合：
     - 左侧导航在“云盘”下方（或“本地音乐/云盘”合并为一个“媒体库与云盘”父组下）增加明确的 **“上传管理”**（或“上传音乐”）入口，图标 `Upload`，徽标在有活跃上传任务时显示数字 `N` 并转小圆点提示；同时在云盘页工具栏放醒目的主按钮“上传音乐”（点击直接打开文件选择器，上传后去上传中心看详情，不再把“选择文件”和“上传”做成让人困惑要不要点两次的两个并列大按钮——目前截图 1 里“选择文件”“选择文件夹上传”“上传”三个按钮并列，用户点了“选择文件”还要不要点“上传”？应改成：**选好文件立即入队开始上传**，工具栏只保留主按钮 `上传文件`（下拉含`上传文件夹`）+ 次按钮`新建文件夹`）。
     - 移动端“我的/更多”抽屉里列出“云盘”“上传管理”“离线下载”，保持同一导航数据源（从 `NAV_ITEMS` 派生而非手写第二份数组）。
  2. 统一上传按钮心智（回应用户“上传歌曲列表多了怎么办”）：点“上传文件”多选完成后**直接开始上传**，弹出非模态上传队列小窗（右下角悬浮卡片，宽 360px 左右、高最多 420px、内部可滚动，标题栏显示总数/完成数/总进度，可最小化为底部一条 pill 进度胶囊，可点“全部展开”进上传中心）。不再把文件堆直接铺成列表上方一长条占满内容的横幅。
  3. 尺寸与无障碍：所有纯图标按钮最小点击区域统一加 `h-8 w-8`（32×32px，桌面紧凑）或移动端 `h-10 w-10`，使用共享 `<IconButton size="sm">`（若项目已有则复用，没有则基于现有 Button 封装轻量样式类并走 CSS 令牌，不新增裸组件库）；清除按钮 hit area 扩到 24×24 以上可用负 margin 视觉对齐。所有纯图标按钮带明确本地化 `aria-label` 和 Tooltip。
  4. 快捷键与状态播报：云盘列表容器 `role="listbox"`（多选加 `aria-multiselectable="true"`，行用 `role="option"` + `aria-selected`）或保持语义 `<table>` + `aria-selected`（表格数据场景推荐 `<table>`，若自定义卡片网格则用 listbox 并完整实现方向键漫游），补全 `F2`/`Delete`/`Ctrl+A`/`Escape`/`Shift+F10`；选择数量、上传完成、批量结果写入页面级 `<div aria-live="polite" className="sr-only">{liveMessage}</div>`（sr-only 用设计系统已有类或统一 utility）。
- **验收标准**：桌面左侧导航和移动端菜单都能直接点击到达“上传管理”；选好文件后无需再找第二个“上传”按钮，右下角浮窗自动出现且进度可见；所有行内图标按钮 bounding box ≥ 24×24px（推荐 32×32px）；键盘只用 Tab/方向键/F2/Delete/Shift+F10/ESC 能完成“选中一行→重命名→打开右键菜单→移入回收站”全流程；检查无 `div onClick` 假按钮。

---

### D. 上传中心、队列调度、元数据与断点续传（`UPL-01` ~ `UPL-06`）

#### UPL-01（P1）两套上传状态机完全割裂：“队列 0 项”与“已上传文件”自相矛盾，历史记录无法清理

- **置信度 / 工作量**：代码 + 截图 3 铁证 / 2~3 天（随统一队列一并落地）
- **证据索引**：
  - 截图 3：上传页左侧“上传队列”空状态文案“把音频文件拖到这里，或点击选择文件”，右侧“已上传文件”却列着 3 条记录：22:09 已取消、22:23 已完成、21:51 已完成。
  - `src/client/features/music/store/uploads.ts`（独立上传页使用的 Zustand store）只保存当前会话通过该页面选择的 `items`；云盘 `CloudDrivePage` 自己用 `useState` 存另一套 `uploadQueue: UploadQueueItem[]`（`CloudDriveUpload.tsx` 里定义），两套代码互不读写。
  - `src/client/features/music/pages/UploadsPage.tsx:291` 的 `{serverUploads.map(...)}` 直接拉服务端 `/uploads` 记录混排渲染：不管状态是 `complete`、`uploading` 还是 `aborted`，全都堆在标题叫“**已上传文件**”的卡片里，只加一个灰色小字状态标签；服务端 `uploading` 的记录（上次浏览器崩溃/关页面留下的烂尾任务）也只能点“取消”，不能继续传或清理。
  - 历史列表只拉第一页（固定 limit），没有分页，也没有“删除历史记录/清除已取消记录”的按钮（服务端只有 abort 和查询接口，没有清理记录元数据的接口或软删）。
- **问题与影响**：用户根本无法回答“我到底传上去了几个文件？”——左边队列说 0，右边列表里还有正在 uploading 或早就取消的项。关页面重开后，本地队列空了，但服务端还留着 `uploading` 状态的孤儿记录，配额或分片占着位却没办法接着传。
- **解决方案**：
  1. **一个队列、三种视角**：只保留全局 `useUploadStore`（模块单例）作为客户端任务唯一真源；服务端 `GET /api/music/uploads` 作为**跨会话持久化任务账本**。独立上传页分为三个清晰的 Tab 或分区，不再混叫“已上传文件”：
     - `进行中`（本地 active 队列 + 服务端 `status='uploading'` 未完成记录，标注“本设备可继续”或“需重新选择原文件续传”）；
     - `已完成`（本次会话已完成的本地项 + 服务端 `status='complete'` 历史，带文件大小、完成时间、所在目录、播放/查看按钮）；
     - `已取消 / 失败`（`status='aborted'` 和本地 `failed` 项，提供“重试/重新上传”“移除记录”操作）。
  2. 服务端新增 `DELETE /api/music/uploads/:id/record`（或批量 `POST /uploads/records/delete` body `{ ids }`）清理已完成/已取消的**上传会话历史行**（不删已经落库的 R2 文件！文案写清楚“仅从上传历史中移除记录，不影响已上传的音乐文件”），或者若产品希望服务端完全不保留取消记录，可在 abort 时直接清理未完成分片并软删/删账本行（但保留审计对用户更透明，建议允许删历史记录且二次轻确认）。支持“清除全部已取消记录”“清空已完成历史”。
  3. 历史分页（游标分页 `limit=50`）与按文件名搜索；本地队列完成项在用户点“全部完成/收起”后不再长期霸屏。
- **验收标准**：云盘和上传页发起的任务在同一 store 队列中实时一致；服务端存在 `aborted` 记录时不会出现在“已完成/已上传”Tab，而在“已取消/失败”Tab 可点“重新上传”和“移除记录”；点“移除记录”后 `music_object` 里已完成的文件字节数与曲目保持不变（防误删断言）。

#### UPL-02（P2）队列严格串行、无暂停/重试/清理、无总进度/速度/ETA

- **置信度 / 工作量**：代码铁证 / 3~4 天
- **证据索引**：`src/client/features/music/store/uploads.ts:390`：`const ids = get().items.filter((item) => item.status === 'ready').map((item) => item.id)`，第 394 行 `for (const id of ids) { await get().uploadItem(id) }` —— 大文件串行等前一个全部分片传完才传下一个；并发能力完全没有开关。
- 其他缺失（通读 `UploadsPage.tsx` 与 `uploads.ts` 核对）：
  - 无暂停/继续（pause/resume）：分片上传天然适合做暂停（已传分片记在服务端，暂停只是不再调度下一个分片请求，恢复时接着传），当前完全没有暴露；
  - 失败后只能点单行的重试图标，不能“一键重试全部失败”；
  - 没有“清除已完成”“清除失败项”“取消全部”按钮（只有取消单个）；
  - 单项行有 `<progress>` 进度条，但**顶部没有总字节进度条、总百分比、已传/总大小、实时速度（MB/s）和预计剩余时间 ETA**；速度计算为零（未采样字节速率）。
- **解决方案**：
  1. 有限并发调度器：在 store 内维护 `activeTaskIds: Set<string>` 和调度循环（替代 `for...await`），新增用户可配置项 `uploadConcurrency`（上传并发文件数，整数 1~4，默认 **2**；注意这是文件级并发，不与 `settings.downloadConcurrency` 混用，设置持久化走已有 settings store 或本地偏好）。每个文件内部的分片并发保持 1~2（R2 分片单文件过大时不要同时开太多分片打爆浏览器 6 连接限制）。
  2. 暂停/继续语义：
     - 暂停（pause）：给当前文件发“停止派发新分片”的信号，正在飞的单块请求可自然完成（或 abort 当前单块 chunk），记录已确认上传成功的分片号集合 `uploadedParts: Set<number>`；暂停状态 `paused`，按钮变“继续”。恢复时从下一个未确认分片继续。
     - 取消（cancel）：abort 全部在飞请求，并调用服务端 `abortMusicUpload` 清理会话（标记 `aborted`）；两者在状态机里严格区分（`paused` 可恢复，`cancelled` 终态需重传/续传）。
  3. 队列批量操作条：上传页顶部固定工具条含 `开始全部 / 暂停全部 / 全部重试失败 / 清除已完成 / 取消全部`；总进度摘要展示 `总进度 34%（120 MB / 352 MB）· 8.2 MB/s · 预计剩余 28 秒`（速度采用最近 3 秒滑动窗口字节增量计算，间隔 <300ms 或分母为 0 时不显示速度防 `Infinity MB/s` 假值）。上传达到 100% 后先显示“服务端校验与入库中…”（complete 请求阶段），完成接口返回后才标“已完成”。
  4. 错误分类与重试策略：5xx / 网络中断自动重试单个分片最多 3 次（指数退避 1s、2s、4s 加随机抖动）；400/413（魔数不符、格式不支持、配额超限）不自动重试，立即标 `failed` 并显示本地化原因。
- **验收标准**：设置并发数为 2 时 5 个小文件上传，同一时刻正在 uploading 的文件数不超过 2，总耗时明显低于严格串行；暂停第 1 个文件后继续，已传成功的分片不重复上传（通过 mock fetch 调用计数断言分片 PUT 请求次数）；点击“重试全部失败”只重置 `failed` 项而不重传 `done` 项；模拟断网 2 秒后恢复，单块自动重试成功并最终完成。

#### UPL-03（P2）去重键只按文件名+大小；元数据串行解析导致“全部上传”静默漏传

- **置信度 / 工作量**：代码链铁证 / 1~2 天
- **证据索引**：
  - `src/client/features/music/store/uploads.ts:96`：`function fileKey(name: string, size: number): string { return `${name}:${size}` }`。调用去重时仅比 `name` 和 `size`。
  - 元数据解析：`store/uploads.ts` 的 `addFiles`（约 200-220 行）里对每个新文件依次 `await parseUploadMetadata(file)`（`async` 串行循环），把状态从 `'parsing'` 改为 `'ready'` 或 `'failed'`。
  - `uploadAll`（390 行）只过滤 `item.status === 'ready'` 的项上传。用户在拖入 200 首歌后（每首解析 ID3/FLAC 头+封面需几十到几百毫秒，200 首串行要十几秒到几十秒），看着列表已经出来了，马上点“全部上传”，此时只有前 3 首解析完是 `ready`，其余 197 首还是 `parsing` 会被**直接跳过**；等它们随后解析成 `ready` 时 `uploadAll` 已经返回结束了，用户以为全传了，结果只传了 3 首！
- **问题与影响**：两大经典批量上传陷阱同时存在：
  1. 两个不同歌手目录下各有叫 `01 - Intro.mp3`、大小碰巧都是 5,120,340 字节的文件，第二个被误判“重复文件”直接忽略。
  2. 大目录入队后立即点“全部上传”，大量处于 `parsing` 的文件被静默漏掉，没有任何提示告诉用户“有 197 个文件尚未加入本次上传”。
- **解决方案**：
  1. 去重键升级：改为 `${relativePath || name}\0${size}\0${lastModified}`（包含相对路径与修改时间），若内容寻址分片会话本身已按 SHA-256 首块哈希去重，则同名不同路径的只在目标目录同名冲突策略里处理（`keep_both` / `skip`），不在入队阶段粗暴拦截；对队列内已存在且仍在进行中的相同 `name+size+lastModified` 文件才弹去重提示“忽略 N 个完全相同的重复文件”并列出名字。
  2. 元数据解析并发池：用并发度 3~4 的小型 worker pool（主线程异步任务池即可，见 `UPL-05` 进一步隔离）并行解析，移除队列项时若该项仍在解析则标记取消令牌，解析完成后不再写回 store；不要把未解析完成的封面 Blob 长期留着。
  3. `uploadAll` 语义改为“上传所有未完成且未取消的队列项”：调度器遇到 `status === 'parsing'` 的项**进入等待状态**，待解析完成后若变成 `ready` 自动入上传队列，若解析失败则归入 `failed` 汇总。UI 提示“正在解析剩余 N 个文件的元数据，解析完成后将自动开始上传”。绝不静默漏传。
- **验收标准**：拖入 50 个慢速解析文件并在 100ms 内立即点“全部上传”，最终 50 个文件全部发起上传（或明确报出解析失败原因），一个不漏；两个不同目录下同名同大小但 `lastModified` 不同的文件不会互相挤掉；同一文件连续拖两次只入队一次并给出可见提示。

#### UPL-04（P1）刷新后无法续传未完成上传；目录增量索引在入队时提前写入导致漏文件

- **置信度 / 工作量**：代码链铁证 / 2~3 天
- **证据索引**：
  - 队列存内存：`store/uploads.ts` 的 `items` 只存在 Zustand 内存（含不可序列化的 `File` 对象），刷新或关闭标签页后全部丢失。服务端虽然记录了 `status='uploading'` 的分片会话和已完成分片（`upload-store.ts` 支持按 `uploadId` 查询分片列表续传，前端 `uploadItem` 也有 `resumeUploadId` 参数），但 UploadsPage 的服务端记录操作只有“取消”，没有“继续/重新选文件续传”入口。
  - 目录增量索引提前写入：`src/client/features/music/pages/UploadsPage.tsx:121-123`：
    ```
    const result = scanFolderFiles(Array.from(files), loadFolderScanIndex())
    ...
    saveFolderScanIndex(result.index)
    ```
    扫描刚选完文件、**还没有入队、更没有上传成功**时，就已经把这份目录快照写进了 `localStorage`（`src/client/features/music/player/folder-scan.ts:22` 的键 `'inkstone.music.folder-scan.v1'`）！
  - 后果链：用户选了一个本地歌文件夹准备增量上传 → 第一次扫描把当前所有文件标记为“已存在/已记录”并保存 → 结果用户中途取消了上传，或者 20 个文件里失败了 8 个、关闭了页面 → 过两天再次选择同一个本地文件夹点“增量上传” → `scanFolderFiles` 拿 `folder-scan` 里的快照对比，发现文件大小/mtime 没变，**直接把上次失败/根本没传的那 8 个文件判为“未变化”而跳过**！
  - `folder-scan.ts:80` 的 `saveFolderScanIndex` 返回 boolean（`localStorage.setItem` 配额满时 catch 后返回 `false`），而 `UploadsPage.tsx:122` **直接忽略返回值**（违反铁律 2“禁止静默失败”精神）。而且 `STORAGE_KEY` 是全局单一固定字符串：切换目标目录（上传到不同云盘目录或换电脑浏览器用户目录）或不同本地根文件夹时共用同一份快照，互相污染增量判断。
- **解决方案**：
  1. **两阶段提交扫描索引**：
     - 阶段 A（扫描/入队时）：`scanFolderFiles` 只读旧索引返回 `{ candidates, skippedUnchanged }`，**绝不写存储**；计算本次需要上传的候选集入队，给每个队列项记录 `scanFingerprint = { relativePath, size, lastModified }`。
     - 阶段 B（成功完成时）：在 store 中某项 `uploadItem` 拿到服务端 `complete` 成功响应、状态变为 `'done'` 的那一刻，回调或订阅将其指纹合并进已提交索引 `committedIndex`（以实际目标位置/挂载/目录命名空间隔离 key：`inkstone.music.folder-scan.v1.<targetKind>.<hash(targetDir)>`），并节流写盘（比如每成功 10 项写一次，最后一批完成再写一次）。
     - 失败、取消、暂停、从队列移除的文件**绝不写入已提交索引**。存储写入返回 `false` 时 Toast 警告“本地增量记录保存失败，下次增量扫描可能会重复检查这些文件（不影响已上传文件）”，并在 console 记录脱敏原因。
  2. 断点续传恢复（两条互补路径，兼顾浏览器能力与兼容性）：
     - 通用路径（所有现代浏览器支持，实现简单可靠）：UploadsPage 的“未完成上传”分组里，服务端 `uploading` 记录提供醒目的 **“重新选择原文件续传”** 按钮。用户选中本地文件后，前端校验 `file.size` 与记录大小一致，读取首个分片大小字节做快速哈希（如 SHA-256，通过 `crypto.subtle.digest`）或抽取首块采样校验与已上传首块一致（服务端记录首块 ETag/哈希或客户端计算对比），确认是同一个文件后带着 `resumeUploadId = record.id` 调用已有的续传逻辑，只传缺失分片，最后 complete。
     - 增强路径（Chromium File System Access API，可选启用）：用户通过“打开目录/选择文件（句柄方式）”入口上传时，将 `FileSystemFileHandle` 存入 **IndexedDB**（句柄可结构化克隆；**严禁存进 localStorage 或 Zustand persist 默认 storage**），刷新恢复页面时列出“可恢复任务”，用户点击“恢复上传”这一用户手势内调用 `handle.requestPermission({ mode: 'read' })` 请求权限后重新取 File 继续。权限被拒则回退到上面的“手动选文件”路径。
- **验收标准**：
  - 自动化：选择 10 个文件扫描入队，模拟其中 3 个上传成功、2 个失败、5 个用户取消；重新触发同一目录增量扫描，断言只有那 3 个真正成功的文件被跳过，其余 7 个仍然出现在待传候选中；模拟 `localStorage.setItem` 抛 QuotaExceededError 时界面弹出明确警告。
  - 续传：上传 10 个分片中的前 4 个后模拟刷新/离开（内存队列清空），重新进入上传页看到服务端那条 `uploading` 任务，点“重新选择原文件续传”选中原文件后，网络请求只 PUT 第 5~10 个分片，最终 complete 成功且 R2 对象大小正确。

#### UPL-05（P2）主线程串行解析元数据、内嵌封面 Blob 长期驻留内存与标签规范化不足

- **置信度 / 工作量**：代码链铁证 / 1.5~2 天
- **证据索引**：`src/client/features/music/upload-metadata.ts:170-186` `parseUploadMetadata`：对非纯文本/非内嵌场景在浏览器主线程直接 `await parseBlob(file, { duration: true, skipCovers: false })`；解析出来的封面 Blob（`metadata.common.picture` 转成的 Blob）被挂在队列项 state 上一直存到用户关闭页面；`artists` 直接取单个字符串、`albumartist` 没读取（`150-167` 行附近字段提取）。
- **问题与影响**：
  - 用户一次拖入 500 首 FLAC（很多内嵌 2~5 MB 高清封面），队列会持有 **500 个 Blob（约 1~2 GB 内存）**，浏览器标签页内存飙升甚至崩溃；即使这些封面后来不需要全部上传（用户取消了队列或只传一半），Blob 引用在队列清空之前一直不释放（`URL.createObjectURL` 若创建了预览 URL 也要及时 `revokeObjectURL`）。
  - 主线程解析 `duration: true` 对巨大 FLAC 需要扫文件块，连续几百个会卡住 UI 滚动和拖拽响应（尽管 music-metadata 是 async，但解压/解析计算仍在主线程事件循环执行）。
  - 多歌手标签如 `"周杰伦, 林俊杰"`、`"A / B"` 不拆分成 `artists: string[]`，`albumartist`（专辑艺术家，合辑专辑的关键字段）缺失会导致同名专辑在曲库里按不同歌手拆成好几张专辑卡片。
- **解决方案**：
  1. 内存控制（优先做、收益最大）：元数据解析结果**只保留字符串/数值和必要的封面轻量预览**——若需要列表预览封面，从 `picture.data` 创建一次 `Blob` 并用 `URL.createObjectURL` 生成缩略 objectURL 展示，原图片 `Uint8Array` 在提取后立即从队列项 state 释放；上传真正开始时如果需要封面上传，直接用本地 `File` 再次按需读取或复用缓存的 compact Blob，在单项 `done/failed/cancelled` 时立即 `revokeObjectURL` 并置空封面 Blob 引用。
  2. 并发与分片：并发池限制 3；避免一口气 `Promise.all(500)` 同时解析 500 个文件导致磁盘 IO 和内存峰值叠加。解析进度写入队列项（可取消）。首版不必立刻引入 Web Worker 转移库（`music-metadata` 在 Worker 内跑需要确认 Vite worker 打包与 `parseBlob` 依赖兼容性，若做则放后续阶段并验证构建产物），先把并发池和 Blob 释放做好即可消除 90% 卡顿。
  3. 标签规范化：优先读取 `common.albumartist` 写入 `albumArtist`（服务端 `parseMusicTrackInput` 与 `music_track` 若已有 albumartist 字段则同步，若表结构无该列先放 `providerMeta` 或后续增量迁移添加）；按白名单分隔符（如 `;`、` / `、` feat. `、` ft. `、`、` 等需保守规则防误拆英文乐队名带 `&`）拆分 `artists` 数组并保留原始 `artist` 展示字符串；艺术家前后空白 `trim()`。
- **验收标准**：模拟入队 200 个带 3MB 封面的 File，队列项 state 中不持有完整原始封面字节数组，完成后 `URL.revokeObjectURL` 被调用（可在测试中 spy）；多歌手字符串正确拆分成多元素数组并保留原串；`albumartist` 存在时优先作为专辑聚合艺术家。

#### UPL-06（P2）缺目标目录/冲突预检与容量预估；错误直接透传英文 message

- **置信度 / 工作量**：代码 + 截图铁证 / 1.5~2 天
- **证据索引**：
  - 独立上传页没有让用户选择“上传到曲库还是云盘目录”的入口：它固定走 `/music/uploads` 的上传逻辑（落 `music_track` 或特定根前缀），不能指定上传到刚才浏览的 R2 文件夹（只能靠云盘那个脆弱的内联上传器）。
  - 服务端已有良好的底层防线值得肯定：`upload-store.ts:582-589` 用魔数（magic bytes）校验文件真实音频类型，防止改后缀 `.mp3` 的 exe 上传；`storage.ts` 配额租约（约 265 行）在创建上传会话时按声明 size 预占配额防止并发超配。但 UI 在上传前不做前端本地预估反馈（如剩余配额 100MB 却选了 500MB 文件，用户等填完标题点上传或传了一部分才被服务端拒绝）。
  - 失败展示：队列项失败文案直接 `String((error as Error)?.message || error)`，服务端部分错误与浏览器网络错误（如 `Failed to fetch`、`Unexpected end of JSON input`）直接原样英文显示给中文用户；分片并发上传时浏览器连接数打满导致部分分片 `NetworkError` 也缺乏友好说明。
- **解决方案**：
  1. 入队预检与目标选择：上传面板顶部显示目标位置选择器（默认“音乐库（上传歌曲）”，可选“云盘 → 某挂载 / 某目录”，从云盘点“上传文件”进入时自动带入当前目录上下文）；显示本批 `共 N 个文件 · 合计 XXX MB` 与当前 R2 剩余配额（从已有 `quotaUsage` 读取）对比，超出时提前警告并禁用一键全部上传或允许用户勾选“仅上传可容纳的前 K 个”。
  2. 同名冲突策略：下拉选项 `保留两者（自动加序号）`（默认）/ `跳过已存在同名文件` / `覆盖已有文件（仅对有权限的云盘文件开放，覆盖走安全版本替换而非先删后传）`。
  3. 结构化错误码映射：API 层把 `ApiError` 的 `code`（如 `music_quota_exceeded`、`music_upload_mime_mismatch`、`music_upload_invalid_size`、`source_disabled`）与网络层错误统一映射到 i18n key（`music.upload.error.quota`、`music.upload.error.bad_format`、`music.upload.error.network` 等，同步写入 `zh-CN-music.ts` 与 `en-US-music.ts`），原始 `error.message` 仅放在可展开的“技术详情”折叠区（方便开发者排查但不糊用户一脸英文）。
  4. 入队格式预筛：在选择文件时根据 `accept` 与文件魔数/扩展名白名单提前标出明显非音频文件（如拖进来的 `.exe`、`.zip`、`.png` 若只允许音频），允许用户“移除不支持文件”而不是传了半天被服务端拒绝；封面与歌词文件作为附属文件走专门入口。
- **验收标准**：超出剩余配额的批次在点击上传前就显示明确容量警告；遇到同名文件按用户选择的 `skip` 或 `keep_both` 策略执行并体现在最终文件名/目录中；模拟 413 配额错误时中文界面显示本地化配额提示而非 `Quota exceeded for key...`；非音频文件在入队列表中提前标红原因且默认不进入上传队列。

---

### E. 搜索、列表来源与曲目交互逻辑（`LOG-01` ~ `LOG-05`）

#### LOG-01（P2）曲目“来源”列把在线收藏曲目全部标成 R2

- **置信度 / 工作量**：代码铁证 / 0.5~1 天
- **证据索引**：
  - `src/client/features/music/track-order.ts:18`：`export type MusicTrackSource = 'upload' | 'webdav' | 'alist'`——类型定义本身就没有 `'online' | 'netease' | 'qq'` 等在线来源类别。
  - `track-order.ts:21-25`：
    ```ts
    if (track.r2Key) return 'upload'
    if (track.provider === 'webdav' || track.provider === 'alist') return track.provider
    return 'upload'   // 纯在线曲目（r2Key 为空）在这里兜底成 upload！
    ```
  - `src/client/features/music/components/SongRow.tsx:286-291`：`sourceKind === 'upload'` 时显示 `music.song.source_r2` 文案（即 R2 来源标签）。
  - `src/client/features/music/pages/FavoritesPage.tsx:333`：`columns={{ source: true, size: true }}` —— “我喜欢”收藏列表明确打开了 `source` 来源列和 `size` 列！
- **问题与影响**：用户在搜索结果里点红心收藏一首从未下载到 R2 的网易云（或未来的 QQ）歌曲，然后去“我喜欢”列表看，“来源”列赫然写着 **R2**（让人误以为这首歌已经存进了自己的 Cloudflare R2 云存储），且按“来源”排序时所有在线歌曲都混在 R2 分组里。结合 `LOG-04`，它的“大小”列还是空的，来源 R2 大小却为空，自相矛盾。
- **解决方案**：
  1. 扩展来源分类模型为判别清晰的类型，建议不要继续复用一个混淆“存储位置”和“音源平台”的 `MusicTrackSource`：
     - 存储位置（storage）：`'r2' | 'webdav' | 'alist' | 'none'（纯在线流）`；
     - 内容平台（provider）：`'netease' | 'qq' | 'kugou' | ...`。
  2. 来源列统一显示规则：若曲目已下载落盘到 R2（`track.r2Key` 非空），显示 `R2（网易云离线）` 或直接显示 `网易云` 并在副徽标标“已缓存”；若未落盘纯在线，显示其真实 `provider` 的平台名（`music.provider.netease`、`music.provider.qq` 等 i18n key，复用统一 provider 标签字典），WebDAV/Alist 显示 `WebDAV`/`Alist`；上传本机文件显示 `本地上传`。
  3. `trackSource` 修正返回值并改名或收窄职责（若改名属内部纯函数，检查所有 import 同步更新，运行 `tsc`）；“来源”排序用 `storageOrder + provider` 稳定比较。
- **验收标准**：构造 4 个 fixture（纯网易云在线 `r2Key:null`、已下载 R2 的网易云 `provider:'netease', r2Key:'...'`、WebDAV 曲目、本地上传曲目），在“我喜欢”列表分别显示网易云/在线标识、R2 缓存标识、WebDAV、本地上传，不再全部显示 R2；排序后分组稳定且中英文文案正确。

#### LOG-02（P2）`SongRow` 菜单“从这里播放”与普通播放同回调；转存菜单源限制前后端不一致

- **置信度 / 工作量**：代码铁证 / 1~2 天
- **证据索引**：
  - `src/client/features/music/components/SongRow.tsx:379-384`：
    ```ts
    { id: 'play-from-here', label: musicText('music.song.play_from_here'),
      icon: <Play size={14} />, onSelect: () => onPlay(track) }
    ```
    而上方主播放按钮的回调同样是 `onPlay(track)`，props 类型只接收单个 `track` 而不携带列表上下文（`items` 或起始 index）。
  - `SongRow.tsx:301-313` `downloadLyrics`：把 `lyric.lrc` 和 `lyric.tlyric` 用 `'\n\n'` 直接拼成一个 `.lrc` 文本下载——**原文歌词和翻译歌词被首尾拼接成两段重复时间戳的 LRC**（翻译行时间戳会和原文行交错或重复，其他播放器导入这份 `.lrc` 会出现双倍行），不是主流软件“双语交错同行对齐”或“独立 `.lrc` / 翻译 `.tlyric.lrc`”的正确做法（详见 `FG-07`）。
  - `SongRow.tsx:407`：`...(track.provider === 'netease' ? [转存菜单项] : [])` 只在网易云显示转存；而后端 `music-drive-transfer.ts` 白名单其实声明支持 `netease/qq/kugou/bilibili/subsonic`（只是流白名单 `SRC-03` 没修）。
- **解决方案**：
  1. “从这里播放”必须改变列表上下文：给 `SongRow` 增加可选 prop `onPlayFromHere?: (track: MusicTrack) => void`（由列表容器传入 `(track) => player.playFromQueue(visibleTracks, track)` 或按当前排序/搜索过滤后的 `visibleTracks` 生成新队列并从点击位置播放）。注意要传**当前用户看到的排序和筛选后的列表**（与 `track-order.ts` 顶部注释承诺的 visible-slice 一致），不要传后端未排序的原始数组。如果调用方未提供 `onPlayFromHere`，菜单里宁可隐藏该项也不要显示一个和普通播放一模一样的选项。
  2. 修正歌词导出格式：把 LRC 文本解析成按毫秒时间戳 `timeMs` 对齐的行映射，同一时间点原文与译文放在相邻行（或按主流格式 `<原文>` 换行 `<译文>` 同时间标签），生成标准 UTF-8 `.lrc`；导出逐字版 `.lrcx` 与双语文本模式的选择见第 11 章 `FG-07`。
  3. 转存菜单显示条件与后端统一真源：用 `track` 所属平台对应 `capabilities.transferTargets`（或修复后端后统一支持内置源列表）控制显示，并在点击转存时若该平台尚未开通权限给出明确提示，而不是前端只给网易云入口、后端却声称支持五个源。
- **验收标准**：一个列表有 10 首歌当前排序后第 5 首排第一，右键第 5 首点“从这里播放”后队列顺序为该可见列表第 5 首及其后续歌曲；下载双语歌词 `.lrc` 后每个时间戳下原文与译文相邻且每个时间点只出现对应行，不重复堆叠段落；菜单显隐规则由测试覆盖。

#### LOG-03（P2）搜索类型与页码不进 URL，详情页返回丢失位置；多源类型能力未细分

- **置信度 / 工作量**：代码铁证 / 1~2 天
- **证据索引**：
  - `src/client/features/music/pages/SearchPage.tsx:73`：`const [page, setPage] = useState(1)` 存在组件本地 state；`type`（`'song' | 'album' | 'artist' | ...`）同样是本地 state（非 URL searchParams）。
  - `SearchPage.tsx:109,120`：`replaceAddress('/music/search', next ? `q=${encodeURIComponent(next)}` : '')` —— 替换浏览器地址时只拼 `q` 字符串，直接丢弃原 URL 中可能存在的 `type`、`source`、`page` 参数。
  - `SearchPage.tsx:163`：`fetchPage: (nextPage) => musicApi.search(type, term, nextPage, PAGE_SIZE)` 分页 hook 闭包也未带音源。
  - 从搜索页点歌手/专辑进入 `/music/artist/:id` 再按浏览器“返回”键，若路由切换导致 `SearchPage` 卸载重挂载，本地 state 重置回 `type='song', page=1`，用户前面翻到第 4 页找的歌手瞬间回到第 1 页歌曲列表（浏览体验断档）。
  - 搜索类型能力粒度：`MusicSourceCapabilities.search` 只是一个总 boolean，没有细分支持搜 `song`/`album`/`artist`/`playlist`/`mv` 中哪几类。例如 B 站适配器 `search` 内部遇到非 `'song'` 直接返回空列表（`bilibili/client.ts:115`），若未来多源切到“专辑”Tab 选了 B 站，界面只会安静地显示“没有找到相关音乐”，用户以为是真没有专辑，其实是该平台不支持搜专辑类型。
- **解决方案**：
  1. URL 作为唯一查询状态源：用 `URLSearchParams` 管理 `q`、`type`、`sources`（逗号分隔）、`page`，所有 state 变更通过 `setSearchParams`（保留其他参数合并，禁止覆盖式只拼 `q`），`replaceAddress` 用函数式更新保留已有合法键。翻页时推入 history（`push`）还是替换（`replace`）建议：搜索关键词变化用 `replace`，点击下一页用 `push` 让后退键可以回到上一页。
  2. 从详情页返回保留列表状态：配合 URL 持久化，已自动恢复 `type/sources/page`；此外可用现有 sessionStorage/query cache 缓存最近一次搜索结果摘要 2 分钟，返回时秒开不白屏再后台 revalidate（注意缓存键含 `sources`，见 `ENG-05`）。
  3. 能力细分：在 `MusicSourceCapabilities` 增量增加 `searchTypes?: ReadonlyArray<MusicSearchType>`（不填时默认兼容 `search: true` 的全部已有类型，保证旧调用不破），B 站如实声明 `searchTypes: ['song', 'mv']`（按适配器真实实现声明），UI 切到 B 站不支持的 Tab 时禁用该源勾选或在该源分组卡片明确提示“酷我/B站暂不支持搜索该分类”。
- **验收标准**：在搜索页选择 `type=artist`、`sources=qq`、第 2 页，URL 含对应三个参数；点击进入歌手详情再按浏览器后退，回来仍是 QQ 歌手第 2 页；修改搜索关键词后旧 `type/sources` 不被意外抹掉；B 站不支持歌单 Tab 时给出明确能力提示而非“无结果”。

#### LOG-04（P2）服务端曲目入库输入丢弃 `size` 等有用元数据

- **置信度 / 工作量**：代码铁证 / 0.5~1 天
- **证据索引**：`src/worker/routes/music-library-shared.ts` 的 `parseMusicTrackInput` 只提取白名单基础字段（title/artist/album/duration/coverUrl/format/quality 等），丢弃了客户端搜索结果里已有的 `size`（QQ 搜索结果返回文件大小）以及部分源特定的定位元数据（如 `providerMeta` 里的 `mediaMid`、`sqHash`/`hqHash`、`mountId` 若未正确透传）。`tracks-repo.ts` 的 `upsertTracks` 对应 SQL 参数自然写入 `size = null`（上传完成走 `completeUpload` 显式传 `head.size` 所以有值）。
- **问题与影响**：
  - 在线搜索结果一旦保存进曲库/收藏，原本在搜索卡片上有的文件体积信息丢失，`FavoritesPage`/`AllMusicPage` 的“大小”列变空白、按大小排序全部沉底或无效（与 `LOG-01` 来源 R2 问题叠加更难看）。
  - `providerMeta` 若在清洗时被过度裁剪（例如 QQ `media_mid`、酷狗 `sqHash/hqHash`、Subsonic `mountId` 没进白名单持久化），后续离线重取流时无法拿到当初的高品质 hash 或精确挂载 ID，只能退化为匿名默认请求。建议重点核对 `parseMusicTrackInput` 是否完整保留了这几个**非敏感功能性 providerMeta 键**（cookie/token 类绝不进 `providerMeta`！）。
- **解决方案**：
  1. `parseMusicTrackInput` 增加 `size`（非负安全整数、上限如 `Number.MAX_SAFE_INTEGER`、单位字节）并传给 `upsertTracks` 的 `size` 列；无该字段时存 NULL 而不是 0（0 在展示上可能被当成 0MB）。
  2. 定义严格的**服务端 providerMeta 白名单清洗函数**（按平台分别声明允许的 key 与值类型/长度）：如 QQ `['mediaMid', 'songMid', 'fileFormat']`、酷狗 `['hash', 'hqHash', 'sqHash', 'fileName']`、Subsonic `['mountId']`，仅透传这些非凭据字段（拒绝把整个原始上游 JSON 或 cookie 塞进 `providerMeta`）。这样既持久化了跨源定位信息，又满足铁律 1 隐私最小化。
  3. 已保存行如果之前 size 为 NULL，后续用户再次收藏/解析/播放拿到带 size 的详情时 `upsertTracks` 以 `COALESCE(excluded.size, music_track.size)` 方式补全，不覆盖已有真实值。
- **验收标准**：提交带 `size: 10485760` 和 `providerMeta: { mediaMid: 'x', cookie: 'evil' }` 的入库请求，落库行 `size` 为 10485760、`providerMeta` 里有 `mediaMid` 且绝不包含 `cookie`；大小列显示格式化 MB 数值；原有 null size 老数据展示为 `—` 而非 `0 MB`。

#### LOG-05（P3）上传元数据与本地预览的格式标签细节打磨

- **置信度 / 工作量**：代码确认 / 1 天
- **证据索引**：`src/client/features/music/upload-metadata.ts:158,171` 附近在解析预览阶段优先按文件扩展名或 `format` 猜测设置格式标签，而服务端最终靠魔数纠正（`upload-store.ts:582-589`）；`LOG-05` 与 `UPL-05` 共享 `albumartist` 和多歌手规范化部分。
- **问题与影响**：用户把一个扩展名误命名为 `.mp3` 的 FLAC 拖进上传队列，队列预览列短暂显示 `MP3`，上传完成入库后服务端魔数纠正为 FLAC，用户看着“刚才是 MP3 怎么变成 FLAC 了”（虽然服务端行为是对的，是安全防伪造特性）。预览若能提前轻量检测首 16 字节魔数就能即时告知“文件扩展名与真实格式不符，将按 FLAC 上传”。
- **解决方案**：在 `parseUploadMetadata` 里顺便读取 `file.slice(0, 16)` 的 ArrayBuffer（只有 16 字节，开销极小），做轻量魔数识别（`fLaC`、`ID3`/MPEG frame sync、`OggS`、`RIFF...WAVE`、`ftyp` 等），预览阶段就以真实魔数格式展示格式徽标，若与扩展名不一致给一个小提示“扩展名为 .mp3，实际为 FLAC，将自动修正后缀”。多歌手与 `albumartist` 处理按 `UPL-05` 合并实施，避免两处重复写解析逻辑。
- **验收标准**：名为 `test.mp3` 内容为 `fLaC` 魔数的测试文件入队预览时立即显示 FLAC 格式提示；服务端 `complete` 后最终 `format` 与预览一致。

---

### F. 工程质量、性能、安全与测试盲区（`ENG-01` ~ `ENG-08`）

#### ENG-01（P2）上游请求不随客户端断开而取消；超时只覆盖到响应头且全量读入内存后才限大小

- **置信度 / 工作量**：代码铁证 / 1.5~2 天
- **证据索引**：`src/worker/music/providers/http.ts:23-44` `providerFetch`：
  - 创建了自己的 `AbortController` + `setTimeout` 超时，但没有把外部传入的取消信号（例如 Hono 的 `c.req.raw.signal`）与它串联（无 `AbortSignal.any` 或手动转发监听）。客户端关闭搜索页、取消防抖请求、切歌后，浏览器到 Worker 的连接断了，但 Worker 发往 QQ/网易云上游的请求仍在继续烧子请求配额和上游连接。
  - 超时定时器在 `finally`（约第 41-43 行，`fetch` resolve 拿到响应头之后）就被 `clearTimeout` 清掉了。结果：**服务器慢悠悠地每隔 2 秒吐 1 KB 响应体（慢速滴漏攻击/slowloris 型上游响应），可以无限期占住 Worker 执行时间**。
  - `providerJson` / `providerText`（53、70 行附近）先 `await response.arrayBuffer()` 把整个响应体完整读进内存，第 54/71 行才检查 `byteLength > MAX_RESPONSE_BYTES`（16MB）。如果上游（或恶意/异常 API）返回 500MB 数据，Worker 会先把 500MB 分配进内存才抛“响应过大”，有触发 Worker 128MB 内存上限直接崩溃的风险。
- **解决方案**：
  1. 组合信号：允许 `providerFetch(url, init, { timeoutMs, signal })` 传入外部 signal；内部用 `const controller = new AbortController()` 并同时监听外部 signal（若支持则使用原生 `AbortSignal.any([controller.signal, externalSignal])`，Cloudflare Workers 现代运行时支持；为兼容单测环境写一个小 fallback 工具把外部 abort 转发到 controller.abort）保证内外任意一方取消都能终止 `fetch` 和读流。provider 各方法（`search`、`lyrics`、`stream`）接收来自路由层的 `c.req.raw.signal`（`MusicProvider` 方法 options 里增量加可选 `signal?: AbortSignal`，向后兼容）。
  2. 响应体流式限长读取：新增 `readResponseBytesLimited(response, maxBytes, signal)`——使用 `response.body?.getReader()` 循环 `read()`，累计字节数，一旦超过 `maxBytes` 立即 `await reader.cancel('response_too_large')` 中止连接并抛 413/502 错误，绝不用无保护的 `arrayBuffer()` 一次性吞入；流式读取期间保留/续期一个**总读取超时计时器**（如剩余 body 读取总预算 10s），超时 `controller.abort()` 中断读取。小 JSON API 把 `maxBytes` 保持 16MB 或收紧到 8MB，文本/歌词响应收紧到 2MB（歌词文本一般几十 KB）。
  3. 注意带 `Set-Cookie` 头消费（`headers.getSetCookie()`）时不要把 Set-Cookie 里的敏感值打进错误日志（铁律 1 日志脱敏）。
- **验收标准**：单元测试模拟一个 ReadableStream 前 1MB 正常、后续不断吐字节直到 20MB，断言 `providerJson` 在读到约 `MAX_RESPONSE_BYTES + 1 chunk` 时即抛出并调用 `reader.cancel`，内存中不会出现完整 20MB 缓冲；模拟外部 `AbortSignal.abort()` 后底层 mock fetch 收到 abort 终止；慢滴流响应在总超时时限内被中断。

#### ENG-02（P2）`SongRow` 订阅放大与大列表全量 DOM 渲染性能瓶颈

- **置信度 / 工作量**：代码确认 + 架构估算 / 2~3 天
- **证据索引**：
  - `SongRow.tsx` 内订阅播放器当前曲目/播放状态以及通过 `useMusicLibrary`（或对应 store）获取 `favorites`、`playlists` 等数组后，在组件体内执行 `.some(...)` / `.find(...)` 判断“是否已收藏/所属歌单”等派生布尔值。
  - 云盘 R2、WebDAV、Alist 分页 size 上限可到 100~500（`music-drive` 服务端 `pageSize` 上限 500），R2 一次渲染最多 500 行，每行挂 `DropdownMenu`/`Popover`/`Cover` 图片组件、多个图标 SVG 与 context menu 项定义数组（每次 render 新建菜单 items 数组含 JSX icon）。
- **问题与影响**：
  - 收藏列表有 1000 首歌时，用户给其中 1 首点红心，Zustand 中 `favorites` 数组引用变化 → **所有 1000 个 `SongRow` 订阅通知并执行 `.find` O(N) 扫描**，总计 O(N²)（百万次字符串比较）并可能触发 1000 行 React re-render（即便最终 memo 浅比较 props 不变，组件函数体内的 selector 已经在重跑）。
  - 500 行云盘大列表同时挂载 500 个菜单/Popover 实例，初始渲染 DOM 节点数上万，滚动帧率下降，低端办公电脑风扇起飞。
- **解决方案**（优先零依赖方案，符合铁律 8 不乱加依赖）：
  1. 细粒度派生布尔 selector：Zustand selector 直接返回布尔值或轻量字符串 ID（利用 Zustand 默认 `Object.is` 相等性避免重渲染）：
     - 例如 store 内部维护 `favoriteIdSet: Set<string>`（收藏增删时更新 Set 引用）或 `favoriteIds` 字典，行组件订阅 `useMusicLibrary((s) => s.favoriteSet.has(track.id))`——其他歌曲变化时 Set 引用虽变，但返回的 boolean 不变，该行**完全不 re-render**；需要找歌单列表时把重数据放到弹窗打开时才订阅（菜单没打开前不读取完整歌单列表），`DropdownMenu` 内部菜单内容懒挂载（检查项目 `Menu`/`DropdownMenu` 组件是否已懒渲染 portal 内容，若是则确认未提前执行 map）。
  2. 分页收紧 + 窗口化渲染：云盘与曲库默认分页 pageSize 收敛到合理值（如 50，可选 50/100），对于仍需“一页 500 条”的场景提供简易窗口化（固定行高虚拟列表：容器固定高度 + `onScroll` 计算 `startIndex/endIndex` + 上下 spacer 占位 div，约 50 行纯逻辑自研，不必引入 react-window 新依赖；若项目已有虚拟列表工具则优先复用）。先检查 `package.json` 是否已有 `@tanstack/react-virtual` 等已有依赖——有则用现有库，无则仅做收紧分页 + 懒挂载菜单即可满足首阶段。
  3. 行组件 `React.memo(SongRow)` 配合父组件传入稳定 `onPlay`（`useCallback`）与避免在行内每次渲染创建新 `style` 对象（样式走 className）。
- **验收标准**：React Profiler 或渲染计数测试：渲染 100 行列表后切换第 1 行收藏状态，重渲染行数 ≤ 2 行（旧行/新行）而非全部 100 行；默认分页加载 50 条时 DOM 中渲染的歌曲行不超过 50 个；滚动长列表无明显卡顿（目标滚动帧预算 <16ms/帧为建议目标）。

#### ENG-03（P3）每次播放前的同步 HEAD `mediaProbe` 无缓存放大首音延迟

- **置信度 / 工作量**：代码确认 / 1~2 天（优化项，非阻断 bug）
- **证据索引**：`src/client/features/music/store/player.ts:212-217`：对未离线、特定情况的网易云在线曲目播放前同步 `await musicApi.mediaProbe(sourceUrl, ...)` 探测媒体可用性/信息。
- **问题与影响**：同步 HEAD 探测位于设置 `audio.src` 之前的关键路径上（增加一次 Worker 往返 + 上游 HEAD 往返延迟）；用户连续点击切歌 5 首时，前 4 首如果探测较慢虽然可能有取消逻辑但服务端 HEAD 上游仍在跑（结合 `ENG-01`）。多音源接入后若对每个源都这么干，首音延迟会从几百毫秒变 1~2 秒。
- **解决方案**：把播放前强制探测改为“乐观播放 + 失败回退”（先设置流地址让 `<audio>` 原生开始加载，若播放器 `error` 事件触发再进入跨源 fallback 链 `SRC-11`）；如果某个探测确有必要（如需要预读 `Content-Length` 计算进度条），对同一 `trackKey + quality` 的探测结果做 5~10 分钟内存缓存（过期短 TTL）并在播放请求带上 `AbortController` 取消上一次探测（新歌切歌立即 abort 旧探测）。
- **验收标准**：连续快速点击 5 首歌时前 4 次未完成的 HEAD 探测请求被取消，最终只播放第 5 首且第 5 首不等待多余 HEAD 往返即可触发 `<audio>` 加载。

#### ENG-04（P2）安全加固：带凭据跨域重定向、Subsonic 内网挂载权限与 SSRF 边界专项核查

- **置信度 / 工作量**：部分铁证（`redirect:'follow'`）、部分**待专项验证**（Subsonic 挂载写权限边界，本次只读审查未完整追踪挂载增删路由权限，故如实标注）/ 1~2 天
- **证据索引**：
  - 已有的良好安全实践（必须肯定）：
    - 自定义 HTTP 解析器 `custom/resolver.ts` 强校验 `https:`、禁非 443 端口、拦截私网 IP 与手动跳转（注释明确拒绝在 Worker 执行不可信 JS）。
    - Alist 云端客户端（`src/worker/music/cloud/alist.ts:118-119,152`）主动拒绝私网地址目标并禁止不安全的跨域重定向跟随。
    - 上传文件魔数校验（`upload-store.ts:582-589`）、封面内容嗅探与配额租约；数据库语句参数化；账号 Cookie 加密存储。
  - 需要加固的点 1：`src/worker/music/providers/http.ts:36` `providerFetch` 使用 `redirect: 'follow'`。当调用方把带 `Cookie`、`Authorization` 或 `token` 的请求头传给 QQ/酷狗/Subsonic API 时，如果上游某接口被劫持或配置错误返回指向外部攻击者域名的 302，Worker 运行时的跨域重定向凭据剥离行为不能想当然（不同实现/重定向模式下对自定义 Authorization 头的保留策略存在差异）。跨 origin 跳转时**应用层显式剥离凭据头**是最稳妥的做法。
  - 需要加固的点 2（待验证项，不夸大成已证实漏洞）：Subsonic 挂载的 `baseUrl` 天然需要允许内网 NAS 地址（如 `http://192.168.1.50:4533`），这是自托管正常需求。因此关键不在于“禁内网”，而在于**谁有权添加/修改 Subsonic 挂载**。本次检索确认 `subsonic` 挂载存于 `music_mount` 表，但未能在超时前完整核实所有新增/修改挂载端点是否强制 `requireOwner` 或管理员权限、是否禁止 `169.254.0.0/16` 链路本地地址（云厂商元数据服务 `169.254.169.254`）与云内网元数据域名、是否禁止跟随跳转到 `169.254.169.254` 的重定向。**如果普通非 owner 用户也能添加任意的 Subsonic 挂载 URL，就等于拥有了一个借 Cloudflare Worker 探测公网/私网地址的 SSRF 通道。**
- **解决方案**：
  1. `providerFetch` 默认改 `redirect: 'manual'`（或封装受控跳转循环，最多 3 跳）：每一跳检查目标 URL scheme 合法；如果新 origin 与原始请求 origin 不同，克隆 headers 并**删除 `Cookie`、`Authorization`、`X-...-Token` 等敏感头**（仅保留通用 `User-Agent`/`Accept`），并重新校验目标非 `169.254.169.254` 等链路本地/元数据 IP。若是 audio/video 二进制拉流走 `stream.ts` 的 `fetchWithPolicy` 同样核对跨域时剥离敏感 Cookie（音乐 CDN 跳转一般不需要把网易 Cookie 带给 CDN 之外的域）。
  2. 挂载写权限与网络策略专项核查并补齐：
     - 明确只有 `owner`（或 admin 角色）能新增/修改/删除 Subsonic、WebDAV、Alist 挂载（在路由层校验并写集成测试断言非 owner 返回 403）；
     - 挂载 URL 校验：禁止 `file:`/`gopher:`/`ftp:` 协议、禁止 URL 内嵌明文密码（userinfo），禁止解析后 IP 落在 `169.254.0.0/16`、`100.100.100.200`（阿里云元数据）、`metadata.google.internal` 等云元数据地址；内网网段（192.168/10/172.16）仅允许 owner 显式添加的挂载 host，重定向禁止跳出挂载 origin（Subsonic 请求重定向到另一个陌生 IP 直接拒绝，防 302 跳元数据）。
- **验收标准**：自动化安全测试：mock 上游返回 `302 Location: https://attacker.example/steal`，断言第二次请求的 headers 不含原 `Cookie` 和 `Authorization`；非 owner 用户调用挂载写接口返回 403（若原本就 403 则用测试锁死防回归）；挂载 URL 为 `http://169.254.169.254/latest/meta-data/` 或挂载端返回指向该地址的 302 时被明确拒绝。

#### ENG-05（P1）共享缓存键缺用户/音源上下文且标 `public`，多源与个性化改造埋雷

- **置信度 / 工作量**：代码铁证 / 1~1.5 天
- **证据索引**：`src/worker/routes/music-discovery.ts:105-131` `cachedGuarded`：
  - 第 113 行缓存 key 仅为 `https://inkstone-music-cache.invalid${url.pathname}${url.search}`，**不含 `userId`、不含当前解析到的 `provider` id、不含账号 Cookie 身份**。
  - 第 124 行写入 `cached.headers.set('Cache-Control', 'public, max-age=...')` 并存入 `caches.default`（Cloudflare 机房共享缓存）。
  - 当前挂载它的接口（首页公开榜单/歌单/新歌等发现内容）主要拉公开数据，所以暂时没有演变成大规模越权泄露；但只要未来多音源接入，用户 A 选了 `source=qq` 拉到的首页推荐或榜单 URL 若与网易云路径相同，或者个性化接口（私人 FM/心动模式/日推若复用了该 helper）一旦误用 `cachedGuarded`，就会**跨用户串号（把 A 的私人日推缓存发给 B）**或跨音源串数据。另外即便当前公开接口，`providerFor(c)` 若依赖 `?source=` 或 Header 中的偏好，缓存键没包含在 `url.search` 里的维度就会污染。
- **解决方案**：
  1. 缓存键显式构造命名空间：修改 `cachedGuarded(c, { ttlSeconds, namespace, varyUser = false, providerId, extraKey })`，key 中包含：`namespace`（业务名如 `netease-toplist`）、解析后的 `providerId`、规范化排序后的 query 参数、以及当 `varyUser=true` 时的用户不可逆哈希标识（如 `SHA-256(userId + cookieContextHash)` 的前 16 hex，不可逆不可反推用户 ID）。
  2. 严格区分共享与私有缓存：
     - 仅**绝对不含用户个性化信息、所有用户结果完全一致**的公开接口允许进 `caches.default` 共享缓存，且设置 `Cache-Control: public`；
     - 任何带用户 Cookie 才返回、或按用户 ID/歌单库个性化的响应，**禁用 `caches.default` 共享缓存**（直接每次请求上游，或用进程内短 TTL 按 `userId + 参数` 做内存 Map 缓存最多 1 分钟并设容量上限防 OOM），HTTP 响应头写 `Cache-Control: private, no-store` 或 `private, max-age=60`，绝不让中间代理缓存用户数据。
  3. 测试覆盖缓存隔离行为，避免后续开发新接口顺手套 `cachedGuarded` 酿成大祸。
- **验收标准**：自动化测试：同一请求 URL 分别以 `source=qq` 和 `source=netease` 请求，两次上游 mock 返回不同结果，断言客户端拿到各自源的数据而不是第二次命中第一次的缓存；两个不同登录用户请求同一 URL 的个性化接口时各自拿到自己的数据，响应头不含 `public`；公开榜单缓存键含源标识。

#### ENG-06（P2）文件职责过重、软预算临界、两套上传器重复与魔数散落

- **置信度 / 工作量**：代码与度量铁证 / 3~5 天（随对应重构原子拆分）
- **证据索引**：
  - 物理行数（含空行）：`components/LyricPanel.tsx` **800** 行（正好触达 800 软预算红线）、`store/player.ts` **797**、`components/AlistPanel.tsx` **784**、`worker/music/upload-store.ts` **750**、`pages/HistoryPage.tsx` **734**、`worker/music/download-engine.ts` **729**。`check-file-size.mjs` 虽报通过（全仓 17 个 >800 软预算、无 >1200 硬上限），但音乐核心文件已紧贴悬崖。
  - `pages/CloudDrivePage.tsx` 502 行里塞了：三套云盘源的状态、目录历史栈、选择集、上传状态机与 5 处取消 effect、回收站查询、曲目编辑弹窗、移动弹窗、WebDAV 上传循环。并且 `CloudDriveUpload.tsx`（WebDAV/Alist 上传）与 `store/uploads.ts`（R2 分片上传）是两份重复的状态机代码，违反铁律 7“单一职责”和 KISS/DRY 原则。
  - 魔数内联示例：各分页固定 `limit=500`、`pageSize=100`、并发/超时秒数、`PROXY` 端口等散落在组件与路由中（如 `SearchPage.tsx` 的 `PAGE_SIZE` 提取了常量做得对，云盘 limit 500 则直接写死在查询参数里）。铁律 4 要求魔法数字提具名常量、配置写默认值与校验。
- **解决方案**（遵守“不顺手重构无关代码”“按职责/领域拆分、保持公开导出不变”）：
  1. 上传状态机先行归并：删除 `CloudDriveUpload.tsx` 与 `CloudDrivePage` 内的局部上传循环和进度 state，全部委托给统一的 `src/client/features/music/upload/` 领域目录：
     - `queue-store.ts`（Zustand 状态与派生计数，≤400 行）
     - `task-runner.ts`（并发调度、分片执行、XHR 进度、暂停/取消/重试纯逻辑，≤500 行）
     - `drop-entries.ts`（拖拽目录遍历、`webkitGetAsEntry` 递归与文件名路径清洗，≤250 行）
     - `metadata.ts`（由现有 `upload-metadata.ts` 演进，≤300 行）
  2. `CloudDrivePage` 拆分为按数据源职责的小 hook 与视图面板（目录保持 `pages/parts/` 或新建子目录 `cloud-drive/`）：
     - `useCloudDirectory.ts`（WebDAV/Alist 目录栈、面包屑、目录查询）
     - `useR2Browser.ts`（R2 分页、服务端搜索参数、目录 `dir`、排序与选择集同步）
     - 视图子组件：`CloudR2FileTable.tsx`、`CloudWebdavTable.tsx`、`CloudTrashDrawer.tsx`；`CloudDrivePage.tsx` 只做路由参数绑定与子组件组合，目标控制在 200~300 行。
  3. `LyricPanel.tsx` 拆分（在动歌词多源/偏移功能时顺便做，不单独没事找事大改）：抽 `useLyricPlaybackSync.ts`（逐行/逐字时间索引二分查找、偏移换算）与 `LyricSettingsPopover.tsx`（字号/行距/对齐/模糊背景/±10s 偏移面板）出去，主组件保留歌词展示与滚动定位，拆后均 ≤500 行；公开默认导出路径与 props 契约不变，测试 mock 路径保持兼容（铁律 16 与重构约束）。
  4. `player.ts` 拆分出 `playerPersistence.ts`（队列/音量/进度持久化）与 `playerSourceResolver.ts`（`resolvePlayableUrl`、跨源回退、HEAD 探测策略），store 主文件保留状态组合。所有拆分都是**原子提交**（一次 commit 只拆一个文件/模块并配齐测试），禁止为了压行数把多语句合并成一行或塞注释。
- **验收标准**：上述目标文件均 ≤600 行（满足铁律 16 新/重构模块优先 ≤600 的要求）；`node scripts/check-file-size.mjs` 与 `node scripts/check-feature-boundaries.mjs` 退出码 0；原导入方（如 `from '../store/player'`、`LyricPanel` 默认导入）无需修改路径即可工作，现有测试全部通过。

#### ENG-07（P3）注释、配置文案、死字段与历史报告状态漂移

- **置信度 / 工作量**：代码与文案铁证 / 1 天
- **证据索引**：
  - `src/shared/music/model.ts:10` 注释写 `Alist and external links are not modelled yet`（Alist 和外部链接尚未建模）——而仓库里 `AlistPanel.tsx` 784 行、Alist 挂载上传/转存/导入全部已经大量实现，注释与现实严重相反，误导新读者。
  - `src/shared/locales/zh-CN-music.ts:541`：`'music.settings.download_concurrency.description': '同时提交到队列的任务数；服务端仍逐个下载。'` —— 实测服务端下载调度器 `src/worker/music/download/queue.ts:105-195` **已经实现了按并发数切片并行运行（最多约 5 个任务并行 running）**，文案还在说“服务端仍逐个下载”。（纠正：这里不是“下载并发是假的”，而是**中文文案过时**！）
  - 死契约/零调用接口：`capabilities.proxyStream` 零消费；`/providers` 能力接口前端零调用；`PUT /settings/sources` 前端零调用而前端走了通用 `/settings` 保存导致非 owner 静默回滚。
  - 历史报告漂移：仓库已有 `docs/MUSIC_APP_REVIEW_REPORT_2026-12-20.md`、`docs/MUSIC_RUSTMUSIC_GAP_ANALYSIS_2026-12-23.md`、`docs/music-remediation-plan.md` 等文档，但里面部分已修复条目没有勾销状态，新接手的人容易重复整改或误以为还没修。
- **解决方案**：
  1. 修正 `model.ts:10` 英文注释为真实模型描述（注释保持纯英文，遵守注释规范），把中文场景描述留在文档而非注释里；修正 `zh-CN-music.ts:541` 和对应 `en-US-music.ts` 下载并发说明为实际行为（例如“同时向服务端下载队列提交的最大任务数，服务端按此并发数并行处理”——具体措辞按 `queue.ts` 实际语义核对，不夸大成 R2 并发分片下载）。
  2. 对死契约执行铁律 5：未公开的内部字段 `proxyStream` 直接删除；已对外暴露的 `/providers` 接入客户端并投入使用，`PUT /settings/sources` 接入设置页表单保存（带 owner 权限判断与 403/400 错误反馈）或标记 `@deprecated` 并在 Sunset 后删除，二选一不留僵尸。
  3. 文档治理：在旧的 12-20 审查报告顶部加一段英文或中文“维护状态说明”（docs 不受源码注释规则约束，但为统一建议中文报告加中文说明、代码注释保持英文）注明截至 `2026-12-27` 哪些已解决、哪些由新报告 `MUSIC_APP_REVIEW_REPORT_2026-12-27.md` 取代跟踪；建立 issue/ID 闭环习惯：修复 commit body 引用 `(Closes RSK-01)` 或在文档里勾销 ID。
- **验收标准**：代码内无“Alist 未建模”之类失实注释，下载并发说明与实际代码一致；`git grep proxyStream` 除文档说明外无悬挂引用；非 owner 保存自定义源不再发生静默回滚。

#### ENG-08（P1）测试结构偏单点、缺跨层闭环，导致 208 测试与全部门禁绿灯仍漏 P0/P1

- **置信度 / 工作量**：实测验证铁证 / 3~4 天（随各阶段修复同步补齐）
- **证据索引**：
  - 本次实测 `tests/` 下音乐模块测试规模庞大（106 个 `music-*.test.*` 文件）；本次定向抽跑 25 个最相关测试文件、208 个用例 100% 通过；`tsc -b`、ESLint、Stylelint、i18n/comments/file-size/a11y/hooks/feature-boundaries 六个检查全部退出码 0。但第 6 章 A~D 照样存在 2 个 P0、19 个 P1。
  - 典型盲区对照：
    - `tests/music-store.test.ts:597-625` 只测了共享 `r2Key` 音频对象，没测“封面同时写在 `music_object` 账本行 + 多首曲目/歌单共享 `cover_key`”的组合（`RSK-02` 因此漏网）。
    - 回收站测试（`tests/music-drive.test.ts`）只造纯 MP3 对象，从未造带 `trackId` 的封面账本行去 purge（`RSK-01` 漏网）。
    - `tests/music-sources.test.ts` 只直接实例化 provider 工厂和检查 `SOURCE_CAPS` 常量表，**没有发 HTTP 请求测 `GET /search?source=qq` → 保存/落库 → `GET /media/stream/:id` → `GET /library/lyrics/:id` 的串联链路**（`SRC-01/03/04` 四个断点各测一段时互相以为对方处理了，拼起来全断）。
    - `tests/music-settings-source.test.ts` 只测 settings 的 `sourceQuality` map 归一化，不测 `PUT /settings` 对非 owner 自定义源字段覆盖回旧值后前端是否假保存。
    - `tests/music-search.test.tsx` 断言点击后导航路径字符串，不断言目标详情页真的能用该平台打开（`SRC-05`）。
- **问题与根因**：项目测试偏重“纯函数输入输出”和“mock 掉中间层的孤立模块单测”，缺少**带真实路由栈（Hono `app.request`）+ 真实 SQL 引擎（D1 兼容 SQLite / miniflare / better-sqlite3 测试库，复用仓库现有测试基建）+ 内存 R2 mock + 仅 mock 外部 `fetch` 上游边界**的纵向集成测试。当契约断层发生在层与层之间时，单测因为把相邻层 mock 掉了而永远绿。
- **解决方案**（严格遵循 AGENTS 测试规范：断言真实输出/SQL/状态，禁止读源码字符串 `toContain` 锁实现）：
  1. 新增 **12 组跨层行为测试套件**（放在 `tests/` 下按域命名，测试文件豁免行数限制）：
     1. `music-cover-lifecycle.test.ts`：共享封面账本 + 多曲目/歌单 `cover_key` 引用计数 + `deleteTrack` 不误删共享封面 + 封面单独软删/恢复/清除不碰曲目。
     2. `music-trash-purge-batch.test.ts`：同曲音频与封面同批清除时 `removed`/`skipped` 互斥，结果与实际 R2 mock 剩余键集合一致。
     3. `music-multisource-search-play.test.ts`：开启 QQ mock 开关 → HTTP `GET /search?...&sources=qq` → 返回曲目点击播放走流接口（断言带 Range 透传）与歌词接口返回 200；分别用返回行 `id` 和 `(provider, providerId)` 访问验证不串 ID。
     4. `music-provider-stream-security.test.ts`：QQ/酷狗/B站 CDN 白名单 host 放行、evil.com 与 169.254.169.254 拒绝、302 跨域剥离 Cookie、Subsonic 第 2 挂载播放命中 `m2` baseUrl。
     5. `music-quality-contract.test.ts`：QQ lossless filename `.flac`、Cookie uin 透传、media_mid 使用；酷狗 sqHash/hqHash 按 quality 选择；回退音质标签如实反映实际返回。
     6. `music-upload-queue-navigation.test.tsx`：组件集成渲染云盘页，开始慢速上传后模拟切换 `dir`、切换 Tab、点击“管理上传”按钮，断言任务 `AbortSignal` 未 aborted 且最终 complete。
     7. `music-webdav-upload-progress.test.ts`：mock XHR 触发 progress 事件与 `abort()`，断言 WebDAV/Alist 百分比真实变化、取消中断在途请求、失败不阻塞后续文件。
     8. `music-drop-folder.test.ts`：含 `webkitGetAsEntry` 多批 `readEntries`（100+100+20+[]）的目录树遍历、深度/数量超限报错、同名不同目录去重键区分。
     9. `music-upload-index-commit.test.ts`：目录增量索引两阶段提交——部分失败/取消不写入索引、下次重扫仍包含失败项、localStorage 满配额告警。
     10. `music-resume-upload.test.ts`：上传 4/10 分片后重建 store，通过 `resumeUploadId` 续传只请求第 5~10 分片并完成。
     11. `music-discovery-cache-isolation.test.ts`：不同 `source`、不同用户 Cookie 上下文请求共享缓存 helper 路由互不串数据。
     12. `music-owner-settings-auth.test.ts` + `music-account-cookie.test.ts`：非 owner 自定义源权限与 UI 一致性（403 或禁用态，不返回假 200）；QQ/B站 Cookie 保存后 provider 请求真实携带对应头；挂载接口非 owner 403。
  2. 组件测试规范：用 Testing Library 用户交互（`userEvent.click/type/keyboard`）触发真实按钮和输入框，断言 DOM 文本、`progress` 的 `value` 属性、菜单开关与焦点归还，不断言内部 useState 名字或源码文本。
  3. CI/本地门禁对齐：确保这些测试文件纳入默认 Vitest include（不放进被排除的慢测试目录里而无人运行），PR 必跑。
- **验收标准**：以上 12 组测试在**未修复的旧代码上按预期失败（复现缺陷红）**，在对应阶段修复后全部转绿——“先写失败测试复现、再修代码变绿”作为修复验收流程强制执行（符合铁律 6 与铁律 9）。

---

## 7. 多音源全链路断点矩阵与根因图

### 7.1 为什么“搜索音源只有网易云”——一整张图看懂断在哪

后端确实写了不少多源适配器代码，但**从用户眼睛到平台服务器**要经过 8 道门，目前每一道门都有不同的锁：

```text
[用户打开 /music/search]
   │
   ▼
① UI 无平台选择器 ──► SearchPage 只调 musicApi.search(type, q, page, limit)（SRC-01）
   │
   ▼
② 客户端 API 封装 ──► api.ts search() 不拼 source 参数（SRC-01）
   │
   ▼
③ Hono 搜索路由 /search ──► providerFor(c) 默认 'netease'；缓存 cachedGuarded 不含源键（SRC-01 / ENG-05）
   │
   ▼
④ 平台开关 env.MUSIC_ENABLE_* ──► QQ/酷狗/B站默认 false（需 env='1'，.env.example 里根本没写）；Subsonic 默认 true（SRC-02）
   │
   ▼
⑤ 账号凭据注入 ──► QQ/酷狗后端读 Cookie 槽但无 API/UI 写入；B站 createBilibiliProvider(_cookie) 直接忽略；Subsonic 只读第一个挂载（SRC-06）
   │
   ▼
⑥ 上游搜索与结果归一化 ──► 搜索本身可能返回了（证明 SRC-01/05）：
   │    · 艺人 ID 缺失或用歌手名冒充（B站/Subsonic）→ 点艺人跳网易云 404（SRC-05）
   │    · 音质/大小/格式信息未完整落库（SRC-07 / LOG-04）
   │    · 封面域名默认不在代理白名单 → 封面占位（SRC-08）
   │
   ▼
⑦ 点播落库与取流 ──►
   │    a) 落库 parseMusicTrackInput 丢弃 raw.id → newId()，客户端忽略 upsertTracks 返回的新 id（SRC-04）
   │    b) 客户端拿原 providerId 请求 /stream/:trackId → 服务端 findTrack('netease', id) 查不到 → 404（SRC-04）
   │    c) 就算手动传对了本地 id，stream() 内部非 custom 分支用 fetchAllowedMusicUrl（仅放行 *.163.com / *.126.net）→ QQ/酷狗/B站 CDN 被拦截 → 502 music_source_unavailable（SRC-03）
   │
   ▼
⑧ 歌词显示 / 离线下载 / 转存 ──►
        · 歌词路由同样 findTrack('netease', id) → 404；播放竞态导致网易云偶发假“无歌词”（SRC-04）
        · 下载 download-engine.ts:416 和转存 music-drive-transfer.ts:129 同样用网易云白名单 → 失败（SRC-03）
        · B站 lyrics:true 但实际恒 null → 歌词匹配候选里出现 B站，选了必报无歌词（SRC-09）
```

> 一句话总结：**不是“后端完全没有 QQ/酷狗代码”，而是“UI 没门进去、进去了 URL 查不到行、查到行流又被网易云域名锁拦死”。** 修多源必须按上面 ①→⑧ 顺序全链打通并做端到端测试，只改 `api.ts` 加个下拉框属于“看起来改了、用户一点就报错”的假修复。

### 7.2 各平台能力现状与断点对照表（基于代码实证，非凭能力表字面）

| 环节 / 能力 | 网易云 (netease) | QQ音乐 (qq) | 酷狗 (kugou) | B站 (bilibili) | Subsonic | 自定义解析 (custom) |
|---|---|---|---|---|---|---|
| 开关默认状态 | 恒开 | env 默认关 | env 默认关 | env 默认关 | **默认开** | 需在设置开启且配 URL |
| 适配器文件 | `providers/netease/` | `providers/qq/client.ts` | `providers/kugou/client.ts` | `providers/bilibili/client.ts` | `providers/subsonic/client.ts` | `providers/custom/resolver.ts` |
| 官方搜索代码 | ✅ 完整 | ⚠️ 有实现，UI 不可达 | ⚠️ 有实现，UI 不可达 | ⚠️ 有实现，仅 song 有效 | ⚠️ 有实现，仅搜第一个挂载 | ❌ 非搜索引擎，只是 URL 解析器 |
| UI 搜索入口 | ✅ | ❌ 无 | ❌ 无 | ❌ 无 | ❌ 无（挂载列表页仅挂载管理） | ❌（只作播放解析器） |
| 歌词支持真实性 | ✅ LRC/逐字/翻译 | ⚠️ 需真实回归测试 | ❌ KRC yrc 分支 `lrc` 取值异常（`SRC-10`） | ❌ 能力表写 true 实现恒 null（`SRC-09`） | ⚠️ 声明 true，依赖服务端实现与挂载选择 | ❌ 不支持（歌词仍需平台源） |
| 音质参数传递 | ✅ 支持多档 | ⚠️ 忽略 uin/media_mid/后缀，hires 映射重叠（`SRC-07`） | ❌ 完全忽略 quality 固定 standard | ⚠️ 未登录固定 BILI_HEADERS 限音质，Cookie 被丢（`SRC-06`） | ⚠️ 原文件直连为主 | ⚠️ 传 quality 字符串但猜后缀不准 |
| 官方流播放 | ✅ 域名白名单内可播 | ❌ 非 custom 被网易云 CDN 白名单拦（`SRC-03`）+ ID 404（`SRC-04`） | ❌ 同左 | ❌ 同左（且 Cookie 未带可能 403） | ❌ 私网/HTTP 地址与 ID 挂载错配双重风险（`SRC-03/06`） | ✅ 走 `fetchRelayableMusicSource`（需先过 ID 关） |
| 后台离线下载到 R2 | ✅ | ❌ 被 `download-engine.ts:416` 拦截 | ❌ 同左 | ❌ 同左 | ❌ 同左 | ⚠️ custom 源可下，格式后缀可能猜错 |
| 转存到 WebDAV/Alist | ✅ | ❌ `music-drive-transfer.ts:129` 拦截，UI 菜单也只给 netease | ❌ 同左 | ❌ 同左 | ❌ 同左 | ⚠️ UI 菜单只给 netease 不显示入口 |
| 平台账号绑定 UI | ✅ 扫码 + Cookie | ❌ 仅后端工厂支持传 Cookie | ❌ 仅后端工厂支持传 Cookie | ❌ 无且适配器丢 Cookie | ✅ 挂载表单（多挂载取流选错） | ✅ 设置页 URL/JSON 路径表单 |
| 封面代理默认可用 | ✅ `music.126.net` 等 | ❌ `y.gtimg.cn` 默认未白名单（`SRC-08`） | ❌ 酷狗图床默认未白名单 | ❌ `hdslb.com` 默认未白名单 | ❌ 封面 URL 缺鉴权且强制 HTTPS | ❌ 非网易封面默认受限 |
| 歌手/专辑详情页 | ✅ | ❌ 能力 `artists/albums:false` + 路由默认 netease | ❌ 同左 | ❌ 用 UP 主名字当 artistId | ❌ 用歌手名当 artistId + 默认 netease | N/A |

### 7.3 修复顺序原则（避免“头痛医头、点一下就冒新 bug”）

按依赖关系必须从底层往上修，建议严格遵循下面的拓扑顺序（对应第 13 章 Phase 2 的提交切分）：

1. **先修身份契约与通用查找（`SRC-04`、`LOG-04`）**：否则平台搜出来一保存就换 ID，后面流、歌词、收藏、歌单全乱。
2. **再修官方流安全拉取层（`SRC-03`）+ 能力表纠偏（`SRC-09`）**：统一 `fetchProviderMusicSource` 替代三处复制的白名单三元；B 站 `lyrics:false`、酷狗 `sourceQuality` 对齐。
3. **接通账号与多挂载上下文（`SRC-06`、`SRC-08`）**：QQ/酷狗 Cookie 路由与 UI、B 站真正带 Cookie、Subsonic 按 `mountId` 解析和代理封面。
4. **修音质真实传递与歌词字段（`SRC-07`、`SRC-10`）**。
5. **最后开放搜索 UI、URL 状态与跨平台跳转（`SRC-01`、`SRC-02`、`SRC-05`、`LOG-03`、`ENG-05`）**：此时前端开放入口时，后端每一环都已经过集成测试兜底，用户点任何平台按钮都是真正能用的功能。
6. **酷我新适配器（`SRC-12`）** 可以在第 1~2 步完成后并行开发，复用已打通的通用身份与拉流管道，接入即通，不需要再单独给它开绿色通道。

---

## 8. `LenoMusic` 对标分析：音源实现、搜索策略与可移植性评估

参考项目路径：`E:\projects\ref\LenoMusic`（基于 `.leno` 语言编写的本地桌面音乐软件）。用户截图 4 展示了它的搜索页界面：平台多选复选框、格式/大小/来源列、右键菜单（试听/下载/歌词等）、底部“无直链 31 / 试听片段 3”的探测统计与“重试隐藏”按钮。下面把它的**真实源码**拆开核对，避免只看界面想当然。

### 8.1 音源注册真相（纠正凭界面猜测的两个误判）

`dl_engine.leno:102-110` 的 `sources()` 注册表是唯一权威清单：

| 音源 ID | 显示名 | Leno 默认启用标志 | 真实实现状态（代码证据） | 对 Inkstone 的启示 |
|---|---|---|---|---|
| `kuwo` | 酷我 | `"1"`（第一顺位） | **已实现**：`kuwo_core.leno` 官方搜索 + `MINFO` 多档解析 + 酷我逐字歌词解析 | **优先补齐**（Inkstone 完全缺失） |
| `netease` | 网易云 | `"1"` | 已实现 | Inkstone 已有（目前唯一对普通用户可见的源） |
| `kugou` | 酷狗 | `"1"` | 已实现（含独立歌词 `kugou_lyric.leno`） | Inkstone 适配器有，但链路断、音质忽略 |
| `qq` | QQ音乐 | `"1"` | 已实现（`qq_crypto.leno` 等注明需要 QIMEI36 设备指纹参数） | Inkstone 适配器有，需修音质/Cookie/uin |
| `migu` | 咪咕 | **`"0"`** | **未实现/待移植**：`dl_engine.leno:108` 注释与标志位明写“待移植”，所以截图里它是灰色禁用 | 不能靠“抄 Leno”得到咪咕，须独立自研排期 |
| `yinyueku` | 音乐库 | `"1"` | **第三方聚合站 api.php**，`417-423` 行实测单请求 12~16 秒、经常超 20s，需放宽到 35s；体积要逐首探 | 不建议内置为官方平台，走用户自建解析端点 |

**结论**：用户想要“更多音源”，最快见效且技术最扎实的组合是 **打通现有 QQ + 酷狗官方源（修复链路） → 新增酷我（Kuwo）官方源 → 按需补 B站 Cookie/多挂载 Subsonic → 独立评估咪咕**。而不是把 Leno 的 6 个复选框原样搬来（其中一个还是空壳）。

### 8.2 `LenoMusic` 值得直接吸收的设计与算法

#### 1. 两阶段搜索：先拿轻量元数据列表，再受预算约束探测直链体积

Leno 不是傻等所有源把每个文件的直链和字节数都下载回来才显示列表，而是分两层：

- **第一阶段（快，展示列表）**：各平台并发搜索拿标题、歌手、专辑、时长、音质标签与 `MINFO` 标称体积（`kuwo_core.leno:25-55` 的 `SongInfo`），先渲染进表格。
- **第二阶段（探测真实体积与可用直链，严格受预算和并发上限约束）**：`dl_engine.leno:450-495` `probe_rows_budget`：
  - 全局时间预算 `budget`（到点就收工，不拖死整页）；
  - 单行探测超时 6 秒；
  - 已经有 `has_size` 元数据的行直接跳过网络探测（减少无意义请求）；
  - 探测并发数经验标定：`dl_engine.leno:123-128` `PROBE_THREADS = 12`，注释记录了实测演进：“4 源×10 条串行约 26s → 5 路约 9s → 8 路约 5.6s”，同时提醒公开接口不能无限制加并发（会被风控限流）。
- **任务切片必须“轮转切片”而非“连续切块”**：`dl_engine.leno:505-522` `slice_rows` 注释记录了真实踩坑——如果按连续区间分给不同 worker，慢源（如聚合站）集中的那一段会全落在同一个慢线程上，其他线程早早干完干等；改为轮转分配（第 i 条分给第 `i % N` 个 worker）后，实测耗时从 **8.06s 降到 6.5s**。

> **对 Inkstone 的落地建议（结合 Cloudflare Worker 环境调整）**：
> Leno 是本地桌面进程，可以多线程跑几秒甚至几十秒；Cloudflare Worker 有**单次请求子请求数（subrequests）上限、CPU 时间与外部连接时长限制**，不能在一个搜索 HTTP 请求里同步探测 6 个源 × 100 行 = 600 次 HEAD！正确做法是：
> 1. 第一阶段搜索直接展示已知信息（`MINFO` 体积直接填进大小列，未知标 `—`）；
> 2. 体积/直链可用性探测**放到浏览器侧按可见行/当前分页发起**（或单独按需批量探测端点），每批最多 20~30 条、轮转混合各源、单行超时 4~6s、总批次超时预算 ≤12s，并做 5 分钟短缓存（`Map<trackKey+quality, { playable, size, probedAt }>`，内存或 KV 视现状而定）；
> 3. 用户点击“播放”或“下载”时触发的按需解析优先级最高，不依赖后台批量探测全部完成。

#### 2. 试听片段识别与“不可播原因透明化”

- Leno `dl_engine.leno:532-542` `trial_clip`：用 `字节数 < 时长 × 阈值` 估算是否只是 30 秒试听片段——普通 MP3 阈值取约 `5500 B/s`（对应低码率），`flac/wav/ape` 无损取约 `20000 B/s`（防止把无损小文件误判）；**时长未知或 `< 60 秒` 不判为试听片段**（避免把本来就只有 40 秒的 Intro 或纯音乐短曲误杀）。
- `dl_engine.leno:546-554` `keep_downloadable` 把无体积行与试听片段过滤掉，并在界面底部显示“无直链 31 / 试听片段 3”和“重试隐藏”按钮（截图 4 底部可见）。
- **Inkstone 借鉴改进**：不要像 Leno 默认把行悄悄藏起来（用户会疑惑“我搜《海阔天空》怎么只有 8 条，另外 30 条呢？”）。Inkstone 在搜索列表**默认保留所有行**，给不可播或仅试听的行加清晰的状态徽章：
  - `可播`（正常）
  - `仅试听片段`（黄色徽标，tooltip 说明“音源仅提供约 30s 试听，可尝试切换其他音源版本”）
  - `无可用直链`（灰色徽标，不阻塞点击，点播放自动触发跨源 fallback）
  顶部筛选栏提供复选框 `只看可播` 和 `隐藏试听片段`，旁边显示“已折叠 N 条不可播 [查看]”——既保留了 Leno 的高效筛选，又不隐藏信息黑盒。

#### 3. 音频头魔数与真实格式核验（“不信标签信字节”）

- Leno `test/test_cover_urls.leno:50-59` 中的 `audioheadok` 逻辑：
  - 期望 `flac` 时必须看到 `fLaC` 魔数，**拒绝 `ID3` 头冒充 FLAC 降档货**；
  - 拒绝响应头内容是 `<html` / `<!DOCTYPE` 的错误页/风控拦截页；
  - 正确放行 MP3 帧同步/`ID3` 与 `OggS`。
- `test/test_thirdparty.leno:94,107,115` 测试反复强调：格式判断以**真实返回的文件扩展名/音频头为准**，不能信请求时传的 `quality` 标签。
- **Inkstone 落地**：把这条原则接入 `fetchProviderMusicSource` 的代理首块检查和下载引擎落盘校验：
  - 代理流播放：首字节块检查是否为 `<html` 错误页（QQ/酷狗无权限时常返回 200 状态码但 body 是一段 XML/HTML 错误信息！现有代码若只看 HTTP 200 就会把 HTML 喂给 `<audio>` 报解码失败）；遇到 HTML/XML 错误体立即判为 `source_unavailable` 并进入跨源换源，而不是当音频播放失败卡死；
  - 离线下载与分片上传 complete：已完成上传的魔数校验已有，下载落盘前校验与目标 `format` 一致性并在扩展名处使用真实探测格式。

#### 4. 歌词格式治理与多模式导出

- Leno `dl_engine.leno:153-166` `LYRIC_MODE` 支持：
  - `both`：双语（原文 + 译文）
  - `orig`：仅原文
  - `trans`：仅译文（酷我译文行以 `<0,0>` 标识行做过滤区分）
- `test/test_lyric_mode.leno:44-56` `filter_lrcx` 测试演示了从逐字歌词提取纯行级歌词时的清洗规则（去 `<...>` 逐字标签、过滤 0,0 占位行）；`test/test_netease_lyric_merge.leno:91` 验证了合并导出 `.lrc` 时使用 CRLF 换行对齐细节。
- **Inkstone 落地**：直接用来修正 `SongRow.tsx:301-313` 粗糙的 `lrc + '\n\n' + tlyric` 拼接 bug（`LOG-02`），并作为 `FG-07` 歌词导出工具的设计蓝本。

#### 5. 请求头整表替换防串源

- Leno `dl_engine.leno:229-241` `preparefor`：每次切换平台音源取流时，用 `replaceHeaders` **整表替换** `User-Agent` 和 `Referer`，注释明确是为了避免网易的 Referer 和 QQ 的 Referer 叠加或残留。
- **Inkstone 对照**：`src/worker/music/stream.ts:231` 写的是 `{ ...upstreamHeaders, ...source.headers }`，而 `upstreamHeaders`（`stream.ts:168-172`）默认塞了网易的 `Referer: https://music.163.com`（常量见 44 行）。只要 QQ/酷狗某次返回的 `source.headers` 没显式给 `Referer`（或大小写写成 `referer` 导致对象合并成两个 key），请求头里就带着网易 Referer 去打酷狗/QQ CDN，可能被防盗链 403。
- **Inkstone 落地**：像 Leno 一样在发请求前做 **header key 大小写归一化 + 按平台 base 模板覆盖**：先根据 `providerId` 选该平台默认 UA/Referer 模板，再用 `source.headers` 规范化小写键覆盖，绝不让网易默认头残留到非网易云请求。

### 8.3 绝对不能照搬进 Inkstone 的做法（安全与架构红线）

1. **全局关闭 TLS 证书校验（绝对红线）**：
   - Leno 源码中大量出现 `client.setSSLVerify(false, false)`：`dl_engine.leno:362,455,784`、`kugou_lyric.leno:32`、`kuwo_lyric.leno:113,191`、`musicdl.leno:180`、`netease_lyric.leno:142`、`qq_crypto.leno:191`、`qq_lyric.leno:39`、`thirdparty.leno:114`、`yinyueku_lyric.leno:41`。
   - 这是把 HTTPS 的中间人防护亲手关掉！在桌面工具里为了绕某些站点证书链不全而这么做已经很危险，在服务端 Worker 里这么做会违反 Inkstone `AGENTS.md` 铁律 1（安全与隐私），导致平台 Cookie、用户账号凭据在链路上暴露风险。**Inkstone 所有上游请求必须保留默认 TLS 证书校验；遇到证书异常的站点宁可标不可用，绝不加 `rejectUnauthorized: false` 类参数。**
2. **在 Cloudflare Worker 内执行第三方 JS 插件脚本（洛雪 `.js` 音源脚本直跑）**：
   - Leno 项目本身不跑任意洛雪 JS 脚本（它的 `musicdl.leno` 等是编译/内建函数），但主流音乐圈常见的“自定义音源”指的是洛雪（LX Music）`.js` 脚本或 MusicFree 插件。
   - 这类脚本通常含 `eval`、混淆代码与任意 HTTP 请求。`AGENTS.md` 铁律 1 明确**禁止无评审使用 `eval`/`new Function`**；Inkstone `custom/resolver.ts:4-6` 注释也明确拒绝在 Worker 内执行不受信 JS。
   - 未来若要支持插件生态，正确路径（见 `FG-16`）是：
     - **路径 A（推荐，零服务端代码执行风险）**：用户自行部署一个独立的桌面/家庭服务器伴生解析服务（在那台机器上跑 Node 沙箱/洛雪脚本），Inkstone 只通过配置好的“自定义声明式 HTTP 解析源”调用这个用户自己的服务端点。Worker 只做 HTTPS 模板请求与响应字段映射；
     - **路径 B（中长期探索）**：参考 MusicFree 官方插件机制——刮削插件以 **Extism WASI WASM** 运行在受限沙箱中，声明权限与宿主函数接口（官方文档 `https://ansgoo.github.io/music-free-site/plugin`）。但 MusicFree 官方文档也指出刮削类能力若涉及复杂加密，更偏向独立进程设备插件。引入 WASM 运行时前须验证 Cloudflare Worker 对 Wasm 实例化体积与 CPU 预算的支持，**不要首期为了追新引入未验证抽象**（AGENTS 核心原则）。
3. **第三方解析兜底绕过平台版权/会员限制**：Leno 酷我 `kuwo_core.leno` 头部注明“官方取链失败走第三方兜底”。在 Inkstone 这类可多用户部署、托管在 Cloudflare 上的 Web 应用中，主动把官方付费/VIP 歌曲送去来路不明的第三方解析接口破解直链，有明确的版权合规、接口投毒（返回恶意音频/HTML）与稳定性风险。**Inkstone 应只取官方公开可播流（用户自己有 VIP Cookie 则用用户自己的合法权益），取不到时如实标注“无播放版权/需会员”并尝试跨平台其他官方源，不做破解兜底。**
4. **本地多线程句柄与原生文件系统模型**：Leno 的 `dl_engine`、本地磁盘写入与多线程 `dl` 命令是本地桌面程序模型。Inkstone 是 Worker + R2 + 浏览器 `<audio>` 架构，不能照搬“下载到本地固定目录再打开”或 Worker 单请求内几百并发探测的模型（按 8.2.1 改为浏览器侧按需分批探测）。

---

## 9. 多音源目标架构与接口设计（未实施，供开发阶段执行）

> 设计总纲：KISS、优先复用现有适配器与共享类型、增量迁移只增不改、公共 API 变更向后兼容并给弃用窗口、绝不牺牲 SSRF 与版权安全。

### 9.1 曲目身份统一（解决所有 404 与串源的地基）

**核心问题**：现在 `track.id` 在内存里是平台 `providerId`，落库后变成数据库行 `id`，两套 ID 混用。

**目标模型**：
1. 在共享层（`src/shared/music/model.ts` 或 `src/shared/music/track-key.ts`，若已有 `musicTrackKey` 则复用并写注释明确）定义**全局稳定复合键**：
   ```ts
   // Canonical cross-source identity: `<provider>:<providerId>` (URL-encoded providerId when needed).
   export function musicTrackKey(provider: MusicProviderId, providerId: string): string
   export function parseMusicTrackKey(key: string): { provider: MusicProviderId; providerId: string } | null
   ```
   注意：Subsonic 的 `providerId` 已经是 `${mountId}:${song.id}`，包含冒号——所以 `parseMusicTrackKey` 只按**第一个冒号**分割 provider 前缀，剩余整段原样作为 `providerId`（含后续冒号），并写单测覆盖 `subsonic:m1:song:1` 这种嵌套冒号情形！
2. 数据库主键 `music_track.id` 继续作为本地曲库行 ID 用于歌单关联、外键和兼容旧链接；`(user_id, provider, provider_id)` 建立唯一索引（先核查现有 `tracks-repo.ts` 是否已有该唯一索引——若已有则确保 `upsertTracks` 冲突更新走 `(user_id, provider, provider_id)` 而不是重复插入新行；若没有则在增量迁移补普通索引或部分唯一索引前**先查重清洗存量数据**，防迁移失败）。**重要安全核查**：当前 `upsertTracks` 若因为客户端每次传不同临时 ID 而每次插入新行（产生同一首 QQ 歌在 `music_track` 里有 5 条不同 `id` 的重复行），那除了 404 外还有**曲库重复膨胀 bug**！实施第一步先用一条 SQL 统计 `SELECT provider, provider_id, COUNT(*) FROM music_track GROUP BY 1,2 HAVING COUNT(*) > 1` 验证存量重复情况，若有则在迁移中先合并保留最早/最全行并迁移歌单引用，再加唯一约束。
3. 路由与 API 契约（全部新增/可选参数，旧路径保留并带 Sunset 弃用头）：
   - 保存/收藏/批量入库接口 `POST /api/music/tracks`（或现有 `upsertTracks` 对应路由）**返回完整的落库后 `MusicTrack[]`**（含真实数据库 `id`、`provider`、`providerId`、`updatedAt`），客户端 `player.ts` 收到后把队列里的临时对象替换为服务端对象。
   - 流路由新增按复合键/显式平台取流方式：
     - `GET /api/music/media/stream/:trackKey`（其中 `:trackKey` 经 `parseMusicTrackKey` 解析，如 `qq:004abc`，`encodeURIComponent` 处理特殊字符）；
     - 保留 `GET /api/music/media/stream/:id` 旧行为：先按主键 `id` 查；查不到且未显式给 source 时走 `netease` 兼容回退，并响应 `Deprecation: true`、`Sunset: Sat, 31 Mar 2027 00:00:00 GMT`（复用 `src/worker/music/deprecation.ts:1-2` 的 `MUSIC_DEPRECATION_SUNSET`）+ `Link` 头指向新规范端点。
   - 歌词 `/library/lyrics/:trackId` 同样支持传规范 `trackKey`（或 query 带 `provider`+`providerId`），并且**未落库曲目也可按 `(provider, providerId)` 只读查歌词**，内部用 `musicTrackKey` 读写歌词缓存表，不要求必须先有 `music_track` 行。歌词匹配应用（apply）沿用现有空歌词 404 保护（`music.ts:274-278`）并落 `music_lyric(track_key)`。
4. 前端队列对象规范：播放器 `store/player.ts` 内所有队列项始终保存服务端确认的 `MusicTrack`（`id` 为行 ID）并额外冗余 `provider` 和 `providerId`。调用 `musicApi.streamUrl(track)` 时**统一由 `api.ts` 生成规范 URL**（用 `musicTrackKey(track.provider, track.providerId)` 或 `track.id`，全局只此一处函数生成播放 URL，禁止各组件手写 `/stream/${track.id}` 模板字符串——铁律 3/DRY）。

### 9.2 音源注册、能力模型与开关统一

1. 扩展 `MusicSourceCapabilities`（增量可选字段，老字段不删，避免外部类型使用方报错；稳定后再按弃用流程清理）：
   ```ts
   interface MusicSourceCapabilities {
     // existing fields preserved...
     search: boolean
     searchTypes?: ReadonlyArray<MusicSearchType> // default derived from search flag when omitted
     lyrics: boolean                              // truthful implementation check
     sourceQuality: boolean                       // only true when quality param is honored
     cookieAuth?: boolean                         // supports manual cookie paste
     qrLogin?: boolean                            // supports QR login flow (e.g. netease)
     multiMount?: boolean                         // Subsonic: providerId carries mountId
     officialCdnStream?: boolean                  // supported by unified provider media fetcher
     transfer?: boolean                           // supported by transfer target whitelist
   }
   ```
2. 注册流程清单（新增一个平台如 `kuwo` 时必须改全的单一检查表，写进开发文档防漏项）：
   - `MusicProviderId` 联合类型（`src/shared/music/model.ts`）与 `MusicSourceId` 集合；
   - `musicProviderFor` 工厂分支（`providers/account.ts`）与 `getAccountCookie` 支持；
   - `musicSourceCapabilities` 能力项与 `musicSourceEnabled` 开关映射；
   - `providers/kuwo/` 目录按 `client.ts`（组装门面）+ `search.ts` + `stream.ts` + `lyrics.ts` + `normalize.ts` 拆分，每个文件 ≤300~500 行；
   - `.env.example` 中 `MUSIC_ENABLE_KUWO` 示例与 README 说明；
   - `MUSIC_COVER_HOSTS` 或内置可信封面域补充该平台图床；
   - 前端 i18n `music.provider.kuwo`（中英文同步）、平台徽章样式（颜色走设计令牌 CSS 变量，不硬编码 `#hex` 散落组件内）；
   - 契约测试验证能力表与真实实现一致（`ENG-08`）。
3. 开关默认策略统一建议：
   - 公网官方源（`netease` 保持默认开以兼容现状；`qq`、`kugou`、`kuwo`、`bilibili`）统一为 `MUSIC_ENABLE_<NAME>` 显式 `'1'`/`'true'` 开启，并在设置页“可用平台”展示未开启源的灰显说明“部署管理员可通过环境变量 `MUSIC_ENABLE_QQ` 开启”；
   - `subsonic` 维持“有 active 挂载则可用，`MUSIC_ENABLE_SUBSONIC=0` 可强制关”并在文档明确写出这条规则，消除隐式魔法。

### 9.3 搜索 API 与多源并发调度设计

1. 向后兼容的单端点扩展：`GET /api/music/search`
   - 查询参数：`q`（必填非空、最大长度 120）、`type`（默认 `song`）、`page`（默认 1）、`limit`（默认 30、上限 50）、`source`（可选单源，如 `qq`，覆盖旧的 `providerFor` 选择）、`sources`（可选逗号分隔多源，如 `netease,qq,kugou`，与 `source` 二选一，同时传时报 400 参数冲突避免歧义）。
   - 不传 `source`/`sources` 时严格保持旧返回格式 `{ items, page, limit, total?, hasMore? }`（只含默认源结果），老客户端完全不受影响。
   - 传了 `sources`（多源）时返回 200 + 聚合结构：
     ```ts
     interface MultiSourceSearchResponse {
       items: MusicTrack[]                 // merged items, each carrying provider/providerId/providerMeta
       bySource: Array<{
         source: MusicSourceId
         items: MusicTrack[]
         total?: number
         hasMore?: boolean
         error?: { code: string; message: string } // localized code + English safe detail
         elapsedMs: number
       }>
       page: number
       limit: number
       sources: string[]                   // normalized requested source ids
     }
     ```
     （同时给 `items` 顶层扁平数组方便前端简单列表直接渲染，也保留 `bySource` 分组方便做“按平台分组展示”视图。）
2. 服务端多源调度器 `searchMusicAcrossSources`（新建纯服务函数，路由层只负责参数解析与鉴权，符合单一职责）：
   - 过滤非法/未开启/不支持搜索的源：显式请求的源若未开启，在该源的 `bySource[].error` 里返回 `source_disabled`（HTTP 整体仍 200，除非所有请求源都参数非法才 400），不让单个源未开毁掉整页搜索。
   - 并发执行：`Promise.allSettled` 并发请求所选源（受平台能力过滤 `type` 是否在 `searchTypes` 内），每个源独立包一层超时（建议常量 `SOURCE_SEARCH_TIMEOUT_MS = 8000`，可用 `AbortSignal.any` 联动外部 `c.req.raw.signal` 与超时信号）。
   - 总预算与 Worker 子请求保护：单页并发源数最多 6；不在这里同步做几百个直链探测（见 8.2.1），直链探测走单独分批接口 `POST /api/music/tracks/probe-availability`（body `{ items: Array<{ provider, providerId, quality }> }`，上限 30 条/批，轮转并发上限 8，单条 5s 超时，总超时 12s，带 5 分钟内存缓存）。
   - **结果不做盲目跨平台合并去重（第一阶段）**：保留各平台版本（QQ 的《海阔天空》可能带 Live 版、酷我的可能是录音室版，时长/音质不同），给用户 `LOG-01` 修正后的清晰来源列；跨平台同曲聚合用专门的“合并视图”开关（`FG-05`），默认先展示真实来源分组。
3. 缓存键修复（`ENG-05`）：`cachedGuarded` 搜索缓存 key 必须包含排序后的源列表、平台类型、`type`、Cookie 上下文哈希（对带 Cookie 的平台搜索不同 VIP 账号搜索结果排序/可用性可能不同，建议**搜索接口不进共享 caches.default 公共缓存**，改走按 `userId+sources+q` 隔离的短 TTL 10~30 秒内存缓存或不缓存，避免个性化串缓存）。HTTP 响应头对带账号态的请求设 `Cache-Control: private, no-store`。

### 9.4 统一流解析与拉流安全策略（替代三处白名单三元）

新建模块 `src/worker/music/media-fetch.ts`（或并入现有 `stream.ts` 的公开工具函数并导出供下载/转存复用），唯一入口：

```ts
export type MediaFetchOrigin =
  | { kind: 'official'; provider: MusicProviderId; mountId?: string }
  | { kind: 'custom' }

export async function fetchProviderMedia(
  rawUrl: string,
  options: {
    origin: MediaFetchOrigin
    init?: RequestInit            // method, range headers etc.
    env: Env
    timeoutMs?: number
  },
): Promise<Response>
```

执行顺序（伪代码）：
1. `origin.kind === 'custom'`：直接委托现有已审计的 `fetchRelayableMusicSource(rawUrl, init)`（保留现有严格公网 HTTPS/443/私网拦截）。
2. `origin.kind === 'official'`：
   - 解析 `rawUrl`：
     - 若属于 Subsonic 且传了 `mountId`：查 `music_mount` 中该用户（请求用户）ID 匹配的 `mountId` 且 `status='active'`，要求 `url.origin === mount.baseUrl` 精确同源（防 Subsonic 返回重定向 URL 指外站时把挂载凭据带出去），允许挂载自身配置的 `http:` 或 `https:`；除此之外普通公网官方 CDN 必须 `https:`（兼容个别 QQ/酷狗 `http:` 老 CDN 地址时，可在受控代理里内部升级或限定允许 host 白名单才走 `http:`，不允许任意 `http:`）。
     - 若是公网 CDN：拒绝 URL 含用户名密码、非标准端口（443/80 之外）或指向私网/环回/`169.254.0.0/16` 的主机；检查 hostname 是否匹配该 provider 已审计的 CDN 后缀集合（配置常量 + 环境变量可选追加，合并而非覆盖）。
   - 发起请求使用 `fetchWithPolicy`（带跳数上限与逐跳校验）：每收到 3xx 跳转，手动取出 `Location` 并**重新执行上述 host/origin 校验**（`redirect: 'manual'`），禁止跨出该 provider 允许域（Subsonic 严格不出 mount origin）；跨 origin 跳时剥离 `Cookie`/`Authorization` 请求头。
   - 检查上游响应：若 `Content-Type` 包含 `text/html` 或 `application/json`（且不是预期的特殊流接口）且状态码 200，需读取前 512 字节判断是否为错误 JSON/HTML（若不是音频则抛 `SourceUnavailableError`）；注意 Range 请求 `206` 的音频切片可能是任意二进制字节，首块 HTML 检查只在非 Range 或首段 `start=0` 时执行。
3. `stream.ts` 的 `fetchSource` 分支、`download-engine.ts:416`、`music-drive-transfer.ts:129` 三处全部改为 `fetchProviderMedia(sourceUrl, { origin: custom ? { kind: 'custom' } : { kind: 'official', provider: track.provider, mountId }, ... })`，删除 `fetchAllowedMusicUrl` 在这些地方的硬编码网易云分支（`fetchAllowedMusicUrl` 本身内部可重构成 `fetchProviderMedia` 的 netease 特例委托或仅留作网易云专用内部函数）。
4. `directSourceRedirect` 若保留给客户端直链模式，也必须只对通过 `origin.kind` 校验的 URL 生成重定向，且只允许 HTTPS（除非 Subsonic 绑定内网挂载）；失败统一返回明确本地化错误码。

### 9.5 跨源同曲匹配与播放自动换源（解决“没版权/下架/试听”）

主流软件会员曲库割裂的痛点，正是 Inkstone 自托管多音源最大的差异化价值。设计一个**确定性打分匹配器**（纯函数、零外部依赖、容易测试）：

1. 触发时机（两阶段，避免拖慢搜索）：
   - **播放时被动触发**：当用户点播某平台曲目，取流失败（无版权 `copyright`、VIP 试听 `trial`、上游 403/404、超时）时，自动调用 `findAlternativeSources(track, limit: 5)`（按 `title + artist` 去其他已开启官方源搜，搜结果本身很快）→ 本地打分排序 → 依次尝试前 3 个高分候选源的流解析 → 首个可播且非试听的候选成功播放。
   - **用户主动触发“找其他版本”**：右键菜单“从其他音源寻找可播版本”，弹出候选面板列出各平台同名曲（带歌手、专辑、时长差、音质、平台徽章），让用户挑。
2. 匹配打分算法 `scoreTrackCandidate(origin: MusicTrack, candidate: MusicTrack)`：
   - **ISRC 匹配**：若双方 `providerMeta.isrc` 存在且完全相等 → 直接 `100` 分（最高优先级，基本确定同一录音版本，仍需排除纯伴奏重编？ISRC 相同基本同曲）。
   - 否则加权打分（满分 100）：
     - 标题相似度（权重 35）：先归一化字符串（全角转半角、小写、去首尾空格、去 `《》`/引号、统一 `feat.` 括号外基础歌名）；再计算标题编辑距离/LCS 相似度。把括号内的版本词（`Live`、`现场`、`Remix`、`DJ版`、`伴奏`、`纯音乐`、`Cover`、`翻唱`、`片段`、`加速`、`0.8x`）单独提取为 `versionTags`：版本标签完全一致 +15，若 origin 不是 Live 而 candidate 带 `Live`/`伴奏`/`Cover`/`DJ` 则每项重罚 `-30`（原版伴奏尤其不能误切）。
     - 歌手集合重合度（权重 30）：按 `UPL-05` 拆出的 `artists` 集合做 Jaccard 相似度（交集/并集）；完全重合 30，部分重合按比例，完全无交集 -20（防同名不同人）。
     - 时长接近度（权重 25）：`|Δduration|` ≤ 2 秒得满分 25；2~5 秒线性衰减至 10；5~12 秒得 0~5；> 15 秒判为不同版本给 0 或排除（除非 ISRC 相等）。
     - 专辑名称相似度（权重 10）：有则匹配加分，缺失不扣分（很多平台搜索项没专辑字段）。
   - **入选阈值与排序**：总分 ≥ 72 且不含严重版本冲突（伴奏/Live 标签冲突）才进候选列表；按总分降序、同分按用户配置的 `sourcePriority` 顺序排。阈值与权重提为具名常量写单元测试，不做成散落魔法数字（铁律 4）。
3. 用户提示与持久化：自动换源成功后播放器底部轻提示（Toast，非打断式 Modal）：“当前源无版权，已切换至 QQ音乐 音源播放”。本曲在本次会话的队列项记录 `resolvedVia: { provider, providerId }`（不改用户原始收藏归属，除非用户点“保存此源到曲库”）；若匹配到的候选只下得到试听片段（`trial` 标记），宁可继续尝试下一源并在全部失败时明确告诉用户“各平台均需会员/无完整播放权限”。

### 9.6 账号、Cookie 与多挂载细节契约

1. 路由设计（保持旧路由兼容弃用）：
   - 保留 `music-account.ts` 中 `/netease/*` 原路径不动并挂 `Deprecation` 头；
   - 新增通用前缀 `/api/music/accounts`（挂载在独立子路由文件 `music-accounts.ts` 保持单文件职责清晰）：
     - `GET /accounts` → 返回所有平台 `{ provider, enabled, connected, loginTypes: ['qr'|'cookie'], accountLabel?, vipLabel?, cookieMask?, updatedAt? }`（绝不返回原始 Cookie）。
     - `PUT /accounts/:provider/cookie` body `{ cookie: string }` → 校验 `provider ∈ {netease, qq, kugou, bilibili}`、Cookie 长度 ≤ 4096、禁控制字符/换行；QQ 校验或补全必要 key（如 `p_skey`/`skey`/`uin`）并解析 uin；B 站校验 `SESSDATA` 存在则提升权限通过概率；写库加密。
     - `DELETE /accounts/:provider` → 删除对应槽位 Cookie。
     - QQ 扫码登录若纳入后续增强：单独 `POST /accounts/qq/qr` 与 `GET /accounts/qq/qr/:key`（仿现有网易云结构），首期至少先提供 Cookie 导入 + 图文引导（设置页给一个“如何获取 Cookie”折叠说明，用纯文本步骤指导，不诱导用户泄露密码）。
2. Subsonic 多挂载精确路由：
   - 在 `account.ts` 新增导出 `subsonicProviderForMount(env, userId, mountId)`；`musicProviderFor` 的 `options` 增加 `mountId?: string`。
   - 所有接收 `track` 的取流/歌词/详情路由：当 `track.provider === 'subsonic'` 时，提取 `mountId = track.providerMeta?.mountId ?? track.providerId.split(':')[0]`（校验 `music_mount` 归属当前 `userId`），传给 `musicProviderFor(..., { source: 'subsonic', mountId })`。
   - 搜索页选择 `subsonic` 源时，在平台胶囊旁出现挂载下拉（默认选中第一个挂载或“全部挂载”——选“全部挂载”时服务端按每个挂载 ID 分别调 provider 并合并，结果的 `providerMeta.mountId` 自动区分归属）。

### 9.7 酷我（Kuwo）适配器规格建议

- 模块位置：`src/worker/music/providers/kuwo/`（`client.ts` 门面组装、`search.ts`、`stream.ts`、`lyrics.ts`、`normalize.ts`）。
- 搜索：
  - 优先 HTTPS 官方搜索端点（Leno `kuwo_core.leno` 注释提到官方 `searchMusicBykeyWord` 历史为 http 地址，Worker 实现时应验证对应 `https://` 端点是否可用，**不要在请求头写死 http 后依靠明文传输**；若官方仅特定域名支持则遵守实际协议并走带防盗链校验的拉流策略）。
  - 入参 `key`、`pn`（页码）、`rn`（条数），超时 8s 并接收外部 `signal`。
  - `normalize.ts` 解析 `musiclist` / 列表项：提取 `rid`（去 `MUSIC_` 前缀后的纯数字 ID）、`name`、`artist`（多歌手处理）、`album`、`dcximage`/封面、`duration`。
  - `MINFO` 音质/体积字段容错：借鉴 Leno `kuwo_core.leno:100-125` 的教训，写纯函数 `parseKuwoMinfoSize(raw: unknown): number | null`，用正则匹配数字部分与单位（`Mb`→`1024*1024`、`Kb`→`1024`，大小写不敏感，特殊非数字占位如 `zpMb` 无数字部分返回 `null` 而不抛错）；列明支持格式档列表，未实测能播的档位不要虚标。
- 取流与音质：`stream(providerId, { quality })` 按 quality 优先选 sq/hq（`sqHash`/`sq` 字段）候选，解析返回地址后返回 `MusicStreamSource`（含 `headers` 平台 Referer、`quality` 实际命中、`format` 由响应 content-type/后缀规范化）；官方无权限不兜底第三方解析，返回明确不可用供 `9.5` 跨源 fallback 接管。
- 歌词：
  - 普通 LRC 直接标准化；
  - 酷我逐字歌词按 Leno `test/test_lrc_parse.leno:152-168` 记录的时间标度处理（如 `[kuwo:110]` 中 110 按八进制 = 72，对应的缩放参数 `a=7, b=2` 换算；若 `[kuwo:0]` 或标度为 0 时回退默认标度防除零 NaN），将输出转换为 Inkstone 现有 `yrc` 兼容格式（检查 `LyricPanel` 逐字解析器期望的标签格式再生成，保持格式契约统一）。
- 能力位初始声明（保守）：`search: true`、`lyrics: true`（普通+逐字实测通过后）、`sourceQuality: true`（quality 参数接通后）、`login: false`（首期匿名公开曲库）、`playlists/albums/artists` 按实际实现显式声明，不虚标。

### 9.8 自定义解析器与音源管理页面升级

1. 自定义 HTTP 解析配置模型升级（多 profile 取代单一全局模板）：
   - 保留现有 `settings.customResolver*` 字段作为“默认 profile”读取源，避免一次性迁移破坏用户配置；新增可选 `customResolverProfiles` 数组（增量 settings JSON 字段，服务端 `normalizeMusicSettings` 白名单校验 id/name/url/method/params/responsePath/formatPath/qualityMap/platforms/enabled）：
     ```ts
     interface CustomResolverProfile {
       id: string
       name: string
       enabled: boolean
       platforms: Array<'netease' | 'qq' | 'kugou' | 'kuwo' | 'bilibili' | 'all'> // where {provider} applies
       urlTemplate: string        // supports {provider}, {id}, {quality}, {title}, {artist}, {album}
       method: 'GET' | 'POST'
       paramsTemplate?: string    // JSON template string
       urlPath: string            // JSON path to play URL string
       formatPath?: string        // optional JSON path to actual format (flac/mp3...)
       qualityMap?: Record<string, string>
       timeoutMs?: number         // bounded 3000..15000, default 8000
     }
     ```
   - 同一平台存在多个 enabled profile 时按 `sourcePriority` / 数组顺序依次尝试直到拿到可用 URL。每个 profile 可单独点“测试解析”按钮（后端用一首公开测试曲目 ID 发测试请求，只回显解析出的域名/状态/耗时和格式，不回显可能带鉴权 token 的完整 URL query——日志与 UI 都对 query 脱敏）。
2. 设置页音源管理卡片设计（参考飞牛社区插件页与 MusicFree 插件列表的可视化管理思路，但适配服务端声明式配置）：
   - 表格/卡片列出：**内置官方源与自建解析源分开两个分区**——内置源展示名称、启用开关（仅 owner 可改环境开关或提示）、账号连接状态、支持能力徽标（搜索/歌词/无损）、优先级拖拽排序、测试连接按钮；自定义源卡片展示名称、目标平台、启用开关、URL 模板（脱敏预览）、优先级、测试解析、编辑/删除。
   - 权限边界：非 owner 看不到可编辑的官方源全局开关和自定义 URL 配置输入框（改为只读展示当前已启用的平台列表供其搜索勾选）；普通用户**可以**拥有个人平台偏好（默认搜索哪几个源、跨源优先级顺序、每源音质偏好），这类纯个人偏好存 `settings` 用户级字段，不涉及 SSRF URL 注入（安全且不产生跨用户影响）。个人解析 URL 是否允许普通用户自配，留作待拍板项（默认不开放，仅 owner）。

---

## 10. 云盘与上传中心目标设计方案（详细产品与工程落地）

### 10.1 产品模型三分离：不要把“数据库行”“网盘文件”“封面字节”搅在一锅

当前云盘页面混乱的最深层原因是把三种不同概念混在一张表里展示：

| 概念 | 对应数据实体 | 用户关心的属性 | 不应该混进来的东西 |
|---|---|---|---|
| **曲库歌曲（Track）** | `music_track`（一首可被歌单收藏、播放、累计历史的“音乐作品”） | 歌名、歌手、专辑、时长、封面、音源、收藏状态 | 底层 R2 哈希 key、ETag、分片 uploadId |
| **云盘文件（File）** | 逻辑文件视图（`music_object` 关联 `display_name`/`folder_path` + 业务引用） | 文件名、所在文件夹路径、大小、格式、修改/上传时间、是否已加入曲库 | “权限”列、封面与 MP3 平铺混杂、同一首歌出现 3 行重复 |
| **底层 R2 对象账本（Object Ledger）** | `music_object`（物理字节块：音频、派生封面、哈希去重共享对象） | 物理大小、引用计数、内容哈希、软删时间、清理状态 | 直接作为普通用户的主文件管理界面 |

**默认交互原则**：
- 普通用户打开“云盘 → R2 存储”，看到的是**一个有文件夹层级的音乐文件管理器**：默认只展示音乐/音频文件和文件夹（封面与 `.png` 等派生对象收进“派生文件/高级”过滤选项，不默认铺满屏幕打断找歌）。若高级用户确实想清理孤立封面，可在筛选器选“封面与图片”或“查看未被引用的文件”。
- “已导入到曲库”只是文件列表上的一个**状态标签**（`已入库` / `未入库`），而不是在旁边强行并排铺一个 1:1 的重复歌曲表。顶部提供 Tab `云盘文件` | `曲库中的云盘曲目` 两个视角切换。
- 底层账本只暴露必要的聚合指标（有效音乐占用、封面占用、回收站占用），或者收进“存储空间详情”弹窗/抽屉供运维查看。

### 10.2 目标页面布局线框（桌面宽屏与移动端）

#### 桌面端（≥1024px）：左窄目录树 + 右侧单一全宽主列表 + 右下角非模态上传浮窗

```text
┌────────────────────────────────────────────────────────────────────────────────────────────┐
│ 音乐 / 云盘                                                           [来源: R2 ▼]  [刷新] │
├────────────────────────────────────────────────────────────────────────────────────────────┤
│ 侧栏（约 200px）      │  主区域（剩余 ~85% 宽度）                                             │
│ ┌──────────────────┐  │ ┌──────────────────────────────────────────────────────────────────┐ │
│ │ [文件夹] 全部文件 │  │ │ [云盘文件] [曲库中的云盘曲目]               已用 42 MB / 20 GB (详情)│ │
│ │   音乐           │  │ ├──────────────────────────────────────────────────────────────────┤ │
│ │   播客/有声      │  │ │ 路径: 全部文件 / 摇滚 / 国语           [搜索云盘文件名或歌手...]      │ │
│ │ [文件夹] 目录树   │  │ │ [+ 上传文件 ▾(上传文件夹)] [新建文件夹] [排序: 名称 ▾] [列表|网格]   │ │
│ │  ├ 摇滚          │  │ │ ┌──────────────────────────────────────────────────────────────┐ │ │
│ │  │  └ 国语       │  │ │ │ [ ] │ 名称                          │ 格式 │ 大小    │ 状态 │ ⋯ │ │ │
│ │  └ 播客          │  │ │ │ [ ] │ ▶ 披星戴月的想你 - 乐队       │ FLAC │ 31.2 MB │ 已入库│⋯│ │ │
│ │ [回收站] 回收站   │  │ │ │ [ ] │ ▶ 爱殇 - 小时姑娘            │ FLAC │ 28.6 MB │ 未入库│⋯│ │ │
│ │   (含数量角标)    │  │ │ │ [x] │ [歌词] 同名歌词.lrc           │ LRC  │ 4.2 KB  │ —    │⋯│ │ │
│ │                  │  │ │ └──────────────────────────────────────────────────────────────┘ │ │
│ │                  │  │ │ 共 128 个文件 · 第 1 / 3 页     [← 上一页] [1] [2] [3] [下一页 →]     │ │
│ └──────────────────┘  │ └──────────────────────────────────────────────────────────────────┘ │
├───────────────────────┴────────────────────────────────────────────────────────────────────┤
│ ┌─ 右下角浮窗（非模态、不阻塞点列表其他歌） ────────────────────────────┐                    │
│ │ 上传中 2 / 6 · 总进度 43% (128 / 296 MB) · 7.4 MB/s   [— 收起] [管理] │ ← 浮在右下角         │
│ │ [███████████████░░░░░░░░░░░░] 预计剩余约 23 秒                        │   宽 ~380px         │
│ │ 正在传: 摇滚/国语/披星戴月的想你.flac (72%)             [暂停] [取消]  │                    │
│ └─────────────────────────────────────────────────────────────────────┘                    │
└────────────────────────────────────────────────────────────────────────────────────────────┘
```

- 选中 ≥1 项时，主区域底部（上传浮窗上方或固定页面底栏，避免重叠）浮起批量操作栏：
  `已选 2 项 (合计 59.8 MB) [查看清单] | [导入曲库] [加入歌单] [移动到…] | [移入回收站(危险色)] [取消选择]`。
- **回收站**：点击左侧“回收站”切换主区域到回收站视图（或从右侧滑出全高 Drawer），展示 `原位置` / `删除时间` / `剩余保留天数` / `大小`，批量条变为 `[恢复所选]` `[永久删除所选(红)]` `[清空回收站(红)]`。
- **移动端（<768px）**：
  - 隐藏左侧目录树为顶部抽屉入口（汉堡按钮展开文件夹 Drawer），面包屑压缩成 `‹ 上一级：国语`；
  - 列表单行两行式布局：第一行歌名（加粗可点击播放）+ 右侧 `⋯` 更多按钮，第二行小字 `FLAC · 31.2 MB · 已入库`；每行右侧只有复选框和 `⋯` 两个大触控目标（≥40px），不再横排塞 5 个小图标；
  - 上传浮窗在移动端收成底部一条全宽迷你条（高度 48px，进度条贴底边 2px），点击展开全屏 Bottom Sheet 管理队列，避开底部播放栏（PlayBar 在底部时 mini bar 紧贴 PlayBar 上方，使用 CSS 变量偏移定位，不遮挡播放控制）。

#### 右键菜单与键盘可达规范（铁律 10、11、13）

- 同时提供两个触发方式，右键**不是唯一入口**：行尾 `⋯` 按钮（键盘 Enter/Space 可触发）+ 行区域鼠标右键（`onContextMenu`）。
- 菜单组件：优先复用项目已有的菜单/Dropdown 组件（与 `SongRow` 现有菜单同源），复用它的焦点管理、Portal、ESC 关闭与焦点归还机制，**不自己再写一套 div 菜单**。
- 菜单项顺序按使用频率分组，用分隔线分组：
  1. `播放试听` / `下一首播放` / `加入歌单…`
  2. `导入到音乐库`（未导入时）/ `查看曲库信息`（已导入时）
  3. `重命名… (F2)` / `移动到…` / `编辑歌曲信息`（仅音频且有关联曲目 ID）
  4. `下载到本机` / `复制文件名`
  5. `移入回收站 (Delete)`（danger 文字色）

### 10.3 R2 重命名与移动：两种方案对比与推荐迁移 SQL

| 方案 | 物理 R2 key 是否变 | 播放 URL / Range 是否中断 | 一致性风险 | 实现复杂度 | 推荐度 |
|---|---|---|---|---|---|
| **A. 逻辑元数据重命名（改 D1 `display_name`/`folder_path`，物理 key 不变）** | 不变 | **完全不断**（`track.r2Key` 不变，鉴权对象不变） | 低（单条 D1 UPDATE 事务；无跨系统搬文件） | 低 | **★★★★★ 强烈推荐** |
| B. 物理 key 复制改名（R2 无 rename API，必须 get→put→delete） | 变 | 更新事务完成前窗口需小心 | 高（中途崩溃留两份/删错共享键；多曲目引用 `r2_key` 需全部同步改） | 高 | 不推荐，除非有外部用户直连裸 R2 URL 需求 |

Inkstone 的 R2 文件是通过 Worker 鉴权路由代理读取的（不是把裸 public R2 URL 直接发给浏览器作为永久标识），所以 **物理 key 只是内部存储地址，用户看到的“文件名”完全应该是逻辑元数据**——这是最符合第一性原理和 KISS 的做法。

**增量迁移草案**（注意：实施时必须按仓库 `schema-migrations` 数组/迁移目录的**既有注册规范**新增独立迁移文件，**绝不修改任何已应用迁移 SQL**，数组原有顺序不变）：

```sql
-- New migration only (illustrative column additions):
ALTER TABLE music_object ADD COLUMN display_name TEXT;       -- NULL => derive basename from r2_key
ALTER TABLE music_object ADD COLUMN folder_path TEXT NOT NULL DEFAULT ''; -- '' = root, e.g. '摇滚/国语'

-- Optional explicit logical folder table to preserve empty folders:
CREATE TABLE IF NOT EXISTS music_r2_folder (
  user_id TEXT NOT NULL,
  folder_path TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, folder_path)
);
CREATE INDEX IF NOT EXISTS idx_music_object_user_folder ON music_object(user_id, folder_path, deleted_at);
```

- `folder_path` 规范化纯函数 `normalizeMusicFolderPath(input: string): string`：
  - 去除前导和尾随 `/`，把连续多个 `/` 折叠为单个 `/`；
  - 按 `/` 切分每段做 `trim()`，拒绝空段、`.`、`..` 段、反斜杠 `\` 和 ASCII 控制字符（使用显式转义写法描述区间 `0x00-0x1F`），每段最长 120 字符，总路径最长 500 字符，非法即抛 400 参数校验错误（防路径遍历语义混乱）；
  - `display_name` 校验：非空、trim 后非空、不含 `/` 和 `\`、不含控制字符、长度 ≤ 255；同目录下不允许两个活跃音频文件同名（冲突时按策略返回 409 `name_conflict` 或由前端自动加 ` (1)` 后缀）。

### 10.4 云盘 API 契约与批量结果语义

> 原则：破坏性操作统一软删进回收站；请求 body 传 key 数组（避免 URL path 含 `/`）；批量接口不“全有或全无地假成功”，明确返回逐项成功/失败。

| 方法 & 路径 | 请求要点 | 响应要点 | 权限/安全约束 |
|---|---|---|---|
| `GET /api/music/drive/r2/files` | `dir=''`、`q=''`、`kind='audio\|all\|cover'`、`sort='name\|size\|createdAt'`、`order`、`page`、`pageSize`（默认 50、上限 200） | `{ items: R2FileEntry[], folders: string[], total, page, pageSize, hasMore }`（`items` 含 `key, displayName, size, format, isAudio, trackId?, trackTitle?, coverUrl?, hasLyrics, inLibrary, createdAt`） | 严格 `user_id` 隔离；SQL 参数化，`q` 的 `%`/`_` 通配符转义 |
| `PATCH /api/music/drive/r2/objects/name` | `{ key, displayName }` | `{ ok: true, key, displayName }` | 归属当前用户、非软删；校验重名冲突 |
| `POST /api/music/drive/r2/folders` | `{ parentDir, name }` | `{ ok: true, folderPath }` | `normalizeMusicFolderPath` 校验 |
| `POST /api/music/drive/r2/move` | `{ keys: string[], targetDir, conflict?: 'keep_both'\|'skip' }` | 标准批量结果（见下） | 禁止把文件夹移入自身子树（按前缀字符串判断加 `/` 边界） |
| `POST /api/music/drive/r2/trash` | `{ keys: string[] }`（软删唯一正常删除入口） | 标准批量结果 | 主音频才软删 track（保留恢复映射），封面独立软删 |
| `POST /api/music/drive/r2/trash/restore` | `{ keys: string[] }` | 标准批量结果 | 主音频恢复时才清 `track.deleted_at`（`RSK-03`） |
| `POST /api/music/drive/r2/trash/purge` | `{ keys: string[] }`（或 `{ all: true }` 清空回收站，限流） | `{ succeeded: string[], skipped: Array<{key, reason}>, failed: Array<{key, code, message}> }` | 修复 `RSK-01/02`，仅主音频关联曲目处理，绝不因封面调 `deleteTrack` |

标准批量结果契约（三集合 key 严格互斥、键先 `new Set` 去重；新接口统一用 `succeeded` 命名，避免 `removed` 在“恢复”端点语义别扭）：
```ts
interface BatchObjectResult {
  succeeded: string[]
  skipped: Array<{ key: string; reason: 'not_found' | 'still_referenced' | 'already_restored' }>
  failed: Array<{ key: string; code: string; message: string }>
}
```

旧接口兼容：现有 `GET /drive/r2` 返回格式保留旧字段不删（新增分页/过滤可选参数，不传时行为保持现状），若要调整响应结构给 `Sunset` 头并在 2027-03-31 窗口后清理。

### 10.5 数据安全修复核心伪代码（供 Phase 0 直接对照实施）

1. 统一的引用计数 SQL（区分“软删进回收站”与“真正从业务表移除”）：
   - 修正后的 `deleteTrack(id)` 清理候选键流程：
     ```ts
     // 1) Collect candidate keys BEFORE deleting DB rows: [row.r2_key, row.cover_key, ...ledger keys for track_id]
     // 2) Delete the track's business rows (playlist items, favorites, history, lyrics, overrides) and
     //    the track row itself inside one D1 batch/transaction (store existing SQL semantics).
     // 3) NOW count references for each candidate key against remaining business rows:
     //    - music_track.r2_key, music_track.cover_key (soft-deleted tracks STILL count because they can be restored!),
     //      music_playlist.cover_key, music_download.r2_key.
     // 4) For keys with referenceCount === 0 AND existing ledger row: insert into music_cleanup and
     //    delete from music_object in one atomic batch. For referenced keys: keep ledger row intact.
     // 5) Return only the keys actually enqueued for cleanup.
     ```
     这样天然准确（其他仍引用该封面的曲目或歌单计数 >0，K 得以保留；最后一个引用者被删时计数变 0，K 才进清理队列）。`music_object` 账本行本身不算“业务引用者”，只作为“物理文件存在与计费证明”。
   - 对回收站**直接软删（尚未硬删 track）**场景额外保护：若封面 K 还被 `music_track.cover_key = K` 引用（即便该 track `deleted_at` 非空在回收站里），软删封面只允许在用户明确确认“这不会影响歌曲记录，只是先隐藏图片”时进行；**永久清除（purge）时若引用计数 > 0 一律拒绝并返回 `still_referenced`**，提示“仍被 N 首歌曲用作封面，请先更换封面或一并删除对应曲目”，避免图片没了歌曲还在的悬空状态。
2. 回收站 `trash` / `restore` / `purge` 统一角色判定辅助函数：
   - `const isPrimaryTrackAudio = (track, key) => Boolean(track && track.r2Key === key)`。
   - `restore`：只有恢复主音频（`isPrimaryTrackAudio`）才清 `track.deleted_at`；恢复封面不动曲目软删状态。
   - `purge` 遇到非主音频键：先查业务引用计数，>0 则放入 `skipped(still_referenced)` 不动任何数据；=0 才删 `music_object` 行并入 `music_cleanup`。
   - `purge` 遇到主音频键：若该曲目还有其他可用源（在线 `providerId` 或其他云盘源）则只解除云端音频文件绑定（`r2_key` 置空、文件释放），**保留歌单、收藏、历史与曲目本身**；若该曲目是纯本地上传歌（无其他源）且用户已在确认弹窗明确勾选“同时移除无文件的曲库记录”，才进入受控曲目移除流程，**绝不默认调一刀切的 `deleteTrack` 清空所有歌单/收藏/历史**。

### 10.6 统一全局上传中心设计（替代两套割裂状态机）

#### 队列任务数据结构（纯数据 state 与运行时句柄分离）

```ts
export type UploadTarget =
  | { kind: 'r2-library'; folderDir?: string; metadata?: Partial<MusicTrack> }
  | { kind: 'r2-drive'; folderDir: string }        // upload into drive virtual dir, optional auto-import to library
  | { kind: 'webdav'; mountId: string; dir: string }
  | { kind: 'alist'; mountId: string; dir: string }

export type UploadItemStatus =
  | 'parsing' | 'ready' | 'uploading' | 'paused' | 'completing'
  | 'done' | 'failed' | 'cancelling' | 'cancelled'

export interface UploadQueueItem {
  localId: string
  dedupeKey: string                  // `${relativePath}\0${size}\0${lastModified}`
  name: string
  relativePath: string
  size: number
  lastModified: number
  format?: string
  title: string
  artist: string
  album: string
  coverPreviewUrl?: string           // lightweight object URL, revoked on terminal cleanup
  target: UploadTarget
  status: UploadItemStatus
  loadedBytes: number
  totalBytes: number
  uploadedParts?: Array<{ partNumber: number; etag: string }> // R2 multipart progress checkpoints
  serverUploadId?: string            // session id for resume / cross-session recovery
  error?: { code: string; message: string } // message mapped to i18n key in view layer
}
// Non-serializable runtime handles kept in module-level Map<string, RuntimeEntry>, NOT in persisted state:
// { file?: File, abortController?: AbortController, pauseRequested: boolean, speedWindow: Array<[ts, bytes]> }
```

**为什么 `file` 放模块级 Map 而不是 localStorage 或 DOM ref**：保持 store 纯数据可订阅、避免序列化报错；暂停/继续时从 Map 取 `File` 句柄；页面切换或组件卸载只是 UI 订阅消失，模块级 Map 和正在 await 的上传 Promise **完全不受影响**。`AbortController` 只在用户显式点“取消”时调用 `.abort()`。

#### 并发执行器与分片细节

- 并发槽位：全局文件级并发 `uploadConcurrency`（设置项默认 2，范围 1~4）。调度器 `schedule()` 每次状态变更后被调用：统计 `runningCount`（`uploading` / `completing`），从队列按 FIFO 找出 `status === 'ready'` 的项补足到目标并发数启动执行。
- 解析阶段：入队项先进入 `parsing`（并发池 3），解析完写回 metadata 并转 `ready`，再调 `schedule()`；若用户已点“全部上传”（`autoStartAfterParse = true`），解析完成的项自动被调度器抓走，绝不漏传。
- R2 分片任务单块执行：每个 part PUT 记录 `AbortController` 以便暂停/取消立即中止在飞分片，失败重试 3 次指数退避+抖动；每成功一个 part 更新 `uploadedParts`（节流写 Zustand，避免高频 re-render，进度 UI 刷新不超过每 100ms 一次）。
- WebDAV/Alist 立即参数透传修复（`api.ts:137-142` 和 `156-161` 最小修复示意）：
  - options 类型新增 `onProgress?: (loaded: number, total: number) => void` 与 `signal?: AbortSignal`；
  - 调用 `uploadWithProgress` 时把这两个参数原样传入；
  - 远端路径 = `joinRemotePath(target.dir, relativePath)`；服务端 WebDAV PUT 若父目录不存在返回 409 Conflict，则服务端先按路径逐段 `MKCOL`（容忍 200/201/405 已存在响应）再重试一次 PUT（只在“父目录不存在”特定错误下重试，不做盲目死循环）。
- 全局入口 UI：
  - 云盘内嵌**不再渲染文件列表上方的长上传条**，只显示右下角 mini 上传浮窗（所有来源 R2、WebDAV、Alist 通用）；
  - 点 mini 浮窗上的“管理”或工具栏“管理上传”：打开右侧滑出的全局 `UploadCenterDrawer`（宽 560px、遮罩点击可关闭、ESC 关闭、焦点移入归还；只是浮层，**不跳路由也不卸载任何页面**）。独立 `/music/uploads` 页面保留并渲染同一个 `UploadCenterPanel` 组件（抽屉和完整页面共用内核组件 = DRY）。

#### 文件夹拖拽递归遍历伪代码（可直接用于单测）

```ts
const MAX_DROP_DEPTH = 12
const MAX_DROP_FILES = 2000

async function readAllDirectoryEntries(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  const all: FileSystemEntry[] = []
  for (;;) {
    // Chromium returns at most ~100 entries per readEntries() call; MUST loop until empty array.
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject))
    if (batch.length === 0) return all
    all.push(...batch)
  }
}

export async function extractDroppedFiles(items: DataTransferItemList): Promise<{
  files: Array<{ file: File; relativePath: string }>
  truncated: boolean
}> {
  const out: Array<{ file: File; relativePath: string }> = []
  let truncated = false

  async function walk(entry: FileSystemEntry, prefix: string, depth: number): Promise<void> {
    if (out.length >= MAX_DROP_FILES) { truncated = true; return }
    if (depth > MAX_DROP_DEPTH) { truncated = true; return }
    if (entry.isFile) {
      const fileEntry = entry as FileSystemFileEntry
      const file = await new Promise<File>((resolve, reject) => fileEntry.file(resolve, reject))
      if (file.name === '.DS_Store' || file.name === 'Thumbs.db') return // skip OS metadata files
      out.push({ file, relativePath: `${prefix}${file.name}` })
    } else if (entry.isDirectory) {
      const dirEntry = entry as FileSystemDirectoryEntry
      const children = await readAllDirectoryEntries(dirEntry.createReader())
      for (const child of children) {
        await walk(child, `${prefix}${entry.name}/`, depth + 1)
        if (out.length >= MAX_DROP_FILES) { truncated = true; break }
      }
    }
  }

  const roots: FileSystemEntry[] = []
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if (item.kind !== 'file') continue
    const entry = item.webkitGetAsEntry?.()
    if (entry) roots.push(entry)
    else {
      const file = item.getAsFile()
      if (file) out.push({ file, relativePath: file.name }) // fallback without directory support
    }
  }
  for (const root of roots) {
    await walk(root, '', 0)
    if (truncated) break
  }
  return { files: out, truncated }
}
```
（`FileSystemEntry`/`FileSystemDirectoryEntry` 若 TS DOM lib 类型不全，在模块顶部定义最小局部 interface 声明，不引第三方依赖；根级 entry 的 `relativePath` 已包含顶层文件夹名，拖入 `摇滚` 文件夹后文件路径为 `摇滚/国语/xxx.flac`，完整保留原目录结构。）

#### 刷新恢复与两阶段目录索引（不变量再强调）

- **增量索引不变量**：`committedIndex` 里的一条记录，当且仅当“该文件最近一次以当前 `(size, lastModified)` 指纹在目标位置上传并 complete 成功”时才存在。入队不写索引、失败不写索引、取消不写索引。成功回调统一由 store 监听 `status` 变为 `'done'` 时触发（防抖批量写盘 + 写入失败 Toast 告警，绝不吞错）。
- **跨会话续传不变量**：服务端 `music_upload` 里的 `uploading` 记录永远提供“续传（重新选原文件）”与“取消并释放配额”两个按钮，绝不只能取消。核对文件时至少校验 `size` + `lastModified` 提示 + 已上传首分片 SHA-256（若记录已存）或首块内容采样，防止用户选错同名不同内容的文件拼出损坏的 FLAC。

---

## 11. 对标主流音乐软件的功能完整性审查与 24 项补齐清单（`FG-01` ~ `FG-24`）

> 审查方法：先核对 Inkstone **已经做出来**的功能，避免把“已有功能”误报成缺失；再对照网易云音乐、QQ音乐、酷狗音乐的官方介绍/功能资料提炼主流用户真正高频使用的差异化能力。功能增强编号 `FG-*` 与第 6 章缺陷修复编号（`RSK/SRC/CLD/UPL/LOG/ENG`）**分开跟踪**——建议先修完核心断链（尤其是 P0/P1），再做锦上添花的新功能。

### 11.1 Inkstone 已经具备的强项（不要重复造轮子）

本次通读代码与测试确认，下列功能 Inkstone **已经存在**，主流软件对比时属于它的优势底座：
- 曲库与发现：每日推荐/推荐歌单、私人 FM/心动模式/相似推荐、新歌/榜单/分类歌单、MV、播客/电台。
- 播放体验：逐行/逐字歌词、歌词翻译、歌词海报、歌词字号/行距/对齐/模糊背景自定义、每曲歌词偏移（±10s，当前步长 1s，`LyricPanel` 内存 localStorage）、交叉淡入淡出/无缝播放（`crossfade.ts`/`gapless.ts`）、10 段均衡器 EQ、音量均衡、倍速、MediaSession（系统媒体键/锁屏控制）、睡眠定时、一起听/听歌房（`useMusicListeningRoom`）。
- 社交与扩展：评论与评论趋势、听歌识曲（已有 `music-recognize.test.ts` 与识别功能）、AI 歌词与 AI 助手工具、歌单文件夹/智能歌单/批量标签编辑/协作邀请/公开分享、M3U/JSON 导出、Last.fm scrobble、IndexedDB 离线缓存与限额、WebDAV/Alist 挂载与基础 Subsonic 读取。
- 服务端基建：R2 分片上传与断点参数支持、DO alarm 下载队列（已具分片并发调度）、自定义 HTTP 解析源。

所以下面的 24 项全部针对**真实缺口**，不会把已有功能换个名字再卖一遍。

### 11.2 主流软件功能参照要点（外部官方/公开资料归纳）

- **网易云音乐**（官方下载页 `https://music.163.com/st/download`、黑胶特权页 `https://music.163.com/g/vip-privilege/home`、官方产品文章 `https://www.163.com/dy/article/ILRBR65L05119NPR.html`）：
  - 强调超清音质、个性化推荐、私人漫游按“熟悉/探索”偏好与场景（助眠/运动/通勤）调频、私人 DJ 串讲歌曲背景、相似歌曲小灯泡、黑胶播放器样式与动效；
  - 特权页强调**云盘/网盘上传本地音乐多设备畅听**（与 Inkstone 云盘直接对标——云盘是核心主场景，不是边缘功能！）、历史日推、听歌报告（黑胶时光机）、定制音效、一起听。
- **QQ音乐**（应用宝官方介绍 `https://sj.qq.com/appdetail/com.tencent.pcgame.qqmusic`、产品拆解 `https://new.qq.com/rain/a/20220704A07KXD00`、QQ 20.0 报道 `https://news.qq.com/rain/a/20251223A06FD600`）：
  - 搜索支持歌手/专辑/歌单/MV/类型/**歌词**/**拼音**/**语音**；听歌识曲与**哼唱识别**；歌词翻译 + **音译（罗马音/注音）**；多平台高品质音效（银河音效按曲风/设备分类）与设备适配；
  - **收藏后“屏蔽歌曲/歌手”并在后续播放自动跳过**、无缝切歌/淡入淡出/音量平衡、车载/驾驶模式、设备投放（电视/音箱）、一起听。
- **酷狗音乐**（官方下载页 `https://download.kugou.com/dl/kugou_iphone`、会员权益页 `https://m.kugou.com/vip/v2/privilege.html`、更新日志 `http://download.kugou.com/android.html?channel=189`）：
  - 强调音质档位试听对比（标准/高品/无损/Hi-Res）、横屏播放器、蝰蛇音效与全景声、收音机、工具收纳一页尽览、可视化听歌报告、AI 电台漫游；
  - **版权边界参照**：酷狗官方明确付费歌曲下载仅限其 App 内加密播放、不支持导出通用 MP3。这印证了 Inkstone **不应该**去实现“破解会员加密下载导出”类功能——Inkstone 的定位应是“管理用户自己的曲库、云盘、公开可播流与多平台发现”。

### 11.3 24 项缺失功能矩阵与落地方案

| 编号 | 功能项 | 优先级 | 主要对标来源 | 方案与验收一句话要点 |
|---|---|---|---|---|
| `FG-01` | 多源勾选 / 全部启用源并行搜索与部分失败降级 | **P1** | Leno 多源勾选（截图4）、主流跨源体验 | `SRC-01` + 第 9.3 节落地后验收：一次搜索同时返回勾选源结果并提示失败源 |
| `FG-02` | 搜索结果大小/格式/来源列、无直链与试听片段识别筛选 | **P1** | Leno 格式/大小/来源列 + 试听统计（截图4） | 复用 `MINFO` 体积、`trial_clip` 估算与首块魔数；默认徽章透明展示 + “只看可播”筛选 |
| `FG-03` | 酷我 Kuwo 官方音源适配 | **P1** | Leno 第一默认源 Kuwo | 按 9.7 节实现搜索/`MINFO` 容错/`[kuwo:N]` 逐字解析；不接入第三方破解兜底 |
| `FG-04` | 咪咕 Migu 音源适配（独立自研） | P2 | 用户期望音源多样性（注意 Leno migu 也是 `"0"` 待移植） | 独立验证官方搜索/歌词/取流后再开放 UI 开关；未通过测试不显示假复选框 |
| `FG-05` | 跨源同曲聚合视图 + 播放失败自动换源 | **P1** | 主流多平台版权互补诉求、Leno 换源取链 | 按 9.5 打分匹配（ISRC/标题版本标签/歌手集合/时长差）自动 fallback 并 Toast 提示实际源 |
| `FG-06` | 跨平台歌单链接/文本导入迁移与失败人工指定源 | **P1** | 网易云/QQ/酷狗歌单迁移刚需 | 支持粘贴歌单分享链接或文本列表→逐曲跨源匹配→确认入库；未匹配项列清单允许手动换源指定；导出 CSV/JSON |
| `FG-07` | 歌词导出模式与格式规范化（双语/原文/译文、`.lrc`/逐字） | P2 | Leno `LYRIC_MODE`、主流歌词下载 | 替换 `SongRow` 粗暴拼接：解析时间戳对齐；提供“同时下载音频和歌词 / 仅下歌词”选项与 CRLF/UTF-8 选项 |
| `FG-08` | 桌面悬浮歌词的 Web 等价替代（画中画歌词窗） | P2 | 网易云/QQ/酷狗桌面悬浮歌词 | 优先 Document Picture-in-Picture API，回退 `<video>` `requestPictureInPicture`；文案说明浏览器无法全局置顶桌面 |
| `FG-09` | 歌词音译（罗马音/注音）、简繁转换与细粒度偏移 | P2 | QQ音乐翻译+音译、网易云歌词动效 | 在翻译/原文之外增加 `romanization` 行（可从 provider 歌词字段解析）；偏移步长加 `±0.1s` 微调并按 `trackKey` 持久化到服务端同步 |
| `FG-10` | 场景 EQ 音效预设与音频输出设备选择 (`setSinkId`) | P2 | QQ 银河音效、酷狗蝰蛇分类、网易云定制音效 | 基于现有 10 段 EQ 直接内置“流行/人声/重低音/古典/摇滚/播客清晰人声”预设（纯数据零算法伪造）；支持 `audio.setSinkId` 输出到蓝牙耳机/音箱 |
| `FG-11` | “不喜欢/屏蔽单曲/屏蔽歌手”负反馈与自动跳过 | P2 | QQ音乐屏蔽后自动跳过 | 新增 D1 表存 `(user_id, scope, provider, providerId, artistName)`；播放队列预载和 FM/推荐拉取时过滤，点播跳过显示轻提示 |
| `FG-12` | 个人听歌报告（周报/月报/年度回顾与海报） | P2 | 网易云黑胶时光机、酷狗可视化报告 | 基于已有 `music_history` 表聚合 TOP 歌曲/歌手/时段分布/累计时长，复用已有歌词海报 Canvas 导出分享卡片能力 |
| `FG-13` | 跨设备无缝续播与播放队列云同步 | P2 | 网易云/QQ 多端无缝听歌 | 新增 `music_playback_session`（deviceId、trackKeys、positionMs、version 乐观锁）；另一设备打开弹提示“是否接着手机播放的《XX》？” |
| `FG-14` | 音箱/电视投放与外部播放端连接 | P3 | 网易云/QQ 多端互联、车载/音箱 | 优先 Web Remote Playback API 检测 + 生成短时签名只读流 URL 供支持投屏的接收端使用；不自建重型 DLNA 协议栈 |
| `FG-15` | 拼音/首字母搜索、歌词正文搜索与语音搜索入口 | P2 | QQ音乐官方搜索能力清单 | 本地曲库加轻量拼音首字母匹配（复用已有或内置常见拼音映射工具，无依赖则仅对本地缓存建小索引）；歌词搜索走后端 `lyric` 字段检索；语音用 Web Speech API（浏览器支持时显示按钮） |
| `FG-16` | 多解析源 profile 卡片管理与伴生沙箱插件路线 | P2 | MusicFree 插件文档、飞牛音源卡管理、LX 自定义源 | 首期只做 9.8 的声明式 profile 卡片（名称/平台/状态/优先级/测试解析）；洛雪 JS 脚本仅在用户自建独立伴生服务运行，Worker 内绝不 eval |
| `FG-17` | 非网易云歌单广场/榜单/专辑歌手发现内容补齐 | P2 | 主流发现页多源内容 | 当前 QQ/酷狗能力 `playlists/albums/artists` 均为 false；按需补齐具体接口并把对应能力位改 true，未实现前在发现页清晰只展示已支持源 |
| `FG-18` | 下载命名模板、目录规则与歌词/封面同包下载 | P2 | Leno `set_name_order`/命名模板、主流下载选项 | 复用现有 `settings.downloadNameFormat`（`SongRow.tsx:312` 已引用），补齐模板变量预览、可选同时写 `.lrc` 与封面、批量浏览器下载说明 |
| `FG-19` | 本地音乐文件夹一键重扫与变更差异预览 | P3 | 酷狗本地曲库管理、主流本地导入 | 基于 `UPL-04` 修复后的两阶段索引做“扫描变更预览”（新增 N / 修改 M / 本地已删除 K 确认后再同步）；浏览器无原生后台 fs watch，明确只做手动重扫 |
| `FG-20` | 播放页“音乐工具箱”收纳面板 | P3 | 酷狗“工具一页尽览”、QQ 播放页收纳 | 把均衡器、音效预设、变速、睡眠定时、歌词偏移、输出设备、歌词匹配、下载收纳进一个工具抽屉，减少播放栏图标拥挤 |
| `FG-21` | 音源账号权益与实时音质透明卡 | P2 | 酷狗音质档位对比、QQ/网易会员音质提示 | 播放条点击音质角标弹出卡片：账号登录状态、请求音质 vs 实际命中码率/格式（如 `FLAC 24bit/48kHz`）、是否试听片段、不可用原因 |
| `FG-22` | 多音源响度均衡补全（ReplayGain/R128） | P3 | 主流“音量平衡/智能音量” | 在现有音量均衡基础上，上传解析元数据时读取 ReplayGain/R128 gain 标签存库，播放非网易云曲目按标签补偿增益，无标签默认 0dB |
| `FG-23` | 隐私与缓存数据一键管理面板 | P3 | 主流隐私设置/清除缓存 | 在设置页集中列出：清除本地搜索/听歌记录、清理歌词偏移本地缓存、清理离线音频缓存、解绑所有平台 Cookie 的独立按钮与明确范围说明 |
| `FG-24` | 全局键盘命令面板与快捷键速查表补全 | P3 | 主流 PC 客户端高效操作 | 基于现有 `shortcuts.ts` 补 `Ctrl/Cmd+K` 打开全局搜索/命令面板、云盘快捷键（`CLD-12`），同步更新快捷键说明弹窗 |

#### 重点 `FG` 项补充说明（实施要点与验收边界）

- **`FG-02` 搜索结果大小/格式/来源列与试听识别**：
  - UI 列建议：歌名（含版本标签小字）| 歌手 | 专辑 | 格式（FLAC/Hi-Res/MP3 徽章）| 大小 | 来源平台徽章 | 状态（可播/试听/无直链）| 操作。
  - 试听估算复用 8.2.2 阈值规则（普通 5500 B/s、无损 20000 B/s，时长 <60s 或未知不判），并把“文件大小是否来自标称 `MINFO` 还是真实 HEAD 探测”区分记录，避免把标称错误体积误判成试听片段。
- **`FG-06` 跨平台歌单导入迁移**：
  - 文本导入解析器要支持常见分享文本格式：`歌手 - 歌名`、`歌名 - 歌手`、编号列表 `1. 歌名 - 歌手`、带分享链接的整段文案提取 URL；用户可以勾选“保留原歌单分组/封面/简介”。
  - 匹配流程复用 9.5 的打分器，但**歌单批量导入匹配阈值建议比播放临时 fallback 更严格**（比如 ≥80 分自动选、60~80 分列入“待确认”让用户勾选、<60 分进“未找到”清单），防止把整批歌单悄悄换成翻唱版或 DJ 版。导入结果页给“成功 X / 待确认 Y / 未找到 Z”，导出未找到 CSV 方便用户去别处找资源。
- **`FG-08` 悬浮歌词实现可行性**：
  - Chrome/Edge 桌面端支持 `window.documentPictureInPicture.requestWindow({ width: 520, height: 120 })`，可渲染真正独立置顶、无浏览器边框遮挡的小歌词窗（歌词组件渲染进 PiP window 的 document，注意 CSS 样式表复制与 CSP 兼容，Tailwind 全局样式需同步复制 `<style>`/`<link>` 节点并测试）；其他浏览器回退 `HTMLVideoElement.requestPictureInPicture()`（用 Canvas 绘制歌词流到 `<video>` `captureStream`——实现较重，首阶段也可只做 Document PiP 支持提示，不强行做 Canvas 假视频流）。弹窗前必须由用户点击手势触发，遵守浏览器安全策略。
- **`FG-11` 屏蔽数据模型与边界**：
  - 新增迁移建表 `music_blocklist(user_id, scope, provider, provider_id, artist_key, created_at)`（scope 为 `'track' | 'artist'`）。注意只作用于**推荐/FM/自动随机播放队列**，当用户主动在搜索页点一首自己明确屏蔽的歌时给出“你已屏蔽此曲 [仍要播放]”提示，不粗暴禁止用户主动点歌（符合主流软件心智）。
- **`FG-13` 跨设备续播冲突**：
  - 不要每隔 1 秒高频全量覆盖写库；本地每 15 秒（且播放位置变化 >5s）或暂停/切歌/页面 `visibilitychange=hidden` 时上报一次带递增 `version` 的会话状态。另一台设备只在**会话版本比本地新且不是自己刚上报的**且播放位置差 >10s 时轻提示“另一台设备正在播放…”，不强行抢夺播放权（防止两台设备互相抢歌死循环）。

### 11.4 明确**不建议**照搬进 Inkstone 的功能

自托管 Web 音乐应用与商业流量平台目标不同，以下主流常见功能建议**明确不做或默认不做**：
1. **绕过 DRM/会员权益的破解下载导出**：不破解 VIP 加密文件、不把仅 App 内可播的付费音频转成通用 MP3 分发。用户自有版权文件和公开可播流正常下载，会员/VIP 曲明确提示权益状态。
2. **默认内置第三方盗版聚合解析站/来路不明解析接口**：避免版权风险、服务关停跑路与 Worker 超时拖累；由用户自行配置的自定义解析 profile 明确标注“第三方端点，自负合规与稳定性责任”。
3. **直播打赏、同城交友、重度社区广场、装扮商城/会员皮肤内购**：偏离“个人音乐库与高品质播放管理”的核心定位，投入大且维护负担重（播放器外观主题可以走简单 CSS 设计令牌皮肤选项，但不做商城交易）。
4. **重资产 KTV 录音棚/实时修音打分/AI 换声克隆明星**：与核心曲库管理无关，音频处理复杂且涉及声音权侵权风险（Inkstone 已有 AI 歌词/助手能力保持现有方向即可）。
5. **Worker 内直接执行洛雪 JS 脚本或无约束远程代码**：违反铁律 1 安全底线，必须放到用户自己的外部伴生进程或通过严格审查的声明式模板实现。

---

## 12. `AGENTS.md` 规范逐条符合性核查

> 以下严格对照项目根 `AGENTS.md` 中的“核心思想/原则”“16 条铁律”“注释与错误处理规范”“模块边界”“Commit 规范”逐条审查音乐模块现状（含本次实测的脚本与 lint 结果）。

### 12.1 核心工程原则核查

| 原则 | 符合情况与证据 | 偏离点（关联问题 ID） | 整改要求 |
|---|---|---|---|
| 第一性原理 / KISS / 从最小可工作版本演进 | 自定义 HTTP 解析器选择声明式 JSON 路径模板而非执行 JS 脚本，符合 KISS 且安全；播放队列、歌词、EQ 基于成熟浏览器能力与现有栈演进 | 云盘页面叠床架屋：左右两个重复列表 + 两套上传状态机 + 5 处取消 effect（`CLD-04`、`UPL-01`） | 删除重复左/右栏并列模式和页面局部上传循环，收敛到单主列表 + 全局队列（第 10 章方案） |
| 长期可维护 / 优先成熟库 / 不乱加依赖 | 用原生 XHR `uploadWithProgress`（`transfer.ts`）处理进度和中止，底层能力已经具备；本审查未建议新增重型依赖 | 云盘上传循环复制两份，导致底层库已有的 `onProgress`/`signal` 在其中一边没接上（`CLD-09`） | 复用 `transfer.ts` 已有参数，不新增上传库 |
| DRY（避免重复逻辑但不过度抽象） | 已有 `objectReferenceCount`（`objects-repo.ts:47-55`）和 `musicTrackKey` 等共享函数 | `tracks-repo.ts:423-451` 自己手写引用 SQL 反而漏了 `cover_key`（`RSK-02`）；`/stream`、`download-engine`、`transfer` 三处复制同一套 `custom ? ... : fetchAllowedMusicUrl` 三元（`SRC-03`） | 引用计数复用/修正为单一 SQL 函数；媒体拉流抽成唯一入口 `fetchProviderMedia` |
| 架构边界（不提前抽象、不留废弃兼容层，但公共契约按弃用流程） | `src/worker/music/deprecation.ts:1-2` 已有 `MUSIC_DEPRECATION_SUNSET = '2027-03-31T00:00:00Z'` 与弃用头工具，说明项目有正式契约弃用机制 | `SRC-04` 用 `track.id` 临时二义性兼容，客户端靠 `updatedAt === 0` 猜测是否落库（`player.ts:199`）属于脆弱的隐式兼容 | 显式 `(provider, providerId)` 身份契约 + 旧路由带 Deprecation/Sunset 头平滑过渡，到期删旧路径 |

### 12.2 16 条铁律逐项核查表

| 铁律 | 符合项（实测/代码证据） | 偏离或风险项（证据与 ID） | 整改结论 |
|---|---|---|---|
| **1. 安全与隐私** | 未见 `eval`/`new Function`/`innerHTML`/`dangerouslySetInnerHTML` 处理非受控输入；Cookie 加密存储；自定义源防 SSRF（HTTPS/443/私网拦截）；上传魔数校验（`upload-store.ts:582`）；SQL 参数化 | `providerFetch` 使用 `redirect:'follow'` 携带 Cookie 时跨域跳转存在凭据转发隐患（`ENG-04`）；Subsonic 挂载写权限与云元数据 `169.254` 重定向防护**待专项核查**（`ENG-04`）；日志中部分 catch 直接输出 error 需检查是否带敏感 URL query | 改 `redirect:'manual'` 逐跳校验并跨 origin 剥离 Cookie；补齐挂载 owner 权限与元数据 IP 测试；日志脱敏 |
| **2. 禁止静默失败** | ESLint 开启 `no-empty` 且实测 exit 0；`LyricPanel` 歌词请求对空歌词与错误有区分；上传完成接口失败会标 `failed`（`uploads.ts`） | 非 owner 保存自定义源被服务端 `music-settings.ts:86-93` 静默覆盖回旧值并返回 200，UI 无任何提示（`SRC-11`）；`player.ts:201-204` `upsertTracks` 失败只 warn 后继续走必败的播放 URL（`SRC-04`）；`folder-scan.ts:80` 返回 boolean 在 `UploadsPage.tsx:122` 被忽略（`UPL-04`）；`r2-trash.ts:100-102` catch 后抛新 ApiError 未带原错误 cause（`RSK-01`） | 权限不符返回 403 或 UI 只读；曲目落库失败给明确错误或走按源查找降级；存储写入失败 Toast；错误抛出用 `new ApiError(..., { cause: error })` 或附上下文 |
| **3. 禁止跨层直接依赖 / 模块边界** | 展示层通过 `api.ts` 请求服务端，未在 React 组件里直接写 SQL 或拼 R2 调用；`check:feature-boundaries` 实测 exit 0 | 无跨层 SQL 违规。前端直接拼路由 URL 字符串的播放地址与 `track.id` 拼接多处散落（`player.ts` 等），属于轻微信契约耦合（`SRC-04`） | 播放/歌词 URL 统一由 `api.ts` 单一函数生成；跨 feature 导入继续只用 `@/features/...` 或 `@/editor/...` 公共模块路径 |
| **4. 禁止硬编码但不过度配置** | 大部分样式用 Tailwind 设计令牌 utility；主题色使用 CSS 变量；配置有 `normalizeMusicSettings` 归一化 | `MUSIC_ENABLE_*` 环境变量零文档未在 `.env.example` 声明（`SRC-02`）；云盘 limit 500、pageSize、超时与试听阈值等数字散落（`CLD-06`、`ENG-06`）；平台徽章若新加不能硬编码 hex 色值 | 环境变量补齐 `.env.example` + README（名称/类型/默认/说明）；魔法数字提为模块顶部具名常量；颜色走设计令牌 |
| **5. 禁止死代码，公共契约走弃用** | 未见明显大段注释掉的死代码 | `proxyStream` 字段定义后零消费（`SRC-09`）；`GET /providers` 和 `PUT /settings/sources` 前端零调用（`SRC-01`、`SRC-11`）；B站 `_cookie` 形参带下划线丢弃（`SRC-06`） | 接入或按内部字段清理 `proxyStream`；`/providers` 与 `/settings/sources` 被客户端真实使用（或走弃用流程删除）；B站真正消费 cookie |
| **6. 禁止未验证提交** | 本次实测 `tsc -b`、ESLint、Stylelint、六个规范脚本全 exit 0；208 条定向测试全绿 | 全绿却漏掉 P0/P1（共享封面误删、非网易云流 404、管理上传取消上传），说明现有验证**重静态轻跨层闭环**（`ENG-08`） | 后续修复必须先写失败测试复现（红）→修复转绿→再跑全量门禁；commit body 如实写验证命令和结果，不伪造 |
| **7. 单一职责，状态就近** | 纯函数 `track-order.ts` 把排序和来源规则抽出共享（虽然来源枚举要修） | `CloudDrivePage.tsx` 混合三套远程源、上传状态机、回收站、编辑弹窗、选择集（`ENG-06`）；上传状态一半在页面局部 `useState` 一半在全局 `store/uploads`（`UPL-01`）；`LyricPanel.tsx` 800 行、`player.ts` 797 行 | 上传状态收敛到唯一全局 store；云盘按数据源 hook 与表格子组件拆分；大组件按纯职责拆分 |
| **8. 禁止重复造轮子，也禁止乱加依赖** | 使用项目既有 UI 组件、Zustand、Hono、music-metadata（解析）等已有依赖 | 本报告核查未发现需要新装依赖才能解决的问题（虚拟滚动可先看 `package.json` 是否已有库，无则先收紧分页） | 整改不新增 npm 依赖、不改 lockfile（铁律 8/15）；若未来确需引入须先论证并在 PR 说明许可证/体积 |
| **9. 禁止修改不理解的代码** | —（对后续修复者的要求） | `r2-trash.ts` 与 `tracks-repo.ts` 的引用关系显然此前未完全理解“`music_object` 账本包含封面、封面 key 多曲共享”就写了删除逻辑（`RSK-01/02`） | 后续改删除/流/歌词前必须先读调用方、`objects-repo` 引用计数、上传 `registerObject` 写入方和现有测试，先补测试再改 |
| **10. 交互控件基于语义元素** | `SongRow`、云盘行内按钮均用 `<button>` 或项目 `<Button>`，复选框用原生 `<input type="checkbox">`；未发现 `div + onClick` 模拟按钮（`check-a11y` 与本次核查一致） | 行文件名文本目前不是可点击播放按钮，行右键菜单缺失，键盘无法在列表内完成文件操作（`CLD-02`、`CLD-12`） | 保持原生 `<button>`/`<input>`，新增行主体播放按钮与标准键盘交互；不引入 div 点击伪控件 |
| **11. 禁止原生弹窗/提示** | 音乐模块检索未发现 `window.alert/confirm/prompt`；永久清除使用自定义 ConfirmDialog | 部分批量操作（回收站）确认文案不够具体（非铁律违反，属体验风险） | 继续用项目 Modal/ConfirmDialog（具备焦点移入归还、ESC、遮罩关闭与 `role="dialog"`），补具体影响文案 |
| **12. 统一样式来源** | Tailwind 原子类 + CSS 变量为主；Stylelint 针对音乐 CSS 实测 exit 0 | 少量动态内联样式若存在须仅用于运行时动态值（如歌词滚动 transform/进度宽度），属铁律允许范围；未发现散落静态内联对象滥用 | 后续新增浮窗/抽屉宽度/间距走 utility 与 CSS 变量；动态进度可用 CSS 自定义属性设置；不滥用 `!important` |
| **13. 可访问性红线** | 键盘焦点类、按钮 aria-label 部分已具备，`check-a11y` 实测 exit 0 | 静态 a11y 脚本查不出的实际缺陷：20×20px 清除钮、22×22px 行内图标钮小于 WCAG 2.2 AA 24px 最小触控尺寸（`CLD-12`）；表头 checkbox 未设 `indeterminate` 半选语义（`CLD-03`）；拖拽遮罩和批量完成结果缺 `aria-live` 播报（`CLD-12`）；部分按钮若无文字标签需确保 aria-label（`check-a11y` 已覆盖裸按钮但 tooltip/上下文操作命名仍需完整） | 所有图标钮 hit area ≥24px（推荐 32/40px）；设置 `el.indeterminate` 与准确 aria-label；补 polite live region；做键盘完整路径与 200% 缩放视觉走查 |
| **14. 不顺手修无关问题** | —（流程要求） | 本报告问题全部集中在 music 模块内；但 `ENG-01` 的 `http.ts` 和 `transfer.ts` 属于公共或共享边界，修改时需评估其他模块调用方 | 修共享文件时保持向后兼容的可选参数签名，只加参数不删参数，避免影响非音乐模块 |
| **15. AI 代理行为** | 本次审查全程只读代码与运行只读验证，唯一写入文件为本报告 | 无（本次未改代码、未提交、未动 lockfile） | 后续实施阶段：不读/输出密钥，最小原子提交，本地 `npx` 环境损坏时需如实披露而非跳过验证，禁止改 lockfile 或全局配置 |
| **16. 文件规模与拆分门禁** | `check-file-size` 实测 exit 0（全仓 17 个 >800 软预算、无 >1200 硬上限） | `LyricPanel.tsx` 正好 800 行、`player.ts` 797、`AlistPanel.tsx` 784；`upload-store.ts` 750；`CloudDrivePage.tsx` 502 行但职责严重超载（`ENG-06`） | 重构模块优先 ≤600 行；按领域/职责拆分并保留公共导出与 mock 路径契约，严禁合并语句压缩行数 |

### 12.3 注释、i18n、模块边界与 Commit 规范核查

1. **源码注释语言**：`check-comments` 实测 exit 0（源码注释均为英文；中文只出现在字符串字面量与 locale 文件）。后续为 `parseKuwoMinfoSize` 或参考 Leno 写注释时**必须用英文**写规则说明，不能直接把中文踩坑笔记贴进 TS 注释（中文踩坑分析写在本 Markdown 文档或 commit body 里即可）。
2. **i18n 同步**：本报告要求新增的每一个文案（来源徽章、批量操作、回收站保留天数、上传进度与错误码、平台名称、音质角标）必须同时加进 `zh-CN` 与 `en-US` 对应的 music locale 文件，并确保代码真实引用（`check-i18n` 会校验 key 存在与引用一致性）。后端 API 尽量返回稳定的错误 `code`（如 `name_conflict`、`still_referenced`、`music_quota_exceeded`），由前端 i18n 映射本地化文案，避免后端直接返回中文错误串导致英文用户看到中文报错。
3. **模块导入边界**：核心 music 目录跨 feature 导入必须走 `@/features/music/<module>` 显式公共模块路径，不在新拆分的子模块里写 `../` 跨 feature 深路径；避免为了省事建一个大而全的根 `index.ts` 把整个音乐运行时（含重型组件和 store）拖进只需一个纯函数的调用方。改完必跑 `node scripts/check-feature-boundaries.mjs`。
4. **Commit 规范与原子性**（后续修复阶段执行，本次报告阶段**不提交代码**）：
   - 格式：`<type>(<scope>): <subject>`，subject 祈使句、无句号、中文 ≤25 字；scope 用业务模块 id（如 `music`，数据库迁移用 `db`）。
   - 正文**逐文件**写 `- <路径>: <改动（到方法/组件级）>`，至少一条，不允许只写一句概括。
   - 原子性：一个 commit 只做一件事（例如“修复封面引用计数”和“给云盘加搜索排序”必须分开两个 commit；SQL 迁移独立 `feat(db)` 或随首个使用该迁移的后端 commit 原子提交并先跑迁移测试——若项目惯例迁移与模型同批则按仓库现有 `db` scope 提交，但绝不混入无关 UI 重排）。
   - 分批暂存纪律：若同一文件横跨两批提交，工作区保持最终态，只 `git apply --cached` 本批 hunk；门禁查工作区时先用 `git archive` 到临时目录验证暂存快照（按 `AGENTS.md` 原文流程），不提交 WIP、临时调试脚本、测试缓存或大文件。

---

## 13. 分阶段实施路线图与原子提交建议（供后续修复阶段参考）

> 本报告交付时**不执行**以下任何代码修改或提交。后续若启动修复，建议按用户既有习惯：从最新 `test` 分支用 `git worktree` 创建 `fix/music` 修复分支，按本报告问题 ID 逐项推进，每个阶段跑完全量门禁再进入下一阶段。

### 13.1 阶段依赖与优先级总览

| 阶段 | 目标 | 包含的问题 / 功能 ID | 预计周期 | 退出标准（可验证里程碑） |
|---|---|---|---|---|
| **Phase 0：数据安全紧急止血** | 绝不误删封面、不误杀整曲、不误清播放队列 | `RSK-01`、`RSK-02`、`RSK-03`、`RSK-04`（删除文案/预检基础）、`RSK-05`（用量拆分） | 2~3 天 | 新增共享封面账本/回收站测试先红后绿；删除封面不影响歌曲；删当前播放曲只移除该项；全量门禁绿 |
| **Phase 1：上传体验与云盘基础 CRUD 止血** | 上传不再被切页/切目录杀死，进度真实、可取消，补核心文件操作 | `CLD-07`、`CLD-08`、`CLD-09`、`UPL-01`、`UPL-03`、`UPL-04`（索引延后+重选文件续传）、`CLD-01`（重命名/目录/单行删除基础 API 与入口）、`CLD-02`（行菜单/试听/封面行修正）、`CLD-03`（选择清理/半选/危险确认）、`CLD-12`（导航入口/触控尺寸） | 5~7 天 | 云盘切目录、点“管理上传”任务继续到完成；WebDAV 进度真实且取消中断 XHR；R2 能重命名/移动到文件夹/单行回收；拖文件夹至少先正确递归成文件列表（深度遍历在 Phase 1 末完成） |
| **Phase 2：多音源最小可用闭环 + 酷我新源** | 搜索可选 QQ/酷狗/酷我/B站/Subsonic，搜出来能播、有词、有封面、音质不假 | `SRC-01`~`SRC-12` 全部（含 `SRC-04` 身份、`SRC-03` 拉流、`SRC-06` 账号与多挂载、`SRC-07` 音质、`SRC-12` 酷我）、`LOG-01`、`LOG-03`、`LOG-04`、`LOG-02`（从这里播放与歌词导出基础）、`ENG-01`、`ENG-05` | 2~3 周 | 5 个平台（网易/QQ/酷狗/酷我 + Subsonic 多挂载）真实端到端集成测试全过；非网易云流、歌词、封面、下载与跨源 fallback 可用；非 owner 自定义源不再假保存 |
| **Phase 3：云盘与上传中心完整重构** | 实现第 10 章完整网盘体验与专业上传管理 | `CLD-04`、`CLD-05`、`CLD-06`、`CLD-10`（WebDAV 目录递归导入/远端建目录收尾）、`CLD-11`、`UPL-02`、`UPL-05`、`UPL-06`、`LOG-05`、`ENG-06`（随重构拆分临界文件）、`ENG-07`（注释文案死契约清理） | 1.5~2.5 周 | 桌面/移动四视口布局验收通过；全局队列支持并发、暂停/继续、批量重试/清理、文件夹拖拽、同名 `.lrc` 配对与刷新后重选续传；`LyricPanel`/`CloudDrivePage`/`player.ts` 拆分后 ≤600 行 |
| **Phase 4：主流体验增强与插件生态（按产品价值排期）** | 从“能用”进化到“好用到想换过来” | `FG-01`/`FG-02`/`FG-05`/`FG-06`（建议紧随 Phase 2 做完）→ `FG-07`/`FG-09`/`FG-10`/`FG-11`/`FG-21` → `FG-04`（咪咕独立评估）/`FG-08`/`FG-12`/`FG-13`/`FG-15`/`FG-16`/`FG-17`/`FG-18` → P3 项（`FG-14`/`FG-19`/`FG-20`/`FG-22`/`FG-23`/`FG-24`）与 `ENG-02`/`ENG-03`/`ENG-04`（`ENG-04` 安全加固可提前并入 Phase 2 网络层改造） | 按迭代排期 | 每个 `FG` 单独一个小版本交付并附用户可感知验收演示与测试 |

**并行与顺序建议**：
- `ENG-04`（跨域剥离 Cookie、挂载权限核查）属于安全红线，建议并入 **Phase 2 流拉取层改造**一起做，不必等到最后。
- `ENG-08` 的 12 组测试不是等所有功能写完才写的独立大工程，而是**拆进 Phase 0~3 每一组修复里同步编写**（下面表格按“先写失败测试”分配）。
- 同一时期不要在同一批 worktree 里混做“数据库大改 + 上传重构 + 多音源大改”三个分支再互相 rebase——这三块共享 `CloudDrivePage` 和 `player.ts`，串行按上面阶段推进冲突最少。

### 13.2 关键原子提交清单样例（严格符合 Commit 规范）

以下给出每个提交建议的 subject（均验证中文 ≤25 字、祈使句、无句号）与正文粒度示意。实施时应按实际修改文件把正文写全，不照抄漏文件。

1. **`fix(db): 补充对象逻辑名称与目录字段迁移`**（Phase 1/3 首个涉及迁移的 commit，或纯 DDL 先行）
   - `- <新迁移文件路径>: 新增 music_object display_name 与 folder_path 可空列及索引（只新增迁移）`
   - `- src/worker/db/schema-migrations.ts: 在迁移注册数组末尾登记新迁移保持原顺序`
   - `- tests/music-migration.test.ts: 新增存量数据迁移与字段默认值测试`
   （实施前先核对迁移注册文件真实路径与命名，不凭示意猜路径。）
2. **`fix(music): 修复共享封面与回收站误删引用`**（`RSK-01`/`RSK-02`/`RSK-03` 后端部分，P0 第一优先级）
   - `- src/worker/music/repos/tracks-repo.ts: deleteTrack 删除曲目后统一按业务引用计数判断候选键是否进入清理队列`
   - `- src/worker/music/r2-trash.ts: 软删恢复清除仅主音频联动曲目状态并去重互斥返回批量结果`
   - `- src/worker/music/repos/objects-repo.ts: 导出统一的业务引用计数函数排除账本自身干扰`
   - `- tests/music-cover-lifecycle.test.ts: 新增共享封面与封面账本增删行为测试`
3. **`fix(music): 修复队列清理与删除用量提示`**（`RSK-03` 前端、`RSK-05`）
   - `- src/client/features/music/store/player.ts: 新增 removeTracksByIds 仅移除指定曲目并保持其余播放上下文`
   - `- src/client/features/music/pages/CloudDrivePage.tsx: 删除曲目改用队列局部移除并替换旧 setQueue 清空逻辑`
   - `- src/shared/locales/zh-CN-music.ts: 更新删除确认与存储占用明细文案`
   - `- src/shared/locales/en-US-music.ts: 同步英文删除确认与存储占用文案`
4. **`fix(music): 透传网页上传进度与取消信号`**（`CLD-09` 最小紧急修复）
   - `- src/client/features/music/api.ts: driveWebdavUpload 与 alistUpload 透传 onProgress 和 signal 给 uploadWithProgress`
   - `- src/client/features/music/pages/parts/CloudDriveUpload.tsx: 完成计数改为请求成功后递增并透传字节进度回调`
   - `- tests/music-webdav-upload-progress.test.ts: 断言进度事件、取消中止与失败容错`
5. **`fix(music): 上传队列托管全局避免切换取消`**（`CLD-07`/`CLD-08`/`UPL-01` 阶段成果）
   - `- src/client/features/music/upload/queue-store.ts: 新建全局上传队列状态与任务生命周期管理`
   - `- src/client/features/music/pages/CloudDrivePage.tsx: 移除目录与来源切换及卸载时的 cancelUpload 调用并接入全局队列`
   - `- tests/music-upload-queue-navigation.test.tsx: 验证切目录切标签页与点管理上传后任务继续完成`
6. **`fix(music): 统一多源曲目身份与歌词查询`**（`SRC-04`、`LOG-04`）
   - `- src/worker/routes/music-library-shared.ts: parseMusicTrackInput 保留 id 策略或规范化复合键并接收合法 size`
   - `- src/worker/music/repos/tracks-repo.ts: upsertTracks 按 (provider, provider_id) 幂等更新并返回完整行`
   - `- src/worker/routes/music-files.ts: 流与下载路由支持按 provider/providerId 查找曲目而非仅回退 netease`
   - `- src/worker/routes/music.ts: 歌词路由按复合键解析未落库曲目并复用 Deprecation/Sunset 头`
   - `- src/client/features/music/store/player.ts: 用 upsertTracks 返回行更新队列曲目并支持歌词落库后重试`
   - `- tests/music-multisource-search-play.test.ts: 新增跨源保存取流与歌词串联测试`
7. **`feat(music): 统一官方源流拉取与域名校验`**（`SRC-03`、`ENG-04` 部分）
   - `- src/worker/music/media-fetch.ts: 新增按平台官方 CDN 白名单与挂载 origin 校验的统一媒体拉取入口`
   - `- src/worker/music/stream.ts: 非 custom 流分支改用统一入口并清理默认网易 Referer 串源与跨域跳转凭据`
   - `- src/worker/music/download-engine.ts: 下载取流复用统一媒体拉取入口支持 QQ/酷狗官方 CDN`
   - `- src/worker/routes/music-drive-transfer.ts: 转存取流改用统一入口消除白名单误拦`
   - `- tests/music-provider-stream-security.test.ts: 覆盖放行域名与内网拒绝及跨域 Cookie 剥离测试`
8. **`feat(music): 开放多源搜索选择与结果展示`**（`SRC-01`、`SRC-02`、`ENG-05`）
   - `- src/client/features/music/api.ts: search 增加 source/sources 可选参数并新增 providers 查询方法`
   - `- src/worker/routes/music-discovery.ts: /search 支持多源受控并发查询与部分源失败降级返回`
   - `- src/client/features/music/components/ProviderPicker.tsx: 新增基于能力的平台多选组件`
   - `- src/client/features/music/pages/SearchPage.tsx: 接入平台选择与 URL 参数同步`
   - `- .env.example: 补充 MUSIC_ENABLE_QQ 等音源开关示例与说明`
9. **`feat(music): 新增酷我音源适配器`**（`SRC-12`）
   - 按 `client.ts`、`search.ts`、`stream.ts`、`lyrics.ts`、`normalize.ts`、工厂与能力表、`.env.example`、中英文 locale、测试逐文件列点；subject 中文“新增酷我音源适配器”仅 9 字符合要求。

### 13.3 分支、worktree 与门禁纪律

- 修复启动前：`git status --short` 确认工作区干净，基于最新 `test` 建 worktree（多人协作或本机并行其他模块时防互相踩踏）；每个原子 commit 前检查 `git diff --cached --stat` 确认没有夹带 `.env`、密钥、临时日志或 lockfile。
- 遇到本机 `npx` / `npm run` 损坏（本次实测的 `make-fetch-happen` 缺文件问题）时，**不要修改 lockfile 或重装全局包来“顺手修系统”**，直接用 `node node_modules/<pkg>/bin/...` 与 `node scripts/<check>.mjs` 运行并把验证方式与结果如实写进 commit/PR；有条件时在独立干净终端按项目标准 `npm ci` 环境复跑一次标准 `npm run gates`（本次审查已完成等价的逐项直接执行验证，见第 2 章）。

---

## 14. 验收测试矩阵与性能/体验预算

### 14.1 分层验收测试矩阵

| 层级 | 覆盖对象 | 测试方法与关键断言（必须断言真实输出/行为） | 对应问题/功能 |
|---|---|---|---|
| **纯函数单测** | 曲目匹配打分器、`MINFO`/`MINFO` size 脏值解析、`[kuwo:N]` 时间标度、KRC 歌词字段清洗、目录路径规范化、LRC 时间戳对齐合并、`trackSource` | 输入输出边界断言：脏数据返回 null 不抛异常、原歌词无 `<...>` 标签、路径拒绝 `..`、版本标签冲突降权 | `SRC-10`、`SRC-12`、`LOG-01/02/05`、`FG-05/07` |
| **数据/SQL 集成测试**（Hono `app.request` + 测试 SQLite/D1 基建 + R2 内存 mock） | `deleteTrack`、软删/恢复/purge、`upsertTracks` 幂等、`objectReferenceCount`、挂载隔离 | 直接断言 SQL 表剩余行数、R2 mock 桶里剩余 key 集合、`music_cleanup` 队列内容和 HTTP 状态码；不读源码字符串 | `RSK-01`~`RSK-03`、`SRC-04`、`SRC-06` |
| **HTTP 流与媒体代理测试** | `/media/stream`、歌词路由、封面代理、`/drive/r2` 新 CRUD API、批量结果互斥 | mock `fetch` 模拟 206 Range、`Content-Range`、302 跨域跳转、返回 HTML 错误体、慢响应体、超大响应流；断言透传头、拒绝码与取消行为 | `SRC-03`、`SRC-08`、`ENG-01`、`CLD-01`~`CLD-06` |
| **React 组件交互测试**（Testing Library + userEvent） | 云盘表格选择/半选/右键菜单、重命名弹窗、全局上传抽屉、非 owner 设置页、搜索平台多选 | 模拟点击/键盘（F2/Delete/Shift+F10/ESC）操作，断言可见菜单项、焦点归还、`progress` 的 `value` 与 DOM 文本更新 | `CLD-01`~`CLD-12`、`SRC-01`、`SRC-11`、`UPL-01` |
| **E2E 浏览器测试**（Playwright，若项目已配置对应套件则扩展；否则给出可复现手工步骤） | 四视口布局、慢网络上传跨页面流转、拖文件夹入页、真实音频播放状态 | 视口 `1440×900`、`1280×800`、`768×1024`、`390×844`：断言 `scrollWidth <= innerWidth`、上传进度随时间增长、点“管理上传”后任务 `done`、图片 `naturalWidth > 0` | `CLD-04`、`CLD-07`、`CLD-08`、`CLD-10`、`CLD-12` |
| **安全测试清单** | 自定义解析、官方 CDN 拉流、Subsonic 挂载、Cookie 接口 | 断言：非白名单 host 拒绝；`169.254.169.254`/`127.0.0.1` 重定向拒绝；跨 origin 请求头无 Cookie；非 owner 写挂载/全局源 403；Cookie API 响应无完整凭据回显 | `ENG-04`、`ENG-05`、`SRC-11` |

### 14.2 性能与体验建议预算（目标值，非本次线上实测数据）

> 说明：本次审查完成了代码级性能分析与本地静态检查，**未进行生产环境压测**。下表数值为建议的目标预算（SLO），实施验收时可在本地 mock/预发环境用浏览器 Performance API 与 Worker timing 测量。

| 指标 | 建议预算目标 | 测量口径与优化抓手 |
|---|---|---|
| 搜索首屏可展示时间（单源/默认源） | P95 ≤ 1.5s | 从输入防抖结束到结果行渲染；不等待后台体积探测完成 |
| 多源搜索整体响应时间（勾选 ≤3 源） | P95 ≤ 5s（慢源 8s 超时截断） | 受控并发 `allSettled`；单源超时不拖整页 |
| 点播首音延迟（已解析直链） | 中位数 ≤ 800ms（冷启动） | 去掉多余同步 HEAD 探测（`ENG-03`）、`<audio>` 提前 preload 当前首帧元数据 |
| 大列表交互重渲染行数 | 单行收藏变更 re-render ≤ 2 行 | Zustand 布尔 selector + `memo`（`ENG-02`） |
| 云盘首屏 DOM 节点规模 | 首屏渲染文件行 ≤ 50~100 行 | 分页 pageSize 默认 50 或虚拟滚动（`ENG-02`） |
| 拖拽文件夹遍历与预览响应 | 1000 个文件遍历 UI 不冻结、有进度可取消 | 异步递归 `readEntries` 循环，每遍历若干批次让出主线程（`await new Promise(r => setTimeout(r, 0))` 每 100 个文件让出一次） |
| 上传队列内存占用 | 队列中不长期驻留原始封面字节数组 | 只留轻量 objectURL 并在终态 revoke（`UPL-05`） |
| 上传进度 UI 刷新频率 | 10~20 FPS（≤每 100ms 更新一次 state） | 高频 XHR `onprogress` 事件节流写 Zustand，Canvas/进度条平滑由 CSS 过渡处理 |
| 可访问性触控目标 | 所有交互控件 ≥ 24×24 CSS px（推荐 ≥32px） | Playwright `boundingBox()` 批量断言所有行内图标按钮尺寸 |

### 14.3 本仓库可直接运行的门禁命令参考

在当前 Windows PowerShell 环境下（`npx` 因本机 npm 缓存依赖缺失损坏，本次审查使用本地路径直接调用均真实通过）：

```powershell
# Type checking (use max-old-space-size to avoid 4GB heap OOM under load)
node --max-old-space-size=8092 node_modules/typescript/bin/tsc -b tsconfig.client.json tsconfig.worker.json --pretty false

# Lint & format rules
node node_modules/eslint/bin/eslint.js "src/client/features/music/**/*.{ts,tsx}" "src/worker/music/**/*.ts" "src/worker/routes/music*.ts" "src/shared/music/**/*.ts"
node node_modules/stylelint/bin/stylelint.mjs "src/client/features/music/**/*.css"

# Project governance gates
node scripts/check-i18n.mjs
node scripts/check-comments.mjs
node scripts/check-file-size.mjs
node scripts/check-hooks.mjs
node scripts/check-a11y.mjs
node scripts/check-feature-boundaries.mjs

# Targeted and then full tests (run targeted while iterating; full suite before final PR/commit batch)
node node_modules/vitest/vitest.mjs run tests/music-*.test.ts tests/music-*.test.tsx
```

（注：Vitest 入口路径若仓库 `node_modules/vitest/` 目录结构为 `vitest.mjs` 或 `dist/cli.js`，实施时以实际存在文件为准，可用 `Test-Path` 先验证，不要盲目复制报错路径。全量测试建议运行项目定义的完整 `gates` 流程——标准环境 `npm run gates` 在 `npx` 修复可用时优先执行。）

---

## 15. 参考资料、待拍板产品决策与后续行动清单

### 15.1 外部参考资料（URL 为检索/官方公开页面，供设计对照参考）

1. 网易云音乐官方客户端下载与功能介绍：`https://music.163.com/st/download`
2. 网易云音乐黑胶会员特权（超清母带、云盘扩容、时光机、一起听等）：`https://music.163.com/g/vip-privilege/home`
3. 网易云官方产品文章（私人漫游场景偏好、私人 DJ）：`https://www.163.com/dy/article/ILRBR65L05119NPR.html`
4. 网易云音乐多端与产品体验报道：`https://www.163.com/dy/article/L7HR94LR05527PMU.html`
5. QQ音乐 PC 客户端官方介绍（应用宝）：`https://sj.qq.com/appdetail/com.tencent.pcgame.qqmusic`
6. QQ音乐产品功能拆解（腾讯新闻）：`https://new.qq.com/rain/a/20220704A07KXD00`
7. QQ音乐产品拆解续篇（音效、无缝播放、屏蔽、设备投放等）：`http://news.qq.com/rain/a/20220713A06ECS00`
8. QQ音乐 20.0 版本报道（NAC、臻品全景声、Automix、AI 管家等）：`https://news.qq.com/rain/a/20251223A06FD600`
9. 酷狗音乐官方下载页（iPhone 版介绍）：`https://download.kugou.com/dl/kugou_iphone`
10. 酷狗音乐会员权益说明（音质档位与付费下载版权范围）：`https://m.kugou.com/vip/v2/privilege.html`
11. 酷狗安卓历史更新日志（音效、AI 漫游、音乐资产整理）：`http://download.kugou.com/android.html?channel=189`
12. MusicFree 插件开发官方文档（刮削插件与设备插件模型、WASM 沙箱）：`https://ansgoo.github.io/music-free-site/plugin`
13. 飞牛社区关于音源/插件管理卡片与合规边界的讨论参考：`https://club.fnnas.com/forum.php?mod=viewthread&tid=78127`
14. LX Music 项目信息镜像页（自定义音源、开放 API、数据同步概览）：`https://mygit.top/repository/202367615`（上游原项目 `https://github.com/lyswhut/lx-music-desktop`）

### 15.2 本次重点阅读的内部与参考源码索引（复核入口）

- Inkstone 前端：`src/client/features/music/pages/{CloudDrivePage,UploadsPage,SearchPage,MusicSettingsPage,LocalMusicPage,LoginPage,FavoritesPage}.tsx`、`pages/parts/{CloudDriveR2Pane,CloudDriveParts,CloudDriveUpload,CloudDriveToolbar,CloudTrackMoveDialog}.tsx`、`components/{SongRow,Cover,LyricPanel,SourcePicker,PlayBar,AlistPanel}.tsx`、`store/{player,uploads,settings}.ts`、`player/folder-scan.ts`、`upload-metadata.ts`、`track-order.ts`、`api.ts`、`shortcuts.ts`。
- Inkstone 服务端：`src/worker/music/{stream,upload-store,r2-trash,model}.ts`、`src/worker/routes/{music,music-files,music-discovery,music-drive-transfer,music-account,music-library-shared,music-settings}.ts`、`src/worker/music/providers/{account,capabilities,http}.ts`、`providers/{qq,kugou,bilibili,subsonic}/client.ts`、`providers/custom/resolver.ts`、`src/worker/music/repos/{tracks-repo,objects-repo}.ts`、`src/worker/music/download/queue.ts`（实际路径以 `download-engine.ts` 及 `queue.ts` 检索结果为准）。
- LenoMusic 参考：`E:\projects\ref\LenoMusic\dl_engine.leno`、`kuwo_core.leno`、`test/test_lrc_parse.leno`、`test/test_cover_urls.leno`、`test/test_thirdparty.leno`、`test/test_lyric_mode.leno`、`test/test_netease_lyric_merge.leno` 及 §8.3 列出的各 `setSSLVerify(false, false)` 文件。

### 15.3 留给产品负责人（用户）拍板的 5 个决策点

这 5 个问题不影响本报告作为修复依据直接使用；每个都给出**推荐默认值**，如果用户不特别指定，后续实施建议按推荐默认执行：

1. **R2 重命名/移动采用“逻辑元数据”还是“物理 key 复制”？**
   - 选项 A（**推荐默认**）：只改 D1 `display_name`/`folder_path`，物理 key 不动。零搬文件风险、播放不断、实现快。
   - 选项 B：物理 key 也改成可读文件名，需要异步复制+引用切换+清理，适合未来直接把裸 R2 当网盘外链用的场景。
2. **多源搜索的默认范围**：
   - 选项 A（**推荐默认**）：默认仍搜“网易云”（保持现有老用户习惯），搜索框下方有显眼的平台多选胶囊可一键切“全部已启用源”或勾选 QQ/酷我。
   - 选项 B：默认直接搜全部已启用源（结果更全但首屏等待与部分失败提示更多）。
3. **不可播（无直链）与 30 秒试听片段的展示策略**：
   - 选项 A（**推荐默认**）：全部展示并加 `试听`/`无直链` 状态徽章，提供“只看可播”一键筛选开关，绝不静默消失（比 Leno 默认隐藏更透明）。
   - 选项 B：像 Leno 一样默认折叠进底部“无直链 N / 试听 M [展开查看]”分组，首屏更干净。
4. **非 owner 的普通用户能否配置个人自定义解析源 URL / Subsonic 挂载地址？**
   - 选项 A（**推荐默认**）：自定义解析 URL 与所有云盘挂载写权限仅限 `owner`（防 SSRF 探测与带宽滥用），普通用户可在“已开启的平台”里自由勾选搜索、调个人音源优先级和每源音质。UI 对非 owner 显示只读配置摘要，绝不做假保存表单。
   - 选项 B：允许普通用户配置自己的自定义解析 URL（需额外加严 SSRF 校验、每用户速率限制与带宽配额，不建议首期做）。
5. **咪咕（Migu）与第三方聚合站是否纳入开发清单？**
   - 推荐：第二批新增官方源优先做**酷我（P1）**；咪咕（`FG-04`）列为 P2 独立自研项（Leno 自己也没实现，需从零对接测试）；第三方聚合站类“音乐库”源**不默认内置**（仅通过自定义 profile 由部署者自行填写）。

### 15.4 给后续修复执行者的 10 步核对单（Checklist）

1. [x] 用独立 git worktree 隔离执行：审查整改在 `E:\projects\cloudflare\inkstone-music`（分支 `fix/music`）完成，本批收尾在临时 worktree `inkstone-music-gap`（分支 `feat/music-discovery-gap`）完成并均以干净工作区提交后合入本地 `test`
2. [ ] Phase 0 的 P0 回归测试已补齐且全部通过（`music-store.test.ts`、`music-drive.test.ts`、`music-cover-lifecycle.test.ts`、`music-trash-purge-batch.test.ts` 等），但未回滚到旧基线 `af4480bd528` 单独重放「先复现失败」步骤，故保守不勾
3. [ ] 按 Phase 推进并在本报告逐 ID 勾销附 commit hash：已在 17.2 节完成逐 ID 台账与哈希映射（69 项已闭环、3 项部分闭环），因 UPL-05、ENG-02、FG-17 存在未做完的边界部分，未全量勾销
4. [ ] 旧路由与兼容逻辑：`source` 与旧 `provider` 查询参数兼容共存（`music-playlist-provider-query.test.ts` 通过），曲目查找兼容裸 providerId 与 provider:providerId 复合键，歌词路由已恢复并加 provider/kind 守卫；但未专项核对全部 Sunset/Deprecation 响应头与缓存迁移，保守不勾
5. [ ] SQL 迁移纪律：新增表（music_blocklist、music_playback_session）与列（music_lyric.roma）通过 schema-migrations-6b.ts 新增版本 642 追加注册（b779d9e6b48），未修改历史迁移条目；独立存量数据迁移专项测试未单独跑（相关仓储测试在 D1 上跑通），保守不勾
6. [x] 面向用户文本全部同步中英双语 locale，check-i18n 与英文注释 check-comments 均实跑 EXIT=0（见 17.5）
7. [x] 所有新拆 TS/TSX 文件均控制在 ≤600 行内；check-file-size.mjs 与 check-feature-boundaries.mjs 实跑 EXIT=0（既有 SongRow.tsx 809 行非新拆文件，已在 17.2 ENG-06 注明）
8. [x] 图标按钮与弹窗规范：no-native-dialogs 与 client-raw-controls 静态测试通过；主仓生产构建四视口真实 Chromium 实测首屏可见交互控件 <24×24 数量为 0
9. [x] 原子提交符合 Conventional Commits：subject 中文祈使 ≤25 字，正文逐文件写改动，未夹带临时脚本、dist 产物与 lockfile（lockfile 零改动）
10. [ ] 最终门禁与合并：已合并回本地 test（合并提交 0eec160a602）且未 push/未部署；tsc -b --force（四工程含 tests）、全仓 eslint .（0 告警）、音乐 CSS stylelint 及全部治理脚本均实跑 EXIT=0；本批临时 worktree inkstone-music-gap 已用 git worktree remove 安全清理，但按用户锁定保留 E:\projects\cloudflare\inkstone-music 与 fix/music 分支；全量非音乐单测未跑完（见 17.6），故不整项勾 [x]

---

## 16. 附录：截图证据与问题编号速查对照

| 截图 | 画面关键事实（已逐图核验） | 直接对应问题 ID |
|---|---|---|
| 图 1：云盘 R2 选中 png 行 | 左右双栏并列、左栏“权限”列恒 `—`；右栏同名 MP3 重复出现 3 次并混入多条 `COVER` 与裸哈希 `01m5...png`；选中行批量条只有 `回收站`；右栏铅笔连封面都有；R2 面包屑不可点；顶部搜索框写着“搜索已导入歌曲和云盘文件”；三个文件选择/上传按钮并列 | `RSK-04`、`RSK-05`、`CLD-01`~`CLD-04`、`CLD-06`、`CLD-12` |
| 图 2：云盘 R2 上传状态长条 | 文件列表上方横插“正在上传 爱殇...flac”长条，无进度百分比/进度条/速度，撑开列表位移；长条右侧就是“管理上传”按钮 | `CLD-07`、`CLD-08`（跳转取消闭环起点）、`CLD-09`（进度真实性）、`UPL-01` |
| 图 3：独立上传页 | 左侧上传队列显示空状态；右侧“已上传文件”混排 `22:09 已取消` 与 `22:23 已完成` 以及更早的已完成同名文件（对应图 2 点“管理上传”后被取消的任务与后来重传完成的任务） | `CLD-08`（铁证闭环终点）、`UPL-01`（状态机割裂与混排）、`UPL-04`（中断后只能看到取消记录） |
| 图 4：`LenoMusic` 界面 | 音源多选复选框（含咪咕灰置——代码证实 `migu` 标志为 `"0"` 待移植）；列表有格式/大小/来源列；底部有“无直链 31 / 试听片段 3”探测统计与“重试隐藏”按钮 | `SRC-01`、`SRC-12`（酷我缺失/migu 真相）、`FG-01`、`FG-02`、`FG-03`、`FG-05`、`FG-07` |

---

**报告结束**（文档版本：2026-12-27 · 基于 `test` 分支 `af4480bd528b6da38b1edb24399b1760bf206b40`）。本次审查仅产出本报告，未修改、未新增、未提交任何业务代码、测试、配置或依赖锁文件。

---

## 17. 实施闭环回写（2026-12-28）

> 本节为后续修复与验收的**实施回写**，不修改上方第 1–16 节（含原审查快照与附录）的结论。所有勾选项、测试数字与哈希均来自实际运行记录；未运行或受限的项目明确标注「未运行」或「部分闭环」，不以局部验证冒充全量通过。
> 硬约束执行说明：全程未 `git push`、未部署、未修改 `package-lock.json` 或任何依赖声明、未新增任何依赖。

### 17.1 总体结论与合并记录

- **P0 清零**：2 个 P0（`RSK-01`、`RSK-02`）均已闭环，当前无未闭环 P0。
- **72 项问题台账进度**（第 10 节 48 项 + 第 11 节 `FG` 24 项；原口头与计划中的「67 条」为概数，精确分布为 P0=2、P1=24、P2=37、P3=9，其中 P0–P2 共 63 项）：
  - **已闭环：69 / 72 项**（其中 P0 2/2、P1 24/24、P2 34/37）
  - **部分闭环：3 项** —— UPL-05（P2）、ENG-02（P2）、FG-17（P2）（逐项剩余边界见 17.2，非缺陷隐藏）
- **分支与 worktree 处置**：
  - 早期多源移植与审查整改在独立 worktree 分支 `fix/music`（HEAD `7c35555f043`）完成，已通过合并提交 `3cfc80f6b40`（`feat(music): 合并音乐模块审查整改分支`）合入主仓本地 `test`。
  - 本批收尾（QQ 歌单广场发现 + 静态守卫修净 + 测试收敛 + 手工验收文档）在临时 worktree `E:\projects\cloudflare\inkstone-music-gap`（分支 `feat/music-discovery-gap`）原子提交 5 笔，再以 `--no-ff` 合并提交 **`0eec160a602`**（`merge(music): 合入 QQ 歌单发现与静态守卫收尾`）合入主仓本地 `test`。
  - 合并后 `test`（`0eec160a602`）与功能分支 `feat/music-discovery-gap`（`bb785c8b034`）的**整棵 Git tree 哈希完全一致**：`9046d70675fd2bdbc9b859cffa7c3e94a805325e`（`src`/`tests`/`scripts` 子树哈希亦逐一相等），故在功能分支上运行的类型检查、门禁与测试等价于在合并后 `test` 源码上运行；其中全仓 ESLint、生产构建、最终 CDP E2E 与部分守卫测试又在主仓目录上额外直接复跑确认。
  - 本批临时 worktree 已用 `git worktree remove` 安全移除（删除前先用 `rmdir` 仅移除指向主仓的 `node_modules` Junction 链接，已验证主仓依赖完好），临时分支 `feat/music-discovery-gap` 已用 `git branch -d`（仅允许已合并分支）删除。
  - **用户锁定保留项**：`E:\projects\cloudflare\inkstone-music`（`fix/music`，HEAD `7c35555f04`）与分支 `fix/music` 完整保留，未删除。

### 17.2 关键提交索引与 72 项逐项台账

| 提交哈希 | 说明 |
|---|---|
| `3cfc80f6b40` | 合并 `fix/music`（多音源 QQ/酷狗/B站/Subsonic、Kuwo/咪咕、云盘上传队列与预检、歌词罗马音/微调/导出、跨源回退、命令面板、ENG-08 测试矩阵等约 40+ 原子提交） |
| `ba52acae9ab` | 限定歌词匹配测试仅记录目标上游域名请求，修复 `music-route.test.ts` 基线断言 |
| `f52bf6c7473` | 接入 QQ 歌单广场/分类/详情官方接口，`qq.playlists` 能力位置 true（附 8 用例跨层测试） |
| `b2f05edcd81` | 歌单广场按 `/api/music/providers` 能力位过滤源 Tab，地址与详情透传 `source`（附 4 用例前端测试） |
| `d1d0c47ba57` | 修复音乐模块 6 项静态守卫违规（border 令牌、PiP pagehide 命名监听、R2 表单 await 纪律、Enter IME 守卫、拼音过滤匹配） |
| `07b6576bbc6` | 削减 8 个测试文件的 `as never`（总数降至 ≤65 棘轮内），修正 `music-cover-and-toplist` 歌词候选测试夹具 |
| `bb785c8b034` | 新增 `docs/MUSIC_MANUAL_ACCEPTANCE_2026-12-28.md`（手工验收与性能测量指南） |
| `0eec160a602` | 合并提交：将上述 5 笔合入主仓本地 `test` |

下面各表中「主要提交」给出该条目核心实现与测试对应的提交（部分条目由 G-01~G-20 多批次与本批共同覆盖，列代表性提交，均可用 `git show <hash>` 核对）：

### 10.1 RSK：数据安全与 R2 生命周期（5 项）

| 编号 | 优先级 | 闭环状态 | 主要提交 | 实现与验证证据 / 剩余边界 |
|---|---|---|---|---|
| `RSK-01` | P0 | 已闭环 | `b8b54512458` / `7c35555f043` | 回收站仅关联主音频曲目、去重且返回 removed/skipped 互斥；music-trash-purge-batch.test.ts 通过 |
| `RSK-02` | P0 | 已闭环 | `b8b54512458` | deleteTrack(s) 引用计数纳入 cover_key 与歌单封面；music-store.test.ts / music-drive.test.ts 通过 |
| `RSK-03` | P1 | 已闭环 | `d0e7660cb48` / `b8b54512458` | 恢复封面不复活已删曲目；队列局部移除 removeTracksByIds 替代整队清空 |
| `RSK-04` | P2 | 已闭环 | `71310216bd6` | 新增只读预检 POST /r2/impact 与删除影响摘要文案；music-drive.test.ts 通过 |
| `RSK-05` | P2 | 已闭环 | `d0e7660cb48` | quotaBreakdown 音乐/封面/回收站分桶统计与用量明细展示；主仓 drive 概览已接入 |

### 10.2 SRC：多音源链路（12 项）

| 编号 | 优先级 | 闭环状态 | 主要提交 | 实现与验证证据 / 剩余边界 |
|---|---|---|---|---|
| `SRC-01` | P1 | 已闭环 | `1e8bb7e5542` / `be267eae6b5` | /search 支持 sources 并行聚合、sourceErrors 降级提示与音源胶囊 |
| `SRC-02` | P2 | 已闭环 | `d0271754a08` / `29f41cb9295` | .env.example 补齐 MUSIC_ENABLE_* 说明；网易云/酷我/咪咕/Subsonic 默认开，QQ/酷狗/B站 显式开启 |
| `SRC-03` | P1 | 已闭环 | `5e2bd29c7ed` / `29f41cb9295` | 流与 CSP 白名单扩展至 QQ/酷狗/酷我/B站 及 migu.cn，非网易云播放/下载/转存打通 |
| `SRC-04` | P1 | 已闭环 | `5e2bd29c7ed` / `7d963f46b9b` | 曲目 provider:providerId 复合键寻址，移除路由内网易云硬编码查找，跨源播放 404 修复 |
| `SRC-05` | P1 | 已闭环 | `be267eae6b5` / `d4956cd9cb2` | 专辑/歌手/歌单接口与地址透传 source 参数，保留平台归属 |
| `SRC-06` | P1 | 已闭环 | `be267eae6b5` / `176a3e36ae5` / `7c35555f043` | 通用 Cookie 路由、B站/QQ Cookie 携带、Subsonic 按 mountId 路由与多挂载测试通过 |
| `SRC-07` | P1 | 已闭环 | `be267eae6b5` / `7c35555f043` / `d4956cd9cb2` | music-quality-contract.test.ts 校验请求与实际回退音质一致；透明卡展示真实码率容器 |
| `SRC-08` | P2 | 已闭环 | `176a3e36ae5` / `4b5f80845dc` | gtimg.cn 封面白名单、/media/mount-cover 同源鉴权代理（跨用户 404）、封面单次重试 |
| `SRC-09` | P2 | 已闭环 | `be267eae6b5` / `176a3e36ae5` / `07b6576bbc6` | 能力位移除 proxyStream 改 cookieAuth；B站 lyrics=false 且有真实歌词候选排除测试（已修夹具） |
| `SRC-10` | P2 | 已闭环 | `176a3e36ae5` | music-kugou-lyrics.test.ts 三种歌词夹具隔离与行级回退测试通过 |
| `SRC-11` | P2 | 已闭环 | `b779d9e6b48` / `7c35555f043` | 自定义解析多 profile 回退与测试接口；非 owner 修改返回 403（music-owner-settings-auth 通过） |
| `SRC-12` | P1 | 已闭环 | `29f41cb9295` | Kuwo 官方搜索/MINFO/签名取流/XOR+zlib+GB18030 歌词与 Migu search_all/降级取流；music-kuwo-migu.test.ts 通过 |

### 10.3 CLD：云盘文件管理（12 项）

| 编号 | 优先级 | 闭环状态 | 主要提交 | 实现与验证证据 / 剩余边界 |
|---|---|---|---|---|
| `CLD-01` | P1 | 已闭环 | `03985ddba90` / `e585c959028` | R2 重命名、跨目录移动、目录创建、单文件与批量删除接口及入口齐备 |
| `CLD-02` | P1 | 已闭环 | `03985ddba90` / `e585c959028` | R2 行内播放、下载、移动/重命名/删除操作补齐，去掉误导性铅笔编辑入口 |
| `CLD-03` | P1 | 已闭环 | `e585c959028` / `4b5f80845dc` | 跨页选择清理、全选半选中间态语义、批量结果报告弹窗（CloudBatchDialogs.tsx） |
| `CLD-04` | P2 | 已闭环 | `e585c959028` / `d1d0c47ba57` | 主仓生产构建四视口 E2E 实测 /music/cloud 无横向溢出、移动端嵌套横向滚动消除、无坏图 |
| `CLD-05` | P2 | 已闭环 | `e585c959028` / `71310216bd6` | 回收站分页加载与批量恢复/清除/清空、影响面预检与危险样式区分 |
| `CLD-06` | P2 | 已闭环 | `e585c959028` | R2 服务端 q/sort/order/limit 参数与排序白名单、filterR2Entries 过滤与网格视图支持 |
| `CLD-07` | P1 | 已闭环 | `36a11b3754c` | 云盘上传迁入应用级全局队列 cloud-uploads.ts，路由/切源/切目录不再取消上传 |
| `CLD-08` | P1 | 已闭环 | `36a11b3754c` / `82fe3e91c61` | 点「管理上传」不再杀上传；主仓 E2E 实测上传中跳云盘点管理上传回队列最终「已完成」 |
| `CLD-09` | P1 | 已闭环 | `36a11b3754c` / `7c35555f043` | WebDAV/Alist 走真实 XHR 进度与 AbortSignal；music-webdav-upload-progress.test.ts 通过 |
| `CLD-10` | P1 | 已闭环 | `d4956cd9cb2` / `e585c959028` / `7c35555f043` | webkitGetAsEntry 目录拖拽（深度/数量上限）、WebDAV 目录勾选导入与文件夹上传；music-drop-folder.test.ts 通过 |
| `CLD-11` | P2 | 已闭环 | `e585c959028` | WebDAV 单文件/批量移动（逐项 skipped 原因）、Alist move/rename、转存目录与 409 冲突改名策略 |
| `CLD-12` | P2 | 已闭环 | `36a11b3754c` / `e236c62fe36` / `d224165100b` / `b319f55ec46` / `26111db8fce` / `d4956cd9cb2` | 侧栏与导航上传入口、清除按钮 24px 触控热区、快捷键说明；E2E 四视口 <24×24 控件为 0 |

### 10.4 UPL：上传中心与队列（6 项）

| 编号 | 优先级 | 闭环状态 | 主要提交 | 实现与验证证据 / 剩余边界 |
|---|---|---|---|---|
| `UPL-01` | P1 | 已闭环 | `36a11b3754c` / `82fe3e91c61` | 统一全局上传队列与 UploadsPage 队列摘要、批量清理、CloudUploadPanel 徽标与速度 |
| `UPL-02` | P2 | 已闭环 | `4438fdb1499` / `82fe3e91c61` / `46ae3c964cc` | 并发上限 2 工作池、暂停/继续/批量重试/批量清理、总进度/速度/ETA |
| `UPL-03` | P2 | 已闭环 | `36a11b3754c` / `6019d10743a` | 去重键含路径与 mtime、元数据并发解析且全部上传等待解析完成、魔数容器识别更正 |
| `UPL-04` | P1 | 已闭环 | `36a11b3754c` / `d4956cd9cb2` / `7c35555f043` | 两阶段目录索引提交防漏文件；music-resume-upload.test.ts 验证队列重建后凭 resumeUploadId 只补传剩余分片（刷新后重选同一文件即可续传） |
| `UPL-05` | P2 | 部分闭环 | `6019d10743a` / `d4956cd9cb2` / `36a11b3754c` | 已落地：魔数真实格式识别、艺人分隔拆分与专辑艺人保留、扩展名更正提示、并发解析；未做：标签解析仍在浏览器线程（未迁 Web Worker），部分队列项仍暂存内嵌封面 Blob |
| `UPL-06` | P2 | 已闭环 | `e585c959028` / `82fe3e91c61` / `2cab412253f` | upload-preflight.ts planBatchUpload 配额/冲突预检、目标目录与重名策略、413/errorCode 本地化文案；music-upload-preflight.test.ts 通过 |

### 10.5 LOG：列表/交互逻辑与元数据（5 项）

| 编号 | 优先级 | 闭环状态 | 主要提交 | 实现与验证证据 / 剩余边界 |
|---|---|---|---|---|
| `LOG-01` | P2 | 已闭环 | `4b5f80845dc` / `d4956cd9cb2` | 在线曲目独立来源标识与来源链接，不再误标 R2；列表 format 列显示真实编码 |
| `LOG-02` | P2 | 已闭环 | `4b5f80845dc` | 「从这里播放」以当前可见列表生成独立播放队列；转存菜单按来源能力限制 |
| `LOG-03` | P2 | 已闭环 | `be267eae6b5` | 搜索类型、页码与音源写入 URL，详情返回保持原位置并对不支持类型降级 |
| `LOG-04` | P2 | 已闭环 | `4b5f80845dc` | trackInputOf / 入库保留 size 等文件元数据 |
| `LOG-05` | P3 | 已闭环 | `6019d10743a` / `10ec8a695bb` | 上传按文件魔数识别容器并提示格式更正；命名示例移除硬编码中文过 i18n 门禁 |

### 10.6 ENG：工程质量、安全与测试（8 项）

| 编号 | 优先级 | 闭环状态 | 主要提交 | 实现与验证证据 / 剩余边界 |
|---|---|---|---|---|
| `ENG-01` | P2 | 已闭环 | `b779d9e6b48` / `29f41cb9295` | http.ts 外部 signal 透传、流 cancel/end 清理定时器、readBoundedBytes 流式限长、超时至响应体读完；music-provider-http-cleanup.test.ts 通过 |
| `ENG-02` | P2 | 部分闭环 | `d4956cd9cb2` / `4b5f80845dc` | 已落地：SongRow memo 化、VirtualQueue 队列虚拟滚动与列表分页切片；未做：SongRow 仍订阅播放器 store、SongList 未做全量窗口化虚拟滚动重构 |
| `ENG-03` | P3 | 已闭环 | `6019d10743a` / `d4956cd9cb2` | HEAD 探测 1.5s 超时且可中止；source-resolve.ts 与 player store 流探测缓存（music-player-store.test.ts 断言） |
| `ENG-04` | P2 | 已闭环 | `b779d9e6b48` / `7d963f46b9b` / `176a3e36ae5` | 跨源重定向剥离 Cookie/Authorization、SSRF 拦截链路本地元数据地址、Subsonic 同源封面代理；music-provider-stream-security.test.ts 通过 |
| `ENG-05` | P1 | 已闭环 | `be267eae6b5` / `7d963f46b9b` | cachedGuarded 缓存键纳入会话/用户与 QQ/酷狗/B站 Cookie 版本隔离；music-discovery-cache-isolation.test.ts 通过 |
| `ENG-06` | P2 | 已闭环 | `36a11b3754c` / `e585c959028` / `82fe3e91c61` | 删除旧两套局部上传器实现（cloud-drive-transfers.ts 仅留分批工具），抽取 CloudDriveParts/UploadsPageParts；文件规模门禁通过（全部 <1200 硬上限，SongRow.tsx 809 行略超 800 软预算已记录） |
| `ENG-07` | P3 | 已闭环 | `c242a3cf6fa` / `10ec8a695bb` / `d4956cd9cb2` | 模型注释与并发文案修正、孤儿 locale 键清理；check-comments.mjs（48432 注释/8943 文件）通过 |
| `ENG-08` | P1 | 已闭环 | `7c35555f043` / `ba52acae9ab` / `07b6576bbc6` / `f52bf6c7473` | 跨层测试矩阵扩展；本次新增 QQ 歌单 Hono+D1 集成测试与前端切源测试，修复坏测试夹具与网易云请求记录断言 |

### 11. FG：对标主流功能补齐（24 项）

| 编号 | 优先级 | 闭环状态 | 主要提交 | 实现与验证证据 / 剩余边界 |
|---|---|---|---|---|
| `FG-01` | P1 | 已闭环 | `1e8bb7e5542` | 多源勾选并行搜索与单源失败重试提示已上线 |
| `FG-02` | P1 | 已闭环 | `d4956cd9cb2` / `7c35555f043` | 格式/来源/试听列、「仅看可完整播放」开关、preview.ts 字节率试听估算与测试 |
| `FG-03` | P1 | 已闭环 | `29f41cb9295` | Kuwo 官方音源适配并默认开启（MUSIC_ENABLE_KUWO !== "0"） |
| `FG-04` | P2 | 已闭环 | `29f41cb9295` | Migu 独立自研 search_all 与降级取流适配（MUSIC_ENABLE_MIGU !== "0"） |
| `FG-05` | P1 | 已闭环 | `b779d9e6b48` / `d4956cd9cb2` | track-match.ts 版本冲突/打分阈值与跨源 fallback 队列替换；跨层测试通过 |
| `FG-06` | P1 | 已闭环 | `d4956cd9cb2` / `7c35555f043` / `d1d0c47ba57` | QQ 链接解析、跨源匹配两阶段核对与失败手动指定源；导入输入框 Enter 已加 IME 组合态守卫 |
| `FG-07` | P2 | 已闭环 | `d4956cd9cb2` / `b779d9e6b48` | LRC/YRC/TXT 双语导出与 fflate 音频+封面+歌词 ZIP 同包下载；导出测试通过 |
| `FG-08` | P2 | 已闭环 | `d4956cd9cb2` / `d1d0c47ba57` | Document Picture-in-Picture 悬浮歌词与非 Canvas 降级说明；pagehide 命名监听过原生弹窗守卫 |
| `FG-09` | P2 | 已闭环 | `b779d9e6b48` / `c646afbe0e2` / `cb5d4501d27` | romalrc 罗马音与简繁转换、迁移 642 roma 列、±0.1s 微调与本地化文案 |
| `FG-10` | P2 | 已闭环 | `9e5bd5a33da` / `3b35987246a` | 播客清晰人声等 EQ 预设与 setSinkId 音频输出设备选择 |
| `FG-11` | P2 | 已闭环 | `f085fdd8a1b` / `c417e72fc7b` / `b779d9e6b48` | D1 music_blocklist 表、日推/FM 过滤与自动跳过、设置页清空屏蔽面板 |
| `FG-12` | P2 | 已闭环 | `d4956cd9cb2` | 月度/24 小时分布/topArtists 报告与 Canvas 海报绘制及失败兜底 |
| `FG-13` | P2 | 已闭环 | `b779d9e6b48` / `d4956cd9cb2` | music_playback_session 乐观锁原子版本仓储、轮询会话同步与冲突提示横幅 |
| `FG-14` | P3 | 已闭环 | `633de0c45be` / `0c826fe70fe` / `3a13f6070a5` | RemotePlaybackButton 远程播放设备选择、投屏连接状态与取消防重触发 |
| `FG-15` | P2 | 已闭环 | `d95a88f1d76` / `614dc604f95` / `be267eae6b5` / `d1d0c47ba57` | 本地拼音首字母/全拼筛选（含 pinyinKeysOf 过拼音守卫）、Web Speech 语音输入、后端 lyric 歌词正文搜索类型已接入 |
| `FG-16` | P2 | 已闭环 | `b779d9e6b48` / `d4956cd9cb2` | 按报告「首期范围」完成声明式多解析 profile 卡片编辑/测试解析/非 owner 403；洛雪 JS 伴生外部沙箱按报告 11.4 第 5 条明确不在 Worker 内执行 |
| `FG-17` | P2 | 部分闭环 | `176a3e36ae5` / `f52bf6c7473` / `b2f05edcd81` | 本次新增 QQ 歌单分类/广场/详情并把 qq.playlists 置 true，前端按能力位动态展示音源 Tab；QQ 榜单与切源已上线。未开启项有意不虚标：Kuwo 歌单因官网反爬实测 illegal 保持 false，各非网易源 albums/artists 仍 false（符合报告「未实现前只展示已支持源」边界） |
| `FG-18` | P2 | 已闭环 | `9a07acd8772` / `d4956cd9cb2` / `b779d9e6b48` | 下载命名模板实时示例与音频+歌词+封面 ZIP 同包下载 |
| `FG-19` | P3 | 已闭环 | `82fe3e91c61` / `d4956cd9cb2` | buildFolderRescanPreview 输出新增/修改/未变数量差异预览，确认后再提交索引 |
| `FG-20` | P3 | 已闭环 | `d4956cd9cb2` | MusicToolboxDialog 工具箱抽屉收纳均衡器/音效/偏移等入口，附测试 |
| `FG-21` | P2 | 已闭环 | `b5ec0fe7527` / `d4956cd9cb2` | 音质角标透明详情卡：展示实际命中容器、码率、增益与不可用原因 |
| `FG-22` | P3 | 已闭环 | `667afe2827d` / `9824d344224` | ReplayGain/R128 响度解析与 runtime.ts 播放增益补偿（本地与非网易曲目） |
| `FG-23` | P3 | 已闭环 | `1354f0c27ce` / `016395c890c` / `d4956cd9cb2` | PrivacyPanel 集中解绑全部平台 Cookie、清理歌词偏移与离线缓存、清理本机记录 |
| `FG-24` | P3 | 已闭环 | `d4956cd9cb2` / `f590e0a3506` | MusicCommandPalette 全局命令面板与快捷键说明弹窗 |

### 17.3 本批重点补全：FG-17 非网易云发现能力与 Kuwo 音源口径

1. **Kuwo 歌单/榜单发现接口实测不可用（有意不开启 `playlists`）**：
   - 本机实测 `www.kuwo.cn` 首页不下发 `kw_token` Cookie；带静态 `kw_token`/`csrf`（`inkstone`/`hideme`）请求 `/api/www/classify/playlistTag`、`/playlist/getPlayListByCategory`、`/bang/bangmenu` 均返回 `{"success":false,"message":"The request is illegal!"}`；`wapi.kuwo.cn` 对应 playlist/bang 路径返回 404。
   - 仅歌曲信息接口 `wapi.kuwo.cn/api/www/music/musicInfo?mid=...` 稳定可用（对应现有搜索/播放链）。因此 `kuwo`/`migu`/`kugou` 的 `playlists/albums/artists` 能力位全部保持 `false`，不虚标。
2. **QQ 官方歌单发现三接口实测 HTTP 200 / code=0（实装）**：
   - 分类：`GET https://c.y.qq.com/splcloud/fcgi-bin/fcg_get_diss_tag_conf.fcg`（去重并跳过聚合货架 `10000000`「全部」，中文分组「热门」以 Unicode 转义常量满足 i18n 门禁）。
   - 广场：`GET https://c.y.qq.com/splcloud/fcgi-bin/fcg_get_diss_by_tag.fcg`（`categoryId`、`sortId` hot=3/new=2、`sin`/`ein` 分页；上游 `code !== 0` 抛 502 `upstream_error` 防止错误结果被缓存）。
   - 详情：`POST https://u.y.qq.com/cgi-bin/musicu.fcg`（`music.srfDissInfo.DissInfo.CgiGetDiss`，解析新版 `songlist` 的 `mid`/`name`/`singer`/`album`/`file.media_mid` 与 `pay` 字段映射为曲目）。
   - **2026-12-28 本机实时联测**（匿名、不带 Cookie 仅 Referer/Origin 头）：分类接口 `HTTP 200, code=0`，返回 64 个分类（国语、英语、韩语…）；国语广场 `categoryId=165` 返回 `HTTP 200, code=0, sum=5611`；取首条歌单 `dissid=7099581376`（《国民闺女：关晓彤参演影视作品集》）调详情返回 `req_1.code=0`、`songnum=49`、返回 5 首曲目且含有效 `mid`（如 `0006yEul4duvMa`《消失》），与本实现字段映射完全吻合。
3. **能力位诚实透出与路由寻址**：
   - `/api/music/providers` 仅返回 `enabled && capabilities.playlists` 的源给歌单广场「歌单音源」Tab（仅网易云可用时自动隐藏 Tab 条；默认配置 `MUSIC_ENABLE_QQ` 未开启即只显示网易云，开启后同时显示网易云与 QQ）。
   - 歌单广场地址支持可选 `source` 查询参数；详情页优先按 `source` 选源，修复 QQ 纯数字歌单 ID 被 `/^\d+$/` 误判为网易云 ID 的缺陷；`/music/playlist/:id?source=qq` 支持深链直达与刷新保持。

### 17.4 静态守卫与既有测试缺陷修复明细

- **`token-definitions`**：`CloudBatchDialogs.tsx` 将不存在的 `var(--border)` 改为设计令牌 `var(--border-subtle)`。
- **`no-native-dialogs`**：`player/pip.ts` 的 `pagehide` 改为带英文说明注释的命名监听器。
- **`client-save-await-discipline`**：`CloudDriveR2Dialogs.tsx` 文本提交改 async/await 且仅在结果非 `false` 时关闭、防重复提交；同步放宽 `CloudDriveR2Pane.tsx` 回调类型。
- **`test-env-bindings`**：8 个测试文件的 `as never` 改为精确目标类型，使 `tests/` 下 `as never` 计数回到棘轮上限（≤65）以内。
- **`client-ime-guard`**：`PlaylistImportDialog.tsx` 手动搜索框 Enter 处理补 `!isImeComposing(event)`。
- **`pinyin-search-coverage`**：`LocalMusicPage.tsx` 保留 `pinyinKeysOf` 拼音兜底，过滤提取局部小写变量消除原始子串正则误报。
- **既有坏测试修复（未改产品规则）**：`tests/music-cover-and-toplist.test.ts` 的「歌词候选不调用 B站」用例原先用 `provider: netease` 建曲，撞上车库歌词匹配路由「仅限本地曲目」前置 409 而未进入候选源逻辑；改用本地 `provider: upload` 曲目与兼容多源空列表 mock 后，断言真实走到候选排除并验证通过（该文件与 `music-route.test.ts` 同跑 32/32 通过）。

### 17.5 实际运行验证记录

| 验证项 | 执行方式与位置 | 实际结果 |
|---|---|---|
| 强制类型检查（含 tests） | 功能分支（树哈希 `9046d70675f…` 与合并后 `test` 完全相同）：`node --max-old-space-size=8092 node_modules/typescript/bin/tsc -b tsconfig.client.json tsconfig.worker.json tsconfig.tests.json tsconfig.node.json --force` | **EXIT=0**（四工程全量 --force 通过，约 13 分钟） |
| 全仓 ESLint（`eslint .`） | **合并后主仓 `test` 直接运行** `node node_modules/eslint/bin/eslint.js .` | **EXIT=0**，输出日志 **0 字节（0 错误 0 告警）** |
| 治理脚本门禁 | `check-i18n.mjs`、`check-comments.mjs`（48432 注释/8943 文件）、`check-file-size.mjs`（全部 <1200 硬上限，18 个文件超 800 软预算）、`check-hooks.mjs`、`check-a11y.mjs`、`check-chat-cycles.mjs`、`check-feature-boundaries.mjs`、`check-database-studio-english.mjs`、`check-xget-platforms.mjs`、`check-xget-upstream-drift.mjs`（未设环境变量按设计 skipped） | 全部 **EXIT=0**；变更的 24 个 ts/tsx 文件 ESLint EXIT=0，音乐 CSS stylelint EXIT=0 |
| 生产构建 | **合并后主仓 `test` 直接运行**：客户端 Vite 构建 + `vite.blog-runtime.config.ts` + `vite.blog-music.config.ts` | 全部 **EXIT=0**（`✓ built in 13.12s` 等，多段均 built），产物 `dist/client/index.html` 生成，未提交 Git |
| 音乐测试回归 | `tests/music-*` 全量 + `client-raw-controls.test.ts` 共 **138 个文件** | 分批合计 **138/138 文件通过**：首批 137/138 文件（966/967 用例，含 `client-raw-controls` 绿），唯一失败的 `music-cover-and-toplist.test.ts` 修夹具后与 `music-route.test.ts` 复跑 **32/32 通过**（如实说明：未在修夹具后再做 138 文件一次性连跑，但代码树哈希未再变化） |
| 静态守卫 AST 测试 | 13 个静态守卫测试文件在同一代码树上分批运行（首轮 5 个失败全为音乐违规，修复后对应重跑）：其中 `token-definitions` + `client-save-await-discipline` + `test-env-bindings` 与 3 个 i18n 测试在**合并后主仓**再跑 **6 文件 26 用例全过**（EXIT=0）；`no-native-dialogs`/`client-ime-guard`/`pinyin-search-coverage` 复跑 **3 文件 17 用例全过** | 13 个文件中 8 个首轮即过、5 个修复后重跑全过（同树哈希；未在修最后两项后再跑 13 文件一次性连跑） |
| 定向跨层测试批次 | 新测试 + 相关跨层测试 + 部分守卫（15 文件） | **15 文件 68 用例全过**（EXIT=0） |
| 真实浏览器 E2E（替代 Playwright） | **合并后主仓生产构建 `dist/client`**，Node 22 全局 WebSocket 直连本机已缓存 Chromium（`chromium-1223`，CDP 协议）+ 本地契约一致 mock HTTP 服务器 | 全部通过，`scriptError=null`、`consoleErrors=[]`：① 四视口 `1440×900`/`1280×800`/`768×1024`/`390×844` 下歌单页与云盘页均真实渲染、overflowX 全 false、坏图（`naturalWidth===0`）全 0（歌单页 12 张封面全部加载）、首屏可见控件 <24×24 全 0；② `FG-17` 流程点击「QQ 音乐」Tab → QQ 广场歌单出现且网易歌单隐藏 → 点卡片跳转 `/music/playlist/7707261100?source=qq`，详情标题与曲目 `DouDou` 均渲染；③ 慢网（150ms / 450 KB/s）2.9MB WAV 上传中 SPA 跳 `/music/cloud` 再点「管理上传」回 `/music/uploads`，服务端字节时间线 40 个采样递增，收到 `/complete`（completed=1），UI 显示「已完成」 |
| QQ 上游真实接口连通性 | 本机 `fetch` 直连 `c.y.qq.com`/`u.y.qq.com` 三个接口 | 分类、广场、详情全部 `HTTP 200` 且上游业务码为 0（明细见 17.3） |

> **E2E 方案说明**：仓库未安装 Playwright npm 包（`npm run test:e2e` 实为 HTTP 冒烟脚本），且用户明令禁止新增依赖与改 lockfile，故按报告 14.1 的验收目标改用零依赖 CDP 直接驱动本机缓存的真实 Chromium（非 jsdom 模拟），覆盖四视口渲染与真实点击/路由/文件输入/网络节流。E2E 结果 JSON 与脚本留存于本机临时目录（未入库），生产构建产物 `dist/` 已被 `.gitignore` 忽略。

### 17.6 明确未运行 / 受限项（未验证不写成通过）

1. **全仓非音乐单元测试全集（约 2907 个测试文件）未全量跑完**：仓库大量测试为全源码 TypeScript AST 静态扫描（如 `client-ime-guard` 单文件实测约 124s）。本批已对音乐相关 138 文件、关键静态守卫文件及非音乐测试子集做了实际运行，但未完成全仓一次性全量 `vitest run`。`src/shared` + `src/client/lib` 非 AST 测试批次实测记录：针对 `src/shared` 与 `src/client/lib` 下 481 个非 AST 测试文件发起的批次中，主动停止前已有 **342 个测试文件、5678 条用例通过，0 条失败**（日志中未出现最终汇总行，剩余文件未跑到完成即因时间预算终止，不计入通过）。
2. **14.2 线上/预发性能 SLO 压测未运行**：首音延迟 P95、搜索接口 P95、Worker CPU/内存预算与前端 LCP 未在真实部署环境压测。可复现测量步骤已写入 `docs/MUSIC_MANUAL_ACCEPTANCE_2026-12-28.md` 第 6 节。
3. **真实 Cloudflare Worker 部署环境联调未运行**：未使用真实会员网易云/QQ Cookie 在部署的 Worker 环境拉流，未连接真实线上 R2 桶与 D1 实例做端到端演练。QQ 官方发现接口已在本机直接实测连通（17.3），页面 E2E 使用契约一致的本地 mock 响应。
4. **真实有声播放、跨设备同步、拖文件夹与读屏实测未自动化**：跨设备会话冲突、PiP 真窗口行为、浏览器拖文件夹递归（`webkitGetAsEntry` 多批读取逻辑有单测但无真机拖拽）、Web Remote Playback 投屏与读屏器实测需人工按 `docs/MUSIC_MANUAL_ACCEPTANCE_2026-12-28.md` 执行。
5. **有意不做或外部边界项**：
   - Kuwo/Kugou/Migu 歌单广场与专辑/歌手发现未开启（上游反爬或未实现接口，能力位保持 false，符合 `FG-17`「只展示已支持源」验收边界）。
   - 洛雪（LX）外部 JS 沙箱伴生服务按报告 11.4 第 5 条不内建进 Cloudflare Worker（Worker 内绝不 `eval`），声明式 profile 卡片管理已实装。
   - `UPL-05`（Web Worker 内解析元数据与封面 Blob 驻留优化）与 `ENG-02`（列表全量虚拟滚动与 store 订阅收敛）保留为后续可选优化项。
6. **未推送、未部署**：所有提交与合并均在本地 `test`（合并提交 `0eec160a602` 与随后的报告回写文档提交），未执行 `git push` 与任何 Cloudflare 部署命令。
