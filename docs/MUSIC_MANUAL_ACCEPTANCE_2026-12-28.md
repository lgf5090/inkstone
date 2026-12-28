# Inkstone 音乐模块手工验收与性能测量步骤（2026-12-28）

本文档对应审查报告 `docs/MUSIC_APP_REVIEW_REPORT_2026-12-27.md` 第 14.1、14.2 节。当执行环境没有 Playwright 测试依赖时，按下列步骤即可在真实浏览器中复现布局、跨源歌单、上传跨页流转、音频播放与安全边界验收。仓库自动化测试与各 ID 对应提交见审查报告末尾的「实施闭环回写」章节。

## 0. 环境准备

1. 服务端环境变量：
   - 默认仅开启 `netease`（恒开启）、`kuwo`、`migu`（默认开启，`MUSIC_ENABLE_KUWO=0` / `MUSIC_ENABLE_MIGU=0` 可关）。
   - QQ 音源默认关闭：在 `.dev.vars` 或部署环境变量中设置 `MUSIC_ENABLE_QQ=1`，并给当前账号在「音乐 → 设置 → 账号与音源」保存 QQ Cookie（公开歌单广场与详情无需 Cookie，但搜索/音质解析建议配置）。酷狗同理为 `MUSIC_ENABLE_KUGOU=1`。
   - 本地开发启动（标准环境）：`npm run dev`（或 `npm run build` 后按项目部署脚本预览）。本机若 `npm/npx` 不可用，可直接调用底层二进制完成类型检查与构建：
     ```powershell
     node --max-old-space-size=8092 node_modules/typescript/bin/tsc -b tsconfig.client.json tsconfig.worker.json tsconfig.tests.json tsconfig.node.json --force --pretty false
     node node_modules/vite/bin/vite.js build
     node node_modules/vite/bin/vite.js build --config vite.blog-runtime.config.ts
     node node_modules/vite/bin/vite.js build --config vite.blog-music.config.ts
     ```
2. 浏览器使用 Chrome/Edge 最新稳定版，先退出其他音乐标签页，确认当前登录账号为 `owner`（另准备一个非 `owner` 的 `member` 账号用于权限核验）。

## 1. FG-17 歌单广场音源切换与能力位不虚标

1. 保持 `MUSIC_ENABLE_QQ` 未开启（或不等于 `'1'`）：
   - 打开 `/music/playlists`。
   - 预期：只显示网易云歌单广场内容，页面不出现「QQ 音乐」歌单源 Tab（歌单分类 Tab 上方没有音源切换条）；直接请求 `/api/music/playlists?source=qq` 应返回非 200（源未启用拒绝）。
2. 设置 `MUSIC_ENABLE_QQ=1` 并重启/重新部署 Worker：
   - 刷新 `/music/playlists`，确认「歌单音源」切换条包含「网易云音乐」与「QQ 音乐」，且不包含「酷我音乐」「咪咕音乐」「酷狗音乐」（这三者的 `playlists` 能力位为 `false`，不虚标）。
   - 点击「QQ 音乐」：分类 Tab 变为 QQ 分类（如「国语」「流行」），列表显示 QQ 歌单封面与标题。
   - 点击「国语」分类 Tab：列表重新加载对应分类歌单。
   - 点击第一张 QQ 歌单卡片：浏览器地址栏变为 `/music/playlist/<数字dissid>?source=qq`，详情页曲目列表加载自 QQ（即便 `<dissid>` 是纯数字，也不应被误判为网易云歌单）。
   - 复制该完整 URL 在新标签页直接打开：仍能正确加载 QQ 歌单详情（深链 `source` 解析生效）。
   - 浏览器控制台执行 `fetch('/api/music/providers').then(r => r.json()).then(d => console.table(d.items.map(x => ({ id: x.id, enabled: x.enabled, playlists: x.capabilities.playlists, albums: x.capabilities.albums, artists: x.capabilities.artists }))))`：核对只有 `netease` 和 `qq` 的 `playlists` 为 `true`。

## 2. 四视口布局、图片与触控目标核验（14.1）

在 Chrome DevTools 设备工具栏（Toggle device toolbar）依次自定义以下四个分辨率，分别打开 `/music/playlists`、`/music/cloud`、`/music/uploads`、`/music/search`：

- `1440×900`（桌面宽屏）
- `1280×800`（桌面常见）
- `768×1024`（平板竖屏）
- `390×844`（手机竖屏，开启移动设备模拟）

每个页面停留加载完成后，在 DevTools Console 执行：

```js
// 1) 横向溢出断言（必须为 true）
console.assert(document.documentElement.scrollWidth <= window.innerWidth,
  'Horizontal overflow', location.pathname, document.documentElement.scrollWidth, window.innerWidth)

// 2) 当前已加载图片无 broken 断言（naturalWidth > 0）
const broken = [...document.images].filter((im) => im.complete && im.naturalWidth === 0).map((im) => im.currentSrc || im.src)
console.log('broken images:', broken)
console.assert(broken.length === 0, 'Broken images found')

// 3) 首屏可见交互控件尺寸统计（WCAG 2.5.8 AA 下限 24x24 CSS px）
const small = [...document.querySelectorAll('button, a[href], [role="button"]')]
  .filter((b) => !b.closest('[aria-hidden="true"]') && !b.classList.contains('sr-only'))
  .filter((b) => { const r = b.getBoundingClientRect(); const visible = r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight; return visible && (r.width < 24 || r.height < 24) })
  .map((b) => ({ text: (b.innerText || b.getAttribute('aria-label') || '').slice(0, 24), rect: b.getBoundingClientRect().toJSON() }))
console.log('controls below 24x24:', small)
```

