# 地址生成器 App 移植与增强计划

> 项目：`e:\projects\cloudflare\inkstone`
> 分支/基线：`test` / `177ae2fa0`（编写时工作区干净）
> 参考项目：`E:\projects\地址生成器站点`（静态站，12 国版，`script.js` 906 行）
> 编写日期：2026-12-05
> 文档状态：**已完成（2026-12-05；全部任务 DONE，门禁与浏览器验收见 §14）**
> 审核门禁：**本计划未经用户明确批准前，不得修改任何源码、配置、数据库或 R2 数据。**
> 续作规则：批准后从 §12 任务台账的 `T01` 开始；每次只推进一个任务 ID。先读 §2「目标设计与契约」、§4「文件地图」、§12「任务台账」；**不要重新通读参考项目全部源码**，参考证据已固化在 §1 与 §11。

---

## 0. 执行摘要

### 0.1 目标

在当前项目的 `tools`（工具箱）app 容器内新增「地址生成器」模块：

- 完整移植参考项目 12 个国家/地区的地址与测试资料生成能力；
- 用当前项目的 React + Tailwind 设计令牌 + 项目组件重做 UI，不使用裸原生控件、原生弹窗或 `innerHTML`；
- 补齐参考项目缺失的收藏、置顶、历史、分享、批量导出、字段选择、可复现种子、设置等实用能力；
- 复用当前项目已有的鉴权、数据库、R2、限流、i18n、Toast、Modal、SelectMenu、CopyButton 等基础设施；
- 按 AGENTS.md 的 KISS/DRY/SOLID、安全、可访问性、无死代码、可验证等要求落地。

### 0.2 关键决策（默认方案，审核时可调整）

| 决策项 | 默认方案 | 理由 |
|---|---|---|
| 模块 id / URL | `address` / `/tools/address` | 与 `qrcode`、`shortlinks` 等模块一致；URL 可作为书签 |
| 侧边栏位置 | 工具箱侧栏最底部（用户截图中红框位置），第 10 个模块 | 与现有信息架构一致 |
| 模块内导航 | `generator`（生成器）、`favorites`（收藏夹）、`history`（历史记录）、`batch`（批量生成）、`settings`（设置） | 覆盖生成、沉淀、复用、批量、配置五个闭环 |
| 视图深链 | `/tools/address?view=favorites` 等 | 复用 calculator / prompt-optimizer 的 query 深链模式 |
| 生成位置 | 单条生成在浏览器端完成；批量导出在 Worker 端用同一套共享引擎生成 | 即时交互 + 文件可复现、可审计 |
| 数据位置 | `src/shared/tools/address/data/*`，12 个国家各一个文件 | 共享给客户端与 Worker，便于并行移植 |
| 数据库表 | `tools_address_t_records`、`tools_address_t_history`、`tools_address_t_shares`、`tools_address_t_exports`、`tools_address_t_settings` | 用户要求 `tools_address_xxx` 前缀；沿用现有 `tools_*_t_*` 风格 |
| R2 路径 | `tools/address/{csv,json,txt}/{userId}/{exportId}.{ext}` | 满足用户指定的 `tools/address/{txt,...}/xxx` |
| 鉴权 | 复用 `requireAuth` / 现有登录态；不新建账号体系 | 用户明确要求鉴权复用当前项目 |
| UI 语言 | 仅 `zh-CN` / `en-US`（项目现有两种 UI 语言）；生成数据保留“本地语言显示” | 参考项目的 hk/ja/ko 静态子站不迁移 |
| 测试资料 | 保留 SSN/证件号/护照号/Luhn 测试信用卡生成，但归入「测试数据」分组并强提示 | 参考项目核心能力；仅用于表单测试 |
| 分享内容 | 公开分享页默认剔除证件号、信用卡号、密码、安全问题答案等敏感测试字段 | 降低公开链接的滥用风险 |
| 新增依赖 | 无。复用 `chinese-conv/phrase`（已有）、`zod`、`zustand`、`lucide-react`、现有组件 | 遵守 AGENTS 依赖原则 |

### 0.3 任务规模

| 类别 | 数量 | 说明 |
|---|---:|---|
| 参考项目国家/地区 | 12 | US、CA、GB、AU、DE、FR、CN、HK、JP、SG、TR、RU |
| 参考项目地区条目 | 152 | 州/省/府/联邦主体/大区 |
| 参考项目城市条目 | 747 | 每地区 3–5 个城市/区 |
| 目标 D1 表 | 5 | 收藏记录、历史、分享、导出、设置 |
| 目标 API 路由 | 21 | 20 条鉴权 API + 1 条公开分享页，见 §2.9 |
| 目标前端视图 | 5 + 2 弹窗 | 生成器、收藏、历史、批量、设置；详情/分享弹窗 |
| 计划任务 | 33 | 见 §12；含审核门禁/验收，其中可并行 15 个，其余为串行主线与收口 |

### 0.4 一句话结论

**这是一次“数据移植 + 引擎重构 + 产品化增强”的组合任务：参考项目提供数据与算法原料，当前项目提供应用骨架；执行时先冻结共享契约与数据库/API，再按国家数据、生成引擎、Worker、前端视图四波并行，最后单点收口门禁。**

---

## 1. 参考项目完整盘点

### 1.1 站点结构

参考项目是纯静态站，无服务器、无数据库、无构建步骤。

| 路径 | 内容 | 是否迁移 | 说明 |
|---|---|---|---|
| `index.html` / `index.txt` | 中文首页（`index.txt` 是旧链接兼容副本） | 否 | 我们的模块在 SPA 内，不需要静态首页副本 |
| `script.js` (95 KB) | 5 语言文案 + 12 国数据 + 生成算法 + 交互 | **是（拆分重构）** | 只移植数据与算法，不移植 DOM/全局函数 |
| `style.css` (23 KB) | 站点视觉 | 否 | 用当前项目设计令牌与组件重做 |
| `en/` `hk/` `ja/` `ko/` | 5 语言静态子站 | 否 | 当前项目只有 zh-CN/en-US UI；生成数据保留本地语言显示 |
| `articles/` 及镜像 | 14 篇中文文章 × en/ja/ko/hk = 70 页 | 否 | 内容运营物料，不属于 tools app；如需要可后续单独进博客 |
| `about/contact/privacy/terms` | 静态信息页 | 否 | 由当前项目现有页面/政策覆盖 |
| `sitemap.xml` / `robots.txt` | SEO | 否 | 模块在登录后的应用内；分享页 `noindex` |
| `ad-analytics.js` / Cookie 横幅 | 广告与统计 | 否 | 不引入第三方追踪 |
| `原站遗留/update_flags.ps1`、`README.txt` | 原作者脚本 | 否 | 与运行无关 |
| `README.md` | 功能说明 | 参考 | 已提炼到本计划 |

### 1.2 支持的国家/地区与数据规模

数据来自 `script.js#L192-L477`（`countryData`）。实计数：

| 代码 | 国家/地区 | 地区数 | 城市/区数 | 街道数 | 名字数（姓/名） | 电话区号数 | 特殊说明 |
|---|---|---:|---:|---:|---:|---:|---|
| `us` | 美国 | 51（50 州 + DC） | 251 | 20 | 30 / 26 | 19 | ZIP 5 位；SSN；州缩写 |
| `ca` | 加拿大 | 8 | 40 | 10 | 20 / 20 | 10 | 邮编 `A1A 1A1`；SIN |
| `gb` | 英国 | 4（英格兰/苏格兰/威尔士/北爱） | 20 | 10 | 20 / 20 | 10 | 邮编 `SW1A 1AA` 风格；NINO |
| `au` | 澳大利亚 | 8 | 40 | 10 | 20 / 20 | 5 | 4 位邮编；TFN |
| `de` | 德国 | 8 | 36 | 10 | 20 / 20 | 10 | 5 位邮编；Steuer-ID；本地语言名 |
| `fr` | 法国 | 8 | 40 | 10 | 20 / 20 | 7 | 5 位邮编；NIR；本地语言名 |
| `cn` | 中国 | 33（含港澳台条目） | 163 | 10 | 20 / 20 | 10 | 6 位邮编；身份证地区码；省/市中文名 |
| `hk` | 中国香港 | 3（港岛/九龙/新界） | 25 | 10 | 10 / 10 | 5 | 邮编固定 `999077`；HKID；繁体显示 |
| `jp` | 日本 | 8 | 40 | 10 | 10 / 10 | 6 | 邮编 `123-4567`；My Number；日文名 |
| `sg` | 新加坡 | 5 | 25 | 10 | 10 / 10 | 2 | 6 位邮编；NRIC |
| `tr` | 土耳其 | 6 | 30 | 8 | 10 / 10 | 6 | 5 位邮编；TCKN；土耳其文名 |
| `ru` | 俄罗斯 | 10 | 37 | 8 | 10 / 10 | 10 | 6 位邮编；ИНН；俄文名 + 中文名 |
| **合计** | 12 | **152** | **747** | 8–20/国 | 10–30/国 | 2–19/国 | |

参考数据结构（`script.js#L192-L477`）：

```js
countryData[country] = {
  name, nameZh, nameHk, flagSvg,
  states: {
    [regionCode]: {
      full, zh,                 // 英文/本地名 + 中文名
      cities: string[],         // 城市/区
      citiesZh?: string[],      // 俄罗斯专用中文城市名
      zipPrefixes: string[],    // 与 cities 下标对齐
    }
  },
  streets: string[],
  firstName: string[],
  lastName: string[],
  phonePrefix: string,
  areaCodes: string[],
  zipPattern: (prefix) => string,
  countryName: string,
}
```

### 1.3 生成输出字段

| 字段 | 参考实现 | 目标实现 | 备注 |
|---|---|---|---|
| 名 / 姓 | 国家名字库随机 | 同 | `firstName` / `lastName` |
| 性别 | `Male/Female` 随机 | `male/female` + i18n 显示 | 影响称谓 |
| 生日 | 1965–2004 随机；按国家格式化 | ISO 存储 + 展示格式 | 中国身份证需与生日一致 |
| 电话 | 国家区号 + 区号 + 随机段 | 按国家规则 | 见 §2.6 |
| 邮箱 | 名字/随机 + 常见邮箱域 | 同，另加 `tempEmail` | 测试数据 |
| 街道 + 门牌 | 街道库 + 1–999 | 同 | 不同国家排列顺序不同 |
| 城市 / 州省 / 州省代码 | 数据 + 随机 | 同 | 支持本地语言/界面语言 |
| 邮编 | `zipPattern` | 规则化 `PostalRule` | 与城市前缀对齐 |
| 完整地址 | 各国模板拼接 | `formatFullAddress` | 支持换行 |
| 证件号 | SSN/SIN/NINO/TFN/Steuer-ID/NIR/CNID/HKID/MyNumber/NRIC/TCKN/ИНН | 同 | 校验位算法保留 |
| 护照号 | 12 国不同格式 | 同 | 见 `script.js#L519-L538` |
| 信用卡 | Visa/Mastercard/Amex/JCB/Discover + Luhn + 有效期 + CVV | 同 | 仅测试，强提示 |
| 扩展资料 | 无 | 新增（参考 meiguodizhi） | 见 §1.6 与 §2.6.6 |

### 1.4 参考项目交互功能

| 功能 | 参考实现 | 目标实现 | 差距/改进 |
|---|---|---|---|
| 国家选择 | 自绘 `div` 下拉，点击全局关闭 | 项目 `SelectMenu`（可搜索、键盘、ARIA） | 替换裸 DOM |
| 地区选择 | 原生 `<select>` | 项目 `SelectMenu`（可搜索） | 替换原生控件 |
| 生成 | 同步 `onclick` | React 事件 + 引擎 | 增加 loading/错误态 |
| 字段复制 | `copyField` + 表情图标 | `CopyButton` + Toast | 统一交互 |
| 复制全部 | 拼接文本 | 同，可选纯文本/JSON | 增强 |
| 保存 | `localStorage` 数组 | D1 收藏记录 | 跨设备、可搜索、可置顶 |
| 已保存列表 | 卡片 + 删除/复制 | 收藏视图 + 置顶/搜索/筛选/详情/分享 | 全面增强 |
| 导出 | 仅已保存 CSV，浏览器 Blob | 批量 CSV/JSON/TXT 写 R2；收藏导出客户端 | 满足 R2 要求 |
| 语言切换 | 跳转静态子站 | 项目 i18n（zh/en） | 不迁移子站 |
| 本地语言显示 | `NATIVE` 表 + `toHk` 字典 | 数据 `native` + `chinese-conv/phrase` 的 `tify` | 复用现有依赖 |
| FAQ 折叠 | `toggleFaq` | 不迁移 | 应用内不需要营销 FAQ |
| Toast | 自绘 `#toast` | `useUi.toast` | 统一 |
| 清空确认 | 原生 `confirm()` | 项目 `confirm()` | 符合铁律 11 |

### 1.5 参考项目多语言与本地语言显示

- UI 文案：`script.js#L1-L168` 的 `i18n` 对象，含 zh / hk / en / ja / ko。
- 页面：根目录 + `en/` `hk/` `ja/` `ko/`，每套含 `index/about/contact/privacy/terms`。
- 生成结果按“界面语言 + 国家本地语言”混合显示（`script.js#L694-L701`）：
  - 中文界面：显示中文州/省/城市；
  - 非中文界面：日本/土耳其/新加坡/俄罗斯使用 `NATIVE` 本地名；德国/法国实际仍多用英文名（README 与实现不完全一致）；
  - 香港：使用 `toHk` 字典做简繁转换。
- 目标方案：把“本地名”做成数据字段，把“界面语言”交给项目 i18n；香港繁简用 `chinese-conv/phrase` 的 `tify`，不再移植 10 KB 的 `hkDict/hkMap`。

### 1.6 参考 `https://www.meiguodizhi.com/` 的功能完整度对照

| 资料组 | meiguodizhi 字段 | 参考项目 | 目标 |
|---|---|---|---|
| 基本资料 | 全名、性别、生日、Title、头发颜色 | 部分（无 Title/头发颜色） | **补齐** |
| 地址 | 街道、街道中文、区县、城市、州、州全称、邮编 | 有（无区县/街道中文） | 补齐区县可选；街道本地语言 |
| 联系方式 | 电话、传真、临时邮箱 | 电话/邮箱（无传真/临时邮箱） | **补齐** |
| 就业 | 职业、公司名、公司规模、就业状态、月薪 | 无 | **补齐** |
| 金融测试 | 信用卡类型/卡号/CVV2/过期时间、SSN | 有 | 保留 + 警告 |
| 在线资料 | 用户名、密码、个人主页、安全问题/答案 | 无 | **补齐** |
| 身体资料 | 身高、体重、血型 | 无 | **补齐** |
| 设备资料 | 操作系统、GUID、浏览器 User-Agent | 无 | **补齐** |
| 教育 | 教育背景 | 无 | **补齐** |
| 真实临时邮箱 | 跳转真实收件服务 | 无 | **不迁移**（外部服务、隐私、依赖） |

> meiguodizhi 页面还包含“身份证图片/地址证明”等衍生能力；参考项目没有对应数据与资源，本次不凭空生成图片，仅生成结构化测试字段。

### 1.7 参考项目问题清单（目标必须修复）

