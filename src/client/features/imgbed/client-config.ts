export function uploadUrl(origin: string, channel: string): string {
  return `${origin}/api/imgbed/upload?returnFormat=full&uploadChannel=${encodeURIComponent(channel)}`
}

export function picgoConfig(origin: string, token: string, channel: string) {
  return {
    name: 'Inkstone imgbed',
    uploader: 'web-uploader',
    url: uploadUrl(origin, channel),
    paramName: 'file',
    jsonPath: '0.url',
    customHeader: JSON.stringify({ Authorization: `Bearer ${token}` }),
    customBody: '{}',
  }
}

export function picListConfig(origin: string, token: string, channel: string) {
  return {
    name: 'Inkstone imgbed',
    uploader: 'advancedplist',
    endpoint: uploadUrl(origin, channel),
    method: 'POST',
    formDataKey: 'file',
    headers: JSON.stringify({ Authorization: `Bearer ${token}` }),
    body: '{}',
    resDataPath: '0.url',
    customPrefix: '',
    webPath: '',
  }
}

export function picListWebdavConfig(origin: string, username: string, password: string, path: string) {
  const url = new URL(origin)
  const directory = path.replace(/^\/+|\/+$/g, '')
  return {
    name: 'Inkstone imgbed',
    uploader: 'webdavplist',
    host: `${url.host}/imgbed/dav`,
    sslEnabled: url.protocol === 'https:',
    username,
    password,
    path: directory ? `${directory}/` : '',
    authType: 'basic',
    customUrl: `${origin}/imgbed/file`,
    webpath: directory,
  }
}

export function sharexConfig(origin: string, token: string, channel: string) {
  return {
    Version: '17.0.0',
    Name: 'Inkstone imgbed',
    DestinationType: 'ImageUploader',
    RequestMethod: 'POST',
    RequestURL: uploadUrl(origin, channel),
    Headers: { Authorization: `Bearer ${token}` },
    Body: 'MultipartFormData',
    FileFormName: 'file',
    URL: '{json:[0].url}',
    ErrorMessage: '{json:error.message}',
  }
}

export function mwebConfig(origin: string, token: string, channel: string) {
  return {
    name: 'Inkstone imgbed',
    apiUrl: uploadUrl(origin, channel),
    postFileName: 'file',
    headers: JSON.stringify({ Authorization: `Bearer ${token}` }),
    body: '{}',
    imageUrlPath: '0/url',
    imageUrlPrefix: '',
  }
}

export function upicConfig(origin: string, token: string, channel: string) {
  return {
    name: 'Inkstone imgbed',
    apiUrl: uploadUrl(origin, channel),
    method: 'POST',
    fileField: 'file',
    headers: JSON.stringify({ Authorization: `Bearer ${token}` }),
    urlPath: '[0,"url"]',
    domain: '',
  }
}
