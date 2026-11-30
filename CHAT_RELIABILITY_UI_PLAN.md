# Inkstone Chat / Assistant 深度分析与整改计划

> 审计日期：2026-11-25  
> 执行分支：`fix/chat-reliability-ui`，worktree：`E:/projects/cloudflare/inkstone-chat-reliability-ui`  
> 执行基线：`5399aced1a61e0dbcc7b7f800076d69bf0786ae4`。审计起点为 `21c4a5a1`；期间聊天 UI、ESLint/Stylelint 与公开入口均有新提交，本报告按读取时工作区复核，不把旧快照结论当现状。  
> 执行纪律：每完成一个任务必须通过相关测试/类型/lint，提交 commit 后立即更新本台账；UI 任务必须用外部浏览器验证并记录截图/结果。  
> 性质：审计 + 执行计划。附件外部报告已逐条核验，真实项合并，错误计数/过度结论已纠正。

---

## 0. 执行台账

> 状态：`[ ]` 未开始，`[~]` 进行中，`[x]` 已完成并提交，`[!]` 阻塞。每次提交后必须更新对应行。

### 0.1 聊天正确性

- [x] C-01 队列跨会话误投（`df393be81`）
- [x] C-02 附件/工具/范围跨会话残留（`df393be81`）
- [x] C-03 首帧前停止误删新租约（`df393be81`）
- [x] C-04 fork 复制待审批动作（`8eefeb137`）
- [x] C-05 重试删除旧答案丢失窗口（`8eefeb137`）
- [x] C-06 工具裁剪标记读回丢失（`8eefeb137`）
- [x] C-07 删除响应覆盖新会话（`df393be81`）
- [x] C-08 备份丢聊天附件（`0aebcfca9`）
- [x] C-09 临时会话 purge 留附件/子表（`8eefeb137`）
- [x] C-10 同毫秒分页合并丢消息（`53eb99d87`）
- [x] C-11 重复导入复活已删消息（`d607f5547`）
- [x] C-12 停止后工具残留 running（`8eefeb137`）
- [x] C-13 答案版本元数据不完整（`99b99188a`）
- [x] C-14 fork/删除/批量删除非原子（`8eefeb137`）
- [x] C-16 长答案续写崩溃丢失（`8eefeb137`）
- [x] C-17 done 后租约占用导致 409（`df393be81`）
- [x] C-18 队列发送失败丢文（`df393be81`）
- [x] C-19 路由内部异常不记录（`e668d2146`）
- [x] C-20 服务端错误国际化不完整（`b6826296a`）

### 0.2 安全与成本

- [x] S-01 远端响应体真实上限与全链路超时（`07261b5ce`）
- [x] S-02 reader-index/realtime 统一 AI 配额（`71ec567d5`）
- [x] S-03 附件总量配额与 URL 超时（`7c789368c`，URL 超时见 `07261b5ce`）
- [x] S-04 备份导入安全白名单（`cb9fed1be`，定向用例通过）
- [x] S-05 提示注入出口与敏感写工具（`7ba0694`）
- [x] S-06 审批重放重查工具状态（`4e66deec2`）
- [x] S-07 Key reveal step-up 与注释契约（`ab9c8726c`）
- [x] S-08 解密失败显式报错（`22c9241f1`）
- [x] S-09 MCP SSRF 内层对齐（`f9c361200`，20 用例通过）

### 0.3 性能与架构

- [x] F-01 MCP 有界并发/取消/超时（`63b48f07d`）
- [x] F-02 SSE 背压（`23cfd40ae`）
- [x] F-03 会话读并行/版本批量/删除 batch（`31ed50a3a`；版本计数已在单条 SQL，删除 batch 见 `8eefeb137`）
- [x] F-04 长会话渲染基准与优化（`bd6087d6c`）
- [x] F-05 向量/会话索引基准与优化（`107df740a`）
- [x] F-06 模块拆分与循环依赖门禁（`e5ec0f397`）
- [x] F-07 租约草稿节流与查询预算（`dc3f9bcbe`）
- [x] F-08 runId 事件日志与断线重连（`c93fad234`）

### 0.4 UI/UX

- [x] UI-01 窄屏顶栏溢出（`364a825a4`，Chrome 320/375px 验证）
- [x] UI-02 字符计数逐键 live region（`364a825a4`）
- [x] UI-03 多模型窗格无条件置底（`364a825a4`）
- [x] UI-04 编辑/重命名失败丢草稿（`364a825a4`）
- [x] UI-05 dock 丢弃 send 结果（`364a825a4`）
- [x] UI-06 会话搜索失败伪空态/旧结果（`364a825a4`）
- [x] UI-07 滑块请求风暴（`364a825a4`）
- [x] UI-08 trigger 查询失败伪空态（`364a825a4`）
- [x] UI-09 dock bootstrap 永久 spinner（`364a825a4`）
- [x] UI-10 上传取消不中止/孤儿对象（`364a825a4`）
- [x] UI-11 手机日志宽表操作（`364a825a4`）
- [x] UI-12 chatScale 裁切风险（Chrome 70/100/150% 验证无裁切；150% 移动端 composer 较高，记录为体验限制）

### 0.5 产品补全

- [x] P-01 可恢复备份（附件/脱敏配置/知识库/MCP）（`398e0b0d0`，`40082543f`）
- [x] P-02 后台续跑与跨设备深度研究（`9cb43cc14`，`2c33aae56`）
- [x] P-03 消息级分支 DAG/树导航（`e19184b49`）
- [x] P-04 会话搜索质量（`edabd5f68`）
- [x] P-05 安全产物预览（`ee58ab8ed`）
- [x] P-06 数据/代码产出评估与最小实现（`cac84e782`）
- [x] P-07 桌面集成与只读浏览（`4ca36ee92`）
- [x] P-08 视频理解能力表（38 条附件边界用例通过）

> P-06 采用现有 QuickJS `code_execute`（2s/32MB/无网络与 I/O）并补齐代码结果、Markdown 产物下载；不引入 Pyodide、外部沙箱或通用 Office/ZIP 生成。P-05 仅声明并执行 Markdown 预览，不执行 HTML/React。
>
> P-07 以 PWA shortcuts 交付“打开助手 / Quick Ask”桌面入口；只读浏览继续使用现有分享页。自治浏览器 Agent 会引入 SSRF、凭据与提示注入面，本轮不实现，也不以桌面壳包装掩盖该边界。
>
> P-04 使用 SQLite 字面量匹配和精确标题→标题子串→来源笔记→消息正文四级排序，保留 pinned 优先与 keyset 分页；不引入聊天 FTS5/BM25，避免在未证明需要时增加同步与存储成本。
>
> P-01 由 C-08 附件字节备份与配置 v2 共同交付：知识库/MCP 定义可恢复并重映射项目引用，Provider/MCP 凭据与 OAuth 状态永不导出，自定义参数整体省略；还原的 MCP 服务器停用且为 `ask`，工具/日志/隐私设置保留当前账号基线。
>
> P-03 采用“消息锚定 fork DAG”：复制型会话分支记录源消息与复制目标，消息行提供分支菜单，父/兄弟栏定位到对应消息；默认上下文仍走单一线性路径，不在同一会话内并行渲染多条路径。
>
> P-02 由 F-08 的单回合后台续跑与服务端研究记录共同交付：深度研究的计划、已完成发现、报告和失败步骤可按更新时间跨设备合并，失败同步有可见重试。多步研究仍由打开它的标签驱动，不宣称具备无人值守服务器编排。

### 0.5.1 多模态能力表

| 输入 | OpenAI 兼容 | Anthropic Messages | Gemini | 当前契约 |
|---|---|---|---|---|
| 文本 | 是 | 是 | 是 | 所有聊天协议 |
| 图片 | 是 | 是 | 是 | 模型 `vision` 与协议请求构造共同决定 |
| 音频 | `input_audio`，wav/mp3 | 否 | 否 | 仅 OpenAI 兼容线且模型勾选 `audio` 时上传 |
| 视频 | 否 | 否 | 否 | 不展示无效勾选；上传后明确不可读并保留下载/移除 |
| 实时语音 | OpenAI 兼容 / ModelBest 中继 | 否 | 否 | 独立实时会话，不计入普通附件能力 |

### 0.6 当前验证基线

