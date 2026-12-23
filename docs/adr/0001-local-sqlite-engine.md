# ADR 0001: 本地 SQLite 引擎选型（sql.js 与 @sqlite.org/sqlite-wasm）

- 状态：Accepted
- 日期：2026-12-23
- 范围：`src/client/features/development/database/sqlite-*.ts`、`drivers.ts`

## 背景

Studio 的本地 SQLite 当前使用 `sql.js@1.15.2`（WASM 版 SQLite，整库位于 wasm 堆中，通过 `db.export()` 导出整库字节）。该实现带来两类已确认问题：

1. 取消查询只能 `worker.terminate()`，重建 Worker 需从持久化源整库恢复（D-01，已在止血修复中实现恢复路径）。
2. 打开/保存/导出时在主线程、Worker 与 OPFS/File System Access 之间存在多份整库拷贝（D-02、D-08），100 MB 上限下峰值内存可达 300–400 MB；Safari/iOS 标签页易被系统回收。

候选替代方案为官方维护的 `@sqlite.org/sqlite-wasm`，其提供 OPFS VFS（SQLite 直接在 OPFS 文件上读写）与 SAHPool VFS（预分配池化 OPFS 文件），并支持 `sqlite3_interrupt()` 从 Worker 中断同步执行。

## 方案对比

| 维度 | sql.js 1.15.2（现状） | @sqlite.org/sqlite-wasm（候选） |
|---|---|---|
| 维护方 / 许可证 | sql.js 社区 / MIT | SQLite 官方 / Public Domain |
| SQLite 版本 | 较新但随 sql.js 发包节奏更新 | 官方同步发布，版本更新及时 |
| 持久化模型 | 整库在内存，`db.export()` 导出后由主线程写 OPFS/文件句柄 | OPFS VFS / SAHPool VFS 直接持久化，无需整库导出；也可继续用内存库 |
| 取消/中断 | 无法中断同步查询，只能终止 Worker | `sqlite3_interrupt()` 可中断正在执行的查询（需在 Worker 中通过共享状态/独立控制通道触发） |
| 内存峰值 | 打开/保存均产生整库副本，峰值约为库体积的 2–4 倍 | OPFS VFS 下按页读写，峰值显著下降；内存库模式与 sql.js 接近 |
| OPFS 多标签页锁 | 无内建；需应用层约定 | 官方 VFS 提供锁机制（SAHPool 适合多标签共享池，OPFS VFS 需注意不同步访问） |
| 浏览器兼容 | WASM + OPFS（Chromium/Safari 较新版本） | 需要 WASM + OPFS + `SharedArrayBuffer`/Atomics 用于同步 OPFS 访问，跨源隔离（COOP/COEP）要求更高；Safari 对同步 OPFS VFS 支持有版本限制，需降级到异步 VFS 或内存模式 |
| 打包体积 | `sql-wasm.wasm` 约 0.6–0.8 MB（gz 后约 300 KB），随当前 Vite 构建内联/资源输出 | 核心 WASM 约 0.7–1.2 MB（视构建变体），另含 JS 胶水；体积同量级 |
| 构建方式 | 现有 Vite `?url` 导入 wasm，无需特殊响应头 | 官方 npm 包提供 ESM/UMD 入口；同步 OPFS VFS 需要 Worker 与 COOP/COEP 头，Cloudflare Pages/Workers 静态资源配置需验证 |
| 测试可替换性 | 现有 `memory`/`sqlite-worker` 测试基于 `node:sqlite` 测试替身与 mock wasm URL，稳定 | 需引入 Worker/OPFS 仿真或仅在浏览器 E2E 验证，单测替身改造成本高 |
| 迁移风险 | 低（现状） | 中高：Worker 协议、错误码/i18n、取消语义、OPFS 配额与降级路径均需重写与回归 |

## 决策

1. **短期内保留 sql.js 作为默认引擎**，不立即切换。已完成 D-01 止血（取消后按 `handle → OPFS → source.file` 恢复，显式区分新建与恢复）、D-08 短期项（单目标保存优先 handle/OPFS、保存前配额估算）、D-02 快照复用与清理入口。
2. **为 sqlite-wasm 迁移预留能力位与开关**：在驱动层保持 `SqliteWorkerDriver` 对外契约不变，内部实现可按 `LocalSqliteEngine = 'sql-js' | 'sqlite-wasm'` 选择；MVP 阶段仅以 feature flag 提供实验路径，默认走 sql.js。
3. **迁移触发条件**（满足任一即启动正式迁移评审）：
   - 本地 SQLite 文件体积上限需要从 100 MB 提升；
   - 需支持真正可中断的长查询（不终止 Worker）；
   - 线上出现可复现的 OOM/保存失败且与整库拷贝相关；
   - 目标浏览器矩阵确认支持所需 OPFS/同步访问能力且可配置 COOP/COEP。
4. **迁移分阶段计划（若触发）**：
   - 阶段 0：Spike，在独立分支接入 sqlite-wasm 内存库模式，验证构建体积、Worker 协议与现有查询语义（含 bigint/截断/PRAGMA 白名单）。
   - 阶段 1：接入 OPFS VFS/SAHPool，实现 `open/query/batch/export/save/close` 与 `sqlite3_interrupt`，保留 sql.js 路径为 feature flag 回退。
   - 阶段 2：按浏览器能力灰度（Safari 降级内存库 + 文件句柄），补齐 E2E 与迁移回归测试。
   - 阶段 3：移除 sql.js 依赖与兼容分支。
5. **回滚策略**：feature flag 关闭即回到 sql.js；数据文件格式均为标准 SQLite 文件，OPFS 快照与句柄写入格式兼容，回滚无需数据迁移。

## 结论

当前不迁移，按短期项收敛内存与恢复风险；sqlite-wasm 作为后续迭代候选，在满足触发条件后按上述阶段在 feature flag 下评估落地。