1. 原生 `<select>`、自绘 `div` 下拉无键盘/ARIA；全局 `onclick`、`window.currentAddress`。
2. `innerHTML` 拼接结果与已保存卡片；虽有 `escapeHtml`，但模式本身高风险。
3. 原生 `confirm()` 清空；无 Modal/焦点管理。
4. 已保存数据只在 `localStorage`：无法跨设备、无法搜索/筛选/置顶/分享、配额满会静默失败。
5. 无加载/失败/空三态；生成是同步的，但导出/保存失败只弹 Toast。
6. 只有“生成/重新生成”，没有字段选择、种子复现、批量数量、JSON/TXT 导出。
7. 本地语言显示规则不一致（README 说德/法本地语言，实现多为英文）。
8. 敏感测试数据（SSN/信用卡）与普通地址混排，无强提示。
9. 移动端布局基础；无暗色主题适配。
10. 数据与 DOM 逻辑耦合在单文件，无法测试、无法复用。

---

## 2. 目标设计与契约

### 2.1 模块标识与导航

| 项 | 值 |
|---|---|
| `ToolsSubmodule` | `'address'` |
| 路由 | `/tools/address` |
| 模块名称 key | `tools.address.module_name` = 地址生成器 / Address Generator |
| 视图 | `generator` / `favorites` / `history` / `batch` / `settings` |
| 深链 | `/tools/address?view=<view>` |
| 公共分享页 | `/tools/address/s/:token`（无需登录，`noindex`） |
| 侧边栏图标 | `MapPin`（lucide-react） |
| 视图图标 | `Globe` / `Star` / `History` / `Layers` / `Settings` |

`/tools/*` 已在 `wrangler.toml` 的 `run_worker_first` 中，因此分享页不需要改 Cloudflare 路由配置；Worker 路由必须注册在 `app.all('*')` 兜底之前。

### 2.2 复用清单（禁止重复造轮子）

| 需求 | 复用的现有能力 | 位置 |
|---|---|---|
| 登录态/用户 id | `requireAuth`、`c.get('user')` / `c.get('userId')` | `src/worker/middleware/auth.ts`、`src/worker/routes/tools-qrcode.ts#L86-L93` |
| API 错误 | `ApiError`、`errorResponse` | `src/worker/lib/errors.ts` |
| 限流 | `createMinuteBudget` | `src/worker/lib/rate-limit.ts` |
| D1 | `c.env.DB`，schema 初始化在 `initializeDatabase` | `src/worker/db/schema.ts` |
| R2 | `c.env.FILES` | `src/worker/tools/qrcode/r2.ts` 的写法 |
| 请求校验 | `zod` | `src/shared/tools/qrcode/schemas.ts` |
| 客户端 API 封装 | `fetch` + `X-Inkstone-Client: 1` + `credentials: same-origin` | `src/client/features/tools/qrcode/api.ts` |
| 模块注册/侧栏 | `ToolsApp`、`ToolsSidebar`、`tools/store.ts` | 见 §2.3 与 §4.5 |
| 按钮/输入/开关/分段 | `Button`、`IconButton`、`Badge`、`Input`、`Textarea`、`Switch`、`Segmented`、`Field`、`SettingRow` | `src/client/components/primitives.tsx`、`form.tsx` |
| 下拉选择 | `SelectMenu`（自绘、可搜索、键盘） | `src/client/components/select-menu.tsx` |
| 弹窗/确认/提示 | `Modal`、`confirm()`、`Tooltip`、`Menu` | `src/client/components/overlay.tsx` |
| 复制 | `CopyButton`、`copyText` | `src/client/components/copy-button.tsx`、`src/client/lib/clipboard.ts` |
| 空态/加载 | `Empty`、`LoadingBlock` | `src/client/components/feedback.tsx` |
| Toast | `useUi.getState().toast()` | `src/client/store/ui.ts` |
| 响应式 | `useMediaQuery` / `useBreakpoint` | `src/client/lib/hooks.ts` |
| 样式 | Tailwind + CSS 变量设计令牌 | `src/client/styles/tokens.css` |
| 简繁转换 | `tify` from `chinese-conv/phrase`（已有依赖） | `node_modules/chinese-conv/dist/phrase.d.ts` |
| 国家旗帜/名称 | 提取后的 `countryFlag` / `countryName` | 新 `src/shared/country.ts`（见 §4.5.7） |

### 2.3 目录与文件地图

> 所有路径相对 `e:\projects\cloudflare\inkstone`。**加粗为核心新文件**；其余为需要修改的现有文件。

#### 共享层（客户端与 Worker 共用）

```
src/shared/tools/address/
├── types.ts                     # 全部共享类型（§2.4）
├── constants.ts                 # 国家码、字段定义、默认值、限制常量
├── fields.ts                    # AddressFieldDefinition、默认字段集、导出列
├── schemas.ts                   # zod 请求/响应校验
├── data/
│   ├── index.ts                 # ADDRESS_COUNTRIES、getCountryData、isAddressCountry
│   ├── types.ts                 # CountryData / RegionData / CityData / LocalizedText
│   ├── us.ts                    # 美国 51 地区 / 251 城市
│   ├── ca.ts                    # 加拿大 8 / 40
│   ├── gb.ts                    # 英国 4 / 20
│   ├── au.ts                    # 澳大利亚 8 / 40
│   ├── de.ts                    # 德国 8 / 36
│   ├── fr.ts                    # 法国 8 / 40
│   ├── cn.ts                    # 中国 33 / 163
│   ├── hk.ts                    # 中国香港 3 / 25
│   ├── jp.ts                    # 日本 8 / 40
│   ├── sg.ts                    # 新加坡 5 / 25
│   ├── tr.ts                    # 土耳其 6 / 30
│   ├── ru.ts                    # 俄罗斯 10 / 37
│   └── data.test.ts             # 数据完整性测试
├── engine/
│   ├── index.ts                 # 对外公开入口
│   ├── random.ts                # createRng / randomSeed（确定性 PRNG）
│   ├── generate.ts              # generateAddress 编排
│   ├── format.ts                # 国家名/地区名/城市名/完整地址格式化
│   ├── identity.ts              # 证件号 + 护照号
│   ├── payment-card.ts          # Luhn 测试信用卡
│   ├── phone.ts                 # 各国电话/传真格式
│   ├── postal.ts                # 各国邮编规则
│   ├── email.ts                 # 邮箱/临时邮箱
│   ├── profile.ts               # 扩展身份档案生成
│   ├── profile-data.ts          # 职业/公司/学历/血型/UA 等词库
│   ├── export.ts                # CSV/JSON/TXT 序列化
│   └── engine.test.ts           # 引擎单测
└── (无其他共享文件)
```

#### 客户端

```
src/client/features/tools/address/
├── AddressApp.tsx               # 模块入口；按 activeAddressView 渲染
├── api.ts                       # /api/tools/address 客户端
├── store.ts                     # 当前生成结果、选项、字段选择、settings 缓存
├── components/
│   ├── CountrySelect.tsx        # SelectMenu + 旗帜 + 国家名
│   ├── RegionSelect.tsx         # SelectMenu + “随机（所有地区）”
│   ├── FieldRow.tsx             # 标签/值/CopyButton
│   ├── ResultCard.tsx           # 分组结果卡 + 操作区
│   ├── RecordCard.tsx           # 收藏记录卡
│   ├── FieldGroupPicker.tsx     # 字段组多选/全选/恢复默认
│   ├── ShareDialog.tsx          # 创建/复制/撤销分享
│   ├── AddressDetailModal.tsx   # 收藏详情
│   └── ExportFormatSelect.tsx   # CSV/JSON/TXT
├── views/
│   ├── GeneratorView.tsx        # 生成器
│   ├── FavoritesView.tsx        # 收藏夹
│   ├── HistoryView.tsx          # 历史记录
│   ├── BatchView.tsx            # 批量生成/导出
│   └── SettingsView.tsx         # 设置
└── address.test.tsx             # 关键交互/路由测试（可选，按现有测试习惯）
```

#### Worker

```
src/worker/tools/address/
├── schema.ts                    # DDL + REQUIRED_TABLES/INDEXES/COLUMNS
├── store.ts                     # AddressStore：records/history/settings 数据访问
├── shares.ts                    # 分享创建/查询/撤销 + 快照裁剪
├── export-service.ts            # 批量生成 + 写 R2 + 导出记录
└── r2.ts                        # R2 key/content-type/读写/删除

src/worker/routes/
├── tools-address.ts             # 鉴权 API：records/history/settings/share
├── tools-address-exports.ts     # 鉴权 API：exports
└── tools-address-public.ts      # 公开分享页 /tools/address/s/:token
```

#### 需要修改的现有文件（串行主线）

| 文件 | 改动 |
|---|---|
| `src/client/features/tools/ToolsApp.tsx` | 懒加载 `AddressApp`；移动端标题分支；渲染分支 |
| `src/client/features/tools/store.ts` | `ToolsSubmodule` 加 `'address'`；`AddressNavView` 状态/持久化；`addressViewFromSearch`；`addressPathForView` |
| `src/client/features/tools/ToolsSidebar.tsx` | 新增地址模块可折叠块 + 折叠态图标 + 导航处理 |
| `src/client/features/tools/routes.test.ts` | 增加 address 路径/视图解析断言 |
| `src/shared/locales/zh-CN-tools.ts` | 新增 `tools.address.*` 文案 |
| `src/shared/locales/en-US-tools.ts` | 新增 `tools.address.*` 文案（MessageKey 源） |
| `src/worker/app.ts` | 挂载 `/api/tools/address` 两个路由 + `/tools/address/s` 公开页 |
| `src/worker/db/schema.ts` | 导入/展开 `TOOLS_ADDRESS_SCHEMA_STATEMENTS`；登记 REQUIRED_* |
| `src/shared/country.ts` | **新增**：从 shortlinks 提取 `countryFlag`/`countryName` |
| `src/shared/tools/shortlinks/country.ts` | **删除**（逻辑迁到 `src/shared/country.ts`） |
| `src/client/features/tools/shortlinks/{DashboardView,BundlesView,LinkDetailView,modals/BreakdownModal}.tsx` | 更新 import 路径（4–5 处） |
| `src/client/features/share/dashboard/breakdown-cards.tsx` | 如仍从旧路径导入则更新（先 grep 确认） |

### 2.4 共享类型（冻结契约）

> 以下类型在 `src/shared/tools/address/types.ts` 中实现。**任务 T01 完成后不得由其他任务随意改动**；确需改动由串行主线任务处理并全量 typecheck。

```ts
export type AddressCountryCode =
  | 'us' | 'ca' | 'gb' | 'au' | 'de' | 'fr'
  | 'cn' | 'hk' | 'jp' | 'sg' | 'tr' | 'ru'

export type AddressDisplayMode = 'ui' | 'native'

export type AddressNavView =
  | 'generator' | 'favorites' | 'history' | 'batch' | 'settings'

export type AddressFieldGroup =
  | 'basic' | 'address' | 'contact' | 'identity' | 'payment'
  | 'work' | 'online' | 'physical' | 'device' | 'education'

export type AddressFieldKey =
  | 'firstName' | 'lastName' | 'gender' | 'birthday' | 'title' | 'hairColor'
  | 'street' | 'city' | 'state' | 'stateCode' | 'zip' | 'country' | 'fullAddress'
  | 'phone' | 'email' | 'fax' | 'tempEmail'
  | 'idLabel' | 'idNumber' | 'passportNumber'
  | 'cardBrand' | 'cardNumber' | 'cardExpiry' | 'cardCvv'
  | 'occupation' | 'companyName' | 'companySize' | 'employmentStatus' | 'monthlySalary'
  | 'username' | 'password' | 'personalHomepage' | 'securityQuestion' | 'securityAnswer'
  | 'height' | 'weight' | 'bloodType'
  | 'os' | 'guid' | 'userAgent'
  | 'educationLevel'

/** 一次生成的全部字段；字段选择只影响展示/导出，不影响生成。 */
export interface GeneratedAddress {
  country: AddressCountryCode
  countryName: string
  regionCode: string
  regionName: string
  /** Display aliases kept so field keys and exports speak the same vocabulary as the UI. */
  state: string
  stateCode: string
  city: string
  street: string
  zip: string
  fullAddress: string

  firstName: string
  lastName: string
  gender: 'male' | 'female'
  birthday: string        // ISO 8601 date, e.g. 1991-04-23
  title: string
  hairColor: string

  phone: string
  email: string
  fax: string
  tempEmail: string

  idLabel: string         // SSN / SIN / NINO / ...
  idNumber: string
  passportNumber: string

  cardBrand: string
  cardNumber: string      // 可能是空格分隔的测试卡号
  cardExpiry: string      // MM/YY
  cardCvv: string

  occupation: string
  companyName: string
  companySize: string
  employmentStatus: string
  monthlySalary: string

  username: string
  password: string
  personalHomepage: string
  securityQuestion: string
  securityAnswer: string

  height: string
  weight: string
  bloodType: string

  os: string
  guid: string
  userAgent: string

  educationLevel: string

  /** 生成种子；同一个 seed + 同样的 country/region/displayMode 结果可复现。 */
  seed: string
  generatedAt: number
}

export interface AddressRecord {
  id: string
  label: string
  note: string
  isPinned: boolean
  country: AddressCountryCode
  regionCode: string
  displayMode: AddressDisplayMode
  data: GeneratedAddress
  createdAt: number
  updatedAt: number
}

export interface AddressHistoryEntry {
  id: string
  country: AddressCountryCode
  regionCode: string
  displayMode: AddressDisplayMode
  data: GeneratedAddress
  createdAt: number
}

export interface AddressShare {
  token: string
  recordId: string
  expiresAt: number
  revokedAt: number
  createdAt: number
}

/** 公开分享快照：剔除证件号/信用卡/密码/安全问题/设备标识等敏感测试字段。 */
export type AddressShareSnapshot = Omit<
  GeneratedAddress,
  'idLabel' | 'idNumber' | 'cardNumber' | 'cardCvv' | 'password' | 'securityAnswer' | 'guid' | 'userAgent'
>

export type AddressExportFormat = 'csv' | 'json' | 'txt'

export interface AddressExportJob {
  id: string
  country: AddressCountryCode
  regionCode: string
  format: AddressExportFormat
  count: number
  fieldKeys: AddressFieldKey[]
  fileSize: number
  createdAt: number
  downloadUrl: string
}

export interface AddressSettings {
  defaultCountry: AddressCountryCode
  defaultRegion: string
  displayMode: AddressDisplayMode
  fieldKeys: AddressFieldKey[]
  autoSaveHistory: boolean
  historyRetentionDays: number
  shareExpiryDays: number
  defaultExportFormat: AddressExportFormat
  updatedAt: number
}

export interface AddressGenerationOptions {
  country: AddressCountryCode
  regionCode?: string | null
  displayMode: AddressDisplayMode
  seed?: string
  locale: 'zh-CN' | 'en-US'
}

export interface AddressBatchOptions extends AddressGenerationOptions {
  count: number
  fieldKeys: AddressFieldKey[]
  format: AddressExportFormat
}
```

### 2.5 国家数据模型（数据与算法分离）