- [x] 依赖安装（`npm ci`，892 packages）
- [x] 类型检查（源码 + tests，exit 0）
- [x] 聊天定向测试（29 文件 / 483 用例，exit 0）
- [x] Worker 数据完整性回归（`assistant-routes` 247 用例，exit 0；源码/测试类型、ESLint、注释门禁通过）
- [x] 同毫秒分页回归（`assistant-thread-merge` 2 用例，exit 0；测试类型、ESLint、注释门禁通过）
- [x] 重复导入回归（`assistant-session-import` 24 用例、schema convergence 25 用例，exit 0；源码/测试类型、ESLint、注释门禁通过）
- [x] 答案版本快照回归（`assistant-routes` 248 用例，exit 0；源码/测试类型、ESLint、注释门禁通过）
- [x] 备份附件回归（`assistant-routes` 249 用例，exit 0；覆盖字节往返、缺字节降级、临时附件排除；类型/lint/注释门禁通过）
- [x] 内部异常日志回归（日志脱敏 2 用例 + 流式注入 1 用例，exit 0；类型/lint/注释门禁通过）
- [x] 助手错误本地化回归（动态参数/未知回退/路由边界 3 用例，exit 0；类型/lint/i18n/注释门禁通过）
- [x] 远端边界回归（MCP 22、搜索 30、供应商 79、附件 URL 2 用例，exit 0；类型/lint/注释门禁通过）
- [x] 统一 AI 配额回归（reader-index/realtime session/realtime relay 3 用例，exit 0；类型/lint/注释门禁通过）
- [x] 附件配额与保留期回归（4 个路由/触发器用例 + schema 25 + i18n 4，exit 0；类型/lint/i18n/注释门禁通过）
- [x] 提示注入出口回归（工具策略 13 + Web 工具 11 + 远程图片 2，exit 0；类型/lint/i18n/Stylelint/注释门禁通过）
- [x] 远程图片外部浏览器验收（Chrome 1280px：远程 `<img>` 为 0，显式链接存在，`images.example.org` 请求为 0；截图 `tmp/chat-remote-image.png`）
- [x] 审批重放策略回归（工具策略 15 用例，exit 0；类型/lint/注释门禁通过）
- [x] Key reveal step-up 回归（审计 9 + key ring 19 用例，exit 0；类型/lint/i18n/注释门禁通过）
- [x] Key reveal 外部浏览器验收（Chrome：密码弹窗、错误密码中文提示、正确密码揭示成功；截图 `tmp/key-reveal-step-up.png`）
- [x] 凭据解密失败回归（key ring 20 + 错误本地化 5 用例，exit 0；类型/lint/i18n/注释门禁通过）
- [x] MCP 可靠性回归（client 23 + discovery 1 用例，exit 0；类型/lint/注释门禁通过）
- [x] SSE 背压回归（写入原语 2 + stream lifecycle 10 用例，exit 0；类型/lint/注释门禁通过）
- [x] 会话读并行回归（assistant routes 259 用例，exit 0；类型/lint/注释门禁通过）
- [x] 长会话渲染回归（ChatView 相关 82 用例，exit 0；类型/lint/注释门禁通过）
- [x] 长会话 Chrome 基准（480 条消息含 32K 回答：22.2s 完成 7 页加载，long-task p95≈1.55s、max 1.75s、堆约 537MB、无横向溢出/运行异常）
- [x] 索引基准（10 万会话 keyset p95 0.51ms；500×1024 向量扫描 p95 4.17ms；查询计划命中 `idx_chat_conversations_active`）
- [x] 依赖环门禁（862 文件 0 环；工具/MCP/note-refs/todo-address 71 用例通过；植入环验证门禁会红）
- [x] 租约节流回归（partial 22 + lease 12 用例，exit 0；类型/lint/注释门禁通过）
- [x] 安全产物预览回归（artifact rendering 12 用例，exit 0；远程图片不自动渲染、HTML/React 不执行声明可见；类型/i18n/lint/注释门禁通过）
- [x] 断线重连回归（assistant routes 260 + stream lifecycle 12 + client replay 3 + schema convergence 25，exit 0；类型/lint/注释/依赖环/四阶段构建通过）
- [x] 断线重连外部浏览器验收（Chrome 1440px：模拟第 1 帧后断线，Last-Event-ID=1 回放并实际绘制恢复文本；无横向溢出或运行异常；截图 `tmp/chat-reconnect-remote.png`）
- [x] 数据/代码产出回归（tool detail 9 + artifact rendering 13 用例，exit 0；Chrome 实际下载 `Output plan.md` 且正文一致；截图 `tmp/product-artifact-download.png`）
- [x] 桌面入口回归（PWA manifest 8 + Quick Ask launch 2 用例，exit 0；Chrome 从 `/?quickAsk=1` 打开面板并消费参数；截图 `tmp/product-quick-ask.png`）
- [x] 多模态边界回归（upload gate 8 + unreadable 9 + model target 15 + audio accept 6，共 38 用例，exit 0；视频始终明确不可读且不上传）
- [x] 会话搜索回归（路由 13 + chat search 7 + omnisearch 14 用例，exit 0；Chrome 验证精确标题→标题子串→正文顺序；截图 `tmp/search-quality.png`）
- [x] 可恢复配置回归（config transfer 9 + backup ceiling 7 + MCP 路由 20 用例，exit 0；Chrome 还原知识库/MCP、保持安全设置不变并确认 MCP 停用/ask；截图 `tmp/config-restore-data.png`）
- [x] 消息分支回归（路由 3 + branch bar 5 + message branches 2 + schema 25，exit 0；Chrome 从源消息打开复制分支并定位成功；截图 `tmp/message-branches-menu.png`）
- [x] 跨设备研究回归（shared 2 + store 2 + client 17 + schema 25 + 空 catch 守护 1，共 47 用例，exit 0；Chrome 清空本地记录后从服务端恢复、刷新后仍保留并可删除；截图 `tmp/research-sync.png`）
- [x] SSE 测试解析回归（`363a91242`；`assistant-turn-model` 16 用例、ESLint、测试 TypeScript 全部 exit 0；旧解析器未兼容事件日志新增的 `id:` 行）
- [x] 全量回归收口（`51ea45b06`；16 文件 / 445 用例、全量 lint、源码/测试 TypeScript 全部 exit 0；修复迁移拆号、租约抢占、坏密钥行、API 拒绝详情、移动端 Tooltip 与测试替身/基线）
- [x] 主链合并态门禁（`5eaa1e93b`、`58517ebea`；主链迁移 511–541 不变，聊天迁移追加 542–551；源码/测试 TypeScript、全量 lint、i18n 27730 键、comments 45246 条、hooks 1907 个 effect、a11y 21/18、聊天依赖环 881 文件 0 环、16 文件 / 447 用例全部 exit 0）
- [x] 合并态首轮全量收口（`7f558782f`；2489 文件中 2481 passed / 7 failed / 1 skipped，11 条失败已全部修复并定向通过；覆盖导入迁移号、fetch_url 白名单、错误本地化、字体/边框令牌、pagehide 具名监听与 as never 基线）
- [x] 最终全量与失败隔离复跑（2489 文件中 2486 passed / 2 failed / 1 skipped，29103 passed / 2 failed / 10 skipped；kanban 超时在隔离复跑 3/3 通过，CloudNav 预览异步断言修复 `052772db3` 后隔离复跑 10/10 通过；不把全量 exit 1 写成 exit 0）
- [x] UI 定向测试（基线 29 文件；修复后 8 文件 / 100 用例，覆盖 composer/a11y/touch/mobile/Canvas/menu/settings/load failure）
- [x] lint（聊天 ESLint + chat/app Stylelint，exit 0）
- [x] 构建（Worker/client/blog/music 四阶段，exit 0）
- [x] 外部浏览器验收（Chrome 1440/375/320px、更多菜单、70/100/150% chatScale；截图在 `tmp/chat-ui-*.png`）
- [x] 最终静态门禁复跑（源码/测试 TypeScript、全量 ESLint/Stylelint、i18n 27730 键、comments 45247 条、hooks 1907 个 effect、a11y 21 个图标/18 个 progressbar、聊天依赖环 881 文件 0 环，全部 exit 0）
- [x] 最终生产构建（`npm run build`，exit 0；Worker/client/blog-runtime/music 四阶段分别 transformed 2134/8641/4185/3545 modules，`built in` 16.90s/1m15s/25.96s/20.99s）
- [x] 最终生产产物外部浏览器验收（Wrangler `--local` + Chrome 158：Quick Ask 参数消费、Canvas 安全预览声明、`Output plan.md` 实际下载且正文一致、375/320px 无横向溢出且 composer 可见；运行异常 0；截图 `tmp/product-quick-ask.png`、`tmp/product-artifact-download.png`、`tmp/product-mobile-375.png`、`tmp/product-mobile-320.png`）

---

## 1. 执行结论

### 1.1 一句话判断

Inkstone 聊天的**功能广度已经超过常见自托管笔记应用**，核心 happy path 可用；但还不能判定为“完整可靠”，主要缺口不是再堆功能，而是**并发状态隔离、故障原子性、资源边界、删除/备份闭环**。

### 1.2 关键结论

1. **功能覆盖广**：当前有 155 条 assistant 路由、41 张 `chat_*` 表、215 个聊天相关测试文件。会话组织、消息编辑/重试/续写/版本、项目、记忆、RAG、MCP、联网搜索、实时语音、Canvas、自动化、分享、导入导出、用量成本等均已接线。
2. **无确认 P0**：没有发现可确认的跨租户 IDOR、未授权数据读取或 XSS。认证、租户条件、密钥加密、SSRF 防护、Markdown 净化、分享口令/过期、工具审批、QuickJS 沙箱等基线存在。
3. **确认多条 P1**：
   - 聊天正确性：队列跨会话误投、附件/工具/范围跨会话残留、首帧前停止误删新租约、分支复制待审批动作、重试删除旧答案的丢失窗口、长答案续写崩溃后仅保留前 4000 字、`done` 后租约仍被标题/建议生成占用、工具裁剪标记读回丢失、删除响应覆盖新会话、备份丢附件、临时会话清理留附件。
   - 安全/成本：远端响应体读完后才限长且超时不覆盖 body、reader-index 与 realtime 绕过 AI 日配额、附件无总量配额、备份导入可降低审批/日志隐私基线；提示注入外传与敏感写工具默认自动属于高风险加固缺口，但不是已确认跨租户漏洞。
   - 可靠性：MCP 串行发现、初始化通知无超时、MCP 调用未使用回合取消信号；生成仍与 HTTP 连接绑定，断线只能保留半截并等待人工续写，不能后台自动续跑。
