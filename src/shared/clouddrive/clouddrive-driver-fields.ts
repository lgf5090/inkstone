/** Configuration field definitions for each cloud drive driver. */
import { field } from './clouddrive-driver-types'
export const S3_FIELDS = [
  field('provider', 'select', 'config', {
    defaultValue: 'other',
    options: [
      { value: 'r2', labelKey: 'clouddrive.admin.storage.provider_r2' },
      { value: 'b2', labelKey: 'clouddrive.admin.storage.provider_b2' },
      { value: 'aws', labelKey: 'clouddrive.admin.storage.provider_aws' },
      { value: 'oss', labelKey: 'clouddrive.admin.storage.provider_oss' },
      { value: 'other', labelKey: 'clouddrive.admin.storage.provider_other' },
    ],
  }),
  field('endpoint', 'url', 'config', { required: true, placeholder: 'https://s3.example.com' }),
  field('bucketName', 'text', 'config', { required: true }),
  field('region', 'text', 'config', { defaultValue: 'auto' }),
  field('pathStyle', 'boolean', 'config', { defaultValue: true }),
  field('rootPath', 'text', 'config', { placeholder: '/' }),
  field('customHost', 'url', 'config'),
  field('accessKeyId', 'text', 'credentials'),
  field('secretAccessKey', 'password', 'credentials', { secret: true }),
] as const

export const WEBDAV_FIELDS = [
  field('baseUrl', 'url', 'config', { required: true, placeholder: 'https://dav.example.com/dav' }),
  field('rootPath', 'text', 'config', { placeholder: '/' }),
  field('username', 'text', 'credentials'),
  field('password', 'password', 'credentials', { secret: true }),
] as const

export const GITHUB_FIELDS = [
  field('repo', 'text', 'config', { required: true, placeholder: 'owner/name' }),
  field('branch', 'text', 'config', { placeholder: 'main' }),
  field('rootPath', 'text', 'config', { placeholder: '/' }),
  field('token', 'password', 'credentials', { secret: true }),
] as const

export const HUGGINGFACE_FIELDS = [
  field('repo', 'text', 'config', { required: true, placeholder: 'owner/name' }),
  field('repoType', 'select', 'config', {
    defaultValue: 'model',
    options: [
      { value: 'model', labelKey: 'clouddrive.storage.repo_type_model' },
      { value: 'dataset', labelKey: 'clouddrive.storage.repo_type_dataset' },
    ],
  }),
  field('revision', 'text', 'config', { defaultValue: 'main' }),
  field('rootPath', 'text', 'config', { placeholder: '/' }),
  field('token', 'password', 'credentials', { secret: true }),
] as const

export const DISCORD_FIELDS = [
  field('channelId', 'text', 'config', { required: true }),
  field('botToken', 'password', 'credentials', { secret: true }),
] as const

export const TELEGRAM_FIELDS = [
  field('chatId', 'text', 'config', { required: true }),
  field('botToken', 'password', 'credentials', { secret: true }),
] as const

export const ONEDRIVE_FIELDS = [
  field('driveId', 'text', 'config'),
  field('region', 'select', 'config', {
    defaultValue: 'global',
    options: [
      { value: 'global', labelKey: 'clouddrive.driver.field.region_global' },
      { value: 'cn', labelKey: 'clouddrive.driver.field.region_cn' },
      { value: 'us', labelKey: 'clouddrive.driver.field.region_us' },
      { value: 'de', labelKey: 'clouddrive.driver.field.region_de' },
    ],
  }),
  field('isSharepoint', 'boolean', 'config', { defaultValue: false }),
  field('siteId', 'text', 'config', { hintKey: 'clouddrive.driver.field.site_id_hint' }),
  field('rootPath', 'text', 'config', { placeholder: '/' }),
  field('accessToken', 'password', 'credentials', { secret: true }),
  field('refreshToken', 'password', 'credentials', { secret: true }),
  field('clientId', 'text', 'credentials'),
  field('clientSecret', 'password', 'credentials', { secret: true }),
] as const

