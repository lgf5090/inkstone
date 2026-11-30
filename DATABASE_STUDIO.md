# 数据库 Studio 开发与运维手册

> 适用分支：`fix/database-studio-remediation`
>
> 源码基准：当前分支已提交状态（详见 §1.2 与 git log）
>
> 文档日期：2026-11-30
>
> 适用范围：`/development/database`、D1/Turso/本地 SQLite 驱动、HTTP API、Assistant/MCP 数据库工具、导入导出与迁移。

本文说明数据库 Studio **当前真实可用的能力、限制和运维方式**。它与[审查与整改计划](DATABASE_STUDIO_REVIEW_PLAN.md)配合使用：计划负责任务和进度，本文负责实现语义与操作边界。两者冲突时，以源码、自动化测试和真实环境结果为准；不得用计划中的目标状态替代实现状态。

## 1. 状态口径与安全使用原则

### 1.1 状态定义

| 状态 | 含义 |
|---|---|
| **Implemented** | 有完整调用链和用户入口；仍须通过对应驱动测试。 |
| **Partial** | 已实现，但原子性、范围、性能或驱动覆盖有限制。 |
| **Planned** | 已有设计、类型或平台可能性，但没有完整产品入口，不得宣称可用。 |
| **Unsupported** | 当前协议、适配器或安全策略明确不提供。 |
| **External only** | 云平台或外部工具提供，Studio 尚未集成。 |

能力常量、测试夹具或平台 API 的存在不等于 Studio 已提供该能力。例如，本地驱动的 `canCancelQuery` 常量不代表查询编辑器已经实现 `AbortSignal`；D1 Time Travel、Turso Branching 也不等于 Studio 已有恢复或分支界面。工作树在途改动在提交并完成验证前不计入 **Implemented**，合入后必须复核本文。

### 1.2 已提交整改基线

| 提交 | 已合入行为 |
|---|---|
| `cd1751c4f` | 单语句执行边界、只读 Explain、D1 单查询响应数量校验 |
| `5c38ebc2e`、`8b43e67dd` | Turso URL 凭据/TLS 参数收紧；SQLite 写分类补全 |
| `69d89a152` | 远端入外键重建阻断、原生 rename、Schema 依赖与保真 |
| `dbd34ee3b` | 安全 rowid/PK、单行断言、本地事务控制拒绝与 FK 状态恢复 |
| `4e09f55fb`、`b0be5b2e5` | Compare 目标身份绑定、旧连接 Schema 响应丢弃 |
| `378743da5`、`81ed71356` | 占位符参数绑定、迁移/dump 完整性、严格 CSV 原子导入 |
| `ef9bdba9c` | 多语句执行保留已成功的部分结果 |
| `b09cc2e20`、`0cc784ce8`、`ae9e9f9d9` | HTTP/MCP/Agent 预算、并发/导出配额、R2 可靠清理、D1 响应预算 |
| `f22cb8403` | Modal 内 SelectMenu 焦点陷阱 |
| `758d4dbe5` | 三驱动 int64/BLOB 参数、D1 REST 编码、OPFS 与统一能力契约 |
| `4034d2851` | 空串/NULL、dirty 导航、行快照与外键引用 |
| `d99f78108` | 查询取消、执行 Hook、慢查询/索引建议、流式 dump 与恢复 |
| `c8b8e35ab` | 对象设计器、ERD/grid 键盘与真实列虚拟化 |
| `bd27c468e` | D1/Turso 平台能力、Studio tab/草稿/对象导航 |
| `f122e4fc0` | 懒加载、8 MB SQL <100 ms 与 Chrome profiling 脚本 |
| `4813478eb` | 本地 ATTACH/FTS5/完整性/优化管理入口 |
| `9377b335a` | 统一本地偏好持久化服务 |

提交号只证明对应行为已进入分支；真实 D1/Turso 与登录态浏览器验收仍需按 §9 执行。

### 1.3 安全使用原则

1. 生产库和测试库使用不同连接、不同最小权限 token；优先给只读场景创建只读 token。
2. 第一次变更前开启连接的 **Read-only** 和 **Production** 保护，阅读 SQL 与 DDL 预览后再临时解锁。
3. 不在 SQL、表名、连接名、导出文件名或 issue 中粘贴 token、密码、私钥。
4. 不把结果导出、SQL dump 或 R2 临时文件当作备份；它们可能不完整、不是一致性快照，或已过期。
5. 不在生产库首次试验表重建、CSV 导入、跨连接迁移或 Compare Apply。先在结构相同的克隆库验证并保留回滚方案。
6. 超时或断网后不要盲目重试写操作。先重新读取目标状态，确认是否已提交，再决定是否重试。
7. AI/MCP 读取的数据会进入配置的模型上游。敏感表应使用只读连接、限制 scope，并避免把秘密存入业务数据。

## 2. 运行前提与快速开始

### 2.1 部署前提

| 依赖 | 用途 | 缺失时行为 |
|---|---|---|
| Inkstone `DB` D1 | Studio 元数据、连接、guard、历史、收藏、导出元数据、限流记录 | Studio 无法工作。 |
| `CREDENTIAL_VAULT` Durable Object | 加密数据库 token，派生每连接独立密钥 | 创建/更新/使用远端连接时报 `503 server_misconfigured`，不会明文落库。 |
| `FILES` R2 | 临时导出文件及历史 | 结果导出自动退回浏览器本地下载；R2 历史不可用。 |
| `DO_AUTH_KEY` | Vault 内部请求认证 | 本地开发可省略；非本地部署应按项目安全配置设置，空值会被视为配置错误。 |
| 已登录 Inkstone 账户 | HTTP 路由统一 `requireAuth` | 未登录请求被拒绝。 |
| 公开可达的 Turso 主机 | libSQL HTTPS 连接 | 私有地址、local/internal 域名和 URL 凭据被拒绝。 |

Studio 元数据表随项目 schema 迁移注册，当前注册版本为 187。已应用的迁移只能新增，不能修改历史语句；部署前确认目标 Inkstone D1 已完成相应迁移。

相关入口：

- [Worker 路由](src/worker/routes/development-database.ts)
- [Studio schema](src/worker/development/database/schema.ts)
- [全局 schema 注册](src/worker/db/schema.ts)
- [环境绑定类型](src/worker/env.ts)
- [wrangler 绑定示例](wrangler.toml)

### 2.2 本地启动

```bash
npm run dev
```

打开 `/development/database`。不要为了运行本文中的命令执行 `npm install`；依赖应已按锁文件安装。

### 2.3 创建连接

#### Cloudflare D1

- 填写 Cloudflare Account ID、Database ID/名称和 API Token。
- 可以使用已保存连接查询该账户的 D1 数据库列表。
- Token 只通过服务端 Vault 解密，API 响应只返回 `hasSecret`。
- Studio 当前只连接单个 D1 数据库；数据库创建、删除、重命名和 Time Travel 恢复均未集成。

#### Turso / libSQL

- URL 仅接受 `libsql://` 或 `https://`。
- 禁止查询参数、URL 用户名/密码、私有/保留地址和已知 DNS rebind 后缀。
- Token 单独存入 Vault；不要使用 `?authToken=` 或 `?tls=0`。
- 当前适配器使用 `@libsql/client/web`，远程请求默认走 HTTPS。

#### 本地 SQLite

- 支持新建空库或打开 `.db`、`.sqlite`、`.sqlite3`、`.db3` 文件。
- 单文件上限 **100 MiB**。
- 浏览器支持 Worker 时使用 SQL.js Worker；否则回退到主线程内存驱动。
- 文件读入内存，修改不会自动写回原文件。必须手动下载 `.sqlite` 二进制文件。
- 刷新、关闭标签页或崩溃会丢失未下载数据；OPFS/File System Access 持久化为 **Planned**。

