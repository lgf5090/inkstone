# Project App UI/UX 整改计划

- 基线：`30b90fe52d42431541926f7a069ba214bb6ce5ca`
- 分支：`fix/project-ui-remediation`
- worktree：`E:\projects\cloudflare\inkstone-project-ui-remediation`
- 范围：仅 `project` app 的 UI/UX、响应式、键盘与焦点、草稿保留和异步交互。
- 约束：遵循 `AGENTS.md`；每项修复单独提交；使用有头外部浏览器验证；不得伪造验证结果。

## 验收口径

- 视口：320 / 360 / 390 / 768 / 1024 / 1440px。
- 浏览器：有头外部 Chrome，UA 不得包含 `HeadlessChrome`。
- 渲染：截图检查主区宽度、控件越界、冻结列、滚动容器和弹窗。
- 交互：真实鼠标与键盘验证 Tab、Escape、快捷键、保存失败和焦点归还。
- 门禁：相关单测、类型检查、lint、project 守护与生产构建。

## 任务清单

### UI-01 小屏侧栏与主区响应式

- [x] 小屏侧栏不再固定占用 288px。
- [x] 320px 下主区可用，折叠/展开入口可达。
- [x] 项目列表与看板头部控件不被视口裁剪。
- 涉及：`ProjectApp.tsx`、`BoardPage.tsx`、`ProjectSidebar.tsx` 及对应测试。
- 进度：代码完成；`ProjectApp`、`ProjectSidebar`、`BoardPage` 共 56 项测试通过；浏览器复验集中在 UI-13。

### UI-02 表格长标题冻结列

- [x] 超长标题不会把冻结列撑到数千像素。
- [x] 属性列可通过横向滚动到达。
- [x] 公开分享页沿用同一修复。
- 涉及：`TableView.tsx`、`project-views.css` 及对应测试。
- 进度：代码完成；新增布局契约测试，`BoardViews` 63 项测试通过；浏览器复验集中在 UI-13。

### UI-03 Sprint 纵向滚动

- [x] Sprint 内容超出视口时可独立滚动。
- [x] 最后一个创建/添加控件可到达。
- 涉及：`SprintView.tsx`、`views/shell.tsx`、`project-views.css` 及对应测试。
- 进度：代码完成；Sprint 内容区改为独立纵向滚动，布局契约测试通过；浏览器复验集中在 UI-13。

### UI-04 属性/筛选弹窗保存草稿保留

- [x] 保存请求进行中不能通过 Escape/遮罩关闭。
- [x] 保存失败后草稿仍在，可原地重试。
- [x] 保存成功后正常关闭。
- 涉及：`BoardPropertiesDialog.tsx`、`FilterEditor.tsx` 及对应测试。
- 进度：代码完成；保存中禁止 Escape/遮罩/取消关闭，21 项相关测试通过；浏览器复验集中在 UI-13。

### UI-05 卡片正文/清单编辑草稿保留

- [x] 正文编辑请求成功后才退出编辑态。
- [x] 清单编辑请求成功后才退出编辑态。
- [x] 失败时保留输入并显示错误。
- 涉及：`CardDialog.tsx` 及对应测试。
- 进度：代码完成；正文与清单保存成功后才退出编辑态，CardDialog 38 项测试通过；浏览器复验集中在 UI-13。

### UI-06 标题/属性异步竞态

- [x] 旧标题响应不会覆盖新输入。
- [x] 旧属性响应不会覆盖新值。
- [x] 快速连续提交保持最后输入生效。
- 涉及：`CardDialog.tsx`、`PropertyValueEditor.tsx` 及对应测试。
- 进度：代码完成；标题保存串行且忽略旧响应，属性编辑忽略服务端旧值，64 项相关测试通过；浏览器复验集中在 UI-13。

### UI-07 菜单 Tab 焦点行为

- [x] 菜单打开时 Tab 不进入背景控件。
- [x] Escape 只关闭最上层菜单。
- [x] 关闭菜单后焦点归还触发器。
- 涉及：`overlay.tsx` 及对应测试。
- 进度：代码完成；Tab 关闭普通/可搜索菜单并归还触发器焦点，CardDialog 39 项与 overlay-menu 12 项测试通过；浏览器复验集中在 UI-13。