export const GOOGLE_DRIVE_FIELDS = [
  field('folderId', 'text', 'config', { defaultValue: 'root' }),
  field('rootPath', 'text', 'config', { placeholder: '/' }),
  field('accessToken', 'password', 'credentials', { secret: true }),
  field('refreshToken', 'password', 'credentials', { secret: true }),
  field('clientId', 'text', 'credentials'),
  field('clientSecret', 'password', 'credentials', { secret: true }),
] as const

export const PAN123_FIELDS = [
  field('username', 'text', 'config', { hintKey: 'clouddrive.driver.field.username_hint' }),
  field('password', 'password', 'credentials', { secret: true }),
  field('cookie', 'password', 'credentials', { secret: true, hintKey: 'clouddrive.driver.field.cookie_hint' }),
  field('accessToken', 'password', 'credentials', {
    secret: true,
    hintKey: 'clouddrive.driver.field.access_token_hint',
  }),
  field('rootId', 'text', 'config', { defaultValue: '0', placeholder: '0' }),
  field('platform', 'select', 'config', {
    defaultValue: 'web',
    options: [
      { value: 'web', labelKey: 'clouddrive.driver.field.platform_web' },
      { value: 'android', labelKey: 'clouddrive.driver.field.platform_android' },
    ],
  }),
] as const

/** Batch A schemas. Secrets live in the credential vault, never in `config`. */
export const R2_FIELDS = [
  field('mode', 'select', 'config', {
    defaultValue: 'auto',
    options: [
      { value: 'auto', labelKey: 'clouddrive.driver.field.r2_mode_auto' },
      { value: 'binding', labelKey: 'clouddrive.driver.field.r2_mode_binding' },
    ],
  }),
  field('bucketBinding', 'text', 'config', { placeholder: 'FILES' }),
  field('accountId', 'text', 'config', { hintKey: 'clouddrive.driver.field.account_id_hint' }),
  field('bucket', 'text', 'config', { required: true }),
  field('endpoint', 'url', 'config', { placeholder: 'https://<account>.r2.cloudflarestorage.com' }),
  field('region', 'text', 'config', { defaultValue: 'auto' }),
  field('rootPath', 'text', 'config', { placeholder: '/' }),
  field('accessKeyId', 'text', 'credentials', { required: true }),
  field('secretAccessKey', 'password', 'credentials', { secret: true, required: true }),
  field('sessionToken', 'password', 'credentials', { secret: true }),
] as const

export const AZURE_BLOB_FIELDS = [
  field('endpoint', 'url', 'config', { required: true, placeholder: 'https://account.blob.core.windows.net' }),
  field('accessKey', 'password', 'credentials', { secret: true, required: true }),
  field('containerName', 'text', 'config', { required: true }),
  field('rootPath', 'text', 'config', { placeholder: '/' }),
] as const

export const USS_FIELDS = [
  field('bucket', 'text', 'config', { required: true }),
  field('endpoint', 'url', 'config', { defaultValue: 'https://v0.api.upyun.com' }),
  field('operatorName', 'text', 'config', { required: true }),
  field('operatorPassword', 'password', 'credentials', { secret: true, required: true }),
  field('antiTheftChainToken', 'password', 'credentials', { secret: true }),
  field('rootPath', 'text', 'config', { placeholder: '/' }),
] as const

export const BUNNY_FIELDS = [
  field('storageZoneName', 'text', 'config', { required: true }),
  field('accessKey', 'password', 'credentials', { secret: true, required: true }),
  field('endpoint', 'url', 'config', { defaultValue: 'https://storage.bunnycdn.com' }),
  field('cdnBaseUrl', 'url', 'config'),
  field('cdnTokenKey', 'password', 'credentials', { secret: true }),
  field('rootPath', 'text', 'config', { placeholder: '/' }),
] as const

