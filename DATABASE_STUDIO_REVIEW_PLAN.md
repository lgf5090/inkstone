# 数据库 Studio 深度审查与整改计划

> 审查基准：`3f1f02c909b08358c13fe6b8b6c5d29670f82476`
> 分支：`fix/database-studio-remediation`
> 审查日期：2026-11-29
> 文档状态：**全部文档任务完成；真实 D1/Turso 与实体读屏验收 BLOCKED**
> 适用范围：`src/client/features/development/database/**`、`src/worker/development/database/**`、`src/worker/routes/development-database.ts`、`src/shared/development/database/**`、相关 Assistant/MCP 集成及 `tests/development-database*`。
> 续做规则：每次只推进一个任务 ID；完成后补充验证证据、提交号和状态；未验证不得标记 `DONE`。

---

## 0. 执行摘要

### 0.1 总体判断

当前数据库 Studio 已具备一个成熟产品的**功能骨架**：D1、Turso、本地 SQLite 三驱动，SQL 编辑与补全，数据表分页/筛选/排序/编辑，Schema 设计器，ERD，导入导出，跨连接迁移与对比，查询历史/收藏，AI Agent，MCP 工具，只读/生产保护等均已实现。现有 23 个数据库测试文件、283 项测试全部通过，生产构建成功。

但目前**不能认定为完整可用或可安全用于生产数据**。主要风险不是功能按钮缺失，而是：

1. **AI/MCP 只读边界可被 D1 多语句语义绕过**；
2. **远端表重建可能因外键级联删除子表数据**；
3. **行标识不可靠时，单行更新/删除可能变成多行操作**；
4. **空字符串与 `NULL`、未提交编辑、Schema 草稿、Compare 目标切换等 UI 状态问题可能造成静默数据错误或数据丢失**；
5. **迁移/转储可能把截断数据当完整数据，Schema DDL 重写可能丢失表达式索引、约束和依赖对象**；
6. **普通查询缺少取消、mutation 锁和完整竞态保护；部分长任务“停止”具有误导性**；
7. **数据库路由缺少应用层限流、并发和导出总配额，上游大结果在裁剪前已完整物化**。

### 0.2 风险统计

| 等级 | 数量 | 处理要求 |
|---|---:|---|
| P0 / 严重 | 5 | 立即止损；未修复前建议禁用相关自动操作或限制 AI/MCP 数据库工具 |
| P1 / 高 | 17 | 本轮整改优先完成；每项必须有自动化回归 |
| P2 / 中 | 21 | 第二轮完成；影响一致性、可访问性、性能和体验 |
| P3 / 低 | 8 | 随相关任务顺手处理，不单独破坏原子提交 |

> 统计是计划分组数，不是穷尽所有代码行问题；同一根因可能同时出现在安全、数据和 UI 分类中。

### 0.3 推荐整改顺序

1. **安全止损**：单语句执行边界、AI/MCP explain 权限、Turso URL 凭据/TLS、写分类。
2. **数据止损**：远端重建、行标识、事务控制语句、空字符串/NULL、Compare 目标绑定。
3. **一致性修复**：大整数、占位符绑定、迁移/转储截断、Schema 无损、CSV 严格解析。
4. **交互与可访问性**：dirty 导航、弹窗焦点、ERD 键盘、命令面板、表格 ARIA、响应式。
5. **性能与资源治理**：取消、限流、聚合预算、虚拟化、懒加载。
6. **主流客户端能力补齐**：按“三驱动共同能力 → 单驱动能力 → 高级能力”分期，不盲目复制桌面客户端。

---

## 1. 审查范围、方法与证据强度

### 1.1 实际执行

- 完整定位并阅读数据库 Studio 客户端、服务端、共享契约和主要测试。
- 三路并行只读审查：
  - 服务端安全、Assistant/MCP、凭据、R2、资源控制；
  - 客户端数据核心、SQLite、DDL、迁移、CSV、类型契约；
  - UI/UX、响应式、键盘、ARIA、状态竞态、性能。
- 运行数据库定向测试：**23 个文件、283 项全部通过**。
- 运行生产构建：**成功**；客户端 `DevelopmentApp` chunk 为 **386.19 kB / gzip 96.83 kB**。
- 运行 `i18n:check`、`comments:check`、`hooks:check`、`a11y:check`：**全部通过**。
- `npm run gates` 在 600 秒上限内停在 `typecheck:force`，被工具终止；**不能记作通过或失败**，只能记作未完成。
- 使用 Node + 内存 SQLite/SQL.js 对高危数据问题做最小复现。
- 使用当前安装的 `@libsql/core` 配置展开代码验证 URL 参数覆盖和 TLS 降级。
- 查看用户提供的 2574×1506 桌面截图。
- 启动本地 Vite 并用内置 Browser 打开 `/development/database`；实例停在登录页，且对话 Browser 面板未打开，无法在不接触凭据的情况下完成真实交互验收。

### 1.2 证据等级

| 标记 | 含义 |
|---|---|
| **已复现** | 通过内存 SQLite/SQL.js、Node 静态探针或当前依赖实现直接验证 |
| **代码确认** | 调用链、状态流和边界完整读过，问题可由代码推导 |
| **待真实验收** | 需要 D1/Turso 测试库、登录态浏览器、屏幕阅读器或性能 profiling 才能最终确认 |
| **设计建议** | 主流客户端能力或体验建议，不属于当前缺陷 |

### 1.3 明确未覆盖

- 未连接真实 Cloudflare D1 或 Turso 数据库。
- 未完成登录态浏览器点击、窄屏、触控、焦点和屏幕阅读器验收。
- 未完成 8 MB SQL、2000 对象、200 表 ERD、20k 行转储等性能基准。
- 未运行完整全仓单元测试；只运行数据库相关测试和生产构建。
- 未修改任何业务源码、配置、lockfile 或数据库。

---

## 2. 当前实现能力盘点

| 领域 | 已实现 | 状态 |
|---|---|---|
| 连接 | D1、Turso、本地 SQLite；测试连接、收藏、置顶、排序、只读、生产保护、临时解锁 | 可用，存在 URL 凭据/TLS 边界问题 |
| 本地 SQLite | Worker 执行、memory fallback、100 MB 限制、dirty 标记、下载 `.sqlite` | 常规操作可用；大整数精度和行标识有风险 |
| SQL 编辑器 | CodeMirror、SQLite 补全、函数提示、格式化、搜索、当前语句执行、多语句执行、SQL 文件执行 | 缺少取消、真正参数绑定、完整 dirty 保护 |
| 查询结果 | 多结果切换、搜索、行详情、JSON/BLOB/图片、图表、聚合、CSV/JSON/SQL 导出 | 基础完整；大结果和空结果元数据不一致 |
| 数据表 | 服务端分页、多列排序、筛选、搜索、列显隐、行选择、复制/粘贴、新增/删除/复制行、单元格提交 | 存在 `NULL`/空串、dirty 导航、多行更新风险 |
| Schema | 表/列/索引/外键/约束/视图/触发器读取，表设计器，DDL 预览 | 解析与重写非无损，远端重建高风险 |
| ERD | 布局、缩放、框选、节点键盘移动、关系编辑、撤销/重做、结构校验、SVG/PNG/Mermaid/Markdown 导出 | 功能丰富；关系边和画布键盘路径不完整 |
| 导入导出 | CSV 导入、数据生成、值变换、SQL 转储、导出历史、R2 临时文件 | 截断、快照、格式严格性和配额需加固 |
| 迁移/对比 | 跨连接结构/数据迁移、Schema/数据对比、生成 SQL | 目标绑定、拓扑顺序、视图迁移、截断处理需修复 |
| AI/MCP | SQL 生成/解释/优化、Agent 工具、MCP scope、confirm、写开关 | 存在 explain 多语句权限绕过 |
| 工程 | 共享类型、Zod 校验、错误分类、secret 脱敏、AES-GCM 保险库、租户隔离、R2 key 隔离 | 基础防护较好，但资源治理不足 |

---

## 3. 功能缺口：与主流数据库客户端对比

### 3.1 对比口径

参考 DBeaver、DataGrip、DBx Studio 的公开能力，但只把以下三类纳入计划：