### UI-08 弹窗内全局快捷键隔离

- [x] 弹窗打开时 Ctrl+Z/Y 不撤销底层看板。
- [x] 输入框内保留浏览器原生撤销行为。
- 涉及：`BoardPage.tsx` 及对应测试。
- 进度：代码完成；弹窗/菜单打开时屏蔽看板撤销重做，BoardPage 19 项测试通过；浏览器复验集中在 UI-13。

### UI-09 IME Escape 与键盘拖拽播报

- [x] 输入法组合态 Escape 不关闭弹窗。
- [x] 键盘拖拽移动/放下有可访问播报。
- 涉及：`overlay.tsx`、`use-drag-sort.ts`、`KanbanView.tsx`、`ListView.tsx` 及对应测试。
- 进度：代码完成；Escape 使用 IME 组合态判断，看板/列表键盘拖拽增加拾取、移动、放下播报，相关 20 项测试通过；浏览器复验集中在 UI-13。

### UI-10 卡片操作行按钮尺寸

- [x] 同一行文字按钮与图标按钮高度一致。
- [x] 320px 与桌面端均保持对齐。
- 涉及：`CardDialog.tsx`、共享按钮原语及对应测试。
- 进度：代码完成；卡片菜单按钮改为与相邻文字按钮一致的默认尺寸，浏览器几何复验集中在 UI-13。

### UI-11 工作量页窄屏头部

- [x] 320px 下日期切换与“本周”按钮完整可见。
- [x] 头部换行不产生横向越界。
- 涉及：`WorkloadPage.tsx` 及对应测试。
- 进度：代码完成；周切换组允许换行并取消固定最小宽度，布局契约测试通过；浏览器复验集中在 UI-13。

### UI-12 菜单视口变化重定位

- [x] 已打开菜单在 resize/orientationchange 后重新夹在视口内。
- [x] 不破坏既有 submenu 定位。
- 涉及：`overlay.tsx` 及对应测试。
- 进度：代码完成；菜单监听 resize/orientationchange/visualViewport resize 重新定位，布局契约测试通过；浏览器复验集中在 UI-13。

### UI-13 全量门禁与浏览器验收

- [x] 相关测试通过。
- [x] 类型、lint、project 守护通过。
- [x] 生产构建通过。
- [x] 有头外部 Chrome 按视口矩阵复验并截图。
- [x] 工作区仅包含本计划内改动。

## 验证记录

- 2026-11-30：客户端与测试类型检查通过。
- 2026-11-30：i18n、comments、hooks、a11y、chat cycles、Stylelint、全量 ESLint 通过。
- 2026-11-30：项目测试首轮因并行门禁资源竞争出现 hook 超时；已停止该轮，改为单 worker、30 秒 hook 上限重跑。
- 2026-11-30：项目套件 86 个文件中 85 个通过，共 799 项通过；唯一失败为 `project-shares.test.ts` 固定 60 秒超时。未修改基线 worktree 复跑同样超时，确认是既有环境敏感项。
- 2026-11-30：仅将该限流用例显式超时从 60 秒调整为 180 秒；隔离复跑 76.97 秒通过。项目测试累计 800/800 通过。
- 2026-11-30：生产构建通过；主包、blog runtime、music runtime 均完成。
- 2026-11-30：有头外部 Chrome 158 完成 320/360/390/768/1024/1440px 验收；表格冻结列 200px、Sprint 可滚到底部、工作量页无越界、卡片操作行 36/28px 对齐、菜单 Tab/焦点/缩放、键盘拖拽播报均通过。
- 2026-11-30：失败保存浏览器复验通过，弹窗保持打开且输入草稿仍在；报告见 `tmp/failed-save-browser-report.json`。
- 截图：`tmp/remediation-project-list-320.png`、`tmp/remediation-table-390.png`、`tmp/remediation-sprint-bottom.png`、`tmp/remediation-workload-320.png`、`tmp/remediation-card-320.png`。