4. **性能有基础优化，但缺基准**：64ms 文本合批、60 条分页、最多加载 480 条、历史消息 memo、工具并发 4、请求超时和运行租约已存在。不能据此宣称大数据量可用；MCP、SSE 背压、D1 串行读/N+1、每 16 事件写租约、长会话渲染和向量扫描仍需量化。
5. **agents.md 符合性是“部分符合”**：安全、语义控件、设计令牌、错误三态和测试基础较好；但全局草稿状态导致跨会话污染、11 组工具运行时循环依赖、3 节点前端 SCC、聊天公共入口只导出 `AssistantDock` 而深路径仍存在、超大模块职责过载、远端输入边界不足、删除/备份不完整。主线已接入 ESLint/Stylelint，`gates` 含 lint，`gates:full` 才含单测和构建；不能再用“项目没有 lint”的旧结论。
6. **UI 结论**：基础视觉体系和共享交互组件成熟，桌面/移动主流程均有测试；但窄屏顶栏、逐键 live region、多模型自动滚动、保存失败丢草稿、搜索失败旧结果、滑块请求风暴是确认问题。当前对话 Browser 面板不可用，未伪造新截图，视觉结论需按第 7 节“待真机验证”补验。
7. **产品优先级**：先修正确性与安全，再补“可恢复备份、后台续跑/跨设备研究、分支数据模型、搜索质量、安全产物与数据产出”。多人实时共编、离线本地模型、computer use、视频生成、模型市场不建议现阶段投入；只读浏览器 Agent 与 Pyodide 数据工具仅作后续评估。
8. **整改后状态**：C-01~C-20、S-01~S-09、F-01~F-08、UI-01~UI-12、P-01~P-08 均已实现、提交并补入第 0 节台账；最终静态门禁、生产构建与外部浏览器验收见第 9 节。未宣称完成真实读屏/物理移动设备/完整供应链审计，边界保持显式。

---

## 2. 范围、方法与证据口径

### 2.1 审计范围

- 前端：`src/client/features/chat/`、`src/client/features/omnisearch/conversation-results.ts`、分享页。
- 状态与传输：`assistant-store.ts`、`stream.ts`、`src/client/lib/api.ts`。
- Worker：`src/worker/routes/assistant.ts`、`src/worker/assistant/`。
- 数据：assistant schema、迁移、备份/导入、分享、MCP、附件、语义检索。
- 工程：`AGENTS.md`、`package.json`、`vitest.config.ts`、静态守护、相关测试。

### 2.2 证据等级

- **确认缺陷**：完整调用链可以直接证明，且不需要假设未发生的外部状态。
- **加固缺口**：当前有外层防护，但内层契约不完整，风险依赖配置或攻击前提。
- **性能风险**：代码形态明确，但缺真实基准，不能把推测写成实测结论。
- **产品建议**：与主流消费级聊天产品对照后的取舍，不等于当前 bug。

### 2.3 当前规模

| 指标 | 当前值 | 证据 |
|---|---:|---|
| assistant 路由声明 | 155 | `src/worker/routes/assistant.ts` |
| `chat_*` 建表语句 | 41 | `src/worker/assistant/schema.ts` |
| 聊天相关测试文件 | 215 | `git ls-files` 对 chat/assistant/share 测试的统计 |
| 客户端 store | 3736 行 | `src/client/features/chat/assistant-store.ts` |
| ChatView | 2853 行 | `src/client/features/chat/ChatView.tsx` |
| Worker assistant store | 10787 行 | `src/worker/assistant/store.ts` |
| Worker tools | 5580 行 | `src/worker/assistant/tools.ts` |

文件大本身不是缺陷；只有当职责、调用关系和修改爆炸半径无法收敛时，才构成 SRP 与可维护性问题。

### 2.4 附件报告核验摘要

| 附件声明 | 核验结论 | 当前证据/纠正 |
|---|---|---|
| 每个 token 触发一次 store/UI 更新 | **部分不成立** | `stream.ts` 先做 64ms 文本/推理合批，store 收到的是批次 delta；`ChatView` 仍每个批次重渲染，不是每个 token。 |
| 只有故障转移，没有模型自动路由 | **不成立** | `runner.ts:2034-2041` 已有 `autoRoute` 与 `pickModelForTurn`。 |
| 用户消息编辑没有分支 | **不成立** | `keepBranch`、fork 与 `BranchBar` 已存在；缺消息级 DAG/树。 |
| 断线后完全无法恢复 | **过度结论** | 请求断开仍会保存最多 4000 字草稿，另一设备可观察，用户可人工续写；缺的是后台自动续跑与无缝重连。 |
| `done` 后立即追问会 409 | **代码窗口成立，需运行时复现** | `done` 在 naming/suggestions 前发出，租约到路由 finally 才释放；客户端已把 `turn.done` 置 true。 |
| 每 16 个事件写 D1，reasoning 也触发 | **成立** | `runner.ts:1115-1120` 所有事件都计数，reasoning 不更新草稿但仍触发 `holdLease`；无时间节流/查询预算。 |
| 26 个组件直接 `api.*` | **计数不成立** | 当前 27 个 `.tsx`、80 处调用。直接调用 API 服务不等于直连网络，但组件承担数据获取职责。 |
| 3 组完整循环依赖 | **部分成立** | 11 组 `tools.ts ↔ *-tools.ts` 运行时环；`store.ts ↔ mcp-oauth.ts` 仅类型环；前端 `assistant-store/save-to-note/editor-ai` 是一个三节点 SCC，不是完整三向边。 |
| 20 个文件超过 800 行 | **计数不成立** | 聊天相关已核对 15 个：10 个客户端文件 + store/tools/routes/shared assistant/runner。 |
| 500+ 英文都会直接显示给中文用户 | **过度结论** | `ApiError` headline 已按 code 本地化；`serverMessage` 详情和写入消息行的 runner 失败说明仍可能是英文。不能把 283 个 `ApiError.*` 和 364 个 `ToolError(` 全算作用户可见。 |
| 9 处无注释 `.catch(()=>undefined/null)` | **不成立** | 精确匹配当前 8 处，部分有 best-effort 注释；不能统称为无注释吞错。 |
| Key 揭示没有二次认证 | **成立为加固缺口** | 有单次 ticket、30/分钟、会话绑定、审计和 `no-store`，但无密码/WebAuthn step-up；且“write-only/never read back”注释已与 reveal 功能矛盾。 |
| 提示注入可形成外传链路 | **成立为高风险设计缺口** | read/write 默认 auto、`fetch_url` 接受模型给出的公网 URL、Markdown 远程图片自动加载、无 taint 机制；不是已确认跨租户 exploit。 |

---

## 3. 当前功能盘点与主流产品对标

对标口径以 Claude Desktop、ChatGPT、Gemini 的官方文档/发布说明为准；把 API、CLI、企业管理和消费级聊天主流程分开。

| 能力簇 | Inkstone 当前实现 | 主流期望 | 差距与建议 |
|---|---|---|---|
| 会话组织 | 文件夹、标签、项目、置顶、收藏、归档、父/兄弟分支条、全局搜索 | 搜索、置顶、归档、Projects、分支导航 | 基础能力齐；搜索仍是 `LIKE` 子串，分支是整会话复制而非消息 DAG。P1 修分支正确性，P2 做树导航与搜索相关性。 |
| 消息操作 | 编辑、重试、续写、答案版本、收藏、反馈、分支、多选删除、分享范围 | 编辑/分支/重试/引用 | 基础能力齐；版本恢复的来源/附件元数据不同步，重试有故障丢失窗口。先修数据完整性。 |
| 上下文/记忆 | 项目指令、项目记忆、账户记忆、语义记忆、冲突审阅、笔记范围 | 可查看/编辑/删除记忆、项目知识 | Inkstone 不落后，部分治理更强。保持。 |
| RAG/知识库 | 笔记混合检索、知识库、项目 note scope、引用 chips | Projects/Notebooks 知识与引文 | 核心不落后；备份不含知识库定义，检索性能需基准。 |
| 多模态 | 图片、PDF/文本、音频（OpenAI 兼容 `input_audio`）、实时语音、TTS/STT | 文件、图片、语音、屏幕共享、Live | 音频不要再误列为“完全不支持”；缺口是视频理解、图片编辑和协议覆盖。P2/P3。 |
| 工具/连接器 | MCP OAuth、工具级策略、审批、入/出站 MCP、QuickJS 代码沙箱、自建搜索 | Connectors/MCP、代码执行、联网引用 | 能力领先；可靠性不足：MCP 串行、无取消、响应体无真实上限。P1。 |
| 产物 | Markdown、Mermaid、Canvas、笔记双向同文档、版本历史 | Artifacts/Canvas 富内容与预览 | Markdown 路线符合隐私定位；缺安全可执行的 HTML/React 预览。P2，先做沙箱而非直接 iframe。 |
| 代码/数据产出 | QuickJS WASM、2s/32MB、无网络/文件 I/O | Python/数据分析、CSV、xlsx/docx/pptx/图表产出 | 当前不能做通用数据解释器与文件产出。P2 评估 Pyodide 客户端 WASM 或外部沙箱；先解决体积、供应链与产物安全。 |
| 长任务/断线 | SSE 与请求信号绑定；半截文本最多 4000 字进入租约；可人工续写 | 后台续跑、Last-Event-ID 重连、换设备继续 | 这是当前最明确的主流可靠性差距。P1 先做 runId 事件日志与重连，再决定是否引入 Durable Object。 |
| 深度研究 | 最多 4 个子问题、6 个回合、localStorage 断点、失败步骤、报告写笔记 | 后台/多步 agentic research | 已有同设备刷新恢复；关页仍中断，缺口是后台执行、跨设备与并发任务。P1/P2。 |
| 桌面集成 | PWA、应用内 QuickAsk、全局快捷键面板 | 全局快捷提问、截图提问、本地 MCP stdio | 应用内基础已有；缺桌面壳能力。P2，通过 PWA shortcut 先做低成本部分。 |
| 自动化/任务 | 定时任务、通知、WebPush、任务、技能、提示词库 | Tasks/Agent/定时执行 | 能力强；需补失败可见性与写入审批边界。 |
| 分享/协作 | 只读分享、口令、过期、消息范围、匿名页 | 只读分享、共享项目、团队协作 | 只读分享够用；多人实时共编不符合当前自托管单人定位，不做。 |
| 数据迁移 | 全量备份、外部会话导入、Markdown/JSON 单会话导出 | 导出/Takeout，主流原生恢复普遍不完整 | Inkstone 已有恢复框架，但聊天附件、AI 配置、知识库、MCP 定义未进备份；单会话 JSON 明确不可回导。P1 产品缺口。 |
| 跨端/离线 | PWA、服务端同步、离线草稿队列、实时语音 | Web/桌面/移动同步 | 跨端同步强；离线只保存草稿，不做本地推理，这与主流一致。 |
| 用量/成本 | token、延迟、上下文环、按模型/供应商/Key/币种统计、预算 | 套餐限额、用量透明 | Inkstone 更强；但 reader-index/realtime 未纳入同一配额。P1 收口。 |
| 协议 | OpenAI Chat Completions、Anthropic Messages、Gemini | OpenAI Responses 等新协议 | 缺 Responses API，影响新模型能力与有状态工具；P2 技术升级，不阻塞普通聊天。 |
| UI 语言/无障碍 | en-US/zh-CN、语义控件、键盘测试、减少动画、触控目标测试 | 多语言、读屏、键盘、AA | 基础好；只有两种 UI 语言，且当前 a11y 守护覆盖窄，未做真实读屏/对比度全量验收。P2。 |

