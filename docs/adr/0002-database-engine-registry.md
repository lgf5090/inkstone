# ADR 0002: 多数据库引擎适配器注册表（G-17）

- 状态：Proposed（战略项，独立立项）
- 日期：2026-12-23
- 范围：`src/shared/development/database/types.ts`、`src/client/features/development/database/drivers.ts`、`src/worker/development/database/*`

## 背景

当前 `DatabaseDriverType = 'd1' | 'turso' | 'sqlite'` 与 SQLite 方言假设（`PRAGMA`、`sqlite_master`、`rowid`、12-step 重建表）贯穿共享类型、Zod 契约、能力位、连接表单、路由与编辑器。新增 PostgreSQL/MySQL/MariaDB/SQL Server 不能继续靠条件分支堆叠。

## 决策

1. 先抽取 `DatabaseAdapter` 能力注册表，收敛现有三种引擎，不改变外部行为：
   - `type` / 展示标签 / 连接参数表单 schema（Zod）
   - `DatabaseCapabilities` 能力位（对象类型、导入导出格式、事务、分页/取消、DDL 重建等）
   - `dialect`（SQL 编辑器方言、标识符转义、分页语法）
   - `metadataProvider`（对象/列/索引/外键/DDL 加载）
   - `ddlBuilder`（建表/改表/删表语句生成）
   - `keyStrategy`（rowid/主键键集分页）
   - 连接测试/平台客户端/错误码映射
2. 客户端与 Worker 只通过注册表按 `type` 查找适配器；`StudioSelection` 预留 `namespace`（schema/catalog）可选层级，SQLite 系保持单库。
3. 新引擎接入采用服务端连接器（Cloudflare socket 或受控 HTTP 网关）+ 方言包，需单独安全评审（出站白名单、TLS、凭据 vault、查询超时与结果上限）。
4. 迁移顺序：先抽象注册表并补齐契约测试 → 收敛现有 3 引擎 → 再评估 PostgreSQL（优先）与 MySQL 试点。

## 结论

作为战略演进方向，不阻塞近期功能补齐；当前迭代仅保持适配器边界清晰，避免新增引擎专属分支继续扩散。