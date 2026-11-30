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

- [ ] 小屏侧栏不再固定占用 288px。
- [ ] 320px 下主区可用，折叠/展开入口可达。
- [ ] 项目列表与看板头部控件不被视口裁剪。
- 涉及：`ProjectApp.tsx`、`BoardPage.tsx`、`ProjectSidebar.tsx` 及对应测试。
- 进度：代码完成；`ProjectApp`、`ProjectSidebar`、`BoardPage` 共 56 项测试通过；浏览器复验集中在 UI-13。

### UI-02 表格长标题冻结列

- [ ] 超长标题不会把冻结列撑到数千像素。
- [ ] 属性列可通过横向滚动到达。
- [ ] 公开分享页沿用同一修复。
- 涉及：`TableView.tsx`、`project-views.css` 及对应测试。
- 进度：代码完成；新增布局契约测试，`BoardViews` 63 项测试通过；浏览器复验集中在 UI-13。

### UI-03 Sprint 纵向滚动

- [ ] Sprint 内容超出视口时可独立滚动。
- [ ] 最后一个创建/添加控件可到达。
- 涉及：`SprintView.tsx`、`views/shell.tsx`、`project-views.css` 及对应测试。
- 进度：代码完成；Sprint 内容区改为独立纵向滚动，布局契约测试通过；浏览器复验集中在 UI-13。

### UI-04 属性/筛选弹窗保存草稿保留

- [ ] 保存请求进行中不能通过 Escape/遮罩关闭。
- [ ] 保存失败后草稿仍在，可原地重试。
- [ ] 保存成功后正常关闭。
- 涉及：`BoardPropertiesDialog.tsx`、`FilterEditor.tsx` 及对应测试。
- 进度：代码完成；保存中禁止 Escape/遮罩/取消关闭，21 项相关测试通过；浏览器复验集中在 UI-13。

### UI-05 卡片正文/清单编辑草稿保留

- [ ] 正文编辑请求成功后才退出编辑态。
- [ ] 清单编辑请求成功后才退出编辑态。
- [ ] 失败时保留输入并显示错误。
- 涉及：`CardDialog.tsx` 及对应测试。
- 进度：代码完成；正文与清单保存成功后才退出编辑态，CardDialog 38 项测试通过；浏览器复验集中在 UI-13。

### UI-06 标题/属性异步竞态

- [ ] 旧标题响应不会覆盖新输入。
- [ ] 旧属性响应不会覆盖新值。
- [ ] 快速连续提交保持最后输入生效。
- 涉及：`CardDialog.tsx`、`PropertyValueEditor.tsx` 及对应测试。
- 进度：代码完成；标题保存串行且忽略旧响应，属性编辑忽略服务端旧值，64 项相关测试通过；浏览器复验集中在 UI-13。

### UI-07 菜单 Tab 焦点行为

- [ ] 菜单打开时 Tab 不进入背景控件。
- [ ] Escape 只关闭最上层菜单。
- [ ] 关闭菜单后焦点归还触发器。
- 涉及：`overlay.tsx` 及对应测试。

### UI-08 弹窗内全局快捷键隔离

- [ ] 弹窗打开时 Ctrl+Z/Y 不撤销底层看板。
- [ ] 输入框内保留浏览器原生撤销行为。
- 涉及：`BoardPage.tsx` 及对应测试。

### UI-09 IME Escape 与键盘拖拽播报

- [ ] 输入法组合态 Escape 不关闭弹窗。
- [ ] 键盘拖拽移动/放下有可访问播报。
- 涉及：`overlay.tsx`、`card-face.tsx`、`use-drag-sort.ts` 及对应测试。

### UI-10 卡片操作行按钮尺寸

- [ ] 同一行文字按钮与图标按钮高度一致。
- [ ] 320px 与桌面端均保持对齐。
- 涉及：`CardDialog.tsx`、共享按钮原语及对应测试。

### UI-11 工作量页窄屏头部

- [ ] 320px 下日期切换与“本周”按钮完整可见。
- [ ] 头部换行不产生横向越界。
- 涉及：`WorkloadPage.tsx` 及对应测试。

### UI-12 菜单视口变化重定位

- [ ] 已打开菜单在 resize/orientationchange 后重新夹在视口内。
- [ ] 不破坏既有 submenu 定位。
- 涉及：`overlay.tsx` 及对应测试。

### UI-13 全量门禁与浏览器验收

- [ ] 相关测试通过。
- [ ] 类型、lint、project 守护通过。
- [ ] 生产构建通过。
- [ ] 有头外部 Chrome 按视口矩阵复验并截图。
- [ ] 工作区仅包含本计划内改动。

## 验证记录

待逐项填写。