### 2.4 推荐操作顺序

1. 创建只读连接并执行 `SELECT 1` 测试。
2. 读取 schema、行数和外键；确认连接指向预期环境。
3. 对目标数据库做逻辑导出或二进制导出，并记录导出时间、对象数和行数。
4. 在克隆库执行 DDL/迁移/Compare Apply。
5. 核对 `PRAGMA foreign_key_check`、关键行数、约束、视图、触发器和 `sqlite_sequence`。
6. 生产写入前临时解锁；完成后立即重新锁定。

## 3. 模块边界、状态归属与数据流

### 3.1 模块职责

| 层 | 主要路径 | 职责 | 依赖规则 |
|---|---|---|---|
| 客户端 UI | [StudioApp.tsx](src/client/features/development/database/StudioApp.tsx) | 连接/标签/弹窗编排、查询、数据网格、Schema/ERD、导入导出交互 | 只通过 `api.ts` 或 `StudioDriver` 访问数据；组件不直接访问 Inkstone D1。 |
| 客户端数据核心 | [drivers.ts](src/client/features/development/database/drivers.ts)、[sqlite-query.ts](src/client/features/development/database/sqlite-query.ts)、[transfer-ops.ts](src/client/features/development/database/transfer-ops.ts) | 远端 API 适配、SQL.js 执行、事务、分页、CSV、迁移/dump 规划 | 只依赖共享契约和浏览器/Worker API，不依赖 React 组件。 |
| 共享契约 | [shared types.ts](src/shared/development/database/types.ts) | 类型、Zod schema、SQL 分类、工具定义、错误分类、提示词 | 无网络、数据库或 UI 依赖。 |
| Worker HTTP 边界 | [development-database.ts](src/worker/routes/development-database.ts) | 认证、请求体限额、Zod 校验、限流、并发槽、历史、导出和 SSE | 调用 domain service；目前连接测试和 D1 列表仍直接调用适配器，是已知边界例外。 |
| Worker domain | [query.ts](src/worker/development/database/query.ts)、[d1.ts](src/worker/development/database/d1.ts)、[turso.ts](src/worker/development/database/turso.ts) | 写策略、单语句边界、上游执行、超时、结果规范化、错误脱敏 | 不依赖 UI；通过 store/credentials 获取元数据和秘密。 |
| Worker 存储与文件 | [store.ts](src/worker/development/database/store.ts)、[r2.ts](src/worker/development/database/r2.ts) | 用户隔离的元数据 SQL、R2 key、下载、过期清理 | 所有查询必须带 `user_id`；R2 key 必须由服务端生成。 |
| Studio Agent/MCP | [executor.ts](src/worker/development/database/executor.ts)、[tool-core.ts](src/worker/development/database/tool-core.ts)、[MCP server](src/worker/mcp/server.ts) | 受 scope/confirm/budget 约束的数据库工具 | MCP 和 Studio Agent 使用共享工具契约；主 Assistant 使用另一组 `database_*` 工具。 |
| 主 Assistant | [database-tools.ts](src/worker/assistant/database-tools.ts) | 描述、预览、受控写入、破坏性操作 prepare/commit | 通过 Assistant 工具权限和确认流程，不直接暴露凭据。 |
| 凭据与限流 | [crypto.ts](src/worker/lib/crypto.ts)、[CredentialVault](src/worker/durable/credential-vault.ts)、[throttle.ts](src/worker/lib/throttle.ts) | AES-GCM Vault、scope 派生密钥、用户/IP 预算 | 秘密不明文返回；限流键按用户和 scope 隔离。 |

### 3.2 状态归属

| 状态 | 存储位置 | 是否随 Inkstone D1 备份 |
|---|---|---|
| 远端连接、guard、收藏、历史、设置、导出元数据 | Inkstone D1 | 是 |
| 数据库 token 密文 | Inkstone D1 `secret_ciphertext` | 是，但没有 Vault 主密钥无法解密 |
| Vault 主密钥与派生密钥 | `CREDENTIAL_VAULT` Durable Object 存储 | 否 |
| R2 导出文件 | `FILES` R2 | 否 |
| 本地 SQLite 数据 | 浏览器 Worker/主线程内存 | 否 |
| 本地 guard、布局、草稿、本地历史/收藏 | 浏览器 `localStorage` | 否 |
| 被连接的 D1/Turso 业务数据 | 各自平台 | 否，除非另行执行平台备份 |

因此，只备份 Inkstone D1 不会备份远端业务库、R2 导出文件、Vault 主密钥或本地 SQLite。恢复 Inkstone 元数据时，若丢失 Vault 主密钥，必须重新填写所有数据库凭据。

### 3.3 数据流

```text
React UI
  ├─ api.ts ───────────────> Worker HTTP route ──> query/executor ──> D1 REST / libSQL
  └─ StudioDriver
       ├─ RemoteDriver ───> api.ts
       └─ SqliteWorkerDriver / MemorySqliteDriver ──> SQL.js Worker / 主线程

Worker route ──> Inkstone D1 metadata
Worker route ──> CredentialVault DO（仅加解密）
Worker route ──> R2（仅临时导出）

Studio Agent / MCP ──> executeDatabaseTool ──> executeQuery
主 Assistant ─────────> database_* tools ─────> executeQuery / executeBatch
```

### 3.4 当前架构边界

- `StudioApp`、`QueryTab`、`DataTable`、`SchemaEditor` 和 ERD 仍保留页面编排；请求身份、dirty、查询执行、ERD history 与本地偏好已下沉到专用 Hook/service。
- `DatabaseApp`、ERD、SQL 编辑器与 SQLite 实现按需加载；初始 bundle 不静态包含数据库模块。
- 平台控制面请求固定在 Cloudflare/Turso 官方 host，并通过 route 的认证、租户、guard、预算与错误脱敏边界。
- OPFS/File System Access 与本地最近文件元数据属于持久化 domain；UI 偏好统一走 `preferences.ts`，本地 SQLite 二进制仍由 driver 管理。

## 4. D1 / Turso / 本地 SQLite 驱动能力矩阵

下表描述 **Studio 产品能力**，不是平台理论能力。

