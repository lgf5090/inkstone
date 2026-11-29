import type { AppLocale } from '@shared/types'
import { HELP_ROOT } from './routes'

export type HelpLocale = AppLocale
type LocalizedText = Record<HelpLocale, string>

export interface HelpTopic {
  readonly slug: string
  readonly title: LocalizedText
  readonly summary: LocalizedText
  readonly keywords: readonly string[]
  readonly markdown: LocalizedText
  readonly related: readonly string[]
  readonly entry: 'header'
}

export function topicPath(slug: string): string {
  return `${HELP_ROOT}/${slug}`
}

export const HELP_TOPICS: readonly HelpTopic[] = [
  {
    slug: 'quickstart',
    title: { 'zh-CN': '快速开始', 'en-US': 'Quick start' },
    summary: {
      'zh-CN': '从登录、上传到复制链接，完成第一次图床上传。',
      'en-US': 'Sign in, upload a file and copy its link in your first session.',
    },
    keywords: ['快速开始', '上传', 'first upload', 'getting started', 'quickstart'],
    entry: 'header',
    related: ['web-upload', 'public-gallery', 'tokens'],
    markdown: {
      'zh-CN': `## 适用功能与前置条件

本指南适用于拥有图床使用权限的账号。匿名访客只能浏览公开画廊，或使用管理员启用的访客上传入口。

## 操作步骤

1. 登录 Inkstone，在图床头部选择「上传」。
2. 选择已启用的存储渠道，把图片拖入上传区域，或点击按钮选择文件。
3. 等待文件状态变为成功；结果列表会显示文件名、大小和可复制的地址。
4. 点击复制，将 Markdown、URL 或当前格式要求的链接粘贴到目标应用。
5. 需要访客访问时，先在文件库或公开画廊设置中确认发布范围，再分享对应地址。

## 配置示例

- 上传目录：\`articles/2026/\`
- 公开文件地址：\`https://img.example.com/imgbed/file/articles/2026/photo.png\`
- 不要在帮助页面、聊天或截图中填写真实 Token。

## 限制与安全

上传成功不代表文件已公开。公开画廊、单文件分享和访客上传分别受管理员策略控制。复制链接前请确认目录与访问权限，避免公开私人照片、证件或含敏感信息的截图。

## 常见问题

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| 没有上传按钮 | 账号没有权限或没有可用渠道 | 联系管理员，确认图床与至少一个存储渠道已启用 |
| 复制后打不开 | 复制了相对地址或文件未发布 | 使用绝对地址，并检查文件是否允许公开访问 |
| 文件上传成功但列表为空 | 当前目录或筛选条件不匹配 | 清除搜索、切换目录后刷新文件库 |
`,
      'en-US': `## Scope and prerequisites

This guide is for accounts with image hosting access. Anonymous visitors can only browse the public gallery or use guest upload when an administrator has enabled it.

## Steps

1. Sign in to Inkstone and choose **Upload** in the image hosting header.
2. Select an enabled storage channel, then drop images into the upload area or choose files.
3. Wait for a successful status. The results show each file name, size and copyable address.
4. Copy the Markdown, URL or format required by your destination application.
5. Before sharing with visitors, confirm the publication scope in the library or public gallery settings.

## Example

- Folder: \`articles/2026/\`
- Public file URL: \`https://img.example.com/imgbed/file/articles/2026/photo.png\`
- Never put real tokens in help pages, chats or screenshots.

## Limits and security

A successful upload is not automatically public. The public gallery, individual shares and guest upload each follow administrator policy. Check the folder and permissions before sharing private photos, identity documents or screenshots containing secrets.

## Troubleshooting

| Symptom | Cause | Action |
| --- | --- | --- |
| No upload button | The account lacks access or no channel is available | Ask an administrator to enable image hosting and at least one storage channel |
| A copied link does not open | The address is relative or the file is unpublished | Copy an absolute URL and check public access |
| Upload succeeded but the library is empty | The current folder or filters hide the file | Clear search, switch folders and refresh |
`,
    },
  },
  {
    slug: 'public-gallery',
    title: { 'zh-CN': '公开画廊', 'en-US': 'Public gallery' },
    summary: {
      'zh-CN': '配置访客可浏览的目录，并理解公开文件与单文件分享的区别。',
      'en-US': 'Configure visitor-visible folders and distinguish public files from individual shares.',
    },
    keywords: ['公开画廊', '访客', 'gallery', 'public', 'browse'],
    entry: 'header',
    related: ['quickstart', 'web-upload', 'troubleshooting'],
    markdown: {
      'zh-CN': `## 适用功能与前置条件

公开画廊允许匿名访客浏览指定目录。只有管理员或所有者能在设置中修改公开画廊策略。

## 操作步骤

1. 打开图床「设置」，找到公开画廊配置。
2. 启用公开画廊，并选择允许访客浏览的目录；未列出的目录不会因为文件上传成功而公开。
3. 保存后打开「公开」页，确认目录、文件类型和搜索范围符合预期。
4. 复制画廊地址给访客。单文件分享请使用文件库中的分享入口，两者访问规则不同。

## 配置示例

- 画廊入口：\`/imgbed/browse\`
- 允许目录：\`articles/\`
- 文件地址：\`/imgbed/file/articles/diagram.png\`

## 限制与安全

公开目录中的文件可能被搜索、下载和转发。不要公开备份、密钥、客户资料或未授权图片。若只需向特定对象发送一个文件，使用受分享策略控制的链接，而不是开放整个目录。

## 常见问题

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| 访客看到已禁用 | 公开画廊总开关关闭 | 启用并保存公开画廊配置 |
| 文件不在画廊中 | 文件位于未允许目录或类型受限 | 检查允许目录与文件类型策略 |
| 链接打开登录页 | 使用了私有图床地址 | 使用 \`/imgbed/browse\` 或有效的分享链接 |
`,
      'en-US': `## Scope and prerequisites

The public gallery lets anonymous visitors browse selected folders. Only an administrator or owner can change its policy.

## Steps

1. Open image hosting **Settings** and find the public gallery configuration.
2. Enable the gallery and choose visitor-visible folders. Uploading a file does not make other folders public.
3. Save, then open the **Public** page and verify the folders, file types and search scope.
4. Share the gallery URL. For one file, use the library's sharing action instead; its access rules are separate.

## Example

- Gallery route: \`/imgbed/browse\`
- Allowed folder: \`articles/\`
- File URL: \`/imgbed/file/articles/diagram.png\`

## Limits and security

Files in public folders may be searched, downloaded and redistributed. Do not publish backups, credentials, customer records or unlicensed images. For a single recipient, use a policy-controlled share rather than opening an entire folder.

## Troubleshooting

| Symptom | Cause | Action |
| --- | --- | --- |
| Visitors see a disabled notice | The gallery master switch is off | Enable and save the public gallery settings |
| A file is missing | Its folder is not allowed or its type is restricted | Check allowed folders and file types |
| A link opens the login page | It points to the private application | Use \`/imgbed/browse\` or a valid share link |
`,
    },
  },
  {
    slug: 'web-upload',
    title: { 'zh-CN': '网页上传与续传', 'en-US': 'Web upload and resume' },
    summary: {
      'zh-CN': '使用网页上传大文件，并正确理解分片、续传和失败后的处理。',
      'en-US': 'Upload large files on the web and understand chunks, resume and recovery.',
    },
    keywords: ['网页上传', '续传', '分片', 'web upload', 'chunk', 'resume'],
    entry: 'header',
    related: ['quickstart', 'troubleshooting', 'custom-api'],
    markdown: {
      'zh-CN': `## 适用功能与前置条件

网页上传适用于直接在图床页面中选择或拖入文件。请使用支持文件选择与上传进度的现代浏览器，并确认账号有可用存储渠道。

## 操作步骤

1. 打开图床「上传」，选择文件并确认目标目录。
2. 查看文件是否超过管理员设置的大小限制；超过限制时先压缩或拆分。
3. 开始上传，观察每个文件的进度和最终状态，不要在上传结束前关闭页面。
4. 若传输中断，先重新进入上传页并检查已有文件状态，再按页面提供的重试或续传操作恢复。
5. 上传完成后复制结果中的地址；大文件的本地进度记录不等于服务端已经完成合并。

## 配置示例

- 目标目录：\`articles/images/\`
- 文件名：\`cover.png\`
- 上传接口：\`POST /api/imgbed/upload\`（浏览器页面会自行管理请求与鉴权）

## 限制与安全

文件大小、类型、水印和渠道由服务端策略决定。失败后请保留错误提示，不要反复创建相同文件。续传能力取决于服务端会话是否仍有效；会话过期后可能需要重新上传。

## 常见问题

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| 进度停在某一分片 | 网络中断或渠道暂时不可用 | 检查网络后使用页面重试；会话失效时重新上传 |
| 文件类型被拒绝 | 扩展名或内容不在允许列表 | 转换为允许的类型，不要只修改扩展名 |
| 上传成功但无结果 | 页面关闭或响应丢失 | 先检查文件库，避免立即重复上传 |
`,
      'en-US': `## Scope and prerequisites

Web upload is for choosing or dropping files directly into the image hosting page. Use a modern browser and an account with an available storage channel.

## Steps

1. Open **Upload**, choose files and confirm the destination folder.
2. Check the administrator's file size limit; compress or split oversized files first.
3. Start the upload and watch each file's progress and final status. Keep the page open until it finishes.
4. After an interruption, return to the upload page, check existing files and use the offered retry or resume action.
5. Copy the resulting URL when complete. A local progress record does not mean the server has merged the chunks.

## Example

- Folder: \`articles/images/\`
- File name: \`cover.png\`
- Endpoint: \`POST /api/imgbed/upload\` (the page manages requests and authentication)

## Limits and security

The server controls file size, type, watermarking and channels. Keep error details after a failure and avoid creating duplicate files. Resume depends on a valid server session; an expired session may require a fresh upload.

## Troubleshooting

| Symptom | Cause | Action |
| --- | --- | --- |
| Progress stops on a chunk | Network interruption or unavailable channel | Retry after checking the connection; restart if the session expired |
| File type rejected | Extension or content is not allowed | Convert the file; renaming its extension is not a fix |
| Success but no result | The page closed or the response was lost | Check the library before uploading again |
`,
    },
  },
  {
    slug: 'picgo',
    title: { 'zh-CN': 'PicGo / PicList', 'en-US': 'PicGo / PicList' },
    summary: {
      'zh-CN': '从图床设置导出客户端配置，并核对上传字段与返回地址。',
      'en-US': 'Export client settings and verify upload fields and returned URLs.',
    },
    keywords: ['PicGo', 'PicList', 'web-uploader', '客户端', '导出', 'client'],
    entry: 'header',
    related: ['sharex', 'custom-api', 'tokens', 'troubleshooting'],
    markdown: {
      'zh-CN': `## 适用功能与前置条件

本主题适用于图床设置中提供的 PicGo 或 PicList 导出配置。不同版本与插件读取的字段不同，请优先使用当前页面导出的文件或字段。

## 操作步骤

1. 在图床设置中打开客户端配置区域，选择 PicGo 或 PicList。
2. 如需 API 上传，先创建仅有所需权限的 Token，并妥善保存。
3. 复制或下载页面提供的配置，导入客户端对应的自定义图床。
4. 核对上传地址、请求方法、文件字段、Authorization 请求头和响应 URL 路径。
5. 用一张无敏感信息的测试图上传，确认客户端收到可直接访问的绝对地址。

## 配置示例

- 上传地址：\`https://img.example.com/api/imgbed/upload\`
- 文件字段：\`file\`
- 请求头：\`Authorization: Bearer <redacted-token>\`
- 返回格式参数：\`returnFormat=full\`（若当前导出配置要求）

## 限制与安全

导出的配置可能包含凭据，不要提交到仓库或公开发布。Token 应最小授权并定期轮换。若客户端显示相对 URL，请确认导出配置是否要求完整地址；不要手工拼接未验证的字段。

## 常见问题

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| 401 | Token 无效、过期或缺少上传权限 | 重新创建 Token 并检查权限范围 |
| 客户端无法解析结果 | 版本或插件契约与导出配置不匹配 | 更新配置，核对响应路径与返回格式 |
| 上传成功但地址打不开 | 返回相对 URL 或目录未公开 | 使用完整 URL，并检查文件访问策略 |
`,
      'en-US': `## Scope and prerequisites

Use the PicGo or PicList export provided in image hosting settings. Versions and plugins read different fields, so prefer the file or fields exported by the current page.

## Steps

1. Open the client configuration area in image hosting settings and choose PicGo or PicList.
2. For API uploads, create a token with only the required permission and store it securely.
3. Copy or download the exported configuration into the client's custom image hosting option.
4. Verify the upload URL, method, file field, Authorization header and response URL path.
5. Upload a harmless test image and confirm the client receives an accessible absolute URL.

## Example

- Upload URL: \`https://img.example.com/api/imgbed/upload\`
- File field: \`file\`
- Header: \`Authorization: Bearer <redacted-token>\`
- Return format: \`returnFormat=full\` when required by the export

## Limits and security

Exports may contain credentials. Never commit or publish them. Give tokens minimum permissions and rotate them regularly. If the client shows a relative URL, check whether the export requires a full address instead of inventing fields.

## Troubleshooting

| Symptom | Cause | Action |
| --- | --- | --- |
| 401 | Invalid or expired token, or missing upload scope | Recreate the token and verify its scopes |
| Client cannot parse the response | Version or plugin contract does not match the export | Update the export and verify response path and format |
| Upload succeeded but the URL does not open | Relative URL or unpublished folder | Use a full URL and check file access |
`,
    },
  },
  {
    slug: 'sharex',
    title: { 'zh-CN': 'ShareX', 'en-US': 'ShareX' },
    summary: {
      'zh-CN': '导入图床提供的 ShareX 自定义上传器配置并验证返回链接。',
      'en-US': 'Import the ShareX custom uploader and verify its returned link.',
    },
    keywords: ['ShareX', 'SXCU', '截图', '上传器', 'uploader'],
    entry: 'header',
    related: ['picgo', 'custom-api', 'tokens', 'troubleshooting'],
    markdown: {
      'zh-CN': `## 适用功能与前置条件

ShareX 通过自定义上传器向图床发送文件。请从图床设置下载当前版本导出的 \`.sxcu\` 文件，避免使用其他版本或手写字段覆盖。

## 操作步骤

1. 在图床设置中打开 ShareX 配置，并确认用于上传的 Token 权限。
2. 下载导出的 \`.sxcu\` 文件。该文件可能包含凭据，应安全保存。
3. 在 ShareX 中选择导入自定义上传器配置，并选中刚下载的文件。
4. 用截图或测试图片上传，检查返回的 URL 是否符合 ShareX 的响应提取规则。
5. 上传成功后，分别验证复制到剪贴板的地址和浏览器直接打开的地址。

## 配置示例

- 请求方法：\`POST\`
- 请求地址：\`https://img.example.com/api/imgbed/upload\`
- 文件字段：\`file\`
- 鉴权：\`Authorization: Bearer <redacted-token>\`

## 限制与安全

不要把 \`.sxcu\` 上传到公开仓库。Token 泄露后应立即撤销。URL 提取字段取决于服务端返回格式；若升级后突然失败，请重新导出配置，而不是继续调整无关的 ShareX 设置。

## 常见问题

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| 导入后没有上传器 | 文件扩展名或导入方式不正确 | 使用 ShareX 的自定义上传器导入功能选择 \`.sxcu\` |
| 401 / 403 | Token 无效或权限不足 | 检查并更换 Token |
| 提示无法提取 URL | 响应格式与 JsonPath 不匹配 | 重新导出当前配置并检查返回格式参数 |
`,
      'en-US': `## Scope and prerequisites

ShareX sends files through a custom uploader. Download the \`.sxcu\` exported by the current image hosting settings instead of overwriting it with fields from another version.

## Steps

1. Open ShareX configuration in image hosting settings and verify the upload token's permissions.
2. Download the \`.sxcu\` file. It may contain credentials, so store it securely.
3. In ShareX, import the custom uploader and select the downloaded file.
4. Upload a screenshot or test image and verify the returned URL against the response extraction rule.
5. Check both the URL copied to the clipboard and the URL opened directly in a browser.

## Example

- Method: \`POST\`
- URL: \`https://img.example.com/api/imgbed/upload\`
- File field: \`file\`
- Authentication: \`Authorization: Bearer <redacted-token>\`

## Limits and security

Never publish the \`.sxcu\` in a repository. Revoke a leaked token immediately. Response extraction depends on the server's return format; after an upgrade, export a fresh configuration before changing unrelated ShareX settings.

## Troubleshooting

| Symptom | Cause | Action |
| --- | --- | --- |
| No uploader after import | Wrong extension or import method | Use ShareX's custom uploader import and select the \`.sxcu\` |
| 401 / 403 | Invalid token or insufficient scope | Check or replace the token |
| URL cannot be extracted | Response format does not match the JsonPath | Re-export the current configuration and check the return format |
`,
    },
  },
  {
    slug: 'tokens',
    title: { 'zh-CN': 'API Token 与安全', 'en-US': 'API tokens and security' },
    summary: {
      'zh-CN': '为客户端创建最小权限 Token，并安全保存、轮换和撤销凭据。',
      'en-US': 'Create minimum-permission tokens and store, rotate and revoke them safely.',
    },
    keywords: ['Token', 'API', '密钥', '安全', '权限', 'credential', 'scope'],
    entry: 'header',
    related: ['custom-api', 'picgo', 'sharex', 'troubleshooting'],
    markdown: {
      'zh-CN': `## 适用功能与前置条件

API Token 用于客户端或脚本访问图床 API。只有具备相应管理权限的账号可以创建和管理 Token。

## 操作步骤

1. 在图床设置中打开 Token 管理。
2. 按用途分别创建 Token，例如只允许上传的截图工具和允许管理文件的备份脚本。
3. 只授予必要权限，创建后立即保存到密码管理器或服务端密钥环境变量中。
4. 在客户端中引用该 Token，不要把真实值写进帮助文档、示例仓库或共享截图。
5. 定期检查使用情况；设备丢失、人员离职或出现异常访问时立即撤销并重新创建。

## 配置示例

- 请求头：\`Authorization: Bearer <redacted-token>\`
- 服务端环境变量：\`IMGBED_TOKEN=<server-side-secret>\`

## 限制与安全

拥有 Token 的调用者可以执行该 Token 被授予的操作。不要把管理权限 Token 用于普通截图，也不要在浏览器前端代码、公开日志或客户端分发包中硬编码。撤销后旧 Token 应立即停止工作。

## 常见问题

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| 401 | Token 缺失、无效或已撤销 | 重新创建并更新客户端引用 |
| 403 | Token 权限不足 | 仅增加当前任务所需的权限 |
| 不知道 Token 用在哪里 | 创建时未记录用途 | 按客户端分别建 Token，并清理不再使用的凭据 |
`,
      'en-US': `## Scope and prerequisites

API tokens let clients and scripts access the image hosting API. Only accounts with the relevant management permission can create and manage them.

## Steps

1. Open token management in image hosting settings.
2. Create separate tokens per purpose, such as upload-only screenshots and file-managing backups.
3. Grant minimum permissions and store the value immediately in a password manager or server-side secret environment variable.
4. Reference the token from the client. Never put real values in documentation, public repositories or shared screenshots.
5. Review usage regularly; revoke and replace tokens after device loss, staff changes or suspicious access.

## Example

- Header: \`Authorization: Bearer <redacted-token>\`
- Server environment variable: \`IMGBED_TOKEN=<server-side-secret>\`

## Limits and security

A caller can perform every action granted to its token. Do not use management tokens for screenshots or hardcode tokens in browser code, public logs or distributed clients. A revoked token must stop working immediately.

## Troubleshooting

| Symptom | Cause | Action |
| --- | --- | --- |
| 401 | Missing, invalid or revoked token | Create a replacement and update the client |
| 403 | Insufficient token scope | Add only the permission required by the task |
| Token purpose is unknown | No purpose recorded at creation | Keep one token per client and remove unused credentials |
`,
    },
  },
  {
    slug: 'custom-api',
    title: { 'zh-CN': '自定义 API', 'en-US': 'Custom API' },
    summary: {
      'zh-CN': '使用标准 HTTP 上传接口，理解文件字段、鉴权与响应格式。',
      'en-US': 'Use the HTTP upload endpoint with the correct file field, authentication and response format.',
    },
    keywords: ['自定义 API', 'HTTP', 'curl', '接口', 'upload', 'returnFormat'],
    entry: 'header',
    related: ['tokens', 'picgo', 'sharex', 'troubleshooting'],
    markdown: {
      'zh-CN': `## 适用功能与前置条件

自定义 API 适合脚本或未提供专用配置的客户端。你需要有效的上传 Token、可访问的服务地址，以及允许上传的文件。

## 操作步骤

1. 创建只允许上传的 Token，并确认客户端能访问图床服务地址。
2. 使用 \`multipart/form-data\` 发送文件，文件字段名为 \`file\`。
3. 在 Authorization 请求头中携带 Bearer Token；不要把 Token 放在 URL 查询参数中。
4. 检查 HTTP 状态码和响应 JSON，确认返回了文件的 URL。
5. 需要绝对地址时，按接口约定使用 \`returnFormat=full\`，并在目标环境验证链接。

## 配置示例

\`\`\`sh
curl --fail-with-body \\
  -H 'Authorization: Bearer <redacted-token>' \\
  -F 'file=@./photo.png' \\
  'https://img.example.com/api/imgbed/upload?returnFormat=full'
\`\`\`

## 限制与安全

示例中的域名与 Token 均为占位符。请求会受文件类型、大小、配额和限流策略约束。不要在持续集成的公共日志中输出请求头，也不要向不可信 URL 转发 Token。

## 常见问题

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| 400 | 文件字段名错误或请求格式不正确 | 使用 \`multipart/form-data\` 与 \`file\` 字段 |
| 401 | Token 缺失或无效 | 检查 Authorization 请求头 |
| 413 | 文件超过限制 | 压缩文件或按产品支持的方式分片 |
| 429 | 请求过于频繁 | 按响应提示退避，避免并发重试风暴 |
`,
      'en-US': `## Scope and prerequisites

The custom API is for scripts or clients without a dedicated export. You need a valid upload token, a reachable service URL and an allowed file.

## Steps

1. Create an upload-only token and verify the client can reach the image hosting service.
2. Send \`multipart/form-data\` with the file field named \`file\`.
3. Send the bearer token in the Authorization header, never in a URL query parameter.
4. Check the HTTP status and JSON response for the file URL.
5. When an absolute address is required, use \`returnFormat=full\` as documented and verify the link in the target environment.

## Example

\`\`\`sh
curl --fail-with-body \\
  -H 'Authorization: Bearer <redacted-token>' \\
  -F 'file=@./photo.png' \\
  'https://img.example.com/api/imgbed/upload?returnFormat=full'
\`\`\`

## Limits and security

The domain and token above are placeholders. Requests follow file type, size, quota and rate-limit policies. Do not print authorization headers in public CI logs or forward tokens to untrusted URLs.

## Troubleshooting

| Symptom | Cause | Action |
| --- | --- | --- |
| 400 | Wrong file field or malformed request | Use \`multipart/form-data\` and the \`file\` field |
| 401 | Missing or invalid token | Check the Authorization header |
| 413 | File exceeds the limit | Compress it or use supported chunked upload |
| 429 | Too many requests | Back off as directed; avoid concurrent retry bursts |
`,
    },
  },
  {
    slug: 'obsidian',
    title: { 'zh-CN': 'Obsidian', 'en-US': 'Obsidian' },
    summary: {
      'zh-CN': '为 Obsidian 图片插件配置图床，并核对插件所需的响应契约。',
      'en-US': 'Configure image hosting for Obsidian and verify the plugin response contract.',
    },
    keywords: ['Obsidian', '图片插件', 'image uploader', '插件', 'Markdown'],
    entry: 'header',
    related: ['picgo', 'custom-api', 'tokens', 'troubleshooting'],
    markdown: {
      'zh-CN': `## 适用功能与前置条件

Obsidian 本身不包含统一的上传接口。不同图片插件使用不同的配置字段与响应结构，请先确认所用插件及其版本。

## 操作步骤

1. 在 Obsidian 中安装并启用所需的图片上传插件。
2. 创建最小权限 Token，并确认图床允许的跨域策略适用于该插件。
3. 优先选择图床设置中明确提供的兼容配置；没有专用配置时，按插件文档填写接口、文件字段和响应路径。
4. 在一篇测试笔记中粘贴或拖入图片，检查笔记中是否得到可访问的绝对 URL。
5. 更换设备或插件版本后重新验证上传，不要只检查“配置已保存”。

## 配置示例

- 接口：\`https://img.example.com/api/imgbed/upload\`
- 文件字段：以插件文档为准，常见为 \`file\`
- 鉴权：\`Authorization: Bearer <redacted-token>\`
- 响应 URL：以当前插件与图床导出配置的契约为准

## 限制与安全

名称相似的插件可能互不兼容。不要把账号密码或完整 Token 写进笔记。如果浏览器控制台报告跨域错误，应先核对服务端 CORS 与插件请求地址，而不是关闭所有安全检查。

## 常见问题

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| 插件报告响应解析失败 | 插件期望的字段或结构与接口不一致 | 确认插件版本，并使用匹配的配置契约 |
| 请求被跨域策略阻止 | 服务端不允许该来源 | 检查图床 CORS 配置与插件实际请求地址 |
| 笔记中是相对地址 | 返回格式不符合插件预期 | 配置完整 URL 返回并重新测试 |
| 401 | Token 无效或权限不足 | 更新上传 Token |
`,
      'en-US': `## Scope and prerequisites

Obsidian has no single upload API. Image plugins differ in configuration fields and response structures, so identify the plugin and version first.

## Steps

1. Install and enable the image upload plugin in Obsidian.
2. Create a minimum-permission token and confirm the image hosting CORS policy permits the plugin.
3. Prefer an explicitly supported export from image hosting settings. Otherwise, follow the plugin documentation for the endpoint, file field and response path.
4. Paste or drop an image into a test note and verify that the resulting absolute URL opens.
5. Re-test after changing devices or plugin versions; saved settings alone are not proof.

## Example

- Endpoint: \`https://img.example.com/api/imgbed/upload\`
- File field: follow the plugin documentation, commonly \`file\`
- Authentication: \`Authorization: Bearer <redacted-token>\`
- Response URL: follow the contract for the current plugin and export

## Limits and security

Similarly named plugins may be incompatible. Never put account passwords or full tokens in notes. For CORS failures, check the server policy and actual request origin instead of disabling security controls.

## Troubleshooting

| Symptom | Cause | Action |
| --- | --- | --- |
| Response parsing failed | The plugin expects a different schema | Check the plugin version and use a matching contract |
| CORS blocked the request | The origin is not allowed | Review image hosting CORS settings and the request URL |
| The note contains a relative URL | The return format is unsuitable | Configure a full URL and test again |
| 401 | Invalid token or insufficient scope | Replace or update the upload token |
`,
    },
  },
  {
    slug: 'troubleshooting',
    title: { 'zh-CN': '故障排查', 'en-US': 'Troubleshooting' },
    summary: {
      'zh-CN': '按上传、访问、客户端和离线症状定位问题并找到下一步。',
      'en-US': 'Diagnose upload, access, client and offline symptoms and find the next step.',
    },
    keywords: ['故障排查', '错误', '401', '403', '离线', 'offline', 'troubleshooting'],
    entry: 'header',
    related: ['quickstart', 'web-upload', 'tokens', 'public-gallery'],
    markdown: {
      'zh-CN': `## 适用功能与前置条件

排查前请记录发生时间、客户端或浏览器版本、文件名与错误提示。不要在分享诊断信息时包含 Token、Cookie 或私人文件内容。

## 操作步骤

1. 确认问题发生在网页、公开画廊还是第三方客户端。
2. 用一张无敏感信息的测试文件复现，缩小到目录、渠道或单个客户端。
3. 检查账号权限、Token 状态、文件大小与类型、目录发布范围。
4. 网络问题先检查服务地址、连接与跨域错误；鉴权问题先检查请求头和权限，不要反复重试。
5. 向管理员提供脱敏后的状态码、时间与复现步骤，并引导到下面的相关主题。

## 配置示例

- 状态码：\`403\`
- 时间：\`2026-11-01 10:30 UTC\`
- 复现：上传 2 MB PNG 到 \`articles/\`
- Token 权限：\`upload\`（不要记录 Token 值）

## 限制与安全

帮助中心完全公开，不能读取账号数据或修复服务端配置。离线可用性以已安装版本与缓存策略为准；帮助代码属于应用壳，但首次安装前无法保证离线打开。

## 常见问题

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| 401 | 凭据缺失、无效或已撤销 | 更新最小权限 Token |
| 403 | 权限不足或访问策略拒绝 | 检查 Token scope、目录与分享权限 |
| 404 | 文件不存在、地址错误或链接过期 | 核对文件地址与分享状态 |
| 429 | 触发限流 | 按提示退避后重试 |
| 离线页面无法打开 | 尚未安装应用壳或缓存被清理 | 联网打开一次并等待离线准备完成 |
`,
      'en-US': `## Scope and prerequisites

Record the time, browser or client version, file name and error before troubleshooting. Never include tokens, cookies or private file contents in diagnostic reports.

## Steps

1. Identify whether the failure occurs on the web app, public gallery or a third-party client.
2. Reproduce with a harmless test file and narrow it to a folder, channel or one client.
3. Check account permissions, token status, file size and type, and folder publication scope.
4. For network failures, inspect the service URL, connection and CORS errors. For authentication failures, check headers and scopes instead of retrying repeatedly.
5. Give an administrator the redacted status code, time and reproduction steps, then follow the related topics below.

## Example

- Status: \`403\`
- Time: \`2026-11-01 10:30 UTC\`
- Reproduction: upload a 2 MB PNG to \`articles/\`
- Token scope: \`upload\` (never record the token value)

## Limits and security

The help center is public and cannot read account data or repair server configuration. Offline availability depends on the installed version and cache policy. Help code belongs to the application shell, but offline access before installation cannot be guaranteed.

## Troubleshooting

| Symptom | Cause | Action |
| --- | --- | --- |
| 401 | Missing, invalid or revoked credentials | Replace the minimum-permission token |
| 403 | Insufficient scope or denied policy | Check token scope, folder and share permissions |
| 404 | Missing file, wrong URL or expired link | Verify the file address and share state |
| 429 | Rate limit reached | Back off as directed, then retry |
| Offline page will not open | Shell not installed or cache cleared | Open online once and wait for offline preparation |
`,
    },
  },
]