export const SEAFILE_FIELDS = [
  field('address', 'url', 'config', { required: true }),
  field('username', 'text', 'config'),
  field('password', 'password', 'credentials', { secret: true }),
  field('token', 'password', 'credentials', { secret: true }),
  field('repoId', 'text', 'config'),
  field('repoPwd', 'password', 'credentials', { secret: true }),
  field('rootPath', 'text', 'config', { placeholder: '/' }),
] as const

export const CLOUDREVE_FIELDS = [
  field('address', 'url', 'config', { required: true }),
  field('username', 'text', 'config'),
  field('password', 'password', 'credentials', { secret: true }),
  field('token', 'password', 'credentials', { secret: true }),
  field('rootPath', 'text', 'config', { placeholder: '/' }),
] as const

export const KODBOX_FIELDS = [
  field('address', 'url', 'config', { required: true }),
  field('username', 'text', 'config'),
  field('password', 'password', 'credentials', { secret: true }),
  field('rootPath', 'text', 'config', { placeholder: '/' }),
] as const

export const ALIST_FIELDS = [
  field('url', 'url', 'config', { required: true }),
  field('username', 'text', 'config'),
  field('password', 'password', 'credentials', { secret: true }),
  field('token', 'password', 'credentials', { secret: true }),
  field('metaPassword', 'password', 'credentials', { secret: true }),
  field('rootPath', 'text', 'config', { placeholder: '/' }),
] as const

export const OPENLIST_FIELDS = [
  field('url', 'url', 'config', { required: true }),
  field('username', 'text', 'config'),
  field('password', 'password', 'credentials', { secret: true }),
  field('token', 'password', 'credentials', { secret: true }),
  field('metaPassword', 'password', 'credentials', { secret: true }),
  field('rootPath', 'text', 'config', { placeholder: '/' }),
] as const

export const OPENLIST_SHARE_FIELDS = [
  field('url', 'url', 'config', { required: true }),
  field('sid', 'text', 'config', { required: true }),
  field('pwd', 'password', 'credentials', { secret: true }),
  field('rootPath', 'text', 'config', { placeholder: '/' }),
] as const

export const TELDRIVE_FIELDS = [
  field('url', 'url', 'config', { required: true }),
  field('accessToken', 'password', 'credentials', { secret: true, required: true }),
  field('rootPath', 'text', 'config', { placeholder: '/' }),
] as const

export const MISSKEY_FIELDS = [
  field('endpoint', 'url', 'config', { required: true }),
  field('accessToken', 'password', 'credentials', { secret: true, required: true }),
  field('rootPath', 'text', 'config', { placeholder: '/' }),
] as const

export const EMBY_FIELDS = [
  field('url', 'url', 'config', { required: true }),
  field('apiKey', 'password', 'credentials', { secret: true }),
  field('userId', 'text', 'config', { hintKey: 'clouddrive.driver.field.user_id_hint' }),
  field('username', 'text', 'config'),
  field('password', 'password', 'credentials', { secret: true }),
  field('linkMethod', 'select', 'config', {
    defaultValue: 'stream',
    options: [
      { value: 'stream', labelKey: 'clouddrive.driver.field.link_method_stream' },
      { value: 'download', labelKey: 'clouddrive.driver.field.link_method_download' },
    ],
  }),
  field('rootFolderId', 'text', 'config', { defaultValue: '1' }),
] as const

export const IPFS_FIELDS = [
  field('endpoint', 'url', 'config', { required: true, placeholder: 'http://127.0.0.1:5001' }),
  field('mode', 'select', 'config', {
    defaultValue: 'ipfs',
    options: [
      { value: 'ipfs', labelKey: 'clouddrive.driver.field.mode_ipfs' },
      { value: 'ipns', labelKey: 'clouddrive.driver.field.mode_ipns' },
      { value: 'mfs', labelKey: 'clouddrive.driver.field.mode_mfs' },
    ],
  }),
  field('gateway', 'url', 'config', { placeholder: 'https://ipfs.example.com' }),
  field('rootPath', 'text', 'config'),
] as const