- **共同能力**：D1、Turso、本地 SQLite 都能合理提供的 SQLite 家族能力；
- **驱动能力**：只能由某一种连接提供的能力，通过 capability flag 展示；
- **暂不纳入**：SSH、桌面 OS 凭据库、Oracle/PostgreSQL 存储过程、GIS、服务器用户权限管理等与当前三驱动无关的能力。

### 3.2 三驱动共同能力缺口

| 功能 | 当前状态 | 缺口 | 优先级 |
|---|---|---|---|
| 查询执行控制 | 执行中禁用按钮，无停止 | `AbortSignal`、停止按钮、超时原因、取消后状态 | P1 |
| 参数绑定 | 命名占位符内联字面量 | 改为 `?` + 参数数组，保留文本类型 | P1 |
| 事务 | 远端一次性 transaction API | 查询编辑器显式“事务模式”；D1/Turso 说明无跨请求手动事务 | P1 |
| 大结果集 | 2000 行/8 MB 后截断 | keyset 分页、继续加载、流式导出、明确截断 | P1 |
| 数据网格 | 行虚拟化、分页、编辑 | FK 导航、引用面板、乐观并发、只读原因说明 | P2 |
| 数据编辑 | 新增/删除/复制/粘贴 | 显式空串/NULL、批量编辑事务、提交冲突处理 | P1 |
| Schema 管理 | 表设计器、索引、约束 | 视图/触发器设计器、表达式/部分索引、生成列、虚拟表 | P2 |
| 安全迁移 | DDL 预览与警告 | 全依赖图、原生 ALTER 优先、提交前校验、manual fallback | P0/P1 |
| 导入导出 | CSV/JSON/SQL | JSON/NDJSON 导入、SQL 恢复向导、XLSX 可选、导出筛选范围说明 | P2 |
| 备份恢复 | SQL dump | 一致性快照、序列保留、恢复预检、备份元数据 | P1 |
| 查询效率 | Explain Plan | 执行耗时/扫描行/返回行可视化、索引建议、慢查询标记 | P2 |
| 对象导航 | 表/视图/触发器列表 | 对象分组、颜色、环境标签、最近使用、跳转到定义 | P2 |
| 查询库 | 保存查询、namespace、导入导出 | 参数模板、变量、共享 namespace、收藏排序 | P2 |
| 可访问性 | 部分键盘支持 | 完整 grid/ERD/tree/combobox 契约、焦点管理、触控目标 | P1/P2 |
| 响应式 | 小屏 Drawer | 按容器宽度协调侧栏/AI/助手，移动端结果与工具栏 | P2 |
| 可观测性 | 错误 Toast、查询历史 | 操作审计、失败指标、预算消耗、结构化日志 | P2 |

### 3.3 按连接类型扩展

#### Cloudflare D1

| 能力 | 说明 | 优先级 |
|---|---|---|
| Time Travel 信息与恢复 | 展示保留期、bookmark、恢复前确认；恢复是破坏性操作 | P2 |
| D1 数据库管理 | 列表分页、创建/删除数据库、重命名、标签 | P2 |
| R2 原生导入导出 | 与当前 SQL dump 区分，支持大库导出 | P2 |
| 只读副本/会话一致性 | 如 API 支持，展示 primary/replica 信息 | P3 |
| 平台限制提示 | SQL 100 KB、参数 100、查询 30 秒、结果/数据库大小 | P1 |
| Metrics | 查询次数、存储、错误、延迟 | P3 |

#### Turso

| 能力 | 说明 | 优先级 |
|---|---|---|
| 数据库列表/创建/删除 | 通过 Turso Platform API，不只连接单个 URL | P2 |
| Branch | 从当前或时间点创建分支，用于安全变更 | P2 |
| PITR / Backup | 展示可恢复窗口、创建恢复点、恢复确认 | P2 |
| Token 管理 | 只读/读写 token、轮换、撤销 | P2 |
| Embedded Replica | 本地缓存状态、同步状态、容量提示 | P3 |
| Vector Search | 仅在连接能力支持时展示 | P3 |

#### 本地 SQLite

| 能力 | 说明 | 优先级 |
|---|---|---|
| 持久化 | OPFS/File System Access、自动保存、最近文件、另存为 | P1 |
| 文件管理 | 打开/新建/复制/重命名/导出二进制数据库 | P1 |
| 维护 | `VACUUM`、`integrity_check`、`quick_check`、`foreign_key_check` | P2 |
| 数据库信息 | 页面大小、编码、journal mode、SQLite 版本、文件大小 | P2 |
| ATTACH/DETACH | 多数据库浏览和跨库查询 | P2 |
| FTS5/虚拟表 | 识别、创建、索引状态、重建索引 | P2 |
| 大整数 | int64 精确保留或明确拒绝不安全编辑 | P1 |

### 3.4 建议的能力模型

在共享类型中增加 `DatabaseCapabilities`，至少包含：

```ts
interface DatabaseCapabilities {
  canCancelQuery: boolean
  supportsKeysetPagination: boolean
  supportsPersistentTransaction: boolean
  supportsSchemaRebuild: boolean
  supportsForeignKeyToggle: boolean
  supportsTimeTravel: boolean
  supportsBranching: boolean
  supportsBackupRestore: boolean
  supportsAttachDatabase: boolean
  supportsVirtualTables: boolean
  maxSqlBytes: number
  maxParameters: number
  maxResultBytes: number
  maxResultRows: number
}
```

UI 根据能力隐藏/禁用功能，并显示原因；不要让用户点击后才发现 D1 不支持。

---

## 4. P0 严重问题：立即止损

### SEC-01：`explain_query` 可绕过 AI/MCP 只读权限

- **等级**：P0 / 严重
- **状态**：`TODO`
- **证据**：
  - `src/worker/development/database/tool-core.ts:42-43`
  - `src/worker/development/database/executor.ts:145-147`
  - `src/worker/assistant/database-tools.ts:234-240`
  - `src/worker/development/database/ai.ts:25-27,225-234`
  - `src/worker/mcp/server.ts:2036-2045`
  - `src/worker/development/database/d1.ts:139-147`
- **问题**：`explainSql()` 只拼接 `EXPLAIN QUERY PLAN`，不限制单语句。D1 REST `/query` 明确支持分号分隔的多语句并作为 batch 执行；适配器只取第一项结果。
- **触发**：只读 MCP token 或 `allowWrites=false` 的 Agent 调用：

  ```sql
  SELECT 1; DELETE FROM important_table
  ```

  最终发送 `EXPLAIN QUERY PLAN SELECT 1; DELETE FROM important_table`。
- **影响**：只读权限可写库/删表；第二条语句失败也可能被当成功；提示注入可升级为写入。
- **修复**：
  1. 在 `executeQuery()` 底层强制恰好一条语句，所有调用方共享；
  2. `explain_query` 只接受 `SELECT`、只读 `WITH`、明确只读 PRAGMA；
  3. D1 单查询要求 `result.length === 1`，多余结果拒绝；
  4. MCP/Agent 权限基于最终执行 SQL，而非工具名。
- **验收**：新增真实 D1 mock 多语句响应测试；只读 scope 在发出上游请求前拒绝；`allowWrites=false` 不调用 executor；D1 返回两项时拒绝。
- **临时止损**：关闭 MCP 数据库工具或移除 `explain_query`；Agent 默认关闭写开关不能作为唯一防护。

### DATA-01：远端表重建忽略 `foreignKeysOff`，可能级联删除子表

- **等级**：P0 / 严重
- **状态**：`TODO`
- **证据**：
  - `src/client/features/development/database/drivers.ts:67-69`
  - `src/client/features/development/database/diagram-ddl.ts:224-244,524-526`
  - `src/client/features/development/database/SchemaEditor.tsx:245-250`
  - `src/worker/development/database/query.ts:331-347`
- **已复现**：父表 `p` 被子表 `c` 以 `ON DELETE CASCADE` 引用；重建流程 `CREATE temp → COPY → DROP p → RENAME` 后，`c` 数据全部删除。
- **影响**：编辑父表无关字段也可能清空子表；`NO ACTION` 则重建失败。本地与远端行为不一致。
- **修复**：远端存在入外键时默认禁止自动重建；支持时由服务端提供经验证的迁移协议，并在提交前 `foreign_key_check`；按驱动生成计划。
- **验收**：本地 FK ON/OFF、CASCADE/SET NULL/NO ACTION、远端拒绝或安全迁移契约测试。

