# Music 模块修复总计划

- 分支：`fix/music-remediation`
- 基线：`9d8ef2bdd025cc2dddaf9ea50c5db294a779a4f9`
- 开始日期：2026-11-28
- 状态：执行中（功能实现完成，F05 真机投屏验收受设备阻塞）
- 约束：遵循 `AGENTS.md`；每个工作包完成后运行相关测试/门禁、外部浏览器验证、提交 commit，并实时更新本表。

## 完成审计（2026-11-29）

- [x] 独立 worktree/分支：`fix/music-remediation` 的 merge-base 与基线 `9d8ef2bdd025cc2dddaf9ea50c5db294a779a4f9` 完全一致，基线以后共有 105 个提交，工作区干净。
- [x] 确认任务覆盖：任务账本 M01–M64 与 F01–F25 均已实现并提交；F05 真机硬件验收作为用户明确接受的例外保留 WIP，没有其他 TODO/未完成项。
- [x] 审计报告与附件整合：主仓 `reports/music-app-audit-plan-2026-11-25.md` 的 63 个既有 M 编号（M50 原本缺号）全部进入账本；附件 §13 的 confirmed 功能缺口逐项映射到 F02/F03/F05–F07/F09–F11/F15–F22，`any=0` 为无需修复结论，无遗漏确认项。
- [x] 逐任务提交与计划同步：每个工作包均有对应提交，版本化计划持续记录提交、验证证据和后续阻塞。
- [x] 自动门禁：状态 UI 前音乐全套 87 文件 / 753 用例单次全绿；新增 2 项状态 UI 测试后，全套两次分别仅命中已知分享限流 flake、以及分享限流 + 云盘对话框 i18n hook 超时，失败文件隔离复跑 25/25 通过，结合其余 85 文件全套通过覆盖最新 755 项。生产/测试类型、完整 ESLint、i18n、comments、hooks、a11y、Stylelint、生产构建与生产依赖审计均有通过证据。
- [x] 外部浏览器验收：1440/768/375 烟雾矩阵与 F15/F17/F18/F20/F22/F24 关键交互已验；F05 的取消、状态事件与同元素换源通道已用真实 Chrome + 明确标注的模拟状态验证。
- [x] F05 真机接收设备验收例外：用户于合并前明确接受当前硬件缺口；Chrome 内部媒体路由页在用户交互和 mDNS 启动后仍为 `available_sinks={}`、`discovered_sinks={}`、`castStatus=[]`，因此不宣称真机投屏通过。
- 结论：按用户确认的合并范围，全部实现、验证与合并工作已完成；F05 真机硬件验收作为已接受例外保留 WIP。
- test 合并解析：合并提交 `406843e46`；保留 test 分支迁移 480–520，将音乐分支迁移 480–493 顺延为 521–534；Worker 定时任务合并双方 tick，注释白名单保留双方条目。迁移/收敛/路由 55 项测试通过；合并后音乐全套 87 文件 / 755 用例全绿。
- 最终合并态回归：GitHub 分支合并完成后，音乐全套再次 87 文件 / 755 用例全绿，生产构建、测试类型、i18n 27,567 键、comments 45,321 条、hooks 1,892 处、a11y、Stylelint 均通过；最终合并冲突文件与音乐范围 ESLint 通过。完整 ESLint 在并发资源竞争下超时，已停止且未伪报通过。

## 执行顺序

1. WP0：基线与回归测试。
2. WP1：音源、Provider 预算、凭据与上游资源边界。
3. WP2：配额、上传、下载与分片内存状态机。
4. WP3：D1 批量、搜索与索引。
5. WP4：播放器竞态、HEAD 与 MediaSession。
6. WP5：历史统计与队列持久化。
7. WP6：设置、乐观更新与编辑同步。
8. WP7：分页、播放全部、备份与续传。
9. WP8：云盘、歌词与评论交互。
10. WP9：分包、虚拟化、缓存与 Worker 查询预算。
11. WP10：公开入口、去重、兼容层与规范清理。
12. WP11：核心产品增强（预加载、离线、统一搜索等）。
13. WP12：最终全量门禁、外部浏览器矩阵与收尾。

## 任务账本