export const CNB_FIELDS = [
  field('repo', 'text', 'config', { required: true, placeholder: 'org/repo' }),
  field('token', 'password', 'credentials', { secret: true, required: true }),
  field('useTagName', 'boolean', 'config', { defaultValue: false }),
  field('defaultBranch', 'text', 'config', { defaultValue: 'main' }),
] as const

export const GITHUB_RELEASES_FIELDS = [
  field('repoStructure', 'text', 'config', { required: true, placeholder: 'releases:owner/name' }),
  field('token', 'password', 'credentials', { secret: true }),
  field('rootPath', 'text', 'config', { placeholder: '/' }),
  field('showReadme', 'boolean', 'config', { defaultValue: true }),
  field('showSourceCode', 'boolean', 'config', { defaultValue: false }),
  field('showAllVersion', 'boolean', 'config', { defaultValue: false }),
  field('perPage', 'number', 'config', { defaultValue: 30 }),
  field('maxPage', 'number', 'config', { defaultValue: 0 }),
  field('ghProxy', 'url', 'config'),
] as const

export const LENOVO_FIELDS = [
  field('shareId', 'text', 'config', { required: true }),
  field('sharePwd', 'password', 'credentials', { secret: true, required: true }),
  field('host', 'url', 'config'),
  field('rootPath', 'text', 'config'),
] as const

export const SHARELINK_FIELDS = [
  field('url', 'url', 'config', { required: true }),
  field('password', 'password', 'credentials', { secret: true }),
  field('rootPath', 'text', 'config'),
] as const

export const AUTOINDEX_FIELDS = [
  field('url', 'url', 'config', { required: true }),
  field('rootPath', 'text', 'config'),
  field('itemXpath', 'text', 'config'),
  field('nameXpath', 'text', 'config'),
  field('sizeXpath', 'text', 'config'),
  field('modifiedXpath', 'text', 'config'),
] as const

export const VIRTUAL_FIELDS = [
  field('numFile', 'number', 'config', { defaultValue: 100 }),
  field('numFolder', 'number', 'config', { defaultValue: 10 }),
  field('minFileSize', 'number', 'config', { defaultValue: 0 }),
  field('maxFileSize', 'number', 'config', { defaultValue: 1_048_576 }),
  field('rootPath', 'text', 'config'),
] as const

export const URL_TREE_FIELDS = [
  field('urlStructure', 'text', 'config', { required: true }),
  field('writable', 'boolean', 'config', { defaultValue: false }),
  field('headSize', 'boolean', 'config', { defaultValue: false }),
  field('rootPath', 'text', 'config'),
] as const

export const STRM_FIELDS = [
  field('paths', 'text', 'config', { required: true, placeholder: '/mnt:video' }),
  field('siteUrl', 'url', 'config'),
  field('pathPrefix', 'text', 'config', { defaultValue: '/d' }),
  field('downloadFileTypes', 'text', 'config', { defaultValue: 'ass,srt,vtt,sub,strm' }),
  field('filterFileTypes', 'text', 'config', { defaultValue: 'mp4,mkv,flv,avi,wmv,ts,rmvb,webm,mp3,flac,aac,wav,ogg,m4a,wma,alac' }),
  field('encodePath', 'boolean', 'config', { defaultValue: false }),
  field('withoutUrl', 'boolean', 'config', { defaultValue: false }),
  field('withSign', 'boolean', 'config', { defaultValue: false }),
  field('rootPath', 'text', 'config', { placeholder: '/' }),
] as const