| 能力 | Cloudflare D1 | Turso / libSQL | 本地 SQLite |
|---|---|---|---|
| 保存连接与测试 | Implemented | Implemented | 不适用；本地文件不入服务端连接表 |
| 单语句 SQL | Implemented | Implemented | Implemented |
| 多语句执行 | Partial：编辑器每批最多 20 条，每批原子，整段脚本不保证原子 | Partial：同上，libSQL batch 每批原子 | Partial：逐条自动提交；SQL 文件失败后继续 |
| 单次原子事务 | Partial：D1 REST batch | Partial：`client.batch(..., 'write')` | Partial：一次 `transaction()` 调用内 `BEGIN/COMMIT` |
| 跨请求手动事务 | Unsupported | Unsupported | Unsupported；没有可持有的用户事务会话 |
| 事务内禁止事务控制 | 路由限制单语句，但不提供手动事务 | 同 D1 | Implemented：拒绝 `BEGIN/COMMIT/ROLLBACK/SAVEPOINT/RELEASE` 和改变事务模式的 PRAGMA |
| 查询停止/取消 | Partial：客户端停止等待，服务端 SQL 不保证终止 | Partial：客户端停止等待，服务端 SQL 不保证终止 | Implemented：Worker 查询取消；主线程回退只能结束后拒绝 |
| 结果继续加载 | Partial：数据表分页；查询结果仍受 2,000 行/8 MiB 上限 | 同 D1 | 同 D1 |
| Keyset 分页 | Implemented，仅用于迁移/dump 规划 | 同 D1 | 同 D1；数据网格仍是 OFFSET 分页 |
| 外键开关 | Unsupported：HTTP API 不能切换连接级 `foreign_keys` | Unsupported：当前 adapter 不提供 | Implemented，仅一次迁移事务内临时关闭并恢复原状态 |
| Schema 重建 | Partial：有入外键时拒绝自动重建；无入外键时允许 | 同 D1 | Implemented：依赖图、原生 rename、重建、外键检查 |
| D1 Time Travel | Implemented：bookmark 查询/恢复与撤销 bookmark | 不适用 | Unsupported |
| Turso Branching | 不适用 | Implemented：创建新数据库，不覆盖源库 | Unsupported |
| PITR / 平台备份恢复 | Implemented：Time Travel | Implemented：PITR 创建新数据库 | Unsupported；使用 SQL dump/二进制导出 |
| SQL dump | Partial | Partial | Partial |
| 二进制数据库导出 | Unsupported | Unsupported | Implemented：手动下载当前内存数据库 |
| 自动持久化 | 云端托管 | 云端托管 | Implemented：OPFS/File System Access；不支持时保留内存并提示下载 |
| `ATTACH DATABASE` | Unsupported | Unsupported | Implemented：本地维护面板，路径参数绑定 |
| 虚拟表/FTS | 平台/原始 SQL 可能可用，Studio 不探测 | 平台/原始 SQL 可能可用，Studio 不探测 | Implemented：FTS5 创建与状态列表 |
| 视图/触发器设计器 | Implemented | Implemented | Implemented |
| JSON/NDJSON 导入 | Implemented | Implemented | Implemented |
| SQL 恢复向导 | Implemented | Implemented | Implemented |

### 4.1 能力常量的使用约束

共享 `DatabaseCapabilities` 已接入连接、查询、Schema、dump 与平台 UI。使用这些常量时必须遵守：

- `supports*` 表示驱动或引擎潜力，不自动表示对应 UI 已完成。
- `canCancelQuery`、`supportsPersistentTransaction`、`supportsAttachDatabase`、`supportsVirtualTables` 等标志必须与真实调用链同时核对。
- 新增 flag 时必须同时提供 UI 行为、不可用原因、自动化测试和本文矩阵更新。
- 不允许出现“标志为 true、按钮可点、执行时静默降级”的兼容层。

## 5. SQL、事务、取消与大小限制

### 5.1 HTTP 执行契约

| 端点 | 语义 | 限制 |
|---|---|---|
| `POST /query` | 恰好一条 SQL；返回一个 `QueryResult` | SQL 1–500,000 字符；参数最多 1,000；D1 上游实际限制更小 |
| `POST /query/batch` | 1–20 条单语句；每条独立返回结果 | 请求体 8 MiB；D1 batch 原子，Turso write batch 原子 |
| `POST /query/transaction` | 1–500 条单语句；只返回语句数 | 请求体 8 MiB；当前仍走 batch adapter 并丢弃结果，不是零物化 |
| `POST /connections/test` | 执行 `SELECT 1` | 当前没有统一 30 秒包装；取决于上游/平台；不写入历史 |
| `POST /agent/chat` | SSE Agent 流 | 单次最多 20 条消息，每条最多 20,000 字符；Agent 步骤和工具数另有限制 |
| `POST /ai/chat` | SSE SQL 生成/解释/优化 | prompt/currentSql/schemaText 各最多 20,000 字符 |

所有 SQL 语句在发送上游前必须通过共享分词器。单语句边界位于 `executeQuery`，不是只依赖编辑器；D1 单查询响应必须恰好一项，避免只读取多语句响应的第一项。

### 5.2 SQL 编辑器执行语义

- 支持 `:name` 占位符，扫描时跳过字符串、注释、引号标识符和 `::`。
- 占位符重写为 `?` 并传参数数组，不再把 `"NULL"`、`"001"`、`"true"` 等文本猜成 SQL 字面量。
- 当前占位符输入默认是字符串；需要数值时应注意 SQLite 亲和性与目标列类型。
- “执行全部”对远端多语句按 20 条分块；前批结果会保留，失败块回滚，整段脚本不保证原子。
- “执行全部”对本地 SQLite 逐条执行，每条自动提交。
- SQL 文件逐条执行并继续处理后续语句，最后报告成功/失败数量；停止按钮只在语句之间生效。
- Explain 执行 `EXPLAIN QUERY PLAN <当前首条语句>`。当前源码尚未同步更新 `executedSql`，因此 Explain 后“显示 SQL”可能仍显示旧 SQL；修复前不要把它作为审计证据。
- 结果区的“全部导出”只导出当前已加载且经过本地搜索/筛选的结果，不是整张表或完整查询结果。

### 5.3 事务语义

#### D1

- 单次 `/query/batch` 或 `/query/transaction` 对应一次 D1 REST batch，失败时由 D1 回滚整批。
- 编辑器把超过 20 条的脚本拆成多次请求，每批之间没有共同事务。
- 不提供跨请求 `BEGIN ... COMMIT` 会话。

#### Turso

- 使用 `@libsql/client/web` 的 `batch(..., 'write')`，一次调用内原子。
- 不提供跨请求手动事务。
- 当前 adapter 没有把 SQL 文本或结果做流式处理，libSQL 返回结果会先完整物化。

#### 本地 SQLite

- `runSqliteTransaction()` 在一次调用内验证全部语句，再执行 `BEGIN`、逐条执行、`COMMIT`。
- 拒绝事务控制语句及 `foreign_keys`、`defer_foreign_keys`、`journal_mode`、`locking_mode`、`synchronous`、`read_uncommitted` 的改变语法。
- `foreignKeysOff: true` 仅在原状态为 ON 时临时关闭，成功或回滚后都恢复原状态；恢复失败会显式报错。
- 单行更新/删除可带 `expectedRowsAffected: 1`；不满足时回滚。
- 远端行更新/删除在事务中追加 `CHANGES() <> 1` 断言，使行数不符在同一事务内失败。
- 该机制是一次性事务，不是交互式事务面板。

### 5.4 取消与超时

| 操作 | 当前行为 | 是否取消上游写入 |
|---|---|---|
| 远端单查询/batch/transaction | Worker 30 秒后 abort fetch；D1 使用 `AbortSignal`，Turso 关闭 client | 不保证；请求可能已被上游接受 |
| 查询编辑器普通执行 | 禁用重复执行，没有停止按钮 | 否 |
| SQL 文件 | 停止按钮设置协作式标志，在下一语句前退出 | 当前已提交语句不回滚 |
| 迁移/dump 规划读取 | 在页间/表间检查停止标志 | 尚未提交目标写入 |
| 迁移目标 transaction | 停止标志不能 abort 已发出的 transaction | 不保证；UI 明确提示可能已完成 |
| DDL 执行 | 没有停止按钮；关闭预览不等于撤销 | 不保证 |
| Agent/AI SSE | 客户端 `AbortController` 中止流 | 已发出的工具调用不保证撤销 |

**Planned**：为 `StudioDriver` 和 HTTP client 统一传递 `AbortSignal`，区分“停止等待”“客户端已断开”“数据库已取消”和“提交结果未知”。

### 5.5 核心限制