| ID | 优先级 | 任务 | 状态 | 完成提交 |
|---|---|---|---|---|
| M01 | P1 | 外部 upstream 禁止完整 Cookie 进入 URL | DONE | 3fe0e3d22 |
| M02 | P1 | 修复切歌旧音频与旧 ended 竞态 | DONE | 5be951718 |
| M03 | P1 | 播放中 403/过期 URL 同曲刷新续播 | DONE | 5be951718 |
| M04 | P1 | 设置加载完成前禁止保存，避免整文档覆盖 | DONE | d5d4d6e5a |
| M05 | P1 | 助手客户端效果串行执行 | DONE | 5be951718 |
| M06 | P1 | 上传完成锁冲突可恢复，不遗留 multipart | DONE | d06a8f5c7 |
| M07 | P1 | 封面写入纳入配额 lease | DONE | d9e5db0c3 |
| M08 | P1 | 分享限流规范化 key、可信 IP、防降级绕过 | DONE | 3fe0e3d22 |
| M09 | P1 | 外部 upstream 响应体上限与流式读取 | DONE | 3fe0e3d22 |
| M10 | P1 | 100 首批量 upsert 改为批量 D1 写入 | DONE | d9e5db0c3 |
| M11 | P1 | 云盘媒体文件名死点击修复 | DONE | 4deca8cef |
| M12 | P1 | 专辑详情分页真实生效 | DONE | 130e061b4 |
| M13 | P1 | 大歌单播放全部覆盖全分页 | DONE | 130e061b4 |
| M14 | P1 | 云盘上传取消与旧目标隔离 | DONE | 4deca8cef |
| M15 | P1 | 历史搜索遵守 D1 LIKE 50 字节限制 | DONE | d9e5db0c3 |
| M16 | P1 | 上传队列移出页面并支持续传/取消 | DONE | 130e061b4 + 4ca960cd8 |
| M17 | P1 | 备份恢复保留播放列表封面关联 | DONE | 130e061b4 |
| M18 | P1 | 删除轨道与下载完成竞态 | DONE | d06a8f5c7 + d9e5db0c3 |
| M19 | P2 | 暂停游标不占下载并发槽 | DONE | d06a8f5c7 |
| M20 | P2 | 超期下载游标清理时 abort multipart | DONE | d06a8f5c7 |
| M21 | P2 | 历史与 R2 对象列表游标分页 | DONE | 16dfe21f9 |
| M22 | P2 | 查询取消与搜索结果 key 校验 | DONE | 16dfe21f9 |
| M23 | P2 | 乐观更新逐项回滚与批量删除刷新 | DONE | 16dfe21f9 |
| M24 | P2 | MediaSession 播放位置持续更新 | DONE | 5be951718 |
| M25 | P2 | 大队列窗口化渲染 | DONE | c35d86486 + 71eb4df0c + 3669d4eb5 |
| M26 | P2 | MusicApp 页面级懒加载 | DONE | fafbc57aa |
| M27 | P2 | LRC offset、AI 补译、YRC 导出 | DONE | c251754ef |
| M28 | P2 | 编辑当前曲同步播放器与 MediaSession | DONE | d5d4d6e5a |
| M29 | P2 | FullLyrics 评论跳转可见 | DONE | 4deca8cef |
| M30 | P2 | MV 与音乐播放互斥 | DONE | 4deca8cef |
| M31 | P2 | M3U 导出转义换行 | DONE | 4deca8cef |
| M32 | P2 | 远程封面同源代理与 Alist token 清理 | DONE | 4deca8cef |
| M33 | P2 | 账号/分享错误不再伪装成未连接或不存在 | DONE | d5d4d6e5a + 4deca8cef |
| M34 | P2 | 艺人动态加载更多 generation 隔离 | DONE | 4deca8cef |
| M35 | P2 | 空上传远端清理失败可观测 | DONE | fafbc57aa |
| M36 | P2 | 助手补齐队列/打开效果生产者 | DONE | f73a77e19 |
| M37 | P2 | 下载格式明确源格式或真实转码边界 | DONE | 5b267e161 |
| M38 | P2 | 历史聚合表、阈值/Cron 裁剪与跨年统计 | DONE | 5b267e161 |
| M39 | P3 | 收敛 5 处直接 fetch 与请求错误语义 | DONE | e6e7abb36 |
| M40 | P3 | player store 与 UI toast 解耦 | DONE | 29cda5195 |
| M41 | P3 | 静默 catch/回滚日志与不可达分支清理 | DONE | c251754ef |
| M42 | P3 | 逐曲 source override 补完或删除死链路 | DONE | 5b267e161 |
| M43 | P3 | listbox/table ARIA 与焦点模型 | DONE | 4deca8cef |
| M44 | P3 | 静态颜色/阴影迁入设计令牌 | DONE | c251754ef |
| M45 | P3 | 拆分超大模块职责 | DONE | f3ce56c38 + cd0c546a1 + 47bc5a9fd |
| M46 | P1 | sourcePriority 按顺序解析并支持回退 | DONE | 3fe0e3d22 + d06a8f5c7 |
| M47 | P1 | 有效播放阈值、时长/完播补报、服务端去重 | DONE | 5be951718 + 5b267e161 |
| M48 | P1 | 超过 500 首队列不恢复旧快照 | DONE | 5be951718 |
| M49 | P2 | 艺人搜索不使用 JSON 原文 LIKE | DONE | d9e5db0c3 |
| M51 | P2 | 上传初始化预留进行中字节 | DONE | d06a8f5c7 |
| M52 | P1 | Provider 工厂统一与 AI/播放预算计量 | DONE | 3fe0e3d22 |
| M53 | P1 | 64 MiB 分片改小或流式上传 | DONE | d06a8f5c7 |
| M54 | P2 | 在线 Range 合并 D1 读取并延迟解密 | DONE | d9e5db0c3 |
| M55 | P2 | 自定义 resolver 短 TTL 缓存与并发合并 | DONE | 3fe0e3d22 + d9e5db0c3 |
| M56 | P2 | 起播 HEAD 短超时并继续 GET | DONE | 29cda5195 |
| M57 | P2 | 历史 playedAt 禁止未来挤占 | DONE | d9e5db0c3 |
| M58 | P2 | 补齐/删除重复索引并更新清单 | DONE | d9e5db0c3 |
| M59 | P2 | 分享 DO 逐 key/分片与 fallback 不全清 | DONE | 3fe0e3d22 |
| M60 | P2 | 首页并行请求与公共目录缓存 | DONE | fafbc57aa |
| M61 | P2 | 媒体 host/封面代理滥用面收敛 | DONE | 3fe0e3d22 + d9e5db0c3 |
| M62 | P2 | 封面 304 使用 head/条件读取 | DONE | d9e5db0c3 |
| M63 | P3 | 兼容字段/旧 URL/零调用端点 deprecation | DONE | ab415702d |
| M64 | P3 | 消除反向依赖并去重 Provider/加密/重定向/MIME | DONE | 3fe0e3d22 + 8d0fcf9a2 |
| F01 | P2 | 下一首预加载与 gapless | DONE | f9aab9da6 + 4b30fe33e |
| F02 | P2 | crossfade | DONE | 47d5e033c |
| F03 | P2 | 浏览器离线音乐库 | DONE | 2d4b358b5 |
| F04 | P2 | 跨设备播放接续 | DONE | 1e093a114 |
| F05 | P2 | Remote Playback 投屏 | WIP | 633de0c45 + 0c826fe70 + afdfbe371 + b5ebc88f5 + 3a13f6070（代码完成；取消、重复 prompt、错误文案、断开预加载恢复、切歌元素保留与连接状态 UI 已修复；Chrome 158 实测 audio.remote 可用，但无真实投屏设备，真机验收仍待做） |
| F06 | P2 | seek/静音快捷键与全局生效 | DONE | 5aff08287 |
| F07 | P2 | 本地曲目 ReplayGain/R128 | DONE | 667afe282 |
| F08 | P2 | 多平台歌单文本导入 | DONE | 5aff08287 |
| F09 | P2 | 智能歌单 | DONE | 6466725c8 |
| F10 | P2 | 歌单文件夹 | DONE | dc9f0d066 |
| F11 | P2 | 协作歌单 | DONE | af217b87a |
| F12 | P2 | 批量标签编辑/重复合并 | DONE | f9aab9da6 + 9f8036e0f |
| F13 | P2 | 上传曲目在线歌词匹配 | DONE | f9aab9da6 |
| F14 | P2 | 周/总排行与年度报告 | DONE | 97d7a1978 |
| F15 | P2 | 相似歌曲/歌单/歌手 | DONE | 8543175a2 + 50b72c5 |
| F16 | P2 | 本地历史推荐 | DONE | 5aff08287 |
| F17 | P3 | Last.fm/ListenBrainz scrobble | DONE | 54fc0a090 |
| F18 | P3 | 评论发布/回复 | DONE | eef5cdb59 |
| F19 | P3 | 歌词海报 | DONE | 5aff08287 |
| F20 | P3 | 一起听 | DONE | db773125d |
| F21 | P2 | 播客云端单集进度/标记已听 | DONE | 44db4b1a3 + 86138d09a |
| F22 | P2 | 播客更新提醒/自动缓存 | DONE | 6e74f5ada |
| F23 | P2 | MV 下载/上下首 | DONE | f9aab9da6 |
| F24 | P2 | 云盘移动/重命名/回收站 | DONE | df1aae4e3 |
| F25 | P2 | 重复文件检测/健康扫描 | DONE | 5aff08287 |

