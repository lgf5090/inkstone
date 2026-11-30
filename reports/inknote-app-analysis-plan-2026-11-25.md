# Inknote App 分析与整改计划报告

- 日期：2026-11-29
- 版本：v3（全面 UI 复审：布局、响应式、样式、交互、可访问性）
- 范围：独立手写笔记应用 Inknote，包括 `src/client/features/inknote`、`src/client/lib/inknote`、`src/shared/inknote`、`src/worker/inknote`、`src/worker/routes/inknote*.ts` 与对应测试。Markdown Notes、Inkpad 仅在与共享基础设施有关时提及。
- 结论口径：代码证据、自动化测试、真实浏览器实测、静态推断分开标注；不把“测试通过”等同于“功能完整”。
- 附件核验：本版逐条复核了 [Inknote 手写笔记模块深度分析与改进计划报告](file:///C:/Users/lgf50/.qoder-cn/tmp/E--projects-cloudflare-inkstone/attachments/cec0d8c0-5653-4606-ac84-343e5bc57212/f3e80290-b97d-4e8d-b3d0-f5bfc3dc847f.txt) 中的 D-1～D-22、P-1～P-13、S-1～S-9、G-1～G-15；附件未运行命令，新增结论均由本会话重新读取当前源码核实。

## 0. 审计基线与工作树变化

UI 复审采样基线为分支 `test`、HEAD `70cd5b5`（2026-11-29）。v2 的 HEAD 是 `697f423d`；两者之间 Inknote 生产代码、样式和测试**没有任何差异**，因此 v2 的逻辑/安全结论继续有效。复审结束时主仓已被另一个会话切到 `fix/rss-ui-remediation`、HEAD `7d362f33`，并存在未解决的合并冲突；Inknote 范围相对 `70cd5b5` 和当前 HEAD 均无差异，并发冲突不是本次审查产生，也未触碰。

- 当前主仓 Inknote 范围无未提交差异；真实预览在临时 detached worktree `E:\projects\cloudflare\inkstone-ui-audit` 启动，源码与主仓 `70cd5b5` 完全一致。
- 主仓 `node_modules` 被系统锁定，`npm ci` 报 `EPERM`；未删除或覆盖主仓依赖，临时 worktree 按锁文件完成安装。
- UI 复审使用两路只读静态审查 + 内置浏览器可访问结构检查。内置浏览器面板未打开，`activate()` 返回 `NATIVE_BROWSER_VIEWPORT_UNAVAILABLE`，因此像素级截图、真实窄视口几何和指针交互未验证；没有用脚本点击绕过该限制。
- 当前 HEAD 的 Inknote 定向测试 **33 files / 241 tests 全绿**，a11y 静态门禁通过（21 labelled icons、18 progress bars）；这些测试未覆盖本节新增 UI 缺陷。

## 1. 执行摘要

### 1.1 总体判断

**Inknote 已经具备可用的个人自托管 MVP 核心闭环，但不能判定为“完整生产可用”。**

核心能力不是空壳：新建笔记、手写、压感/掌拒、多页、套索、文字、图片裁剪、附件、录音、模板、图层、自动保存、离线草稿、409 冲突另存、快照、PDF/图片导入和多种导出均有真实生产接线。

但存在 **8 个 P0 级数据完整性/安全问题**，其中“撤销/重做只改本地画布、不落服务端”已通过真实浏览器复现；附件报告新增的“自动快照挤掉手动快照”也已由当前源码确认。离线草稿静默丢失/停止重试同样真实，但有内存草稿和 online 重放兜底，定级为 P1。现有 33 个 Inknote 测试文件、241 项测试全绿，却没有覆盖这些通道，说明当前测试集偏重算法和 API 单点，缺少“UI → store → API → D1 → 刷新”的端到端持久化断言。

### 1.2 三条主结论

1. **功能缺口**：相对 Goodnotes、Notability、OneNote、Apple Notes，最关键的差距是手写识别/搜索、完整离线库、PDF 原文文本层与页面组织、完整页面模板、录音全事件回放、跨设备冲突体验和协作。
2. **正确性/性能/安全**：租户隔离和正常上传防线较好；主要风险集中在备份/快照恢复非原子、恢复绕过上传校验与破坏往返数据、自动快照挤掉手动快照、配额与结构操作竞态、撤销不落库、跨标签刷新丢笔画、异步图片编辑串页、冷缓存导出漏图、离线草稿停止重试。
3. **agents.md 合规**：分层、认证、语义控件、i18n、无原生弹窗等整体合规；但静默失败、忽略保存失败、死代码、少量硬编码圆角、画布键盘等价路径、Modal 焦点管理和 store 单一职责方面存在可证实违规。
4. **UI 复审**：确认调色板被滚动容器裁切、左侧工具栏不能滚动、专注模式无退出、窄屏选择浮条裁切、安全区缺失、录音关闭竞态、保存/冲突/危险操作反馈不完整等问题；像素级窄视口验证仍待 Browser 面板打开。

## 2. 已实现功能与完整性

| 能力 | 判定 | 当前边界与证据 |
|---|---|---|
| 手写引擎 | 已接线 | 圆珠笔、钢笔、荧光笔、两种橡皮、套索、文字、四形状；压感、掌拒、多指手势、缩放/平移。类型支持 5 种笔触线型，但工具栏只提供颜色/宽度，线型无稳定选择入口。形状选择需先点“当前颜色”再展开，入口间接。证据见 [types.ts:16](file:///E:/projects/cloudflare/inkstone/src/shared/inknote/types.ts#L16)、[InkToolbar.tsx:181](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/components/InkToolbar.tsx#L181)、[inknote-engine.ts:917](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/engine/inknote-engine.ts#L917)。 |
| 资料库/笔记本/标签 | 已接线 | 项目→笔记本→笔记、最近、六色标签、置顶、批量操作、回收站、每批 100 条。标签是颜色标签，不是文本标签。 |
| 多页/缩略图/图层 | 已接线 | 增删、复制、移动、前后页预览、百页缩略图虚拟化、图层显隐。 |
| 图片/附件 | 已接线 | 图片插入、替换、裁剪、选区导出、附件上传与预览；异步替换/裁剪存在串页风险。 |
| 录音/波形 | 部分实现 | 录音、上传、波形、回放已接线；时间线只记录笔画增删和翻页，不记录文字、图片、同 ID 笔画的移动/缩放。见 [timeline.ts:18](file:///E:/projects/cloudflare/inkstone/src/client/lib/inknote/timeline.ts#L18)。 |
| 模板 | 部分实现 | 7 个内置模板和用户模板可用；“保存当前页”只保存背景与文字，漏笔迹、图片、图层。见 [TemplateCenter.tsx:51](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/panels/TemplateCenter.tsx#L51)。 |
| PDF | 部分实现 | 导入逐页栅格化为 JPEG 背景，最多 60 页；导出也是栅格页。原文文本、链接、书签丢失，无页面旋转/拖排。 |
| 导入/导出 | 部分实现 | PNG、PDF、长图、`.note`、`.notebook`、TXT、MD、RTF 已实现；`.note/.notebook` 不含录音和附件，导出可能静默缺页/缺图。 |
| 搜索/大纲 | 部分实现 | 搜索仅索引标题和 `texts` 打字文本，不搜笔迹、PDF 背景或附件；大纲按字号猜两级标题。见 [search.ts:95](file:///E:/projects/cloudflare/inkstone/src/worker/inknote/search.ts#L95)。 |
| AI/TTS | 部分实现 | 真接线，但只读取打字文本，不理解笔迹和 PDF 背景。 |
| 自动保存/冲突 | 已接线但有缺陷 | 1.2 秒保存、页级 CAS/409、另存新页、跨标签广播；撤销/重做和跨标签刷新有数据丢失缺陷。 |
| 离线 | 部分实现 | 仅失败保存后的 localStorage 页草稿和重连重放；PWA 的 `/api/` 为 network-only，不能离线冷启动资料库。见 [pwa.config.ts:283](file:///E:/projects/cloudflare/inkstone/pwa.config.ts#L283)。 |
| 分享/协作 | 缺失 | 只有选区文件通过系统分享/下载，没有邀请、查看/编辑权限、评论或实时协同。见 [share.ts:11](file:///E:/projects/cloudflare/inkstone/src/client/lib/inknote/share.ts#L11)。 |
| 无障碍/外设 | 部分实现 | 语义按钮、ARIA、快捷键、波形方向键已有；画布不可聚焦，文字插入依赖指针，缺 tilt/hover/笔身按键、合并/预测事件。 |
| 书写辅助/扫描增强 | 缺失 | 无尺子、量角器、放大书写窗口、书法笔；扫描只缩放，不做边缘检测、透视校正、去阴影。 |
| 录音转写 | 缺失 | 有录音和笔迹回放，无语音转写、关键词定位。 |
| 加密/学习功能 | 缺失 | Inknote 无笔记加密/锁定、公式识别、闪卡/学习模式；这些是可选的学生/隐私场景，不等同于核心手写闭环。 |

## 3. 主流竞品功能缺口与优先级

竞品基线来自当前官方页面，详见文末 Sources。这里区分“已有但体验待改”“部分实现”“完全缺失”“不建议做”。

| 优先级 | 功能 | 判定 | 建议与验收标准 |
|---|---|---|---|
| P0 | 手写识别/搜索 | 完全缺失 | Goodnotes 明确支持手写搜索，Notability 支持手写搜索/转文字，Apple Notes 支持手写与扫描件搜索。建议先做用户触发的本地识别，识别文本与原始笔迹并存，不上传笔迹图片。验收：100 段中英手写样本字符准确率≥90%，搜索召回≥95%，结果可定位到页并允许纠正。 |
| P0 | 完整离线库 | 完全缺失 | OneNote 可离线页面和附件。建议 IndexedDB 保存已同步笔记、页面、资产和 outbox。验收：飞行模式冷启动可打开任意已同步笔记及图片/音频，可建页编辑，重连后恰好同步一次且零丢失。 |
| P0 | 核心可靠性 | 已有但不可靠 | 先修本报告 P0，再扩展功能。验收：撤销/重做、切页、跨标签、导出、恢复均有持久化级测试。 |
| P0 | 键盘/屏幕阅读器等价路径 | 部分实现 | 验收：NVDA/VoiceOver 可建笔记、切页、选工具、增改文字；核心流程纯键盘完成，焦点可见且归还。 |
| P1 | PDF 原文文本层/页面管理 | 部分实现 | 当前是栅格背景。建议保留原 PDF 资产和页码映射，先补旋转、拖排、删除、原文选择/链接，再决定导出是否保留文本层。验收：60 页 PDF 可完整组织，链接可点，标注导出不丢页。 |
| P1 | 完整页面模板 | 部分实现 | 模板 schema 扩展为完整页面内容，应用时重建元素 ID。验收：笔迹、图片、图层、背景一致，不污染原页面。 |
| P1 | 录音同步 | 部分实现 | 时间线加入文字、图片、选区移动/缩放；拖动和倍速同步音频与页面。验收：10 分钟回放漂移＜300ms。 |
| P1 | 跨设备同步/版本 | 部分实现 | 当前有账号同步和页级冲突，但无焦点刷新、远端变更提醒、页级版本差异。验收：两设备编辑不同页均保留，同页冲突可选本地/远端，显示最后同步时间。 |
| P1 | 协作分享 | 完全缺失 | 建议先做可撤销的只读分享，再做编辑协作；不要在当前 CAS/lease 模型未稳定前直接上实时协同。验收：查看/编辑权限、撤销立即生效、冲突可恢复。 |
| P1 | 书写辅助与扫描增强 | 完全缺失 | 尺子/量角器、放大书写窗口、书法笔；扫描边缘检测、透视校正、去阴影。验收：弯曲纸面拍照可校正为正向页面，放大书写不改变落笔坐标。 |
| P1 | 录音转写 | 完全缺失 | 在时间线稳定后增加转写文本与关键词时间点。验收：录音内容可搜索，点击关键词跳转到对应音频时间。 |
| P2 | 贴纸/素材/形状填充 | 完全缺失 | 需要新的元素类型和资产引用策略；当前形状只有描边。验收：贴纸可插入、移动、缩放、旋转、置层、删除、收藏、导出保留，形状可填充。 |
| P2 | 选中内容自由变换 | 部分实现 | 当前套索主要移动/缩放，旋转只覆盖图片，混合选择无统一旋转/改色/改线宽。验收：文字、笔画、图片混合选择可统一变换。 |
| P2 | 笔记链接/反向链接 | 完全缺失 | 先做轻量链接，不做重型图谱。验收：网页/笔记/页内链接、反向链接、目标删除失效提示。 |
| P2 | 显式大纲与 Pencil 进阶 | 部分实现 | 显式标题级别、大纲重排；支持 tilt/hover/浏览器暴露的笔身按键、合并/预测事件。 |
| P2 | 加密/学习功能 | 完全缺失 | 笔记加密/锁定、公式识别、闪卡/学习模式；建议只在目标用户确认后投入，不作为核心闭环阻塞项。 |
| 暂缓 | 整本无限画布 | 不建议现在做 | 当前坐标、历史、PDF、打印都围绕分页。若未来做，应作为独立文档类型，不污染现有分页模型。 |

## 4. 缺陷与风险登记

严重度定义：P0=可造成数据丢失、隐私/安全边界破坏或整库不可用；P1=高频功能错误、资源失控或明显性能问题；P2=边界语义、加固或体验问题。

### 4.1 P0：必须优先修复

| ID | 问题与证据 | 影响 | 最小修复与验收 |
|---|---|---|---|
| P0-01 | **撤销/重做不落库。** [store.ts:357](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/store.ts#L357) 直接替换页面内容后调用 `savePage()`，但没有先把页面标脏；[store.ts:191](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/store.ts#L191) 在 `dirtyPages` 为空时直接返回成功。真实浏览器中画布哈希随撤销/重做变化，但服务端 `strokes/rev` 不变，刷新恢复旧内容。 | 用户以为撤销成功，实际刷新或切页后回滚；直接数据丢失感。 | 历史应用走 `replacePageContent()` 或显式标脏后再保存。增加真实 store+API 测试：撤销/redo 后 `rev` 必须递增，刷新后内容与画布一致。 |
| P0-02 | **跨标签刷新打断正在进行的笔画。** [InknoteApp.tsx:165](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/InknoteApp.tsx#L165) 只检查 `saveState === 'saved'`，书写中该状态仍可能是 saved；随后 `openNote()` 触发 [inknote-engine.ts:595](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/engine/inknote-engine.ts#L595) 的 `cancelInteraction()`。 | A 标签未抬笔时 B 标签保存同页，A 的当前笔画被丢弃。 | 引擎暴露交互中状态；广播刷新在 pointerdown/编辑中延迟到 commit，或做三方合并。验收：A 书写超过 2 秒，B 保存，A 抬笔后笔画恰好一次落库。 |
| P0-03 | **异步图片替换/裁剪污染跨页历史。** [InkCanvasArea.tsx:365](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/components/InkCanvasArea.tsx#L365) 与 [InkCanvasArea.tsx:384](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/components/InkCanvasArea.tsx#L384) 闭包持有旧 `page`，上传完成后仍修改旧对象，却向当前引擎提交旧页快照。 | 切页后 undo 可能把旧页内容覆盖到新页，造成跨页数据损坏。 | 捕获 noteId/pageId 和引擎 epoch，上传完成先校验当前页；通过 store 的按页动作更新，不向当前引擎提交旧页快照。验收：延迟上传期间切页，不产生跨页历史，旧页更新只影响旧页。 |
| P0-04 | **冷缓存导出漏图且静默缺页。** [operations.ts:150](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/io/operations.ts#L150)、[operations.ts:270](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/io/operations.ts#L270) 在渲染/编码失败时 `continue`；[renderer.ts:802](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/engine/renderer.ts#L802) 的 `preloadPageMedia()` 未被导出路径调用。 | 用户收到不完整 PNG/PDF/长图却看到成功；重新打开笔记后首次导出尤其容易复现。 | 导出前预载媒体；任何缺失/渲染失败列出页码并中止，只有用户取消返回 false。验收：冷缓存含 20 张图片的页面导出后图片全部存在。 |
| P0-05 | **快照恢复非原子。** [snapshots.ts:733](file:///E:/projects/cloudflare/inkstone/src/worker/inknote/snapshots.ts#L733) 先整库删除，再分批插入；任一批次失败会留下空库/半库。pre-restore 快照不会自动回滚，普通保存也不遵守 restore lease。 | 恢复失败可导致整库不可用，且无法自动恢复。 | 使用暂存代次+最终原子切换；或全库写操作共享可续期 lease，失败自动恢复 pre-restore。验收：在每个批次注入失败，库始终处于旧版或新版完整状态。 |
| P0-06 | **备份恢复绕过活动内容校验，并且非原子、绕过配额、破坏往返数据。** [backup.ts:251](file:///E:/projects/cloudflare/inkstone/src/worker/inknote/backup.ts#L251) 直接信任备份中的 MIME/字节，未调用正常上传的 `validateBytes`；[backup.ts:274](file:///E:/projects/cloudflare/inkstone/src/worker/inknote/backup.ts#L274) 先写对象，再分批写 D1。`image/*` 资产会被内联返回，SVG+同源脚本链存在存储型 XSS 风险，实际浏览器利用尚未复现。此外，[backup.ts:296](file:///E:/projects/cloudflare/inkstone/src/worker/inknote/backup.ts#L296) 把 `title_key` 写成空串，[backup.ts:317](file:///E:/projects/cloudflare/inkstone/src/worker/inknote/backup.ts#L317) 把字符串模板 `texts` 判为 `[]`，`MAX_NOTES=20_000` 高于产品 10_000，且信任 `page_count/content_bytes`。 | 可导入恶意活动内容；失败会留下孤儿对象和半库；可绕过页数、12MB 内容、附件配额和引用完整性；正常备份恢复后标题搜索和模板文字也会坏。 | 恢复复用正常上传校验，拒绝 SVG/HTML/JS；解析模板 texts、重算 title_key/计数/字节、对齐全部上限；先完整预校验和配额检查，再暂存对象，最后原子提交。验收：恶意 SVG 被拒、超配额零写入、往返后标题/模板一致、任意批次失败可回滚。 |
| P0-07 | **“丢弃草稿”不丢弃内存修改。** [store.ts:956](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/store.ts#L956) 只删 localStorage 和提示，不回滚页面、不清 `dirtyPages`/定时器。 | 用户选择丢弃后，自动保存仍可把修改写回服务器。 | 丢弃时恢复最近服务端快照，清理 dirty/timer，且不触发保存。验收：离线编辑→丢弃→刷新，服务端内容保持不变。 |
| P0-08 | **自动快照会挤掉手动和恢复快照。** [store.ts:112](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/store.ts#L112) 每 45 秒尝试一次 auto 快照；[snapshots.ts:598](file:///E:/projects/cloudflare/inkstone/src/worker/inknote/snapshots.ts#L598) 不分标签只保留最新 10 个。autoBackup 开启时，连续保存约 7.5 分钟后，manual、pre-restore、before-import 会被 auto 挤掉。 | 危险操作前手动拍的恢复点会消失，自动备份反而降低可恢复性。 | 按标签分别保留，或 auto 不挤占其他标签。验收：持续写入 30 分钟，manual/pre-restore 仍存在。 |

### 4.2 P1：数据完整性与资源约束

| ID | 问题与证据 | 建议 |
|---|---|---|
| P1-01 | **元数据 CAS 与结构操作竞态。** [store.ts:340](file:///E:/projects/cloudflare/inkstone/src/worker/inknote/store.ts#L340) 只预检 `baseRev`，UPDATE 不带 `rev = baseRev`；建页/复制页的配额检查与写入不共用 save lease。 | 元数据 UPDATE 增加条件 `rev = baseRev`；结构操作与页面保存共用 note lease，配额和 position 在 lease 内重算。 |
| P1-02 | **录音可无限占用存储、事件 shape 未校验，删除后还留资产行。** [inknote-recordings.ts:36](file:///E:/projects/cloudflare/inkstone/src/worker/routes/inknote-recordings.ts#L36) 只校验数组和字节数；同一 audio 可反复创建录音，时间线不计入 usage。[recordings.ts:95](file:///E:/projects/cloudflare/inkstone/src/worker/inknote/recordings.ts#L95) 删除录音时只把对象排入清理队列，不删 `inknote_assets` 行，配额继续统计已不存在的音频。 | 增加录音数、总字节、频率限制和运行时 schema；非法 peaks/event 返回 400；usage 纳入时间线；删除录音在确认无共享引用后同批删资产行和排队对象。 |
| P1-03 | **删除录音可能破坏共享音频。** [recordings.ts:95](file:///E:/projects/cloudflare/inkstone/src/worker/inknote/recordings.ts#L95) 无条件清理 audio，即使其他录音或页面仍引用。 | 删除前检查全部引用，只有最后一个引用消失时清理。 |
| P1-04 | **purge 留下隐私对象。** [store.ts:395](file:///E:/projects/cloudflare/inkstone/src/worker/inknote/store.ts#L395) 不删除资产和 timeline；`inknoteAssetKeysByNote()` 全仓只有定义没有调用。 | purge 同批登记资产/timeline 清理，删除后验证对象不存在。 |
| P1-05 | **附件引用保护 TOCTOU。** 引用扫描、保存和 prune 之间没有共享 lease。 | 保存、prune、删除、录音创建/删除共用资产引用 lease，或使用显式引用表。 |
| P1-06 | **长录音波形计算可能 OOM。** [audio-peaks.ts:25](file:///E:/projects/cloudflare/inkstone/src/client/lib/inknote/audio-peaks.ts#L25) 完整解码 4 小时音频，多声道还逐次分配整段 `Float32Array`。 | 分块解码/流式峰值；先上传再后台计算；限制单次解码内存。 |
| P1-07 | **引擎层序与几何错误。** 自动识别形状丢 `layer`；增量栅格把新笔画追加到已含全部图层的栅格；三指手势只跟踪前两指；缩放锚点用初始中点；像素橡皮不检测线段交叉；旋转图片选择框未旋转；时间线不记录同 ID 坐标变化。 | 按“图层合成→形状→手势→橡皮→旋转→时间线”逐项修复，每项配纯函数或引擎集成测试。 |
| P1-08 | **失败被显示为空状态或成功。** [LibraryPanel.tsx:196](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/library/LibraryPanel.tsx#L196)、[RecordingPanel.tsx:41](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/tools/RecordingPanel.tsx#L41)、[InknoteApp.tsx:580](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/InknoteApp.tsx#L580) 把请求失败变成空列表；[PresentationOverlay.tsx:166](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/tools/PresentationOverlay.tsx#L166)、[NoteToolsDialogs.tsx:37](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/panels/NoteToolsDialogs.tsx#L37) 忽略 `savePage(false)`。 | 保留 loading/error/retry；所有保存布尔结果都必须检查，失败时保留现场并报错。 |
| P1-09 | **整页序列化与缩略图重绘放大卡顿。** 每次编辑前后序列化整页，历史复制并遍历最多 100 项，保存 rev 变化触发缩略图全量重绘。 | 引入页面操作日志或增量历史；缩略图按内容变化失效；用真实设备测量 500k 点/500 页。 |
| P1-10 | **画布与演讲层键盘等价路径不足。** [InkCanvasArea.tsx:423](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/components/InkCanvasArea.tsx#L423) 画布不可聚焦；演讲层无焦点陷阱/背景 inert；标题输入 `outline-none` 无替代焦点环。 | 补焦点环、键盘编辑路径、Modal 焦点管理和 24px 触控区域。 |
| P1-11 | **快照资产引用缺失。** [assets.ts:277](file:///E:/projects/cloudflare/inkstone/src/worker/inknote/assets.ts#L277) 的 `referencedAssetIds()` 只扫描当前页面、模板、录音和封面，不扫描快照；注释却声称快照依赖资产活得更久。 | prune 后恢复旧快照会缺图片/背景/封面。快照保存资产引用集合，prune 时显式保护；验收：清理后恢复含图片快照不缺资产。 |
| P1-12 | **页面保存的字节统计与回收站校验有缺陷。** [store.ts:498](file:///E:/projects/cloudflare/inkstone/src/worker/inknote/store.ts#L498) 在租约前读取 `oldBytes`；[parse.ts:261](file:///E:/projects/cloudflare/inkstone/src/shared/inknote/parse.ts#L261) 的 `bytes` 是原始输入长度，而实际写入重新序列化后的内容；保存查询不检查 `deleted_at`。 | 并发时 `content_bytes` 漂移，净化后字节数与统计不一致，回收站笔记仍可被写入。租约内读取旧值、按序列化后字节统计、所有结构/保存查询加 `deleted_at IS NULL`。 |
| P1-13 | **多语句操作与 note 级撤销非原子。** [store.ts:259](file:///E:/projects/cloudflare/inkstone/src/worker/inknote/store.ts#L259) 的删除项目/笔记本、[store.ts:579](file:///E:/projects/cloudflare/inkstone/src/worker/inknote/store.ts#L579) 的排序、[store.ts:379](file:///E:/projects/cloudflare/inkstone/src/worker/inknote/store.ts#L379) 的恢复可留下半状态；前端 [store.ts:368](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/store.ts#L368) 的 note 级 undo 连续发多次请求。 | 合并 `db.batch`；note 级 undo 改服务端原子替换接口。 |
| P1-14 | **种子并发与默认文案/i18n 不一致。** [seed.ts:4](file:///E:/projects/cloudflare/inkstone/src/worker/inknote/seed.ts#L4) 是 check-then-insert，并发首访可建两套；[store.ts:667](file:///E:/projects/cloudflare/inkstone/src/worker/inknote/store.ts#L667) 在 Worker UTC 时区生成默认标题；seed/恢复/录音写死英文。模板 `Template` fallback 在生产路由不可达，不计为已确认问题。 | 固定 id 或原子 `INSERT ... WHERE NOT EXISTS`；默认标题由前端传或带时区；数据库存中性标记，前端按 locale 渲染。 |
| P1-15 | **图片插入绕过历史且框比例固定。** [operations.ts:28](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/io/operations.ts#L28) 直接 `page.content.images.push()`，固定 `0.44×0.3`，不写撤销历史；渲染器用 `contain`，所以不会直接拉伸变形，但框比例与原图不一致。助手答案插入虽走 `commitExternal()`，仍直接修改页面对象。 | 统一走不可变 store action/`commitExternal`；按原图宽高比计算尺寸。 |
| P1-16 | **上传错误类型不统一，冲突状态显示“已保存”。** [api.ts:84](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/api.ts#L84) 上传失败抛普通 `Error`；它当前不在 `persistNow` 内，因此不会直接把页面保存状态改成 offline，但会失去 HTTP 状态/本地化分类，若同类错误进入保存链会被误判。[InknoteApp.tsx:385](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/InknoteApp.tsx#L385) 的 `conflict/idle` 落入“已保存”。 | 上传 HTTP 失败复用 `ApiError`，网络异常显式 `status=0`；保存状态显式覆盖 conflict/idle，失败保留现场并提示重试。 |
| P1-17 | **离线草稿可能静默丢失且停止自动重试。** [store.ts:272](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/store.ts#L272) 的 localStorage 写入失败被空 catch 吞掉；[store.ts:480](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/store.ts#L480) 在 `saveAll()` 后无条件 `dirtyPages.clear()`，失败页不再自动重试。内存草稿和当前笔记 online 重放是现有兜底，因此定 P1 而非 P0。 | 草稿改 IndexedDB 并报告配额错误；保存失败保留 dirty 和重试状态。验收：localStorage 写满、离线编辑 5 页、切笔记再重连，草稿均可恢复且恰好同步一次。 |
| P1-18 | **自动备份失效不可见，手动快照不限流，用量不统计快照。** [store.ts:156](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/store.ts#L156) auto 失败只 `console.warn`；[snapshots.ts:475](file:///E:/projects/cloudflare/inkstone/src/worker/inknote/snapshots.ts#L475) 只限流 auto；[usage.ts:25](file:///E:/projects/cloudflare/inkstone/src/worker/inknote/usage.ts#L25) `snapshotsBytes` 固定为 0，用户不知道备份失效且预算失真。 | 持久错误状态+退避+导出引导；所有快照创建走预算；usage 如实统计并纳入配额。 |

### 4.3 P2：语义、加固与体验

- **搜索总数与性能**：`%LIKE%` 全扫文本，`scanLimit` 截断后的 `ordered.length` 被当作真实 `total` 返回。应区分“已扫描总数”和真实 COUNT，并评估 FTS/trigram。
- **助手上下文采信客户端正文**：[context.ts:49](file:///E:/projects/cloudflare/inkstone/src/worker/inknote/context.ts#L49) 只从 D1 校验笔记归属，`pageText/noteText` 来自请求体。应按 noteId/pageIndex 从 D1 重读，或明确标记为不可信摘录。
- **导入解析预算**：[parse.ts:362](file:///E:/projects/cloudflare/inkstone/src/shared/inknote/parse.ts#L362) 先 `Object.values()` 再截断 500 篇；旧格式展开 strokes/points 缺少早期上限。应在解析过程中执行数量、点数、深度预算。
- **AVIF 尺寸限制可绕过**：[assets.ts:487](file:///E:/projects/cloudflare/inkstone/src/worker/inknote/assets.ts#L487) 只验签名，不解析 `ispe` 像素尺寸。
- **封面缓存与更新**：[store.ts:122](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/store.ts#L122) 已有 `coverAssetId` 或本会话上传过就不再生成，首页变化不会更新封面；固定封面 key 又返回一年 `immutable`。应版本化 URL，并按内容哈希/节流策略重新生成。
- **解析丢弃不可见且计数不全**：[parse.ts:289](file:///E:/projects/cloudflare/inkstone/src/shared/inknote/parse.ts#L289) 的 `dropped` 只计数，坏点/坏层还不一定计入，保存接口不返回，前端无法知道哪些内容被静默丢掉。
- **搜索大小写与总数**：`search_text` 未转小写，SQLite LIKE 只对 ASCII 折叠大小写；非 ASCII 拉丁字母的大小写不保证匹配。总数仍是截断后的 `ordered.length`。
- **P2 交互与错误文案**：删除项目/页面用了错误确认文案；冲突另存直接 `JSON.stringify` 且无错误处理，当前 content 已 canonical，主要风险是未处理拒绝；快照创建/删除失败可能成为未处理 Promise；`String(error)` 会让上传普通 Error 显示英文，`ApiError` 冲突多已本地化但仍可能带 `Error:` 前缀；未打开笔记时工具栏仍可操作，但这是预选工具的设计取舍，不直接损坏数据。
- **硬编码与默认值**：页面尺寸、标签页/收藏上限、备份字节上限等已有常量仍重复写字面量；`Create a notebook first`、`Something went wrong`、`My notebook`、`First notebook`、`Recovered notebook`、`Recording` 等英文写死。
- **低危信息泄漏/加固**：`ownerOf` 的存在性 oracle、lease 日志含 userId、未知错误服务端完整日志，建议统一脱敏。

## 5. 性能与安全结论

### 5.1 性能

**做得好的部分**

- pointermove 热路径有静态守护，禁止 await/JSON/fetch/localStorage/React 写入。
- 视口更新按 rAF 合并，离屏 raster 增量绘制，缩略图虚拟化。
- 自动化预算：30k 点序列化+解析 158.9ms，5k 笔画 raster 重建 8.0ms。该数字来自测试环境，不等于真机帧率。

**主要风险**

- 每一笔在 [inknote-engine.ts:1689](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/engine/inknote-engine.ts#L1689) 和 [inknote-engine.ts:1698](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/engine/inknote-engine.ts#L1698) 各序列化一次整页；N 笔合并保存约产生 `2N+1` 次客户端序列化，服务端还会再解析/序列化。100 项历史保存整页字符串，保存后缩略图重绘形成叠加成本。
- 每次失效都重设 raster 宽高，可能重复分配最高 1600 万像素画布；全局图片缓存保留 20 张完整解码图，引擎销毁不清理。
- 输入未使用 `getCoalescedEvents()`、`getPredictedEvents()`、`desynchronized` 或 `tiltX/Y`，高刷新率采样和倾角信息丢失。
- 长录音完整解码与多声道合并可能 OOM。
- 页面保存无资产只读探针为 **7 次 D1 调用、9 条 SQL**，有资产引用时更多；[store.ts:519](file:///E:/projects/cloudflare/inkstone/src/worker/inknote/store.ts#L519) 仍对整篇笔记 `SUM(LENGTH(content))`，每次保存最多扫描约 12MB，且每次保存 PUT 整页（最高 1.8MB）。
- 点仍以 `{x,y,p}` 对象数组存储，约 25–30 字节/点；v2 delta+量化编码可作为优化，但必须先量收益并走公共格式弃用窗口。
- [store.ts:686](file:///E:/projects/cloudflare/inkstone/src/worker/inknote/store.ts#L686) 的 `ownerOf()` 只按 `id` 查询，而表主键是 `(user_id, id)`，没有可用索引前缀；prune/reference 检查把用户所有页面 JSON 读入 Worker 内存。
- 服务端 library 每次 seed 并返回全部笔记元数据；快照先读+`JSON.stringify` 全库再检查 16MB，备份全量读资产/base64，存在 Worker OOM 和高成本请求风险。
- 附件报告所称“只有一个 dirtyRaster 标志、任何变化都重绘整页”与当前代码不符：已有 [drawStrokeOnRaster](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/engine/inknote-engine.ts#L1805) 增量绘制；真实问题保留为整页序列化、缩略图重绘和栅格重复分配。
- 附件报告所称“整库 PDF 把图片转 dataURL”不符：当前路径是 canvas→JPEG Blob→ArrayBuffer→`buildPdf`，见 [operations.ts:319](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/io/operations.ts#L319)；`.notebook` 导出才使用 dataURL，且库 PDF 会先拉完所有详情再检查 200 页上限。

### 5.2 安全

**已有防线**

- 笔记、页面、附件、录音、模板、快照、搜索均绑定 `user_id`；未发现跨用户直接读写。
- R2/KV key 由服务端生成；正常上传拒绝 SVG、校验图片/PDF 签名、限制 25MB/40MP/配额。
- 页面保存使用条件 UPDATE + `rev = baseRev`，SQL 参数化，搜索转义 LIKE。
- CSP 禁止内联脚本，资产响应有 `nosniff` 和 owner-only 读取。

**主要风险**

- 备份恢复绕过正常上传校验，形成活动内容进入同源资产通道的缺口；XSS 利用链需浏览器 PoC，但校验缺口本身已确认。
- 快照/备份恢复非原子，失败可造成空库、半库或孤儿对象；备份 `MAX_NOTES=20_000` 高于产品 `notesPerUser=10_000`，且信任 `page_count/content_bytes`。
- 备份把 `title_key` 写成空串，恢复后按标题搜不到；模板 `texts` 在导出侧仍是 JSON 字符串，恢复侧 `Array.isArray` 永远为假，模板文字会丢失；模板名/标题/副标题被截到 60，而创建上限是 120/512。
- 录音、结构操作、备份导入存在配额和并发绕过；手动快照不限流，auto 失败只 `console.warn`，用户不知道自动备份已失效。
- 删除录音只排队音频对象、不删资产行；purge 不清理资产/timeline；prune 不保护快照资产引用，隐私与配额残留并存。
- 音频只信任客户端 MIME，不验文件头；PDF 与 `image/*` 同源 inline 返回，建议加 `Content-Security-Policy: sandbox` 或改附件下载。
- 助手上下文可被客户端伪造正文污染；但附件所称 `aiPrompt` 进入 system 角色不成立，当前拼在最后一条 user 内容中，见 [runner.ts:2109](file:///E:/projects/cloudflare/inkstone/src/worker/assistant/runner.ts#L2109)。

## 6. agents.md 规范符合性

| 规范 | 判定 | 说明 |
|---|---|---|
| 铁律 1 安全与隐私 | 部分合规 | 认证隔离、正常上传校验较好；备份恢复校验、配额、purge 清理不达标。 |
| 铁律 2 禁止静默失败 | 不合规 | 多处 catch 后显示空列表；导入导出静默跳页；保存失败仍提示成功；当前还有 33 处 `t(... as never)` 屏蔽 i18n key 类型检查。附件所说 2 处 `eslint-disable` 已删除，不再成立。 |
| 铁律 3 跨层依赖 | 部分合规 | 展示层没有直接 SQL/裸 fetch，`api.ts` 是公开数据入口，shared 无 DOM/网络；但 8 个 TSX 中有 24 处直接 `inknoteApi.*`（全 Inknote 范围 85 处），业务编排散落在 UI，`operations.ts` 直接导入 store，store 又动态导入 renderer 生成封面，职责边界仍不清晰。 |
| 铁律 4/12 令牌与样式来源 | 部分合规 | 大量使用设计令牌；`rounded-[2px]/[3px]` 等已有 `--r-2/--r-3` 仍硬编码，模板预览有静态内联颜色，部分层级样式用内联 `paddingInlineStart/fontWeight`。 |
| 铁律 5 死代码 | 不合规 | 三个 `inknote*.css` 只有注释仍被导入；旧 TTS 队列与生产 hook 两套；`inknoteAssetKeysByNote()` 只有定义没有调用；客户端 `closeNote()` 与 worker `writeSettings/trashNote/createTemplate/updateTemplate/deleteTemplate` 无生产调用，`assertAsset()` 只被这条闲置 createTemplate 链调用。 |
| 铁律 6 验证 | 部分合规 | 测试量大，但缺 UI→store→API→D1→刷新通道测试；本次全量回归因并发改写无效。 |
| 铁律 7 单一职责/状态就近 | 部分合规 | `store.ts` 同时管理网络、自动保存、localStorage、历史、设置定时器、封面渲染；模块级 Map/timer 不在 Zustand 重置范围。 |
| 铁律 10/11 语义与弹窗 | 部分合规 | 无原生弹窗；有 42 处裸 `<button>`，但仍是原生语义元素，问题主要是项目控件一致性，不是 42 个可访问性违规。`InkTextStyleBar` 的 `onMouseDown` 用于防止 textarea 失焦，不是 div 模拟按钮。 |
| 铁律 13 可访问性 | 部分合规 | 全局和 Inknote 均有 reduced-motion 处理，基础 ARIA 较好；画布键盘路径、演讲层焦点陷阱、触控尺寸不足，底部多标签使用 `role=toolbar` 而非 `tablist/tab`，需补 roving focus/方向键语义。 |
| 铁律 14 不夹带 | 合规 | 本次审计未修改生产代码；并发 notes 改动未被混入报告。 |

**Lint 说明**：当前 ESLint 仅启用基础规则和 hooks 调用顺序，未启用 `exhaustive-deps`、unused、a11y 规则，也不会拦截 `as never`；Stylelint 不解析 TSX utility。因此 lint 通过不能证明 hooks 依赖完整、i18n key 类型安全或 UI 可访问。

## 7. 验证记录

| 项目 | 结果 | 证据边界 |
|---|---|---|
| Inknote 定向单元/集成测试 | **33 files / 241 tests 全绿** | 已在当前 HEAD `70cd5b5` 的临时 worktree 复跑；覆盖引擎算法、API、ownership、assets、pages、search、snapshots、backup 等，未覆盖撤销持久化和本报告 UI 缺陷。 |
| Inknote 真实浏览器烟测 | **发现 P0-01** | 独立有头 Chrome + ephemeral D1；新建、手写、自动保存、刷新通过；撤销/重做画布哈希变化但服务端 rev/strokes 不变。截图见 [inknote-audit-stroke.png](file:///E:/projects/cloudflare/inkstone/tmp/inknote-audit-stroke.png)。 |
| UI 内置浏览器结构检查 | **部分完成** | 当前 HEAD 临时 worktree + ephemeral D1；确认无笔记时工具仍可操作、画布为不可聚焦 `role=img`、工具栏 `overflow:auto`、欢迎 Modal 焦点进入正常。面板未打开，像素/窄视口/指针验证 blocked。结构证据见 [inknote-ui-editor-ax.txt](file:///E:/projects/cloudflare/inkstone/tmp/inknote-ui-editor-ax.txt)。 |
| 生产类型检查 | 通过 | 审计基线工作树执行 `npm run typecheck:force`；Inknote 功能代码与当前 HEAD 一致。 |
| 测试类型检查 | 通过 | `npm run typecheck:tests:force`。 |
| Inknote ESLint/Stylelint | 通过 | 当前 HEAD 对 Inknote 目录单独复跑，均无输出。 |
| 全仓 lint | 通过 | 审计基线工作树执行 `npm run lint`；当前并发 notes 改动不在该结论内。 |
| i18n | 通过 | 26,458 English keys，en-US/zh-CN 完整且全部引用。 |
| hooks | 通过 | 1,729 个 effect 均声明依赖数组；不代表 `exhaustive-deps` 正确。 |
| a11y 静态门禁 | 通过 | 当前 HEAD 为 21 个 labelled icons、18 个 progress bars；不代表键盘路径完整。 |
| 附件报告逐条核验 | **已完成静态复核** | D-1～D-22、P-1～P-13、S-1～S-9、G-1～G-15 均按当前 HEAD 重新读取；关键新增项有直接 file:line，未把附件未运行的验证当作通过。 |
| 附件只读探针 | **确认多项机制** | `ownerOf` 的 `EXPLAIN` 为 `SCAN`；并发 seed 得到 2 项目/2 笔记本；无资产保存为 7 次 D1 调用/9 条 SQL；157B 异常页 canonical 后 83B；回收站保存 rev 1→2；SQLite LIKE 仅折叠 ASCII 大小写。 |
| comments | **当前工作树失败 89 条** | 失败落在并发 preview/notes 重构文件，不是 Inknote；不能判定为 HEAD 基线失败。 |
| `git diff --check` | 当前 Inknote 范围通过 | 审计开始时 lint 豁免删除曾留行尾空白，后续提交已消除。 |
| 全量单元/集成回归 | **无效/中止** | 工作树在运行期间被并行改写，停止运行，不报告通过或失败集合。 |
| 生产构建 | **当前工作树失败** | 失败在并发 notes 改动：`note-attachments.ts:10` 的 `Uint8Array`/`BlobPart` 类型、`Workspace.tsx:7` 未使用 `api`、`api.ts:11` 缺失 `NoteAttachmentEncryption` 导出；不是 Inknote。 |

### 明确未验证

- 物理 Apple Pencil/触控笔的 tilt、hover、笔身按键和多指真实设备行为。
- 移动端窄视口、短横屏、安全区、指针/触屏命中区与屏幕阅读器完整路径；内置浏览器面板未打开，像素级截图和真实视口测量未完成。附件所称“空状态被右下角裁切”仍未复现。
- 4 小时录音的内存峰值、500 页/500k 点真实设备性能。
- 备份 SVG + 同源脚本的实际浏览器利用 PoC。
- D1 大批次失败注入、快照/备份恢复故障恢复。
- 真实双设备同步与冲突。
- 外部 AI 服务商真实调用。

## 8. 整改实施计划

### 阶段 U0：先恢复 UI 可达性与真实反馈

1. 修 UI-01～UI-06：调色板 Portal、左侧工具栏滚动、专注退出、选择浮条、安全区、录音取消。
2. 修 UI-09～UI-12：保存结果、冲突保护、危险确认、打开 loading/error。
3. 补三种工具栏布局、窄屏选择、录音 starting/stopping、离线保存、冲突失败测试。

**退出标准**：320/360px 下主要动作可达；专注模式可退出；录音关闭后无隐形流；断网/冲突不出现伪成功。详见第 12 节。

### 阶段 0：先止住数据丢失与安全风险

**0A 客户端保存正确性**

1. 修 P0-01：历史应用必须标脏并等待完整保存链。
2. 修 P0-02：交互中延迟跨标签刷新，或合并远端版本。
3. 修 P0-03：图片异步操作按 noteId/pageId/epoch 校验。
4. 修 P0-07：丢弃草稿回滚内存并清 dirty/timer。
5. 修 P0-08：快照按标签保留，auto 不挤占 manual/pre-restore/before-import。
6. 修 P1-17：草稿改 IndexedDB，保存失败保留 dirty/重试，不再无条件 clear。
7. 增加真实 store+API+D1 集成测试，不再 mock `savePage` 的布尔结果。

**退出标准**：撤销/重做、书写中跨标签、延迟图片上传、丢弃草稿、连续自动快照、离线写满/切笔记六条真实浏览器路径全部通过，刷新后服务端与画布一致。

**0B 恢复安全与原子性**

1. 备份恢复复用 `validateBytes/safeAttachmentMime`，拒绝 SVG/HTML/JS。
2. 备份先预校验全部页面、引用、配额，再暂存对象，最后提交；修复 `title_key`、模板 `texts`、截断和 `page_count/content_bytes`。
3. 快照改为暂存代次+原子切换，或共享可续期 lease + 自动回滚。
4. 增加每批次失败注入测试，以及备份往返后的标题搜索/模板文字断言。

**退出标准**：恶意资产被拒；超配额零写入；任意恢复失败后库始终完整可读。

**0C 导出与错误语义**

1. 导出前调用 `preloadPageMedia()`，失败列出页码并中止。
2. 所有 `savePage()` 调用检查返回值。
3. 列表/录音/快照请求失败显示 error+retry，不伪装空状态。

**退出标准**：冷缓存图片导出完整；断网/500 有可见错误；失败保存不清空用户现场。

### 阶段 U1：键盘、触控与响应式收口

- 修 UI-07/08/13～UI-21：对象键盘层、演示焦点、错误态、tab 键盘、导出取消、设置滚动、触控目标、对比度。
- 用容器查询/可用宽度策略消除 1180px 断点突变；用 `ResizeObserver` 处理旋转/分栏。
- 按第 12 节矩阵完成真实视口、键盘、触屏和安全区验收。

**退出标准**：核心流程纯键盘可完成；Tab 不离开 Modal；24/44px 命中区；所有纸色前景达到 AA。

### 阶段 1：服务端数据完整性与资源约束

- 元数据条件 CAS；结构操作与保存共用 note lease；保存查询拒绝回收站笔记。
- 录音数量/字节/频率/事件 schema；共享音频引用保护；删除录音同批删资产行。
- purge 清理资产和 timeline；prune 与保存共用引用 lease，并保护快照资产引用。
- 修复 `oldBytes`/序列化字节统计、项目/笔记本/排序/恢复原子性和 note 级 undo。
- usage 纳入 snapshots/timeline；aggregate 接口增加早期预算和分页；手动快照限流。
- 修 P1-07 的图层、手势、橡皮、旋转、时间线问题。

**退出标准**：并发测试无超配额、无重复 position、无共享音频误删；删除录音后配额回落；purge 后对象存储无残留；快照清理后恢复不缺资产。

### 阶段 2：性能与可维护性

- 历史从整页快照改为增量操作，或至少避免重复序列化与全量复制；图片插入按原图比例并写入历史。
- 保存热路径去掉整篇 `SUM` 扫描，复用 `content_bytes`；资源校验只查新增引用；删除/改造无索引的 `ownerOf()`。
- raster 尺寸不变时复用画布；图片缓存按引擎生命周期清理；输入接合并/预测事件和 tilt。
- 长录音分块/流式计算峰值。
- 拆分 store 的 draft repository、save coordinator、cover service；组件通过 hook/service 编排 API。
- 删除空 CSS、旧 TTS 队列和无调用函数，统一剩余圆角令牌、静态内联颜色和硬编码文案。

**退出标准**：500k 点/500 页/20 图片参考设备上 pointermove p95＜16ms，自动保存不打断笔画，无 OOM；store 重置测试无定时器/Map 残留。

### 阶段 3：主流功能补齐

1. **手写搜索**：先做模型选型 spike，再本地识别并与原笔迹并存；识别文本可修正、可删除。
2. **完整离线**：IndexedDB 资料库、页面、资产、outbox、冲突队列。
3. **PDF**：保留原 PDF 与页码映射，补旋转/拖排/原文文本层/链接。
4. **模板**：完整页面内容 schema 和应用时 ID 重建。
5. **录音**：文字/图片/移动/缩放进入时间线，支持拖动与倍速同步；在时间线稳定后增加转写和关键词定位。
6. **跨设备**：焦点刷新、远端变更提醒、页级版本预览/差异/恢复。
7. **书写辅助/扫描**：尺子、放大书写窗口、书法笔、边缘检测、透视校正、去阴影。
8. **可选场景**：贴纸、笔记加密、公式识别、闪卡/学习模式，按目标用户验证后排期。

**退出标准**：按第 3 节每项验收标准执行；离线冷启动和手写搜索不得依赖服务端接收笔迹图片。

### 阶段 4：协作与高级体验

- 先只读分享，再编辑协作；权限撤销立即使 URL 失效。
- 贴纸、笔记链接、显式大纲、Pencil tilt/hover。
- 无限画布仅在用户研究证明为首要需求时，作为独立文档类型立项。

## 9. 回归矩阵

| 层级 | 必测场景 |
|---|---|
| 纯函数 | 橡皮线段交叉、形状 layer 保留、旋转选择框、时间线坐标变化、解析预算、AVIF 尺寸、模板 texts 往返。 |
| Store 集成 | 撤销/redo 后 rev 递增；保存链并发；丢弃草稿不写回；跨标签刷新延迟；图片延迟上传切页；localStorage 满/离线切笔记；conflict 状态文案；上传 HTTP 错误不被当网络离线；`dropped` 可见。 |
| Worker 集成 | 元数据并发 CAS；建页/复制配额；共享音频删除；录音删除后资产行/配额；purge 对象清理；prune/save TOCTOU；快照资产保护；录音非法事件；并发首访 seed；备份往返标题搜索/模板文字。 |
| 恢复故障 | 备份恶意 SVG、超配额、引用缺失、title_key/模板文字、每批次失败；快照删除后失败、插入中失败、lease 过期；auto 不挤 manual。 |
| 导出 | 冷缓存图片、缺失资产、PDF 60 页、长图 12 页、库 PDF 200 页、失败页明确报告。 |
| 真实浏览器 | 新建→手写→撤销/redo→刷新；双标签书写；离线编辑→重连；PDF/图片导出；键盘与焦点归还；连续自动快照后 manual 仍在。 |
| UI 响应式 | 320/360/390px、844×390/667×375、768/1179/1180/1366×600/1440×900；调色板、选择浮条、专注退出、安全区、设置滚动、演示顶栏、AI 全开。 |
| UI 交互/可访问性 | 录音权限未决关闭；离线保存无伪成功；冲突失败保留提示；危险操作取消零删除；Modal Tab 循环；对象键盘编辑；触控 24/44px；灰纸 AA 对比度。 |
| 性能 | 30k/500k 点、5k 笔画、500 页、20 图、4h 音频；记录 p50/p95、峰值内存、D1 往返数、请求数和失败率。 |

## 10. 建议的提交拆分

1. `fix(inknote): 工具栏调色板与侧栏滚动可达性`
2. `fix(inknote): 专注退出与窄屏选择浮条`
3. `fix(inknote): 录音取消与危险操作反馈`
4. `fix(inknote): 撤销重做落库与丢弃草稿回滚`
5. `fix(inknote): 跨标签刷新与异步图片编辑隔离`
6. `fix(inknote): 导出预载媒体并报告缺页`
7. `fix(inknote): 备份恢复校验与原子提交`
8. `fix(inknote): 快照标签保留与原子恢复`
9. `fix(inknote): 离线草稿持久化与失败重试`
10. `fix(inknote): 元数据 CAS 与结构操作配额`
11. `fix(inknote): 录音配额与资产行清理`
12. `fix(inknote): 快照资产保护与 purge 清理`
13. `fix(inknote): 对象键盘层与 Modal 焦点`
14. `perf(inknote): 保存热路径与增量历史`
15. `feat(inknote): 手写搜索与完整离线`
16. `feat(inknote): PDF 文本层与完整模板`

每批必须按项目规范更新计划台账，并在真实浏览器验证后提交；本报告不代替后续实现记录。

## 11. 附件报告逐条核验与整合

判定口径：**采纳**=当前代码可证实且已并入主报告；**部分采纳**=核心问题成立但描述/严重度需修正；**纠正**=附件结论与当前代码不符；**待验**=缺少运行证据，不写成已确认缺陷。

### 11.1 数据安全、备份与逻辑缺陷

| 附件编号 | 判定 | 整合结果 |
|---|---|---|
| D-1 | 采纳 | 并入 P0-08：auto 每 45 秒创建、共享 10 个保留位，约 7.5 分钟挤掉 manual/pre-restore。 |
| D-2 | 采纳 | 并入 P0-05：先 DELETE 再分批 INSERT，失败可留半库。 |
| D-3 | 采纳 | 并入 P0-06：MIME/配额/上限/`title_key`/模板 `texts`/截断/计数信任均属实。 |
| D-4 | 采纳 | 并入 P1-02：删录音只排队对象，不删 `inknote_assets` 行，配额残留。 |
| D-5 | 采纳 | 并入 P1-04：purge 不清理 timeline/资产，`inknoteAssetKeysByNote()` 未接线。 |
| D-6 | 采纳 | 并入 P1-11：prune 不保护快照资产引用，恢复旧快照会缺图。 |
| D-7 | 采纳 | 并入 P2：封面首次生成后不再更新，固定 URL+immutable 加重旧缓存。 |
| D-8 | 采纳 | 并入 P1-16：`conflict/idle` 落到“已保存”。 |
| D-9 | 部分采纳 | 问题属实，但有内存草稿和当前笔记 online 重放兜底，定 P1-17，不为凑 P0 数而升级。 |
| D-10 | 采纳 | 并入 P1-01：`updateNote` 缺条件 `rev = baseRev`。 |
| D-11 | 采纳 | 并入 P1-12：`oldBytes` 在租约前读、原始/序列化字节不一致、未拒回收站保存。 |
| D-12 | 采纳 | 并入 P2：`dropped` 只计数，前端不可见。 |
| D-13 | 部分采纳 | 删除项目/笔记本、排序、恢复和 note 级 undo 的非原子问题成立；`deletePage` 本身已是 `db.batch`，但缺 `deleted_at` 检查。 |
| D-14 | 采纳 | 并入 P1-14：Worker UTC `getHours()` 影响默认标题。 |
| D-15 | 采纳 | 并入 P1-14：seed/恢复/录音/模板英文写死。 |
| D-16 | 采纳 | 并入 P1-14：seed 是 check-then-insert，并发首访可重复。 |
| D-17 | 采纳 | 并入 P1-13：note 级 undo 多次请求非原子。 |
| D-18 | 部分采纳 | `insertImage` 无历史、固定宽高比、直接改对象属实；助手答案插入已走 `commitExternal()`，只是仍直接修改页面对象。 |
| D-19 | 部分采纳 | 截断 `total` 属实；大小写问题限于非 ASCII 拉丁字母，中文无大小写，不能泛化为“非 ASCII 全部失效”。 |
| D-20 | 采纳 | 并入 P1-16：`uploadAsset` 抛普通 `Error`，被 store 误判 offline。 |
| D-21 | 采纳 | 并入 P1-18：auto 快照失败只 `console.warn`。 |
| D-22 | 采纳 | 并入 P1-18：`snapshotsBytes=0`，快照不计预算。 |
| S-1 | 采纳 | 并入 P0-06/安全：恢复跳过 `validateBytes`，同源 SVG 存储型 XSS 链成立为风险，实际利用未 PoC。 |
| S-2 | 采纳 | 并入 P0-06：备份配额和数量上限可绕过。 |
| S-3 | 采纳 | 并入 P1-02：timeline 任意 JSON，只校验数组和字节数。 |
| S-4 | 采纳 | 并入 P1-18：手动快照不限流。 |
| S-5 | 采纳 | 并入 P2：`ownerOf` 存在性 oracle。 |
| S-6 | 采纳 | 并入安全：音频只信 MIME，不验文件头。 |
| S-7 | 采纳 | 并入 P2：AVIF 不解析 `ispe`，可绕 40MP。 |
| S-8 | 采纳 | 并入安全：PDF 同源 inline，建议 sandbox CSP 或 attachment。 |
| S-9 | 纠正 | `aiPrompt` 追加到 user turn，不是 system 角色；现有“数据非指令”声明和 2000 字上限仍在。 |

### 11.2 性能声明

| 附件编号 | 判定 | 整合结果 |
|---|---|---|
| P-1 | 部分采纳 | 无资产探针为 7 次 D1 调用/9 条 SQL，不是固定 9 次往返；`SUM(LENGTH(content))` 全篇扫描属实，并入性能风险。 |
| P-2 | 采纳 | `ownerOf()` 的 `EXPLAIN` 为 `SCAN`，复合主键无法用 `id` 单列前缀，已并入性能与安全加固。 |
| P-3/P-4 | 采纳 | prune/reference 全量读页面 JSON 并正则/`instr` 扫描，已并入引用表改造建议。 |
| P-5 | 采纳且低估 | 全读+全 stringify 后才验 16MB，峰值可超上限；手动快照不限流，已并入 P1-18。 |
| P-6 | 采纳 | library 每次 seed、返最多 1 万笔记及模板正文，操作后全量刷新，已并入性能风险。 |
| P-7 | 采纳为优化项 | 每点约 25–30B；v2 压缩必须先量收益并保留 v1 读取，不作为当前 P0。 |
| P-8 | 采纳且低估 | 每笔 2 次整页序列化，N 笔合并保存约 `2N+1` 次客户端序列化，服务端还会再解析/序列化。 |
| P-9 | 采纳 | 无 coalesced/predicted/desynchronized/tilt；真实手写笔收益仍待设备测量。 |
| P-10 | 部分采纳/纠正 | dirty 时全页重绘和逐段 stroke 属实，但普通笔画已走 `drawStrokeOnRaster` 增量绘制，不存在“任何变化都全页重绘”。 |
| P-11 | 采纳 | 每次整页 PUT，最高 1.8MB；增量 PATCH 需服务端操作日志/CAS。 |
| P-12 | 部分采纳/纠正 | 库 PDF 是 canvas→JPEG，无 dataURL；`.notebook` 才用 dataURL。真实问题是先拉完所有详情再检查 200 页上限。 |
| P-13 | 采纳 | PDF/扫描前端栅格化、串行上传，已并入 PDF/扫描功能改造。 |

### 11.3 功能、截图与合规声明

#### 功能缺口

| 附件编号 | 判定 | 整合结果 |
|---|---|---|
| G-1 手写识别 | 采纳 | Inknote 搜索、AI、TTS、大纲都只读 `texts`；已列 P0。 |
| G-2 PDF 矢量批注 | 采纳 | 当前逐页 JPEG 栅格化，原文文本/链接/书签丢失；列 P1，若 PDF 是首要场景可升 P0。 |
| G-3 离线优先 | 采纳 | 只有 localStorage 草稿，PWA API network-only；已列 P0。 |
| G-4 墨迹质量 | 采纳 | 无 coalesced/predicted/desynchronized/tilt；真实设备收益待测。 |
| G-5 无限画布 | 功能缺失属实，优先级纠正 | 当前只有固定页；本报告建议暂缓并作为独立文档类型，不按附件直接列 P1。 |
| G-6 分享协作 | 采纳 | 只有文件分享，无链接/权限/实时协同；列 P1。 |
| G-7 单篇版本 | 采纳 | 只有整库快照且保留策略有缺陷；列 P1。 |
| G-8 书写辅助 | 采纳 | 尺子、量角器、放大窗、书法笔缺失；列 P1。 |
| G-9 自由变换 | 部分采纳 | 移动/缩放已有，旋转主要覆盖图片，混合选择无统一旋转/改色/改线宽；列 P2。图片框比例固定，但 `contain` 渲染不会直接变形。 |
| G-10 扫描增强 | 采纳 | 只有缩放，无边缘检测/透视校正/去阴影；列 P1。 |
| G-11 链接/书签 | 采纳 | 无页内/跨笔记链接、反向链接、书签；列 P2。 |
| G-12 贴纸/填充 | 采纳 | 无贴纸数据模型，形状只有描边；列 P2。 |
| G-13 录音转写 | 采纳 | 无转写和关键词定位；列 P1。 |
| G-14 加密/锁定 | 采纳为可选缺口 | Inknote 无独立加密/锁定；列 P2，不作为核心闭环阻塞。 |
| G-15 公式/闪卡 | 采纳为可选缺口 | 无公式识别、闪卡/学习模式；列 P2。 |
| 5 种线型 | 部分采纳 | 引擎类型确有 normal/pencil/brush/dashed/dotted，但工具栏无稳定线型选择入口；不是完整可发现能力。 |

#### 截图与摘要声明

| 声明 | 判定 | 处理 |
|---|---|---|
| 种子英文名称 | 采纳 | `My notebook`、`First notebook` 写死，已并入 P1-14。 |
| 空状态被右下角裁切 | 待验 | 当前空态 JSX 使用 `flex items-center justify-center`，附件截图不足以定位 flex/flex-1 高度链；不写成已确认缺陷。 |
| 无笔记时工具栏仍可点 | 采纳为设计取舍 | 代码确实允许预选工具，数据不损坏；建议禁用编辑工具或明确“预选”文案。 |
| “覆盖主流约 70%” | 不采纳为量化结论 | 缺少统一分母和评分口径，只保留逐项能力表。 |
| “发现 9 个 P0” | 不整体采纳 | 逐条重定级后，本报告为 8 个 P0；D-9 等有兜底的问题降为 P1。 |
| 模块约 15,900 行 | 不作为审计证据 | 近似规模不影响缺陷判断，未用于排期。 |

#### 合规计数修正

| 附件声明 | 当前复核 | 处理 |
|---|---|---|
| 37 处 `t(... as never)` | **33 处**，位于 `InknoteApp`、`InkCanvasArea`、`TemplateCenter` | 并入铁律 2/6；修复 i18n key 类型，不做整批替换。 |
| 2 处 `eslint-disable react-hooks/exhaustive-deps` | **0 处**，当前 HEAD 已删除 | 纠正为已过时声明。 |
| 8 个 TSX 共 18 处直接 `inknoteApi.*` | **8 个 TSX 共 24 处**；全 Inknote 范围 85 处 | 并入铁律 3，说明是业务编排散落，不是裸 SQL/网络。 |
| 闲置方法清单 | 确认客户端 `closeNote()`；worker `writeSettings/trashNote/createTemplate/updateTemplate/deleteTemplate` 无生产调用，`assertAsset()` 仅在闲置 createTemplate 链内 | 只删除确认无调用项；`normalizeLegacyPage` 属公共格式兼容，不直接删。 |
| `InkTextStyleBar` 用 div 模拟控件 | 纠正 | 内部是原生 button/select；`onMouseDown` 只是防止 textarea 失焦。 |
| reduced-motion 待确认 | **已支持** | `app.css` 和 Inknote 均有 reduced-motion 处理，不再列为缺口。 |
| 裸 button | 全 Inknote 有 42 处 `<button>` | 仍是原生语义元素，问题是项目控件一致性，不能报成 42 个可访问性违规。 |
| 底部标签栏语义 | 属实 | 多标签使用 `role=toolbar`，建议 `tablist/tab` + roving focus/方向键。 |
| 静态内联颜色/样式 | 部分属实 | 模板预览静态颜色、部分层级内联样式应改 token/class；坐标、颜色等动态值允许内联。 |

## 12. UI 全面复审（2026-11-29）

### 12.1 方法与证据边界

- 两路只读静态审查分别覆盖布局/响应式/样式，以及交互/可访问性；主代理复核了关键 file:line。
- 当前 HEAD 的 33 个 Inknote 测试文件、241 项测试全绿，a11y 门禁通过，但未覆盖本节问题。
- 内置浏览器可访问结构确认：无笔记时画笔/橡皮等工具仍可操作；编辑器画布是不可聚焦的 `role="img"`；工具栏计算样式为 `overflow-x/y:auto`；欢迎 Modal 能将焦点移入关闭按钮。
- 内置浏览器面板未打开，`activate()` 被拒绝，因此没有像素级截图、真实窄视口几何、触控命中区或指针交互证据。本节把“代码/AX 已确认”和“视觉待验”分开，不把静态强嫌疑写成完全复现。

### 12.2 已确认 UI 缺陷

| ID | 严重度/状态 | 证据 | 用户影响 | 最小修复与验收 |
|---|---|---|---|---|
| UI-01 | 高／代码确认，视觉待验 | [InkToolbar.tsx:100](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/components/InkToolbar.tsx#L100) 根工具栏 `overflow-x-auto/overflow-y-auto`，调色板在同容器绝对定位 `top-full/left-full`，见 [InkToolbar.tsx:181](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/components/InkToolbar.tsx#L181)。 | 顶部/底部/左侧布局的颜色、笔宽、形状调色板会被自身滚动容器裁切，提高 z-index 无效。 | 调色板 Portal 到工具栏外层，或把滚动限制移到内层。三种工具栏布局均能完整看到并操作调色板。 |
| UI-02 | 高／代码确认 | [InkToolbar.tsx:100](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/components/InkToolbar.tsx#L100) 垂直根元素没有 `h-full/min-h-0`，会按内容撑高，外层裁切。 | 左侧工具栏在短视口或 20 个收藏时不能滚动，底部设置/收藏不可达。 | 垂直模式增加 `h-full min-h-0`。1366×600、20 个收藏下首尾按钮均可达。 |
| UI-03 | 高／代码确认 | [InknoteApp.tsx:366](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/InknoteApp.tsx#L366) 在 `markup` 时隐藏资料库、页面栏和工具栏；全文件只有工具栏里的 `setMarkup` 切换入口。 | 进入专注/批注模式后没有可见退出入口，只能切页签或刷新。 | 保留独立退出按钮或快捷键。三种工具栏布局进入后均可一键退出。 |
| UI-04 | 高／代码确认 | [InkCanvasArea.tsx:485](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/components/InkCanvasArea.tsx#L485) 选择浮条约 330px，无 `max-w-full`/滚动，父容器 `overflow-hidden`。 | 320/360px 手机选择图片或文字时，首尾删除/关闭等动作被裁掉。 | 浮条 `max-w-full` 并横向滚动或换行。窄屏所有动作可达。 |
| UI-05 | 高／代码确认 | [InknoteApp.tsx:372](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/InknoteApp.tsx#L372) 根节点和 [InknoteApp.tsx:509](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/InknoteApp.tsx#L509) 固定 32px 标签栏未消费 safe-area；录音面板已有 safe-area，可复用模式。 | iOS 刘海/PWA 标题栏和标签栏可能被状态栏/Home Indicator 遮挡。 | 根节点补顶部安全区，标签栏按 `32px + env(bottom)` 增高并留内边距；横竖屏模拟通过。 |
| UI-06 | 高／代码确认 | [RecordingPanel.tsx:179](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/tools/RecordingPanel.tsx#L179) `close()` 只拦截 `recording`，权限请求/停止期间关闭只卸载 UI，recorder hook 仍挂载。 | 关闭面板后可能继续录音、计时甚至上传，形成隐形麦克风。 | 关闭前主动取消 recorder；starting/stopping 期间禁用关闭或提供“取消录音”。权限未决时关闭后无流、无计时、无上传。 |
| UI-07 | 高／AX+代码确认 | [InkCanvasArea.tsx:416](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/components/InkCanvasArea.tsx#L416) 画布 `role="img"`、不可聚焦；AX 中只有“页面滚动区”可聚焦，没有对象层。 | 键盘用户无法逐项选择、编辑文字、移动/缩放/删除图片或文字；Ctrl+A 不能替代对象操作。 | 增加可聚焦语义对象层：Enter 编辑、方向键移动、Delete 删除、图片操作；全程无指针可编辑已有对象。 |
| UI-08 | 高／代码确认 | [PresentationOverlay.tsx:129](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/tools/PresentationOverlay.tsx#L129) 全局监听空格翻页，覆盖层无焦点陷阱；[PresentationOverlay.tsx:191](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/tools/PresentationOverlay.tsx#L191) 色球仅 16px。 | Tab 可进入背景，聚焦按钮时空格不能激活；触控色球过小。 | 复用 Modal 焦点陷阱并隔离背景；快捷键忽略交互控件；色球至少 24×24px。 |
| UI-09 | 高／代码确认 | [InknoteApp.tsx:223](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/InknoteApp.tsx#L223) Ctrl+S 不等待 `saveAll()` 结果就 toast；[operations.ts:28](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/io/operations.ts#L28) 插入图片忽略 `savePage(false)`。 | 离线/服务端失败时仍提示“已保存”，用户误信持久化。 | 等待保存结果，失败显示草稿/重试；断网时两种操作均无“已保存”。 |
| UI-10 | 高／代码确认 | [InknoteApp.tsx:421](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/InknoteApp.tsx#L421) 冲突“重新加载/另存”先 `clearConflict()`，无 loading/catch。 | 请求失败后冲突提示消失，本地与远端问题被掩盖。 | 请求期间禁用，成功后再清冲突，失败保留内容并提示重试。 |
| UI-11 | 高／代码确认 | [InknoteApp.tsx:429](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/InknoteApp.tsx#L429) 丢弃草稿直接执行；[RecordingPanel.tsx:221](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/tools/RecordingPanel.tsx#L221) 删除录音无确认。 | 不可逆数据丢失，且丢弃会删除本地恢复副本。 | 使用危险语义确认框，说明删除范围；取消时零删除，成功后状态反馈明确。 |
| UI-12 | 高／代码确认 | [InknoteApp.tsx:360](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/InknoteApp.tsx#L360) 只在 `!library` 时显示 error，`opening` 未消费；重命名/设置失败也缺少全局反馈。 | 库已加载后打开笔记失败看似无响应，标题可能长期保留未保存值。 | 打开 loading、全局 error+retry；失败时旧笔记状态明确，不出现伪成功。 |
| UI-13 | 中／代码确认 | [LibraryPanel.tsx:191](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/library/LibraryPanel.tsx#L191)、[RecordingPanel.tsx:41](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/tools/RecordingPanel.tsx#L41) 请求失败写空数组。 | 500/断网显示“无结果/没有录音”，无法区分空数据和故障。 | 独立 loading/error/retry，`role="alert"`；失败不显示空态文案。 |
| UI-14 | 中／代码确认 | [SettingsDrawer.tsx:62](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/panels/SettingsDrawer.tsx#L62) 是 tablist 但无 roving tabindex/方向键，非活动 tab 的 `aria-controls` 指向不存在面板；工具栏同样缺键盘模式。 | 键盘需逐项 Tab，方向键无效，ARIA 关系不完整。 | roving tabindex + 方向键/Home/End，controls 指向实际面板。 |
| UI-15 | 中／代码确认 | [ExportPdfDialog.tsx:63](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/io/ExportPdfDialog.tsx#L63) `onClose` 直接关闭，不设置 `cancelled`；重开重置取消标志。 | 导出中 ESC/遮罩关闭后任务继续，可能意外下载或并发导出。 | busy 时关闭=取消，或 `dismissible=false`；关闭后无下载、无重复任务。 |
| UI-16 | 中／代码确认 | [SettingsDrawer.tsx:60](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/panels/SettingsDrawer.tsx#L60) Drawer body 可滚，设置根只有 `flex-1`，内部 `overflow-y-auto` 未形成独立滚动。 | 长设置页出现双层滚动，章节导航跟着滚走。 | Drawer body 禁滚，设置根 `h-full min-h-0`；360×640 滚动时导航固定。 |
| UI-17 | 中／代码确认 | [PresentationOverlay.tsx:174](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/tools/PresentationOverlay.tsx#L174) 顶栏固定 44px，无滚动/换行；标注尺寸只在标注变化时重测。 | 窄屏顶栏压缩/溢出；旋转后既有标注坐标与显示尺寸不一致。 | 顶栏改可滚动分组；`ResizeObserver` 重算标注画布。 |
| UI-18 | 中／代码确认 | [InkPagesPanel.tsx:102](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/components/InkPagesPanel.tsx#L102) 页面操作仅 hover/focus-within 显示；[CropDialog.tsx:142](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/io/CropDialog.tsx#L142) 手柄 12×12px。 | 触屏找不到页面操作，裁剪手柄难按，邻近控件易误触。 | 粗指针常显操作；关键控件至少 24px、触屏建议 44px 命中区。 |
| UI-19 | 中／静态强嫌疑，视觉待验 | [InknoteApp.tsx:490](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/InknoteApp.tsx#L490) 空态不可滚，通用 [Empty](file:///E:/projects/cloudflare/inkstone/src/client/components/feedback.tsx#L105) 有 `min-h-[240px] py-16`；[hooks.ts:78](file:///E:/projects/cloudflare/inkstone/src/client/lib/hooks.ts#L78) 将粗指针短横屏归为 mobile。 | 844×390/667×375 无笔记时按钮可能被裁切。 | 短高度紧凑空态或允许滚动；真实横屏验证。 |
| UI-20 | 中／静态强嫌疑，视觉待验 | [InknoteApp.tsx:445](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/InknoteApp.tsx#L445) 桌面固定 282px 资料库、168px 页面栏，AI 默认约 380px；1180px 断点切换侧栏。 | 1179/1180px 边界画布骤窄，AI 全开时选择浮条必裁切。 | 按可用容器宽度决定侧栏/AI 底板；1179/1180/1366px 对照验证。 |
| UI-21 | 中／测量确认 | [LibraryPanel.tsx:126](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/library/LibraryPanel.tsx#L126)、[TemplateCenter.tsx:85](file:///E:/projects/cloudflare/inkstone/src/client/features/inknote/panels/TemplateCenter.tsx#L85) 深色纸固定白字。`#999999` 上 `#f8fafc` 实测 **2.72:1**，黑字为 7.37:1。 | 自定义灰纸封面首字母/模板标题低于 AA 4.5:1。 | 按实际对比度选择黑/白前景；灰纸用例达到 AA。 |

### 12.3 做得好的部分与不应误报项

- `AppTabHost` 挂载和常规 `h-full → min-h-0 flex` 高度链完整，没有发现主容器无故塌陷。
- 通用 Modal/Drawer 已提供宽度、最大高度和主体滚动约束；附件、导出、导入、模板弹窗未发现额外确定性问题。
- 欢迎 Modal 能将焦点移入关闭按钮；基础按钮语义和 ARIA 名称较好。
- 全局和 Inknote 均有 reduced-motion 处理；纸张/缩略图在暗色模式保持白色是内容语义。
- 颜色、坐标、比例、文字样式等动态内联值允许；静态颜色和硬编码圆角才需要整改。
- 裸 `<button>` 仍是原生语义元素，问题是项目控件一致性，不能一律报成可访问性违规。

### 12.4 UI 整改阶段

**阶段 U0：先恢复可达性与真实反馈（优先于新功能）**

1. 修 UI-01～UI-06：调色板 Portal、左侧工具栏滚动、专注退出、选择浮条、安全区、录音取消。
2. 修 UI-09～UI-12：保存结果、冲突保护、危险确认、打开 loading/error。
3. 增加组件级回归：三种工具栏布局、窄屏选择、录音 starting/stopping、离线保存、冲突失败。

**退出标准**：320/360px 下所有主要动作可达；专注模式可退出；录音关闭后无隐形流；断网/冲突不出现伪成功。

**阶段 U1：键盘、触控与响应式收口**

1. 修 UI-07/08/13～UI-21：对象键盘层、演示焦点、错误态、tab 键盘、导出取消、设置滚动、触控目标、对比度。
2. 建立容器查询/可用宽度策略，消除 1180px 断点突变。
3. 用 `ResizeObserver` 处理旋转和分栏尺寸变化。

**退出标准**：核心流程纯键盘可完成；Tab 不离开 Modal；24/44px 命中区；所有纸色前景达到 AA。

**阶段 U2：真实视口验收矩阵**

| 视口 | 必测状态 |
|---|---|
| 320×568、360×640、390×844 | 无笔记空态、资料库抽屉、页面抽屉、设置、录音、模板、选择浮条、调色板。 |
| 844×390、667×375 | 粗指针短横屏空态、工具栏、演示顶栏、安全区。 |
| 768×1024、1179×800、1180×800 | 平板侧栏切换、AI 全开、画布最小宽度、选择浮条。 |
| 1366×600、1440×900 | 左侧工具栏 20 收藏、顶部/底部工具栏、长设置滚动、演示。 |
| 深色模式 + 自定义纸色 | 封面/模板前景对比度、纸张内容语义、控件焦点环。 |

每个状态检查：无横向溢出、无动作裁切、无遮挡、焦点可见且归还、触控目标达标、错误/加载/空态可区分。

### 12.5 当前未完成的 UI 验证

- 打开本对话 Browser 面板后，补测 UI-01/02/04/05/17/19/20 的真实几何和截图。
- 用真实指针验证套索选择浮条、调色板、页面 hover 操作、裁剪手柄和录音权限未决关闭。
- 用 VoiceOver/NVDA 验证对象键盘层和 Modal 焦点循环。
- 在 iPhone 安全区模拟和 Android 触屏模拟下复查 UI-05/18。

## 13. 执行台账（fix/inknote-remediation）

- 基线 commit：`5399aced1a61e0dbcc7b7f800076d69bf0786ae4`
- worktree：`E:\projects\cloudflare\inkstone-inknote-remediation`
- 规则：每项完成后运行相关测试/门禁，并用外部浏览器验证；提交 commit 后立即把该项标为 `[x]` 并记录 commit 与验证结果。未完成项不得勾选。

### 13.1 P0 数据安全

- [x] P0-01 撤销/重做落库（`f625243ba`；24 项相关测试、类型检查、外部浏览器 rev 2→3→4→5→6 与刷新一致）
- [x] P0-02 跨标签刷新不打断笔画（`d4dc985e1`；引擎测试、类型检查、外部双标签 A 笔画 rev 1→2 通过）
- [x] P0-03 异步图片编辑不串页（`05a29c331`；2 项 store 测试、类型检查、外部浏览器活动页隔离/历史归属通过）
- [x] P0-04 导出预载媒体并报告缺页（`149c00ba3`；6 项导出测试、类型检查、外部浏览器正常下载/缺媒拒绝通过）
- [x] P0-05 快照原子恢复（`a7796b3b6`；11 项快照测试含故障注入、类型检查、外部浏览器正常恢复通过）
- [x] P0-06 备份校验、配额与往返数据（`1d0973376`；8 项备份测试、类型检查、真实导入 API SVG 400 通过）
- [x] P0-07 丢弃草稿回滚（`2adf982aa`；store 测试、类型检查、外部浏览器注入 500 后忽略草稿通过）
- [x] P0-08 自动快照按标签保留（`10ac3001e`；11 项快照测试、类型检查、外部浏览器 10 manual/0 auto UI 通过）

### 13.2 P1 数据完整性与资源约束

- [x] P1-01 元数据 CAS 与结构操作 lease（`96c922f06`；11 项页面测试、类型检查、真实 API 旧 rev 409 通过）
- [x] P1-02 录音配额、事件 schema 与资产行清理（`ddb3ae0a5`；3 项录音测试、类型检查、真实 API 201/400/清理通过）
- [x] P1-03 共享音频引用保护（`ddb3ae0a5`；共享音频集成测试通过）
- [x] P1-04 purge 清理资产/timeline（`56a4c92bc`；13 项快照测试、类型检查、真实 API purge 后 404 通过）
- [x] P1-05 prune/save 引用 lease（`6c513fa20`；37 项服务端回归、eslint、源码/tests 类型检查通过；锁竞争 409/失败释放测试与外部 Chrome prune 200→purge 404 通过）
- [x] P1-06 长录音流式峰值（`1671dfc05`；5 项相关测试、hooks/eslint、源码/tests 类型检查通过；外部 Chrome 合成音频 5 次采样/归一化峰值/decodeAudioData 0 通过）
- [x] P1-07 引擎层序/手势/橡皮/旋转/时间线（`a16d122d2`；77 项相关测试、eslint、源码/tests 类型检查通过；外部 Chrome 底层形状保留、三指重做、图片旋转 90° 通过）
- [x] P1-08 错误态与保存失败反馈（`b3755ac49`；12 项相关测试、i18n/hooks/eslint、源码/tests 类型检查通过；外部 Chrome 搜索/录音失败重试、快照错误态与保存失败不报成功通过）
- [x] P1-09 增量历史与缩略图失效（`bfefe5522`；57 项相关测试、eslint/hooks、源码/tests 类型检查通过；外部 Chrome 缩略图更新、500k 点追加 63.1ms、500 页渲染 207.9ms 通过）
- [x] P1-10 画布/演讲层键盘与焦点（`8951cab0d`；42 项相关测试、i18n/hooks/a11y/eslint、源码/tests 类型检查通过；外部 Chrome 键盘选择/编辑/移动/删除/撤销、标题焦点环、演讲焦点循环与归还通过）
- [x] P1-11 快照资产引用保护（`56a4c92bc`；sidecar 格式修复、真实 prune/restore 后资产 200 通过）
- [x] P1-12 字节统计与回收站校验（`96c922f06`；规范化字节测试、真实 API 回收站 404 通过）
- [x] P1-13 多语句原子性与 note 级 undo（`c404d294f`；30 项相关测试、i18n/hooks/a11y/eslint、源码/tests 类型检查通过；替换批次失败回滚与外部 Chrome 撤销仅 1 次 replace/0 次逐页写、7 页顺序恢复通过）
- [x] P1-14 seed 并发、UTC 标题与 i18n（`51ad40127`；8 项相关测试、i18n/hooks/eslint、增量全量源码/tests 类型检查通过；外部 Chrome 中文默认名称与本地时间标题验收通过。强制全量类型检查两次因环境负载 10 分钟超时，最终以增量全量检查通过）
- [x] P1-15 图片插入历史与宽高比（`745398929`；16 项相关测试、eslint/hooks、源码/tests 类型检查通过；外部 Chrome 400×100 图片比例 4、rev 1→2、撤销 0、重做 1/rev 4 通过）
- [x] P1-16 上传错误类型与冲突状态（`b3755ac49`；上传 400/网络 0 类型测试、冲突 store 测试通过；外部双标签 rev 2→3 后显示“此页已在别处修改”而非已保存）
- [x] P1-17 离线草稿持久化与重试（`8b2381f1e`；6 项 store 测试、类型检查、外部浏览器 IndexedDB 恢复/删除通过）
- [x] P1-18 自动备份失效可见、手动限流、usage（`dece163a5`；27 项相关测试、i18n/hooks/eslint、源码/tests 类型检查通过；外部 Chrome 500 横幅/重试恢复、快照列表与 usage 15,700 字节一致、设置页显示通过）

### 13.3 UI U0/U1

- [x] UI-01 调色板 Portal/裁切（`e5960a346`；6 项工具栏测试、类型检查、外部浏览器 fixed/body/视口内通过）
- [x] UI-02 左侧工具栏滚动（`e5960a346`；外部浏览器 clientHeight 831/scrollHeight 1139 通过）
- [x] UI-03 专注模式退出（`c36378028`；外部 Chrome 360px 进入后可见“退出专注”并一键返回）
- [x] UI-04 窄屏选择浮条（`c36378028`；外部 Chrome 360px 浮条 left 57.4/right 350.6，末按钮 right 346，全部在视口内）
- [x] UI-05 安全区（`c36378028`；根节点与标签栏接入 safe-area，外部 Chrome 360px 标签栏 32px、无溢出）
- [x] UI-06 录音关闭竞态（`c36378028`；8 项录音 hook 测试含 starting 取消，外部 Chrome 关闭后面板消失且音轨 ended）
- [x] UI-07 画布对象键盘层（`8951cab0d`；外部 Chrome 无指针完成文字选择、Enter 编辑、方向键移动、Delete 删除与撤销通过）
- [x] UI-08 演示焦点/空格/触控（`8951cab0d`；外部 Chrome 背景 inert、焦点在层内、Tab 循环、按钮空格不翻页、舞台空格翻页、色球 24px、关闭焦点回“更多”通过）
- [x] UI-09 保存失败不伪成功（`c36378028`；saveAll 结果测试通过，外部 Chrome 离线 Ctrl+S 仅提示“保存失败”）
- [x] UI-10 冲突保护状态（`c36378028`；外部 Chrome 重新加载 500 后冲突横幅与本地草稿均保留，并提示服务器错误）
- [x] UI-11 危险操作确认（`c36378028`；外部 Chrome 丢弃草稿显示危险确认，取消后草稿保留；录音删除接入确认）
- [x] UI-12 打开 loading/error（`c36378028`；外部 Chrome 延迟 GET 期间显示 loading，失败后显示全局错误与重试）
- [x] UI-13 请求失败不伪装空态（`b3755ac49`；外部 Chrome 搜索/录音 500 均显示错误而非空态）
- [x] UI-14 tablist/toolbar 键盘（`442b65dce`；8 项相关测试、类型检查、a11y/hooks/eslint 通过；外部 Chrome 工具方向键与设置 Arrow/Home/End 通过）
- [x] UI-15 PDF 导出关闭取消（`c36378028`；外部 Chrome 导出中 ESC 不关闭，取消后提示“已取消导出”且保留对话框）
- [x] UI-16 设置抽屉滚动（`442b65dce`；外部 Chrome 360×400 主体 scrollTop 286、scrollHeight 642、导航 top 恒为 44）
- [x] UI-17 演示顶栏/旋转适配（`2bc4b3844`；外部 Chrome 667px 顶栏 scrollWidth 696、退出可达，旋转 667→844 后标注画布 635→812）
- [x] UI-18 触控目标与 hover 操作（`2bc4b3844`；外部 Chrome 粗指针页面操作 opacity 1、页面/裁剪手柄计算尺寸均 24px）
- [x] UI-19 短横屏空态（`e6f4fea06`；外部 Chrome 844×390 空态 clientHeight 310/scrollHeight 416，新建按钮可见）
- [x] UI-20 1180px 断点/画布宽度（`e6f4fea06`；外部 Chrome 1179/1180 均 860px 画布且侧栏收起，1366 展开，AI 打开自动收起）
- [x] UI-21 自定义纸面前景对比度（`e6f4fea06`；对比度单测通过，外部 Chrome #999 纸面 rgb(17,24,39) 实测 6.23:1）

### 13.4 性能与规范债

- [x] PERF-01 保存热路径去 SUM/ownerOf（`d6a03ae56`；普通创建不再全库查 owner，字节数在页租约内用 content_bytes 差值更新；测试/类型/外部 Chrome rev 1→2）
- [x] PERF-02 页面资产引用表（`061f4c757`；触发器维护引用、迁移 565 回填旧库，删除/清理不再扫描正文；13 项资产测试与外部 Chrome 409→200 通过）
- [x] PERF-03 raster 复用与图片缓存清理（`d6a03ae56`；引擎销毁 clearImageCache，相关测试/类型/构建通过）
- [x] PERF-04 coalesced/predicted/tilt（`061f4c757`；合并样本落库、预测点仅绘制、tx/ty 持久化；44 项引擎测试与外部 Chrome 回读通过）
- [x] PERF-05 页面格式 v2 评估（先量收益）（`d6a03ae56`；实测 p50 29,790B、p95 29,970B、gzip p50 10.0%，远低于 1.8MB/35% 阈值，保留 v1）
- [x] CODE-01 删除死代码/空 CSS/旧 TTS（`d6a03ae56`；删除 3 个空 CSS 与 TTS 队列，comments 门禁通过）
- [x] CODE-02 修复 37 处 `as never`（`d6a03ae56`；shape 标签键与模板 MessageKey 收敛，类型/测试通过）
- [x] CODE-03 硬编码/静态内联样式/token（`676a2b4eb`；静态光标/缩进/字重/宽度改工具类，裁剪遮罩接 `--scrim`；54 项 UI 测试、类型、eslint、build 通过，外部 Chrome 页面框 860×1113、比例 816/1056）
- [x] CODE-04 拆分 store 职责（`d466b53d6`；迁出状态契约、封面生成、自动备份，公共 API 不变；12 项回归测试、类型、eslint、comments、build 通过，外部 Chrome 连续保存封面 URL 刷新）
- [x] CODE-05 UI 组件与 tablist/reduced-motion 收口（复核：底部工具条语义为 toolbar，设置为 tablist，全局 reduced-motion 与画布降级均已存在；相关 UI/a11y 测试通过）

### 13.5 P2 收口

- [x] P2-01 搜索总数超过扫描窗口不准（`d6a03ae56`；UNION 后 COUNT(*)，>100 结果测试通过）
- [x] P2-02 新写入正文 Unicode 大小写折叠（`d6a03ae56`；ÉCOLE/école 测试通过）
- [x] P2-03 助手信任客户端正文（`d6a03ae56`；从 D1 重读页面、标题、笔记本并钳制页数，跨租户/回收站测试通过）
- [x] P2-04 AVIF 像素与嵌套校验（`d6a03ae56`；ispe 尺寸、40MP、深度上限，640×480/7000×7000/深嵌套测试通过）
- [x] P2-05 导入解析预算（`10770ba0f`；解析前 64MB 上限，逐页生成语句并清空原始 pages/assets 数组；6 项备份测试通过）
- [x] P2-06 封面 URL 版本与封面刷新（`1af18241a`；封面 URL 带 v、笔记 rev/updated_at 随更新，内容版本变化后重生成；外部 Chrome 两次封面 URL 不同且 noteCover 等于第二次）
- [x] P2-07 dropped 计数与保存响应回报（`1af18241a`；无效点计入 dropped，API 返回且客户端 Toast；外部 Chrome dropped=1）
- [x] P2-08 删除页/失败文案（`1af18241a`；删除页专用危险确认，页面操作失败均 Toast；外部 Chrome 中文确认文案通过）
- [x] P2-09 硬编码字符串与限额（`10770ba0f`；导出/导入/历史错误接入 i18n，封面/导入/页面尺寸限额具名化；外部 Chrome 中文错误通过）
- [x] P2-10 ownerOf 存在性预言（`10770ba0f` 后由 `578c18eb4` 收口；删除 ownerOf，客户端 ID 按全局唯一语义处理：同账号幂等、跨账号 409，D1 批次内条件插入防并发碰撞；并发与迁移测试通过）
- [x] P2-11 租约日志脱敏（`1af18241a`；锁键 SHA-256 后入日志，故障注入测试通过）

### 13.6 主流功能

- [x] G-01 手写识别/搜索（`0f46bc9b1`；本地 TextDetector 识别、ocrText 修正/清空并进入搜索索引；68 项测试、类型、i18n、comments、hooks、a11y、build 通过，外部 Chrome 修正后搜索 total=1）
- [x] G-02 PDF 矢量文本层/页面管理（`47f92e785`；导入时保留原 PDF、逐页写入 searchOnly 文本层并接入搜索，来源资产受清理保护且纳入快照/备份；94 项测试、typecheck/typecheck:tests、eslint、i18n、comments、hooks、a11y、build 通过，外部 Chrome 原件 200 application/pdf、隐藏文本与搜索 total=1 均通过）
- [x] G-03 完整离线库（`f67a86ea9`；按账号 IndexedDB 缓存资料库、笔记、页面资产与录音，离线建页使用 26 位稳定 ID 重放，同内容 409 视为幂等成功；107 项测试、typecheck/typecheck:tests、eslint、i18n、comments、hooks、a11y、build 通过，外部 Chrome 断网冷刷新、PDF 画布哈希一致、离线建页笔画重连后 pageCount=2/rev=2/1 笔、录音 blob 播放均通过）
- [x] G-04 墨迹质量（`061f4c757`；coalesced/predicted/tilt 已接入，44 项引擎测试与外部 Chrome 倾斜角回读通过）
- [x] G-05 无限画布（裁定暂缓；固定页模型与无限文档是不同交互范式，需独立用户研究证明首要需求后再立项）
- [x] G-06 分享与协作（`89b1e231d`；哈希 token 查看/编辑角色、撤销/过期、公开 no-store 投影与引用资产代理，编辑复用页级 CAS；43 项测试、typecheck/typecheck:tests、eslint、i18n、comments、hooks、a11y、build 通过，外部 Chrome 查看权限 403、编辑保存 rev=2、撤销后 404/no-store）
- [x] G-07 单篇版本历史（`cc6344167`；独立版本表、50 篇上限、CRUD/危险确认恢复，复用 note lease 与原子替换；版本/schema/备份回归测试通过，外部 Chrome 保存多个版本并恢复正文）
- [x] G-08 书写辅助/扫描增强（`c84396fab`；自动边缘检测、四点透视矫正、灰度去阴影与增强开关；8 项测试、类型、i18n、comments、hooks、a11y、build 通过，外部 Chrome 400×300→308×218）
- [x] G-09 选中内容自由变换（`18a8c2a93`；混合选择统一旋转、改色、改线宽，文本/图片任意角度与旋转边界；85 项测试、类型、i18n、comments、build 通过，外部 Chrome 90°/ff0000/4.5 落库）
- [x] G-10 链接/书签（`bf70306e4`；跨笔记出链、反向链接、页书签与跳转，服务端校验租户和页面归属；12 项测试、类型、i18n、comments、hooks、a11y、build 通过，外部 Chrome 书签/出链/反链通过）
- [x] G-11 贴纸/形状填充（`583d2da9f`；封闭形状 fill 往返/渲染/预览，贴纸 PNG 资产与 sticker 标签；78 项测试、类型、i18n、comments、build 通过，外部 Chrome rect/fill 与 ⭐ 落库）
- [x] G-12 录音转写/关键词定位（`911c13c46`；浏览器语音识别最终片段写入时间线，面板搜索并跳转音频/页面；25 项测试、类型、i18n、comments、hooks、a11y、build 通过，外部 Chrome 转写与 Graph 筛选通过）
- [x] G-13 笔记加密/锁定（`5cfa4cb16`；客户端 PBKDF2/AES-GCM 加密整篇标题与页面，服务端锁定后只存密文并清正文/搜索，快照/备份排除，解锁查看保留内存会话、解锁编辑恢复明文；59 项测试、typecheck/typecheck:tests、eslint、i18n、comments、hooks、a11y、build 通过，外部 Chrome 错误密码拒绝、正确解锁查看、解锁编辑 rev=3 与搜索恢复通过）
- [x] G-14 公式识别/闪卡/学习模式（`85aee7c19`；选区 OCR 后校正 TeX 并支持手动输入，独立闪卡表与 SM-2 调度，KaTeX 正反面渲染、来源跳转、备份/快照覆盖；85 项测试、typecheck/typecheck:tests、eslint、i18n、comments、hooks、a11y、build 通过，外部 Chrome 插入 `$x+1$`、公式卡 KaTeX=2、复习后 interval=1/reviews=1）

### 13.7 提交与验证记录

- 2026-11-29：建立 worktree 与台账；基线 `5399aced1`。
- 2026-11-29：P0-01 完成，commit `f625243ba`；相关测试 24/24、类型检查、外部浏览器撤销/重做/刷新通过。
- 2026-11-29：P0-02 完成，commit `d4dc985e1`；引擎测试、类型检查、外部双标签 A 笔画 rev 1→2 通过。
- 2026-11-29：P0-03 完成，commit `05a29c331`；store 测试、类型检查、外部浏览器活动页隔离与历史归属通过。
- 2026-11-29：P0-07 完成，commit `2adf982aa`；store 测试、类型检查、外部浏览器注入 500 后忽略草稿通过。
- 2026-11-29：P0-08 完成，commit `10ac3001e`；11 项快照测试、类型检查、外部浏览器 10 manual/0 auto UI 通过。
- 2026-11-29：P0-05 完成，commit `a7796b3b6`；故障注入回滚测试、类型检查、外部浏览器正常恢复通过。
- 2026-11-29：P0-04 完成，commit `149c00ba3`；6 项导出测试、类型检查、外部浏览器正常下载/缺媒拒绝通过。
- 2026-11-29：UI-01/02 完成，commit `e5960a346`；工具栏测试、类型检查、外部浏览器调色板与侧栏滚动通过。
- 2026-11-29：P0-06 完成，commit `1d0973376`；8 项备份测试、类型检查、真实导入 API SVG 400 通过。
- 2026-11-29：P1-17 完成，commit `8b2381f1e`；6 项 store 测试、类型检查、外部浏览器 IndexedDB 恢复/删除通过。
- 2026-11-29：P1-01/P1-12 完成，commit `96c922f06`；11 项页面测试、类型检查、真实 API CAS/回收站通过。
- 2026-11-29：P1-02/03 完成，commit `ddb3ae0a5`；3 项录音测试、类型检查、真实 API 校验/清理通过。
- 2026-11-29：P1-04/11 完成，commit `56a4c92bc`；13 项快照测试、类型检查、真实 API prune/restore/purge 通过。
- 2026-11-29：P1-14/06/05/08/16/15/10/18/13/07/09 依次完成，commit `51ad40127`、`1671dfc05`、`6c513fa20`、`b3755ac49`、`745398929`、`8951cab0d`、`dece163a5`、`c404d294f`、`a16d122d2`、`bfefe5522`；各项测试、类型检查与外部浏览器证据见 13.2。
- 2026-11-29：UI-03～06/09～21 分批完成，commit `c36378028`、`442b65dce`、`2bc4b3844`、`e6f4fea06`；外部 Chrome 覆盖键盘、触控、旋转、冲突、录音、PDF 取消和响应式矩阵。
- 2026-11-29：UI 像素矩阵完成；外部 Chrome 覆盖 320×568、360×640、390×844、844×390、667×375、768×1024、1179×800、1180×800、1366×600、1440×900，document/app/header 横向溢出均为 0，并复查三张代表截图。
- 2026-11-29：PERF-01/03/05、CODE-01/02、P2-01～04 完成，commit `d6a03ae56`；相关 38 项测试、typecheck/typecheck:tests、eslint、comments、build 通过；外部 Chrome 保存 rev 1→2、搜索 total 1、AVIF 640×480、savedState=saved。
- 2026-11-29：PERF-02/04 完成，commit `061f4c757`；67 项相关测试、typecheck/typecheck:tests、eslint、comments、build 通过；外部 Chrome 引用资产删除 409、解除引用后 200、tx=15/ty=-10 原样回读且控制台无错误。
- 2026-11-29：P2-06/07/08/11 完成，commit `1af18241a`；47 项相关测试、typecheck/typecheck:tests、eslint、i18n、build 通过；外部 Chrome 封面版本变化、dropped=1、删除页危险确认文案通过且控制台无错误。
- 2026-11-29：P2-05/09/10 完成，commit `10770ba0f`；29 项相关测试、typecheck/typecheck:tests、eslint、i18n、comments、build 通过；外部 Chrome 中文导出错误通过，跨租户同 ID 由单测覆盖（预览注册已关闭）。
- 2026-11-29：CODE-03/05 完成，commit `676a2b4eb`；54 项 UI 测试、typecheck/typecheck:tests、eslint、build 通过；外部 Chrome 页面框 860×1113、比例 816/1056。
- 2026-11-29：CODE-04 完成，commit `d466b53d6`；12 项回归测试、typecheck/typecheck:tests、eslint、comments、build 通过；外部 Chrome 连续两次保存后封面 URL 从 v=1795974474562 刷新到 v=1795974505898。
- 2026-11-29：G-04/G-11 完成，G-05 裁定暂缓；G-11 commit `583d2da9f`，78 项测试、typecheck/typecheck:tests、eslint、i18n、comments、build 通过；外部 Chrome rect fill=#1e293b、sticker=⭐ 落库且控制台无错误。
- 2026-11-29：G-09 完成，commit `18a8c2a93`；85 项测试、typecheck/typecheck:tests、eslint、i18n、comments、build 通过；外部 Chrome 混合选择 90°、#ff0000、线宽 4.5 落库且控制台无错误。
- 2026-11-29：G-07 完成，commit `cc6344167`；版本/schema/备份回归、typecheck/typecheck:tests、eslint、i18n、comments、hooks、a11y、build 通过；外部 Chrome 保存多个版本并危险确认恢复正文。
- 2026-11-29：G-12 完成，commit `911c13c46`；25 项测试、typecheck/typecheck:tests、eslint、i18n、comments、hooks、a11y、build 通过；外部 Chrome 转写面板与 Graph 关键词筛选通过且控制台无错误。
- 2026-11-29：G-08 完成，commit `c84396fab`；8 项测试、typecheck/typecheck:tests、eslint、i18n、comments、hooks、a11y、build 通过；外部 Chrome 透视扫描图增强后由 400×300 输出为 308×218 背景页。
- 2026-11-29：G-10 完成，commit `bf70306e4`；12 项测试、typecheck/typecheck:tests、eslint、i18n、comments、hooks、a11y、build 通过；外部 Chrome 当前页书签 1、出链 1、目标笔记反链可见且控制台无错误。
- 2026-11-29：G-01 完成，commit `0f46bc9b1`；68 项测试、typecheck/typecheck:tests、eslint、i18n、comments、hooks、a11y、build 通过；外部 Chrome 识别文本修正为 after recognition 后搜索 total=1。
- 2026-11-30：G-02 完成，commit `47f92e785`；94 项测试、typecheck/typecheck:tests、eslint、i18n、comments、hooks、a11y、build 通过；外部 Chrome 真实导入 PDF，原资产返回 200 application/pdf/%PDF-1.4，逐页 searchOnly 文本落库，搜索 total=1，打开原 PDF 按钮可见。
- 2026-11-30：G-03 完成，commit `f67a86ea9`；107 项测试、typecheck/typecheck:tests、eslint、i18n、comments、hooks、a11y、build 通过；外部 Chrome 生产 bundle 断网冷刷新仍由 Service Worker 打开两页笔记，PDF 画布在线/离线哈希均为 2533703173，离线建页与笔画重连后 pageCount=2、rev=2、strokes=1、pending/drafts 清空，离线录音列表与 blob 播放通过。
- 2026-11-30：G-06 完成，commit `89b1e231d`；43 项测试、typecheck/typecheck:tests、eslint、i18n、comments、hooks、a11y、build 通过；外部 Chrome 公开查看链接无编辑控件且写入 403，编辑链接添加文字保存后拥有者页 rev=2，撤销链接立即返回 404/no-store。
- 2026-11-30：G-13 完成，commit `5cfa4cb16`；59 项测试、typecheck/typecheck:tests、eslint、i18n、comments、hooks、a11y、build 通过；外部 Chrome 锁定后 API 仅返回 memoenc:v2 密文、页正文清空且搜索 total=0，错误密码被拒，正确密码解锁查看与解锁编辑后 note/page rev=3。
- 2026-11-30：G-14 完成，commit `85aee7c19`；85 项测试、typecheck/typecheck:tests、eslint、i18n、comments、hooks、a11y、build 通过；外部 Chrome 无 TextDetector 时手动校正并插入 `$x+1$`，闪卡正反面 KaTeX 渲染，良好复习后 intervalDays=1、reviews=1。
- 2026-11-30：最终全量回归发现跨账号客户端笔记 ID 可并发创建；commit `578c18eb4` 改为同账号幂等、跨账号 409，并在 D1 批次内用全局存在性条件插入原子拒绝碰撞。三项 Inknote 迁移顺延为 565–567，避开主仓已占用的 511–564；library/assets/lock/schema 定向 82 项通过，typecheck、typecheck:tests、eslint 与 build 通过。全量 12 分片仍待最终汇总。
- 2026-11-30：最终全量回归发现裁剪拖动容器嵌套四个按钮；commit `882ad371e` 将拖动层与角柄拆为兄弟节点。控件守护 18/18、类型检查通过；外部 Chrome 验证拖动、缩放、280×210 PNG 产物像素和 390×844 窄屏布局。

### 13.8 最终回归收口

- [x] 跨账号客户端笔记 ID 碰撞（`578c18eb4`；跨账号并发仅一个成功、另一个 409，同账号并发均成功且仅一页；迁移 565–567 与非唯一索引测试通过）
- [x] 裁剪弹窗拖动容器嵌套控件（`882ad371e`；控件守护 18/18 通过；外部 Chrome 拖动 40/30→60/40、右下缩放 320×240→280×210，产物 PNG 280×210 且中心像素为绿色，390×844 窄屏无横向溢出、四角柄完整可见）
- [ ] 全量 12 分片最终汇总（进行中）

## Sources

- [Goodnotes PDF Annotation](https://www.goodnotes.com/features/pdf-annotation)
- [Notability Pricing / Features](https://notability.com/pricing)
- [Apple Support: Search your notes on iPad](https://support.apple.com/en-ge/guide/ipad/ipad64863a98/17.0/ipados/17.0)
- [Microsoft Support: OneNote 脱机工作](https://support.microsoft.com/zh-cn/office/%E5%9C%A8-microsoft-onenote-for-ipad-%E6%88%96-onenote-for-iphone-%E4%B8%AD%E8%84%B1%E6%9C%BA%E5%B7%A5%E4%BD%9C-d75e8b4d-fd37-4fd7-afbf-4ec285fe76c3)
- [Apple Support: Notes 链接](https://support.apple.com/zh-sg/guide/notes/apde615d29c2/mac)