| 范围 | 当前限制 | 说明 |
|---|---:|---|
| Studio SQL API | 500,000 字符/条 | Zod 字符数，不等于字节数 |
| D1 SQL | 100 KiB/条、100 参数 | 平台限制；已提交服务端只执行通用校验，最终由上游拒绝 |
| 驱动级编辑器预检 | Planned | 不得替代服务端 Zod 校验和上游平台限制 |
| 通用参数 schema | 1,000/条 | D1 必须在发出前限制到 100 |
| 单次结果 | 2,000 行、8 MiB | 超出标记 `truncated`，不是继续加载 |
| D1 单响应读取 | 9 MiB | 8 MiB 结果预算 + 1 MiB envelope |
| D1 batch 响应读取 | 16 MiB | 聚合上限；仍会物化文本 |
| 远端超时 | 30 秒 | Studio 超时，不代表平台最大执行时间 |
| 本地文件 | 100 MiB | 打开前检查 |
| 连接数 | 200/账户 | 服务端计数 |
| 收藏查询 | 200/账户 | SQL 最多 100,000 字符 |
| 历史 | 默认 30，5–500/连接 | 存储 SQL 截断到 5,000 字符 |
| 请求体 | 连接 64 KiB；查询约 1 MiB；batch/transaction 8 MiB；导出 16 MiB；AI 64 KiB | `readJson` 强制上限 |

### 5.6 结果、参数与类型契约

- `bigint` 在安全范围内转 number，范围外转十进制字符串；JSON 不会携带原生 bigint。
- BLOB 使用 `{ "__inkstone_blob__": "<base64>" }` 包装；客户端负责展示和下载。
- D1 空结果没有列元数据时返回空 `columns`；这与本地 SQLite 能返回 prepared statement 列名不同。
- D1/Turso 超过 2,000 行会在适配器标记截断；Worker 再按 8 MiB 规范化。
- Turso 当前在 client 层完整接收结果后才截断，尚无上游流式字节上限。
- `/query/transaction` 当前仍调用 batch adapter 接收结果后丢弃，不能宣称“事务不物化行”。
- 本地 SQL.js 使用 JavaScript number，`2^53±1` 等 int64 可能已舍入；远端 bigint 文本化不能修复本地执行阶段的精度损失。
- BLOB 列在数据网格中只读；不要依赖对象包装值直接写回本地 SQL.js。

### 5.7 错误模型

- 错误分类包括 syntax、no_table、no_column、unique、foreign_key、not_null、check、constraint、type_mismatch、busy、readonly、rate_limit、timeout、permission、unknown。
- D1 batch 失败携带 `statementIndex`；查询 UI 用其标记部分执行位置。
- 上游错误详情会替换已知 token、Turso URL 和密文，压缩空白并截断到 500 字符。
- 限流返回 429；权限返回 403；SQL/约束错误通常返回 400；Vault/R2 配置缺失返回 503。

## 6. 安全模型

### 6.1 Secret Vault

1. 连接 secret 去除首尾空白，长度 1–4,096；空白创建被拒绝。
2. `sealConnectionSecret()` 调用 `encryptDatabaseSecret()`，scope 为 `database:<connectionId>`。
3. Vault 使用 32 字节主密钥，经 HKDF-SHA-256 按 scope 派生 AES-GCM-256 密钥。
4. 每次加密生成 12 字节随机 IV，scope 作为 additional data；密文格式为 `v1.<base64url>`。
5. Inkstone D1 只保存密文；连接 API 只返回 `hasSecret`。
6. 更新 secret 支持三态：省略保留、空字符串清除、非空替换。
7. 缺少 Vault、密文无法解密或 scope 不匹配时显式失败，不回退为明文存储。

Vault 主密钥丢失或 Durable Object 被重建后，旧密文不可恢复。不要在备份说明中把“D1 已备份”写成“凭据可恢复”。

### 6.2 用户隔离与 URL/SSRF 边界

- 所有 Studio HTTP 路由先 `requireAuth`。
- store 的每个连接、收藏、历史、guard、导出查询都带 `user_id`；跨用户 ID 返回不存在。
- R2 key 由服务端生成：`development/database/<format>/<userId>/<fileId>.<ext>`。
- 导出下载要求认证、按用户查元数据，响应为 `private, no-store`。
- Turso URL 禁止 query、userinfo、非 `libsql://`/`https://` 协议、私有/保留 IP、local/internal 后缀和已知 rebind 后缀。
- 当前 SSRF 守卫不解析任意域名的 DNS A/AAAA；自定义域名若解析到内网，仍依赖 Cloudflare 网络边界和运维配置。不要把任意用户域名当作默认可信内网目标。

### 6.3 连接 Guard

| Guard | 服务端行为 | 客户端行为 |
|---|---|---|
| `readOnly` | 写语句直接 403；临时解锁窗口内可写 | 写操作前要求确认/解锁 |
| `production` | 写语句必须带 `confirmProduction: true` | 显示生产确认 Modal |
| `unlockedUntil` | 0–60 分钟；到期自动恢复只读 | 显示解锁状态 |
| 重新设为 readOnly | 同时清零 `unlockedUntil` | 更新本地状态 |
| 本地 SQLite guard | 不经过服务端 | 仅 `localStorage` 提示，不是安全边界 |

写分类由共享 SQL 分词器完成，包含 INSERT/UPDATE/DELETE/DROP/ALTER/CREATE/REPLACE/TRUNCATE/ATTACH/DETACH/VACUUM/REINDEX/SET/ANALYZE。只读 PRAGMA 使用白名单；未知 PRAGMA 保守判为写；`page_size`/`encoding` 带赋值判为写；WITH/EXPLAIN 会扫描顶层写动词。

该分类器是策略边界，不是完整 SQL 语义引擎。生产环境仍必须使用最小权限数据库 token，不能只依赖 Studio guard。

### 6.4 Studio Agent 与 MCP

#### Studio Agent

- `allowWrites` 默认 false。
- `run_query`/`explain_query` 含写语句或多语句时，写开关关闭会直接拒绝。
- `run_query` 写操作需要 `confirm: true`；DROP、TRUNCATE、无 WHERE 的 DELETE/UPDATE 被拒绝，要求用户回到查询编辑器。
- `explain_query` 只接受单条只读语句。
- 单次 Agent 步骤上限为 `min(8, settings.maxAgentSteps)`；工具调用总数受 `maxToolCalls` 限制，默认 10、配置上限 20。
- 工具结果最多 200 行，单元格字符串截断到 500 字符；BLOB 只显示长度。

#### MCP

- 所有数据库工具要求 `database:read`。
- `run_query` 最终被判为写时，还要求 `database:write`、账户 `writeEnabled` 和 `confirm: true`。
- 写工具使用 write budget，读工具使用 read budget；不会把确认写计入读预算。
- MCP 数据库读预算为 600 次/分钟/用户/scope，写预算为 120 次/分钟/用户/scope。
- 被账户关闭的工具不会注册，`tools/list` 和 `tools/call` 都不可见。

#### 主 Assistant

主 Assistant 的 `database_*` 工具是另一套契约，包含 read/write/destructive 权限。破坏性工具采用 prepare/commit 确认；其 SQL 字段上限为 20,000 字符，普通结果最多 100 行。不要把它与 Studio Agent/MCP 的工具名或行数混用。

### 6.5 HTTP 限流、并发与导出配额

| 工作类型 | 每用户 + 调用 IP 每分钟预算 |
|---|---:|
| query | 120 |
| query-batch | 30 |
| query-transaction | 20 |
| ai | 12 |
| agent | 8 |
| connections | 60 |
| connections-test | 20 |
| exports | 60 |

其他限制：

- 单用户最多 **2 个并发查询**；槽位 TTL 10 分钟，正常结束会删除，异常残留靠 TTL 回收。
- 连接创建、收藏创建、导出上传使用账户锁；锁 TTL 2 分钟，防止并发计数/配额竞态。
- 单导出文件最大 8 MiB。
- 每账户最多 20 个导出文件、总计 64 MiB、每天 20 次上传。
- 导出 TTL 24 小时；R2 没有自动对象 TTL，当前仅在上传/列表时懒清理。
- Assistant 模型请求日配额默认 200、配置上限 2,000；数据库 Agent 还受上述步骤/工具数限制。