### 3.1 Inkstone 的差异化优势

- 当前笔记/文件夹/标签/选区作为上下文，回答可插入、改写、存笔记、嵌入笔记。
- 项目、记忆、知识库、MCP、自动化、技能、深度研究、Canvas 共用一套助手状态。
- 多供应商、多 Key、故障转移、按币种成本、请求预算和日志可控。
- 自托管数据边界、临时会话、只读分享、QuickJS 无网络沙箱。

这些能力不应为了“像 ChatGPT”而回退。

### 3.2 已修复项，不要按旧报告重复立项

当前代码已明确修复或补齐：

- 模型编辑空币种整单 400：`currencyValue()`，`src/worker/routes/assistant.ts:272`。
- 截断回答不可续写、截断内容不进下一轮上下文：`src/worker/assistant/runner.ts:640-655,2054-2062`。
- SSE 无心跳：`src/worker/routes/assistant.ts:1858-1871`。
- 会话列表消息计数缺租户条件：`src/worker/assistant/store.ts:3370-3378`。
- 长会话导出/编辑只读最近一页：导出走 `allMessages`，编辑走 `messagesAfter`。
- 会话不在全局搜索：`src/client/features/omnisearch/conversation-results.ts:1-7`。
- 文件空间无 UI：`src/client/features/chat/AssistantDataTab.tsx:54-112`。
- 上下文用量不可见：`src/client/features/chat/ContextUsageMeter.tsx:93-120`。
- 深度研究刷新即丢：已改 localStorage 断点，`src/client/features/chat/deep-research.ts:14-21`。
- OpenAI 兼容协议无内置联网：已有 `src/worker/assistant/web-search.ts`。
- 手机 7 tab 与 Canvas 固定列：已有专用移动样式和抽屉逻辑。
- “只有故障转移、没有自动路由”：不成立，`runner.ts:2034-2041` 已有 `autoRoute + pickModelForTurn`。
- “编辑用户消息没有分支”：不成立，`ChatView.tsx:1368-1373` 已提供 `keepBranch`，并有 `BranchBar` 父/兄弟导航；缺的是消息级 DAG，不是基础分支。
- “长会话完全无离屏优化”：不准确，当前有 `deferOffscreen`（`ChatView.tsx:1299`、`MessageParts.tsx:111`），但仍无虚拟化。

### 3.3 附件中的主观项

顶栏图标密度高是截图可见的 UX 观察，但没有用户研究、任务成功率或对比数据，不能作为代码缺陷；建议单独做信息架构评审，不混入 P1 修复批次。

---

## 4. 确认的逻辑缺陷

### 4.1 P1：应先修

| 编号 | 问题与触发 | 代码证据 | 影响 | 最小修法 | 验收 |
|---|---|---|---|---|---|
| C-01 | A 回答中排队 Q，切到 B，A 结束后 Q 被发给当前 B | `assistant-store.ts:186-191,2696-2713,3042-3045` | 私密内容进入错误会话 | `QueuedTurn` 绑定 `conversationId`；切换时恢复/清理队列；drain 不得使用当前 `activeId` 猜测目标 | 延迟 A 完成后，B 收不到任何请求；队列归属可见 |
| C-02 | A 中上传附件/选择工具/范围后切到 B，草稿状态残留并随 B 发送 | `assistant-store.ts:2294-2307,2720,2734` | 附件、标签、工具范围跨会话污染 | 草稿按会话保存，或 Composer 以会话为 key；`openConversation/newConversation` 明确隔离 | A→B→A 往返不丢草稿，B 输入区为空 |
| C-03 | 首帧前停止，本地尚无 `runToken`，仍 POST cancel；旧请求后达可能删掉新回合租约 | `assistant-store.ts:3060-3084`；`routes/assistant.ts:2037-2043` | 新回答被误判停止 | 本地在途且无 token 时只 abort；远端 marker 才允许无 token 解锁；用户停止契约强制 token | 停止→立即重发，延迟旧 cancel 不影响新租约 |
| C-04 | fork 复制 `tools` 中的 approval id，但 pending action 仍在原会话 | `store.ts:3815-3822`；`routes/assistant.ts:2064-2097` | 分支卡片可能操作原项目/原消息 | fork 不复制可执行 approval；标记取消/失效，或在 fork 作用域重建 action | 分支待审批卡不能改变原会话，重开不永久 running |
| C-05 | 重试先删旧答案，再归档；两步间 D1 失败会永久丢旧答案 | `runner.ts:593-607,612-633` | 故障下答案丢失 | 先归档后删除，并把归档、删除、后续删除、清 summary 放入 D1 batch | 每个写点注入失败，旧答案始终可恢复 |
| C-06 | `pruned:true` 写入 tools JSON，但 `decodeTools` 不读该字段 | `store.ts:735-759,7980-7992`；`runner.ts:2937-2942` | 用户裁剪后仍把完整工具结果送回模型，上下文和费用继续膨胀 | `decodeTools` 保留 `pruned`；补写读往返和下一轮上下文测试 | 裁剪→重开→下一轮只收到 pruned 标记 |
| C-07 | 删除 A 消息的响应返回时直接替换 `messages`，不检查当前会话 | `assistant-store.ts:2000-2007,2090-2095` | 快速切到 B 后，B transcript 被 A 覆盖 | 所有消息变更响应绑定会话 ID；仅当前会话可提交 | 延迟 A 删除响应，B 内容不变 |
| C-08 | 备份导出 `chat_messages.attachments` ID，却不导出 `chat_attachments` 行/对象 | `store.ts:9246-9340`，其中消息列含 `attachments` | 恢复后附件芯片指向不存在的文件，用户数据不完整 | 备份包含附件元数据与字节，或明确移除引用并提示；增加 round-trip 断言 | 带图/文件会话恢复后附件可下载、可重发 |
| C-09 | 临时会话 purge 只调用 `deleteConversation`，不删附件；该 store 方法也不删 questions/share links | `store.ts:3986-4034,9399-9415` | “临时”内容长期留存，违背隐私预期 | purge 读取附件并删除行/对象；补齐 questions/share links 级联 | retention 到期后消息、附件、问题、分享链接均为 0 |
| C-16 | 续写先删除原答案行；租约草稿最多保留 4000 字，Worker 在 finish 前被杀时，长答案其余部分丢失 | `runner.ts:640-655,719-726`；`store.ts:8904-8923`；`shared/assistant.ts:106` | 超过 4000 字的原文不可恢复；reasoning/tools/sources/附件也会丢 | 续写原地更新或最终原子交换；崩溃恢复使用完整原文，不把 4000 字草稿当唯一副本 | 5000 字续写中途 kill，原文完整且元数据不丢 |
| C-17 | `done` 已发给客户端，但 naming/suggestions 仍占用租约最长 25s；客户端已解锁输入，立即追问会 409 | `runner.ts:1247-1281,1952-1984`；`routes/assistant.ts:1824-1829,1954`；`assistant-store.ts:2880-2888` | 回答显示完成后立即追问可能失败，窗口取决于 naming 调用耗时，最长 25s | 租约在 `done` 前释放，naming 移出锁；或客户端以流关闭而非 `done` 作为解锁 | done 后立即发送不出现 409，标题/建议仍可迟到到达 |