export const CHUNK_FIELDS = [
  field('remotePath', 'text', 'config', { required: true, hintKey: 'clouddrive.driver.field.remote_path_hint' }),
  field('partSize', 'number', 'config', { required: true, defaultValue: 4_194_304 }),
  field('chunkLargeFileOnly', 'boolean', 'config', { defaultValue: false }),
  field('chunkPrefix', 'text', 'config', { defaultValue: '[openlist_chunk]' }),
  field('customExt', 'text', 'config'),
  field('storeHash', 'boolean', 'config', { defaultValue: false }),
  field('numListWorkers', 'number', 'config'),
  field('showHidden', 'boolean', 'config', { defaultValue: false }),
  field('rootPath', 'text', 'config', { placeholder: '/' }),
] as const

export const CRYPT_FIELDS = [
  field('remotePath', 'text', 'config', { required: true, hintKey: 'clouddrive.driver.field.remote_path_hint' }),
  field('password', 'password', 'credentials', { secret: true, required: true }),
  field('salt', 'password', 'credentials', { secret: true }),
  field('filenameEncryption', 'select', 'config', {
    defaultValue: 'off',
    options: [
      { value: 'off', labelKey: 'clouddrive.driver.field.filename_encryption_off' },
      { value: 'standard', labelKey: 'clouddrive.driver.field.filename_encryption_standard' },
      { value: 'obfuscate', labelKey: 'clouddrive.driver.field.filename_encryption_obfuscate' },
    ],
  }),
  field('encryptedSuffix', 'text', 'config', { defaultValue: '.bin' }),
  field('showHidden', 'boolean', 'config', { defaultValue: false }),
  field('rootPath', 'text', 'config', { placeholder: '/' }),
] as const

export const ALIAS_FIELDS = [
  field('paths', 'text', 'config', { required: true, placeholder: 'video:/nas/video' }),
  field('readConflictPolicy', 'select', 'config', {
    defaultValue: 'first',
    options: [
      { value: 'first', labelKey: 'clouddrive.driver.field.conflict_first' },
      { value: 'random', labelKey: 'clouddrive.driver.field.conflict_random' },
      { value: 'all', labelKey: 'clouddrive.driver.field.conflict_all' },
    ],
  }),
  field('writeConflictPolicy', 'select', 'config', {
    defaultValue: 'first',
    options: [
      { value: 'disabled', labelKey: 'clouddrive.driver.field.conflict_disabled' },
      { value: 'first', labelKey: 'clouddrive.driver.field.conflict_first' },
      { value: 'deterministic', labelKey: 'clouddrive.driver.field.conflict_deterministic' },
      { value: 'all', labelKey: 'clouddrive.driver.field.conflict_all' },
      { value: 'all_strict', labelKey: 'clouddrive.driver.field.conflict_all_strict' },
    ],
  }),
  field('putConflictPolicy', 'select', 'config', {
    defaultValue: 'first',
    options: [
      { value: 'disabled', labelKey: 'clouddrive.driver.field.conflict_disabled' },
      { value: 'first', labelKey: 'clouddrive.driver.field.conflict_first' },
      { value: 'deterministic', labelKey: 'clouddrive.driver.field.conflict_deterministic' },
      { value: 'all', labelKey: 'clouddrive.driver.field.conflict_all' },
      { value: 'all_strict', labelKey: 'clouddrive.driver.field.conflict_all_strict' },
      { value: 'random', labelKey: 'clouddrive.driver.field.conflict_random' },
    ],
  }),
  field('orderBy', 'text', 'config', { defaultValue: 'name' }),
  field('orderDirection', 'text', 'config', { defaultValue: 'asc' }),
] as const

export const OAUTH_TOKEN_FIELDS = [
  field('accessToken', 'password', 'credentials', {
    secret: true,
    hintKey: 'clouddrive.driver.field.access_token_hint',
  }),
  field('refreshToken', 'password', 'credentials', {
    secret: true,
    hintKey: 'clouddrive.driver.field.refresh_token_hint',
  }),
  field('clientId', 'text', 'credentials', { hintKey: 'clouddrive.driver.field.client_id_hint' }),
  field('clientSecret', 'password', 'credentials', { secret: true }),
] as const