## 工作包定义

### WP0 基线

- [x] 安装锁定依赖，记录 Node/npm 版本。
- [x] 运行音乐 52 文件专项测试与类型检查。
- [x] 建立可重复的外部浏览器验证脚本。

### WP1 安全与音源

- [x] M01/M08/M09/M46/M51/M59/M61。
- [x] 验证 Cookie 不出 URL、official-first 不调用 custom、预算统一、限流不可绕过。

### WP2 存储状态机

- [x] M06/M07/M18/M19/M20/M51/M53。
- [x] 验证并发完成、配额、暂停/恢复、64 MiB 分片内存。

### WP3 D1 与索引

- [x] M10/M15/M49/M53/M57/M58。
- [x] 验证 Free 50 query、LIKE 50 bytes、JSON 搜索、EXPLAIN。

### WP4 播放器

- [x] M02/M03/M05/M24/M30/M48/M55。
- [x] 验证单音频、旧事件隔离、同曲 403 续播、效果顺序、MediaSession。

### WP5 历史统计

- [x] M38/M47。
- [x] 验证短播不计、完播补报、去重、跨年聚合。

### WP6 设置与编辑

- [x] M04/M23/M28。
- [x] 验证慢 GET、并发失败、编辑同步。

### WP7 数据可达

- [x] M12/M13/M16/M17/M21。
- [x] 验证 57/101/1000 首、501 对象、续传、备份封面。

### WP8 交互

- [x] M11/M14/M22/M25/M26/M27/M29/M31/M32/M33/M34/M35/M36/M37/M43/M44。
- [x] 外部浏览器验证桌面/平板/手机、键盘、歌词、云盘。

### WP9 性能

- [x] M55/M60。
- [x] 验证 Range 查询、cache hit、首页请求、chunk 体积。

### WP10 规范

- [x] M39/M40/M41/M42/M45/M62/M63。
- [x] 公开入口、去重、deprecation、死代码与反向依赖清理。

### WP11 产品增强

- [x] F01–F25 除 F05 外全部实现；F05 代码完成，真实投屏设备验收保持 WIP。
- [x] 每项均有自动测试或可重复浏览器验收。