### 6.6 安全限制

- 本地 SQLite 不经过服务端 Vault、scope、HTTP 限流或生产 guard；所有保护都在浏览器内。
- R2 临时导出可能包含敏感数据，必须按短期临时文件处理，不作为长期归档。
- Studio 没有完整操作审计和指标面板；查询历史不是审计日志，且 SQL 会截断。
- token 轮换、撤销和按连接只读 token 管理尚未提供产品界面。
- AI 上游、schema 和工具结果可能包含业务数据；不要假设模型上游与 Inkstone 同信任域。

## 7. 导入、导出、迁移、对比与备份语义

### 7.1 结果导出

| 格式 | 内容 | 重要语义 |
|---|---|---|
| CSV / 自定义分隔符 | 当前加载行、可选选中行 | 默认 UTF-8 BOM；可配置分隔符、引号、行尾和 NULL 文本；字符串公式前缀会加 `'` 中和 |
| JSON | 对象数组 | 不安全 bigint 转字符串；BLOB 编码为 `X'hex'` 文本 |
| SQL | 逐行 `INSERT INTO ... VALUES ...` | 只有数据，没有 schema、事务、约束或序列 |
| TXT | R2 API 支持的文本格式 | Studio 当前 UI 主要使用 CSV/JSON/SQL；API 仍接受 txt |

- “全部”指当前结果网格的全部已加载行，不是数据库全表。
- 截断结果会显示警告，但仍允许导出；必须把文件标记为不完整。
- 浏览器本地下载不经过 R2；R2 上传失败会退回本地下载并显示警告。
- R2 历史是账户级，不按连接隔离；文件名和内容可能敏感。
- 下载文件名会移除控制字符并编码 `Content-Disposition`，避免响应头注入。

### 7.2 Schema 与文档导出

- `*.schema.sql` 汇集表、索引、视图、触发器的原始 SQL。
- 不包含数据、`sqlite_sequence`、DROP、事务或外键开关。
- 依赖顺序不是完整恢复计划；不要直接在已有对象的生产库执行。
- Markdown 文档导出用于 schema 说明，不是迁移文件。

### 7.3 CSV 导入

| 限制 | 值 |
|---|---:|
| 文件 | 1 MiB，严格 UTF-8；拒绝 UTF-16/UTF-32/UTF-7/NUL |
| 数据行 | 5,000 |
| 列 | 1,000 |
| 单元格总数 | 100,000 |
| 单元格字符 | 100,000 |
| 单记录字符 | 120,000 |

行为：

- 默认逗号，自动检测逗号、分号、Tab；支持无表头。
- 严格处理未闭合引号、闭引号后字符、未加引号字段中的引号、列数不一致和空行策略。
- 错误带行/列；空、无效、过大三态可见。
- 可映射到已有列或跳过列；`nullText` 精确匹配时写 NULL，其余值按字符串传入。
- 新表类型根据前 200 个非空值推断 INTEGER/REAL/TEXT；推断不是 schema 设计保证。
- 新表创建和全部 INSERT 在一个 transaction 中，最多 500 条语句；失败整体回滚。
- 当前没有 JSON/NDJSON 导入，也没有 CSV 公式注入扫描；导出公式中和不等于导入内容可安全打开。

### 7.4 SQL Dump

`DatabaseDumpDialog` 生成逻辑 SQL 文件，可包含结构、数据、对象和 `DROP TABLE IF EXISTS`。

- 数据按 keyset 分页，每页 500 行；每表最多 20,000 行、总计 100,000 行。
- 最多 5,000 条语句、16 MiB SQL；超限报错，不静默截断。
- 保留 AUTOINCREMENT 表的 `sqlite_sequence`。
- 结构包含索引；对象包含视图/触发器，按依赖闭包和拓扑顺序生成。
- 文件以 `PRAGMA foreign_keys = OFF` 开始、`ON` 结束；恢复时必须在事务外执行才有效。
- dump 在浏览器内累积完整字符串，不是流式写文件。
- **没有跨页、跨表一致性快照**。导出期间源库变化会产生混合时点数据。
- 没有备份时间、来源、schema 版本、行数清单、校验和、加密或恢复预检。
- `dropFirst` 具有破坏性；恢复失败可能留下部分对象/数据。

因此 SQL dump 是“逻辑导出”，不是严格备份。大库或生产备份应使用平台原生工具，或在停止写入后导出并独立校验。

### 7.5 跨连接迁移

`DataTransferDialog` 的源可以是远端或本地，目标目前只能是另一已保存远端连接。

- 模式：both、structure、data。
- 目标只读时拒绝；生产目标要求确认。
- 先创建全部选中表，再按外键拓扑父到子插数据，最后创建索引、视图、触发器。
- 外键环在 data 模式拒绝；structure-only 可生成循环结构。
- 视图按真实依赖闭包选择，CTE 名称不会误当表依赖。
- 保留 AUTOINCREMENT 序列；分页期间列集合变化会报错。
- 每表 5,000 行、总计 50,000 行、16 MiB、500 条语句；超限在提交前失败。
- data-only 要求目标表已存在且列兼容；不提供 upsert、drop 或冲突合并。
- 源读取没有一致性快照；目标在一个 transaction 中提交。
- 停止只能中止规划读取；目标 transaction 发出后可能完成。

### 7.6 Schema / Data Compare

- Schema Compare 生成缺失表、可安全 `ADD COLUMN`、变化索引/视图/触发器的 DROP/CREATE。
- 类型、NOT NULL、PK、删列等不能安全自动表达的变化标记 manual，不自动执行。
- 已提交基线的 `ADD COLUMN` 只生成列名和类型，可能丢失 UNIQUE/DEFAULT/CHECK/REFERENCES；完整列定义与 manual 限制属于在途整改，合入前不得宣称约束无损。
- Data Compare 读取最多 2,001 行；截断时禁止 Apply 和 DELETE。
- key 必须在已读取行中唯一；只比较共有列。
- 结果绑定目标连接/文件、mode、表和 key 列表；目标变化后必须重新比较。
- Apply 前重新读取并要求语句完全一致；之后在目标 transaction 中执行。
- 重读与提交之间仍存在竞态；没有通用乐观锁/version 列。
- Schema Compare 不会自动删除源中不存在的目标表。

### 7.7 本地二进制导出

- `db.export()` 导出当前 SQL.js 内存数据库字节。
- 下载后 `markSaved()` 清除 dirty 标记。
- 导出不是文件系统快照；应在停止写入后执行。
- 重新打开下载文件即可恢复本地库，但 Studio 没有“最近文件”“另存为”或自动保存。

### 7.8 备份与恢复 Runbook

#### Studio 当前提供的备份

| 对象 | 可用方式 | 完整性 |
|---|---|---|
| 本地 SQLite | 手动二进制 `.sqlite` | 当前内存状态；导出期间应停止写入 |
| D1/Turso 逻辑数据 | SQL dump | 有行/字节/语句上限，无一致性快照 |
| Schema | schema SQL / Markdown | 无数据、无恢复保证 |
| 结果子集 | CSV/JSON/SQL | 只含当前加载行，可能截断 |
| R2 导出 | 24 小时临时文件 | 不是备份，可能已清理 |
| D1 Time Travel / Turso PITR | External only | Studio 未集成 |

#### 推荐恢复流程