```ts
// src/shared/tools/address/data/types.ts
export interface LocalizedText {
  /** 英文/通用名；俄罗斯等可放本地拉丁转写或原生名（见数据文件注释）。 */
  en: string
  /** 简体中文名。 */
  zhCN: string
  /** 国家本地语言名；缺省时回退 en。香港用 zhCN + tify 生成繁体。 */
  native?: string
}

export interface CityData {
  names: LocalizedText
  /** 与参考项目 cities[i] 对齐的邮编前缀；无前缀时省略。 */
  postalPrefix?: string
}

export interface RegionData {
  code: string
  names: LocalizedText
  cities: readonly CityData[]
  /** 兼容参考项目的 zipPrefixes；已拆分到 city.postalPrefix 时不再使用。 */
  postalPrefixes?: readonly string[]
}

export type PostalRuleId =
  | 'us-zip5' | 'ca-postal' | 'gb-postal' | 'au-postal4' | 'de-postal5'
  | 'fr-postal5' | 'cn-postal6' | 'hk-fixed' | 'jp-postal' | 'sg-postal6'
  | 'tr-postal5' | 'ru-postal6'

export type PhoneRuleId =
  | 'us' | 'ca' | 'gb' | 'au' | 'de' | 'fr' | 'cn' | 'hk' | 'jp' | 'sg' | 'tr' | 'ru'

export type IdentityRuleId =
  | 'ssn' | 'sin' | 'nino' | 'tfn' | 'steuer' | 'nir' | 'cnid'
  | 'hkid' | 'mynumber' | 'nric' | 'tckn' | 'inn'

export type PassportRuleId =
  | 'us' | 'ca' | 'gb' | 'au' | 'de' | 'fr' | 'cn' | 'hk' | 'jp' | 'sg' | 'tr' | 'ru'

export type AddressFormatId =
  | 'us' | 'ca' | 'gb' | 'au' | 'de' | 'fr' | 'cn' | 'hk' | 'jp' | 'sg' | 'tr' | 'ru'

export interface CountryData {
  code: AddressCountryCode
  names: LocalizedText
  /** ISO 3166-1 alpha-2；用于 countryFlag/Intl.DisplayNames。 */
  iso2: string
  postalRule: PostalRuleId
  phoneRule: PhoneRuleId
  identityRule: IdentityRuleId
  passportRule: PassportRuleId
  addressFormat: AddressFormatId
  streets: readonly string[]
  firstNames: readonly string[]
  lastNames: readonly string[]
  phoneAreaCodes: readonly string[]
  regions: Readonly<Record<string, RegionData>>
}
```

**数据移植规则（强制）**：

1. 每个国家一个文件，导出 `US_COUNTRY` 等 `CountryData`，用 `satisfies CountryData` 约束。
2. `cities[i]` 与参考 `zipPrefixes[i]` 合并为 `{ names, postalPrefix }`；不要保留平行数组。
3. 不把 `zipPattern`、证件号生成函数放进数据文件；只保留规则 id，逻辑归 `engine/`。
4. 中文名来自参考 `zh`；香港不需要逐字存繁体，运行时 `tify(zhCN)`。
5. 俄罗斯的 `citiesZh` 映射到 `names.zhCN`，`names.en` 用参考 `full`/城市英文转写；`names.native` 用俄文。
6. 日本/土耳其的 `NATIVE` 表合并进对应国家的 `names.native`，不再单独维护映射表。
7. 德国/法国的 `names.native` 使用德语/法语原名（如 Bayern / München / Île-de-France），`names.en` 用英文名；这是对参考项目 README 承诺的修正。
8. 数据文件只放静态数组/对象，禁止副作用、禁止 `Math.random()`。
9. 每个国家文件顶部注释来源：`E:\projects\地址生成器站点\script.js#L...`。
10. 数据必须完整，不得只移植示例；`data.test.ts` 会校验 152 地区 / 747 城市的精确数量与每地区城市非空。

### 2.6 生成引擎设计

#### 2.6.1 随机与种子

```ts
export interface Rng {
  next(): number                  // [0, 1)
  int(min: number, max: number): number  // inclusive
  pick<T>(items: readonly T[]): T
}

export function createRng(seed: string): Rng
export function randomSeed(): string  // 例：`addr_${Date.now().toString(36)}_${random}`
```

- 使用 xmur3 + mulberry32（约 15 行，无依赖）；不要用 `Math.random()` 直接散布在引擎里。
- `generateAddress` 未传 seed 时内部生成一个并写入结果；批量导出用显式 seed 派生，保证文件可复现。
- 同一 seed + 同 country/region/displayMode + 同一数据版本 → 同一结果。数据版本变化不保证，文档注明。

#### 2.6.2 生成流水线

```
resolveCountry(country)
  → resolveRegion(regionCode | random)
  → pickCity(region) + postalPrefix
  → pickStreet + houseNumber
  → names/gender/birthday/title/hairColor
  → phone/email/fax/tempEmail
  → idLabel/idNumber/passportNumber
  → paymentCard
  → extendedProfile
  → resolveLocalizedNames(displayMode, locale)
  → formatFullAddress(country)
  → GeneratedAddress { seed, generatedAt }
```

关键规则：

- 地区、城市、门牌、姓名、生日、电话、邮箱、证件、卡片、扩展资料全部从同一个 `Rng` 取值，保证确定性。
- 中国身份证必须使用本次生日的年/月/日，并按所选省份映射地区码（参考 `genCNID`）。
- 信用卡必须通过 Luhn；Amex 为 15 位 4 位 CVV，其余 16 位 3 位 CVV；有效期未来 1–5 年。
- 生日范围 1965-01-01 至 2004-12-28（参考实现），避免未成年/过于极端。
- 邮箱：常规邮箱使用名字 + 数字 + 常见域名；临时邮箱使用 `@example.com`（保留域名，避免误发真实邮箱）。
- 所有字符串长度设上限（姓名 80、地址 300、公司 120、UA 200 等），在 zod 中限制。

#### 2.6.3 地址格式

按国家模板（参考 `script.js#L702-L712`，修正澳大利亚/加拿大细节）：

| 国家 | 模板 |
|---|---|
| US / CA / AU | `{street}\n{city}, {stateCode} {zip}\n{country}` |
| GB | `{street}\n{city}\n{zip}\n{country}` |
| DE / FR | `{street}\n{zip} {city}\n{country}` |
| CN | `{city}{street}\n{state} {zip}\n{country}` |
| HK | `香港{city}{street}\n{country}` |
| JP | `〒{zip}\n{state}{city}{street}` |
| SG | `{street}\nSingapore {zip}\nSingapore` |
| TR | `{street}\n{zip} {city} / {state}\n{country}` |
| RU | `{zip}, {city}, {street}\n{state}\n{country}` |

- `fullAddress` 保留 `\n`；UI 用 `whitespace-pre-line` 展示；复制时原样复制。
- 街道门牌顺序：US/CA/GB/AU/DE/FR 为 `houseNo street`；CN/HK 为 `street + houseNo + 号`；JP 为 `street + houseNo + 丁目`；TR 为 `street + No:houseNo`；RU 为 `street + , д. houseNo`。

#### 2.6.4 本地语言/界面语言解析

```ts
resolveText(text: LocalizedText, mode: AddressDisplayMode, locale: 'zh-CN'|'en-US'): string
```

- `mode='ui'`：`zh-CN` → `zhCN`；`en-US` → `en`。
- `mode='native'`：`native ?? en`；香港 → `tify(zhCN)`；中国 → `zhCN`。
- 国家名：`ui` 模式用 `Intl.DisplayNames([locale], { type: 'region' })` 对 `iso2` 取名；`native` 模式用 `names.native ?? names.en`。
- 街道名保持数据中的本地写法（参考行为）；中文界面下 CN/HK 街道本来就是中文。
- 姓氏/名字：参考数据是各国常见名；中文界面下 CN/HK 使用中文名，其他国家的姓名保持原文（不在 UI 层音译）。

#### 2.6.5 证件号、护照、信用卡

从参考 `script.js#L488-L568` 移植，全部改为使用 `Rng`：

| 规则 | 算法要点 | 测试 |
|---|---|---|
| `ssn` | 区号 1–899 排除 666；组 01–99；序 0001–9999 | 正则 + 区号约束 |
| `sin` | 8 位基数 + Luhn 校验位 | Luhn |
| `nino` | 允许字母表 + 6 数字 + A–D 后缀 | 正则 |
| `tfn` | 9 位数字 | 长度 |
| `steuer` | 11 位数字 | 长度 |
| `nir` | 13 位 + 2 位校验（97 - mod 97） | 校验 |
| `cnid` | 6 位地区码 + 生日 + 3 位顺序 + 加权校验 | 校验位 + 生日一致 |
| `hkid` | 2 字母 + 6 数字 + 校验位（11 进制） | 校验位 |
| `mynumber` | 12 位数字 | 长度 |
| `nric` | S + 7 数字 + 校验字母 | 校验 |
| `tckn` | 10 位 + 2 位校验 | 校验 |
| `inn` | 10 位 + 2 位校验 | 校验 |
| 护照 | 12 国格式（`script.js#L519-L538`） | 每国正则 |
| 信用卡 | Visa/Mastercard/Amex/JCB/Discover，Luhn | Luhn + 品牌前缀 |

> 所有测试号码仅用于表单/系统联调；UI 的「测试数据」分组显示强提示，分享页剔除这些字段。

#### 2.6.6 扩展身份档案（对齐 meiguodizhi）

新增 `profile-data.ts` 词库，全部由 `Rng` 选择：

| 字段 | 生成规则 |
|---|---|
| `title` | Mr./Mrs./Ms./Dr.（按性别 + 随机） |
| `hairColor` | Black/Brown/Blonde/Red/Gray |
| `fax` | 同国家电话规则，独立随机 |
| `tempEmail` | `user####@example.com` |
| `occupation` | 20–30 个职业（Runner、Cashier、Teacher、Designer 等） |
| `companyName` | 20–30 个虚构公司名 |
| `companySize` | `1-10 / 11-50 / 51-200 / 201-500 / 501-1000 / 1000+ employees` |
| `employmentStatus` | Employed / Self-employed / Retired / Student / Unemployed |
| `monthlySalary` | 按国家货币符号 + 区间，如 `$3,200 — $6,400` |
| `username` | 名字/单词 + 数字 |
| `password` | 12–16 位混合大小写/数字/符号（用 Rng 生成，非真实密码） |
| `personalHomepage` | `https://www.<word>.example.com` |
| `securityQuestion` | 5–8 个常见问题 |
| `securityAnswer` | 1–3 个单词 |
| `height` / `weight` | 美/英制（ft/in、lbs）+ 公制（cm/kg）双格式字符串 |
| `bloodType` | A+ / A- / B+ / B- / AB+ / AB- / O+ / O- |
| `os` | Windows 11 / macOS 15 / Ubuntu 24.04 / Android 15 / iOS 18 |
| `guid` | 由 Rng 生成 8-4-4-4-12 hex（保证 seed 可复现） |
| `userAgent` | 从 5–8 条主流 UA 中选 |
| `educationLevel` | High School / Bachelor's / Master's / Doctorate 等 |

### 2.7 数据库设计

> 所有表使用 `tools_address_` 前缀；主键均包含 `user_id`，天然按用户隔离。新表加入 `SCHEMA_STATEMENTS`（幂等 `CREATE TABLE IF NOT EXISTS`），不新增编号 migration。
>
> 命名说明：用户要求前缀为 `tools_address_xxx`；为与现有 `tools_qrcode_t_records`、`tools_id_photo_t_*` 的表名约定保持一致，本计划采用 `tools_address_t_records` 等（`tools_address_` 前缀 + `t_` 实体标记）。若评审要求严格去掉 `_t_`，只需在 `schema.ts`/`store.ts` 全局替换表名，不影响其他设计；默认按项目现有约定执行。

```sql
-- 收藏记录（收藏夹 = 保存的记录；置顶 = is_pinned）
CREATE TABLE IF NOT EXISTS tools_address_t_records (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL,
  region_code TEXT NOT NULL DEFAULT '',
  display_mode TEXT NOT NULL DEFAULT 'ui',
  data_json TEXT NOT NULL,
  search_text TEXT NOT NULL DEFAULT '',
  is_pinned INTEGER NOT NULL DEFAULT 0,
  pinned_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_tools_address_t_records_user
  ON tools_address_t_records(user_id, is_pinned DESC, pinned_at DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tools_address_t_records_country
  ON tools_address_t_records(user_id, country, created_at DESC);

-- 自动历史（可关闭；按条数 + 天数裁剪）
CREATE TABLE IF NOT EXISTS tools_address_t_history (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  country TEXT NOT NULL,
  region_code TEXT NOT NULL DEFAULT '',
  display_mode TEXT NOT NULL DEFAULT 'ui',
  data_json TEXT NOT NULL,
  search_text TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_tools_address_t_history_user
  ON tools_address_t_history(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tools_address_t_history_country
  ON tools_address_t_history(user_id, country, created_at DESC);

-- 分享快照（公开页只读；可过期/撤销）
CREATE TABLE IF NOT EXISTS tools_address_t_shares (
  user_id TEXT NOT NULL,
  token TEXT NOT NULL,
  record_id TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, token)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_tools_address_t_shares_token
  ON tools_address_t_shares(token);
CREATE INDEX IF NOT EXISTS idx_tools_address_t_shares_record
  ON tools_address_t_shares(user_id, record_id, created_at DESC);

-- 批量导出文件（R2）
CREATE TABLE IF NOT EXISTS tools_address_t_exports (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  country TEXT NOT NULL,
  region_code TEXT NOT NULL DEFAULT '',
  format TEXT NOT NULL,
  count INTEGER NOT NULL,
  field_keys_json TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  file_size INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_tools_address_t_exports_user
  ON tools_address_t_exports(user_id, created_at DESC);

-- 每用户设置
CREATE TABLE IF NOT EXISTS tools_address_t_settings (
  user_id TEXT NOT NULL,
  default_country TEXT NOT NULL DEFAULT 'us',
  default_region TEXT NOT NULL DEFAULT '',
  display_mode TEXT NOT NULL DEFAULT 'ui',
  field_keys_json TEXT NOT NULL DEFAULT '[]',
  auto_save_history INTEGER NOT NULL DEFAULT 1,
  history_retention_days INTEGER NOT NULL DEFAULT 30,
  share_expiry_days INTEGER NOT NULL DEFAULT 7,
  default_export_format TEXT NOT NULL DEFAULT 'csv',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id)
);
```

约束与清理：

- `records`：每用户最多 500 条；写入时若超出，删除最旧且未置顶的记录（R2 无关联）。
- `history`：每用户最多 500 条；按 `history_retention_days` 与条数上限在插入时裁剪。
- `exports`：每用户最多 30 个文件；新建时删除最旧记录及 R2 对象（R2 删除失败仅记录 warning，不阻塞新导出；代码旁注释原因）。
- `shares`：每条记录最多 10 个活跃分享；删除记录时一并删除其分享。
- 所有时间戳为 `Date.now()` 毫秒。
- `search_text`：小写拼接 `label + firstName + lastName + email + phone + city + state + zip + countryName`，用于 LIKE；查询串做 `%`/`_` 转义，长度 ≤ 100。

`src/worker/tools/address/schema.ts` 除 DDL 外必须导出：

```ts
export const TOOLS_ADDRESS_SCHEMA_STATEMENTS: readonly string[]
export const TOOLS_ADDRESS_REQUIRED_TABLES: readonly string[]   // 5 张表
export const TOOLS_ADDRESS_REQUIRED_INDEXES: readonly string[]  // 7 个索引
export const TOOLS_ADDRESS_REQUIRED_COLUMNS: Readonly<Record<string, readonly string[]>>
```

### 2.8 R2 设计

| 用途 | Key | Content-Type | 说明 |
|---|---|---|---|
| CSV 导出 | `tools/address/csv/{userId}/{exportId}.csv` | `text/csv; charset=utf-8` | 带 UTF-8 BOM，Excel 友好 |
| JSON 导出 | `tools/address/json/{userId}/{exportId}.json` | `application/json; charset=utf-8` | `{ meta, addresses }` |
| TXT 导出 | `tools/address/txt/{userId}/{exportId}.txt` | `text/plain; charset=utf-8` | 每条地址一块，空行分隔 |

规则：