### WP12 收尾

- [x] 全量类型、测试类型、音乐测试、跨模块守护、i18n/comments/hooks/a11y、build、npm audit。
- [x] 外部浏览器 375/768/1440 与核心交互矩阵。
- [x] 所有可实现任务状态更新为 DONE，记录提交与验证证据；F05 硬件阻塞单独保留 WIP。

### F05 真机验收清单（待真实接收设备）

- [ ] 浏览器与真实 Chromecast/AirPlay/Remote Playback 接收设备处于同一网络，系统设备选择器能列出该设备。
- [ ] 播放一首有效曲目，点击投屏入口并选择设备，`audio.remote.state` 变为 `connected`，接收设备实际发声。
- [ ] 在接收设备上验证暂停/继续、seek、音量与静音；返回本地后状态与界面一致。
- [ ] 队列至少两首，验证手动下一首、上一首和自然播完均保持远端会话，曲名与接收设备播放内容一致。
- [ ] 验证 EQ/响度归一化开启与关闭两种情况；若浏览器限制 Web Audio 与远端播放共用，界面必须明确降级而非无声。
- [ ] 断开远端后本地继续播放，下一首预加载与无缝/交叉淡化恢复；无重复播放、错误 Toast 或页面异常。
- [ ] 在 1440/768/375 三种宽度重复关键路径并保存截图，确认无横向溢出。

## 执行日志