1. 在隔离的克隆库恢复，不直接覆盖生产。
2. 确认 SQLite 版本、页面大小、编码、外键设置和目标平台限制。
3. 先恢复结构，再恢复数据，最后恢复索引、视图、触发器和序列。
4. 执行 `PRAGMA foreign_key_check`、`integrity_check`/`quick_check`，核对表/列/行数和关键业务计数。
5. 对 SQL dump 超限、截断或来源期间有写入的文件，标记为“不完整”，不要当作全量恢复。
6. 恢复 Inkstone 元数据时保留 Vault Durable Object/主密钥；否则重新填写连接 token。
7. 记录恢复时间、来源文件校验和、目标环境、执行人和校验结果。

平台原生备份/恢复、自动快照、备份目录、校验和与恢复向导均为 **Planned**。

## 8. 已知限制与风险边界

| ID | 限制 | 影响与当前规避 |
|---|---|---|
| KL-01 | 远端取消只停止客户端等待 | D1/Turso 服务端 SQL 可能继续；写操作超时后先重读目标状态再重试。 |
| KL-02 | 没有跨请求手动事务 | 多语句编辑器按条/批提交；需要原子性时使用明确 transaction 入口。 |
| KL-03 | Turso 结果先完整物化；transaction 仍走 batch adapter | 大结果/大事务可能先耗尽内存；必须下推 LIMIT 并控制批量。 |
| KL-04 | 迁移/dump 无一致性快照 | 源库并发写入会混入不同时点；生产导出前停写或使用平台备份。 |
| KL-05 | BLOB 网格仍按只读列处理 | 参数契约支持 BLOB，但行内网格不提供二进制编辑；使用受控 SQL 或外部工具。 |
| KL-06 | D1 空结果可能丢列名 | 空结果元数据不一致；需要列名时显式查询或使用 LIMIT/结构查询。 |
| KL-07 | schema 加载受 2,000 行/8 MiB 限制 | `schema.truncated` 时迁移/dump 拒绝，DDL 转 manual；缩小对象范围或外部导出。 |
| KL-08 | 远端 DDL 的 `PRAGMA foreign_key_check` 结果被 transaction 丢弃 | 不能视为提交前硬校验；远端重建需额外平台/人工验证。本地有 CHECK 表硬失败。 |
| KL-09 | 主线程 SQLite 回退不能抢占同步查询 | 停止只能在操作结束后拒绝；文件型 Worker 支持真正取消。 |
| KL-10 | 本地元数据仍使用 localStorage | UI 偏好已统一服务；OPFS 与最近文件属于持久化 domain，清理浏览器数据会丢失。 |
| KL-11 | R2 TTL 仅懒清理 | 长期无上传/列表活动时过期对象和元数据仍保留；运营侧需补维护任务。 |
| KL-12 | 平台原生导入上限与轮询限制 | D1 原生导入 8 MiB；取消只停止 Studio 轮询，Cloudflare 后台任务可能继续。 |
| KL-13 | 真实 D1/Turso、登录态浏览器、读屏未完成验收 | 自动化 mock 通过不代表真实平台兼容；见第 9 节矩阵。 |
| KL-14 | 分块失败不逐行重试 | 不确定的 batch 失败会整块计失败，避免重复写入；先重读再补插。 |
| KL-15 | 多语句脚本原子性有限 | 远端每 20 条一批，本地逐条；设计幂等脚本并记录失败位置。 |
| KL-16 | 导出只含当前结果 | 不是全表备份；需要全量时使用 dump/平台导出。 |
| KL-17 | 可访问性自动化不等于 WCAG 认证 | 键盘路径与静态规则已覆盖；仍需真实读屏、主题对比度和触控验收。 |

## 9. 测试与真实浏览器验收

### 9.1 自动化测试命令

以下命令用于开发与提交前验证；本文档任务不安装依赖，也不把未运行命令写成通过。

```bash
# 数据库 Studio 全套测试
npm run test:file -- tests/development-database

# 安全、SQL 边界与上游响应
npm run test:file -- \
  tests/development-database-security-boundary.test.ts \
  tests/development-database-sql-classifier.test.ts \
  tests/development-database-query.test.ts \
  tests/development-database-executor.test.ts

# 本地驱动、DDL、Schema 与行安全
npm run test:file -- \
  tests/development-database-local-driver.test.ts \
  tests/development-database-ddl-execution.test.ts \
  tests/development-database-diagram-ddl.test.ts \
  tests/development-database-schema.test.ts \
  tests/development-database-constraints.test.ts

# 迁移、dump 与 CSV
npm run test:file -- \
  tests/development-database-core.test.ts \
  tests/development-database-transfer.test.ts \
  tests/development-database-csv-strict.test.ts

# API、Vault、MCP、Agent、R2 与资源预算
npm run test:file -- \
  tests/development-database-api.test.ts \
  tests/development-database-store.test.ts \
  tests/development-database-vault.test.ts \
  tests/development-database-mcp.test.ts \
  tests/development-database-ai.test.ts \
  tests/development-database-r2.test.ts

# UI 状态与数据完整性
npm run test:file -- \
  tests/development-database-studio-state.test.tsx \
  tests/development-database-schema-editor.test.tsx \
  tests/development-database-data-integrity-ui.test.tsx \
  tests/development-database-grid-keyboard.test.tsx

# 类型、静态门禁与构建
npm run typecheck
npm run typecheck:tests
npm run i18n:check
npm run comments:check
npm run hooks:check
npm run a11y:check
npm run lint
npm run build
```

数据库相关测试同时位于 `tests/` 与组件目录；提交前运行完整集合：

```bash
npm run test:file -- tests/development-database src/client/features/development/database
```

真实浏览器性能采样使用 Chrome DevTools，不需要新增依赖：

```bash
# 仅在 INKSTONE_EPHEMERAL_DEV=1 的隔离开发服务上使用 --setup-owner
node scripts/profile-database-studio.mjs \
  --url http://127.0.0.1:5173/development/database \
  --width 1440 --height 900
```

`--setup-owner` 会创建随机凭据的专用测试 owner，只能用于临时数据库；不得对持久化开发或生产数据使用。`--smoke` 验证本地建库与 SQL 执行，`--deep-local` 覆盖数据编辑、视图、CSV、SQL 恢复、下载重开、100 MiB 拒绝、memory fallback 与 320px，`--focus-only` 验证 Modal 焦点/ESC，`--responsive` 覆盖 1280/1180/320 与常见 accent，`--audit-only` 输出对比度、触控、命名和性能指标。

`npm run gates` 包含强制类型检查、测试类型检查、静态门禁和 lint；`npm run gates:full` 还包含全量单元测试与构建。超时或被终止不能记为通过。

### 9.2 自动化覆盖边界

| 测试组 | 当前覆盖 |
|---|---|
| security-boundary / query | 单语句、只读 Explain、D1 双结果拒绝、超时、结果行/字节上限、错误脱敏 |
| sql-classifier | ANALYZE、PRAGMA setter、写动词与触发器等分类 |
| local-driver / ddl-execution | rowid/PK、单行断言、事务控制拒绝、FK 状态恢复、真实 SQLite 重建与依赖对象 |
| transfer / csv-strict | keyset、拓扑、视图闭包、序列、截断/预算、严格 CSV 与原子导入 |
| api / store / vault | 用户隔离、secret 三态、guard、生产确认、连接校验 |
| mcp / ai | scope、read/write budget、confirm、Agent 写开关与工具预算 |
| r2 / api 资源测试 | key 隔离、下载头、过期清理、失败保留元数据、并发/配额 |
| UI 测试 | Compare 目标绑定、Schema 请求身份、dirty 导航、NULL/空串、部分结果、执行锁、焦点与网格键盘 |
| platform / local | D1 Time Travel/原生 SQL、Turso Branch/PITR/token、OPFS/最近文件/ATTACH/FTS5 |
| performance | 8 MB SQL <100 ms、2000×64/100 列虚拟化、2000 对象限量、ERD/minimap/PNG/dump 预算 |
| preferences / restore | 统一偏好读写、损坏 JSON 回退、SQL/JSON 恢复与源语句定位 |