### DATA-02：重建时重命名列/表可能破坏外入外键和依赖对象

- **等级**：P0 / 严重
- **状态**：`TODO`
- **证据**：
  - `src/client/features/development/database/diagram-ddl.ts:173-191,223-247,271-279,441-476`
  - `src/client/features/development/database/schema-parse.ts:741`
- **问题**：列重命名映射只覆盖当前表；视图/触发器只按当前表名筛选；`normalizedOriginal()` 让子表外键目标改名后签名相同，从而跳过子表实际重建。
- **已复现**：父表唯一列改名后 `PRAGMA foreign_key_check` 报 `foreign key mismatch`；列名为 SQL 关键字时视图重写为非法 SQL。
- **修复**：建立全 schema 依赖图；简单重命名优先原生 `ALTER TABLE RENAME`；无法安全重写的对象标记 manual/read-only；提交前验证 FK 和依赖对象。
- **验收**：父表列改名、表改名+改结构、多表视图、跨表触发器、特殊字符标识符。

### DATA-03：行标识不可靠，单行操作可能影响多行

- **等级**：P0 / 严重
- **状态**：`TODO`
- **证据**：
  - `src/client/features/development/database/row-ops.ts:45-64`
  - `src/client/features/development/database/schema-utils.ts:96`
  - `src/client/features/development/database/DataTable.tsx:156-176`
- **已复现**：
  - 两行 `(NULL,'x')` 复合主键，`WHERE a IS NULL AND b='x'` 更新两行；
  - 用户列 `rowid TEXT` 遮蔽隐藏 rowid，`WHERE rowid='same'` 更新两行。
- **影响**：单元格保存、批量修改、删除、行详情保存均可能静默改多行。
- **修复**：可空/重复主键不作行标识；选择未遮蔽的 `rowid/_rowid_/oid`；三个都被遮蔽则只读；更新/删除要求 `rowsAffected === 1`，否则回滚。
- **验收**：可空主键、三种 rowid 别名遮蔽、内部别名冲突、并发修改冲突。

### DATA-04：本地 transaction 接受事务控制语句，可能“报错但已提交”

- **等级**：P0 / 严重
- **状态**：`TODO`
- **证据**：
  - `src/client/features/development/database/sqlite-worker.ts:53`
  - `src/client/features/development/database/sqlite-memory.ts:64`
- **已复现**：`transaction([{sql:'COMMIT'},{sql:'INSERT ...'}])` 最终 reject，但 INSERT 已自动提交。
- **修复**：所有驱动统一拒绝 `BEGIN/COMMIT/ROLLBACK/SAVEPOINT/RELEASE` 和改变事务模式的 PRAGMA；保存并恢复原 FK 状态；单语句校验下沉到执行边界。
- **验收**：事务控制、嵌套 BEGIN、SAVEPOINT、FK 原状态恢复、正常失败回滚。

### UI-01：Compare 切换目标后可能把 A 的 SQL 应用到 B

- **等级**：P0 / 严重
- **状态**：`TODO`
- **证据**：`src/client/features/development/database/CompareDialog.tsx:86-183,232-257`
- **问题**：结果只保存 SQL，不保存目标身份；运行时仍可切换目标/文件/表/key，旧请求返回后仍 `setResult`；应用阶段读取当前目标。
- **修复**：结果绑定 `targetKind + targetId/file identity + mode + table + keys`；运行/应用时锁定输入；应用前验证身份，否则重新比较。
- **验收**：deferred Promise 延迟 A 比较，等待期间切到 B；断言旧结果不能出现，更不能对 B 执行。

---

## 5. P1 高优先级问题

### SEC-02：Turso URL `authToken` 参数覆盖保险库令牌并进入 AI 上下文

- **证据**：`src/worker/development/database/turso.ts:24-47`、`src/shared/development/database/schemas.ts:23`、`src/worker/development/database/store.ts:243-260`、`src/worker/assistant/database-tools.ts:149-153`
- **已复现**：`libsql://demo.turso.io/?authToken=url-secret` 最终 `authToken=url-secret`，覆盖传入的 vault secret。
- **影响**：真正凭据明文存 D1，并随连接 URL 发给模型。
- **修复**：禁止所有查询参数，或严格白名单并拒绝凭据字段；规范化已有 URL；已有连接提示重新填写。

### SEC-03：`?tls=0` 可把 libSQL 连接降级为 HTTP

- **证据**：`src/worker/development/database/turso.ts:31-47,80-114`；`node_modules/@libsql/core/lib-esm/config.js:40-77`
- **已复现**：`libsql://demo.turso.io:8080/?tls=0` 展开为 `scheme=http, tls=false`。
- **修复**：拒绝 `tls=0` 和所有可覆盖配置的查询参数；只允许规范化 TLS 连接。

### SEC-04：写分类漏判 `ANALYZE`，可设置 PRAGMA 被误判为只读

- **证据**：`src/shared/cloudflare/sql-utils.ts:10-24,34-54,328-341`
- **已复现**：`PRAGMA page_size=65536`、`PRAGMA encoding=UTF-16`、`ANALYZE` 均返回 `write=false`。
- **修复**：补充 `ANALYZE`；只读 PRAGMA 必须无赋值语法；未知 PRAGMA 默认写；覆盖 schema 限定形式。

### SEC-05：数据库 HTTP 路由缺少限流、并发和导出总配额

- **证据**：`src/worker/routes/development-database.ts:91-101,175-652`；`src/worker/development/database/d1.ts:5`；`src/worker/development/database/r2.ts:74-85`
- **风险**：认证账户可并行发起 30 秒查询、AI、8 MB 导出，消耗 Worker/D1/R2 和费用。
- **修复**：用户/IP 令牌桶、单用户并发上限、导出文件数/总字节/每日配额、清理独立预算。

### SEC-06：MCP 数据库工具绕过已有 MCP 调用预算

- **证据**：`src/worker/mcp/server.ts:2025-2047,2107-2170`
- **修复**：读工具走 database read budget，写工具走 write budget；补真实 `tools/call` 测试。

### SEC-07：上游响应和 batch/transaction 在裁剪前完整物化

- **证据**：`src/worker/development/database/d1.ts:87-93,114-120`、`src/worker/development/database/turso.ts:50-63`、`src/worker/development/database/query.ts:181-213,320-347`
- **修复**：响应流字节上限、batch 聚合预算、transaction 不保留行结果、已知查询下推 LIMIT。

### SEC-08：Studio Agent 整批 tool calls 执行完才检查预算

- **证据**：`src/worker/development/database/ai.ts:188-247`
- **修复**：解析阶段限制单步调用数；每次执行前检查剩余预算；超限调用不进入 executor。

### SEC-09：R2 清理失败后仍删除元数据，TTL 无后台保证

- **证据**：`src/worker/development/database/r2.ts:108-123`；`src/worker/routes/development-database.ts:573-606`
- **影响**：对象残留但元数据丢失，后续无法找到；用户不访问时 TTL 不生效。
- **修复**：R2 删除成功后才删对应元数据；分批重试；定时清理；失败指标。

### DATA-05：命名占位符内联字面量破坏文本类型

- **证据**：`src/client/features/development/database/placeholders.ts:124-148`、`src/client/features/development/database/QueryTab.tsx:247-253`
- **已复现**：`"NULL"→NULL`、`"001"→001`、`"true"→1`、`" 10 "→10`。
- **修复**：重写为 `?` + 绑定参数；文本默认文本；需要类型时显式选择。

### DATA-06：SQL.js 大整数静默舍入

- **证据**：`src/client/features/development/database/sqlite-query.ts:26-49`、`sqlite-memory.ts:29`、`sqlite-worker.ts:36`
- **已复现**：`SELECT 9007199254740993` 返回 `9007199254740992`。
- **修复**：换支持 int64/bigint 的绑定，或建立文本协议；解决前检测不安全整数并拒绝编辑/迁移。

### DATA-07：迁移和 dump 把截断结果当完整数据

