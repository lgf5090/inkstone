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
  {
    slug: 'processing',
    title: { 'zh-CN': '图片处理与隐私', 'en-US': 'Image processing and privacy' },
    summary: {
      'zh-CN': '理解网页端压缩、WebP、水印与服务端元数据清理的边界。',
      'en-US': 'Understand browser compression, WebP, watermarking and server-side metadata stripping.',
    },
    keywords: ['图片处理', '压缩', 'WebP', '水印', '元数据', 'EXIF', 'processing', 'compress', 'watermark', 'metadata'],
    entry: 'header',
    related: ['web-upload', 'channels', 'guest-upload', 'troubleshooting'],
    markdown: {
      'zh-CN': `## 适用功能与前置条件

图片处理分为两层：官方网页上传端在浏览器中压缩、转换 WebP 和添加文字水印；服务端按上传设置清理 JPEG/PNG 元数据。API 客户端不会自动获得浏览器端处理。

## 操作步骤

1. 所有者先在图床「设置 → 页面」配置默认压缩开关、阈值和目标大小，在「设置 → 上传」配置元数据清理与水印。
2. 打开「上传」页，选择文件并确认压缩、WebP 和水印选项；水印文字为空时不会添加水印。
3. 开始上传并等待完成。处理顺序为压缩、WebP 转换、水印，然后发送到服务端。
4. 上传后检查文件类型、尺寸、体积和链接；需要保留原始文件时请在本机另存备份。

## 配置示例

- 压缩阈值：\`5 MB\`；目标大小：\`4 MB\`。仅超过阈值的 PNG/JPEG/WebP 会尝试压缩。
- WebP：浏览器以 \`0.9\` 质量转换；只有结果更小时才替换原文件。
- 水印：右下角、透明度 \`0.65\`、字号 \`32\`，使用浏览器系统字体。
- 元数据清理：服务端移除 JPEG APP1/APP13，以及 PNG 的 \`eXIf\`、\`tEXt\`、\`zTXt\`、\`iTXt\` 块。

## 限制与安全

压缩和 WebP 转换失败时会记录警告并继续上传原文件；水印解码或绘制失败会显示错误。GIF、SVG、HEIC 等不受这些浏览器图片处理支持。元数据清理只处理 JPEG/PNG，其他格式原样通过，不能把它当作通用脱敏保证。启用元数据清理时，服务端拒绝需要多个分片的上传。浏览器水印仅适用于官方网页与访客页，直接调用 API 的客户端不会添加水印。

## 常见问题

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| 文件体积没有明显变化 | 未超过阈值、格式不支持或处理结果更大 | 保留原图，先在本机压缩或转换 |
| GIF 没有水印 | 浏览器处理明确跳过 GIF | 使用支持的静态图片格式 |
| API 上传没有水印 | 水印在官方网页端执行 | 使用网页端，或在客户端自行处理 |
| 提示不支持元数据清理 | 上传被初始化多个分片 | 关闭元数据清理，或改用单分片上传 |
| 提示图片元数据损坏 | JPEG/PNG 结构无法解析 | 用编辑器重新导出图片后再上传 |
`,
      'en-US': `## Scope and prerequisites

Processing has two layers: the official web uploader compresses, converts to WebP and adds a text watermark in the browser; the server strips JPEG/PNG metadata according to upload settings. API clients do not inherit browser-side processing.

## Steps

1. An owner configures default compression, threshold and target size under **Settings → Page**, then metadata stripping and watermarking under **Settings → Upload**.
2. Open **Upload**, choose files and confirm the compression, WebP and watermark options. An empty watermark text adds no watermark.
3. Start the upload. Processing runs in this order: compression, WebP conversion, watermark, then server upload.
4. Check the resulting type, dimensions, size and URL. Keep a local original when the source must be preserved.

## Example

- Compression: threshold \`5 MB\`, target \`4 MB\`. Only PNG/JPEG/WebP files above the threshold are attempted.
- WebP: browser conversion uses quality \`0.9\` and replaces the source only when the result is smaller.
- Watermark: bottom-right, opacity \`0.65\`, size \`32\`, using a browser system font.
- Metadata stripping: the server removes JPEG APP1/APP13 and PNG \`eXIf\`, \`tEXt\`, \`zTXt\` and \`iTXt\` chunks.

## Limits and security

Compression and WebP failures are logged and the original file is uploaded; watermark decoding or drawing failures surface an error. GIF, SVG, HEIC and other formats are not processed by these browser routines. Metadata stripping handles only JPEG/PNG and is not a universal redaction guarantee. When enabled, the server rejects uploads that require multiple parts. Browser watermarking applies to the official web and guest pages, not direct API clients.

## Troubleshooting

| Symptom | Cause | Action |
| --- | --- | --- |
| Little size reduction | Below threshold, unsupported format or a larger result | Keep the original and compress or convert locally |
| No watermark on GIF | Browser processing skips GIF | Use a supported static image format |
| No watermark through the API | Watermarking runs in the official web client | Use the web page or process the image in your client |
| Metadata stripping is unsupported | Upload initialization selected multiple parts | Disable stripping or use a single-part upload |
| Malformed image metadata | JPEG/PNG structure cannot be parsed | Re-export the image from an editor and retry |
`,
    },
  },
  {
    slug: 'channels',
    title: { 'zh-CN': '存储渠道', 'en-US': 'Storage channels' },
    summary: {
      'zh-CN': '配置并测试 R2、S3、Telegram、Discord、HuggingFace 与 WebDAV 渠道。',
      'en-US': 'Configure and test R2, S3, Telegram, Discord, HuggingFace and WebDAV channels.',
    },
    keywords: ['存储渠道', 'R2', 'S3', 'Telegram', 'Discord', 'HuggingFace', '渠道', 'channels', 'storage'],
    entry: 'header',
    related: ['processing', 'web-upload', 'backup-restore', 'webdav', 'troubleshooting'],
    markdown: {
      'zh-CN': `## 适用功能与前置条件

只有具备管理权限的所有者会话可以新增、编辑、删除和测试渠道。环境变量预置的渠道标记为固定渠道，不能在页面修改或删除。

## 操作步骤

1. 打开「设置 → 上传」，在存储渠道区域选择「添加渠道」。
2. 选择渠道类型，填写名称、必填配置和凭据；凭据只保存在服务端加密存储中。
3. 保存后点击该渠道的测试按钮。测试只是连通性初检，不等于完成一次真实写入。
4. 用一张无敏感信息的图片上传，再打开返回地址验证读取与访问策略。
5. 需要多个同类型渠道时，分别命名；上传页可选择具体渠道，或按页面设置启用负载均衡。

## 配置示例

| 类型 | 主要配置 | 当前限制 |
| --- | --- | --- |
| Cloudflare R2 | Worker 的 R2 绑定；可选公开地址 | 环境绑定渠道由部署环境提供 |
| S3 | Endpoint、Region、Bucket、Access Key、Secret Key、可选 CDN | 支持 multipart；Endpoint 可为空使用 AWS 默认地址 |
| Telegram | Chat ID、Bot Token、可选代理 | 单次直传 20 MB；大文件走分片，单分片最多 16 MB |
| Discord | Channel ID、Bot Token、可选代理与 Nitro | 分片大小最多 9 MB；受 Discord 附件限制 |
| HuggingFace | Dataset 仓库名、Token、私有仓库开关 | 分片初始化限制为 100 MB |
| WebDAV 存储 | Base URL、用户名、密码、可选公开地址与请求头 | 分片初始化限制为 100 MB；可关闭自动建目录 |

## 限制与安全

公开地址或 CDN 域名只影响链接生成，不会绕过图床的 Block、White、画廊或分享策略。渠道测试可能只验证鉴权、列举或 PROPFIND 响应，仍必须做真实上传。删除仍被文件或上传会话引用的渠道会失败。请求头可能包含敏感信息，不要提交到仓库；发现凭据泄露应立即更换并重新测试。

## 常见问题

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| 没有可用渠道 | 渠道未启用或必填凭据缺失 | 检查渠道列表与配置 |
| 测试成功但上传失败 | 测试未覆盖写入、目录或配额 | 用真实文件复现并查看服务端错误 |
| 文件回退到其他渠道 | 所选渠道不可用且存在其他启用渠道 | 检查结果中的实际渠道与警告 |
| 无法删除渠道 | 渠道仍被文件或上传会话引用 | 先迁移文件并清理上传会话 |
| 413 | 超过页面、渠道或分片限制 | 压缩文件或改用支持分片的渠道 |
`,
      'en-US': `## Scope and prerequisites

Only an owner session with management permission can add, edit, delete and test channels. Channels supplied through environment variables are fixed and cannot be edited or deleted in the UI.

## Steps

1. Open **Settings → Upload** and choose **Add channel**.
2. Select the type, then provide a name, required configuration and credentials. Credentials are encrypted in server-side storage.
3. Save and use the channel's test button. This is a connectivity check, not proof of a complete write.
4. Upload a harmless test image and open the returned URL to verify reads and access policy.
5. For multiple channels of one type, give each a distinct name. Select one on the upload page or enable load balancing in page settings.

## Example

| Type | Main configuration | Current limits |
| --- | --- | --- |
| Cloudflare R2 | Worker R2 binding; optional public URL | The bound channel is supplied by the deployment environment |
| S3 | Endpoint, Region, Bucket, access key, secret key and optional CDN | Multipart is supported; an empty endpoint uses the AWS default |
| Telegram | Chat ID, bot token and optional proxy | Direct uploads are limited to 20 MB; large files use parts of up to 16 MB |
| Discord | Channel ID, bot token, optional proxy and Nitro flag | Parts are limited to 9 MB and Discord attachment limits still apply |
| HuggingFace | Dataset repository, token and private-repository flag | Chunk initialization is limited to 100 MB |
| WebDAV storage | Base URL, username, password, optional public URL and headers | Chunk initialization is limited to 100 MB; automatic directory creation can be disabled |

## Limits and security

A public or CDN URL changes link generation only; it does not bypass Block, White, gallery or share policy. A channel test may check authentication, listing or PROPFIND only, so perform a real upload. A channel referenced by files or upload sessions cannot be deleted. Headers may contain secrets and must never be committed. Rotate leaked credentials immediately and retest.

## Troubleshooting

| Symptom | Cause | Action |
| --- | --- | --- |
| No available channel | Disabled channel or missing credentials | Review the channel list and required fields |
| Test passes but upload fails | The test did not cover writes, folders or quota | Reproduce with a real file and inspect the server error |
| Another channel was used | The requested channel was unavailable and fallback was enabled | Check the actual channel and warning in the result |
| Channel cannot be deleted | Files or upload sessions still reference it | Move files and clear upload sessions first |
| 413 | Page, channel or part limit exceeded | Compress the file or use a chunk-capable channel |
`,
    },
  },
  {
    slug: 'library',
    title: { 'zh-CN': '文件库、搜索与筛选', 'en-US': 'Library, search and filters' },
    summary: {
      'zh-CN': '按目录、关键词、标签、类型、渠道与访问状态查找并整理文件。',
      'en-US': 'Find and organize files by folder, keywords, tags, type, channel and access status.',
    },
    keywords: ['文件库', '搜索', '筛选', '目录', 'library', 'search', 'filter'],
    entry: 'header',
    related: ['library-cards', 'tags', 'bulk-actions', 'public-gallery', 'troubleshooting'],
    markdown: {
      'zh-CN': `## 适用功能与前置条件

文件库用于登录用户管理自己可见的文件。目录浏览默认只看当前目录；使用搜索或侧栏全局筛选时会递归查找文件。

## 操作步骤

1. 打开「文件库」，点击目录进入子目录，使用左上角返回上级。
2. 在搜索框输入文件名、文件 id 或标签关键词；搜索会递归当前可见范围。
3. 使用 \`#标签\` 包含标签、\`-#标签\` 排除标签，也可在侧栏标签树中选择层级标签。
4. 使用侧栏筛选收藏、置顶、类型和渠道，并使用顶部访问状态与排序控件。
5. 结果较多时点击「加载更多」；需要整理多个文件时，先勾选当前页或拖动鼠标框选。

## 配置示例

- 搜索：\`海报 #design -#draft\`，表示包含 design、排除 draft，并匹配其余关键词。
- 标签树：\`产品/官网\` 会匹配该标签及其子标签，如 \`产品/官网/活动\`。
- 排序：时间、大小、文件名；无论选择哪种排序，置顶文件始终排在前面。
- 访问状态：普通、阻止；White 可在批量操作中设置。

## 限制与安全

访问状态不是单文件分享密码，也不等于公开画廊发布。标签是整理元数据，不是权限控制。当前没有保存筛选视图、重复 SHA-256、大文件、日期范围或无标签的专用筛选器，也不要假设搜索支持未列出的高级语法。清空搜索和侧栏筛选可恢复目录视图。

## 常见问题

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| 搜索不到文件 | 关键词、标签或目录范围不匹配 | 清除筛选，递归搜索文件名或 id |
| 标签筛选包含子标签 | 侧栏使用标签前缀匹配 | 使用侧栏 chips 清除后重新选择 |
| 文件顺序不符合预期 | 置顶文件优先，然后才应用排序 | 取消不需要的置顶状态 |
| 列表为空但侧栏有数量 | 当前目录或筛选条件隐藏文件 | 返回全部文件并清除筛选 |
| 加载失败 | 网络、权限或服务端错误 | 使用页面重试，并向管理员提供脱敏错误 |
`,
      'en-US': `## Scope and prerequisites

The library manages files visible to the signed-in user. Folder browsing is local to the current directory; search and global sidebar filters recursively search files.

## Steps

1. Open **Library**, enter a folder and use the back control to go up one level.
2. Search by file name, file id or tag text. Search runs recursively within the visible scope.
3. Use \`#tag\` to include a tag and \`-#tag\` to exclude it, or select a hierarchical tag in the sidebar.
4. Filter by favorites, pins, type and channel in the sidebar; use the top controls for access status and sorting.
5. Choose **Load more** for additional results. To organize several files, select the current page or drag a selection rectangle.

## Example

- Search: \`poster #design -#draft\` includes design, excludes draft and matches the remaining keyword.
- Tag tree: \`product/site\` also matches descendants such as \`product/site/campaign\`.
- Sorting: time, size or file name; pinned files always come first.
- Access: normal or blocked in the top filter; White can be applied through bulk actions.

## Limits and security

Access status is not a share password and does not mean the file is published to the public gallery. Tags are metadata, not permissions. Saved views, duplicate SHA-256, large-file, date-range and untagged dedicated filters are not currently available. Do not assume unlisted advanced search syntax. Clear search and sidebar filters to return to folder browsing.

## Troubleshooting

| Symptom | Cause | Action |
| --- | --- | --- |
| No search result | Keyword, tag or folder scope does not match | Clear filters and search recursively by name or id |
| Tag filter includes descendants | Sidebar matching uses a tag prefix | Clear the chip and choose the intended tag |
| Unexpected order | Pinned files precede the selected sort | Remove pins that are no longer needed |
| Empty list but nonzero counts | Current folder or filters hide the files | Return to all files and clear filters |
| Load failure | Network, permission or server error | Retry in the page and report a redacted error |
`,
    },
  },
  {
    slug: 'library-cards',
    title: { 'zh-CN': '文件卡片与右键菜单', 'en-US': 'File cards and context menu' },
    summary: {
      'zh-CN': '使用卡片预览、收藏、置顶、复制、标签、分享与详情操作。',
      'en-US': 'Use card preview, favorite, pin, copy, tag, share and detail actions.',
    },
    keywords: ['文件卡片', '右键菜单', '收藏', '置顶', 'library-cards', 'card', 'context menu'],
    entry: 'header',
    related: ['library', 'tags', 'file-share', 'keyboard-shortcuts', 'albums', 'public-gallery'],
    markdown: {
      'zh-CN': `## 适用功能与前置条件

文件卡片提供快速预览与整理入口。桌面端可悬停或聚焦显示快捷操作，触屏端常驻显示紧凑操作；所有操作也集中在「更多」或右键菜单中。

## 操作步骤

1. 点击卡片图片或文件名打开详情，查看尺寸、大小、渠道、上传时间、访问与流量信息。
2. 使用星标收藏、图钉置顶、复制链接或标签按钮完成常用操作；激活状态会显示图标。
3. 点击「更多」、鼠标右键，或在卡片按钮上按 \`ContextMenu\` / \`Shift+F10\` 打开菜单。
4. 菜单当前支持预览、新标签打开、下载、复制 URL/Markdown、分享、收藏、置顶、标签、重命名、移动和删除。
5. 删除前会弹出确认；需要链接的其他格式时，复制 URL 后按目标应用语法转换。

## 配置示例

- 键盘菜单入口：聚焦卡片主按钮后按 \`Shift+F10\`。
- 复制 Markdown：\`![photo.png](https://img.example.com/imgbed/file/articles/photo.png)\`
- 详情更多链接：按渠道显示 Telegram file id、S3 对象地址、CDN 或 WebDAV 公开地址。

## 限制与安全

当前卡片没有分享、画廊、相册数量徽标，也没有二维码、HTML/BBCode、复制 id/路径、下载缩略图、加入相册或画廊发布菜单项；这些属于计划能力，不能按已实现功能使用。收藏与置顶采用乐观更新，失败会回滚并提示。复制原始对象地址可能暴露内部路径，只分享给可信对象。右键菜单关闭后应回到原卡片。

## 常见问题

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| 快捷操作不可见 | 桌面端仅在 hover/focus 显示 | 使用「更多」或右键菜单 |
| 收藏状态被还原 | 服务端更新失败 | 查看 Toast，稍后重试 |
| 菜单没有分享徽标 | 当前版本未实现该徽标 | 使用卡片分享按钮或详情分享 |
| 右键菜单打不开 | 焦点不在卡片主按钮 | 先聚焦卡片，再按 Shift+F10 |
| 链接无法访问 | 文件被阻止、删除或未满足访问策略 | 检查访问状态与文件是否存在 |
`,
      'en-US': `## Scope and prerequisites

File cards provide quick preview and organization actions. Desktop actions appear on hover or focus; touch layouts keep compact actions visible. Every action is also available through **More** or the context menu.

## Steps

1. Click the image or file name to open details with dimensions, size, channel, upload time, access and traffic information.
2. Use the star, pin, copy or tag controls. Active favorite and pin states show icons.
3. Open **More**, right-click, or press \`ContextMenu\` / \`Shift+F10\` on the card button.
4. The current menu supports preview, open in a new tab, download, URL/Markdown copy, share, favorite, pin, tags, rename, move and delete.
5. Delete requires confirmation. For another link format, copy the URL and adapt it to the destination syntax.

## Example

- Keyboard menu: focus the card button and press \`Shift+F10\`.
- Markdown: \`![photo.png](https://img.example.com/imgbed/file/articles/photo.png)\`
- Additional detail links: Telegram file id, S3 object address, CDN or WebDAV public URL when available.

## Limits and security

The current card has no share, gallery or album-count badges and no QR code, HTML/BBCode copy, id/path copy, thumbnail download, add-to-album or gallery-publishing menu items. Those are planned capabilities, not available controls. Favorite and pin changes are optimistic and roll back on failure. Raw object addresses may expose internal paths; share them only with trusted recipients. Focus should return to the card when the menu closes.

## Troubleshooting

| Symptom | Cause | Action |
| --- | --- | --- |
| Quick actions are hidden | Desktop shows them only on hover/focus | Use **More** or the context menu |
| Favorite state reverted | The server update failed | Read the toast and retry |
| No share badge | This version does not implement it | Use the card share button or detail share |
| Context menu will not open | Focus is not on the card button | Focus the card and press Shift+F10 |
| Link does not open | File is blocked, deleted or denied by policy | Check access status and file existence |
`,
    },
  },
  {
    slug: 'tags',
    title: { 'zh-CN': '标签与层级', 'en-US': 'Tags and hierarchy' },
    summary: {
      'zh-CN': '创建、批量添加和筛选标签，并理解当前标签模型与限制。',
      'en-US': 'Create, bulk-add and filter tags, including the current tag model and limits.',
    },
    keywords: ['彩色标签', '标签', '层级', 'tags', 'tag', '标签树'],
    entry: 'header',
    related: ['library', 'library-cards', 'bulk-actions', 'troubleshooting'],
    markdown: {
      'zh-CN': `## 适用功能与前置条件

标签用于文件分类和搜索，不属于访问权限。当前界面使用逗号分隔输入，侧栏以标签树展示包含 \`/\` 的层级。

## 操作步骤

1. 在文件详情、卡片标签按钮或批量操作中输入标签，多个标签用逗号分隔。
2. 单个文件保存时会替换为输入列表；批量「添加标签」会保留原有标签并去重。
3. 在侧栏搜索标签，展开层级树并点击标签筛选文件。
4. 使用顶部搜索中的 \`#标签\` 或 \`-#标签\` 做包含、排除过滤。
5. 标签较多时先统一命名规则，例如 \`项目/年份/用途\`，避免同义词分散。

## 配置示例

- 输入：\`design, 产品/官网, 2026/campaign\`
- 筛选：\`#产品/官网\`；排除：\`-#draft\`
- 合法字符：字母、数字、中文/日文/韩文、下划线、连字符和层级斜杠；保存时会转为小写。

## 限制与安全

单个标签最长 512 个字符；非法标签会被忽略，重复标签会合并。卡片只显示前三个标签，完整列表在详情中查看。当前没有彩色胶囊配色、全局标签改色、跨文件重命名或批量移除标签的界面；颜色筛选不能作为当前能力使用。标签可能包含内部项目名，公开分享文件时不要假设标签会随文件一起隐藏或自动公开。

## 常见问题

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| 标签保存后消失 | 含非法字符、为空或超过长度 | 使用字母、数字、CJK、下划线、连字符与斜杠 |
| 批量添加后重复 | 同一标签大小写或空格不同 | 规范化命名；服务端会小写并去重 |
| 侧栏筛选出更多文件 | 层级标签会匹配子标签 | 使用搜索排除或调整标签粒度 |
| 找不到改色入口 | 当前版本未实现标签配色 | 使用现有文本标签，不依赖颜色识别 |
| 卡片只显示部分标签 | 卡片最多显示三个 | 打开详情查看完整标签 |
`,
      'en-US': `## Scope and prerequisites

Tags organize and search files; they are not permissions. The current UI accepts comma-separated values and shows slash-separated hierarchy in the sidebar tree.

## Steps

1. Enter tags in file details, the card tag action or bulk actions. Separate multiple tags with commas.
2. Saving one file replaces its tag list; batch **Add tags** preserves existing tags and removes duplicates.
3. Search the sidebar, expand the hierarchy and select a tag to filter files.
4. Use \`#tag\` and \`-#tag\` in search to include or exclude tags.
5. Standardize names such as \`project/year/purpose\` to avoid scattered synonyms.

## Example

- Input: \`design, product/site, 2026/campaign\`
- Filter: \`#product/site\`; exclude: \`-#draft\`
- Allowed characters: letters, numbers, CJK, underscores, hyphens and slashes. Values are normalized to lowercase.

## Limits and security

A tag is limited to 512 characters. Invalid tags are ignored and duplicates are merged. Cards show only the first three tags; details show the full list. Colored capsules, palette editing, global rename and batch tag removal are not currently implemented. Do not rely on color as an available filter. Tags may contain internal project names; do not assume they are hidden or automatically published with a shared file.

## Troubleshooting

| Symptom | Cause | Action |
| --- | --- | --- |
| Saved tag disappeared | Empty, too long or invalid characters | Use letters, numbers, CJK, underscores, hyphens and slashes |
| Duplicate tags after batch add | Case or whitespace variants | Standardize names; the server lowercases and deduplicates |
| Sidebar returns extra files | Parent tags match descendants | Use search exclusion or a more specific tag |
| No color control | Tag colors are not implemented | Use text labels and do not rely on color |
| Card shows only some tags | Cards display at most three | Open details for the complete list |
`,
    },
  },
  {
    slug: 'bulk-actions',
    title: { 'zh-CN': '批量操作与筛选', 'en-US': 'Bulk actions and filters' },
    summary: {
      'zh-CN': '选择多个文件后复制、下载、移动、添加标签、设置访问状态或删除。',
      'en-US': 'Select files to copy, download, move, tag, set access status or delete in bulk.',
    },
    keywords: ['批量操作', '多选', '智能筛选', 'bulk-actions', 'bulk', 'select'],
    entry: 'header',
    related: ['library', 'tags', 'trash', 'albums', 'public-gallery'],
    markdown: {
      'zh-CN': `## 适用功能与前置条件

批量操作作用于当前已加载列表中所选文件，不是自动选中所有搜索结果。桌面端显示工具栏，移动端通过「操作」按钮打开同一组动作。

## 操作步骤

1. 在文件库勾选单个文件、选择当前页，或用鼠标在网格空白处拖动框选。
2. 确认选中数量，然后选择复制链接、下载、移动、添加标签、White、Block 或删除。
3. 复制只生成当前格式的原始链接；下载会将所选文件打包为 ZIP。
4. 移动和添加标签会在弹层中确认目标；删除会再次确认并进入回收站。
5. 操作后检查列表与 Toast。部分文件失败时，先刷新确认成功项，再单独重试失败项。

## 配置示例

- 当前页每页 30 个文件；「选择本页」不会自动选择尚未加载的页面。
- 批量标签：输入 \`campaign, 2026\`，动作是追加而不是替换。
- 访问状态：\`White\` 表示白名单，\`Block\` 表示阻止；普通状态当前没有批量按钮，需通过管理 API 设置。

## 限制与安全

当前没有批量收藏/置顶、加入相册、画廊发布/移出、访问状态恢复普通、复制多种链接格式、保存筛选视图、重复 SHA-256 或大文件专用筛选。接口可能返回 207 与逐项失败，但当前页面只显示失败提示，不提供逐项重试列表。批量删除是软删除，不会立即释放存储；下载 ZIP 会读取所选文件，请确认没有私有或受限内容。

## 常见问题

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| 选中数量少于预期 | 只选择了当前页或框选未覆盖全部卡片 | 加载更多后继续选择 |
| 提示失败但部分已成功 | 批量接口返回部分失败 | 刷新列表并逐个检查失败文件 |
| 找不到批量收藏 | 当前界面未实现 | 在卡片或详情中逐个设置 |
| 找不到已分享/重复文件筛选 | 智能筛选尚未实现 | 使用搜索、标签和现有侧栏筛选 |
| 删除后空间未释放 | 文件仍在回收站保留 | 按保留策略等待清理或手动彻底删除 |
`,
      'en-US': `## Scope and prerequisites

Bulk actions apply to selected files in the currently loaded list, not automatically to every search result. Desktop shows a toolbar; mobile exposes the same actions through **Actions**.

## Steps

1. Select individual files, select the current page, or drag a selection rectangle over empty grid space.
2. Check the count, then choose copy links, download, move, add tags, White, Block or delete.
3. Copy produces original links in the current format; download packages the selected files as a ZIP.
4. Move and tag actions ask for their target values. Delete asks for confirmation and moves files to trash.
5. Review the list and toast afterward. If some files fail, refresh to confirm successes and retry failures individually.

## Example

- The current page contains 30 files. **Select page** does not select pages that have not loaded.
- Batch tags: \`campaign, 2026\` are appended rather than replacing existing tags.
- Access: \`White\` means allowlisted and \`Block\` means blocked; restoring normal has no bulk button and requires the management API.

## Limits and security

Bulk favorite/pin, add to album, gallery publish/unpublish, restore normal access, multiple copy formats, saved views, duplicate SHA-256 and large-file filters are not currently available. The API can return 207 with per-item failures, but the UI only shows a failure notice and has no per-item retry list. Bulk delete is a soft delete and does not immediately free storage. ZIP download reads every selected file, so confirm no private or restricted content is included.

## Troubleshooting

| Symptom | Cause | Action |
| --- | --- | --- |
| Fewer files selected than expected | Only the current page or part of the marquee was selected | Load more and continue selecting |
| Failure notice after some success | The bulk endpoint returned partial failure | Refresh and inspect failed files individually |
| No bulk favorite action | The control is not implemented | Set favorites from each card or detail view |
| No shared/duplicate filter | Smart filters are not implemented | Use search, tags and existing sidebar filters |
| Space did not drop after delete | Files remain in trash | Wait for retention cleanup or purge them |
`,
    },
  },
  {
    slug: 'keyboard-shortcuts',
    title: { 'zh-CN': '键盘操作与快捷键', 'en-US': 'Keyboard operation and shortcuts' },
    summary: {
      'zh-CN': '使用当前键盘路径完成上传、筛选、卡片菜单与弹层操作。',
      'en-US': 'Use current keyboard paths for upload, filters, card menus and dialogs.',
    },
    keywords: ['快捷键', '键盘', '焦点', 'keyboard-shortcuts', 'keyboard', 'shortcut'],
    entry: 'header',
    related: ['library-cards', 'library', 'web-upload', 'troubleshooting'],
    markdown: {
      'zh-CN': `## 适用功能与前置条件

当前版本优先依赖原生按钮、复选框、输入框和弹层的键盘行为。单字母快捷键与全局 \`?\` 帮助快捷键属于计划能力，当前不能使用。

## 操作步骤

1. 使用 \`Tab\` / \`Shift+Tab\` 在页面控件间移动，按 \`Enter\` 或 \`Space\` 激活按钮和复选框。
2. 上传页目录输入框使用 \`↑\`、\`↓\` 选择建议，\`Enter\` 确认，\`Escape\` 关闭建议。
3. 文件库聚焦卡片主按钮后，按 \`ContextMenu\` 或 \`Shift+F10\` 打开同一套更多操作菜单。
4. 弹层中继续使用 Tab 移动，按 Escape 关闭；关闭后焦点应回到触发控件。
5. 若焦点看不见，先刷新页面并确认没有鼠标遗留的悬停状态，再继续键盘操作。

## 配置示例

| 当前按键 | 行为 |
| --- | --- |
| \`Tab\` / \`Shift+Tab\` | 正向或反向移动焦点 |
| \`Enter\` / \`Space\` | 激活原生按钮或复选框 |
| \`↑\` / \`↓\` / \`Enter\` / \`Escape\` | 操作目录建议 |
| \`ContextMenu\` / \`Shift+F10\` | 打开聚焦卡片的操作菜单 |
| \`Escape\` | 关闭当前弹层或建议 |

计划但当前不可用：\`?\` 打开帮助、\`F\` 收藏、\`P\` 置顶、\`S\` 分享、\`T\` 标签、\`Delete\` 删除。

## 限制与安全

不要在输入框、文本域或弹层中依赖计划中的全局单字母快捷键，否则可能输入字符而不是执行命令。当前卡片快捷操作按钮不是完整独立焦点路径，键盘用户应使用卡片主按钮与菜单。危险操作仍必须经过确认，不能用快捷键绕过。第三方客户端的快捷键由其自身决定，与图床网页不同。

## 常见问题

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| 按 F/P/S 没反应 | 单字母快捷键尚未实现 | 使用卡片按钮或更多菜单 |
| 按 ? 没有帮助 | 全局帮助快捷键尚未实现 | 点击头部帮助链接 |
| 右键菜单键盘入口无效 | 未聚焦卡片主按钮 | 先用 Tab 聚焦卡片再按 Shift+F10 |
| Escape 后焦点丢失 | 弹层关闭路径异常 | 用 Tab 回到触发控件并反馈问题 |
| 快捷键触发输入 | 焦点仍在表单控件中 | 先移出输入框，再使用页面导航 |
`,
      'en-US': `## Scope and prerequisites

This version relies on native buttons, checkboxes, inputs and dialog keyboard behavior. Single-letter shortcuts and a global \`?\` help shortcut are planned and are not currently available.

## Steps

1. Use \`Tab\` / \`Shift+Tab\` to move between controls and \`Enter\` or \`Space\` to activate buttons and checkboxes.
2. In the upload folder combobox, use \`↑\` and \`↓\` to choose suggestions, \`Enter\` to accept and \`Escape\` to close them.
3. In the library, focus a card button and press \`ContextMenu\` or \`Shift+F10\` to open the same **More** menu.
4. Use Tab inside dialogs and Escape to close them. Focus should return to the triggering control.
5. If focus is not visible, refresh and confirm no hover-only state is hiding it before continuing.

## Example

| Current key | Behavior |
| --- | --- |
| \`Tab\` / \`Shift+Tab\` | Move focus forward or backward |
| \`Enter\` / \`Space\` | Activate a native button or checkbox |
| \`↑\` / \`↓\` / \`Enter\` / \`Escape\` | Operate folder suggestions |
| \`ContextMenu\` / \`Shift+F10\` | Open the focused card action menu |
| \`Escape\` | Close the current dialog or suggestions |

Planned but unavailable: \`?\` for help, \`F\` favorite, \`P\` pin, \`S\` share, \`T\` tags and \`Delete\` delete.

## Limits and security

Do not rely on planned global letter shortcuts while an input, textarea or dialog has focus; the key may type a character instead. Current card action buttons are not a complete independent focus path, so keyboard users should use the card button and menu. Dangerous actions still require confirmation. Third-party clients define their own shortcuts independently of the web app.

## Troubleshooting

| Symptom | Cause | Action |
| --- | --- | --- |
| F/P/S does nothing | Letter shortcuts are not implemented | Use card buttons or the More menu |
| ? does not open help | The global help shortcut is not implemented | Use the header help link |
| Keyboard menu does not open | The card button is not focused | Tab to the card and press Shift+F10 |
| Focus is lost after Escape | The dialog close path failed | Tab back to the trigger and report the issue |
| A shortcut types text | Focus remains in a form control | Leave the input before using page navigation |
`,
    },
  },
  {
    slug: 'trash',
    title: { 'zh-CN': '回收站与彻底删除', 'en-US': 'Trash and permanent deletion' },
    summary: {
      'zh-CN': '恢复软删除文件，并理解保留期与永久删除的存储影响。',
      'en-US': 'Restore soft-deleted files and understand retention and permanent deletion.',
    },
    keywords: ['回收站', '恢复', '软删除', '彻底删除', 'trash', 'restore', 'purge'],
    entry: 'header',
    related: ['library', 'bulk-actions', 'backup-restore', 'troubleshooting'],
    markdown: {
      'zh-CN': `## 适用功能与前置条件

回收站仅对所有者显示。文件库中的删除是软删除：记录进入回收站，文件不再出现在正常列表或直链服务中，但存储对象不会立即删除。

## 操作步骤

1. 在图床导航打开「回收站」，查看文件名、大小和删除时间。
2. 需要恢复时，勾选文件并选择「恢复」，或点击单行恢复按钮。
3. 恢复后返回文件库确认文件与访问状态；恢复不会把文件自动发布到公开画廊。
4. 确认不再需要时，选择「彻底删除」。该操作不可撤销，并会尝试删除存储对象和数据库记录。
5. 如果彻底删除部分失败，刷新回收站；失败记录会保留，便于后续重试。

## 配置示例

- 默认保留期：\`30 天\`，可在「设置 → 其他」设置为 \`1–3650\` 天。
- 每小时维护任务按删除时间清理过期文件，每批最多处理 100 个。
- 恢复请求一次最多 1000 个文件；彻底删除一次最多 100 个文件。

## 限制与安全

软删除期间仍占用渠道空间和配额，不要把它当作立即释放存储的手段。超过保留期的文件由维护任务清理，具体执行时间可能晚于保留期边界。彻底删除会移除文件标签、分享关联和相册成员关系；已删除文件无法通过恢复找回。执行前先确认备份和分享影响。

## 常见问题

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| 删除后文件仍占空间 | 文件只在回收站软删除 | 等待保留期或手动彻底删除 |
| 恢复后没有分享链接 | 分享未随恢复自动重建 | 在文件库重新创建分享 |
| 过期文件仍在回收站 | 维护任务尚未执行或清理失败 | 查看维护状态，稍后刷新或手动清理 |
| 彻底删除提示失败 | 渠道对象删除失败 | 保留记录，检查渠道配置后重试 |
| 找不到回收站 | 当前账号不是所有者 | 使用所有者账号 |
`,
      'en-US': `## Scope and prerequisites

Trash is visible to owners only. Deleting from the library is a soft delete: the record moves to trash and disappears from normal lists and direct file serving, but the stored object is not immediately removed.

## Steps

1. Open **Trash** and review file names, sizes and deletion times.
2. To restore, select files and choose **Restore**, or use a row's restore button.
3. Return to the library and verify the file and access state. Restore does not publish it to the public gallery.
4. When the file is no longer needed, choose **Delete permanently**. This cannot be undone and attempts to remove both the object and database record.
5. If permanent deletion partially fails, refresh trash. Failed records remain available for retry.

## Example

- Default retention: \`30 days\`, configurable from \`1\` to \`3650\` days under **Settings → Other**.
- An hourly maintenance job removes expired files in batches of up to 100.
- Restore accepts up to 1000 files per request; permanent deletion accepts up to 100.

## Limits and security

Soft-deleted files still consume channel space and quota. The maintenance job may run after the exact retention boundary. Permanent deletion removes tag, share and album-membership associations; purged files cannot be restored. Confirm backups and sharing impact before proceeding.

## Troubleshooting

| Symptom | Cause | Action |
| --- | --- | --- |
| Space is still used after delete | The file is only in trash | Wait for retention or purge it |
| No share link after restore | Shares are not recreated automatically | Create a new share from the library |
| Expired file remains in trash | Maintenance has not run or cleanup failed | Check maintenance, refresh or purge manually |
| Permanent delete failed | Channel object deletion failed | Keep the record, fix the channel and retry |
| Trash is unavailable | The account is not an owner | Use an owner account |
`,
    },
  },
  {
    slug: 'albums',
    title: { 'zh-CN': '相册', 'en-US': 'Albums' },
    summary: {
      'zh-CN': '创建相册、添加文件、编辑信息并通过密码或有效期分享。',
      'en-US': 'Create albums, add files, edit metadata and share with a password or expiry.',
    },
    keywords: ['相册', '封面', '排序', '分享', 'albums', 'album'],
    entry: 'header',
    related: ['library', 'file-share', 'public-gallery', 'trash'],
    markdown: {
      'zh-CN': `## 适用功能与前置条件

相册仅对所有者的图床界面开放。相册是文件集合，不会复制文件，也不会改变文件原有的访问状态。

## 操作步骤

1. 打开「相册」，选择「新建相册」，填写名称和描述并保存。
2. 打开相册，点击「添加文件」，搜索并勾选文件后确认。
3. 点击文件可在新标签打开；点击文件右上角关闭按钮只会将其移出相册。
4. 使用编辑按钮修改名称或描述，使用删除按钮删除整个相册。
5. 点击「分享」，可选密码和过期时间；创建后立即复制链接，因为列表不会再次显示完整 token。

## 配置示例

- 名称最多 80 个字符，描述最多 500 个字符。
- 单次最多添加或移除 100 个文件，每个相册最多 500 个文件。
- 文件按加入时间、文件 id 排序；相册列表按更新时间倒序。
- 分享地址：\`/imgbed/album/<token>\`；密码长度 8–128，过期时间最远一年。

## 限制与安全

当前没有自定义排序、拖拽排序、相册内搜索或封面选择；列表使用文件缩略图，但没有独立封面字段。一个相册同时只有一个有效分享，重新创建分享会替换旧 token。删除相册或移出文件不会删除原文件。分享仍受每个文件的访问策略约束，被阻止或删除的文件不会出现在公开相册中。

## 常见问题

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| 无法添加文件 | 超过 500 个上限或文件不存在 | 移出不需要的文件或检查源文件 |
| 分享后看不到全部文件 | 文件被阻止、删除或访问策略拒绝 | 在文件库检查每个文件的访问状态 |
| 旧相册分享失效 | 新分享替换了旧 token | 使用最新链接或撤销后重新创建 |
| 无法调整顺序 | 自定义排序尚未实现 | 按当前加入顺序使用 |
| 删除相册后文件消失 | 误把删除相册理解为保留文件 | 原文件仍在文件库；若已单独删除请检查回收站 |
`,
      'en-US': `## Scope and prerequisites

Albums are available in the owner's image hosting UI. An album is a collection of references; it does not copy files or change their access status.

## Steps

1. Open **Albums**, choose **Create album**, enter a name and description, then save.
2. Open the album, choose **Add files**, search and select files, then confirm.
3. Open a file in a new tab from its tile. The close control removes it from the album only.
4. Edit the album name or description, or delete the entire album.
5. Choose **Share**, optionally set a password and expiry, then copy the URL immediately. The list does not reveal the full token again.

## Example

- Name: up to 80 characters; description: up to 500 characters.
- Add or remove up to 100 files per request; each album holds up to 500 files.
- Files are ordered by join time and file id; albums are ordered by update time descending.
- Share route: \`/imgbed/album/<token>\`; passwords are 8–128 characters and expiry is at most one year.

## Limits and security

Custom ordering, drag sorting, in-album search and cover selection are not currently implemented. Tiles use file thumbnails, but there is no separate cover field. An album has one active share at a time; creating another replaces the old token. Deleting an album or removing a file does not delete the source file. Shared files still follow their access policy, so blocked or deleted files are excluded.

## Troubleshooting

| Symptom | Cause | Action |
| --- | --- | --- |
| Cannot add files | Album reached 500 files or a file is missing | Remove unneeded files or check the source |
| Shared album omits files | Files are blocked, deleted or denied | Review each file's access state |
| Old album share stopped working | A new share replaced its token | Use the latest URL or revoke and recreate |
| Cannot reorder files | Custom sorting is not implemented | Use the current join order |
| Files disappeared after album deletion | Album deletion was confused with file deletion | Source files remain in the library; check trash only if separately deleted |
`,
    },
  },
  {
    slug: 'file-share',
    title: { 'zh-CN': '文件分享', 'en-US': 'File sharing' },
    summary: {
      'zh-CN': '创建带密码和有效期的文件分享，并安全地撤销失效链接。',
      'en-US': 'Create password-protected, expiring file shares and revoke stale links safely.',
    },
    keywords: ['文件分享', '分享链接', '密码', '过期', '撤销', 'file-share', 'share'],
    entry: 'header',
    related: ['albums', 'public-gallery', 'library-cards', 'tokens', 'troubleshooting'],
    markdown: {
      'zh-CN': `## 适用功能与前置条件

文件分享为单个文件生成独立 token。服务端只保存 token 哈希，完整地址只在创建响应和当前弹层中展示。

## 操作步骤

1. 在文件卡片、详情或右键菜单中选择「分享」。
2. 可选填写 8–128 位密码，并选择未来的过期时间；最远一年。
3. 创建后立即复制 \`/imgbed/share/<token>\` 地址，并在无痕窗口验证密码与访问。
4. 有效分享列表显示是否有密码和过期时间，可逐条撤销。
5. 链接丢失、泄露或接收人变更时，撤销旧分享并创建新分享；旧 token 撤销后立即失效。

## 配置示例

- 无密码：\`https://img.example.com/imgbed/share/<token>\`
- 有密码：密码 \`correct-horse-battery\`，过期时间 \`2026-12-31 23:59\`
- 请求头不要携带图床 API Token；公开分享页使用自己的密码解锁流程。

## 限制与安全

当前界面和公开 API 没有「轮换链接」操作，不能找回已丢失的 token；请使用撤销后新建。分享不会绕过文件的 Block、White 或内容访问策略。密码解锁后的会话有限，接收者仍可能复制或转发文件，敏感内容应使用受控渠道。分享弹层关闭后完整 URL 不再显示，请勿只保存分享 id。

## 常见问题

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| 打开分享显示不存在 | token 错误、已撤销或已过期 | 创建新分享并发送最新完整地址 |
| 需要输入密码 | 分享创建时设置了密码 | 使用原密码；连续失败会触发限流 |
| 密码正确但仍无法访问 | 文件访问策略拒绝或文件已删除 | 检查文件状态与访问设置 |
| 丢失原链接 | 完整 token 不会保存为可读字段 | 撤销旧分享并新建 |
| 找不到轮换按钮 | 当前版本未提供轮换 UI/API | 使用撤销后新建 |
`,
      'en-US': `## Scope and prerequisites

A file share creates an independent token for one file. The server stores only the token hash; the full URL appears in the creation response and current dialog only.

## Steps

1. Choose **Share** from a card, detail view or context menu.
2. Optionally enter an 8–128 character password and a future expiry, at most one year away.
3. Copy the \`/imgbed/share/<token>\` URL immediately and verify password and access in a private window.
4. The active-share list shows password presence and expiry, with a revoke action for each share.
5. If a link is lost, leaked or sent to the wrong person, revoke it and create a new share. Revoked tokens stop working immediately.

## Example

- No password: \`https://img.example.com/imgbed/share/<token>\`
- Protected: password \`correct-horse-battery\`, expiry \`2026-12-31 23:59\`
- Do not send an image hosting API token to the public share page; it uses its own password unlock flow.

## Limits and security

The current UI and public API do not provide link rotation, and a lost token cannot be recovered; revoke and recreate instead. A share does not bypass Block, White or content access policy. Password sessions are limited, but recipients can still copy or redistribute the file. Use controlled channels for sensitive content. Closing the dialog hides the full URL, so do not save only the share id.

## Troubleshooting

| Symptom | Cause | Action |
| --- | --- | --- |
| Share not found | Wrong, revoked or expired token | Create a new share and send the full latest URL |
| Password requested | The share was created with a password | Use the original password; repeated failures are rate-limited |
| Correct password but access denied | File policy blocks access or the file is gone | Check file state and access settings |
| Original link lost | The full token is not stored as readable data | Revoke the old share and create another |
| No rotate button | Rotation is not exposed in this version | Revoke and recreate |
`,
    },
  },
  {
    slug: 'random-api',
    title: { 'zh-CN': '随机图 API', 'en-US': 'Random image API' },
    summary: {
      'zh-CN': '开放受限目录中的随机图片，并掌握 URL 参数、返回格式与限流。',
      'en-US': 'Serve random images from allowed folders with URL parameters, formats and rate limits.',
    },
    keywords: ['随机图', '随机 API', 'random-api', 'random', 'orientation'],
    entry: 'header',
    related: ['public-gallery', 'processing', 'troubleshooting'],
    markdown: {
      'zh-CN': `## 适用功能与前置条件

随机图 API 是无需登录的公开端点，但仍受独立开关、允许目录、文件访问状态和 IP 限流约束。它不要求同时开启公开画廊。

## 操作步骤

1. 所有者打开「设置 → 其他」，启用随机图 API。
2. 填写允许目录，多个目录用逗号分隔；留空表示不提供随机文件，\`*\` 表示允许全部正常文件。
3. 请求 \`/imgbed/random\`，按需添加目录、内容类型和方向参数。
4. 需要图片地址时使用默认 JSON；嵌入 \`<img>\` 时使用 \`type=img\` 获取 302 跳转。
5. 用无敏感信息的测试目录验证返回，确认没有暴露私有或阻止访问的文件。

## 配置示例

\`\`\`sh
curl 'https://img.example.com/imgbed/random?dir=wallpapers&content=image&orientation=landscape&type=img'
curl 'https://img.example.com/imgbed/random?content=image&form=text'
\`\`\`

- \`dir\`：必须在允许目录内。
- \`content\`：逗号分隔，默认 \`image\`。
- \`orientation\`：\`landscape\`、\`portrait\`、\`square\` 或 \`auto\`。
- 默认返回 \`{"url":"..."}\`；\`form=text\` 返回纯文本；\`type=img\` 返回 302。

## 限制与安全

响应使用 \`Cache-Control: no-store\` 并允许跨域；每个 IP 每分钟最多 120 次。只选择访问状态为 normal 的文件，白名单模式下还要求 White。没有匹配文件时返回 HTTP 200 和空 JSON \`{}\`。随机选择不保证每次不同，也不要通过 \`*\` 公开整个文件库。

## 常见问题

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| 403 Random is disabled | 随机图 API 未启用 | 在设置中启用并保存 |
| 403 Directory not allowed | 请求目录不在白名单 | 使用允许目录或修正配置 |
| 429 | 触发 IP 限流 | 按 Retry-After 退避，避免高频刷新 |
| 返回空对象 | 没有符合目录、类型或方向的文件 | 检查候选文件与参数 |
| 每次结果相同 | 随机选择允许重复 | 不要将重复视为故障 |
`,
      'en-US': `## Scope and prerequisites

The random API is public and requires no login, but it follows its own switch, allowed folders, file access state and IP rate limit. It does not require the public gallery to be enabled.

## Steps

1. An owner opens **Settings → Other** and enables the random image API.
2. Configure allowed folders separated by commas. Empty provides no random files; \`*\` allows all normal files.
3. Request \`/imgbed/random\` with optional folder, content type and orientation parameters.
4. Use default JSON for a URL, or \`type=img\` for a 302 redirect suitable for an image element.
5. Verify with a harmless test folder and confirm private or blocked files are not exposed.

## Example

\`\`\`sh
curl 'https://img.example.com/imgbed/random?dir=wallpapers&content=image&orientation=landscape&type=img'
curl 'https://img.example.com/imgbed/random?content=image&form=text'
\`\`\`

- \`dir\`: must be inside an allowed folder.
- \`content\`: comma-separated, default \`image\`.
- \`orientation\`: \`landscape\`, \`portrait\`, \`square\` or \`auto\`.
- Default response: \`{"url":"..."}\`; \`form=text\` returns plain text; \`type=img\` returns 302.

## Limits and security

Responses use \`Cache-Control: no-store\` and allow cross-origin access. Each IP is limited to 120 requests per minute. Only normal-access files are selected, plus White files in whitelist mode. No match returns HTTP 200 with \`{}\`. Random selection may repeat, and \`*\` should not be used to expose the entire library.

## Troubleshooting

| Symptom | Cause | Action |
| --- | --- | --- |
| 403 Random is disabled | The random API is off | Enable and save the setting |
| 403 Directory not allowed | Requested folder is outside the allowlist | Use an allowed folder or fix configuration |
| 429 | IP rate limit reached | Back off using Retry-After and avoid refresh loops |
| Empty object | No file matches folder, type or orientation | Check candidates and parameters |
| Repeated image | Random selection permits duplicates | Repetition is not a failure |
`,
    },
  },
  {
    slug: 'guest-upload',
    title: { 'zh-CN': '访客上传', 'en-US': 'Guest upload' },
    summary: {
      'zh-CN': '在固定目录中开放匿名上传，并理解当前配额、凭据与滥用限制。',
      'en-US': 'Allow anonymous uploads into a fixed folder and understand current quota and abuse controls.',
    },
    keywords: ['访客上传', '匿名上传', 'guest-upload', 'guest', 'upload'],
    entry: 'header',
    related: ['web-upload', 'processing', 'public-gallery', 'troubleshooting'],
    markdown: {
      'zh-CN': `## 适用功能与前置条件

访客上传默认关闭。开启后，任何能访问 \`/imgbed/guest\` 的人都可以上传；当前没有邀请码、领取凭证或独立访客账号。

## 操作步骤

1. 所有者打开「设置 → 上传」，启用访客上传并填写固定目录。
2. 确认页面默认上传渠道、默认命名方式、文件大小、允许类型和水印设置。
3. 把 \`/imgbed/guest\` 地址发给上传者；页面一次选择一个文件，也可拖入文件。
4. 上传者等待完成，复制返回的绝对地址；失败时按错误提示调整文件或稍后重试。
5. 所有者在文件库检查上传结果；发现滥用时关闭访客上传，必要时删除文件或封禁 IP。

## 配置示例

- 固定目录：\`guest/\`
- 默认渠道与命名：来自「设置 → 页面」，访客不能在上传请求中覆盖。
- 大小与类型：来自「设置 → 上传」，与登录用户共享服务端限制。
- 水印：官方访客页在浏览器中添加；直接调用 API 不会添加。

## 限制与安全

当前没有按访客配额、有效期、撤销链接或上传凭证的管理界面。服务端按 IP 对访客上传请求限流，每分钟最多 10 次，并使用固定目录和默认渠道。页面明确提示上传内容将公开；实际上传成功不代表获得私密存储，最终仍受文件访问、审核和删除策略影响。不要上传身份证、密钥、客户资料或私人照片。

## 常见问题

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| 显示访客上传未开启 | 所有者尚未启用或已关闭 | 联系所有者确认开关 |
| 401 | 没有有效会话且访客上传关闭 | 使用开启后的公开页面 |
| 413 / 415 | 文件超过大小或类型限制 | 压缩或转换后重试 |
| 429 | 触发 IP 限流 | 等待后重试，不要并发刷上传 |
| 无法选择目录或渠道 | 访客模式固定使用所有者配置 | 联系所有者调整默认设置 |
`,
      'en-US': `## Scope and prerequisites

Guest upload is disabled by default. When enabled, anyone who can reach \`/imgbed/guest\` can upload; there are no invitation codes, claim credentials or separate guest accounts.

## Steps

1. An owner opens **Settings → Upload**, enables guest upload and sets a fixed folder.
2. Verify the default channel, naming mode, size limit, allowed types and watermark settings.
3. Share the \`/imgbed/guest\` URL. The page accepts one file at a time and also supports drag and drop.
4. Wait for completion and copy the absolute URL. Follow the displayed error when an upload fails.
5. Review results in the library. If abuse occurs, disable guest upload and delete files or block IPs as needed.

## Example

- Fixed folder: \`guest/\`
- Default channel and naming: from **Settings → Page**; guests cannot override them in upload requests.
- Size and types: from **Settings → Upload**, shared with server-side upload validation.
- Watermark: applied in the browser by the official guest page, not by direct API calls.

## Limits and security

There is currently no per-guest quota, expiry, revocable link or upload-credential UI. The server limits guest upload requests to 10 per minute per IP and forces the configured folder and default channel. The page warns that uploads are public; success does not grant private storage, and access, moderation and deletion policies still apply. Never upload identity documents, credentials, customer records or private photos.

## Troubleshooting

| Symptom | Cause | Action |
| --- | --- | --- |
| Guest upload disabled notice | The owner has not enabled it or turned it off | Ask the owner to confirm the switch |
| 401 | No valid session and guest upload is disabled | Use the public page after it is enabled |
| 413 / 415 | File exceeds size or type limits | Compress or convert the file and retry |
| 429 | IP rate limit reached | Wait and avoid concurrent upload bursts |
| Cannot choose folder or channel | Guest mode uses fixed owner settings | Ask the owner to change the defaults |
`,
    },
  },
  {
    slug: 'stats',
    title: { 'zh-CN': '访问与流量统计', 'en-US': 'Access and traffic statistics' },
    summary: {
      'zh-CN': '查看文件总量、分类、热门与流量排行，并理解采样和日期范围。',
      'en-US': 'Review totals, categories, popular files and bandwidth, including sampling and date scope.',
    },
    keywords: ['流量统计', '访问统计', '采样', '热门', 'stats', 'bandwidth'],
    entry: 'header',
    related: ['library', 'public-gallery', 'file-share', 'backup-restore'],
    markdown: {
      'zh-CN': `## 适用功能与前置条件

状态页统计需要管理权限。数据来自未删除文件及其访问计数，不包含回收站记录。

## 操作步骤

1. 打开「设置 → 状态」，查看文件总数、总大小、总访问、总流量、普通/阻止数量。
2. 查看热门文件、流量排行和分类环图；没有数据时会显示空态而不是错误。
3. 在趋势区域选择开始和结束日期，点击刷新查看上传趋势。
4. 需要核对单个文件时，回到文件库详情查看其访问量与流量。
5. 如果数字看起来偏小，先确认采样说明、缓存与请求方法，再判断是否异常。

## 配置示例

- 默认趋势：从最新上传日期往前 7 天。
- 自定义范围：\`2026-11-01\` 至 \`2026-11-30\`。
- 访问采样：约 10% 的成功 GET 被记录，并按 10 倍加权估算。

## 限制与安全

日期选择只改变上传趋势，不改变顶部总量、分类和排行榜的全量口径。HEAD、缓存命中和失败请求不计入；采样与加权意味着结果是估算而非精确账单。当前状态页没有统计导出按钮。零值可能确实没有数据，也可能是尚无被采样的成功请求，不应直接解释为服务故障。

## 常见问题

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| 访问量低于实际 | 10% 采样、缓存或 HEAD 未计数 | 结合采样说明判断，不用于精确计费 |
| 修改日期后总量不变 | 日期只筛选上传趋势 | 查看趋势图，不把总量当区间统计 |
| 排行榜为空 | 尚无被记录的访问或流量 | 等待成功 GET 被采样后刷新 |
| 显示暂无数据 | 范围内没有上传或分类 | 扩大日期范围或确认已有文件 |
| 状态页加载失败 | 权限、网络或服务端错误 | 使用重试并检查管理权限 |
`,
      'en-US': `## Scope and prerequisites

The status page requires management permission. Statistics cover non-deleted files and their access counters, not trash records.

## Steps

1. Open **Settings → Status** and review total files, bytes, views, bandwidth and normal/blocked counts.
2. Check popular files, bandwidth rankings and the category chart. Empty data is shown separately from errors.
3. Select start and end dates in the trend area, then refresh the upload trend.
4. Open a file's library detail to inspect its individual views and bandwidth.
5. If numbers look low, check sampling, cache behavior and request method before treating it as a fault.

## Example

- Default trend: seven days ending on the newest upload date.
- Custom range: \`2026-11-01\` through \`2026-11-30\`.
- Access sampling: about 10% of successful GETs are recorded and weighted by ten.

## Limits and security

Dates affect only the upload trend, not all-time totals, categories or rankings. HEAD, cache hits and failed requests are not counted. Sampling and weighting produce estimates, not exact billing data. The status page has no statistics export button. Zero can mean no data or no sampled successful request; it is not automatically a service failure.

## Troubleshooting

| Symptom | Cause | Action |
| --- | --- | --- |
| Views lower than expected | 10% sampling, cache hits or HEAD requests | Use the sampling note; do not treat it as exact billing |
| Totals unchanged after date selection | Dates filter only the upload trend | Read the trend chart, not the all-time totals |
| Empty rankings | No recorded views or bandwidth yet | Wait for successful GETs to be sampled and refresh |
| No data message | No uploads or categories in range | Expand the range or confirm files exist |
| Status page failed | Permission, network or server error | Retry and verify management permission |
`,
    },
  },
  {
    slug: 'backup-restore',
    title: { 'zh-CN': '备份与恢复', 'en-US': 'Backup and restore' },
    summary: {
      'zh-CN': '区分元数据 JSON 与完整 ZIP，并安全地恢复图床记录。',
      'en-US': 'Distinguish metadata JSON from full ZIP archives and restore image hosting records safely.',
    },
    keywords: ['备份恢复', '备份', '恢复', 'ZIP', 'backup-restore', 'backup', 'restore'],
    entry: 'header',
    related: ['channels', 'trash', 'stats', 'tokens', 'troubleshooting'],
    markdown: {
      'zh-CN': `## 适用功能与前置条件

备份与恢复需要管理权限。元数据备份用于迁移或修复记录；完整 ZIP 额外包含可读取的文件对象和缩略图，但当前恢复入口只接受元数据 JSON。

## 操作步骤

1. 打开「设置 → 状态」，先记录当前渠道、Token 和 WebDAV 凭据；它们不会包含在备份中。
2. 需要元数据时选择「导出元数据备份」，得到 \`inkstone-imgbed-backup\` 格式的 JSON。
3. 需要留档时选择「导出完整 ZIP」，其中包含 \`metadata.json\`、\`objects/\` 和可用缩略图。
4. 恢复前确认目标实例和同 ID 覆盖风险，选择元数据 JSON 并确认。
5. 恢复完成后检查文件、标签、相册、设置和访问状态；分享需要重新创建。

## 配置示例

- 元数据格式：\`format=inkstone-imgbed-backup\`，\`version=2\`。
- 恢复按每批最多 50 个文件发送，设置与其他扩展数据只在首批发送。
- 完整 ZIP 是归档留档格式，不是当前「恢复元数据」按钮可读取的输入。

## 限制与安全

备份不包含渠道配置、API Token、服务端凭据或可用的分享 token；恢复时分享记录会被置为撤销状态，密码与 WebDAV/审核密钥不会从备份覆盖当前值。元数据可能包含上传 IP、地址、对象 key 和外部链接，应按敏感数据保管。同 ID 记录会被覆盖，恢复不是合并视图。外部来源文件没有可导出的本地对象，完整 ZIP 也无法保证重建所有远端内容。

## 常见问题

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| 恢复提示格式不支持 | 选择了 ZIP 或非图床 JSON | 使用元数据 JSON 的 \`metadata.json\` 内容 |
| 恢复后链接打不开 | 渠道未配置或对象不在目标存储 | 先恢复渠道配置，再核验文件对象 |
| 分享链接全部失效 | 备份不保存可用 token | 为需要的文件重新创建分享 |
| 恢复部分失败 | 个别记录或设置无效 | 查看失败数量，修正备份后分批重试 |
| 同 ID 内容被覆盖 | 恢复按 id 替换现有记录 | 恢复前导出当前备份并确认目标实例 |
`,
      'en-US': `## Scope and prerequisites

Backup and restore require management permission. Metadata backup supports migration or record repair; full ZIP additionally contains readable objects and thumbnails, but the current restore control accepts metadata JSON only.

## Steps

1. Open **Settings → Status** and record current channels, tokens and WebDAV credentials separately; they are not included in backups.
2. Choose **Export metadata backup** for JSON in the \`inkstone-imgbed-backup\` format.
3. Choose **Export full ZIP** for an archive containing \`metadata.json\`, \`objects/\` and available thumbnails.
4. Before restoring, confirm the target instance and same-id overwrite risk, then select metadata JSON and confirm.
5. Verify files, tags, albums, settings and access state afterward. Create new shares as needed.

## Example

- Metadata format: \`format=inkstone-imgbed-backup\`, \`version=2\`.
- Restore sends at most 50 files per batch; settings and extras are sent in the first batch.
- Full ZIP is an archival format, not the input currently accepted by **Restore metadata**.

## Limits and security

Backups exclude channel configuration, API tokens, server credentials and usable share tokens. Restored share records are revoked, and password, WebDAV and moderation secrets do not overwrite current values. Metadata may contain upload IPs, addresses, object keys and external links, so protect it as sensitive data. Restore overwrites same-id records rather than merging. External-source files have no local object to export, so ZIP cannot guarantee reconstruction of all remote content.

## Troubleshooting

| Symptom | Cause | Action |
| --- | --- | --- |
| Unsupported backup format | A ZIP or unrelated JSON was selected | Use the \`metadata.json\` content from metadata backup |
| Links fail after restore | Channels are missing or objects are absent | Restore channel configuration and verify objects |
| All share links are invalid | Usable tokens are not backed up | Create new shares for required files |
| Partial restore | Invalid records or settings | Review failure counts, fix the backup and retry in batches |
| Same-id content overwritten | Restore replaces records by id | Export the current backup and confirm the target first |
`,
    },
  },
  {
    slug: 'webdav',
    title: { 'zh-CN': 'WebDAV 客户端接入', 'en-US': 'WebDAV client access' },
    summary: {
      'zh-CN': '通过 Basic Auth 连接图床 WebDAV，管理目录、文件、锁与空目录。',
      'en-US': 'Connect to image hosting over WebDAV with Basic Auth, folders, files, locks and empty directories.',
    },
    keywords: ['WebDAV', 'Basic Auth', 'DAV', '锁', '空目录', '客户端', 'webdav'],
    entry: 'header',
    related: ['channels', 'client-compatibility', 'library', 'troubleshooting'],
    markdown: {
      'zh-CN': `## 适用功能与前置条件

这是 Inkstone 提供的 WebDAV 服务端，不是把 WebDAV 当作存储渠道。它需要所有者在「设置 → 其他」启用，并配置独立用户名、密码和上传渠道。

## 操作步骤

1. 在「设置 → 其他 → WebDAV」启用服务，填写用户名、密码、上传渠道类型和可选渠道名称。
2. 在客户端选择 WebDAV，地址填写 \`https://img.example.com/imgbed/dav/\`，认证选择 Basic Auth。
3. 使用刚配置的用户名和密码连接，先浏览根目录并下载测试文件。
4. 上传一个小文件，确认文件出现在文件库，并验证重命名、移动和删除。
5. 需要空目录时使用客户端的新建文件夹；服务端会保存显式空目录记录。

## 配置示例

- 服务地址：\`https://img.example.com/imgbed/dav/\`
- 认证：\`Basic Auth\`，用户名与密码来自图床设置，不是 API Token。
- PicList WebDAV：使用设置页导出的配置，主机为当前域名的 \`/imgbed/dav\`。
- DAV 声明：\`DAV: 1, 2\`，支持 Class 2 锁。

## 限制与安全

支持 GET、HEAD、PUT、DELETE、PROPFIND、PROPPATCH、MOVE、COPY、MKCOL、LOCK 和 UNLOCK。PROPFIND 的 Depth 只支持 \`0\` 或 \`1\`，单目录列表超过 2000 项返回 507。PUT 是单请求上传，上限 50 MB，不具备网页端的多分片续传；大文件请使用网页上传。水印仍在浏览器端，WebDAV 写入不会添加水印。始终使用 HTTPS，不要复用管理员登录密码。

## 常见问题

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| 401 | 用户名或密码错误 | 使用 WebDAV 专用凭据，不是 API Token |
| 503 | WebDAV 未启用或凭据未配置 | 完成设置并保存 |
| 403 Depth infinity | 客户端请求不支持递归深度 | 将 PROPFIND Depth 设为 0 或 1 |
| 423 Locked | 资源被其他客户端锁定 | 等待锁过期或使用对应 Lock-Token |
| 507 | 目录项目过多 | 拆分目录，避免单层超过 2000 项 |
`,
      'en-US': `## Scope and prerequisites

This is Inkstone's WebDAV server, not WebDAV as a storage channel. An owner must enable it under **Settings → Other** and configure a dedicated username, password and upload channel.

## Steps

1. Enable WebDAV, then set the username, password, upload channel type and optional channel name.
2. Add a WebDAV account in your client using \`https://img.example.com/imgbed/dav/\` and Basic Auth.
3. Connect with those credentials, browse the root and download a test file.
4. Upload a small file, confirm it in the library, then verify rename, move and delete.
5. Use the client's new-folder action when an empty directory is needed; the server stores explicit directory records.

## Example

- Server URL: \`https://img.example.com/imgbed/dav/\`
- Authentication: \`Basic Auth\` with the dedicated WebDAV credentials, not an API token.
- PicList WebDAV: use the settings export, whose host is the current domain's \`/imgbed/dav\`.
- DAV header: \`DAV: 1, 2\`, including Class 2 locks.

## Limits and security

Supported methods are GET, HEAD, PUT, DELETE, PROPFIND, PROPPATCH, MOVE, COPY, MKCOL, LOCK and UNLOCK. PROPFIND Depth accepts only \`0\` or \`1\`; a directory with more than 2000 entries returns 507. PUT is a single request limited to 50 MB and does not provide the web uploader's multipart resume. Use web upload for large files. Watermarking remains browser-side and is not applied to WebDAV writes. Always use HTTPS and do not reuse the owner's login password.

## Troubleshooting

| Symptom | Cause | Action |
| --- | --- | --- |
| 401 | Wrong username or password | Use dedicated WebDAV credentials, not an API token |
| 503 | WebDAV or its credentials are not configured | Complete and save the settings |
| 403 Depth infinity | Client requested unsupported recursion | Set PROPFIND Depth to 0 or 1 |
| 423 Locked | Another client holds a lock | Wait for expiry or send the matching Lock-Token |
| 507 | Too many entries in one directory | Split the directory below 2000 entries |
`,
    },
  },
  {
    slug: 'client-compatibility',
    title: { 'zh-CN': '客户端兼容矩阵', 'en-US': 'Client compatibility matrix' },
    summary: {
      'zh-CN': '按当前导出配置与兼容 profile 选择客户端，并识别待真机验证项目。',
      'en-US': 'Choose clients from current exports and compatibility profiles, including pending device verification.',
    },
    keywords: ['兼容矩阵', '客户端', 'profile', 'client-compatibility', 'compatibility', 'uPic'],
    entry: 'header',
    related: ['picgo', 'sharex', 'obsidian', 'typora-mweb-vscode', 'webdav', 'custom-api', 'tokens'],
    markdown: {
      'zh-CN': `## 适用功能与前置条件

兼容性以当前代码契约和自动化测试为准，不等于所有客户端版本都已真机验证。设置页提供配置导出，服务端为两个 Obsidian 插件提供专用 profile。

## 操作步骤

1. 在图床「设置 → 安全」的客户端导出区域选择存储渠道。
2. 按客户端选择 PicGo、PicList HTTP、PicList WebDAV、ShareX、MWeb 或 uPic。
3.  HTTP 类导出输入最小权限 Token；WebDAV 导出输入 WebDAV 用户名和密码。
4. 导入或填写配置后，用无敏感信息的图片完成一次真实上传并打开返回 URL。
5. 记录客户端版本、配置导出日期和验证结果；升级客户端后重新测试。

## 配置示例

| 客户端 | 当前入口 | 契约状态 |
| --- | --- | --- |
| PicGo | 导出 PicGo | \`file\`，响应 \`0.url\`，有配置回归测试 |
| PicList HTTP | 导出 PicList HTTP | \`file\`，响应 \`0.url\`，有配置回归测试 |
| ShareX | 导出 \`.sxcu\` | \`file\`，JSONPath \`[0].url\` |
| uPic | 导出 uPic | \`file\`，URL 路径 \`[0,"url"]\` |
| MWeb | 导出 MWeb | \`file\`，JSON 路径 \`0/url\` |
| PicList WebDAV | 导出 PicList WebDAV | Basic Auth，地址 \`/imgbed/dav\` |
| Obsidian Custom Image Auto Uploader | \`/api/imgbed/profiles/custom-image-auto-uploader/upload\` | 接受 \`imagefile\` 或 \`file\`，单文件 |
| Obsidian Image Auto Upload remote | \`/api/imgbed/profiles/image-auto-upload-remote/upload\` | 接受重复 \`list\` 或 \`file\`，批量 |

Typora 与 VS Code 没有当前内置原生导出，需使用本地桥接扩展。

## 限制与安全

导出文件可能包含 Token 或 WebDAV 密码，不要提交到仓库。两个 Obsidian profile 已有自动化契约测试，但没有可展示的真机验证日期，应标记为待真机验证。直接由浏览器跨源调用上传 API 可能受 CORS 限制；本地桌面客户端或桥接不受此影响。不要把 Inkstone REST API 当作 S3 endpoint，也不要假设客户端删除行为与服务端一致。

## 常见问题

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| 401 / 403 | Token 无效、过期或权限不足 | 更新最小权限 Token |
| 响应解析失败 | 客户端版本或字段路径不匹配 | 重新导出当前配置并核对 JSON 路径 |
| 浏览器插件跨源失败 | 上传 API 未向该来源开放 CORS | 使用本地桥接或服务端调用 |
| 地址是相对路径 | 导出未使用完整地址返回 | 使用当前导出配置中的 \`returnFormat=full\` |
| 真机结果与测试不同 | 客户端版本或本地桥接行为不同 | 记录版本、错误和请求字段后验证 |
`,
      'en-US': `## Scope and prerequisites

Compatibility is based on current code contracts and automated tests, not a claim that every client version has been verified on a real device. Settings provides exports, and the server provides dedicated profiles for two Obsidian plugins.

## Steps

1. In **Settings → Security**, choose a storage channel in the client export area.
2. Select PicGo, PicList HTTP, PicList WebDAV, ShareX, MWeb or uPic.
3. Enter a minimum-permission token for HTTP exports, or WebDAV credentials for the WebDAV export.
4. Import or enter the configuration, upload a harmless test image and open the returned URL.
5. Record the client version, export date and result. Retest after client upgrades.

## Example

| Client | Current entry | Contract status |
| --- | --- | --- |
| PicGo | Export PicGo | \`file\`, response \`0.url\`, covered by configuration tests |
| PicList HTTP | Export PicList HTTP | \`file\`, response \`0.url\`, covered by configuration tests |
| ShareX | Export \`.sxcu\` | \`file\`, JSONPath \`[0].url\` |
| uPic | Export uPic | \`file\`, URL path \`[0,"url"]\` |
| MWeb | Export MWeb | \`file\`, JSON path \`0/url\` |
| PicList WebDAV | Export PicList WebDAV | Basic Auth at \`/imgbed/dav\` |
| Obsidian Custom Image Auto Uploader | \`/api/imgbed/profiles/custom-image-auto-uploader/upload\` | Accepts \`imagefile\` or \`file\`, one file |
| Obsidian Image Auto Upload remote | \`/api/imgbed/profiles/image-auto-upload-remote/upload\` | Accepts repeated \`list\` or \`file\`, batch |

Typora and VS Code have no current built-in native export and require a local bridge extension.

## Limits and security

Exports may contain tokens or WebDAV passwords; never commit them. The two Obsidian profiles have automated contract tests but no real-device verification date to display, so treat them as pending device verification. Direct browser cross-origin uploads may be limited by CORS; local desktop clients and bridges are unaffected. Do not present the Inkstone REST API as an S3 endpoint or assume client delete behavior matches the server.

## Troubleshooting

| Symptom | Cause | Action |
| --- | --- | --- |
| 401 / 403 | Invalid, expired or insufficient token | Replace the minimum-permission token |
| Response parsing failed | Client version or field path mismatch | Re-export and verify the JSON path |
| Browser plugin CORS failure | Upload API does not allow that origin | Use a local bridge or server-side call |
| Relative URL | Export did not request a full address | Use the current export with \`returnFormat=full\` |
| Device result differs from tests | Client version or local bridge behavior differs | Record version, error and request fields, then verify |
`,
    },
  },
  {
    slug: 'typora-mweb-vscode',
    title: { 'zh-CN': 'Typora、MWeb 与 VS Code', 'en-US': 'Typora, MWeb and VS Code' },
    summary: {
      'zh-CN': '为笔记工具选择 MWeb 原生配置或 PicGo/PicList 本地桥接。',
      'en-US': 'Use native MWeb configuration or a local PicGo/PicList bridge for note-taking tools.',
    },
    keywords: ['Typora', 'MWeb', 'VS Code', 'PicList', 'Custom Command', 'typora-mweb-vscode'],
    entry: 'header',
    related: ['client-compatibility', 'picgo', 'webdav', 'custom-api', 'tokens', 'troubleshooting'],
    markdown: {
      'zh-CN': `## 适用功能与前置条件

MWeb 可使用图床设置页提供的原生自定义图床字段。Typora 和 VS Code 当前没有一键原生导出，需要 PicGo/PicList 本地服务、第三方扩展或 Custom Command 脚本桥接。

## 操作步骤

1. 创建仅允许上传的 Token，并确认图床地址可被本机访问。
2. MWeb：在设置页导出 MWeb 配置，按当前版本导入或填写 API 地址、文件字段、Authorization 和 JSON 路径。
3. Typora：先在图床设置导出 PicList HTTP 配置，在 PicList 中验证上传并启动本地服务，再按 Typora 版本选择 PicGo/PicList 服务。
4. Typora Custom Command：使用本机脚本调用上传接口，只从 stdout 的最后 URL 行读取结果；项目当前不提供该脚本。
5. VS Code：安装并配置 \`vs-picgo\`、\`vs-piclist\` 或让 PicList 本地服务可用，然后用无敏感信息图片测试粘贴上传。

## 配置示例

\`\`\`json
{
  "apiUrl": "https://img.example.com/api/imgbed/upload?returnFormat=full&uploadChannel=cfr2",
  "postFileName": "file",
  "headers": "{\"Authorization\":\"Bearer <redacted-token>\"}",
  "imageUrlPath": "0/url",
  "imageUrlPrefix": ""
}
\`\`\`

- Typora/VS Code 桥接工具必须在本机运行。
- Token 只保存在客户端或密码管理器中。
- 删除笔记图片是否删除远端文件取决于桥接层，不是图床帮助脚本的保证。

## 限制与安全

不要把 REST 上传地址配置成 S3 endpoint。MWeb 的 \`returnFormat=full\` 用于避免相对 URL；其他工具也必须按响应契约读取 \`0.url\`。本地服务端口不要暴露到公网。Custom Command 应检查退出码并避免在日志打印 Token。若客户端自带删除或替换行为，先在测试笔记验证，再处理重要文档。

## 常见问题

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| Typora 找不到上传服务 | 本地 PicGo/PicList 未启动或版本不匹配 | 启动桥接服务并按当前 Typora 文档配置 |
| MWeb 无法解析 URL | JSON 路径或返回格式不正确 | 使用 \`0/url\` 与 \`returnFormat=full\` |
| VS Code 扩展上传失败 | 扩展配置或本地服务不可用 | 更新扩展配置并确认 PicList 服务运行 |
| Custom Command 无输出 | 脚本失败或 stdout 混入日志 | 检查退出码，只输出最后一行 URL |
| 删除图片后远端文件仍在 | 桥接层没有执行远端删除 | 在图床文件库手动处理，不要假设已同步 |
`,
      'en-US': `## Scope and prerequisites

MWeb can use the native custom image hosting fields exported by settings. Typora and VS Code have no one-click native export and require a local PicGo/PicList service, a third-party extension or a Custom Command bridge.

## Steps

1. Create an upload-only token and confirm the machine can reach the image hosting service.
2. MWeb: export the MWeb configuration and import or enter the API URL, file field, Authorization header and JSON path required by the current version.
3. Typora: export PicList HTTP settings, verify an upload in PicList and start its local service, then select PicGo/PicList in the current Typora version.
4. Typora Custom Command: use a local script that calls the upload API and reads only the final URL line from stdout. The project does not provide that script.
5. VS Code: configure \`vs-picgo\`, \`vs-piclist\` or an available PicList service, then test paste upload with a harmless image.

## Example

\`\`\`json
{
  "apiUrl": "https://img.example.com/api/imgbed/upload?returnFormat=full&uploadChannel=cfr2",
  "postFileName": "file",
  "headers": "{\"Authorization\":\"Bearer <redacted-token>\"}",
  "imageUrlPath": "0/url",
  "imageUrlPrefix": ""
}
\`\`\`

- Typora/VS Code bridge tools must run locally.
- Keep tokens only in the client or a password manager.
- Whether deleting a note image deletes the remote file depends on the bridge, not on this help script.

## Limits and security

Do not configure the REST upload URL as an S3 endpoint. MWeb uses \`returnFormat=full\` to avoid relative URLs; other tools must also read the \`0.url\` response contract. Do not expose local service ports publicly. Custom Command should check exit codes and avoid logging tokens. Test client delete or replacement behavior in a scratch note before using important documents.

## Troubleshooting

| Symptom | Cause | Action |
| --- | --- | --- |
| Typora has no upload service | Local PicGo/PicList is stopped or incompatible | Start the bridge and configure the current Typora version |
| MWeb cannot parse the URL | Wrong JSON path or return format | Use \`0/url\` with \`returnFormat=full\` |
| VS Code extension upload fails | Extension config or local service is unavailable | Update settings and confirm PicList is running |
| Custom Command has no output | Script failed or stdout contains logs | Check the exit code and print only the final URL |
| Remote file remains after image deletion | The bridge does not delete remote files | Remove it manually in the library; do not assume synchronization |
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
