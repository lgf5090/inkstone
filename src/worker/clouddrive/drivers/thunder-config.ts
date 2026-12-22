/** Endpoint addresses, client identifiers and limits for the Xunlei / Thunder driver. */

export const API = 'https://api-pan.xunlei.com/drive/v1'
export const FILES = `${API}/files`
export const XLUSER = 'https://xluser-ssl.xunlei.com'
export const CLIENT_VERSION = '8.31.0.9726'
export const PACKAGE_NAME = 'com.xunlei.downloadprovider'
export const USER_AGENT = 'ANDROID-com.xunlei.downloadprovider/8.31.0.9726 netWorkType/5G appid/40 deviceName/Xiaomi_M2004j7ac deviceModel/M2004J7AC OSVersion/12 protocolVersion/301 platformVersion/10 sdkVersion/512000 Oauth2Client/0.9 (Linux 4_14_186-perf-gdfs8vbb238b) (JAVA 0)'
export const DOWNLOAD_USER_AGENT = 'Dalvik/2.1.0 (Linux; U; Android 12; M2004J7AC Build/SP1A.210812.016)'
export const APP_ID = '40'
export const APP_KEY = '34a062aaa22f906fca4fefe9fb3a3021'
export const SIGN_PROVIDER = 'access_end_point_token'
export const FOLDER = 'drive#folder'
export const FILE = 'drive#file'
export const UPLOAD_TYPE_RESUMABLE = 'UPLOAD_TYPE_RESUMABLE'
export const PAGE_LIMIT = 100
export const MAX_LIST_PAGES = 50
export const UPLOAD_TIMEOUT_MS = 120_000
export const AUTH_ERROR_CODES = new Set([9, 10, 16, 4121, 4122])