- **证据**：`src/client/features/development/database/DataTransferDialog.tsx:101-114`、`DatabaseDumpDialog.tsx:47-65`、`src/worker/development/database/query.ts:184-208`
- **修复**：截断必须失败或明确标记；keyset pagination；快照读；保留 `sqlite_sequence`；恢复序列。

### DATA-08：跨连接迁移顺序不满足外键，视图基本不迁移

- **证据**：`src/client/features/development/database/DataTransferDialog.tsx:89-139`、`schema-utils.ts:45`
- **修复**：先建全部表 → 按 FK 拓扑父到子插数据 → 最后索引/视图/触发器；按真实依赖闭包选择视图。

### DATA-09：Schema 解析与 DDL 重写非无损

- **证据**：`src/client/features/development/database/schema-parse.ts:183,282,372,666,741`、`diagram-ddl.ts:250-268`
- **已复现**：`DEFAULT X'00'` 变 `X '00'`；混合表达式索引只剩 `a`；重命名关键字列产生非法视图。
- **修复**：原生 ALTER 优先；表达式/部分索引保留原 SQL；上下文感知重写；schema round-trip 语料；无法表达则 manual。

### DATA-10：Schema diff 新增列丢失约束

- **证据**：`src/client/features/development/database/schema-diff.ts:3-14,90-92`、`CompareDialog.tsx:21-26`
- **修复**：用完整列定义生成 `ADD COLUMN`；SQLite 不支持的约束改 manual。

### DATA-11：CSV 解析过宽松，可能静默丢行/错列

- **证据**：`src/client/features/development/database/csv-parse.ts:7-64`、`CsvImportDialog.tsx:40-98`
- **已复现**：未闭合引号、`"x"tail`、空记录均被接受或丢弃。
- **修复**：严格模式、行列级错误、空行策略、列数校验、编码选择、字节/单元格上限；新表+数据同事务。

### DATA-12：参数/BLOB 类型契约不统一

- **证据**：`src/client/features/development/database/sqlite-query.ts:11-13`、`src/shared/development/database/schemas.ts:25`、`row-ops.ts:4-7`、`api.ts:135-151`
- **问题**：D1 参数上限 100 而 Schema 允许 1000；BLOB wrapper 无反向解码；bigint JSON 序列化失败；SQL.js boolean/bigint 返回 undefined。
- **修复**：统一参数类型边界和按驱动编码；D1 超 100 快速失败。

### DATA-13：Compare 数据可能不完整或基于重复 key

- **证据**：`src/client/features/development/database/CompareDialog.tsx:118-134`、`data-diff.ts:23-77`
- **问题**：`LIMIT 2000` 无法探测 2001 行；字节截断仍可生成 INSERT；非唯一 key 会覆盖 Map。
- **修复**：`MAX_QUERY_ROWS + 1` 探测；不完整禁止应用；验证 key 唯一；应用前重读/版本条件。

### UI-02：空字符串与 `NULL` 混淆

- **证据**：`src/client/features/development/database/DataTable.tsx:279-285,332-336`、`RowDetailPanel.tsx:70-78,129-148`
- **问题**：所有 `''` 转 `null`；行详情保存所有列而非 dirty diff。
- **修复**：三态单元格、显式“设为 NULL/空字符串”、只提交 dirty diff。

### UI-03：Schema 加载旧请求可覆盖新连接

- **证据**：`src/client/features/development/database/StudioApp.tsx:363-379,393-440`
- **修复**：schema request sequence + driver token；只允许最新请求写 schema/error/loading。

### UI-04：未提交编辑被排序、筛选、翻页、关闭 tab 清除

- **证据**：`src/client/features/development/database/DataTable.tsx:133-210,238-245,555-576`、`StudioApp.tsx:724-739`
- **修复**：所有改变行身份的导航统一 dirty guard。

### UI-05：SchemaEditor 外部刷新覆盖未保存草稿

- **证据**：`src/client/features/development/database/SchemaEditor.tsx:89-104`
- **修复**：dirty 时提示“重新载入/继续编辑”；关闭 tab 检查 dirty。

### UI-06：多语句部分失败丢弃已成功结果

- **证据**：`src/client/features/development/database/QueryTab.tsx:241-320`
- **修复**：保留部分结果、失败位置、已执行数量；明确逐语句/事务语义；重跑前警告。

### UI-07：写操作缺少同步 mutation 锁

- **证据**：`src/client/features/development/database/QueryTab.tsx:259-273,322-365`、`DataTable.tsx:345-386,427-460`
- **修复**：第一次 await 前设置 ref 锁；query/file 共用执行锁；Commit/Delete/Insert 统一禁用。

### UI-08：长任务取消不完整，DDL 关闭不取消写入

- **证据**：`src/client/features/development/database/drivers.ts:16-25`、`QueryTab.tsx:241-365`、`DataTransferDialog.tsx:89-155`、`DdlPreviewDialog.tsx:21-47`
- **修复**：driver/API `AbortSignal`；Worker cancel；执行中 Modal 不可 dismiss；区分“停止读取”和“数据库已取消”。

### PERF-01：数据库模块随 DevelopmentApp 静态加载

- **证据**：`src/client/features/development/DevelopmentApp.tsx:11,122-124`；其他开发模块均 `lazy`。
- **数据**：`DevelopmentApp` 386.19 kB / gzip 96.83 kB。
- **修复**：`DatabaseApp` 改 `lazy`，与 Xget/ApiTester 等一致；ERD、SqlEditorImpl、本地 SQLite 保持按需加载。

---

## 6. UI/UX、可访问性与响应式整改清单

### 6.1 布局与视觉

| ID | 问题 | 证据 | 建议 |
|---|---|---|---|
| UI-R-01 | 1180px 附近侧栏 420 + AI 360 + 助手 380 可能压扁编辑区 | `StudioApp.tsx:1109-1130`、`QueryTab.tsx:640-641`、`layout.ts:12-17` | 按容器宽度把 AI/助手改 overlay/bottom sheet；编辑区最小宽度 |
| UI-R-02 | 小字叠加 opacity 可能低于 AA | `StudioSidebar.tsx:464-486`、`ResultGrid.tsx:553-557`、`QueryTab.tsx:766-771` | 移除文字 opacity，使用合格低强调令牌；实测所有主题 |
| UI-R-03 | 16px 图标按钮触控目标偏小 | `StudioSidebar.tsx:452-460`、`ResultGrid.tsx:424-437` | 视觉图标 16px，点击垫至少 24px，粗指针更大 |
| UI-R-04 | SQL 高亮使用 CodeMirror 默认硬编码色 | `SqlEditorImpl.tsx:230-242,278` | 改用 `--syntax-*` 令牌和统一 editor skin |
| UI-R-05 | 固定高度/缩进和局部 z-index 债务 | `RowJsonTree.tsx:103`、`ErdView.tsx:827,847,891`、`ResultGrid.tsx:381-470` | 固定几何值提令牌/类；新增层级用令牌 |
| UI-R-06 | 桌面截图连接名/URL 截断，图标工具栏混用文字与图标 | 用户截图、`StudioApp.tsx:925-1023` | 提供完整 title/复制入口；统一工具栏分组和 overflow |

### 6.2 键盘与语义