### 4.2 P2：完整性打磨

| 编号 | 问题 | 证据 | 影响 | 修法 |
|---|---|---|---|---|
| C-10 | 分页合并只用 `createdAt < oldest.createdAt`，同毫秒旧行会丢 | `assistant-store.ts:1041-1045`；服务端按 `created_at,rowid` 排序 `store.ts:4317-4337` | 导入的大量同时间戳消息在 load earlier/adopt 时消失 | 用完整游标 `(createdAt,id/seq)` 合并，补同毫秒用例 |
| C-11 | 重复导入会把用户已删除的消息重新补回 | `session-import.ts:965-1023` | 删除意图被第二次导入推翻 | 区分“继续未完成导入”和“重复导入”；增加导入批次/检查点或跳过已完成线程 |
| C-12 | 停止时已启动但未完成的工具保留 `running`，未启动工具也无终结状态 | `runner.ts:1568-1615,1639-1641` | 重开永久显示运行中 | abandon 时统一标记 cancelled/error/skipped，并落库 |
| C-13 | 答案版本不保存 sources/suggestions/attachments，激活旧答案时沿用新答案元数据 | `store.ts:4697-4721,4764-4788` | 正文是旧的，引用/附件/追问却是新的 | additive 迁移保存完整展示快照，activation 一起切换 |
| C-14 | fork、删除会话、批量删消息均逐条串行写，无整体原子性 | `store.ts:3815-3837,3986-3999,4485-4507` | 中途失败留下半分支/半删除/半清空 | 用 D1 batch 分块；失败时清理可见半成品或返回明确未完成 |
| C-18 | 队列项先移除再 `void send`；`send` 返回 false 时文本既不在队列也不回输入框 | `assistant-store.ts:3040-3046` | 校验失败/网络拒绝时用户文字丢失 | drain 等待 send 结果；false 时 `seedComposer` 回填并提示 | 拒绝发送后原文仍在输入框，可重试 |
| C-19 | 路由把非 `ApiError` 转成通用错误，不记录日志/指标 | `routes/assistant.ts:1946-1948` | 线上故障不可诊断，违反禁止静默失败 | 脱敏记录 name/message/stack、conversationId、requestId；保留用户通用文案 | 注入异常后日志可检索且无密钥/正文 |
| C-20 | 服务端错误国际化不完整 | `api.ts:240-260,380-390`；`runner.ts:1207-1230` | ApiError headline 已本地化，但 serverMessage 详情、工具错误和写入历史消息的失败说明仍可能英文 | 服务端返回 code+params；消息行存 failure_code；详情按 locale 渲染 | 中文 UI 无英文用户可见错误，历史消息可重译 |

---

## 5. 安全与隐私审计

### 5.1 已确认的有效防护

- 所有 assistant 路由先 `requireAuth`，写请求有 600/分钟部署级限流：`src/worker/routes/assistant.ts:206-215`。
- Store 查询普遍绑定 `user_id`；抽检未发现跨租户 IDOR。
- 供应商/MCP 凭据加密存储；普通列表/探测不明文回显。明确的 reveal-ticket 路径会返回明文，并有限流、审计、会话绑定和 `no-store`，不能再用“API 从不回显”概括。
- SSRF 使用共享 endpoint guard、禁重定向，并有 `global_fetch_strictly_public` 外层防护：`wrangler.toml:4`。
- Markdown 经 DOMPurify；Mermaid 使用已净化 SVG；通知 HTML 走同一净化 renderer。
- 分享使用高熵 slug、口令哈希、双限流、过期和 `no-store`；私有笔记来源被过滤。
- 破坏性工具不能“永远允许”；代码沙箱无网络、无定时器并有中断。
- CSP 禁止 `eval`/`new Function`，只允许 QuickJS 所需的 `wasm-unsafe-eval`。

### 5.2 P1 加固缺口

| 编号 | 问题 | 证据 | 前提与影响 | 修法 | 验收 |
|---|---|---|---|---|---|
| S-01 | 远端响应先 `text()/arrayBuffer()` 再检查上限；MCP SSE 缓冲无字节上限；搜索/附件 URL 的 timeout 在读 body 前清除 | `mcp-client.ts:150-153,198-224,265-277`；`web-search.ts:232-274`；`upstream.ts:648-652`；`routes/assistant.ts:3077-3087` | 恶意/故障供应商、MCP、搜索端点可持续发送， isolate OOM 或长期占用 | 流式计数到上限即 cancel；timeout/AbortSignal 覆盖 header+body；SSE buffer 上限 | 分块超限响应在 max+1 字节处中止，内存有界 |
| S-02 | reader-index 直接调用 embedding；realtime session/relay 不计入 `maxRequestsPerDay` | `routes/assistant.ts:2653-2685,4195-4376`；配额仅在 runner/one-shot `reserveRequests` | 已登录用户可绕过日预算，持续产生 AI 费用/连接 | 统一 AI 成本配额入口；WS 建连前预留，结束/失败结算 | 配额为 1 时第二次调用 409，usage 精确加一 |
| S-03 | 附件只有单文件 4/8MB 限制，无用户总字节/数量/保留期；URL 拉取无总超时 | `chat-files.ts:21-29,108-133`；`routes/assistant.ts:3037-3096`；`store.ts:2924-2940` | 600/分钟限流下仍可短时间写入数 GB；慢服务器占住请求 | 每用户字节/数量配额、TTL/清理任务、URL fetch 全链路超时 | 超配额返回明确 413/429；慢 URL 在截止时间释放 |
| S-04 | 备份导入只保留 activeModel/limits/offline，其余设置全部合并 | `backup.ts:897-928`；`shared/assistant.ts:1356-1363,1430-1445` | 恶意备份可开启 `logRequestBodies`，或通过旧字段把 destructive 设为 auto | 导入使用安全偏好白名单；审批、日志、密钥查看、工具授权必须保留当前值 | 恶意备份无法降低当前安全/隐私基线 |
| S-05 | 不可信内容进入上下文后，read/write auto 与模型可控 URL/远程图片之间没有出口约束 | `shared/assistant.ts:1002`；`tools.ts:2648-2710`；`security-headers.ts:56-79`；`renderer.ts:1030-1053` | 提示注入可诱导私有数据经 URL 查询串、远程图片或敏感写工具外传；需要模型服从注入，非确定 exploit | URL 来源白名单、远程图片点击加载/代理、taint 后写操作 ask、敏感工具升级 destructive | 注入 fixture 不产生外部请求，所有写操作需要审批 |

### 5.3 P2 加固与设计取舍

- **S-06 审批重放不重查内置工具开关/模式**：`runApprovedAction` 直接取定义执行，`tools.ts:5497-5522`。批准旧卡前应重新检查 enabled/mode；外部工具因 catalogue 重载已有部分防护。
- **S-07 Key 揭示缺 step-up，注释已过时**：`routes/assistant.ts:3664-3716` 有单次 ticket、30/分钟、会话绑定、审计和 `no-store`，但没有密码/WebAuthn 二次认证；`ProviderKeys.tsx:4-7` 与 `crypto.ts:132-138` 仍写“write-only/never read back”，与 reveal 功能矛盾。属于 P2 加固与文档契约问题，不是未授权越权。
- **S-08 解密失败可能降级为空 Key**：`store.ts:1539-1544,1855-1862,1967-1987,2114-2137` 使用 `?? ''`。vault 不可用会抛 `CryptoUnavailableError`，但 422/密文损坏/形状错误会返回 null，进而表现为空 Key 或供应商 401。应区分“没有密钥”和“密钥不可读”，提示重新录入。
- **S-09 MCP 自有 SSRF 内层较弱**：共享 guard 更完整，MCP 仍依赖平台 strict-public flag。属于防御纵深缺口，不是当前确认漏洞。

---

## 6. 性能与可靠性

| 编号 | 级别 | 问题 | 证据 | 建议与量化验收 |
|---|---|---|---|---|
| F-01 | P1 | MCP 服务器串行发现；`notifications/initialized` 无 timeout/signal；远程工具调用未使用回合 signal | `mcp-tools.ts:65-93,120-156`；`mcp-client.ts:390-418` | 有界并发、全 turn deadline、所有 MCP fetch 合并 signal；8 个挂起服务器下首字节与停止后 settle 时间必须有上限 |
| F-02 | P2 | SSE `writer.write` 不等待，慢客户端可积压 | `routes/assistant.ts:1850-1881` | 高水位/背压队列；不读响应的客户端下队列和 runner 都能终止 |
| F-03 | P2 | 会话读取串行 actions/messages/tags/lease/attachments；导出逐消息查版本；批量删除逐条写 | `routes/assistant.ts:850-920,931-952`；`store.ts:4485-4507` | 独立读 `Promise.all`；版本批量 `IN`；删除 D1 batch。用查询数/p95 验证 |
| F-04 | P2 风险 | ChatView 每 64ms 批次订阅整个 turn，历史 map 虽 memo，长 transcript 仍随父渲染协调；已有 `deferOffscreen`，但不是每个 token | `ChatView.tsx:180-197,835-897,1299`；`MessageParts.tsx:111`；`MarkdownBody.tsx:143-155` | 独立 LiveTurnBubble、memo transcript、增量解析/窗口化。480 消息+32K 回答测 p95 帧耗时、长任务、堆增长 |
| F-05 | P2 风险 | 向量扫描解码成本、会话排序与索引不完全匹配 | `semantic.ts`；`store.ts:3373-3378`；`schema.ts:316-321` | 先 `EXPLAIN QUERY PLAN`，再补匹配 pinned/archived/ephemeral 的部分索引；1万/10万会话与 500×1024 向量测 p95 |
| F-06 | P2 | 单模块职责过重；聊天相关已核对 15 个文件超过 800 行，不是 20 个 | 客户端 10 个；`store.ts` 10787、`tools.ts` 5580、`routes/assistant.ts` 4856、`shared/assistant.ts` 3922、`runner.ts` 3193 | 按域拆 route/service/store aggregate，不按行数机械拆分；以依赖无环、测试定位时间、修改 blast radius 验收 |
| F-07 | P2 风险 | 每 16 个流事件写一次租约，reasoning 也计数但不更新草稿；无时间节流和查询预算 | `runner.ts:1115-1120,1858-1868`；`store.ts:8837-8845` | 距上次 ≥2s 且新增文本 ≥200 字才写；reasoning 不单独触发；统计 D1 查询数。平台查询上限随套餐变化，不沿用未核实的“免费 50”数字 |
| F-08 | P1 | 生成与 HTTP 连接绑定，断线/刷新会 abort；半截最多保留 4000 字，只能人工续写 | `routes/assistant.ts:1843-1880`；`store.ts:8904-8923`；`deep-research.ts:14-21` | 先做 runId + 持久事件 + Last-Event-ID 重连；再评估 Durable Object 后台执行。60s 生成第 10s 刷新后应自动续上 |

