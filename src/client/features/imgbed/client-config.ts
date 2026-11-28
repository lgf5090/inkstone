export function picgoConfig(origin: string, token: string, channel: string) {
  return {
    name: 'Inkstone imgbed',
    type: 'http',
    uploadUrl: `${origin}/api/imgbed/upload?uploadChannel=${encodeURIComponent(channel)}`,
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    formField: 'file',
    responsePath: '0.src',
  }
}

export function sharexConfig(origin: string, token: string, channel: string) {
  return {
    Version: '13.0.0',
    Name: 'Inkstone imgbed',
    DestinationType: 'ImageUploader',
    RequestMethod: 'POST',
    RequestURL: `${origin}/api/imgbed/upload?uploadChannel=${encodeURIComponent(channel)}`,
    Headers: { Authorization: `Bearer ${token}` },
    Body: 'MultipartFormData',
    FileFormName: 'file',
    ResponsePath: '$.0.src',
  }
}