- `userId` 来自会话，不接受客户端提供；`exportId` 服务端 `crypto.randomUUID()`。
- 下载走鉴权 API，校验 `exports.user_id = 当前用户` 且 `r2_key` 匹配；响应头 `Cache-Control: private, no-store`、`X-Content-Type-Options: nosniff`、`Content-Disposition: attachment`。
- R2 对象不公开读；不设置 `public` 缓存。
- 删除导出时先删 R2 再删 D1；R2 返回 404 视为已删除；其他错误抛 503，保留 D1 行以便重试。
- 不做定时清理；用“每用户 30 个上限 + 手动删除”控制容量。理由：避免改中央 cron，符合 KISS。

### 2.9 API 契约

第 1–20 条统一前缀 `/api/tools/address`，全部鉴权（`requireAuth`）；第 21 条为公开分享页。API 响应 `{ ok: true, data }`；错误走 `ApiError` → `{ error: { code, message } }`。客户端 `api.ts` 解析 `error.message`。

| # | Method | Path | 用途 | 请求 | 响应 | 限制 |
|---:|---|---|---|---|---|---|
| 1 | GET | `/records` | 收藏列表 | `query? country? pinned? limit? offset?` | `{ items, total }` | read 120/min |
| 2 | GET | `/records/:id` | 收藏详情 | — | `AddressRecord` | — |
| 3 | POST | `/records` | 保存收藏 | `{ label?, note?, displayMode, data }` | `AddressRecord` (201) | write 60/min；data ≤ 64 KB |
| 4 | PATCH | `/records/:id` | 置顶/改名/备注 | `{ label?, note?, isPinned? }` | `AddressRecord` | — |
| 5 | DELETE | `/records/:id` | 删除收藏 | — | `{ ok: true }` | 同时删除分享 |
| 6 | POST | `/records/:id/share` | 创建分享 | `{ expiresInDays: 1|7|30 }` | `{ token, url, expiresAt }` | 每记录 ≤ 10 活跃 |
| 7 | GET | `/shares` | 分享列表 | `recordId?` | `AddressShare[]` | — |
| 8 | DELETE | `/shares/:token` | 撤销分享 | — | `{ ok: true }` | 幂等 |
| 9 | GET | `/history` | 历史列表 | `query? country? limit? offset?` | `{ items, total }` | read 120/min |
| 10 | POST | `/history` | 追加历史 | `{ items: GeneratedAddress[] }` | `{ inserted: number }` | 每次 ≤ 20 条；write 60/min |
| 11 | DELETE | `/history` | 清空历史 | — | `{ ok: true }` | — |
| 12 | DELETE | `/history/:id` | 删除单条 | — | `{ ok: true }` | — |
| 13 | POST | `/exports` | 批量生成并写 R2 | `{ country, regionCode?, displayMode, count, format, fieldKeys, seed? }` | `AddressExportJob` (201) | count 1–100；10/min |
| 14 | GET | `/exports` | 导出列表 | `limit? offset?` | `{ items, total }` | — |
| 15 | GET | `/exports/:id/file` | 下载文件 | — | 文件流 | 归属校验 |
| 16 | DELETE | `/exports/:id` | 删除导出 | — | `{ ok: true }` | 删 R2 + D1 |
| 17 | GET | `/settings` | 读取设置 | — | `AddressSettings` | 无记录返回默认 |
| 18 | PUT | `/settings` | 保存设置 | `AddressSettings` 子集 | `AddressSettings` | zod 校验 |
| 19 | DELETE | `/records` | 清空收藏 | — | `{ ok: true }` | 同时删除分享 |
| 20 | DELETE | `/exports` | 清空导出 | — | `{ ok: true }` | 删除 R2 + D1 |
| 21 | GET | `/tools/address/s/:token` | 公开分享页 | — | HTML | 无需登录；`noindex` |

错误与状态码：

- 400：zod 校验失败、未知国家/地区、非法字段。
- 401：未登录。
- 404：记录/分享/导出不存在，或分享过期/撤销（统一 404，避免探测）。
- 413：data JSON / 导出请求过大。
- 429：限流。
- 503：R2 未配置或删除失败。

限流常量（`src/worker/routes/tools-address.ts`）：

```ts
const WRITE_BUDGET_PER_MINUTE = 60
const READ_BUDGET_PER_MINUTE = 120
const EXPORT_BUDGET_PER_MINUTE = 10
```

### 2.10 公开分享页

- 路径：`/tools/address/s/:token`；由 `tools-address-public.ts` 在 `app.all('*')` 之前注册。
- 查询 `tools_address_t_shares`：`revoked_at = 0 AND expires_at > now`；否则 404。
- 内容：从 `snapshot_json` 渲染；**默认剔除** `idNumber`、`cardNumber`、`cardCvv`、`password`、`securityAnswer`、`guid`、`userAgent`（可通过常量调整）。
- 安全头：
  - `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; script-src 'none'; base-uri 'none'; form-action 'none'`
  - `X-Robots-Tag: noindex, nofollow`
  - `Cache-Control: no-store`
  - `Referrer-Policy: no-referrer`
  - `X-Content-Type-Options: nosniff`
- 服务端字符串必须 `escapeHtml`；页面无 JS、无外部字体/图片。
- 页面结构：标题（国家 + 姓名）、地址块、基本信息、联系方式、页脚免责声明（随机测试数据，不代表真实地址）。
- 支持 `Accept-Language` 选择 zh/en 标签（不引入客户端 i18n）。
- 参考现有 `src/worker/routes/tools-compare-public.ts` 的 HTML shell/headers 写法。

### 2.11 UI / UX 设计

#### 2.11.1 通用布局

- 根：`<div data-testid="address-app-root" className="relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--bg-base)]">`。
- 宽屏（`min-width: 1024px`）：左配置区（`flex-1`）+ 右结果区（`w-[420px] xl:w-[480px]`），类似 `QrCodeApp`。
- 窄屏：单列，配置在上、结果在下；生成后 `scrollIntoView({ behavior: 'smooth', block: 'start' })` 到结果标题；`prefers-reduced-motion` 时用 `auto`。
- 所有卡片：`rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)]/40`。
- 间距使用 Tailwind 的 `gap-*`/`p-*`；字号用 `text-[length:var(--text-13)]` 等令牌；禁止静态内联样式（动态宽度除外）。

#### 2.11.2 生成器 `GeneratorView`

配置卡：

1. 国家：`CountrySelect`（`SelectMenu`，searchable，选项 icon 为 `countryFlag(iso2)` + 国家名）。
2. 地区：`RegionSelect`（`SelectMenu`，searchable，首项“随机（所有地区）”，选项显示地区名 + 代码）。
3. 显示模式：`Segmented`（跟随界面 / 本地语言），带说明文字。
4. 种子：`Input` + 右侧 `IconButton`（随机种子）+ 说明“相同种子可复现”。
5. 字段组：`FieldGroupPicker`（10 个组，组内字段计数；全选/恢复默认）。
6. 主按钮：`Button variant="primary"` + `WandSparkles` 图标，`生成地址`；生成中 `loading`。

结果卡：

- 头部：国家旗帜 + 国家名 + 地区/城市 + 操作按钮：
  - `重新生成`（`RefreshCw`）
  - `复制全部`（`CopyButton` / `Button`）
  - `收藏`（`Star`，已保存显示实心）
  - `分享`（`Share2`）
  - `导出`（`Download`，单条客户端导出 CSV/JSON/TXT）
- 结果分组：基本信息、地址、联系方式、证件与测试数据、工作资料、在线资料、身体资料、设备资料、教育背景。
- 每个字段一行：`<dt>` 标签 + `<dd>` 值 + `CopyButton`；敏感字段（id/card/password）带 `Badge` “测试” 与提示。
- `fullAddress` 用 `whitespace-pre-line`；其余值 `break-words`。
- 结果区 `aria-live="polite"`；生成后焦点移到结果标题 `<h2 tabIndex={-1}>`。
- 空态：`Empty art="select"` + “选择国家与地区，生成一条测试地址”。
- 错误态：内联 `role="alert"` + 重试按钮；Toast 只做辅助，不作为唯一反馈。

收藏/分享/导出动作：

- 收藏：若未保存，`POST /records`；成功后按钮变为“已收藏”，Toast。
- 分享：若未保存先收藏，再 `POST /records/:id/share`；打开 `ShareDialog` 显示链接/有效期/撤销。
- 导出：客户端用共享 `serializeAddresses` 生成 Blob 下载；单条不写 R2。
- 历史：生成成功后按设置自动入队；`flushHistory()` 2 秒防抖批量 POST；失败在结果卡下方显示“本次历史未同步”并可重试。

#### 2.11.3 收藏夹 `FavoritesView`

- 顶部：标题 + 数量；`Input` 搜索；`CountrySelect` 国家筛选；“排序” `SelectMenu`（最近/最早/置顶优先）；`批量导出`。
- 列表：`RecordCard` 网格（`grid-cols-1 sm:grid-cols-2 xl:grid-cols-3`）：
  - 头部：旗帜 + 自定义标签（默认 `firstName lastName`）+ 置顶图标。
  - 摘要：城市/州/邮编、电话、邮箱、收藏时间。
  - 操作：置顶/取消置顶、复制全部、分享、删除（`Menu` 或图标按钮 + Tooltip）。
  - 点击卡片打开 `AddressDetailModal`。
- 分页：每页 30，底部“加载更多”；总数显示。
- 空态：`Empty art="starred"` + “还没有收藏地址”。
- 删除：`confirm()` 项目组件；成功后乐观移除，失败回滚 + Toast。
- 批量导出：选择模式（checkbox）→ 客户端导出 CSV/JSON（选中记录），不写 R2；提示“批量随机导出请到批量生成”。

#### 2.11.4 历史记录 `HistoryView`

- 顶部：标题 + 数量；搜索；国家筛选；`清空历史`（danger，`confirm()`）。
- 按日期分组（今天/昨天/YYYY-MM-DD）；每行：
  - 时间（`HH:mm`）、旗帜、姓名、城市/州。
  - 操作：`恢复到生成器`（写入 store 并切到 generator）、`收藏`、`复制全部`、`删除`。
- 分页：每页 30，“加载更多”。
- 空态：`Empty art="trash"` + “暂无生成历史”。
- 设置关闭自动历史时，顶部显示提示 + “去设置”。

#### 2.11.5 批量生成 `BatchView`

- 配置卡：
  - 国家、地区（可选“所有地区”）。
  - 数量：`Input type="number"`（1–100）+ 滑块可选；越界即时校验。
  - 格式：`ExportFormatSelect`（CSV/JSON/TXT）。
  - 字段组：复用 `FieldGroupPicker`。
  - 种子（可选）；显示模式。
  - `生成预览`（客户端生成前 3 条，展示结果卡紧凑版）。
  - `创建导出文件`（primary；服务端生成并写 R2）。
- 导出列表：格式 Badge、国家、数量、文件大小、创建时间；下载/删除。
- 空态：`Empty art="archive"` + “还没有导出文件”。
- 错误：生成失败/超限/存储不可用分别提示；导出中禁用按钮。

#### 2.11.6 设置 `SettingsView`

分区（使用 `SettingRow`/`Field`）：

1. 默认生成：默认国家、默认地区、显示模式、默认字段组。
2. 历史记录：自动保存开关、保留天数（7/30/90/365）。
3. 分享：默认有效期（1/7/30 天）。
4. 导出：默认格式（CSV/JSON/TXT）。
5. 数据管理：清空历史、删除全部导出、删除全部收藏（各自 `confirm()`；删除收藏同时撤销分享）。
6. 保存按钮：底部 sticky 或卡片底部；保存中 `loading`；成功 Toast；失败内联错误。

#### 2.11.7 弹窗

- `AddressDetailModal`：`Modal`（`variant="dialog"`），展示全部字段分组 + 复制；底部“分享/导出/关闭”。
- `ShareDialog`：
  - 有效期 `SelectMenu`（1/7/30 天）。
  - “创建分享链接”按钮；创建后只读 `Input` + `CopyButton`。
  - 已有分享列表：创建时间、过期时间、撤销。
  - 提示：分享页不包含证件号/信用卡/密码等测试字段。
- 所有弹窗：`Modal` 自带 focus trap/ESC/遮罩；关闭后焦点回到触发按钮（现有组件行为）。

#### 2.11.8 可访问性

- 所有输入有可见 `<label>` 或 `aria-label`；字段组用 `fieldset/legend`。
- 结果区 `aria-live="polite"`；错误 `role="alert"`。
- 所有图标按钮有 `label`；置顶/收藏用 `aria-pressed`。
- 键盘：Tab 顺序合理；`SelectMenu` 自带方向键/Enter/Esc；`Modal` 自带焦点管理。
- 禁止 `div/span + onClick`；一律 `button` 或项目组件。
- 对比度沿用设计令牌；不新增低对比色；不覆盖 `prefers-reduced-motion`。
- 触控目标沿用 `--tap-target`/`--tap-min`。

### 2.12 i18n 设计

- 文件：`src/shared/locales/en-US-tools.ts`（MessageKey 源）与 `zh-CN-tools.ts`。
- 命名空间：`tools.address.*`；字段标签：`tools.address.fields.*`；字段组：`tools.address.groups.*`。
- 两种语言必须同时添加；`npm run i18n:check` 会校验键集合。
- 需要覆盖的键（分组列出，具体文案由实现任务补齐）：

```
tools.address.module_name
tools.address.nav.generator / favorites / history / batch / settings
tools.address.generator.country / region / random_region / display_mode
tools.address.generator.display_ui / display_native / seed / seed_hint
tools.address.generator.randomize_seed / field_groups / select_all / reset_default
tools.address.generator.generate / regenerate / copy_all / save / share / export
tools.address.generator.empty_title / empty_desc / generating / generate_failed
tools.address.generator.saved / save_failed / copied / copy_failed
tools.address.generator.history_sync_failed / retry
tools.address.groups.basic / address / contact / identity / payment / work / online / physical / device / education
tools.address.fields.firstName ... educationLevel   # 与 AddressFieldKey 一一对应
tools.address.favorites.title / search / sort / sort_recent / sort_oldest / sort_pinned
tools.address.favorites.empty / delete_confirm / pinned / unpinned / detail / export_selected
tools.address.history.title / search / empty / clear_confirm / restore / saved / delete
tools.address.batch.title / count / format / preview / create_export / export_created
tools.address.batch.empty / download / delete_confirm / limit_hint
tools.address.settings.title / defaults / history / share / export / data / save / saved / save_failed
tools.address.settings.auto_history / retention / retention_days / share_expiry / export_format
tools.address.settings.clear_history / delete_exports / delete_favorites
tools.address.share.title / expiry / create / created / copy / revoke / revoked / hint / empty
tools.address.notice.test_data / notice.sensitive / notice.disclaimer
tools.address.toast.record_saved / record_deleted / pinned / share_created / share_revoked
tools.address.toast.export_ready / export_deleted / history_cleared
tools.address.errors.load_failed / save_failed / delete_failed / share_failed / export_failed
tools.address.confirm.delete_record / clear_history / delete_export / delete_all_exports / delete_all_favorites
tools.address.export.format_csv / format_json / format_txt / count / size / created
```

- 国家名不进入 i18n：由 `Intl.DisplayNames` + 数据 `names` 提供。
- 字段标签必须在 `fields.ts` 中有 `labelKey` 映射；`AddressFieldKey` 与 key 一一对应，测试校验无遗漏。

### 2.13 安全、隐私、合规