export const DROPBOX_FIELDS = [
  field('rootPath', 'text', 'config', { placeholder: '/', hintKey: 'clouddrive.driver.field.root_path_hint' }),
  ...OAUTH_TOKEN_FIELDS,
] as const

export const YANDEX_FIELDS = [
  field('rootPath', 'text', 'config', { placeholder: '/', hintKey: 'clouddrive.driver.field.root_path_hint' }),
  ...OAUTH_TOKEN_FIELDS,
] as const

export const ACCESS_REFRESH_FIELDS = [
  field('accessToken', 'password', 'credentials', { secret: true, hintKey: 'clouddrive.driver.field.access_token_hint' }),
  field('refreshToken', 'password', 'credentials', { secret: true, hintKey: 'clouddrive.driver.field.refresh_token_hint' }),
] as const

export const CLIENT_TOKEN_FIELDS = [
  field('clientId', 'text', 'credentials', { hintKey: 'clouddrive.driver.field.client_id_hint' }),
  field('clientSecret', 'password', 'credentials', { secret: true }),
  ...ACCESS_REFRESH_FIELDS,
] as const

export const ROOT_FOLDER_FIELD = field('rootFolderId', 'text', 'config', { hintKey: 'clouddrive.driver.field.root_folder_id_hint' })

export const COOKIE_FIELD = field('cookie', 'password', 'credentials', {
  secret: true,
  hintKey: 'clouddrive.driver.field.cookie_hint',
})

export const SHARE_CODE_FIELDS = [
  field('shareCode', 'text', 'config', { required: true }),
  field('receiveCode', 'password', 'credentials', { secret: true }),
  COOKIE_FIELD,
  field('rootFolderId', 'text', 'config'),
  field('pageSize', 'number', 'config', { defaultValue: 100 }),
] as const

export const SHARE123_FIELDS = [
  field('shareKey', 'text', 'config', { required: true }),
  field('sharePassword', 'password', 'credentials', { secret: true }),
  field('accessToken', 'password', 'credentials', { secret: true }),
  field('rootFolderId', 'text', 'config'),
] as const

export const YUN139_FIELDS = [
  field('authorization', 'password', 'credentials', { secret: true }),
  field('username', 'text', 'config'),
  field('password', 'password', 'credentials', { secret: true }),
  field('mailCookies', 'password', 'credentials', { secret: true }),
  field('rootFolderId', 'text', 'config'),
  field('type', 'select', 'config', {
    defaultValue: 'personal_new',
    options: [
      { value: 'personal_new', labelKey: 'clouddrive.driver.field.type_personal_new' },
      { value: 'personal', labelKey: 'clouddrive.driver.field.type_personal' },
      { value: 'family', labelKey: 'clouddrive.driver.field.type_family' },
      { value: 'group', labelKey: 'clouddrive.driver.field.type_group' },
    ],
  }),
  field('cloudId', 'text', 'config'),
] as const

export const YUN189_FIELDS = [
  field('username', 'text', 'config', { required: true }),
  field('password', 'password', 'credentials', { secret: true }),
  COOKIE_FIELD,
  field('rootFolderId', 'text', 'config', { defaultValue: '-11' }),
  field('pageSize', 'number', 'config', { defaultValue: 60 }),
] as const

export const YUN189PC_FIELDS = [
  field('username', 'text', 'config', { required: true }),
  field('password', 'password', 'credentials', { secret: true }),
  field('rootFolderId', 'text', 'config'),
  field('captchaMode', 'text', 'config'),
  field('deviceId', 'text', 'config'),
  field('sessionKey', 'password', 'credentials', { secret: true }),
  field('sessionSecret', 'password', 'credentials', { secret: true }),
] as const

export const ALIDOC_FIELDS = [
  COOKIE_FIELD,
  field('rootFolderId', 'text', 'config', { required: true }),
] as const