通过标准：四视口均无 `Horizontal overflow` 断言报错，`broken` 为空；若 `small` 有非空输出，检查是否为文本链接型豁免项或图标按钮尺寸配置问题并记录。

## 3. 慢网络上传跨页面流转与“管理上传”（CLD-04/07/08/10/12）

1. DevTools → Network → 节流（Throttling）选择 Custom → Add，设置 `Download 4 Mbps`、`Upload 3.5 Mbps`、`Latency 150 ms`（约 450 KB/s 上传速率），启用该预设。
2. 准备一个约 3–5 MB 的无版权本地 WAV/MP3 测试音频（无内嵌封面或带小封面均可）。
3. 打开 `/music/uploads`，点击「上传文件」（或将文件拖入页面拖拽区）选择该文件。
4. 观察 2–5 秒：任务行状态进入「上传中」，进度条 `aria-valuenow` 与百分比文本随时间递增。
5. 不等待上传完成，点击左侧音乐导航进入「云盘」（`/music/cloud`），确认页面正常切换，随后点击页面上的「管理上传」按钮。
6. 预期：浏览器回到 `/music/uploads`，同一上传任务仍在队列中且进度未归零、未中断；继续观察直至状态变为完成/`done`（100%）。
7. 回到「云盘」页刷新，确认该文件已出现在云盘文件列表中，大小与源文件一致。
8. 拖文件夹入页补充核验：从文件管理器拖入一个含 ≥ 20 个音频文件的文件夹到 `/music/uploads` 拖拽区，确认页面弹出/更新文件遍历与预览进度，遍历过程中页面可滚动、按钮可点击（主线程不冻结），并提供取消入口。

## 4. 真实音频播放状态检查

1. 关闭慢网络节流（No throttling）。
2. 在「歌单广场」打开网易云歌单，或在「搜索」页点击一首带「免费」标识的歌曲的播放按钮。
3. 预期：底部播放栏显示曲名与封面，播放按钮变为暂停图标，进度条时间从 `00:00` 开始推进。
4. 在 Console 检查实际 `<audio>` 元素：

```js
const audio = document.querySelector('audio')
console.log({ paused: audio?.paused, currentTime: audio?.currentTime, readyState: audio?.readyState })
```

预期（用户点击播放后）：`paused === false` 且间隔 2 秒再次执行 `audio.currentTime` 数值增大。无直链/VIP 歌曲预期展示明确状态提示或进入下一首/换源提示，不出现无限静默挂起。

## 5. 安全与权限边界手工复核（自动化已覆盖，生产联调前抽查）

以下断言已由对应自动化测试文件覆盖，部署到预发后建议再抽查一次响应头与状态码：

- 非白名单 host / 自定义解析域名拒绝、`169.254.169.254` 与 `127.0.0.1` 重定向拒绝：`tests/music-security-*.test.ts`、`tests/music-remediation.test.ts`（以实际文件名为准）。
- 跨 origin 请求头不携带平台 Cookie、官方 CDN 拉流防盗链 Referer 策略：`tests/music-stream-headers.test.ts` 及 `tests/music-*` 内流代理用例。
- 非 `owner` 调用 `PUT /api/music/accounts/:provider/cookie` 以外的全局源/挂载/解析配置接口返回 403：`tests/music-owner-settings-auth.test.ts`。
- Cookie 保存接口返回体不含明文 Cookie（只返回 `status: 'connected'` 与掩码元信息）：`tests/music-account-cookie.test.ts`。
- 登出/会话失效后音乐本地缓存与上传队列敏感信息清理：`src/client/features/music/session-storage.ts` 相关测试。

## 6. 性能预算（14.2）测量方法

报告 14.2 中的数值为建议预算目标而非线上压测结果。在本地或预发环境测量时：

1. 搜索首屏可展示时间：Console 注入 PerformanceObserver 或手工时间戳——在搜索框输入关键词，`performance.mark('search-start')` 放在防抖触发请求前，用 MutationObserver 监听结果行首次插入时 `performance.mark('search-paint'); performance.measure('search-first-paint', 'search-start', 'search-paint')`，连续测 20 次取 P95。
2. 多源搜索整体响应时间：勾选不超过 3 个音源，重复 20 次记录 `performance.getEntriesByType('resource')` 中多源搜索请求持续时间的 P95；人为在代理层延迟 1 个源 9 秒，验证整页不被该慢源拖死（单源超时截断生效）。
3. 点播首音延迟：对已解析直链调用 `audio.play()` 前记录 `t0`，监听 `playing` 事件记录 `t1 - t0`，冷启动连测 10 次取中位数。
4. 上传队列进度 UI 刷新频率：上传大文件时在 Performance 面板录制 10 秒，观察 React commit / style recalculation 频率是否在 10–20 FPS（约 50–100ms 一次节流）范围内。