1. **鉴权**：所有 `/api/tools/address/*` 使用 `requireAuth`；用户只能读写自己的 `user_id` 数据。
2. **输入校验**：所有请求 zod 校验；国家/地区/字段 key 白名单；字符串长度上限；批量数量 1–100；历史批量 ≤ 20。
3. **R2 隔离**：key 由服务端 `userId + exportId` 构成；下载校验归属；`private, no-store`。
4. **公开分享**：token 随机 32 hex；默认 7 天；可撤销；404 统一；`noindex` + 严格 CSP；剔除敏感测试字段。
5. **输出编码**：客户端用 React 文本节点（禁止 `dangerouslySetInnerHTML`）；公开页 `escapeHtml`。
6. **禁止原生弹窗**：`confirm()`/`Modal`/Toast，不使用 `alert/confirm/prompt`。
7. **日志脱敏**：不记录完整地址/证件号/卡号；错误日志只用 `errorLogContext` 或通用 message。
8. **隐私**：收藏/历史可按用户删除；导出文件可删除；分享可撤销；不做第三方统计/广告。
9. **合规提示**：生成器顶部/结果卡固定展示“全部为随机测试数据，不用于真实身份、支付、收件或实名认证”；SSN/信用卡等字段单独标记。
10. **不引入外部服务**：不调用真实临时邮箱/地址验证 API；所有数据本地生成。

### 2.14 与 AGENTS.md 的逐条对照

| 铁律 | 本计划的落实 |
|---|---|
| 1 安全隐私 | 鉴权、zod、R2 归属校验、分享 noindex/CSP、日志脱敏、无第三方追踪 |
| 2 禁止静默失败 | API 明确错误码；UI 加载/失败/空三态；历史同步失败可见可重试；R2 清理失败记录 warning 并注释 |
| 3 禁止跨层 | 视图 → `api.ts` → Worker route → store → D1/R2；共享引擎纯函数；无深路径跨模块（提取 `src/shared/country.ts`） |
| 4 禁止硬编码 | 设计令牌；限制/保留期/上限提为常量与设置；不变的数据留在数据文件 |
| 5 禁止死代码 | 不引入 localStorage/兼容层；旧 `shortlinks/country.ts` 删除而非 re-export；无用字段不建表 |
| 6 禁止未验证 | 每个任务有测试/门禁；最终 `gates:full` + 浏览器矩阵；未验证不得 DONE |
| 7 单一职责 | 数据 / 引擎 / store / route / view 分离；`AddressApp` 只做视图切换 |
| 8 禁止重复造轮子/乱加依赖 | 复用现有组件/工具；不新增 npm 依赖；简繁用已有 `chinese-conv` |
| 9 禁止修改不理解代码 | 串行主线先读调用方；计划固化行号/符号；任务只改授权文件 |
| 10 语义控件 | `Button/Input/Switch/SelectMenu/Modal`；禁止 `div+onClick` |
| 11 禁止原生弹窗 | `confirm()/Modal/Toast` |
| 12 统一样式 | Tailwind + CSS 变量；不写静态内联样式；不滥用 `!important` |
| 13 可访问性 | label、focus、aria-live、aria-pressed、键盘、对比度、减少动画 |
| 14 不顺手修无关问题 | 唯一跨模块改动是 `countryFlag/countryName` 提取（新模块直接需要，见 §4.5.7）；其余不夹带 |
| 15 AI 行为 | 先审核后执行；不执行破坏性命令；不伪造门禁；不提交生成物/密钥 |

---

## 3. 功能矩阵

### 3.1 迁移清单

| ID | 功能 | 优先级 | 目标实现 | 验收 |
|---|---|---|---|---|
| F-01 | 12 国/地区地址生成 | P0 | `data/*` + `engine/generate` | 12 国各生成 100 次无异常；地区/城市分布正确 |
| F-02 | 国家/地区筛选 | P0 | `CountrySelect` + `RegionSelect` | 选择后生成结果落在所选地区 |
| F-03 | 字段级复制 | P0 | `FieldRow` + `CopyButton` | 每个字段复制成功/失败 Toast |
| F-04 | 复制全部 | P0 | 文本/JSON 两种格式 | 与展示字段一致；换行正确 |
| F-05 | 保存（收藏） | P0 | `records` API + D1 | 保存后收藏夹可见；跨刷新保留 |
| F-06 | CSV 导出 | P1 | 共享 `export.ts` + 客户端下载；批量写 R2 | CSV 可被 Excel 打开；转义正确 |
| F-07 | 本地语言显示 | P1 | `displayMode` + `resolveText` + `tify` | 日/俄/土/德/法/港显示本地名；中/英界面正确 |
| F-08 | 证件号 | P1 | `identity.ts` | 12 国格式/校验位测试通过 |
| F-09 | 护照号 | P1 | `identity.ts` | 12 国正则测试通过 |
| F-10 | 测试信用卡 | P1 | `payment-card.ts` | Luhn/品牌前缀/CVV 长度测试通过 |
| F-11 | 生日/性别/电话/邮箱 | P0 | `profile/phone/email` | 格式与参考一致；生日范围正确 |

### 3.2 不迁移清单

| ID | 不迁移项 | 理由 | 替代 |
|---|---|---|---|
| NM-01 | 登录/注册/会话/2FA | 当前项目已有完整鉴权 | `requireAuth` |
| NM-02 | 应用外壳/侧栏/主题 | 当前项目已有 tools 容器 | `ToolsApp`/`ToolsSidebar` |
| NM-03 | 静态营销首页（Hero/Features/FAQ/CTA/Footer） | 应用内页面，不是落地页 | 仅保留必要的使用提示 |
| NM-04 | `en/hk/ja/ko` 静态子站与文案 | 当前项目 UI 仅 zh/en；生成数据保留本地语言 | i18n + 数据 native 名 |
| NM-05 | 70 篇 SEO 文章与文章列表 | 内容运营物料，不属于工具功能 | 如需要后续进博客 |
| NM-06 | `sitemap/robots/canonical/JSON-LD` | 工具在登录后；分享页 noindex | 分享页安全头 |
| NM-07 | 广告/统计/Cookie 横幅 | 隐私与项目定位 | 无 |
| NM-08 | `localStorage` 已保存地址 | 无法跨设备/检索/分享 | D1 |
| NM-09 | 原生 `<select>`/`div` 下拉/`confirm`/`innerHTML`/全局函数 | 违反铁律 10/11 与可维护性 | 项目组件 |
| NM-10 | `index.txt`、`原站遗留/` | 重复/原作者脚本 | 无 |
| NM-11 | 真实临时邮箱服务 | 外部依赖、隐私、可能被滥用 | 生成 `@example.com` 测试邮箱 |
| NM-12 | 参考项目域名/品牌/Aimei 文案 | 属于原站 | 当前项目品牌与 i18n |

### 3.3 新增功能清单

| ID | 功能 | 优先级 | 说明 | 验收 |
|---|---|---|---|---|
| N-01 | 收藏 + 置顶 | P0 | 保存记录、置顶排序、搜索/筛选、详情 | 收藏/置顶跨刷新；删除可恢复（确认框） |
| N-02 | 历史记录 | P1 | 自动记录、日期分组、恢复、收藏、删除、清空、保留期 | 关闭开关后不再写入；保留期生效 |
| N-03 | 分享 | P1 | 快照 token、1/7/30 天、撤销、公开只读页 | 免登录打开；过期/撤销 404；敏感字段不出现 |
| N-04 | 批量生成/导出 | P1 | 1–100 条；CSV/JSON/TXT；写 R2；导出列表 | 文件可下载；数量/字段正确；上限清理 |
| N-05 | 字段选择 | P1 | 10 组字段可勾选；全选/恢复默认 | 展示/复制/导出遵守选择 |
| N-06 | 可复现种子 | P2 | 相同 seed 结果一致 | 单测：两次生成深度相等 |
| N-07 | 扩展身份档案 | P1 | 对齐 meiguodizhi 的就业/在线/身体/设备/教育字段 | 字段生成非空；可在结果中展示/复制 |
| N-08 | 设置/数据管理 | P1 | 默认值、历史、分享、导出、清空 | 保存后跨设备生效 |
| N-09 | 键盘/可访问性 | P1 | 焦点、aria-live、键盘下拉、快捷键 | axe/a11y 脚本通过；键盘走查 |
| N-10 | 公开分享页 | P1 | 自包含 HTML、无脚本、noindex | 无会话可打开；CSP/headers 正确 |
| N-11 | 导出文件管理 | P2 | 列表/下载/删除/上限 | 删除同时删 R2；超限清理最旧 |
| N-12 | 响应式/主题 | P1 | 宽屏双栏、窄屏单列、设计令牌 | 1440/768/375 截图通过 |

---

## 4. 并行执行计划

### 4.1 波次与依赖

```
P00 用户审核（阻塞）
  │
  ▼
W0 串行骨架（T01–T07）
  │  冻结 types/schemas/constants、模块注册、DB/API 骨架、i18n 键、共享 country 工具
  ▼
W1 数据并行（D01–D05）          W2 引擎并行（E01–E05）
  │  12 国数据 4 路并行            │  RNG/编排/格式化、证件、电话邮编档案、导出
  └──────────────┬────────────────┘
                 ▼
W3 Worker 并行（W01–W04）
  │  store、records/history/settings/share、exports/R2、公开页
  ▼
W4 客户端并行（C01–C05）
  │  共享组件、生成器、收藏+历史、批量+设置、集成测试
  ▼
W5 收口（V01–V06）
  │  i18n 收尾、全量测试、门禁、浏览器验收、提交、用户验收
  ▼
完成
```

### 4.2 文件所有权矩阵（防冲突）

| 文件/目录 | 唯一所有者 | 说明 |
|---|---|---|
| `src/shared/tools/address/types.ts`、`constants.ts`、`fields.ts`、`schemas.ts`、`data/index.ts`、`data/types.ts` | **T01** | 冻结契约；其他任务只读。T01 同时创建 12 个数据占位文件，D01–D04 只填内容、不改结构 |
| `src/shared/tools/address/data/us.ts` | D01 | 仅 D01 可写 |
| `data/ca.ts`、`data/gb.ts` | D01 | 同上 |
| `data/au.ts`、`data/de.ts`、`data/fr.ts` | D02 | 同上 |
| `data/cn.ts`、`data/hk.ts`、`data/jp.ts` | D03 | 同上 |
| `data/sg.ts`、`data/tr.ts`、`data/ru.ts` | D04 | 同上 |
| `data/data.test.ts` | D05 | 依赖 D01–D04 |
| `engine/random.ts`、`generate.ts`、`format.ts` | E01 | 仅 E01 |
| `engine/identity.ts`、`payment-card.ts` | E02 | 仅 E02 |
| `engine/phone.ts`、`postal.ts`、`email.ts`、`profile.ts`、`profile-data.ts` | E03 | 仅 E03 |
| `engine/export.ts` | E04 | 仅 E04 |
| `engine/engine.test.ts` | E05 | 依赖 E01–E04 |
| `src/worker/tools/address/schema.ts` | **T03** | 冻结 DDL/常量 |
| `src/worker/tools/address/store.ts`、`shares.ts` | W01 | 仅 W01 |
| `src/worker/routes/tools-address.ts` | W02 | 仅 W02 |
| `src/worker/tools/address/export-service.ts`、`r2.ts`、`src/worker/routes/tools-address-exports.ts` | W03 | 仅 W03 |
| `src/worker/routes/tools-address-public.ts` | W04 | 仅 W04 |
| `src/client/features/tools/address/components/**`、`api.ts`、`store.ts`、`AddressApp.tsx` | C01 | T06 先建骨架；W0 结束后 C01 是唯一修改者 |
| `views/GeneratorView.tsx` | C02 | 仅 C02 |
| `views/FavoritesView.tsx`、`views/HistoryView.tsx` | C03 | 仅 C03 |
| `views/BatchView.tsx`、`views/SettingsView.tsx` | C04 | 仅 C04 |
| `AddressApp` 集成断言、`address.test.tsx` | C05 | 不改视图内部 |
| `ToolsApp.tsx`、`tools/store.ts`、`ToolsSidebar.tsx`、`routes.test.ts` | **T02** | 串行主线；并行任务禁止修改 |
| `worker/app.ts`、`worker/db/schema.ts` | **T03** | 串行主线；并行任务禁止修改 |
| `en-US-tools.ts`、`zh-CN-tools.ts` | **T05 / V01** | 串行；并行任务只新增使用，不改文件 |
| `src/shared/country.ts` + shortlinks import 更新 | **T04** | 串行；C01 依赖 |

### 4.3 子代理交接模板

每个子代理启动时只发以下信息（不附带全量源码）：

```text
项目：e:\projects\cloudflare\inkstone
任务：<任务 ID + 标题>
只读：docs/ADDRESS_APP_MIGRATION_PLAN.md 的 §2.3/§2.4/§2.5/§2.6/§2.7/§2.9/§2.11/§12
必须遵守：
- 只修改“文件所有权矩阵”中属于该任务的文件；禁止改中央文件。
- 共享类型不得改动；如需新增字段，先停止并报告。
- 不新增依赖、不写 localStorage、不用原生 confirm/alert/prompt、不用 innerHTML。
- 提交前运行任务指定测试/typecheck；未通过不得报告 DONE。
交付：文件列表、测试命令与真实输出摘要、未决问题。
```

### 4.4 串行主线的精确改动点

#### 4.4.1 `src/client/features/tools/ToolsApp.tsx`

```tsx
const AddressApp = lazy(() => import('./address/AddressApp').then((m) => ({ default: m.AddressApp })))
```

- 移动端标题三元链增加：
  `activeSubmodule === 'address' ? t('tools.address.module_name') : ...`
- 渲染区增加：
  `{activeSubmodule === 'address' && <AddressApp />}`

#### 4.4.2 `src/client/features/tools/store.ts`

- 从 `@shared/tools/address/types` 导入 `AddressNavView`。
- `ToolsSubmodule` 与 `TOOLS_SUBMODULES` 增加 `'address'`。
- `PersistedLayout` 增加 `addressModuleExpanded?: boolean`、`activeAddressView?: AddressNavView`。
- `ToolsState` 增加字段与三个 setter：
  - `addressModuleExpanded: boolean`
  - `activeAddressView: AddressNavView`
  - `setAddressModuleExpanded`、`toggleAddressModuleExpanded`、`setActiveAddressView`
- 初始值：`true` / `'generator'`。
- 新增：
  ```ts
  export function addressViewFromSearch(search: string): AddressNavView | null
  export function addressPathForView(view: AddressNavView): string // `/tools/address?view=${view}`
  ```
- 持久化：`setAddressModuleExpanded`/`toggleAddressModuleExpanded`/`setActiveAddressView` 写入 `persistLayout`；`setActiveSubmodule` 等已有调用不需要全量改（沿用现状），但 `setToolsNavWidth` 等现有函数至少不要丢 `activeSubmodule`。
- 注意：不要重构现有重复的 persist 代码（铁律 14）；只按现有模式追加。

#### 4.4.3 `src/client/features/tools/ToolsSidebar.tsx`

- 新增 import：`MapPin`、`AddressNavView`。
- 新增 `ADDRESS_NAV_SLOTS`：
  ```ts
  { id: 'generator', labelKey: 'tools.address.nav.generator', icon: Globe },
  { id: 'favorites', labelKey: 'tools.address.nav.favorites', icon: Star },
  { id: 'history', labelKey: 'tools.address.nav.history', icon: History },
  { id: 'batch', labelKey: 'tools.address.nav.batch', icon: Layers },
  { id: 'settings', labelKey: 'tools.address.nav.settings', icon: Settings },
  ```
- store selectors + `handleAddressSlotClick`：
  ```ts
  setActiveSubmodule('address')
  setActiveAddressView(slotId)
  navigateToAddress(toolsPathForSubmodule('address'), `view=${slotId}`)
  ```