- `8e67a54d5`：建立任务账本；基线音乐 53 文件 / 486 用例通过。
- `3fe0e3d22`：WP1 音源顺序、Cookie header、响应上限、Provider 预算、分享限流与通用 limiter；9 个定点测试文件 / 128 用例通过，Worker/client/tests TypeScript 通过。
- `d5d4d6e5a`：WP6 设置加载竞态、账号错误三态与当前曲编辑同步；5 个定点测试文件 / 39 用例通过。
- `130e061b4`：WP7 专辑分页、歌单全量播放、上传续传与备份 v3 封面；5 个定点测试文件 / 44 用例通过。
- `4deca8cef`：WP8 云盘死点击、上传隔离、搜索 key、评论跳转、MV 互斥、M3U 与 ARIA；6 个定点测试文件 / 42 用例通过。
- `d06a8f5c7`：WP2 上传配额/完成锁、下载暂停饥饿/超期清理与 8 MiB 分片；3 个定点测试文件通过。
- `d9e5db0c3`：WP3 批量 upsert、艺人/LIKE 搜索、封面配额、Range 单查询、304 与索引迁移；6 个定点测试文件通过。
- `5be951718`：WP4 切歌 generation、同曲刷新、MediaSession、大队列快照与助手效果串行；音乐全套 58 文件 / 533 用例通过。
- `5b267e161`：WP5 有效播放、30 秒去重、按日聚合/热力图、迁移 522 与逐曲音源；类型检查与音乐全套通过。
- `c251754ef`：WP8 歌词 offset/补译/YRC、设计令牌与静默失败日志；歌词测试通过。
- `fafbc57aa`：WP9 页面懒加载、公共目录缓存与空上传清理日志；音乐全套通过。
- `16dfe21f9`：WP7/WP8 历史与 R2 分页、搜索 AbortSignal、逐项乐观回滚与批量删除部分成功刷新；相关客户端测试通过。
- `f73a77e19`：WP8 助手 music_queue/music_open 生产者、双语标签与注释白名单；2 文件 / 21 用例通过。
- `4ca960cd8`：WP7/WP8 上传队列迁入模块 store，页面卸载不取消传输或丢失批量进度；上传页 3 用例与联合 46 用例通过，ESLint 通过。
- `c35d86486`：WP8 大队列窗口化，保留当前曲滚动、列表语义与跨窗口键盘焦点；5 个窗口化用例及联合 46 用例通过，ESLint/Stylelint 通过。
- `e6e7abb36`：WP10 音乐 fetch 全部收敛到 API 层，纯文本错误详情统一脱敏；补齐历史分页与批量删除类型契约，85 个音乐回归与 15 个 API 错误用例通过，完整 tsc -b 通过。
- `29cda5195`：WP4/WP10 播放器提示改由展示层订阅，HEAD 探针 1.5 秒超时后继续起播；播放器 25 用例通过，完整 tsc -b 与 ESLint 通过。
- `ab415702d`：WP10 兼容表面弃用治理；健康检查字段、旧 URL 与 4 个当前确认无调用的端点给出 2027-03-31 移除窗口，路由/云盘 56 用例通过。
- `8d0fcf9a2`：WP10 重定向循环与封面 MIME 去重；Provider/limiter 已在 3fe0e3d22 统一，网易加密当前只有 crypto.ts 一个实现；封面/上传/公开博客 28 用例、重定向 3 用例及流/云盘 57 用例通过。
- `f3ce56c38`：WP10 备份拆为纯 codec 与 D1/SQL 编排，backup.ts 1468→476 行；23 个备份用例通过，SQL 文本与顺序保持不变。
- `cd0c546a1`：WP10 云盘页拆为页面编排、来源面板、选择与传输模块，CloudDrivePage 1179→482 行；13 个回归用例通过，ESLint 与客户端类型检查通过。
- `71eb4df0c`：WP8 真实浏览器发现隐藏队列打开后未定位当前曲；改为视口可见时重定位，6 个窗口化用例通过。
- `3669d4eb5`：WP8 继续修复抽屉无滚动容器与 flex 占位压缩；外部 Chrome 实测 5000 首仅挂载 30 行，当前第 2500 首可见，scrollHeight 250018px。
- `5aff08287`：WP11 完成 F06/F08/F16/F19/F25：全局 seek/静音、歌单文本导入、本地历史推荐、歌词海报与健康扫描；外部 Chrome 验证 seek 10s→15s、5000 首队列当前曲可见及海报 PNG 下载，相关自动测试与完整 tsc -b 通过。
- `f9aab9da6`：WP11 完成 F13/F23，F01/F12 部分完成：下一首预加载、批量标签编辑、本地曲在线歌词匹配、MV 上下首/下载；生产与测试类型、64 文件/570 用例（三分片）、29 个跨层守护、i18n/comments/hooks/a11y/ESLint/Stylelint、npm audit 与生产构建均通过。
- `97d7a1978`：WP11 完成 F14：按周/年/全部历史生成收听报告，按需分页读取最多 5000 条；外部 Chrome 验证报告展开、3 次播放/9 分钟/2 首去重曲目与截图，类型、构建、i18n/hooks/a11y/comments 通过。
- `633de0c45`：WP11 F05 代码完成：播放栏与全局悬浮播放器按 Remote Playback API 能力显示投屏入口；8 个音频引擎用例、类型、构建与静态门禁通过，真实投屏设备验收仍待做。
- `9f8036e0f`：WP11 完成 F12：批量编辑后新增重复曲目安全合并，重映射歌单/收藏/历史/每日统计并拒绝活动下载；存储、路由与确认流程测试通过，类型、构建和静态门禁通过。最终音乐套件三分片共 67 文件 / 578 用例全部通过。
- `6466725c8`：WP11 完成 F09：服务端智能歌单规则持久化、迁移 523、个人曲库创建/展开/删除与自动筛选；外部 Chrome 验证面板展开及曲目加载，精确过滤由界面测试锁定；类型、构建、schema 与静态门禁通过。
- `44db4b1a3` + `86138d09a`：WP11 完成 F21：播客单集云端进度、续播、10 秒定期保存与临近完成已听标记；存储/路由/界面测试、类型、构建和静态门禁通过。
- `1e093a114`：WP11 完成 F04：迁移 525 按账号保存当前曲目与位置，全局播放器每 10 秒同步并在切歌/暂停/卸载时补写，首页继续播放卡片按保存偏移显式起播；76 项相关测试、生产/测试类型、i18n/comments/hooks/a11y/ESLint/Stylelint 与生产构建通过。外部 Chrome 验证 375/768/1440 卡片布局，使用支持 Range 的本地 WAV 实测从 0:42 起播、播放中进度回写至 0:50。
- `4b30fe33e`：WP11 完成 F01：下一首提前解析流信息并预热，曲末前由音频时钟触发可提交交接，暂停/切歌/队列变化/远端播放取消候选；EQ 改为按元素独立声部链。43 项音频/播放器/电台测试、生产与测试类型、静态门禁和生产构建通过。外部 Chrome 以两段 Range WAV 和 Web Audio 分析分支实测双 EQ 声部、候选不重新加载、交接窗口最长静音 25ms；按 best-effort 无缝交接记录，不宣称采样级零误差。
- `47d5e033c`：WP11 完成 F02：新增无缝/交叉淡化/关闭三种本地切换模式与 2–12 秒淡化时长，双声部余弦增益曲线支持暂停、静音、倍速和停止时取消；54 项音频/播放器/设置/电台测试、生产与测试类型、静态门禁和生产构建通过。外部 Chrome 验证设置页控件，并以 2 秒配置实测 1886.5ms 声部重叠、交接窗口静音 0ms、EQ 双声部且无页面异常。
- `2d4b358b5`：WP11 完成 F03：新增按账号隔离的 IndexedDB 离线音频库，流式校验 MIME/签名/试听/大小并计算 SHA-256，播放器优先本地 object URL，本地曲库提供保存、筛选、置顶、导出、删除与持久存储入口，音乐模块纳入 SW 核心壳；51 项离线/播放器/设置测试、26 项 SW 测试、生产与测试类型、静态门禁和客户端/运行时构建通过。生产 Worker + 外部 Chrome 实测在线保存 960,044 字节 WAV，断网冷重载后播放、seek 至 15 秒、导出和删除成功，流媒体网络请求为 0，375/768/1440 截图正常。
- `667afe282`：WP11 完成 F07：解析 ReplayGain/R128 标签，迁移 526–528 持久化增益、峰值与来源，上传/云盘/备份全链路携带并在服务端限幅；本地归一化不使用供应商 +4 dB 预增。122 项相关测试、67 项复跑回归、迁移账本 12 项、生产/测试类型、静态门禁与生产构建通过。生产 Worker + 外部 Chrome 实测 -6 dB 对应 GainNode 0.501187、本地播放无 HEAD，刷新后 gainDb/peak/source/normalize 全部保留且会话与页面路径正常。
- `dc9f0d066`：WP11 完成 F10：新增单层歌单文件夹，迁移 529–531 建表、归属列与索引；文件夹 API 校验租户归属，删除只把歌单退回未分类，备份升级 v4并兼容 1/2/3。定点 156 项、修正夹具后 46 项、生产/测试类型、i18n/comments/hooks/a11y/ESLint/Stylelint 与生产构建通过；全量音乐套件最终 74 文件 / 622 用例通过（首次仅 60 秒限流窗口边界 flake，重跑全绿）。生产 Worker + 外部 Chrome 实测新建两个文件夹、歌单创建到指定文件夹、编辑移动到另一文件夹、移回未分类、删除文件夹后歌单仍存在，1440/768/375 宽度均无横向溢出且无页面异常。
- `af217b87a`：WP11 完成 F11：新增 owner/editor 协作歌单、用户名邀请与接受/拒绝/离开、成员管理和侧栏邀请；共享曲目按成员权限读取，播放使用编辑者自己的 Provider 凭据，公开分享仍只读，备份不复制协作关系，迁移 532 补共享曲目查询索引。定点 129 项、迁移账本 12 项、生产/测试类型、i18n/comments/hooks/a11y/ESLint/Stylelint、npm audit 与生产构建通过；全量音乐套件 75 文件 / 636 用例通过。生产 Worker + 外部 Chrome 双账号实测邀请接受、editor 添加曲目后 owner 可见、editor 移除、owner 移除协作者后 editor 立即 404 且侧栏链接消失，1440/768/375 无横向溢出；Provider 推荐页上游不可用已明确显示错误，未冒充本地协作数据。
- `8543175a2`：WP11 完成 F15：新增本地可解释相似曲目、歌手与歌单推荐，覆盖首页、歌手页、歌单页和正在播放侧栏；曲目按艺人/专辑/标题/共同收听上下文评分，歌单按共享曲目与艺人评分，历史同次数时按实际收听时间而非元数据编辑时间排序。13 项定点测试、生产构建与 F15 文件 ESLint 通过；此前全量音乐套件 76 文件通过。生产 Worker + 外部 Chrome 实测首页显示同艺人/同专辑原因、点击推荐进入播放、歌单页只推荐共享曲目的歌单且排除无关歌单，1440/768/375 无横向溢出、无页面异常。
- `50b72c5`：F15 浏览器复验发现 768px 正在播放窄侧栏的相似曲目双列过窄，文字逐字竖排；改为仅超宽屏双列。最终构建后外部 Chrome 复测 768px 为完整单行卡片，1440/768/375 无横向溢出。
- `eef5cdb59`：WP11 完成 F18：新增网易云评论发布与回复，服务端要求已连接账号、校验 1–500 字与控制字符、限制回复 ID 并做写入限流；客户端提供未登录引导、500 字编辑器、回复目标、发布中状态、失败保留与发布后刷新。评论路由/Store/面板定点 15 项通过，联合音乐套件 79 文件 / 716 用例、生产/测试类型、i18n/comments/hooks/a11y/ESLint/Stylelint 与生产构建通过。生产 Worker + 外部 Chrome 以 mocked Provider 验证真实 UI 通道：回复 payload 为 `comment-1`、发布后新评论出现、token/凭据不落浏览器存储，1440/768/375 无横向溢出；上游真实发表由路由与 Provider 测试覆盖，未持有真实网易云账号进行外发。
- `54fc0a090`：WP11 完成 F17：新增 Last.fm/ListenBrainz 账号绑定、Last.fm 授权交换、令牌加密、now-playing/30 秒/完成/切歌/暂停上报、服务端幂等队列、指数退避、鉴权失败停止、定时 drain、事件状态与手动重试；修复 Last.fm scrobble 参数名与值颠倒缺陷。63 项同步定点测试通过，联合音乐套件 79 文件 / 716 用例、生产/测试类型、i18n/comments/hooks/a11y/ESLint/Stylelint 与生产构建通过。生产 Worker + 外部 Chrome 以 mocked Provider 验证 ListenBrainz token 保存后清空且不落 localStorage、失败事件重试请求与 1440/768/375 布局；真实 Last.fm/ListenBrainz 外发未使用个人账号，签名与请求体由自动测试锁定。
- F05 真机验收探针：Chrome 158 在安全上下文创建的真实 `HTMLAudioElement.remote` 存在且初始为 `disconnected`；通过 CDP 真实鼠标事件触发 `remote.prompt()` 返回 `NotAllowedError: The prompt was dismissed.`，当前环境没有可连接的 Chromecast/AirPlay/远程播放设备，因此 F05 继续标记 WIP，不宣称真机通过。
- F05 媒体路由内部证据：通过 `chrome://chrome-urls` 启用 Chrome 158 内部调试页并打开 `chrome://media-router-internals`；真实鼠标交互并等待 8 秒后，`available_sinks={}`、`discovered_sinks={}`、`castStatus=[]`，日志确认 Windows 防火墙允许 mDNS、`mDNS discovery started` 且网络 ID 已从 disconnected 更新。headless 与 headed 两种 Chrome 实例读数一致，排除“发现尚未启动”或“无头模式限制”的假阴性，确认当前环境没有真实接收设备。
- F05 接收端模拟评估：现有 `node-castv2` 虽提供低层 Server，但其文档明确说明设备认证使服务端实现不可用；其他所谓 Chromecast 兼容项目仅模拟发现/控制语义，不实现真实 Cast 认证与媒体链路。因此未采用假 sink 或状态注入冒充真机通过。
- `0c826fe70`：F05 修复审查发现的取消与重复触发缺陷：跨 realm `NotAllowedError` 按 `name` 判定为用户取消，不再弹危险 Toast；设备选择期间禁用按钮并暴露 `aria-busy`，真实失败显示中英文排查提示而非原始浏览器文案。新增 3 项组件测试，相关 49 项测试、测试类型、i18n、a11y、comments、hooks、ESLint 与生产构建通过。生产源码 ephemeral dev + 外部 Chrome 真实点击验证：Remote Playback API 可用，关闭系统选择器后按钮恢复、无失败 Toast、1280px 无横向溢出、无页面异常，截图见 `tmp/music-remote-playback-ui/after-cancel.png`；该证据只覆盖取消路径，不替代真实接收设备投屏验收。
- `afdfbe371`：F05 补齐远端连接状态事件：音频引擎转发真实 `RemotePlayback.statechange`，播放器在 connecting/connected 时取消本地交接、在 disconnected 时重新准备下一首预加载，避免投屏断开后当前曲失去无缝切换。新增 2 项状态测试，相关 54 项测试、测试类型、ESLint 与生产构建通过。外部 Chrome 以浏览器内生成的有效 blob WAV 和真实 `RemotePlayback` EventTarget 验证 connected/disconnected 事件顺序（状态值本身为测试注入，明确不冒充真实设备）；取消路径复跑仍无错误 Toast、无横向溢出、无页面异常。真实接收设备上的连接、切歌与断开验收仍待硬件。
- `b5ebc88f5`：F05 修复切歌释放音频元素可能断开远端会话的问题：`stop` 在远端播放时只暂停并保留元素与 `src`，下一首、上一首、失败重试、换队列和移除当前曲均请求保留远端元素，再由同一元素加载新源。新增 2 项回归测试，相关 56 项测试、测试类型、ESLint、comments、hooks、a11y 与生产构建通过。外部 Chrome 以有效 blob WAV 和模拟 connected 状态实测 `retainedAfterStop=true`、`retainedAfterSourceChange=true`，同一元素完成第二次换源且 connected 状态保留；取消路径复跑无错误 Toast、1280px 无横向溢出、无页面异常。该证据验证元素与事件通道，不替代真实接收设备上的远端切歌验收。
- `3a13f6070`：F05 补齐可见连接状态：引擎公开 `remotePlaybackState()`，投屏按钮订阅状态变化并显示 connecting/connected 文案、`aria-pressed` 与忙碌态，连接中禁止重复触发。新增 2 项 UI 测试，相关 55 项测试、测试类型、i18n 27,125 键、ESLint、a11y、comments 与生产构建通过。外部 Chrome 以明确标注的模拟状态验证 connected 标签为 `Remote playback active, manage devices` 且 `aria-pressed=true`，connecting 标签正确且 `disabled/aria-busy=true`，断开后恢复默认标签；取消与同元素换源复跑仍通过，无页面异常。
- 状态 UI 后回归：最新音乐套件共 87 文件 / 755 用例。首次全套 86 文件 / 754 用例通过，仅公开分享 60 秒限流窗口 flake 失败；复跑 85 文件 / 752 用例通过，失败为同一分享 flake 与云盘对话框 `initI18n` 10 秒 hook 超时。两个失败文件隔离复跑分别为 23/23 与 2/2，加上其余 85 文件全套通过，覆盖全部 755 项；未把失败轮次伪报为单次全绿。
- 投屏修复后最终回归：音乐全套最终重跑 87 文件 / 753 用例全部通过；完整 ESLint、测试类型、comments、hooks、a11y 与生产构建通过。此前两次全套分别出现公开分享 60 秒限流窗口 flake 与全量并发下 `initI18n` 10 秒 hook 超时，两个失败文件隔离复跑 25/25 通过，最终全套重跑全绿；未把失败轮次伪报为通过。F05 仍只缺真实接收设备验收，计划已附可重复检查清单。
- `db773125d`：WP11 完成 F20：以本地协作歌单为一起听房间，owner 控制、accepted editor 跟随；新增版本化房间状态、15 秒心跳/45 秒过期、实时 SyncHub 事件、播放位置同步、自动播放拒绝处理、离开关闭、成员撤销定向通知、删歌单通知和定时清理。联合音乐套件 84 文件 / 734 用例通过，清理与生命周期定点 10 项、类型、ESLint、i18n/comments/hooks/a11y 和生产构建通过。生产 Worker + 外部 Chrome 房主 UI 与真实双账号 API 实测创建房间、双方看到同一曲目、播放状态同步、Leave 后房间关闭、移除 editor 后其 GET 返回 404；1440/768/375 无横向溢出、无页面异常。
- `df1aae4e3`：WP11 完成 F24：WebDAV MOVE 与 Alist fs/move 支持已导入曲目移动/重命名，保持曲目 ID 并事务迁移歌词、AI 歌词和音源覆盖，数据库失败时反向补偿；R2 新增 deleted_at 软删除、恢复、彻底删除、回收站视图与迁移 533/534，活跃库查询隐藏回收站数据且备份排除。最终音乐套件 84 文件 / 737 用例、Schema/迁移 52 项、普通类型检查、i18n/comments/hooks/a11y/ESLint/Stylelint 与生产构建通过；`typecheck:force` 超过 10 分钟工具上限，已停止而未伪报通过。生产 Worker + 外部 Chrome 以真实 16,044 字节 WAV 验证软删除后配额不变、回收站可见、恢复后回到文件列表、彻底删除后字节精确减少 16,044；1440/768/375 无横向溢出、无页面异常，并修复 375px 回收站行标题被按钮挤没的问题。
- `6e74f5ada`：WP11 完成 F22：播客订阅同步落库，新增每节目更新提醒/自动缓存开关、30 分钟到期检查、首轮水位、幂等站内通知、Web Push 通用计数、服务端下载队列与退订取消；通知中心支持打开播客。最终音乐套件 85 文件 / 743 用例、Schema/迁移与 F22 定点 33 项、普通类型检查、i18n/comments/hooks/a11y/ESLint/Stylelint 与生产构建通过。生产 Worker + 外部 Chrome 以 mocked Provider 验证两个开关分别发送 `notifyEnabled`/`autoCache` 请求并保持状态，1440/768/375 无横向溢出、无页面异常；真实上游发布与推送由调度/路由测试覆盖，未使用个人账号外发。
- `47bc5a9fd`：WP10 完成 M45 收口：在备份/云盘拆分基础上，将播放器 scrobble 实例、阈值、时长与幂等事件移入独立 Tracker，将订阅持久化从 Worker Store 委托给独立 Subscription Store；核心曲库 Store 保留曲目/歌单/历史职责。Tracker 与客户端 13 项、订阅/路由 6 项、普通类型检查、i18n/comments/hooks/a11y/ESLint/Stylelint 与生产构建通过；最终音乐套件 86 文件 / 746 用例通过（首次仅已知 60 秒公开分享限流窗口 flake，隔离 23 项与全量重跑均绿）。外部 Chrome 复跑 scrobble 设置保存、失败重试与 1440/768/375 布局正常。
- WP10 收口审计：`worker-layering`、`music-route`、`app-tab-routes`、`music-player-store` 共 76 项通过；公开路由、弃用窗口、跨层引用与播放器 Store 契约均有自动测试覆盖，工作区无未提交残留。
- WP12 最终验收：普通全量类型与测试类型通过；音乐套件 86 文件 / 746 用例通过；跨模块/入口/弃用守护 76 项通过；i18n 27,122 键、comments 45,334 条、hooks 1,820 处、a11y、ESLint、Stylelint 通过；生产构建四个阶段通过；npm 官方 registry 生产依赖审计 0 漏洞。外部 Chrome 最终烟雾矩阵覆盖 `/music`、`/music/settings`、`/music/cloud?source=r2`、`/music/podcasts`、`/music/playlists` × 1440/768/375 共 15 组，无横向溢出、无页面异常；F15/F17/F18/F20/F22/F24 的交互截图与双账号/真实 R2 证据见各任务日志。F05 已确认 Chrome 158 `HTMLAudioElement.remote` 可用，但真实 `remote.prompt()` 被关闭且 Desktop `list_devices` 为空，故真机投屏仍 WIP，未伪造通过。

