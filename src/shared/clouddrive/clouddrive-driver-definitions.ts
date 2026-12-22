/** Metadata registry for cloud drive drivers. */
import { ACCESS_REFRESH_FIELDS, ALIAS_FIELDS, ALIDOC_FIELDS, ALIST_FIELDS, ALIYUNDRIVE_SHARE_FIELDS, AUTOINDEX_FIELDS, AZURE_BLOB_FIELDS, BAIDU_PHOTO_FIELDS, BUNNY_FIELDS, CHAOXING_FIELDS, CHUNK_FIELDS, CLIENT_TOKEN_FIELDS, CLOUDFLARE_IMGBED_FIELDS, CLOUDREVE_FIELDS, CNB_FIELDS, CRYPT_FIELDS, CTFILE_FIELDS, DISCORD_FIELDS, DOUBAO_FIELDS, DROPBOX_FIELDS, EMBY_FIELDS, GITHUB_FIELDS, GITHUB_RELEASES_FIELDS, GOOGLE_DRIVE_FIELDS, HUGGINGFACE_FIELDS, IPFS_FIELDS, KODBOX_FIELDS, LANZOU_FIELDS, LENOVO_FIELDS, MEDIATRACK_FIELDS, MEGA_FIELDS, MISSKEY_FIELDS, MOPAN_FIELDS, NETEASE_MUSIC_FIELDS, ONEDRIVE_FIELDS, OPENLIST_FIELDS, OPENLIST_SHARE_FIELDS, PAN123_FIELDS, PROTON_DRIVE_FIELDS, QUARK_FIELDS, QUARK_UC_TV_FIELDS, R2_FIELDS, ROOT_FOLDER_FIELD, S3_FIELDS, SEAFILE_FIELDS, SHARE123_FIELDS, SHARELINK_FIELDS, SHARE_CODE_FIELDS, STRM_FIELDS, TEAMBITION_FIELDS, TELDRIVE_FIELDS, TELEGRAM_FIELDS, TERABOX_FIELDS, URL_TREE_FIELDS, USS_FIELDS, VIRTUAL_FIELDS, WEBDAV_FIELDS, WEIYUN_FIELDS, WPS_FIELDS, YANDEX_FIELDS, YUN139_FIELDS, YUN189PC_FIELDS, YUN189_FIELDS } from './clouddrive-driver-fields'
import { READ_ONLY, capabilities, field } from './clouddrive-driver-types'
import type { CloudDriveDriverDefinition } from './clouddrive-driver-types'
export const CLOUDDRIVE_DRIVERS: readonly CloudDriveDriverDefinition[] = [

  {
    id: '115open', nameKey: 'clouddrive.driver.115open', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, directLink: true, range: true }),
    fields: [field('rootId', 'text', 'config', { defaultValue: '0' }), ...ACCESS_REFRESH_FIELDS],
    authAnyOf: [['accessToken'], ['accessToken', 'refreshToken']],
  },
  {
    id: '115_share', nameKey: 'clouddrive.driver.115_share', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ range: true }),
    fields: SHARE_CODE_FIELDS,
    authAnyOf: [['shareCode', 'receiveCode']],
  },

  {
    id: '123_open', nameKey: 'clouddrive.driver.123_open', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, delete: true, directLink: true, range: true }),
    fields: [...CLIENT_TOKEN_FIELDS, ROOT_FOLDER_FIELD],
    authAnyOf: [['clientId', 'clientSecret'], ['accessToken'], ['refreshToken']],
  },
  {
    id: '123pan', nameKey: 'clouddrive.driver.123pan', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, delete: true, directLink: true, range: true }),
    fields: PAN123_FIELDS,
    authAnyOf: [['username', 'password'], ['cookie'], ['accessToken']],
  },
  {
    id: '123_share', nameKey: 'clouddrive.driver.123_share', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ range: true }),
    fields: SHARE123_FIELDS,
    authAnyOf: [['shareKey']],
  },

  {
    id: '139', nameKey: 'clouddrive.driver.139', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, range: true }),
    fields: YUN139_FIELDS,
    authAnyOf: [['authorization'], ['username', 'password']],
  },

  {
    id: '189', nameKey: 'clouddrive.driver.189', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, range: true }),
    fields: YUN189_FIELDS,
    authAnyOf: [['username', 'password'], ['cookie']],
  },

  {
    id: '189pc', nameKey: 'clouddrive.driver.189pc', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, range: true }),
    fields: YUN189PC_FIELDS,
    authAnyOf: [['username', 'password'], ['sessionKey', 'sessionSecret']],
  },

  {
    id: '189_tv', nameKey: 'clouddrive.driver.189_tv', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, directLink: true, range: true }),
    fields: [
      field('accessToken', 'password', 'credentials', { secret: true, hintKey: 'clouddrive.driver.field.access_token_hint' }),
      ROOT_FOLDER_FIELD,
      field('familyId', 'text', 'config'),
      field('type', 'select', 'config', {
        defaultValue: 'personal',
        options: [
          { value: 'personal', labelKey: 'clouddrive.driver.field.type_personal' },
          { value: 'family', labelKey: 'clouddrive.driver.field.type_family' },
        ],
      }),
    ],
    authAnyOf: [['accessToken']],
  },
  {
    id: 'alidoc', nameKey: 'clouddrive.driver.alidoc', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ mkdir: true, rename: true, move: true, copy: true, delete: true, range: true }),
    fields: ALIDOC_FIELDS,
    authAnyOf: [['cookie']],
  },

  {
    id: 'aliyundrive_open', nameKey: 'clouddrive.driver.aliyundrive_open', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, directLink: true, range: true }),
    fields: [
      field('driveType', 'select', 'config', {
        defaultValue: 'default',
        options: [
          { value: 'default', labelKey: 'clouddrive.driver.field.drive_type_default' },
          { value: 'resource', labelKey: 'clouddrive.driver.field.drive_type_resource' },
          { value: 'backup', labelKey: 'clouddrive.driver.field.drive_type_backup' },
        ],
      }),
      field('driveId', 'text', 'config'),
      ROOT_FOLDER_FIELD,
      ...CLIENT_TOKEN_FIELDS,
    ],
    authAnyOf: [['refreshToken'], ['accessToken']],
  },
  {
    id: 'aliyundrive_share', nameKey: 'clouddrive.driver.aliyundrive_share', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ range: true }),
    fields: ALIYUNDRIVE_SHARE_FIELDS,
    authAnyOf: [['shareId']],
  },

  {
    id: 'baidu_netdisk', nameKey: 'clouddrive.driver.baidu_netdisk', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, directLink: true, range: true }),
    fields: [
      field('downloadApi', 'select', 'config', {
        defaultValue: 'official',
        options: [
          { value: 'official', labelKey: 'clouddrive.driver.field.download_api_official' },
          { value: 'crack', labelKey: 'clouddrive.driver.field.download_api_crack' },
        ],
      }),
      field('rootPath', 'text', 'config', { placeholder: '/' }),
      ...CLIENT_TOKEN_FIELDS,
    ],
    authAnyOf: [['refreshToken'], ['accessToken']],
  },
  {
    id: 'baidu_photo', nameKey: 'clouddrive.driver.baidu_photo', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, rename: true, move: true, delete: true, range: true }),
    fields: BAIDU_PHOTO_FIELDS,
    authAnyOf: [['cookie']],
  },

  {
    id: 'chaoxing', nameKey: 'clouddrive.driver.chaoxing', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, move: true, delete: true, range: true }),
    fields: CHAOXING_FIELDS,
    authAnyOf: [['userName', 'password'], ['cookie']],
  },

  {
    id: 'cloudreve_v3', nameKey: 'clouddrive.driver.cloudreve_v3', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ mkdir: true, rename: true, move: true, copy: true, delete: true, range: true }),
    fields: CLOUDREVE_FIELDS,
    authAnyOf: [['token'], ['username', 'password']],
    noteKey: 'clouddrive.driver.reason.cloudreve_v3',
  },
  {
    id: 'cloudreve_v4', nameKey: 'clouddrive.driver.cloudreve_v4', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ mkdir: true, rename: true, move: true, copy: true, delete: true, range: true }),
    fields: CLOUDREVE_FIELDS,
    authAnyOf: [['token'], ['username', 'password']],
    noteKey: 'clouddrive.driver.reason.cloudreve_v4',
  },
  {
    id: 'ctfile', nameKey: 'clouddrive.driver.ctfile', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, delete: true, range: true }),
    fields: CTFILE_FIELDS,
    authAnyOf: [['session']],
  },

  {
    id: 'doubao', nameKey: 'clouddrive.driver.doubao', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ mkdir: true, rename: true, move: true, delete: true, range: true }),
    fields: DOUBAO_FIELDS,
    authAnyOf: [['cookie']],
  },

  {
    id: 'guangyapan', nameKey: 'clouddrive.driver.guangyapan', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, directLink: true, range: true }),
    fields: [
      field('phoneNumber', 'text', 'config'),
      field('accessToken', 'password', 'credentials', { secret: true }),
      field('refreshToken', 'password', 'credentials', { secret: true }),
      field('clientId', 'text', 'credentials'),
      field('deviceId', 'text', 'credentials'),
      field('rootPath', 'text', 'config', { placeholder: '/' }),
    ],
    authAnyOf: [['accessToken'], ['phoneNumber', 'refreshToken']],
  },
  {
    id: 'kodbox', nameKey: 'clouddrive.driver.kodbox', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, range: true }),
    fields: KODBOX_FIELDS,
    authAnyOf: [['username', 'password']],
  },
  {
    id: 'lanzou', nameKey: 'clouddrive.driver.lanzou', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ mkdir: true, rename: true, move: true, delete: true, range: true }),
    fields: LANZOU_FIELDS,
    authAnyOf: [['cookie'], ['account', 'password']],
  },

  {
    id: 'lenovonas_share', nameKey: 'clouddrive.driver.lenovonas_share', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ range: true }),
    fields: LENOVO_FIELDS,
    authAnyOf: [['shareId', 'sharePwd']],
  },
  {
    id: 'mediatrack', nameKey: 'clouddrive.driver.mediatrack', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, directLink: true, range: true }),
    fields: MEDIATRACK_FIELDS,
    authAnyOf: [['accessToken']],
  },

  {
    id: 'mopan', nameKey: 'clouddrive.driver.mopan', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, range: true }),
    fields: MOPAN_FIELDS,
    authAnyOf: [['phone', 'password'], ['phone', 'smsCode']],
  },

  {
    id: 'netease_music', nameKey: 'clouddrive.driver.netease_music', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ delete: true, range: true }),
    fields: NETEASE_MUSIC_FIELDS,
    authAnyOf: [['cookie']],
  },

  {
    id: 'openlist', nameKey: 'clouddrive.driver.openlist', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ mkdir: true, rename: true, move: true, copy: true, delete: true, directLink: true, range: true }),
    fields: OPENLIST_FIELDS,
    authAnyOf: [['token'], ['username', 'password']],
    noteKey: 'clouddrive.driver.reason.openlist',
  },
  {
    id: 'openlist_share', nameKey: 'clouddrive.driver.openlist_share', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ directLink: true, range: true }),
    fields: OPENLIST_SHARE_FIELDS,
  },
  {
    id: 'pikpak', nameKey: 'clouddrive.driver.pikpak', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, directLink: true, range: true }),
    fields: [
      field('username', 'text', 'config'),
      field('password', 'password', 'credentials', { secret: true }),
      field('refreshToken', 'password', 'credentials', { secret: true }),
      field('clientId', 'text', 'credentials'),
      field('clientSecret', 'password', 'credentials', { secret: true }),
      ROOT_FOLDER_FIELD,
    ],
    authAnyOf: [['refreshToken'], ['username', 'password']],
  },
  {
    id: 'pikpak_share', nameKey: 'clouddrive.driver.pikpak_share', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ directLink: true, range: true }),
    fields: [
      field('shareId', 'text', 'config', { required: true }),
      field('sharePwd', 'password', 'credentials', { secret: true }),
      ROOT_FOLDER_FIELD,
    ],
    authAnyOf: [['shareId']],
    noteKey: 'clouddrive.driver.reason.pikpak_share',
  },
  {
    id: 'quark', nameKey: 'clouddrive.driver.quark', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ mkdir: true, rename: true, move: true, copy: true, delete: true, range: true }),
    fields: QUARK_FIELDS,
    authAnyOf: [['cookie']],
  },

  {
    id: 'quark_open', nameKey: 'clouddrive.driver.quark_open', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ mkdir: true, rename: true, move: true, delete: true, range: true }),
    fields: [
      field('appId', 'text', 'credentials'),
      field('signKey', 'password', 'credentials', { secret: true }),
      field('refreshToken', 'password', 'credentials', { secret: true }),
      field('accessToken', 'password', 'credentials', { secret: true }),
      ROOT_FOLDER_FIELD,
    ],
    authAnyOf: [['refreshToken'], ['accessToken']],
    noteKey: 'clouddrive.driver.reason.quark_open',
  },
  {
    id: 'quark_uc_tv', nameKey: 'clouddrive.driver.quark_uc_tv', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ range: true }),
    fields: QUARK_UC_TV_FIELDS,
    authAnyOf: [['refreshToken']],
  },

  {
    id: 'teambition', nameKey: 'clouddrive.driver.teambition', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ mkdir: true, rename: true, move: true, copy: true, delete: true, range: true }),
    fields: TEAMBITION_FIELDS,
    authAnyOf: [['cookie']],
  },

  {
    id: 'terabox', nameKey: 'clouddrive.driver.terabox', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, range: true }),
    fields: TERABOX_FIELDS,
    authAnyOf: [['cookie']],
  },

  {
    id: 'thunder', nameKey: 'clouddrive.driver.thunder', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, directLink: true, range: true }),
    fields: [
      field('username', 'text', 'config'),
      field('password', 'password', 'credentials', { secret: true }),
      field('refreshToken', 'password', 'credentials', { secret: true }),
      field('clientId', 'text', 'credentials'),
      field('clientSecret', 'password', 'credentials', { secret: true }),
      ROOT_FOLDER_FIELD,
    ],
    authAnyOf: [['refreshToken'], ['username', 'password']],
  },
  {
    id: 'weiyun', nameKey: 'clouddrive.driver.weiyun', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, delete: true, range: true }),
    fields: WEIYUN_FIELDS,
    authAnyOf: [['cookies']],
  },

  {
    id: 'wopan', nameKey: 'clouddrive.driver.wopan', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, directLink: true, range: true }),
    fields: [
      ...ACCESS_REFRESH_FIELDS,
      ROOT_FOLDER_FIELD,
      field('familyId', 'text', 'config'),
    ],
    authAnyOf: [['refreshToken'], ['accessToken']],
  },
  {
    id: 'wps', nameKey: 'clouddrive.driver.wps', group: 'china', implemented: true, mountable: true,
    capabilities: capabilities({ mkdir: true, rename: true, move: true, copy: true, delete: true, range: true }),
    fields: WPS_FIELDS,
    authAnyOf: [['cookie']],
  },


  {
    id: 'alist_v3', nameKey: 'clouddrive.driver.alist_v3', group: 'international', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, directLink: true, range: true }),
    fields: ALIST_FIELDS,
    authAnyOf: [['token'], ['username', 'password']],
  },
  {
    id: 'degoo', nameKey: 'clouddrive.driver.degoo', group: 'international', implemented: true, mountable: true,
    capabilities: capabilities({ mkdir: true, rename: true, move: true, delete: true, directLink: true, range: true }),
    fields: [
      field('username', 'text', 'config'),
      field('password', 'password', 'credentials', { secret: true }),
      field('refreshToken', 'password', 'credentials', { secret: true }),
      field('accessToken', 'password', 'credentials', { secret: true }),
      ROOT_FOLDER_FIELD,
    ],
    authAnyOf: [['username', 'password'], ['refreshToken'], ['accessToken']],
    noteKey: 'clouddrive.driver.reason.degoo',
  },
  {
    id: 'dropbox', nameKey: 'clouddrive.driver.dropbox', group: 'international', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, directLink: true, range: true }),
    fields: DROPBOX_FIELDS,
    authAnyOf: [['refreshToken'], ['accessToken']],
  },
  {
    id: 'febbox', nameKey: 'clouddrive.driver.febbox', group: 'international', implemented: true, mountable: true,
    capabilities: capabilities({ mkdir: true, rename: true, move: true, copy: true, delete: true, directLink: true, range: true }),
    fields: [ROOT_FOLDER_FIELD, ...CLIENT_TOKEN_FIELDS],
    authAnyOf: [['clientId', 'clientSecret'], ['refreshToken']],
    noteKey: 'clouddrive.driver.reason.febbox',
  },
  {
    id: 'google_photo', nameKey: 'clouddrive.driver.google_photo', group: 'international', implemented: true, mountable: true,
    capabilities: capabilities({ directLink: true, range: true }),
    fields: [
      field('showArchive', 'boolean', 'config', { defaultValue: false }),
      ...CLIENT_TOKEN_FIELDS,
    ],
    authAnyOf: [['refreshToken'], ['accessToken']],
    noteKey: 'clouddrive.driver.reason.google_photo',
  },
  {
    id: 'halalcloud_open', nameKey: 'clouddrive.driver.halalcloud_open', group: 'international', implemented: true, mountable: true,
    capabilities: capabilities({ mkdir: true, rename: true, move: true, copy: true, delete: true, directLink: true, range: true }),
    fields: [
      field('host', 'text', 'config', { placeholder: 'openapi.halalcloud.com' }),
      ROOT_FOLDER_FIELD,
      ...CLIENT_TOKEN_FIELDS,
    ],
    authAnyOf: [['clientId', 'clientSecret', 'refreshToken'], ['refreshToken']],
    noteKey: 'clouddrive.driver.reason.halalcloud_open',
  },
  {
    id: 'mediafire', nameKey: 'clouddrive.driver.mediafire', group: 'international', implemented: true, mountable: true,
    capabilities: capabilities({ mkdir: true, rename: true, move: true, copy: true, delete: true, directLink: true, range: true }),
    fields: [
      field('cookie', 'password', 'credentials', { secret: true }),
      field('sessionToken', 'password', 'credentials', { secret: true }),
      field('chunkSize', 'number', 'config'),
    ],
    authAnyOf: [['cookie'], ['sessionToken']],
    noteKey: 'clouddrive.driver.reason.mediafire',
  },
  {
    id: 'mega', nameKey: 'clouddrive.driver.mega', group: 'international', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, delete: true, directLink: true }),
    fields: MEGA_FIELDS,
    authAnyOf: [['email', 'password']],
  },

  {
    id: 'misskey', nameKey: 'clouddrive.driver.misskey', group: 'international', implemented: true, mountable: true,
    capabilities: capabilities({ mkdir: true, rename: true, move: true, copy: true, delete: true, directLink: true, range: true }),
    fields: MISSKEY_FIELDS,
    authAnyOf: [['accessToken']],
    noteKey: 'clouddrive.driver.reason.misskey',
  },
  {
    id: 'onedrive', nameKey: 'clouddrive.driver.onedrive', group: 'international', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, directLink: true, range: true }),
    fields: ONEDRIVE_FIELDS,
    authAnyOf: [['refreshToken'], ['accessToken']],
  },
  {
    id: 'onedrive_app', nameKey: 'clouddrive.driver.onedrive_app', group: 'international', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, directLink: true, range: true }),
    fields: [
      field('tenantId', 'text', 'config', { placeholder: 'common' }),
      field('email', 'text', 'config'),
      field('driveId', 'text', 'config'),
      field('rootPath', 'text', 'config', { placeholder: '/' }),
      field('clientId', 'text', 'credentials'),
      field('clientSecret', 'password', 'credentials', { secret: true }),
    ],
    authAnyOf: [['clientId', 'clientSecret']],
  },
  {
    id: 'onedrive_sharelink', nameKey: 'clouddrive.driver.onedrive_sharelink', group: 'international', implemented: true, mountable: true,
    capabilities: capabilities({ range: true }),
    fields: SHARELINK_FIELDS,
  },
  {
    id: 'proton_drive', nameKey: 'clouddrive.driver.proton_drive', group: 'international', implemented: true, mountable: true,
    capabilities: capabilities({ mkdir: true, rename: true, delete: true }),
    fields: PROTON_DRIVE_FIELDS,
    authAnyOf: [['email', 'password'], ['reusableCredential']],
  },

  {
    id: 'seafile', nameKey: 'clouddrive.driver.seafile', group: 'international', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, range: true }),
    fields: SEAFILE_FIELDS,
    authAnyOf: [['token'], ['username', 'password']],
  },
  {
    id: 'teldrive', nameKey: 'clouddrive.driver.teldrive', group: 'international', implemented: true, mountable: true,
    capabilities: capabilities({ mkdir: true, move: true, delete: true, directLink: true, range: true }),
    fields: TELDRIVE_FIELDS,
    authAnyOf: [['accessToken']],
    noteKey: 'clouddrive.driver.reason.teldrive',
  },
  {
    id: 'yandex', nameKey: 'clouddrive.driver.yandex', group: 'international', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, directLink: true, range: true }),
    fields: YANDEX_FIELDS,
    authAnyOf: [['refreshToken'], ['accessToken']],
  },
  {
    id: 'google_drive', nameKey: 'clouddrive.driver.google_drive', group: 'international', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, range: true }),
    fields: GOOGLE_DRIVE_FIELDS,
    authAnyOf: [['refreshToken'], ['accessToken']],
  },

  {
    id: 's3', nameKey: 'clouddrive.driver.s3', group: 'object', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, directLink: true, range: true }),
    fields: S3_FIELDS,
  },
  {
    id: 'r2', nameKey: 'clouddrive.driver.r2', group: 'object', implemented: true, mountable: false,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, directLink: true, range: true }),
    fields: R2_FIELDS,
    authAnyOf: [['accessKeyId', 'secretAccessKey']],
    noteKey: 'clouddrive.driver.reason.r2',
  },
  {
    id: 'azure_blob', nameKey: 'clouddrive.driver.azure_blob', group: 'object', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, directLink: true, range: true }),
    fields: AZURE_BLOB_FIELDS,
    authAnyOf: [['accessKey']],
  },
  {
    id: 'bunny_storage', nameKey: 'clouddrive.driver.bunny_storage', group: 'object', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, directLink: true, range: true }),
    fields: BUNNY_FIELDS,
    authAnyOf: [['accessKey']],
  },
  {
    id: 'uss', nameKey: 'clouddrive.driver.uss', group: 'object', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, directLink: true, range: true }),
    fields: USS_FIELDS,
    authAnyOf: [['operatorName', 'operatorPassword']],
  },
  {
    id: 'ipfs_api', nameKey: 'clouddrive.driver.ipfs_api', group: 'object', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, directLink: true, range: true }),
    fields: IPFS_FIELDS,
  },
  {
    id: 'cloudflare_imgbed', nameKey: 'clouddrive.driver.cloudflare_imgbed', group: 'object', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, delete: true, directLink: true, range: true }),
    fields: CLOUDFLARE_IMGBED_FIELDS,
    authAnyOf: [['token']],
  },


  {
    id: 'autoindex', nameKey: 'clouddrive.driver.autoindex', group: 'virtual', implemented: true, mountable: true,
    capabilities: capabilities({ range: true }),
    fields: AUTOINDEX_FIELDS,
  },
  {
    id: 'strm', nameKey: 'clouddrive.driver.strm', group: 'virtual', implemented: true, mountable: true,
    capabilities: capabilities({ range: true }),
    fields: STRM_FIELDS,
  },
  {
    id: 'chunk', nameKey: 'clouddrive.driver.chunk', group: 'virtual', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, range: true }),
    fields: CHUNK_FIELDS,
  },
  {
    id: 'crypt', nameKey: 'clouddrive.driver.crypt', group: 'virtual', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, range: true }),
    fields: CRYPT_FIELDS,
    authAnyOf: [['password']],
  },
  {
    id: 'alias', nameKey: 'clouddrive.driver.alias', group: 'virtual', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, directLink: true, range: true }),
    fields: ALIAS_FIELDS,
  },
  {
    id: 'url_tree', nameKey: 'clouddrive.driver.url_tree', group: 'virtual', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, range: true }),
    fields: URL_TREE_FIELDS,
  },
  {
    id: 'virtual', nameKey: 'clouddrive.driver.virtual', group: 'virtual', implemented: true, mountable: true,
    capabilities: capabilities({ range: true }),
    fields: VIRTUAL_FIELDS,
  },

  {
    id: 'webdav', nameKey: 'clouddrive.driver.webdav', group: 'protocol', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, delete: true, range: true }),
    fields: WEBDAV_FIELDS,
    authAnyOf: [['username', 'password']],
  },
  { id: 'ftp', nameKey: 'clouddrive.driver.ftp', group: 'protocol', implemented: false, mountable: true, capabilities: READ_ONLY, fields: [], noteKey: 'clouddrive.driver.reason.protocol_gateway' },
  { id: 'sftp', nameKey: 'clouddrive.driver.sftp', group: 'protocol', implemented: false, mountable: true, capabilities: READ_ONLY, fields: [], noteKey: 'clouddrive.driver.reason.protocol_gateway' },
  { id: 'smb', nameKey: 'clouddrive.driver.smb', group: 'protocol', implemented: false, mountable: true, capabilities: READ_ONLY, fields: [], noteKey: 'clouddrive.driver.reason.protocol_gateway' },
  { id: 'local', nameKey: 'clouddrive.driver.local', group: 'protocol', implemented: false, mountable: true, capabilities: READ_ONLY, fields: [], noteKey: 'clouddrive.driver.reason.protocol_gateway' },
  {
    id: 'emby', nameKey: 'clouddrive.driver.emby', group: 'protocol', implemented: true, mountable: true,
    capabilities: capabilities({ directLink: true, range: true }),
    fields: EMBY_FIELDS,
    authAnyOf: [['apiKey', 'userId'], ['username', 'password']],
  },
  {
    id: 'github', nameKey: 'clouddrive.driver.github', group: 'protocol', implemented: true, mountable: true,
    capabilities: capabilities({ write: true, mkdir: true, rename: true, move: true, copy: true, delete: true, directLink: true, range: true }),
    fields: GITHUB_FIELDS,
  },
  {
    id: 'github_releases', nameKey: 'clouddrive.driver.github_releases', group: 'protocol', implemented: true, mountable: true,
    capabilities: capabilities({ range: true }),
    fields: GITHUB_RELEASES_FIELDS,
  },
  {
    id: 'cnb_releases', nameKey: 'clouddrive.driver.cnb_releases', group: 'protocol', implemented: true, mountable: true,
    capabilities: capabilities({ mkdir: true, rename: true, delete: true, range: true }),
    fields: CNB_FIELDS,
    authAnyOf: [['token']],
    noteKey: 'clouddrive.driver.reason.cnb_releases',
  },

  {
    id: 'huggingface', nameKey: 'clouddrive.driver.huggingface', group: 'protocol', implemented: true, mountable: true,
    capabilities: capabilities({ range: true }),
    fields: HUGGINGFACE_FIELDS,
  },
  {
    id: 'discord', nameKey: 'clouddrive.driver.discord', group: 'protocol', implemented: true, mountable: true,
    capabilities: capabilities({ range: true }),
    fields: DISCORD_FIELDS,
  },
  {
    id: 'telegram', nameKey: 'clouddrive.driver.telegram', group: 'protocol', implemented: true, mountable: true,
    capabilities: capabilities({}),
    fields: TELEGRAM_FIELDS,
    noteKey: 'clouddrive.driver.reason.telegram',
  },]