- 折叠态：在最后一个模块图标后增加 `MapPin` 的 `IconButton`（`active={activeSubmodule === 'address'}`）。
- 展开态：在 `Prompt Optimizer` 块之后新增第 10 个可折叠块，样式复制相邻块（`aria-expanded`、`ChevronRight` 旋转、`border-l` 子项）。
- 不抽公共组件（避免大范围重构）；复制现有块的 20 行样式即可。

#### 4.4.4 `src/client/features/tools/routes.test.ts`

- `toolsSubmoduleFromPath('/tools/address?view=favorites')` → `'address'`。
- 循环数组加入 `'address'`。
- 新增 `addressViewFromSearch` 的 3 个断言（合法/非法/空）。

#### 4.4.5 `src/worker/app.ts`

```ts
import { toolsAddressRoutes } from './routes/tools-address'
import { toolsAddressExportRoutes } from './routes/tools-address-exports'
import { toolsAddressPublicPageRoutes } from './routes/tools-address-public'
```

- 在 `/api/tools/qrcode` 附近：
  ```ts
  app.route('/api/tools/address', toolsAddressRoutes)
  app.route('/api/tools/address', toolsAddressExportRoutes)
  ```
- 在 `app.route('/tc', comparePublicPageRoutes)` 附近、`app.all('*')` 之前：
  ```ts
  app.route('/tools/address/s', toolsAddressPublicPageRoutes)
  ```

#### 4.4.6 `src/worker/db/schema.ts`

- import 块（放在 qrcode 之后）：
  ```ts
  import {
    TOOLS_ADDRESS_REQUIRED_COLUMNS,
    TOOLS_ADDRESS_REQUIRED_INDEXES,
    TOOLS_ADDRESS_REQUIRED_TABLES,
    TOOLS_ADDRESS_SCHEMA_STATEMENTS,
  } from '../tools/address/schema'
  ```
- `SCHEMA_STATEMENTS` 中 `...TOOLS_QRCODE_SCHEMA_STATEMENTS` 后加 `...TOOLS_ADDRESS_SCHEMA_STATEMENTS`。
- `REQUIRED_COLUMNS` / `REQUIRED_TABLES` / `REQUIRED_INDEXES` 对应位置展开 `TOOLS_ADDRESS_*`。
- 不新增 `SCHEMA_MIGRATIONS` 版本；新表靠幂等建表与 REQUIRED 校验。

#### 4.4.7 `src/shared/country.ts` 提取

- 新文件：
  ```ts
  export function countryFlag(code: string | null | undefined): string
  export function countryName(code: string | null | undefined, lang = 'zh-CN'): string
  ```
  逻辑原样来自 `src/shared/tools/shortlinks/country.ts`。
- 删除旧文件；更新导入：
  - `src/client/features/tools/shortlinks/DashboardView.tsx`
  - `BundlesView.tsx`
  - `LinkDetailView.tsx`
  - `modals/BreakdownModal.tsx`
  - 以及 `grep -R "@shared/tools/shortlinks/country" src` 命中的其他文件。
- 运行 shortlinks 相关测试/typecheck；该任务只改 import 路径，不改行为。

### 4.5 关键实现细节（供执行代理直接照做）

#### 4.5.1 记录保存/更新

- 服务端生成 `id = crypto.randomUUID()`；客户端不传 id。
- `label` 默认 `${firstName} ${lastName}`，最多 80 字；`note` 最多 500 字。
- `search_text` 由服务端从 `data` 计算，不接受客户端传入。
- `data` 用 `GeneratedAddressSchema` 校验；`country`/`regionCode` 必须匹配数据白名单；`regionCode` 为空或属于该国家。
- 置顶：`is_pinned=1` 时写 `pinned_at=now`；取消置顶 `pinned_at=0`。
- 更新后返回完整记录；列表按 `is_pinned DESC, pinned_at DESC, created_at DESC`。

#### 4.5.2 历史裁剪

在 `POST /history` 事务式顺序执行（D1 无事务时按顺序）：

1. 插入最多 20 条。
2. 删除超过 `history_retention_days` 的旧记录。
3. 若仍超过 500 条，删除最旧直到 500。
4. 返回 `inserted`。

> D1 的 `batch()` 可用于批量插入/删除；如果项目现有 store 有类似写法，优先复用。

#### 4.5.3 分享快照

- 创建分享时读取记录 `data`，生成 `snapshot_json`：
  ```ts
  const SHARE_EXCLUDED_FIELDS = [
    'idNumber', 'cardNumber', 'cardCvv', 'password',
    'securityAnswer', 'guid', 'userAgent',
  ] as const
  ```
- 快照仍包含 `idLabel`（如 SSN）吗？**不包含**：`idLabel` 一并剔除，避免暴露“这是 SSN”的暗示。分享页只显示地址、姓名、联系方式、工作/教育等非敏感资料。
- 快照保留 `countryName/regionName/city/street/zip/fullAddress/firstName/lastName/gender/birthday/phone/email` 等。
- `token = crypto.randomUUID().replace(/-/g, '')`。
- 过期时间 `now + expiresInDays * 86400000`；`expiresInDays` 白名单 `[1,7,30]`。
- 撤销：`UPDATE ... SET revoked_at = now`；公开页统一 404。

#### 4.5.4 导出生成

```ts
// POST /exports
const seed = body.seed ?? randomSeed()
const addresses = Array.from({ length: body.count }, (_, index) =>
  generateAddress({
    country: body.country,
    regionCode: body.regionCode || null,
    displayMode: body.displayMode,
    seed: `${seed}:${index}`,
    locale: body.locale,
  }),
)
const bytes = serializeAddresses(body.format, addresses, body.fieldKeys)
```

- `locale` 由请求提供（`zh-CN`/`en-US`），用于 `ui` 模式名称解析；批量文件默认使用当前 UI 语言，可在批量页选择。
- CSV：首行 UTF-8 BOM；表头为字段 key 的英文列名（稳定，便于程序处理）；值用双引号包裹并转义 `"`。
- JSON：`{ meta: { country, count, format, seed, generatedAt, fieldKeys }, addresses }`。
- TXT：每条地址：
  ```
  #1
  {字段标签}: {值}
  ...
  （空行）
  ```
- `fileSize` 来自 R2 put 后的 `bytes.byteLength`。
- 文件名：`addresses-${country}-${count}-${yyyyMMdd}.${ext}`。

#### 4.5.5 客户端历史同步队列

```ts
// store.ts
let pending: GeneratedAddress[] = []
let timer: number | null = null

function enqueueHistory(item: GeneratedAddress) {
  if (!settings.autoSaveHistory) return
  pending.push(item)
  if (timer) return
  timer = window.setTimeout(() => void flushHistory(), 2000)
}

async function flushHistory() {
  timer = null
  const items = pending.splice(0, 20)
  if (!items.length) return
  try {
    await api.appendHistory(items)
  } catch {
    // 可恢复：保留失败项，UI 显示“历史未同步”
    pending.unshift(...items)
    set({ historySyncError: true })
  }
}
```

- 页面卸载/切换视图时 `void flushHistory()`；不要用 `beforeunload` 同步 XHR。
- 失败不阻塞生成；结果卡显示可重试提示（铁律 2）。

#### 4.5.6 结果字段展示

- `fields.ts` 定义：
  ```ts
  export interface AddressFieldDefinition {
    key: AddressFieldKey
    group: AddressFieldGroup
    labelKey: MessageKey
    sensitive?: boolean
    defaultVisible: boolean
    exportColumn: string
  }
  export const ADDRESS_FIELD_DEFINITIONS: readonly AddressFieldDefinition[]
  export const DEFAULT_ADDRESS_FIELD_KEYS: readonly AddressFieldKey[]
  ```
- 默认可见：姓名、性别、生日、电话、邮箱、街道、城市、州/省、州/省代码、邮编、国家、完整地址、证件号、护照号、卡片信息（全部默认可见？为了安全，证件/卡片默认可见但在“测试数据”组并带提示；用户可在设置中关闭）。
- 分享/导出：`fieldKeys` 为空数组时使用默认集合（服务端/客户端统一 `resolveFieldKeys`）。

#### 4.5.7 分享页 HTML 模板

- 参考 `tools-compare-public.ts` 的 `htmlShell`，但使用地址专用 CSS：
  - `body` 使用中性色，卡片、字段网格、响应式。
  - `prefers-color-scheme: dark` 支持。
  - 无 JS、无外链。
- 字段渲染顺序：姓名/性别/生日 → 完整地址（`white-space: pre-line`）→ 电话/邮箱 → 工作/教育（如有）。
- 页脚：`Generated test data only. Not a real address.` + 中文对应。
- 404 页面：`Share link not found or expired.`（中英双语）。

---

## 5. 数据移植细节（按国家）

### 5.1 通用映射

| 参考字段 | 目标字段 | 规则 |
|---|---|---|
| `name` | `names.en` | 英文国名 |
| `nameZh` | `names.zhCN` | 中文国名 |
| `countries[c].nameHk` | `names.native`（香港） | 或运行时 `tify(zhCN)` |
| `flagSvg` | 不迁移 | 用 `countryFlag(iso2)` |
| `states[code].full` | `region.names.en` | 英文/本地名 |
| `states[code].zh` | `region.names.zhCN` | 中文名 |
| `states[code].cities[i]` | `region.cities[i].names.en` | 城市英文/本地名 |
| `states[code].citiesZh[i]` | `region.cities[i].names.zhCN` | 俄罗斯专用 |
| `states[code].zipPrefixes[i]` | `region.cities[i].postalPrefix` | 下标对齐 |
| `streets` | `streets` | 本地语言街道 |
| `firstName` / `lastName` | `firstNames` / `lastNames` | 原样 |
| `phonePrefix` / `areaCodes` | `phoneRule` + `phoneAreaCodes` | 区号数组保留 |
| `zipPattern` | `postalRule` | 逻辑迁到 `postal.ts` |
| `countryName` | 不迁移 | 由 `names` / Intl 提供 |

### 5.2 每国重点

| 国家 | 数据文件 | 重点 |
|---|---|---|
| US | `us.ts` | 51 州 + DC；251 城市；ZIP 前缀 3 位；SSN；免税州快捷筛选（可选 P2） |
| CA | `ca.ts` | 8 省；邮编 `A1A 1A1`；SIN |
| GB | `gb.ts` | 4 大区；邮编 `SW1A 1AA`；NINO |
| AU | `au.ts` | 8 州/领地；4 位邮编；TFN；地址格式为 `city STATE postcode` |
| DE | `de.ts` | 8 州；德语州/城市名；5 位邮编；Steuer-ID |
| FR | `fr.ts` | 8 大区；法语名；5 位邮编；NIR |
| CN | `cn.ts` | 33 省级区（含港澳台条目）；163 城市/区；身份证地区码；简体中文 |
| HK | `hk.ts` | 3 大区 25 地点；HKID；繁体由 `tify` 生成；邮编 `999077` 测试约定 |
| JP | `jp.ts` | 8 都府县；日文名；`〒` 邮编；My Number |
| SG | `sg.ts` | 5 大区；6 位邮编；NRIC |
| TR | `tr.ts` | 6 省；土耳其文名；5 位邮编；TCKN |
| RU | `ru.ts` | 10 联邦主体；俄文名 + 中文名；6 位邮编；ИНН |

### 5.3 数据测试（`data.test.ts`）

- 12 国齐全；每国 `regions` 数量与 §1.2 一致。
- 总地区数 152、总城市数 747（允许未来扩展时更新断言并说明）。
- 每地区至少 1 个城市；每个城市 `names.en`/`names.zhCN` 非空。
- 每国 `streets/firstNames/lastNames/phoneAreaCodes` 非空。
- `postalPrefix` 与城市数量对齐（若存在）。
- 所有 `names.zhCN` 不含空字符串；香港数据不要求繁体。
- 禁止重复地区 code / 城市同名同地区（允许不同地区同名）。

---

## 6. 测试与验收

### 6.1 单元测试清单

| 测试文件 | 覆盖 |
|---|---|
| `src/shared/tools/address/data/data.test.ts` | 数据完整性/数量/非空 |
| `src/shared/tools/address/engine/engine.test.ts` | 12 国生成、确定性 seed、地址模板、字段非空、长度 |
| `src/shared/tools/address/engine/identity.test.ts` | SSN/SIN/NINO/TFN/Steuer/NIR/CNID/HKID/MyNumber/NRIC/TCKN/INN 校验；护照 12 国正则 |
| `src/shared/tools/address/engine/payment-card.test.ts` | Luhn、品牌前缀、Amex 15 位/CVV 4 位、有效期未来 |
| `src/shared/tools/address/engine/export.test.ts` | CSV BOM/转义/列顺序；JSON 结构；TXT 分块 |
| `src/shared/tools/address/engine/format.test.ts` | `ui`/`native` 模式；香港 `tify`；12 国完整地址快照 |
| `src/client/features/tools/routes.test.ts` | `address` 路径解析、`addressViewFromSearch` |
| `src/client/features/tools/address/address.test.tsx`（可选） | 生成按钮、字段复制、收藏/分享弹窗的可访问名称 |

### 6.2 命令

```bash
# 定向
npm run test:file -- src/shared/tools/address
npm run test:file -- src/client/features/tools/routes.test.ts
npm run test:file -- src/client/features/tools/address

# 类型
npm run typecheck:force
npm run typecheck:tests:force

# 文案/规范
npm run i18n:check
npm run lint:eslint
npm run a11y:check

# 构建（最终）
npm run build
npm run gates:full
```

> 若 `gates:full` 因全仓耗时/并发资源失败，必须记录真实失败项并单独复跑相关文件；不得伪造通过。

### 6.3 浏览器验收矩阵

| 场景 | 断点 | 验收 |
|---|---|---|
| 生成器 | 1440 | 12 国均可选；生成；字段复制；复制全部；收藏；分享 |
| 生成器 | 768 / 375 | 单列布局；侧栏 Drawer 可开；结果滚动可见 |
| 收藏夹 | 1440 | 搜索/筛选/排序/置顶/详情/删除/批量导出 |
| 历史 | 1440 | 自动记录；日期分组；恢复/收藏/删除/清空 |
| 批量 | 1440 | 100 条 CSV/JSON/TXT；下载；删除；上限 |
| 设置 | 1440 | 保存后刷新仍生效；清空操作有确认 |
| 分享页 | 匿名窗口 | 打开 `/tools/address/s/<token>`；无登录；敏感字段不出现；过期/撤销 404 |
| 键盘 | 1440 | Tab/方向键/Enter/Esc；弹窗焦点归还 |
| 主题 | 亮/暗 | 设计令牌正确；无硬编码颜色 |
| 减少动画 | OS 设置 | 滚动/动画不阻塞 |

### 6.4 完成定义（DoD）

一个任务只有同时满足以下条件才能标记 `DONE`：

1. 只改了授权文件；
2. 相关测试/类型检查通过（有真实输出摘要）；
3. 无新增 lint/a11y/i18n 警告；
4. 涉及 UI 的任务有浏览器截图或明确说明无法验证的原因；
5. 进度台账更新（状态、提交号、验证证据、备注）。

---

## 7. 提交与发布

### 7.1 提交序列（建议）

| 批次 | Commit message | 内容 |
|---|---|---|
| 1 | `docs(tools): 新增地址生成器移植计划` | 本文件（审核通过后） |
| 2 | `feat(tools): 新增地址生成器共享契约与模块骨架` | T01–T07 |
| 3 | `feat(tools): 移植12国地址数据与生成引擎` | D01–D05、E01–E05 |
| 4 | `feat(tools): 实现地址收藏历史分享与批量导出API` | W01–W04 |
| 5 | `feat(tools): 实现地址生成器工作台与收藏历史批量设置界面` | C01–C05 |
| 6 | `test(tools): 补齐地址生成器引擎与路由测试` | V02 补充测试 |
| 7 | `chore(tools): 地址生成器门禁与文档收口` | V03–V06（如需要） |