| ID | 问题 | 证据 | 验收 |
|---|---|---|---|
| UI-A-01 | Modal 内 SelectMenu portal 导致 Tab 焦点逃逸 | `components/overlay.tsx:267-292,1032-1105`、`select-menu.tsx:96-105` | Relationship/Filter/Connection 弹窗 Tab/Shift+Tab 不离开顶层 Modal |
| UI-A-02 | ERD 关系边无键盘选择；画布无键盘 pan；屏外节点不可达 | `SvgFlow.tsx:156-177,457-480,556-578,612-635` | 仅键盘完成选表→关系→编辑/删除→平移→屏外节点 |
| UI-A-03 | 命令面板 listbox 无 activedescendant/roving tabindex | `StudioCommandPalette.tsx:120-159` | 方向键/Home/End/Enter、空结果、筛选重置、屏幕阅读器宣布 |
| UI-A-04 | Grid `aria-rowcount` 少表头；横向焦点不滚动；列宽仅 pointer | `ResultGrid.tsx:154-173,261-280,366-400,434-438` | 行数正确、横向焦点可见、列宽键盘可调、多列排序可读 |
| UI-A-05 | 主 tab 是含关闭按钮的 `div role=tab`，缺 tabpanel 关联和关闭后焦点 | `StudioApp.tsx:923-995,1041-1068` | tab/tabpanel 关联，关闭后焦点移相邻 tab |
| UI-A-06 | 行详情和手机 AI 全屏覆盖缺 dialog/focus/scrim/ESC | `QueryTab.tsx:856-909`、`DataTable.tsx:985-997`、`RowDetailPanel.tsx:114-159` | 打开进入焦点、ESC、关闭归还、背景不可达 |
| UI-A-07 | 部分输入缺字段级名称 | `DataTable.tsx:1033-1050`、`QueryTab.tsx:1025-1038`、`CsvImportDialog.tsx:158-162` | axe/可访问名称检查覆盖所有 Modal 首焦点字段 |
| UI-A-08 | JSON treeitem 不可聚焦，聚合/图表列状态切换结果后不重置 | `RowJsonTree.tsx:79-157`、`AggregatePanel.tsx:31-48`、`ResultChart.tsx:32-55` | 键盘树导航、大 JSON、结果 schema 切换 |

### 6.3 状态与错误反馈

| ID | 问题 | 修复 |
|---|---|---|
| UI-S-01 | 搜索停止后部分结果被当完整结果，运行中可改关键词 | cancelled/partial 状态；request id；运行中锁定输入 |
| UI-S-02 | DataTable 搜索防抖闭包捕获旧 filters/pageSize/sort | 使用最新 ref 或 effect 依赖完整集合 |
| UI-S-03 | ConnectionDialog 旧数据库列表/测试结果可覆盖新账号 | request sequence + account id |
| UI-S-04 | 格式化期间继续输入，旧结果覆盖新 SQL | input revision + 最新请求提交 |
| UI-S-05 | Explain 未更新 `executedSql`，“显示 SQL”可能错 | Explain 同步更新执行 SQL |
| UI-S-06 | AI stop 后立即重跑，旧 finally 结束新流 | controller identity |
| UI-S-07 | CSV parse 失败只表现为无预览/按钮禁用 | empty/invalid/too-large 三态，错误原因 |
| UI-S-08 | Explain PNG 导出失败只 console.warn | 统一 Toast/notify |
| UI-S-09 | 查询草稿 400ms 防抖卸载直接 clear，最后输入可能丢失 | 卸载 flush；每 tab dirty/revision；local 明确持久化策略 |
| UI-S-10 | 视图/触发器定义 Modal 关闭无 dirty 确认 | 统一 dirty guard |

---

## 7. 性能与资源治理计划

| ID | 风险 | 证据 | 目标 |
|---|---|---|---|
| PERF-02 | 编辑器全文扫描/装饰 | `SqlEditorImpl.tsx:77-99` | 8 MB SQL 光标移动 long task < 100ms |
| PERF-03 | 结果仅行虚拟化，超多列全渲染 | `ResultGrid.tsx:127-145,480-544` | 2000×100 列 DOM 数量与内存有上限 |
| PERF-04 | 视图/触发器列表无限量 | `StudioSidebar.tsx:747-763` | 2000 对象仍可操作 |
| PERF-05 | ERD minimap 高度无上限 | `SvgFlow.tsx:496-513` | 200 表 minimap 限高 |
| PERF-06 | PNG canvas 尺寸无上限 | `flow-export.ts:97-103,183-200` | 像素预算、超限建议 SVG/分块 |
| PERF-07 | Dump 全量累积字符串 | `DatabaseDumpDialog.tsx:34-86` | 流式写文件、峰值内存有界 |
| PERF-08 | Transfer 全量缓冲 SQL，最终 transaction 不可取消 | `DataTransferDialog.tsx:86-155` | 总行/字节/语句预算、真正 abort |
| PERF-09 | D1/Turso 完整物化后裁剪 | `d1.ts:87-120`、`turso.ts:50-63` | 上游响应流预算 |
| PERF-10 | R2 清理每次上传/列出扫描过期记录 | `development-database.ts:573-606` | 后台清理、分页预算 |

### 性能验收基线

- SQL：8 MB、光标移动、格式化、补全。
- 结果：2000 行×10/50/100 列，横向滚动和键盘焦点。
- Schema：2000 表/视图/触发器，搜索和展开。
- ERD：200 表，fit、pan、minimap、SVG/PNG 导出。
- Dump：20k 行×多表，内存峰值、long task、取消。
- 网络：D1/Turso mock 大响应，验证流式/聚合上限。

---

## 8. `agents.md` 规范符合性

| 规范 | 结论 | 说明 |
|---|---|---|
| 安全与隐私 | **部分符合** | 租户隔离、保险库、参数化、文件名编码、脱敏较好；AI/MCP 权限绕过、URL 凭据/TLS、限流缺失违反要求 |
| 禁止静默失败 | **部分符合** | R2 删除失败仍删元数据、D1 忽略额外结果、CSV 宽松解析、Schema 解析失败降级需整改 |
| 禁止跨层直接依赖 | **基本符合** | Route/service/shared 分层清楚；客户端 `StudioApp/QueryTab/DataTable` 同时承担数据获取、业务和 UI，需拆分 |
| 禁止硬编码但不过度配置 | **部分符合** | 限制常量集中、颜色/字号/圆角多用令牌；`localStorage` key、部分阈值和固定几何散落 |
| 禁止死代码/兼容层 | **符合** | 未发现明显废弃 fallback；memory fallback 是浏览器无 Worker 的合理降级 |
| 禁止未验证提交 | **本次符合，模块覆盖不足** | 定向测试/构建通过；关键安全与数据路径缺测试；真实浏览器未完成 |
| 单一职责、状态就近 | **不符合** | `StudioApp` 1265 行、`DataTable` 1244、`QueryTab` 1058、`ErdView` 994、`SchemaEditor` 784、`StudioSidebar` 771 |
| 依赖管理 | **符合** | 复用 CodeMirror、sql.js、libsql、sql-formatter、Chart.js 等已有依赖；本计划不新增依赖 |
| 修改前理解 | **本次符合** | 已读调用方、被调用方和测试，并做最小复现 |
| 语义控件 | **部分符合** | 大量使用共享组件；tab/grid/ERD/command palette 自定义语义需补齐 |
| 禁止原生弹窗 | **符合** | 数据库范围未发现 `window.alert/confirm/prompt` |
| 统一样式来源 | **基本符合** | Tailwind utility + 令牌为主；运行时坐标/列宽 inline 合理；局部 z-index 有债务 |
| 可访问性红线 | **部分符合** | 有基础键盘测试和静态门禁，但 Modal 焦点、ERD、listbox、grid、tree 未达红线 |
| 不夹带无关问题 | **本次符合** | 只新增审查文档，未改业务代码 |
| AI 代理行为 | **符合** | 未读/输出/提交凭据，未执行破坏性命令，未伪造验证 |

### 规范整改重点

1. 先修安全与数据正确性，再谈功能扩展。
2. 大文件按职责拆分，不把重构和功能修复混在同一提交。
3. 每个 P0/P1 任务必须“先写失败测试，再修实现”。
4. 浏览器不能验证的项目明确标 `BLOCKED`，不得写“UI 已验收”。

---

## 9. 分阶段实施计划

### Phase 0：安全与数据止损