export const ALIYUNDRIVE_SHARE_FIELDS = [
  field('shareId', 'text', 'config', { required: true }),
  field('sharePwd', 'password', 'credentials', { secret: true }),
  field('refreshToken', 'password', 'credentials', { secret: true }),
  field('rootFolderId', 'text', 'config'),
] as const

export const BAIDU_PHOTO_FIELDS = [
  COOKIE_FIELD,
  field('showType', 'select', 'config', {
    defaultValue: 'root',
    options: [
      { value: 'root', labelKey: 'clouddrive.driver.field.show_type_root' },
      { value: 'root_only_album', labelKey: 'clouddrive.driver.field.show_type_root_only_album' },
      { value: 'root_only_file', labelKey: 'clouddrive.driver.field.show_type_root_only_file' },
    ],
  }),
  field('albumId', 'text', 'config'),
] as const

export const CHAOXING_FIELDS = [
  field('userName', 'text', 'config', { required: true }),
  field('password', 'password', 'credentials', { secret: true }),
  COOKIE_FIELD,
  field('bbsId', 'text', 'config', { required: true }),
  field('rootFolderId', 'text', 'config'),
] as const

export const CLOUDFLARE_IMGBED_FIELDS = [
  field('address', 'url', 'config', { required: true, placeholder: 'https://img.example.com' }),
  field('token', 'password', 'credentials', { secret: true }),
  field('rootFolderPath', 'text', 'config', { placeholder: '/' }),
  field('smallChannelName', 'text', 'config', { required: true }),
  field('largeChannelName', 'text', 'config'),
  field('uploadThread', 'number', 'config', { defaultValue: 3 }),
] as const

export const CTFILE_FIELDS = [
  field('session', 'password', 'credentials', { secret: true }),
  field('cloudType', 'select', 'config', {
    defaultValue: 'private',
    options: [
      { value: 'private', labelKey: 'clouddrive.driver.field.cloud_type_private' },
      { value: 'public', labelKey: 'clouddrive.driver.field.cloud_type_public' },
    ],
  }),
  field('baseUrl', 'url', 'config', { defaultValue: 'https://rest.ctfile.com/v1' }),
  field('userAgent', 'text', 'config'),
] as const

export const DOUBAO_FIELDS = [
  COOKIE_FIELD,
  field('downloadApi', 'select', 'config', {
    defaultValue: 'get_file_url',
    options: [
      { value: 'get_file_url', labelKey: 'clouddrive.driver.field.download_api_get_file_url' },
      { value: 'get_download_info', labelKey: 'clouddrive.driver.field.download_api_get_download_info' },
    ],
  }),
  field('rootFolderId', 'text', 'config'),
] as const

export const LANZOU_FIELDS = [
  field('type', 'select', 'config', {
    defaultValue: 'cookie',
    options: [
      { value: 'cookie', labelKey: 'clouddrive.driver.field.lanzou_type_cookie' },
      { value: 'account', labelKey: 'clouddrive.driver.field.lanzou_type_account' },
      { value: 'url', labelKey: 'clouddrive.driver.field.lanzou_type_url' },
    ],
  }),
  field('account', 'text', 'config'),
  field('password', 'password', 'credentials', { secret: true }),
  COOKIE_FIELD,
  field('shareUrl', 'url', 'config'),
  field('sharePassword', 'password', 'credentials', { secret: true }),
  field('baseUrl', 'url', 'config', { defaultValue: 'https://pc.woozooo.com' }),
  field('rootFolderId', 'text', 'config', { defaultValue: '-1' }),
] as const

export const MOPAN_FIELDS = [
  field('phone', 'text', 'config', { required: true }),
  field('password', 'password', 'credentials', { secret: true }),
  field('smsCode', 'password', 'credentials', { secret: true }),
  field('deviceInfo', 'password', 'credentials', { secret: true }),
  field('rootFolderId', 'text', 'config'),
  field('cloudId', 'text', 'config'),
  field('uploadThread', 'number', 'config', { defaultValue: 3 }),
] as const