规则：subject 祈使、无句号、中文 ≤ 25 字；正文逐文件写到方法/组件级；原子提交；不提交生成物/调试代码。

### 7.2 部署

- `npm run build` 会生成 `dist/inkstone/wrangler.json`；D1 表由 Worker 首次启动 `initializeDatabase` 幂等创建。
- R2 使用现有 `FILES` 绑定；无需新建桶。
- 不需要手动执行 SQL migration；上线后首次访问 `/api/tools/address/*` 会触发表创建。
- 回滚：删除路由挂载/模块注册即可隐藏功能；已建表和 R2 文件不影响现有功能。按铁律 5，若决定回滚，后续应删除表与 R2 前缀，而不是保留兼容层。

---

## 8. 风险与开放问题

### 8.1 风险

| 风险 | 影响 | 缓解 |
|---|---|---|
| 数据移植量大（152 地区/747 城市） | 并行任务容易漏数据/格式不一致 | 冻结类型；每国独立文件；数据测试断言数量 |
| 本地语言名质量 | 德/法/俄的英文/本地名可能不统一 | 数据文件注释规则；`native`/`en` 分离；P2 可校订 |
| 参考数据本身有近似/错误 | 生成结果可能不严谨 | 仅作测试数据；README 声明；不承诺真实可收件 |
| 敏感测试数据 | 可能被误用 | UI 强提示；分享剔除；不接入真实服务 |
| 分享页滥用 | 公开链接可被传播 | 默认 7 天、可撤销、noindex、剔除敏感字段 |
| R2/D1 本地开发环境 | 导出/持久化难以在单测覆盖 | 共享引擎单测 + 本地 wrangler 手测；记录未覆盖项 |
| 中央文件冲突 | 多代理并行改同一文件 | 文件所有权矩阵；中央文件只在串行任务改 |
| i18n 键数量多 | 容易漏键/重复 | 先冻结 key 列表；`i18n:check` 门禁 |

### 8.2 已确认决策（2026-12-05 用户批准按默认方案执行）

用户已明确批准执行全部任务；以下为实施时采用的默认值，已全部落地：

1. 模块 URL 用 `/tools/address`、分享页用 `/tools/address/s/:token`。
2. 模块内 5 个视图（生成器/收藏夹/历史/批量/设置）；身份档案作为结果字段组，不单独设视图。
3. SSN/信用卡等测试数据保留，分享页剔除。
4. 已删除 `src/shared/tools/shortlinks/country.ts` 并迁移到 `src/shared/country.ts`。
5. 历史默认保留 30 天/500 条、导出默认保留 30 个文件、批量上限 100 条。
6. 公开分享页不展示证件号/信用卡/密码/安全问题答案/设备标识。

---

## 9. 参考证据索引（替代重读源码）

### 9.1 参考项目

| 主题 | 位置 |
|---|---|
| 5 语言文案 | `E:\projects\地址生成器站点\script.js#L1-L168` |
| 12 国数据 | `script.js#L192-L477` |
| 邮箱域 | `script.js#L479` |
| 随机工具 | `script.js#L481-L482` |
| 证件号算法 | `script.js#L488-L517` |
| 护照格式 | `script.js#L519-L538` |
| 信用卡 | `script.js#L553-L568` |
| 本地语言名/繁简 | `script.js#L570-L606` |
| 下拉渲染 | `script.js#L608-L662` |
| 生成主流程 | `script.js#L664-L725` |
| 结果渲染 | `script.js#L726-L760` |
| 复制/保存/CSV | `script.js#L762-L833` |
| 已保存卡片 | `script.js#L835-L876` |
| 页面结构/FAQ/文章 | `index.html#L87-L243` |
| 功能说明 | `README.md#L22-L51` |
| 文章清单 | `articles/*.html`、`articles/index.html` |
| 不迁移的遗留 | `原站遗留/README.txt`、`update_flags.ps1` |

### 9.2 当前项目

| 主题 | 位置 |
|---|---|
| 工具模块注册 | `src/client/features/tools/ToolsApp.tsx#L14-L22`、`#L115-L126` |
| 子模块路由 | `src/client/features/tools/store.ts#L11-L32` |
| 侧栏 | `src/client/features/tools/ToolsSidebar.tsx#L344-L383`、`#L467-L1013` |
| QR 工具纵向切片 | `src/client/features/tools/qrcode/QrCodeApp.tsx#L21-L77` |
| 工具 API 示例 | `src/worker/routes/tools-qrcode.ts#L27-L35`、`#L141-L224` |
| 工具表 DDL | `src/worker/tools/qrcode/schema.ts#L1-L98` |
| schema 注册 | `src/worker/db/schema.ts#L140-L145`、`#L1049-L1057`、`#L6301-L6494` |
| API 挂载 | `src/worker/app.ts#L359-L368`、`#L435-L442` |
| 错误格式 | `src/worker/lib/errors.ts#L4-L58` |
| 公开页示例 | `src/worker/routes/tools-compare-public.ts#L15-L100` |
| 客户端 API 示例 | `src/client/features/tools/qrcode/api.ts#L1-L38` |
| 组件库 | `src/client/components/{primitives,form,select-menu,overlay,copy-button,feedback}.tsx` |
| 设计令牌 | `src/client/styles/tokens.css` |
| i18n 文件 | `src/shared/locales/{en-US,zh-CN}-tools.ts` |
| 国家旗帜工具 | `src/shared/tools/shortlinks/country.ts`（计划迁到 `src/shared/country.ts`） |
| 简繁转换 | `node_modules/chinese-conv/dist/phrase.d.ts` 的 `tify` |

---

## 10. 进度记录格式

每个任务完成后，在 §12 台账中更新：

```
| T01 | W0 | 共享契约 | — | `src/shared/tools/address/{types,constants,fields,schemas}.ts` | typecheck + schema 单测 | DONE | abc1234 | 2026-12-05；typecheck 通过；单测 12/12 |
```

状态图例：

- `BLOCKED`：等待用户审核/上游依赖。
- `TODO`：未开始。
- `DOING`：进行中（同一时间只允许一个主任务 DOING；并行任务可多个，但需在备注写明）。
- `DONE`：满足 §6.4 DoD。
- `WIP`：代码完成但验证未完成（必须写阻塞原因）。
- `CANCELLED`：用户取消/方案删除（写原因）。

---

## 11. 逐任务执行手册（摘要）

> 详细验收见 §12；本节给出每个任务的“读什么、写什么、跑什么”，避免执行代理重新通读源码。

### 11.1 T01 共享契约

- 读：§2.4、§2.5、§2.6、§2.12；`src/shared/tools/qrcode/{types,schemas}.ts` 作为风格参考。
- 写：`types.ts`、`constants.ts`、`fields.ts`、`schemas.ts`、`data/types.ts`、`data/index.ts`（先建 12 个空数组占位文件由 D01–D04 填）。
- 跑：`npm run typecheck:force`（允许 data 占位导致的生成逻辑未实现，但类型必须通过）。

### 11.2 T02 模块注册

- 读：§4.4.1–4.4.4。
- 写：`ToolsApp.tsx`、`tools/store.ts`、`ToolsSidebar.tsx`、`routes.test.ts`。
- 跑：`npm run test:file -- src/client/features/tools/routes.test.ts`、`npm run typecheck:force`。

### 11.3 T03 Worker 骨架

- 读：§2.7、§2.9、§4.4.5–4.4.6；`tools-qrcode.ts`、`qrcode/schema.ts`。
- 写：`worker/tools/address/schema.ts`、三个 route 文件空壳、`worker/app.ts`、`db/schema.ts`。
- 跑：`npm run typecheck:force`；启动 `npm run dev` 确认表创建（如环境允许）。

### 11.4 T04 共享 country 工具

- 读：§4.4.7；`src/shared/tools/shortlinks/country.ts`。
- 写：`src/shared/country.ts`；删除旧文件；更新 4–5 处 import。
- 跑：`npm run test:file -- src/client/features/tools/shortlinks`（若存在）；`npm run typecheck:force`；`npm run lint:eslint`。

### 11.5 T05 i18n 键

- 读：§2.12。
- 写：`en-US-tools.ts`、`zh-CN-tools.ts`。
- 跑：`npm run i18n:check`、`npm run typecheck:force`。

### 11.6 T06 客户端骨架

- 读：§2.3、§2.11、§2.4；`QrCodeApp` 布局。
- 写：`AddressApp.tsx`、`store.ts`、`api.ts`、视图空壳。
- 跑：`npm run typecheck:force`。

### 11.7 T07 基线门禁

- 跑：`npm run typecheck:force`、`npm run i18n:check`、`npm run lint:eslint`。
- 记录基线结果到台账；不要求全量 `gates:full`。

### 11.8 D01–D04 数据

- 读：§1.2、§5、对应国家在 `script.js` 的行段。
- 写：仅自己的 3 个国家文件。
- 跑：`npm run test:file -- src/shared/tools/address/data`（D05 完成后）；先跑 `npm run typecheck:force`。

### 11.9 D05 数据测试

- 读：§5.3。
- 写：`data.test.ts`。
- 跑：`npm run test:file -- src/shared/tools/address/data`。

### 11.10 E01–E05 引擎

- 读：§2.6；对应参考行段。
- 写：各自 engine 文件 + 测试。
- 跑：`npm run test:file -- src/shared/tools/address/engine`、`npm run typecheck:force`。

### 11.11 W01–W04 Worker

- 读：§2.7–§2.10、§2.9。
- 写：store/shares/export-service/r2/routes。
- 跑：`npm run typecheck:force`；`npm run dev` + 手工调用（curl/浏览器）验证 records/history/settings/exports/share。
- 安全自查：归属校验、zod、限流、R2 headers、分享 404。

### 11.12 C01–C05 客户端

- 读：§2.11、§2.3、§2.4；`QrCodeApp`、`NetworkInfoView` 布局；组件库。
- 写：各自视图/组件。
- 跑：`npm run typecheck:force`、`npm run lint:eslint`、`npm run a11y:check`；浏览器手测各自视图。

### 11.13 V01–V06 收口

- V01 i18n 全量补齐 + `i18n:check`。
- V02 全量定向测试。
- V03 `typecheck:force`、`typecheck:tests:force`、`lint`、`a11y`、`build`。
- V04 浏览器矩阵（§6.3）。
- V05 提交 + 台账更新。
- V06 用户验收。

---

## 12. 任务台账（执行时实时更新）

> 初始状态全部为 `TODO`；`P00` 为审核门禁。执行时每次只允许一个主任务 `DOING`，并行任务在备注标注 wave。完成必须填写提交号与验证证据。

| ID | Wave | 任务 | 依赖 | 文件所有权 | 验收 | 状态 | 提交 | 备注 |
|---|---|---|---|---|---|---|---|---|
| P00 | Gate | 用户审核本计划 | — | — | 用户明确批准 | DONE | — | 2026-12-05 用户批准按默认方案执行 |
| T01 | W0 | 共享类型/常量/字段/校验 | P00 | `shared/tools/address/{types,constants,fields,schemas}.ts`、`data/types.ts`、`data/index.ts` | 类型通过；字段 key 与 i18n 一一对应 | DONE | bf4d8d07b | 冻结契约 |
| T02 | W0 | 模块注册（ToolsApp/store/Sidebar/tests） | T01 | 4 个现有文件 | 路由测试通过；URL/视图深链可用 | DONE | f831b133e | 串行 |
| T03 | W0 | Worker 骨架（DDL/路由挂载/schema 注册） | T01 | `worker/tools/address/schema.ts`、route 空壳、`worker/app.ts`、`worker/db/schema.ts` | typecheck；表可创建 | DONE | a18c538ac | 串行 |
| T04 | W0 | 提取 `countryFlag/countryName` 到 `src/shared/country.ts` | T01 | 新文件 + shortlinks 4–5 处 import | typecheck/lint；shortlinks 无回归 | DONE | bf4d8d07b | 串行；最小改动 |
| T05 | W0 | i18n `tools.address.*` 键 | T01 | 两个 locale tools 文件 | `i18n:check` 通过 | DONE | f831b133e | 串行 |
| T06 | W0 | 客户端骨架（AddressApp/store/api/视图空壳） | T01、T02 | `client/features/tools/address/**` | typecheck；模块可打开 | DONE | f831b133e | 串行 |
| T07 | W0 | 基线门禁记录 | T02–T06 | — | typecheck/i18n/lint 结果记录 | DONE | f831b133e | typecheck/i18n/lint 基线通过 |
| D01 | W1 | 数据：US/CA/GB | T01 | `data/{us,ca,gb}.ts` | 数据非空；typecheck | DONE | bf4d8d07b | 可并行 |
| D02 | W1 | 数据：AU/DE/FR | T01 | `data/{au,de,fr}.ts` | 同上；德/法 native 名 | DONE | bf4d8d07b | 可并行 |
| D03 | W1 | 数据：CN/HK/JP | T01 | `data/{cn,hk,jp}.ts` | 同上；中文/日文名 | DONE | bf4d8d07b | 可并行 |
| D04 | W1 | 数据：SG/TR/RU | T01 | `data/{sg,tr,ru}.ts` | 同上；俄文/土耳其文名 | DONE | bf4d8d07b | 可并行 |
| D05 | W1 | 数据完整性测试 | D01–D04 | `data/data.test.ts` | 152 地区/747 城市断言通过 | DONE | bf4d8d07b | 串行收口 |
| E01 | W2 | RNG + 生成编排 + 地址格式 | T01 | `engine/{random,generate,format}.ts` | 12 国生成测试；确定性 seed | DONE | bf4d8d07b | 可并行 |
| E02 | W2 | 证件号/护照/信用卡 | T01 | `engine/{identity,payment-card}.ts` | 校验位/正则/Luhn 测试 | DONE | bf4d8d07b | 可并行 |
| E03 | W2 | 电话/邮编/邮箱/扩展档案 | T01 | `engine/{phone,postal,email,profile,profile-data}.ts` | 格式测试；字段非空 | DONE | bf4d8d07b | 可并行 |
| E04 | W2 | CSV/JSON/TXT 序列化 | T01 | `engine/export.ts` | 转义/列顺序/BOM 测试 | DONE | bf4d8d07b | 可并行 |
| E05 | W2 | 引擎集成测试 | E01–E04 | `engine/engine.test.ts` | 全量引擎测试通过 | DONE | bf4d8d07b | 串行收口 |
| W01 | W3 | D1 store + 分享快照 | T03 | `worker/tools/address/{store,shares}.ts` | CRUD/裁剪/归属逻辑测试或手测 | DONE | a18c538ac | 可并行 |
| W02 | W3 | records/history/settings/share API | W01 | `worker/routes/tools-address.ts` | 接口手测；zod/限流/404 | DONE | a18c538ac | 可并行 |
| W03 | W3 | 批量导出 + R2 | T03、E04 | `export-service.ts`、`r2.ts`、`routes/tools-address-exports.ts` | 100 条 CSV/JSON/TXT；下载/删除；上限 | DONE | a18c538ac | 可并行 |
| W04 | W3 | 公开分享页 | W01 | `routes/tools-address-public.ts` | 匿名打开；noindex/CSP；敏感字段剔除 | DONE | a18c538ac | 可并行 |
| C01 | W4 | 共享 UI 组件 + api/store | T06、E01、T04 | `components/**`、`api.ts`、`store.ts`、`AddressApp.tsx` | typecheck/lint；组件可复用 | DONE | f831b133e | 串行收口后并行 |
| C02 | W4 | 生成器视图 | C01 | `views/GeneratorView.tsx` | 生成/复制/收藏/分享/导出；三态 | DONE | f831b133e | 可并行 |
| C03 | W4 | 收藏 + 历史视图 | C01 | `views/FavoritesView.tsx`、`views/HistoryView.tsx` | 搜索/筛选/置顶/详情/恢复/清空 | DONE | f831b133e | 可并行 |
| C04 | W4 | 批量 + 设置视图 | C01 | `views/BatchView.tsx`、`views/SettingsView.tsx` | 批量导出/下载/删除；设置持久化 | DONE | f831b133e | 可并行 |
| C05 | W4 | 客户端集成测试 | C01–C04 | `address.test.tsx`（可选） | 关键交互测试通过 | DONE | f831b133e | 串行收口 |
| V01 | W5 | i18n 收尾 | C02–C04 | 两个 locale 文件 | `i18n:check`；无漏键 | DONE | f831b133e | 串行；i18n 28,583 键通过 |
| V02 | W5 | 全量定向测试 | D05、E05、C05 | 测试文件 | 全部通过 | DONE | f831b133e | 串行；地址引擎 25 用例 + 路由 6 用例通过 |
| V03 | W5 | 全量门禁 | V02 | — | typecheck/tests/lint/a11y/build | DONE | f831b133e | 串行；typecheck、typecheck:tests、i18n、eslint、a11y、build 全部通过 |
| V04 | W5 | 浏览器矩阵验收 | V03 | — | §6.3 全部通过；截图/记录 | DONE | f831b133e + 10f85f17f | 桌面/平板、分享页、批量导出、设置持久化已实测；375 视口已在补充验收中由有头 Chrome 实测通过 |
| V05 | W5 | 提交与台账更新 | V04 | — | 提交号/证据/状态齐全 | DONE | bf4d8d07b + a18c538ac + f831b133e + 6b1b50132 + ae6d29ef1 | 串行；数据/引擎、Worker、客户端、计划文档、注释白名单均已提交 |
| V06 | W5 | 用户验收 | V05 | — | 用户确认 | DONE | f831b133e | 结束；用户要求完成全部任务并交付；本轮结束 |
| V07 | W5 | 真机全功能复验与本地化修复 | V06 | `format.ts`、结果/历史/分享页、测试 | 全部真机功能通过；修复 CN 地区名与东亚姓名顺序 | DONE | d607b7b63 | 2026-12-05 补充验收 |
| V08 | W5 | 375px 有头 Chrome 移动端验收 | V07 | `ToolsApp.tsx`、locale | 375×812 单列无溢出；抽屉与返回笔记可用 | DONE | 10f85f17f | 2026-12-05 有头 Chrome + CDP 实测 |