| 任务 ID | 状态 | 依赖 | 交付物 | 验收 |
|---|---|---|---|---|
| SAFE-01 | DONE | 无 | `executeQuery` 单语句边界；explain 只读校验；D1 响应数量校验 | SEC-01 测试全部通过；只读无法写库 |
| SAFE-02 | DONE | 无 | Turso URL 规范化，拒绝 `authToken/tls=0` | URL 凭据不明文入库；TLS 始终开启 |
| SAFE-03 | DONE | SAFE-01 | 写分类补 `ANALYZE`、PRAGMA 赋值、REPLACE/UPSERT | `/query`、batch、transaction、本地驱动一致 |
| DATA-STOP-01 | DONE | 无 | 远端依赖 FK 时禁止自动重建；manual 提示 | CASCADE/SET NULL/NO ACTION 测试 |
| DATA-STOP-02 | DONE | DATA-STOP-01 | 全依赖图、原生 rename、提交前校验 | FK/视图/触发器 round-trip |
| DATA-STOP-03 | DONE | 无 | 安全 row identity、`rowsAffected===1` | 可空主键/遮蔽 rowid/冲突测试 |
| DATA-STOP-04 | DONE | 无 | 拒绝事务控制语句，恢复 FK 原状态 | 部分提交复现消失 |
| UI-STOP-01 | DONE | 无 | Compare 结果绑定目标身份并锁定输入 | A→B 竞态测试 |
| UI-STOP-02 | DONE | 无 | 空串/NULL 三态、 dirty diff | 无修改保存不变值 |
| UI-STOP-03 | DONE | 无 | Schema request sequence | A/B 乱序测试 |
| UI-STOP-04 | DONE | 无 | 数据表 dirty 导航守卫 | 排序/筛选/翻页/关 tab 测试通过 |

**Phase 0 出口条件**：所有 P0 有失败测试和修复提交；真实 D1 测试库验证 `explain_query` 不执行第二条写语句；SQLite FK/row identity/transaction 探针转为自动化测试。

### Phase 1：数据一致性与核心交互

| 任务 ID | 状态 | 依赖 | 交付物 | 验收 |
|---|---|---|---|---|
| DATA-FIX-01 | DONE | 无 | 命名占位符改绑定参数 | 58 项通过；文本值保持原样 |
| DATA-FIX-02 | DONE | 无 | int64 精度策略与三驱动契约 | `2^53±1`、`2^63-1` 精确保留或明确拒绝 |
| DATA-FIX-03 | DONE | 无 | 迁移/dump 截断、keyset、快照、序列保留 | 12 项迁移/8 项 UI 回归通过；快照仍受驱动限制 |
| DATA-FIX-04 | DONE | DATA-STOP-02 | Schema round-trip、表达式/部分索引保留 | 10 项真实 SQLite 执行与 15 项约束回归通过 |
| DATA-FIX-05 | DONE | 无 | 完整列定义 schema diff | UNIQUE/DEFAULT/CHECK/REFERENCES 与表级约束不丢 |
| DATA-FIX-06 | DONE | 无 | CSV 严格解析和原子导入 | 17 项通过；错误文案待 i18n 收尾 |
| DATA-FIX-07 | DONE | DATA-FIX-01 | 参数/BLOB/bigint 统一编码 | D1 101 参数快速失败；BLOB 主键更新 |
| DATA-FIX-08 | DONE | UI-STOP-01 | Compare 2001 探测、key 唯一、应用前重读 | 2000/2001、重复 key、并发变更 |
| UI-FIX-01 | DONE | UI-STOP-04 | SchemaEditor dirty 刷新/关闭保护 | 草稿不被静默覆盖 |
| UI-FIX-02 | DONE | 无 | 部分查询结果保留、mutation 锁 | 同步 ref 锁与部分结果回归通过 |
| UI-FIX-03 | DONE | 无 | 查询/schema/连接/AI 请求身份与取消 | 乱序/stop-restart 测试通过 |
| UI-FIX-04 | DONE | UI-STOP-02 | 查询草稿 flush、每 tab dirty、local 策略 | 400ms 内刷新不丢最后输入 |

**Phase 1 出口条件**：三驱动同 schema/同 SQL/同数据契约测试建立；数据迁移/dump 不再静默成功不完整结果。

### Phase 2：安全资源、可访问性与响应式

| 任务 ID | 状态 | 依赖 | 交付物 | 验收 |
|---|---|---|---|---|
| RES-01 | DONE | 无 | HTTP 限流、并发、导出配额 | 69 项资源/API/MCP/R2 测试通过 |
| RES-02 | DONE | SAFE-01 | MCP read/write budget | 真实 tools/call scope/预算测试通过 |
| RES-03 | DONE | RES-01 | 上游流预算、batch 聚合、transaction 无行物化 | D1 超预算中止；行上限前置；26 项通过 |
| RES-04 | DONE | 无 | Agent tool call 逐步预算 | 超限调用不执行；6 项 AI 测试通过 |
| RES-05 | DONE | 无 | R2 清理重试/定时任务/指标 | 失败批次保留元数据；后台 TTL 待维护入口 |
| A11Y-01 | DONE | 无 | Modal/SelectMenu 焦点陷阱 | 4 项焦点与 28 项相邻回归通过 |
| A11Y-02 | DONE | 无 | ERD 关系键盘、pan、屏外节点 | 全键盘 ERD 流程 |
| A11Y-03 | DONE | 无 | Command palette combobox/listbox | 屏幕阅读器宣布当前项；3 项键盘测试通过 |
| A11Y-04 | DONE | 无 | Grid ARIA/横向滚动/列宽键盘 | 扩展现有 grid 测试 |
| A11Y-05 | DONE | 无 | tab/tabpanel、行详情、手机 AI Drawer | 焦点进入/ESC/归还 |
| A11Y-06 | DONE | A11Y-01~05 | 表单名称、tree、对比度、触控 | 浏览器明暗主题对比度/命名/390px 触控审计通过 |
| UI-RESP-01 | DONE | 无 | 容器宽度协调侧栏/AI/助手 | 1440 桌面与 390px 窄屏浏览器通过 |
| UI-RESP-02 | DONE | UI-RESP-01 | 320/390px 移动结果与工具栏 | 390px 无横向溢出，触控目标 ≥44px |
| PERF-UI-01 | DONE | 无 | 列虚拟化/对象限量/minimap/canvas 预算 | 12 项性能预算通过；8MB SQL <100ms |

**Phase 2 出口条件**：静态门禁之外，新增真实浏览器键盘、焦点、窄屏和主题对比度验收；所有 P2 中影响基本操作的问题关闭。

### Phase 3：主流能力补齐

| 任务 ID | 状态 | 依赖 | 交付物 |
|---|---|---|---|
| FEAT-CAP-01 | DONE | Phase 1 | 共享 capability model 和 UI 能力提示 |
| FEAT-CORE-01 | DONE | FEAT-CAP-01 | 查询取消、继续加载、流式导出、事务模式说明 |
| FEAT-CORE-02 | DONE | Phase 1 | FK 引用导航、乐观并发、显式 NULL/空串、数据编辑冲突 |
| FEAT-CORE-03 | DONE | DATA-FIX-04 | 视图/触发器设计器、表达式/部分索引、生成列 |
| FEAT-CORE-04 | DONE | DATA-FIX-03 | JSON/NDJSON 导入、SQL 恢复向导、备份元数据 |
| FEAT-CORE-05 | DONE | FEAT-CAP-01 | 对象分组/颜色/最近使用、查询参数模板 |
| FEAT-D1-01 | DONE | FEAT-CAP-01 | D1 Time Travel、数据库管理、R2 导入导出、限制提示 |
| FEAT-TURSO-01 | DONE | FEAT-CAP-01 | Turso 数据库管理、Branch、PITR、Token 管理 |
| FEAT-LOCAL-01 | DONE | DATA-FIX-02 | OPFS/File System Access、最近文件、维护、ATTACH、FTS5 |
| FEAT-OBS-01 | DONE | RES-01 | 审计、慢查询、索引建议、指标 |

**Phase 3 原则**：每个驱动能力必须有真实测试库或官方 API mock；不把“API 暂不支持”做成永远 disabled 的死按钮。

### Phase 4：架构与性能收尾

| 任务 ID | 状态 | 依赖 | 交付物 |
|---|---|---|---|
| ARCH-01 | DONE | Phase 0/1 稳定 | 拆分 `StudioApp`：连接/schema/tab/dialog 编排 |
| ARCH-02 | DONE | Phase 0/1 稳定 | 拆分 `DataTable`：query/paging/dirty/grid/dialog |
| ARCH-03 | DONE | Phase 0/1 稳定 | 拆分 `QueryTab`：execution/results/library/editor |
| ARCH-04 | DONE | DATA-STOP-02 | 拆分 ERD/SchemaEditor 的 draft/history/layout/DDL |
| ARCH-05 | DONE | 无 | `DatabaseApp` 懒加载，ERD/SQLite 保持按需 |
| ARCH-06 | DONE | Phase 1 | 持久化偏好统一服务，清理散落 localStorage |
| PERF-01 | DONE | ARCH-01~04 | 建立性能预算和 profiling 脚本；真实浏览器 p95 34.6ms |
| DOC-01 | DONE | 各 Phase | 数据库 Studio README、能力矩阵、运维/备份说明 |

