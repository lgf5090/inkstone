# CloudDrive UI 整改计划

> 基准提交：`30b90fe52d42431541926f7a069ba214bb6ce5ca`  
> 分支：`fix/clouddrive-ui-remediation`  
> 状态：实现与真实浏览器验收完成；按用户要求跳过剩余门禁，直接提交合并
> 规则：每完成一个任务提交原子 commit 并实时更新本文件；未验证项不得标记 DONE。

## 任务清单

### P1

- [x] UI-P1-01 标签子菜单限制视口高度并内部滚动
- [x] UI-P1-02 平板宽度下保留文件名列，Inspector 改覆盖式布局
- [x] UI-P1-03 网格/画廊 Space 选择、Enter 打开，统一按钮语义
- [x] UI-P1-04 修复触屏轻点合成 click 与长按拖拽

### P2

- [x] UI-P2-01 修复文件夹导航、Inspector、搜索清除、Drawer 关闭后的焦点归还
- [x] UI-P2-02 窄屏工具栏与选择栏改为紧凑单行/溢出菜单
- [x] UI-P2-03 统一工具栏控件高度并扩大排序/复选框点击区
- [x] UI-P2-04 补齐子菜单 ARIA 与网格二维方向键导航
- [x] UI-P2-05 分享统计弹层补齐失败态与重试
- [x] UI-P2-06 修复共享、管理文件、索引、相册异步状态与竞态
- [x] UI-P2-07 保险箱切换挂载/路径时重置解锁状态和令牌
- [x] UI-P2-08 定时任务与维护操作补齐失败反馈和截断提示
- [x] UI-P2-09 活动页补齐游标分页、本地化与可读动作名称
- [x] UI-P2-10 owner-only 路由统一守卫，批量重命名/ACL 补齐状态反馈

### P3

- [x] UI-P3-01 合并重复的离屏渲染估值规则
- [x] UI-P3-02 清理备份、任务、保险箱残留英文与错误标签
- [x] UI-P3-03 部分失败操作显示失败数量和条目

### 验收

- [ ] UI-QA-01 全量单元测试、类型检查、静态门禁（用户明确要求跳过，仅解决合并冲突）
- [x] UI-QA-02 生产构建与真实浏览器验收
- [x] UI-QA-03 有头 Chrome 桌面/窄屏/矮视口/键盘/弹层验收
- [ ] UI-QA-04 合并到 test 并清理 worktree/分支/临时环境

## 验证记录

- 定向测试：FileGrid、ColorTagMenus、Inspector、useFileActions、VaultPage、render-budget、QuickFilesPage、API、client-raw-controls 共 39 项；修正测试期望后 8 项复跑通过，Inspector 2 项通过。
- 类型检查：`tsc -b` 通过；i18n、ESLint、Stylelint、comments、`git diff --check` 通过。
- 生产构建：独立类型检查通过；`vite build` 与 `build:runtime` 通过。完整 `npm run build` 的类型阶段在同机高负载下超时，已用独立类型检查覆盖同一 TypeScript 项目。
- 有头 Chrome：UA 不含 `HeadlessChrome`；桌面 1427×1007、平板 787×807、窄屏 501×807、矮视口 501×507。
- 布局：桌面页面横向溢出 0；窄屏工具栏与选择栏均为单行 48.6px；平板表格宽 560px、名称列 436px，Inspector 280px。
- 弹层：31 个标签时子菜单高 380px、内部滚动 1060/162；分享统计失败显示错误与重试；Inspector Drawer 320px、内部滚动 1508/763。
- 键盘：Space 切换网格选择，Enter 打开，ArrowDown 按实际列数移动；Ctrl+A、F2、Delete、Shift+F10、Esc 正常。
- 焦点：文件夹导航后聚焦空态容器；Inspector 桌面/移动关闭、清除搜索后均归还触发控件。
- 状态：保险箱切换路径后清空令牌并显示锁定；活动页 50 条分页、加载更多到 58 条；任务内置名称与活动动作/详情已本地化。

## 浏览器验收矩阵

- 文件：列表/网格/画廊、选择、搜索、排序、重命名、移动、删除。
- 布局：1427px、787px、501px、501×507 矮视口；页面无横向溢出。
- 弹层：新建文件夹、分享、Inspector、标签子菜单、Drawer；宽高、滚动、页脚可见。
- 键盘：Tab、Space、Enter、方向键、Ctrl+A、F2、Delete、Shift+F10、Esc、焦点归还。
- 状态：加载、失败、空态、分页、竞态、权限、保险箱解锁状态。