---

## 13. 续作索引（给后续代理）

1. **先看**：本文件 §2.4（类型）、§2.7（表）、§2.9（API）、§2.11（UI）、§12（任务状态）。
2. **不要**：重新通读 `E:\projects\地址生成器站点\script.js` 全文；只按 §9.1 的行号段取样。
3. **不要**：修改文件所有权矩阵之外的中央文件；需要改契约时先停下来报告。
4. **不要**：新增依赖、使用 `localStorage`、原生 `confirm/alert/prompt`、`innerHTML`、`dangerouslySetInnerHTML`。
5. **每次开工**：读任务行 → 读对应 §小节 → 只改授权文件 → 跑指定命令 → 更新台账。
6. **每次收工**：写清楚“做了什么/验证了什么/没验证什么/下一步”。
7. **遇到阻塞**：先查 §8.1 风险与 §9.2 现有实现；仍无法解决再问用户，不要猜测。

---

## 14. 交付验证记录（2026-12-05）

### 14.1 代码门禁

| 命令 | 结果 |
|---|---|
| `npm run typecheck:force` | 通过 |
| `npm run typecheck:tests:force` | 通过 |
| `npm run test:file -- src/shared/tools/address` | 通过：6 文件 / 25 用例 |
| `npm run test:file -- src/client/features/tools/routes.test.ts` | 通过：1 文件 / 6 用例 |
| `npm run i18n:check` | 通过：28,583 个键，en-US/zh-CN 完整且全部被引用 |
| `npm run comments:check` | 通过：45,477 条已登记注释，无未评审注释 |
| `npm run hooks:check` | 通过：1,994 个 effect 均声明依赖 |
| `npm run check:chat-cycles` | 通过：899 个文件无循环依赖 |
| `npm run lint` | 通过：ESLint + Stylelint |
| `npm run a11y:check` | 通过 |
| `npm run build` | 通过：生产构建完成 |

### 14.2 浏览器验收（http://localhost:7712）

- **生成器**：登录后工具箱侧栏出现“地址生成器”；点击生成后结果卡显示姓名、完整地址、基本资料/地址/联系方式/证件测试数据等字段；控制台无错误。
- **收藏 / 历史 / 详情 / 分享**：结果卡“收藏”成功；收藏夹列出已保存地址；详情模态框可打开/关闭；历史记录按日期分组显示；创建 7 天分享链接并自动复制。
- **公开分享页**：匿名打开 `/tools/address/s/<token>`；显示姓名、完整地址、性别、生日、电话、邮箱、职业、公司、教育背景；不出现证件号、信用卡号、密码、安全问题答案、GUID、User-Agent。
- **批量 / 设置**：批量生成 3 条 CSV 导出（2.6 KB）并出现在导出列表，带下载/删除操作；关闭“保存生成历史”并保存后刷新页面，开关保持关闭。
- **响应式**：960px 平板断点下工具箱抽屉可打开并显示地址生成器，生成结果可通过滚动到达；375×812 移动端已通过有头 Chrome + CDP 实测：单列布局、无横向溢出、工具箱抽屉含全部地址子视图、返回笔记按钮可回到 `/`。

### 14.3 实现偏差与补充（相对计划）

1. `GeneratedAddress` 增加 `state` / `stateCode` 展示别名，保证字段 key、导出列与 UI 标签一致。
2. 新增 `DELETE /records`、`DELETE /exports` 批量清空接口，供设置页数据管理。
3. 修正新加坡邮编为 6 位、法国 NIR 为 15 位；其余证件/护照/信用卡算法按参考项目移植。
4. i18n gate 对地址数据、地址格式化和自包含分享页增加内容型中文豁免；React UI 文案仍全部走 locale。
5. 未新增 npm 依赖；复用现有 `chinese-conv/phrase`、`zod`、`zustand`、`lucide-react` 与项目组件。
6. 移动端工具箱头部新增「返回笔记」入口，解决 375px 下只能依赖浏览器后退的问题。

### 14.4 提交记录

- `bf4d8d07b` `feat(tools): 移植12国地址数据与生成引擎`
- `a18c538ac` `feat(tools): 实现地址收藏历史分享与批量导出接口`
- `f831b133e` `feat(tools): 接入地址生成器模块与工作台界面`
- `6b1b50132` `docs(tools): 更新地址生成器计划进度`
- `ae6d29ef1` `chore(tools): 登记地址生成器代码注释`
- `d607b7b63` `fix(tools): 修正地址本地化地区名与东亚姓名顺序`
- `10f85f17f` `feat(tools): 支持移动端工具箱返回笔记`

### 14.5 真机全功能复验（2026-12-05 补充）

在真实浏览器中逐项复验：

| 功能 | 结果 |
|---|---|
| 生成器国家切换 | 中国、日本、德国切换生成通过 |
| 姓名/地区本地化 | **发现并修复**：中国本地语言曾显示 `Inner Mongolia`；中文/日文姓名曾显示西式顺序。修复后中国显示 `吴娟 / 重庆市`，日本显示 `伊藤悠真 / 福岡県` |
| 单字段复制 / 复制全部 | 均出现“已复制”Toast |
| 单条导出 | CSV（含 BOM）、JSON、TXT 实际下载并检查内容正确 |
| 收藏夹 | 搜索、国家筛选、排序、置顶/取消置顶、标签编辑、删除均通过 |
| 历史记录 | 恢复、收藏、单条删除、清空、空态均通过 |
| 批量生成 | 数量 0 报错、3 条预览、CSV/JSON/TXT 创建与下载、删除均通过 |
| 分享 | 1 天创建/撤销、撤销后公开页 404、30 天创建均通过 |
| 设置 | 默认国家/地区、显示模式、字段组、自动历史、保留期、分享有效期、导出格式保存后刷新保持；关闭支付字段组后生成结果不显示支付字段 |
| 数据管理 | 删除全部导出/收藏/历史后对应空态通过；旧分享链接 404 |
| 响应式 | 960px 平板抽屉与生成结果可用；375×812 由有头 Chrome + CDP 实测：`innerWidth=375`、单列、无横向溢出、结果宽 303px、抽屉含全部地址子视图、返回笔记回到 `/` |

本轮发现的本地化问题已修复并提交 `d607b7b63`，修复后引擎测试 26 用例、typecheck、build 均通过。

375px 验收方式：启动有头 Chrome（`--remote-debugging-port=9333`），通过 CDP `Emulation.setDeviceMetricsOverride` 设置 `375×812`、`mobile=true`，实际生成地址并截图；截图位于 `docs/verification/address-mobile-375.png` 与 `docs/verification/address-mobile-375-drawer.png`。移动端返回入口已提交 `10f85f17f`。

---

## 15. 审查整改与扩展交付记录（2026-12-23）

本章对应 `docs/ADDRESS_APP_REVIEW_REPORT_2026-12-23.md` 中 ADDR-001~037 与 Roadmap ①~⑩ 的整改结果。源码注释门禁仍按全仓存量规则处理，本章承担架构约束与运维边界的文档职责。

### 15.1 国家覆盖（32 国）

- 原 22 国：`us ca gb au de fr cn hk jp sg tr ru tw kr it es nl my th ph ar vn`。
- 新增 10 国：`br in id mx za nz ie ch se no`。
- 分组：`americas`（us ca ar br mx）、`europe`（gb de fr it es nl ru ie ch se no）、`asia-pacific`（cn hk tw jp kr sg my th ph vn au in id nz）、`middle-east`（tr）、`africa`（za）。
- 新国家覆盖电话区号与号码规则、邮编规则、证件/护照生成算法、街道与完整地址格式、币种与职业档案，并在 `src/shared/tools/address/data/*.test` / `contract.test.ts` 中执行全国家生成矩阵验证。

### 15.2 合成数据安全边界

- 邮箱统一使用 RFC 2606 保留域 `example.com` / `example.net` / `example.org`，不会投递至真实主体。
- 电话使用各地公开保留/测试号段：US/CA `555-01xx`、GB `7700 900xxx`、AU `5550-xxxx` 等；其余国家使用固定合成前缀并仅做格式模拟。
- 支付字段使用公开测试卡号（如 `4242 4242 4242 4242` 一类沙箱卡号）与固定合成 CVV/有效期，不具备真实支付能力。
- 证件号、护照号、CPF、PAN、NIK、CURP、PPSN、Personnummer 等均为按公开格式模拟生成的合成值，不保证通过任何官方校验，也不对应真实个人。
- 导出默认剔除敏感字段（`ADDRESS_SHARE_EXCLUDED_FIELDS` 8 项）；设置中的“导出包含敏感字段”需用户显式开启。所有生成结果与公开分享页均提示“仅用于测试，切勿用于真实身份、支付或收件”。
- 历史/收藏/分享/导出是个人测试数据，不代表任何真实主体；公开分享页输出 CSP、`X-Robots-Tag: noindex` 与 HTML 转义，并支持 zh / zh-Hant / en 标签。

### 15.3 新增国家或字段检查清单

新增国家：

1. `src/shared/tools/address/types.ts`：扩展 `AddressCountryCode` 联合类型。
2. `src/shared/tools/address/data/<cc>.ts` + `data/index.ts`：提供区域、城市、区县、姓名、街道与邮编池。
3. `constants.ts`：登记 `ADDRESS_COUNTRY_CODES`、分组、国旗/名称与 locale key。
4. `phone.ts` / `postal.ts` / `identity.ts` / `validation.ts`：补充区号、号码/邮编正则、证件生成分支与校验规则。
5. `format.ts` / `profile-data.ts`：补充街道与完整地址格式、币种、职业/公司/教育档案。
6. `locales/en-US.ts` / `locales/zh-CN.ts`：同步国家名称、分组文案与占位符。
7. 测试：更新 `data.test.ts` 期望国家数，并跑通 `contract.test.ts` 的全国家生成矩阵与种子稳定性。

新增字段：

1. `types.ts` 中 `GeneratedAddress`、`AddressFieldKey`。
2. `fields.ts` 字段定义、敏感标记、字段组归属与默认勾选。
3. `engine/generate.ts` 生成逻辑，`engine/format.ts` 文本格式化与 `engine/export.ts` 导出序列化。
4. `constants.ts` 敏感字段清单与导出/分享剔除策略。
5. en/zh locale 字段标签与必要提示，随后运行 `i18n:check`。

### 15.4 批量导出容量与压测记录

- 批量上限 `ADDRESS_LIMITS.maxBatchCount` 为 500；单文件导出上限 `maxExportBytes` 为 8 MB；导出历史最多保留 30 条。
- 桌面 Node/jsdom 环境对 500 条地址生成与序列化的本地基准：CSV 生成 140 ms / 序列化 26 ms / 354,889 B；JSON 54 ms / 35 ms / 770,643 B；SQL 62 ms / 23 ms / 666,090 B；vCard 55 ms / 274 ms / 173,866 B，均远低于 8 MB。
- 说明：以上为桌面 Node 环境测量值，不等同于 Cloudflare Workers 隔离实例的 CPU 实测；线上仍受路由限流（导出 10 次/分钟）与 isolate CPU 预算约束，后续如调高批量上限需在 Workers 环境复测。

### 15.5 限流与运行边界

- 路由写操作 60 次/分钟、读操作 120 次/分钟、导出 10 次/分钟，由 `ADDRESS_LIMITS` 统一常量配置。
- 当前限流为 per-isolate 内存滑动窗口近似，属于单实例维度的防滥用近似而非全局限流；多 isolate 之间存在短暂窗口与独立计数，后续若需严格全局配额应迁移至 Durable Object 或集中存储。该说明替代源码内注释，源码不新增注释以符合 `comments:check` 存量约束。

### 15.6 ADDR / Roadmap 整改对照

- P1（ADDR-001~010）：已修复，覆盖输入校验、合成数据保留号段/域名、路由侧校验、默认敏感字段剔除、生成状态与竞态保护等。
- P2（ADDR-011~030）：已修复，覆盖批量/预览/导出种子与字段组一致、收藏选择与导出、组件可访问性与弹窗交互、日本/法国格式化、缓存优化、记录裁剪批量查询、schema 标签上限与公开页多语言标签；ADDR-030 限流边界见 §15.5。
- P3（ADDR-031~037）：ADDR-031~035 已修复/加固；ADDR-036 由客户端视图测试与 axe 断言覆盖；ADDR-037 由本章 §15.1~15.6 完成。ADDR-032 中 `FavoritesView`（614 行）与 `BatchView`（604 行）已低于 800 行软预算，进一步按域拆分列为后续可选优化。
- Roadmap ①~⑦、⑨、⑩ 已实施：单元号字段、SQL/vCard 导出、配置深链与复制链接、批量上限 500、批量预览卡片/表格/纯文本多视图与一键存收藏、新增 10 国、分享二维码与公开页合成数据提示、文档更新。
- Roadmap ⑧（经纬度）：审查报告明示本阶段不建议实施，保留为后续评估项。
- 验证：共享地址引擎/契约测试、Worker 记录与路由/公开页/导出服务测试、客户端视图测试均通过；`i18n:check`、`a11y:check`、`file-size:check`、类型检查与 ESLint 通过。