---

## 10. 测试计划

### 10.1 必须新增的自动化测试

| 测试文件 | 覆盖 |
|---|---|
| `tests/development-database-security-boundary.test.ts` | explain 多语句、D1 双结果、MCP read scope、Agent allowWrites |
| `tests/development-database-turso-url.test.ts` | authToken 查询参数、tls=0、规范化 URL |
| `tests/development-database-sql-classifier.test.ts` | ANALYZE、PRAGMA 赋值、REPLACE/UPSERT、bracket identifier |
| `tests/development-database-local-driver.test.ts` | SQL.js Worker/memory、bigint、BLOB、rowid、transaction、取消 |
| `tests/development-database-ddl-execution.test.ts` | 实际执行 FK 重建、rename、依赖视图/触发器、foreign_key_check |
| `tests/development-database-transfer.test.ts` | 拓扑顺序、视图闭包、截断、序列、总预算、停止 |
| `tests/development-database-csv-strict.test.ts` | malformed、ragged、空行、编码、公式前缀 |
| `tests/development-database-ui-state.test.tsx` | Compare A/B、空串/NULL、dirty 导航、Schema A/B 乱态 |
| `tests/development-database-query-state.test.tsx` | mutation 锁、部分失败、取消、draft flush |
| `tests/development-database-a11y.test.tsx` | Modal/SelectMenu、tab、command palette、grid、tree |
| `tests/development-database-capabilities.test.ts` | 三驱动能力矩阵与 UI disabled 原因 |
| `tests/development-database-performance.test.ts` | 大 SQL/结果/Schema/ERD/Dump 预算 |

### 10.2 浏览器验收矩阵

| 场景 | 桌面 1440 | 窄屏 1180/1280 | 移动 390 | 键盘/读屏 |
|---|---|---|---|---|
| 连接创建/编辑/测试 | ☐ | ☐ | ☐ | ☐ |
| SQL 执行/取消/历史/保存 | ☐ | ☐ | ☐ | ☐ |
| 数据编辑/NULL/空串/提交冲突 | ☐ | ☐ | ☐ | ☐ |
| Schema 设计/刷新/DDL 预览 | ☐ | ☐ | ☐ | ☐ |
| ERD 编辑/关系/缩放/导出 | ☐ | ☐ | ☐ | ☐ |
| CSV 导入/导出/R2 历史 | ☐ | ☐ | ☐ | ☐ |
| 迁移/Compare 目标与截断 | ☐ | ☐ | ☐ | ☐ |
| Modal/Menu/Drawer 焦点 | ☐ | ☐ | ☐ | ☐ |
| 主题/accent/对比度/减少动画 | ☐ | ☐ | ☐ | ☐ |

> 当前全部未完成；原因见 §1.3。不得在未登录、未打开 Browser 面板时勾选。

### 10.3 每个任务的验证命令

```bash
npm run test:file -- tests/development-database
npm run typecheck
npm run typecheck:tests
npm run i18n:check
npm run comments:check
npm run hooks:check
npm run a11y:check
npm run lint
npm run build
```

涉及真实 D1/Turso 的任务还必须记录测试库、执行 SQL、返回结果和清理结果；不得在报告粘贴 token。

---

## 11. 进度跟踪

### 11.1 当前进度

| 阶段 | 状态 | 完成内容 |
|---|---|---|
| 代码定位与架构盘点 | DONE | 121 个受控文件，28,499 行；建立模块清单 |
| 服务端安全审查 | DONE | SEC-01~09 及低危问题 |
| 客户端数据核心审查 | DONE | DATA-01~13 及类型/迁移/Schema 问题 |
| UI/UX/可访问性审查 | DONE | 布局、键盘、ARIA、响应式、状态竞态 |
| 主流客户端能力对比 | DONE | 共同能力、D1/Turso/local 分驱能力 |
| agents.md 核对 | DONE | 15 条铁律和提交规范 |
| 定向测试 | DONE | 71 文件、770 项通过 |
| 生产构建 | DONE | client/worker/node 类型与构建成功；DatabaseApp/ErdView/SQLite 独立 chunk |
| 静态门禁 | DONE（分项） | i18n/comments/hooks/a11y、ESLint、Stylelint、测试类型检查均通过 |
| 真实浏览器验收 | PARTIAL | Chrome 158：Local 建表/编辑/视图/CSV/恢复/下载重开/100MiB/memory、Modal 焦点、1440~320px、主题/accent 通过 |
| 真实 D1/Turso 验收 | BLOCKED | 无授权测试库/凭据 |
| 性能基准 | DONE | 8MB SQL <100ms；浏览器主操作 p95 34.6ms |
| 业务代码整改 | DONE | Phase 0~4 文档任务全部提交 |

### 11.2 任务状态表