> F-08 已用 Worker `waitUntil` + D1 持久事件日志实现单回合断线续跑与跨标签页恢复，事件保留一小时且不进入备份。未引入 Durable Object；其生命周期仍受 Workers 平台限制，多步深度研究的跨设备记录在 P-02 收口。

---

## 7. UI/UX 全面审查

### 7.1 审查口径与边界

- 当前代码：`ChatApp`、`ChatView`、`ChatComposer`、`MessageParts`、`MultiModelView`、`CanvasPanel`、`AssistantDock`、设置/日志/统计/项目视图、`chat.css`、共享 `Modal/Drawer/Form/Primitives`。
- 自动化：12 个 UI/交互测试文件、89 条用例全部通过，覆盖 composer 可访问性、触控目标、移动底栏、Canvas 抽屉/焦点、菜单焦点、设置 tab、加载失败、附件查看器、离屏 transcript 与线程查找。
- 视觉证据：用户提供的桌面截图显示三栏结构、消息流、来源卡片、推理/用量脚注和输入区正常；既有 2026-11-15 CDP 截图覆盖桌面长线程、日志、统计、模型行与移动导航，但不代表当前构建。
- **限制**：本轮内置 Browser 面板返回 `NATIVE_BROWSER_VIEWPORT_UNAVAILABLE`，无法生成新的桌面/375px 截图或执行真实点击；因此以下“确认问题”均有代码调用链证据，像素级遮挡、对比度和真机键盘行为另列待验，不伪造截图结论。

### 7.2 已具备的良好基线

- 共享 `Modal/Drawer/Menu/Tooltip/confirm/prompt` 提供焦点移入/归还、Escape、遮罩和语义角色；聊天源码未发现原生 `window.alert/confirm/prompt`。
- 手机 7 个助手 surface 已有专用底栏，Canvas 在 `<768px` 改为抽屉，主聊天与设置均有加载/失败/空态。
- 消息操作、工具卡、审批卡、附件、答案版本、朗读、分享、日志行菜单均有语义按钮和可访问名称。
- 历史消息 `memo`、`content-visibility`、60 条分页/480 行上限、64ms 流式合批、减少动画和粗指针触控规则已存在。
- ESLint/Stylelint 已接入；但当前 ESLint 规则主要是 `no-debugger/no-alert/no-eval` 与 hooks 基本规则，Stylelint 也不是完整设计系统/可访问性规则，不能替代真实浏览器与 axe/读屏验收。

### 7.3 确认的 UI/交互问题

| 编号 | 级别 | 问题与触发 | 代码证据 | 用户影响 | 最小修法 | 验收 |
|---|---|---|---|---|---|---|
| UI-01 | **P1** | 窄屏或长项目名时顶栏溢出：标题、项目/来源/临时徽章与 8–9 个图标同处单行，项目 chip 无最大宽度，右侧操作组 `shrink-0`，容器无 wrap/overflow | `ChatView.tsx:578-742` | 320/375px 下标题被压没、图标被裁或推出视口；临时会话、长项目名、来源笔记组合必现 | 手机端只保留“历史/标题/Canvas/更多”，次操作进溢出菜单；项目 chip 加 `max-w`/truncate；临时/来源 chip 折叠；临时方案可加 `overflow-x-auto no-scrollbar` | 320/375px 无页面级横向溢出，标题可见，所有操作键盘/触摸可达 |
| UI-02 | **P1** | composer 字符计数每个 keystroke 都更新 `aria-live="polite"` | `ChatView.tsx:2660-2665` | 读屏用户每输入一个字符就被计数打断，基本无法正常书写 | 计数保留 `aria-describedby` 但去掉逐键 live；只在接近/达到上限时用独立 debounced status 播报 | VoiceOver/NVDA 连续输入不逐字播报计数，仅阈值提示一次 |
| UI-03 | **P1** | 多模型窗格在每次文本增量时无条件 `scrollIntoView`，且没有“是否贴底”判断 | `MultiModelView.tsx:205-209` | 用户上滚阅读旧内容时被持续拽回底部；内层滚动还可能带动外层页面 | 每个 pane 自己管理 `scrollTop` 与 `stickToBottom`，仅贴底时自动滚动；移除 `scrollIntoView` | 流式中上滚位置稳定，回到底部后恢复跟随，外层页面不跳动 |
| UI-04 | **P1** | 编辑消息和重命名会话对话框在异步保存前关闭，store 失败只 toast | `ChatView.tsx:1361-1375,1625-1655`；`assistant-store.ts:1975-1997,3087-3093` | 网络/D1 失败时用户刚输入的新标题/新消息丢失，无法原地重试 | 改为 `await onSave(): Promise<boolean>`；pending 禁用重复提交；失败保留 dialog/draft 并显示 `role="alert"`；成功才关闭 | 注入保存失败后对话框与原文都在，重试成功再关闭 |
| UI-05 | **P1** | `AssistantDock` 把 `send()` 包成 `void`，丢弃 composer 用于回填的 `false` | `AssistantDock.tsx:766-770`；`ChatView.tsx:2247-2250` | dock 中发送被拒/断网时，输入文字被清空且不恢复 | `onSend={(text) => send(text)}`，与主聊天共用回填契约 | dock 发送失败后原文回到输入框 |
| UI-06 | **P1** | 会话搜索失败没有 error/loading 状态：旧列表保留，UI 可能把它当新查询结果，空列表则显示“无匹配” | `assistant-store.ts:1709-1735`；`ChatView.tsx:1546-1559` | 用户误以为搜索完成或没有结果，实际只是请求失败 | 增加 `conversationsError/loading`；失败时保留旧列表并显示“无法更新”+重试，不显示误导性空态 | 搜索 500 时显示持久错误和重试，不冒充 no matches |
| UI-07 | **P1** | 设置滑块默认每帧调用 `onChange`，多处直接 `saveSettings`，每次成功再 toast | `components/form.tsx:480-492`；`AssistantOtherTab.tsx:33-41,84-88`；`AssistantBehaviourTab.tsx:213-220`；`AssistantWritingTab.tsx:115-122`；`assistant-store.ts:3566-3574` | 拖动约 60 PATCH/s，容易触发 600/min 限流、toast 刷屏和乱序覆盖 | 滑块保留本地 draft，pointerup/blur 或 300ms debounce 提交；设置写入串行/合并；一次手势最多一次成功 toast | 一次拖动只发一次请求，无 429/toast 风暴，最终值持久化 |
| UI-08 | **P2** | `@`/`#` 触发查询失败被吞成空面板 | `ChatView.tsx:2365-2405` | 用户分不清“没有匹配”和“查询失败”，且无重试 | 增加错误行与 retry，保留当前 query/sigil | 失败时显示原因和重试，不显示伪空态 |
| UI-09 | **P2** | `AssistantDock` bootstrap 失败时 `loaded` 永远为 false，只渲染 spinner | `AssistantDock.tsx:571-573`；store 已有 `error` 但未订阅 | 桌面侧栏永久转圈，无恢复入口 | 订阅 `error`，渲染 `LoadFailure` + retry | bootstrap 失败可重试，不永久 loading |
| UI-10 | **P2** | 上传仍在进行时 X 已移除 chip，但 upload 没有 AbortController；完成后只写 `fileIndex`，可能留下孤儿对象 | `ChatAttachments.tsx:266-273`；`assistant-store.ts:1511-1543,2522-2530` | 用户以为取消，实际仍上传并占用存储 | 每个上传持有 AbortController；移除时 abort；服务端清理 best-effort 并记录 | 取消后请求停止，不产生不可达附件 |
| UI-11 | **P2** | 日志表 `min-w-[720px]` 在手机上靠横向滚动，主操作列在视口外 | `RequestLogsView.tsx:298-299` | 手机用户难以发现行操作，需要横向来回滑 | 手机改卡片列表，或至少固定操作列并加滚动提示 | 375px 下主要操作无需猜测即可到达 |
| UI-12 | **P2 待真机验证** | `chatScale` 把 `zoom:70%–150%` 加在 `h-full overflow-hidden` 的外层 section | `ChatApp.tsx:167-172`；`AssistantOtherTab.tsx:33-41` | 150% 时可能裁掉底栏/composer/浮层，70% 时留白；当前无截图确认 | 改为字号/间距令牌缩放，或 transform + 尺寸补偿；至少补 70/100/150 三档真机检查 | 三档均无裁切、浮层错位、不可达控件 |