export function getHelpTopic(slug: string | null): HelpTopic | undefined {
  return slug ? HELP_TOPICS.find((topic) => topic.slug === slug) : undefined
}

export function searchHelpTopics(query: string): readonly HelpTopic[] {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return HELP_TOPICS
  return HELP_TOPICS.map((topic) => {
    const titles = [topic.title['zh-CN'], topic.title['en-US']].map((text) => text.toLocaleLowerCase())
    const summaries = [topic.summary['zh-CN'], topic.summary['en-US']].map((text) => text.toLocaleLowerCase())
    const keywords = topic.keywords.map((text) => text.toLocaleLowerCase())
    const bodies = [topic.markdown['zh-CN'], topic.markdown['en-US']].map((text) => text.toLocaleLowerCase())
    let score = 0
    for (const word of words) {
      const wordScore = titles.some((text) => text === word) ? 100
        : keywords.some((text) => text === word) ? 80
          : titles.some((text) => text.includes(word)) ? 60
            : keywords.some((text) => text.includes(word)) ? 40
              : summaries.some((text) => text.includes(word)) ? 20
                : bodies.some((text) => text.includes(word)) ? 1 : 0
      if (!wordScore) return { topic, score: 0 }
      score += wordScore
    }
    return { topic, score }
  })
    .filter((result) => result.score > 0)
    .sort((left, right) => right.score - left.score)
    .map((result) => result.topic)
}