这些测试主要使用 D1/libSQL mock、SQLite 测试替身或 jsdom，**不等于真实 D1/Turso/浏览器验收**。

### 9.3 真实浏览器验收前置条件

- 使用专用测试账户、专用 D1/Turso 测试库和本地 SQLite 夹具；禁止生产数据。
- 准备只读 token、可写 token、生产标记连接各一套；MCP 准备 read-only 与 read/write key。
- 浏览器开发者工具、网络限流、屏幕阅读器和键盘可用。
- 记录浏览器版本、视口、主题、accent、是否减少动画、Worker 是否可用。
- 每个用例记录开始/结束时间、SQL/文件校验和、返回状态、截图和清理结果；不记录 token。
- 当前所有真实浏览器用例均为 **未执行**，不得预勾选。

### 9.4 真实浏览器验收矩阵

| ID | 场景与关键步骤 | D1 | Turso | Local | 视口/输入 | 预期结果 |
|---|---|---|---|---|---|---|
| BR-01 | 登录、创建/编辑/测试连接；secret 保留/替换/清除；刷新后 `hasSecret` 正确 | 必测 | 必测 | 不适用 | 1440 + 键盘 | 无明文 token 响应；清除后查询明确失败；旧数据库列表不覆盖新账户 |
| BR-02 | Read-only 写拒绝、临时解锁、到期；Production 未确认/确认 | 必测 | 必测 | 仅客户端提示 | 1440 | 服务端最终拒绝生效；解锁到期恢复；生产确认不是永久开关 |
| BR-03 | 单 SQL、多 SQL、Explain、显示 SQL、历史/收藏 | 必测 | 必测 | 必测 | 1440 + 键盘 | 单语句边界正确；部分结果可见；Explain 后显示 SQL 不得误导 |
| BR-04 | `:name` 绑定 `"001"`、`"NULL"`、`"true"`、空串；D1 101 参数 | 必测 | 必测 | 必测 | 1440 | 文本类型保持；D1 超限在发请求前禁用并说明原因 |
| BR-05 | 2,001 行与大单元格触发截断；导出截断结果 | 必测 | 必测 | 必测 | 1440 | 显示 `truncated`；导出文件明确不完整；不出现“完整导出”提示 |
| BR-06 | 长查询等待超时；SQL 文件停止；迁移目标 transaction 停止 | 必测 | 必测 | 必测 | 1440 | UI 不谎称数据库已取消；已提交语句/事务状态可核对 |
| BR-07 | 数据网格翻页、多列排序、筛选、搜索；dirty 后导航 | 必测 | 必测 | 必测 | 1440 + 键盘 | 未提交编辑有守卫；请求乱序不覆盖新状态；关闭 tab 不静默丢草稿 |
| BR-08 | 单行更新/删除：可空 PK、遮蔽 rowid、重复 key、并发变化 | 必测 | 必测 | 必测 | 1440 | 只影响一行；0/2 行触发回滚；无安全 key 时只读 |
| BR-09 | 行详情 NULL/空串切换、仅 dirty diff 保存；网格 NULL 未修改确认 | 必测 | 必测 | 必测 | 1440 + 读屏 | NULL 与空串可区分；未修改列不写；记录网格内联编辑已知限制 |
| BR-10 | Schema 加列、原生 rename、重建；远端入外键 manual；本地 FK 违规回滚 | 必测 | 必测 | 必测 | 1440 | DDL 预览与执行一致；manual 不静默执行；视图/触发器保持可用 |
| BR-11 | Schema 草稿未保存时刷新/切表/关 tab | 必测 | 必测 | 必测 | 1440 | 不得静默覆盖；若仍覆盖，记录为失败并引用 KL-10 |
| BR-12 | CSV 正常、无表头、映射、NULL；坏引号、列数、编码、超限 | 必测 | 必测 | 必测 | 1440 | 错误带行/列；失败无部分提交；新表+数据原子 |
| BR-13 | 结果 CSV/JSON/SQL、选中行、公式前缀、R2 上传/下载/删除/配额 | 必测 | 必测 | 结果导出必测 | 1440 | 文件内容/文件名正确；跨用户 404；配额 429；过期清理可重试 |
| BR-14 | 迁移父到子、视图闭包、序列、FK 环、截断、目标切换 | 必测 | 必测 | 作为源 | 1440 | 目标 transaction 原子；超限不提交；停止不误报成功 |
| BR-15 | Compare A→B 竞态、目标绑定、2001 行、重复 key、Apply 前重读 | 必测 | 必测 | 目标文件 | 1440 | 旧结果不能应用到 B；截断/变化后必须重比较 |
| BR-16 | 本地打开/新建/修改/下载/重开；100 MiB 拒绝；Worker 与 memory fallback | 不适用 | 不适用 | 必测 | Chrome/Edge/Firefox | dirty 提示、二进制可重开、刷新丢失风险有提示 |
| BR-17 | Studio Agent/MCP read scope、write scope、confirm、Explain 多语句、预算 | 必测 | 必测 | MCP 不适用 | 1440 + API 客户端 | 只读不能写；超预算不调用 executor；token 不进入结果 |
| BR-18 | Modal/Menu/Drawer/Tab/Grid/ERD 键盘与焦点 | 必测 | 必测 | 必测 | 全键盘 + 读屏 | 焦点进入/归还、ESC、焦点不逃逸、屏外节点可达 |
| BR-19 | 1440、1280、1180、390px；侧栏/AI/助手/结果工具栏 | 必测 | 必测 | 必测 | 桌面/窄屏/移动 | 无页面级横向溢出；主操作可达；弹窗不遮死关闭路径 |
| BR-20 | 亮/暗主题、accent、减少动画、对比度、触控目标 | 必测 | 必测 | 必测 | 主题/粗指针 | 文本对比度 AA；焦点可见；动画可减弱；触控目标合理 |
| BR-21 | 8 MB SQL、2,000 对象、200 表 ERD、20k 行 dump | 必测 | 必测 | 必测 | Performance 面板 | 记录 long task/内存/取消；未达预算前不得宣称性能合格 |
| BR-22 | 真实平台限制：D1 100 KiB/100 参数、Turso TLS、平台超时/大响应 | 必测 | 必测 | 不适用 | 网络限流 | 错误可分类、不泄露 secret、不静默截断 |

本次已执行的真实浏览器子集（Chrome 158.0.8127.37，隔离临时 D1，随机测试 owner）：

- **BR-03 / Local**：新建 OPFS 本地库，在 CodeMirror 输入并执行 `SELECT 1;`，结果网格返回 1 行 1 列，SQL 与耗时/影响行数可见。
- **BR-07~09 / Local**：建父子表与外键，网格显示 NULL/空串；单行编辑提交成功，排序触发 dirty 确认，取消后编辑保留。
- **BR-10 / Local**：通过 SQL 定义页创建视图，DDL 预览与执行一致，侧栏出现新视图。
- **BR-12 / Local**：CSV 文件上传、预览、映射并导入 child 表成功。
- **BR-16 / Local**：二进制下载、重新打开并恢复表/视图、100 MiB 超限拒绝、禁用 OPFS 后 memory fallback 均通过。
- **BR-18**：连接弹窗自动聚焦，Tab 保持在弹窗内，ESC 关闭并归还焦点。
- **BR-19**：1440、1280、1180、390、320px 均无页面级横向溢出；主操作可达。
- **BR-20**：亮/暗主题、blue/violet/emerald/amber/rose accent 的文本对比度失败均为 0，未命名控件均为 0；390/320px 触控小目标为 0；减少动画媒体查询生效。
- **BR-21（Local/组件预算）**：主操作反馈 p95 34.6~87.6ms；8 MB SQL、2000 对象、列虚拟化、ERD/minimap/PNG/dump 自动化预算通过。