### 7.4 响应式与可访问性补验清单

| 场景 | 必验内容 | 当前状态 |
|---|---|---|
| 320/360/375px 竖屏 | 顶栏、7 tab 底栏、composer、来源/项目 chip、Canvas/通知 Drawer、安全区 | 代码发现 UI-01；320px 底栏每项约 42px，低于 44px 触控建议，建议 4+More 或横向滚动 |
| 768/1024/1440px | 会话栏拖拽、Canvas 停靠、设置双栏、日志表、多模型 2/3/4/6 窗格 | 已有测试/历史截图，需当前构建复截 |
| 横屏/矮屏 | composer 与虚拟键盘、Drawer 最大高度、顶部操作可达性 | 未验证 |
| 200% 缩放/chatScale 150% | 顶栏、composer、固定浮层、焦点可见 | 未验证，UI-12 |
| 键盘全路径 | Tab 顺序、Escape 层级、菜单方向键、焦点归还、编辑/重命名失败保留 | 部分有单测；UI-02/04 需补 |
| 读屏 | 逐键计数、完成播报、搜索计数、审批卡、工具错误、空/失败态 | UI-02 确认；需 NVDA/VoiceOver |
| 颜色/动画 | 当前令牌对比度、危险/选中语义、减少动画 | 有全局令牌测试与减少动画；未做当前 UI 全量截图取像素 |
| 真机输入 | 中文 IME、语音听写、键盘遮挡、安全区、横屏 | 未验证 |

### 7.5 UI 整改批次

1. **先修阻断**：UI-01、UI-03、UI-04、UI-05、UI-06、UI-07，全部先补失败/竞态测试再改。
2. **再修一致性**：UI-02、UI-08、UI-09、UI-10、UI-11；统一“失败保留现场/可重试/不伪空态”。
3. **真机验收后收口**：UI-12、320px 底栏、安全区、200% 缩放、横屏、读屏；未验证前不宣称 UI 完全达标。

---

## 8. agents.md 符合性评分

> 本节保留审计起点的评分与证据，用于说明“为什么立项”；整改后的当前验证结果以第 0.6 节和第 9 节为准。

| 条款 | 评价 | 依据 |
|---|---|---|
| 安全与隐私 | **部分符合** | 认证、租户、加密、净化、SSRF、分享、审批存在；S-01~S-05、删除/备份残留、Key step-up 与提示注入出口未满足最小化要求 |
| 禁止静默失败 | **部分符合** | 用户边界三态总体完善；但路由内部异常不记录、解密 422 降级空 Key、资源/写入失败可能留半状态。精确 `.catch(()=>undefined/null)` 当前 8 处，部分有 best-effort 注释，不是“9 处无注释” |
| 分层 | **部分不符合** | 约 27 个 `.tsx`、80 处直接 `api.*`；聊天已有 `index.ts` 但只导出 `AssistantDock`，仍存在 `../preview`、`../todos/store`、`../shell`、`../share` 深路径；11 组 tools 运行时环、1 组类型环、1 个三节点前端 SCC。`worker-layering` 守护不覆盖这些 |
| 设计令牌/配置 | **部分符合** | 聊天大量使用 CSS 变量与具名常量；`RequestStatsView.tsx` 仍有 11 处 hex 兜底（325/326/336/337/340/384/413/414），应改令牌；动态 zoom/scale 属例外 |
| 死代码/兼容层 | **部分符合** | 旧报告中的文件空间、全局搜索、上下文环等已接线；`autoApproveWrites` 兼容读取无删除期限；Key write-only 注释与 reveal 契约冲突 |
| 验证 | **部分符合** | 类型、静态守护、399 条聊天定向测试、89 条 UI 定向测试、构建通过；全量并行快照 13 条失败。已接入 ESLint/Stylelint，`gates` 含 lint，`gates:full` 才含单测和构建；当前 ESLint 规则较窄，2 处 `eslint-disable` 仍有理由注释，但不能替代真实浏览器/读屏验收 |
| 单一职责/状态就近 | **不符合** | 全局 pending/queue/turn 状态导致跨会话污染；15 个聊天相关文件超过 800 行，store/route/tools 承担过多职责 |
| 依赖 | **未发现本轮新增问题** | 未改依赖/锁文件；未运行完整供应链审计，不作结论 |
| 语义控件/弹窗 | **基本符合** | 聊天源码未发现原生 alert/confirm/prompt；按钮与 Modal/Tooltip 使用共享组件 |
| 样式来源 | **基本符合** | 主要走 Tailwind/设计令牌；运行时 transform/zoom 是动态值 |
| 可访问性 | **部分符合** | 有标签、键盘、focus、live region、触控测试；`check-a11y.mjs` 仅检查 Lucide role 与 progressbar，未覆盖完整 AA/读屏 |
| 不夹带无关改动 | **本次审计符合** | 未修改聊天源码；并行工作区改动已单独标注 |

**结论：不能给出“完全符合 agents.md”的认证。** 当前属于“基础工程纪律较好，但若干铁律在并发、故障、资源与删除场景被突破”。

---

## 9. 验证结果（整改后）

> 第 1~8 节保留审计起点的结论与评分；本节记录 `fix/chat-reliability-ui` 当前 HEAD 的最终验收，不把历史失败或未执行项目写成通过。

### 9.1 静态门禁与构建

- 源码 TypeScript：`tsc -b tsconfig.client.json tsconfig.worker.json tsconfig.node.json`，exit 0。
- 测试 TypeScript：`tsc -b tsconfig.tests.json`，exit 0。
- 全量 ESLint 与 Stylelint：exit 0。
- i18n：27730 个英文键，中英文资源完整且全部被引用，exit 0。
- comments：45247 条批准注释，无其他代码注释，exit 0。
- hooks：1907 个 effect 均声明依赖，exit 0。
- a11y：21 个命名图标、18 个 progressbar 通过当前窄规则，exit 0。
- 聊天依赖环：881 个文件、0 个环，exit 0；工具/MCP/note-refs/todo-address 共 71 条定向用例通过，并已用植入环证明门禁会红。
- `npm run build`：exit 0。Worker、client、blog-runtime、music 四个 Vite 阶段分别 transformed 2134/8641/4185/3545 modules，`built in` 16.90s/1m15s/25.96s/20.99s。

### 9.2 全量与定向验证

- 最终全量 Vitest：2489 个文件中 2486 passed / 2 failed / 1 skipped，29103 passed / 2 failed / 10 skipped，耗时 3514.02s。两条剩余失败分别为 `kanban-dead-code` 的 30 秒负载超时与 `nav-import-export` 的预览异步断言；前者隔离复跑 3/3 通过，后者补充异步冲刷（`052772db3`）后隔离复跑 10/10 通过。全量命令 exit 1 如实保留，不写成单次全量 exit 0；除这两条已隔离通过的测试外，无剩余失败断言。
- 聊天/安全/UI 定向回归已在各任务提交前逐项通过，累计覆盖 assistant routes 263、stream lifecycle 12、client replay 3、schema convergence 25、config transfer 9、backup ceiling 7、research client 17、artifact rendering 13、tool detail 9、branch bar 5、message branches 2、upload gate 8、unreadable attachment 9、model target 15、audio accept 6 等；完整任务级证据见第 0.6 节。
- 全量运行使用 Node 24.15.0 与 `NODE_OPTIONS=--localstorage-file=/tmp/inkstone-ls`；早期三组 `--maxWorkers=1` 因资源竞争超时后，改为单次默认并发全量，并对仅剩失败文件做无全量负载的隔离复跑。

### 9.3 最终生产产物外部浏览器验收

- 使用 `wrangler dev --local --config dist/inkstone/wrangler.json --port 5237` 启动最终构建产物，外置 Chrome 158 通过 CDP 验证；本地模式的 AI binding 为 `not supported`，本轮不调用真实模型，不将该限制写成模型链路通过。
- Quick Ask：从 `/?quickAsk=1` 打开面板，面板可见且查询参数被消费，截图 `tmp/product-quick-ask.png`。
- Canvas：Markdown Preview 可见“仅预览 Markdown，不执行 HTML 或 React”声明；点击下载实际得到 `Output plan.md`，Blob 正文与源 Markdown 完全一致；桌面无横向溢出，截图 `tmp/product-artifact-download.png`。
- 响应式：375×812 与 320×720 下会话标题、composer 和底部操作均可见，`scrollWidth === innerWidth`，无横向溢出，截图 `tmp/product-mobile-375.png`、`tmp/product-mobile-320.png`。
- 运行异常：CDP `Runtime.exceptionThrown` 为 0；脚本 exit 0。

### 9.4 未执行边界

- `npm audit`/完整供应链审计：未运行。
- 真实读屏、WCAG AA 全量取像素、物理移动设备/虚拟键盘/IME：未完成；当前 a11y 门禁与 Chrome 布局验收不能替代这些项目。
- 真实模型供应商、MCP 远端服务、WebPush 物理设备与生产 D1：未在最终冒烟中调用；相关协议与故障路径由自动测试覆盖。

---

## 10. 分批整改计划