## 兼容表面移除窗口

弃用统一发生于 2026-11-28，最早移除日为 2027-03-31；到期前需先检查外部消费者与访问记录，不能仅凭仓内零调用删除。

| 表面 | 当前处理 | 替代/迁移 |
|---|---|---|
| `GET /api/music/health` 的 `netease`、`upstream`、`account` | 响应保留并返回 `deprecations` 清单 | 读取 `provider`；账号状态不再单独镜像 |
| `/music/heatmap` | 继续解析为历史页并替换为 `/music/history` | 更新书签与站外链接 |
| `PATCH /api/music/drive/alist/:id` | 返回 `Deprecation`/`Sunset` | 当前 UI 无调用；到期按外部消费者审计决定删除或恢复 |
| `POST /api/music/drive/alist/:id/test` | 返回 `Deprecation`/`Sunset` | 当前 UI 无调用；到期按外部消费者审计决定删除或恢复 |
| `PUT /api/music/library/playlists/:id/items/order` | 返回 `Deprecation`/`Sunset` | 当前 UI 使用设备端顺序；到期确认服务端排序需求 |
| `GET /api/music/library` 聚合载荷与 `PUT /api/music/library/playlists/:id/items/order` 旧排序端点 | 2026-12-20 迁移后下线（聚合原仅 `use-tool-effects.ts:111` 使用）；移除窗口截止 2027-03-31，到期前按外部消费者审计决定是否恢复 | `use-tool-effects.ts` 改为并行调用 `favorites()`/`history()` 解析曲目；排序走设备端顺序 |
| `DELETE /api/music/settings/source-overrides/:trackKey` | 返回弃用头与 successor Link | 改为 `PUT` 同路径并传 `{"source":"official"}` |

审计初稿的“14 个零调用端点”按当前代码重新核对后，部分端点只是被 store 间接调用或已有 UI 调用，因此没有误标弃用；剩余候选需在移除窗口内结合访问日志再次确认。

## 提交规范

每个工作包可拆为多个原子提交，使用 `fix(music)` / `feat(music)` / `refactor(music)` / `test(music)`。提交正文逐文件写到方法/组件级。提交后立即更新本表“状态/完成提交”，不得先做完再补账。