D1/Turso 真实账号、其余驱动组合、网络限流、下载重开和读屏用例未执行，不得预勾选。

### 9.5 验收证据模板

```text
用例 ID：
日期 / 执行人：
浏览器 / 版本 / 视口 / 主题：
连接类型 / 测试库别名（不含 token）：
夹具文件 / SHA-256：
操作 SQL 或文件摘要：
实际结果 / 状态码 / 截图路径：
是否发生部分提交 / 如何确认：
清理步骤与结果：
结论：PASS / FAIL / BLOCKED
关联限制或 issue：
```

## 10. 故障排查

| 现象 | 可能原因 | 处理 |
|---|---|---|
| `401` 或登录页 | Inkstone 会话过期 | 重新登录；不要把这当成数据库 token 错误。 |
| `403 read-only` | 连接 guard 为只读且未解锁 | 确认目标环境后临时解锁；完成后重新锁定。 |
| `403 confirmation_required` | 生产连接缺少显式确认 | 重新阅读 SQL/DDL，使用确认入口；不要自动重试。 |
| `403 OAuth scope required` | MCP key 缺 `database:read`/`database:write` | 重新签发最小 scope；写还需账户开关和 confirm。 |
| `429 too_many_attempts` | 用户/IP 预算、2 并发槽、MCP budget | 读取 `Retry-After`，减少并发；写操作先核对是否已提交。 |
| `429 quota_exceeded` | 导出 20 文件/64 MiB/每日 20 次 | 删除不再需要的导出，等待日预算重置。 |
| `503 server_misconfigured` | 缺 `CREDENTIAL_VAULT` | 部署 Vault binding；不要临时改成明文存储。 |
| `503 storage_unavailable` | 缺 `FILES` R2 | 使用本地下载，或配置 R2；不影响已有本地数据库。 |
| Turso URL 被拒绝 | query、userinfo、协议错误、私有地址 | 使用无参数 `libsql://`/`https://` URL，token 单独填写。 |
| Turso TLS/连接失败 | 自定义域名证书、网络、平台状态 | 用 `SELECT 1` 测试；检查 DNS/防火墙；不要通过 `tls=0` 绕过。 |
| D1 SQL 过大/参数过多 | 100 KiB/100 参数 | 拆分语句、减少 bind、下推 LIMIT；不要把脚本塞进单查询。 |
| D1 返回多个 result | 上游把多语句当 batch | 检查是否绕过单语句入口；使用 batch API，不要忽略额外结果。 |
| `413 response exceeded` | D1 响应超过 9/16 MiB | 缩小 SELECT 列/行，使用分页；不要反复请求同一大结果。 |
| `timeout` | 30 秒 Studio 超时或平台超时 | 优化 SQL/索引；写操作重新读取确认提交状态。 |
| `database is locked/busy` | 并发写、长事务、外部写入 | 停止并发，等待重试；检查是否有未结束的外部事务。 |
| `Expected 1 affected row` | key 不安全或并发修改 | 刷新行，重新选择；不要去掉断言后重试。 |
| 外键/约束错误 | 数据顺序、约束、类型不匹配 | 按父到子顺序；检查 NULL/默认值/CHECK；先回滚再修。 |
| 结果 `truncated` | 2,000 行或 8 MiB 上限 | 使用更小查询或 keyset 分页；不要把截断文件当完整备份。 |
| Schema `truncated` / DDL manual | schema 超限、入外键、依赖无法安全重写 | 缩小对象范围；使用原生 rename/手工迁移；先在克隆库验证。 |
| Compare Apply 禁用 | 目标/mode/table/key 变化或数据截断 | 重新运行 Compare；不要复制旧 SQL 到新目标。 |
| CSV 行/列错误 | 引号、编码、列数、限制 | 按错误行列修文件；保存为 UTF-8；拆分大文件。 |
| 本地文件打不开 | 损坏、加密、非 SQLite、超过 100 MiB | 用外部 SQLite 检查；不要覆盖唯一原件。 |
| 本地修改消失 | 刷新/关闭/切换时未下载 | 检查 dirty 提示；恢复只能依赖此前下载的二进制。 |
| R2 导出 404 | 已删除、过期清理或对象缺失 | 重新导出；Lazy TTL 不是长期归档。 |
| Secret 无法解密 | Vault binding/主密钥/密文 scope 不匹配 | 重新填写 token；不要导出密文到日志或 issue。 |
| AI `no_model` / quota | 未配置模型或日请求预算 | 配置 Assistant 模型；写开关和工具预算独立检查。 |
| 页面卡顿 | 大 SQL、多列、大 schema/ERD、全量 dump | 减少列/对象/行；使用性能面板记录；不要同时跑多个导出。 |

排查时优先记录：时间、账户 ID（不含凭据）、连接 ID/类型、操作类型、HTTP 状态、错误 kind、是否 `truncated`、`statementIndex`、截图和复现 SQL 摘要。Worker 日志中的 `[inkstone]` 前缀可辅助定位，但不要上传 token 或完整敏感行。

## 11. 维护规则

修改数据库 Studio 时，同步检查本文是否需要更新：

- 新增驱动或 capability flag：更新矩阵、限制、安全模型和测试。
- 修改 SQL/事务/取消：更新第 5 节和故障排查。
- 修改 Vault、scope、guard、限流：更新第 6 节，并补越权/配额测试。
- 修改导入导出/迁移/备份：更新第 7 节，明确原子性、快照、截断和恢复语义。
- 新增真实环境验证：在第 9 节记录证据，不预填 PASS。
- 删除废弃能力：直接删除代码和文档，不保留长期 fallback。

提交前至少执行相关测试、类型检查、静态门禁和构建；无法验证的项目必须写明原因和风险。不要安装依赖、修改锁文件、提交生成物或在文档中写入真实凭据。

## 12. 参考资料

### 项目源码

- [客户端数据库模块](src/client/features/development/database/StudioApp.tsx)
- [Worker 数据库路由](src/worker/routes/development-database.ts)
- [共享类型与限制](src/shared/development/database/types.ts)
- [共享 Zod 契约](src/shared/development/database/schemas.ts)
- [SQL 分类与分词](src/shared/cloudflare/sql-utils.ts)
- [查询执行与结果规范化](src/worker/development/database/query.ts)
- [D1 适配器](src/worker/development/database/d1.ts)
- [Turso 适配器](src/worker/development/database/turso.ts)
- [迁移与 dump 规划](src/client/features/development/database/transfer-ops.ts)
- [DDL 计划](src/client/features/development/database/diagram-ddl.ts)
- [行安全](src/client/features/development/database/row-ops.ts)
- [审查与整改计划](DATABASE_STUDIO_REVIEW_PLAN.md)
- [项目工程原则](AGENTS.md)

### 平台文档

- [Cloudflare D1 Limits](https://developers.cloudflare.com/d1/platform/limits/)
- [Cloudflare D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)
- [Turso Branching](https://docs.turso.tech/features/branching)
- [Turso Point-in-Time Recovery](https://docs.turso.tech/features/point-in-time-recovery)
- [SQLite Foreign Key Support](https://www.sqlite.org/foreignkeys.html)
- [SQLite PRAGMA](https://www.sqlite.org/pragma.html)
- [SQLite SQL Language](https://www.sqlite.org/lang.html)
- [Origin Private File System](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system)