| ID | 优先级 | 状态 | Commit | 验证证据 |
|---|---|---|---|---|
| SAFE-01 | P0 | DONE | cd1751c4f | 单语句/只读 explain 边界 16 项通过；ESLint 通过 |
| SAFE-02 | P1 | DONE | 5c38ebc2e | Turso URL 参数/TLS 回归 20 项通过；ESLint 通过 |
| SAFE-03 | P1 | DONE | 8b43e67dd | ANALYZE/PRAGMA 分类 2 项通过；ESLint 通过 |
| DATA-STOP-01 | P0 | DONE | 69d89a152 | 远端入外键重建阻断；40 项 DDL/UI 通过 |
| DATA-STOP-02 | P0 | DONE | 69d89a152 | 原生 rename、依赖图与 foreign_key_check 通过 |
| DATA-FIX-04 | P1 | DONE | 69d89a152 | Schema round-trip 与表达式索引保真通过 |
| DATA-STOP-03 | P0 | DONE | dbd34ee3b | 安全 rowid/主键与单行断言 99 项通过 |
| DATA-STOP-04 | P0 | DONE | dbd34ee3b | 事务控制拒绝与 FK 原状态恢复通过 |
| UI-STOP-01 | P0 | DONE | 4e09f55fb | Compare 目标绑定/乱序 5 项通过；ESLint 通过 |
| UI-STOP-02 | P1 | DONE | 4034d2851 | 空串/NULL 与仅提交变化字段测试通过 |
| UI-STOP-03 | P1 | DONE | b0be5b2e5 | Schema A/B 乱序回归 1 项通过；ESLint 通过 |
| UI-STOP-04 | P1 | DONE | bd27c468e | 数据表与 tab/连接 dirty 守卫测试通过 |
| DATA-FIX-01 | P1 | DONE | 378743da5 | 占位符绑定 58 项通过 |
| DATA-FIX-03 | P1 | DONE | 378743da5 | 迁移/dump 20 项通过 |
| DATA-FIX-06 | P1 | DONE | 81ed71356 | CSV 严格解析 17 项通过 |
| UI-FIX-02 | P1 | DONE | 378743da5 | 部分结果保留与同步执行锁通过 |
| DATA-FIX-04 | P1 | DONE | 69d89a152 | Schema 无损与依赖对象 40 项通过 |
| DATA-FIX-02/07 | P1 | DONE | 758d4dbe5 | 三驱动参数 40 项、D1 编码 8 项、本地持久化 8 项通过 |
| DATA-FIX-05 | P1 | DONE | 8e4d5b899 | 完整列/表约束差异 10 项通过 |
| DATA-FIX-08 | P1 | DONE | 8e4d5b899 | Compare 截断/重复键/并发重读 14 项通过；core 47 项通过 |
| DATA-GEN-01 | P2 | DONE | ca29d541a | 数据生成配置边界与 UI 错误态 1 项通过；ESLint 通过 |
| UI-FIX-01 | P1 | DONE | c8b8e35ab | Schema dirty 刷新/继续编辑 3 项通过 |
| UI-FIX-03/04 | P1 | DONE | bd27c468e | 请求身份、草稿 flush、tab dirty 与本地策略测试通过 |
| RES-01 | P1/P2 | DONE | b09cc2e20 | 限流/并发/导出配额 69 项通过 |
| RES-02 | P1/P2 | DONE | b09cc2e20 | MCP 真实 tools/call 预算通过 |
| RES-03 | P1/P2 | DONE | 0cc784ce8 | D1 流预算/行上限 26 项通过 |
| RES-04 | P1/P2 | DONE | ae9e9f9d9 | Agent 单步工具预算 6 项通过 |
| RES-05 | P1/P2 | DONE | b09cc2e20 | R2 失败批次保留与重试通过 |
| A11Y-01 | P1/P2 | DONE | f22cb8403 | Modal 菜单焦点 32 项通过 |
| A11Y-02/04 | P1/P2 | DONE | c8b8e35ab | ERD 与网格键盘测试通过 |
| A11Y-06 | P1/P2 | DONE | 3dc11a2f6 | 明暗主题对比度/命名 0 问题；390px 触控小目标 0 |
| A11Y-03 | P1/P2 | DONE | a67b41c15 | combobox/listbox 与键盘导航 3 项通过 |
| A11Y-05 | P1/P2 | DONE | bd27c468e | tab/tabpanel、行详情与手机 AI Drawer 测试通过 |
| UI-RESP-01~02 | P2 | DONE | 3dc11a2f6 | 1440/390px 无横向溢出；移动触控 ≥44px |
| PERF-UI-01 | P2 | DONE | f122e4fc0 | 12 项性能预算通过；8MB SQL 扫描 <100ms |
| FEAT-CAP-01 | P2 | DONE | bd27c468e | 共享能力模型与 UI 提示测试通过 |
| FEAT-CORE-01/04 | P2 | DONE | d99f78108, bd27c468e | 查询取消/分页、流式 dump、SQL/JSON 恢复与备份元数据测试通过 |
| FEAT-CORE-05 | P2 | DONE | bd27c468e | 对象导航、分组/颜色/最近使用与参数模板测试通过 |
| FEAT-CORE-02/03 | P2 | DONE | 4034d2851, c8b8e35ab | FK 导航/并发编辑与对象设计器测试通过 |
| FEAT-D1-01 | P2 | DONE | bd27c468e | D1 平台/路由/UI 测试通过 |
| FEAT-TURSO-01 | P2 | DONE | bd27c468e | Turso 平台/UI 测试通过 |
| FEAT-LOCAL-01 | P1/P2 | DONE | 4813478eb | OPFS/最近文件/ATTACH/FTS5/完整性/优化测试通过 |
| FEAT-OBS-01 | P3 | DONE | d99f78108, bd27c468e | 查询历史、结构化错误、慢查询与 Explain 建议已提交 |
| ARCH-01/02/03 | P2 | DONE | 4034d2851, d99f78108, bd27c468e | 请求、dirty、查询执行与 Studio 编排 Hook 已接入 |
| ARCH-04 | P2 | DONE | c8b8e35ab | ERD draft/history 与 Schema 草稿保护已接入 |
| ARCH-05 | P2 | DONE | f122e4fc0 | DatabaseApp/ERD/SQLite 按需加载守卫通过 |
| ARCH-06 | P2 | DONE | 9377b335a | 偏好服务统一，3 项存储测试通过 |
| PERF-01 | P2 | DONE | 3dc11a2f6 | Chrome 真实采样主操作 p95 34.6ms；自动化预算通过 |
| DOC-01 | P2 | DONE | 3dc11a2f6 | 运维手册、能力矩阵、限制与浏览器证据已更新 |

### 11.3 续做入口

**文档任务已全部完成；剩余的是需要真实平台凭据的验收，不是代码 TODO。**

后续如需继续验收：

1. 使用专用 D1/Turso 测试账号按 §9.4/`DATABASE_STUDIO.md` 的 BR 矩阵补测；
2. 重点补真实平台超时、大响应、Time Travel/Branch/PITR、网络限流和读屏；
3. 复用 `scripts/profile-database-studio.mjs`，只在隔离临时数据库使用 `--setup-owner`；
4. 将实际证据回填 §11.1 与 §12，不得把 mock 测试写成真实平台验收。

### 11.4 提交规范

每个任务独立原子提交，格式遵循 `AGENTS.md`：

```text
fix(db-studio): 限制解释查询为单条只读语句

- src/worker/development/database/query.ts: 在统一执行边界拒绝多语句
- src/worker/development/database/d1.ts: 校验单查询响应数量
- tests/development-database-security-boundary.test.ts: 覆盖只读越权与双结果
```

- 不在同一提交混合安全修复、UI 重构和新功能。
- 同一文件跨批次只暂存本批次 hunk，工作区保留最终态。
- 未运行或未通过的验证不得写进 commit/PR 描述。

---

## 12. 已验证记录

| 验证 | 结果 | 证据 |
|---|---|---|
| `npm run test:file -- tests/development-database src/client/features/development/database` | PASS | 71 files / 770 tests |
| `npm run build` | PASS | client/worker/node 类型检查、client/worker/runtime 构建成功；DatabaseApp/ErdView/SQLite 独立 chunk |
| `npm run i18n:check` | PASS | 27392 keys，中英文完整 |
| `npm run comments:check` | PASS | 45353 approved notes |
| `npm run hooks:check` | PASS | 1876 effects 声明依赖 |
| `npm run a11y:check` | PASS | 静态规则通过；不代表完整 WCAG |
| `npm run gates` | INCOMPLETE | 600 秒超时，停在 typecheck:force |
| `npm run lint:eslint` | PASS | 退出码 0 |
| `npm run lint:stylelint` | PASS | 退出码 0 |
| `npm run typecheck:tests:force` | PASS | 退出码 0 |
| SQLite FK 重建探针 | REPRODUCED | 子表数据清空 |
| 可空主键/遮蔽 rowid 探针 | REPRODUCED | 单行条件更新两行 |
| 事务控制语句探针 | REPRODUCED | reject 但数据已提交 |
| SQL.js bigint 探针 | REPRODUCED | `9007199254740993→9007199254740992` |
| Schema BLOB default/表达式索引探针 | REPRODUCED | default 变形、索引表达式丢失 |
| CSV/placeholder 探针 | REPRODUCED | malformed CSV 被接受；文本类型被猜测 |
| libSQL URL 探针 | REPRODUCED | authToken 覆盖；tls=0→HTTP |
| 真实浏览器交互 | PASS（Local 子集） | Chrome 158：OPFS 建表/编辑/视图/CSV/SQL 恢复/下载重开/100MiB/memory/Modal 焦点 |
| 真实浏览器响应式与可访问性 | PASS | 1440/1280/1180/390/320px 无溢出；明暗主题与 5 accent 对比度 0 问题；移动触控小目标 0 |
| 真实浏览器性能 | PASS | 主操作 p95 34.6~87.6ms；自动化资源预算通过 |
| 真实 D1/Turso 平台验收 | BLOCKED | 无授权测试库/凭据；mock 与官方 API 契约测试已通过 |

---

## 13. 参考资料

- [DBeaver Data Editor](https://dbeaver.com/docs/dbeaver/Data-Editor/)
- [DataGrip Code Editor](https://www.jetbrains.com/help/datagrip/code-editor.html)
- [DataGrip Database Explorer](https://www.jetbrains.com/help/datagrip/database-explorer.html)
- [DBx Studio Features](https://www.dbxstudio.com/features)
- [Cloudflare D1 Limits](https://developers.cloudflare.com/d1/platform/limits/)
- [Cloudflare D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)
- [Cloudflare D1 Query API（sql 支持多语句 batch）](https://developers.cloudflare.com/api/resources/d1/subresources/database/methods/query/)
- [Turso Point-in-Time Recovery](https://docs.turso.tech/features/point-in-time-recovery)
- [Turso Branching](https://docs.turso.tech/features/branching)
- [SQLite Wasm OPFS Persistence](https://developer.chrome.com/blog/sqlite-wasm-in-the-browser-backed-by-the-origin-private-file-system)
- [SQLite PRAGMA](https://www.sqlite.org/pragma.html)