export const NETEASE_MUSIC_FIELDS = [
  COOKIE_FIELD,
  field('songLimit', 'number', 'config', { defaultValue: 200 }),
] as const

export const QUARK_FIELDS = [
  COOKIE_FIELD,
  field('variant', 'select', 'config', {
    defaultValue: 'Quark',
    options: [
      { value: 'Quark', labelKey: 'clouddrive.driver.field.variant_quark' },
      { value: 'UC', labelKey: 'clouddrive.driver.field.variant_uc' },
    ],
  }),
  field('rootFolderId', 'text', 'config', { defaultValue: '0' }),
] as const

export const QUARK_UC_TV_FIELDS = [
  field('refreshToken', 'password', 'credentials', { secret: true }),
  field('variant', 'select', 'config', {
    defaultValue: 'quark',
    options: [
      { value: 'quark', labelKey: 'clouddrive.driver.field.variant_quark' },
      { value: 'uc', labelKey: 'clouddrive.driver.field.variant_uc' },
    ],
  }),
  field('deviceId', 'text', 'config'),
  field('linkMethod', 'select', 'config', {
    defaultValue: 'download',
    options: [
      { value: 'download', labelKey: 'clouddrive.driver.field.link_method_download' },
      { value: 'streaming', labelKey: 'clouddrive.driver.field.link_method_streaming' },
    ],
  }),
] as const

export const TEAMBITION_FIELDS = [
  field('region', 'select', 'config', {
    defaultValue: 'china',
    options: [
      { value: 'china', labelKey: 'clouddrive.driver.field.region_china' },
      { value: 'international', labelKey: 'clouddrive.driver.field.region_international' },
    ],
  }),
  COOKIE_FIELD,
  field('projectId', 'text', 'config', { required: true }),
] as const

export const TERABOX_FIELDS = [
  COOKIE_FIELD,
  field('downloadApi', 'select', 'config', {
    defaultValue: 'official',
    options: [{ value: 'official', labelKey: 'clouddrive.driver.field.download_api_official' }],
  }),
  field('rootFolderPath', 'text', 'config', { placeholder: '/' }),
] as const

export const WEIYUN_FIELDS = [
  field('cookies', 'password', 'credentials', { secret: true }),
  field('rootFolderId', 'text', 'config'),
  field('uploadThread', 'number', 'config', { defaultValue: 3 }),
] as const

export const WPS_FIELDS = [
  COOKIE_FIELD,
  field('mode', 'select', 'config', {
    defaultValue: 'Personal',
    options: [
      { value: 'Personal', labelKey: 'clouddrive.driver.field.mode_personal' },
      { value: 'Business', labelKey: 'clouddrive.driver.field.mode_business' },
    ],
  }),
  field('rootFolderPath', 'text', 'config', { placeholder: '/' }),
] as const

export const MEGA_FIELDS = [
  field('email', 'text', 'config', { required: true }),
  field('password', 'password', 'credentials', { secret: true }),
  field('twoFaCode', 'password', 'credentials', { secret: true }),
  field('twoFaSecret', 'password', 'credentials', { secret: true }),
  field('rootFolderId', 'text', 'config'),
  field('moveToTrash', 'boolean', 'config', { defaultValue: true }),
] as const

export const PROTON_DRIVE_FIELDS = [
  field('email', 'text', 'config', { required: true }),
  field('password', 'password', 'credentials', { secret: true }),
  field('twoFaCode', 'password', 'credentials', { secret: true }),
  field('reusableCredential', 'password', 'credentials', { secret: true }),
  field('rootFolderId', 'text', 'config'),
] as const

export const MEDIATRACK_FIELDS = [
  field('accessToken', 'password', 'credentials', { secret: true }),
  field('projectId', 'text', 'config'),
  field('rootFolderId', 'text', 'config'),
] as const