### 阶段 0：先把缺陷变成会红的测试（1–2 人日）

1. 为 C-01~C-09、C-16/C-17 各写最小失败用例：延迟响应、乱序 cancel、会话切换、D1 写点故障、同毫秒分页、备份 round-trip、临时 purge、5000 字续写 kill、done 后立即追问。
2. 为 S-01~S-08 写恶意流、配额、备份策略、提示注入出口、Key step-up、解密损坏用例。
3. 为 UI-01~UI-07 补失败/竞态用例：375px 顶栏、读屏计数、多 pane 上滚、保存失败保留、dock 发送回填、搜索失败、滑块单次提交；UI-08~UI-12 补组件契约。
4. 所有测试使用真实 store/route 形状，不用同步 mock 掩盖 Promise 时序；C-17 的 409 先用延迟 naming 稳定复现。
5. 退出条件：每个 P1 都有至少一条在当前代码上会红的回归测试。

### 阶段 1：聊天正确性与数据完整性（3–5 人日）

- C-01/C-02：会话绑定队列与草稿。
- C-03：本地停止与远端停止分离，cancel token 契约收紧。
- C-04：fork 不复制可执行审批。
- C-05/C-14/C-16：重试、续写、fork、删除改为原子或可恢复流程；续写不得删除唯一完整副本。
- C-06/C-10/C-11/C-12/C-13：工具裁剪、分页、导入、停止状态、答案版本元数据。
- C-08/C-09：备份附件与临时 purge 闭环。
- C-17：done 后及时释放租约，naming/suggestions 移出排他锁。
- C-18/C-19/C-20：队列拒绝回填、内部异常日志、服务端错误 code+params。
- UI-04/UI-05：编辑/重命名失败保留现场，dock 发送失败回填原文。

退出条件：无 P1 正确性缺陷；故障注入不丢原答案；done 后立即追问不 409；删除/purge 后敏感子表与附件为零；UI 保存失败不丢草稿。

### 阶段 2：安全与成本边界（3–5 人日）

- S-01：统一 `readTextCapped/readBytesCapped`，timeout 覆盖 body，SSE buffer 上限。
- S-02：reader-index、realtime 接入统一 AI 配额与结算。
- S-03：附件总量配额、TTL、URL 全链路超时。
- S-04：备份导入安全白名单。
- S-05：提示注入出口治理：URL 来源白名单、远程图片点击加载/代理、taint 后写操作 ask、敏感工具重新分级。
- S-06：审批重放重查工具状态。
- S-07：Key reveal step-up 与注释/弃用契约更新。
- S-08：解密失败显式报“密钥不可读”，不降级空 Key。
- S-09：MCP SSRF 内层对齐共享 guard，保留平台 strict-public 外层防护。

退出条件：恶意响应不能 OOM；所有 AI 路径共用预算；恶意备份不能降低审批/日志基线；注入 fixture 不产生外传请求。

### 阶段 3：性能与结构（5–8 人日）

- F-01/F-02：MCP 有界并发与取消、SSE 背压。
- F-03：并行读、批量版本、D1 batch。
- F-04/F-05/F-07：先测再优化，禁止无基准引入虚拟化/新索引；租约草稿按时间+文本增量节流并统计查询数。
- F-06：按会话/消息、工具/MCP、记忆/RAG、设置/用量拆 module；补 import 边界与循环依赖守护。
- F-08：runId 事件日志与断线重连；Durable Object 仅在基准/平台约束证明需要后引入。
- UI-01/UI-02/UI-03/UI-06/UI-07：窄屏顶栏、逐键播报、多模型滚动、搜索失败态、滑块提交节流。
- UI-08/UI-09/UI-10/UI-11：trigger 错误、dock 失败态、上传取消、手机日志/宽表操作。

退出条件：约定数据集达到 p95 目标；依赖无环；相关测试与构建通过；320/375px 无横向溢出，流式上滚不被拽走，保存/搜索/上传失败均可恢复。

### 阶段 4：产品补全（2–3 个迭代，按价值排序）

1. **可恢复备份**：附件字节、供应商/模型脱敏配置、知识库、MCP 定义、技能/提示词；密钥永远排除。
2. **后台续跑与跨设备深度研究**：runId/事件Offset 重连先落地；研究断点迁到服务端，支持换设备继续；先单任务，不做复杂队列。
3. **分支数据模型**：在 C-04 修复后，再考虑消息级 DAG/树导航；当前父/兄弟条可保留。
4. **搜索质量**：会话 FTS/相关性排序、按笔记/项目/时间过滤；保留全局搜索入口。
5. **安全产物与数据产出**：Markdown/Mermaid 优先；HTML/React 必须沙箱、禁网、禁同源存储。Pyodide/外部 Python 沙箱先做安全与体积评估，再支持 CSV/xlsx/docx/图表。
6. **桌面集成与只读浏览**：PWA shortcut/截图提问先行；Cloudflare Browser Rendering 仅评估只读、需审批场景。
7. **视频理解**：仅在供应商能力表明确时启用，不做通用视频转码管线。
8. **UI 信息架构**：顶栏次要操作收纳、手机日志卡片化、设置滑块交互统一；UI-12 与 320px 底栏在真机验证后决定是否改结构。

明确不做：多人实时共编、离线本地模型、computer use、视频生成、模型市场；Python 容器不默认引入，先评估 Pyodide/外部沙箱。

---

## 11. 测试与验收矩阵

| 测试层 | 必测场景 | 通过标准 |
|---|---|---|
| 状态竞态 | A 排队→切 B；A 删除→切 B；停止→重发；附件上传中切会话；done 后立即追问；队列 send 被拒 | 不误投、不覆盖、不误删、不串草稿、不 409、原文回填 |
| 故障注入 | retry/fork/delete 每个 D1 写点后失败；5000 字续写中途 kill | 原数据可恢复，无可见半成品，续写原文完整 |
| 流式边界 | 分块 SSE、断线、超时、>上限 body、不读客户端、60s 生成第 10s 刷新 | 有界内存、及时取消、错误三态明确；重连续跑无重复 |
| 配额 | chat/one-shot/reader-index/realtime/embedding 混合调用 | 同一预算口径，usage 不重复不漏计 |
| 备份 | 带附件/版本/项目/知识库/MCP 定义往返；恶意设置文件 | 用户数据完整，密钥不入包，安全基线不降低 |
| 删除/隐私 | 单删、全删、临时 purge、分享撤销 | 消息、附件、questions、share links 按承诺清零 |
| 提示注入/凭据 | 恶意网页要求读笔记+远程图片/URL 外传；敏感写工具；reveal 无 step-up；解密 422 | 无外部请求，写操作 ask，reveal 需二次认证，不可读 Key 明确报错 |
| 国际化 | 中文 UI 触发 ApiError、ToolError、runner failure | headline/detail/历史消息均无英文泄漏 |
| 性能 | 480 消息+32K 回答；3 万 token reasoning；1万/10万会话；500×1024 向量；8 MCP | 记录 p50/p95、D1 查询数、RTT、堆增长、首字节；租约写入有节流 |
| UI/a11y | 320/375px 移动、桌面、200% 缩放、安全区、横屏、键盘全路径、读屏、AA、减少动画；顶栏长项目名、多模型上滚、保存/搜索/上传失败、滑块拖动 | 无遮挡/横向溢出，焦点可回收，错误可关联；流式上滚稳定；一次手势一次提交；失败不丢草稿 |
| 发布 | 全量单测、类型、静态守护、构建、canary | 全部通过；失败可回滚且无 schema 破坏 |

### Definition of Done

- 所有 P1 关闭，P2 有明确修复或书面接受。
- 新增缺陷都有回归测试；不用“别处是绿的”定责。
- 全量测试、类型、静态守护、lint、构建全绿；真实浏览器至少覆盖 320/375px 移动与桌面，并验证 200% 缩放、安全区、键盘/读屏基本路径。
- 迁移只新增不修改；备份格式变更可向后读。
- 提交按文件/方法级说明，不夹带无关重构。

---

## 12. 官方对标来源

访问日期均为 2026-11-25。

- Claude：[发布说明](https://support.claude.com/en/articles/12138966-release-notes)、[Projects](https://support.claude.com/en/articles/9519177-how-can-i-create-and-manage-projects)、[搜索与记忆](https://support.claude.com/en/articles/11817273-use-claude-s-chat-search-and-memory-to-build-on-previous-context)、[MCP](https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp)、[导出](https://support.claude.com/en/articles/9450526-export-your-claude-data)
- ChatGPT：[发布说明](https://help.openai.com/en/articles/6825453-chatgpt-release-notes)、[Projects](https://help.openai.com/en/articles/10169521-projects-in-chatgpt)、[记忆](https://help.openai.com/en/articles/8590148-memory-in-chatgpt)、[搜索](https://help.openai.com/en/articles/10056348-finding-your-chats-projects-and-files-in-chatgpt)、[导出](https://help.openai.com/en/articles/7260999-exporting-your-chatgpt-history-and-data)
- Gemini：[发布说明](https://support.google.com/gemini/answer/17171264?hl=en)、[Notebooks](https://support.google.com/gemini/answer/16972047?hl=en)、[记忆](https://support.google.com/gemini/answer/16598469?hl=en)、[Canvas](https://support.google.com/gemini/answer/16047321?hl=en)、[分享](https://support.google.com/gemini/answer/13743730?hl=en)、[Takeout](https://support.google.com/gemini/answer/16920332?hl=en)
