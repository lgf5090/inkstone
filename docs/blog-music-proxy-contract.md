# 博客公开音乐媒体代理契约（`/_blog/music/*` → `/api/blog/music/*`）

本文档定义 Inkstone 主站 Worker 与外部博客前端 Worker 之间代理公开音乐音频/封面的强制契约，代码锚点为：

- 上游路由挂载：`src/worker/app.ts` 将 `blogPublicRoutes` 挂在 `/api/blog`（`blogPublicResourceRoutes` 提供 `/music/audio/:trackId` 与 `/music/cover/:trackId`，统一经 `requireBlogProxy` 鉴权）。
- 公开地址生成与 token 签发：`src/worker/blog/music-library.ts`（`resolvePublicBlogMusic` 输出形如 `/_blog/music/audio/<trackId>?t=<HMAC>` 的地址）。
- 实时校验与流式输出：`src/worker/blog/public-resource-routes.ts`（`publicMusicTrack`、`serveMusicStream`）。

## 1. 路径与鉴权映射

| 浏览器请求地址（外部博客域名） | 上游 Worker 请求地址 | 必须携带的请求头 |
| --- | --- | --- |
| `GET\|HEAD /_blog/music/audio/<trackId>?t=<token>` | `GET\|HEAD https://<主站 origin>/api/blog/music/audio/<trackId>?t=<token>` | `x-blog-proxy-key: <BLOG_PROXY_KEY>` |
| `GET\|HEAD /_blog/music/cover/<trackId>?t=<token>` | `GET\|HEAD https://<主站 origin>/api/blog/music/cover/<trackId>?t=<token>` | `x-blog-proxy-key: <BLOG_PROXY_KEY>` |

- 查询参数 `t` 是访问令牌，**必须原样保留**，禁止丢弃、重排编码后截断或写入代理访问日志明文（日志需脱敏 query）。
- `x-blog-proxy-key` 只允许在服务端 Worker→Worker 请求头中发送，严禁输出到浏览器 HTML/JS/响应头。
- 上游响应中的 `Set-Cookie`、`Authorization` 等内部头不向外透传；媒体响应仅透传白名单媒体头：`Content-Type`、`Content-Length`、`Content-Range`、`Accept-Ranges`、`ETag`、`Cache-Control`、`Content-Disposition`、`X-Content-Type-Options`。

## 2. Range、条件请求与流式转发（禁止整包缓冲）

- 浏览器带 `Range: bytes=...` 时，代理**必须原样转发**该 `Range` 头到上游，并把上游 `206 Partial Content` 与 `Content-Range` 原样返回浏览器。
- 浏览器带 `If-None-Match` 时同样原样转发；上游返回 `304 Not Modified` 时保留 `ETag` 与 `Cache-Control`，不携带响应体。
- 非法 Range 上游返回 `416` 与 `Content-Range: bytes */<size>`，代理原样透传状态与头。
- 代理必须以流（stream/pipe）方式转发响应体，不得把整首音频 `arrayBuffer()` 读进内存再返回；禁止在代理层解压或转码音频字节（否则字节偏移与 `Content-Range` 失配导致播放器损坏/卡顿）。

## 3. 缓存规则（严禁共享缓存串号或超期缓存令牌响应）

- 上游所有带 `t` 的音频与封面响应均返回 `Cache-Control: private, max-age=0, must-revalidate`（含 `304`）。
- 代理与 CDN **不得**把这些响应改成 `public` 或 `s-maxage` 存入共享缓存，也不得按「去掉 query 的 URL」做缓存键——不同 token/曲目必须严格隔离，推荐代理层对 `/music/*` 完全绕过共享缓存（`cf: { cacheEverything: false }` 或等效配置），仅由访客浏览器私有缓存并按 ETag 重验证。
- `/api/blog/site` 与公开页面即使被 CDN 短时缓存了旧的曲目列表与 token 地址也不会泄露已撤销内容：上游在**每次媒体请求时实时**校验当前音乐集成是否启用、公开范围配置版本 `v` 是否一致、曲目是否仍在当前歌单/曲库范围内且 `deleted_at IS NULL`、是否有 `r2_key`。

## 4. 撤销即时生效语义与限流要求

以下任一操作发生后，旧 token **无需等待 2 小时 TTL 到期**，下一次媒体请求立即被拒（403 或 404）：

1. 曲目被移入回收站（软删 `deleted_at` 非空）或物理删除、R2 原始字节移除。
2. 曲目被移出公开歌单（`libraryScope = 'playlist'`），或公开配置从 `'all'` 切到指定歌单导致 token 内嵌 `v` 版本不再匹配。
3. 音乐集成关闭或切换为非 `library` 来源（上游直接返回 404）。
4. HMAC secret（`BLOG_UNLOCK_SECRET` 或 `BLOG_PROXY_KEY`）轮换后旧签名立即失效。

代理层额外要求：

- **按访客 IP 限流**：外部代理应配置每 IP 每分钟请求预算（建议封面/音频元数据与 Range 分开计数，例如每 IP 每分钟音频/封面合计 ≤ 300 次并带 `Retry-After` 返回 429），防止单个客户端并发刷爆上游 R2 读取与 D1 查询。
- 上游主站对未通过 `requireBlogProxy` 或 token 校验的请求直接返回 403/404 且不读取 R2 字节；代理不得为未带合法 `t` 参数的浏览器请求自行补发内部 token 或绕过主站 HMAC 校验。

## 5. 可验证测试

契约由 `tests/music-audit-blog-public-music.test.ts` 自动验证：测试将真实 `blogPublicRoutes` 挂载在 `/api/blog`，按第 1 节映射把生成的 `/_blog/...` 地址转换为 `/api/blog/...` 并用 `x-blog-proxy-key` 请求，覆盖软删过滤、移出歌单/改范围/关闭集成立即撤销旧 token、代理 key 拒绝匿名访问、`Range` 206 与 `Content-Range` 透传、`Cache-Control: private` 以及封面 ETag 304 缓存头保留。
