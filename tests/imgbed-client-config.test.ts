// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { mwebConfig, picgoConfig, picListConfig, picListWebdavConfig, sharexConfig, upicConfig } from '../src/client/features/imgbed/client-config'

const origin = 'https://img.example.com'
const token = 'img_token'

describe('imgbed client config export', () => {
  it('builds the PicGo web-uploader field contract', () => {
    const config = picgoConfig(origin, token, 'cfr2')
    expect(config).toEqual({
      name: 'Inkstone imgbed',
      uploader: 'web-uploader',
      url: `${origin}/api/imgbed/upload?returnFormat=full&uploadChannel=cfr2`,
      paramName: 'file',
      jsonPath: '0.url',
      customHeader: JSON.stringify({ Authorization: `Bearer ${token}` }),
      customBody: '{}',
    })
  })

  it('builds the PicList advanced HTTP field contract', () => {
    const config = picListConfig(origin, token, 's3')
    expect(config).toMatchObject({
      uploader: 'advancedplist',
      endpoint: `${origin}/api/imgbed/upload?returnFormat=full&uploadChannel=s3`,
      method: 'POST',
      formDataKey: 'file',
      headers: JSON.stringify({ Authorization: `Bearer ${token}` }),
      body: '{}',
      resDataPath: '0.url',
    })
  })

  it('separates PicList WebDAV write and public read URLs', () => {
    expect(picListWebdavConfig(origin, 'dav-user', 'dav-pass', '/photos/')).toEqual({
      name: 'Inkstone imgbed',
      uploader: 'webdavplist',
      host: 'img.example.com/imgbed/dav',
      sslEnabled: true,
      username: 'dav-user',
      password: 'dav-pass',
      path: 'photos/',
      authType: 'basic',
      customUrl: `${origin}/imgbed/file`,
      webpath: 'photos',
    })
  })

  it('builds an importable ShareX custom uploader with JSON response parsing', () => {
    const config = sharexConfig(origin, token, 's3')
    expect(config).toMatchObject({
      Version: '17.0.0',
      DestinationType: 'ImageUploader',
      RequestMethod: 'POST',
      RequestURL: `${origin}/api/imgbed/upload?returnFormat=full&uploadChannel=s3`,
      Headers: { Authorization: `Bearer ${token}` },
      Body: 'MultipartFormData',
      FileFormName: 'file',
      URL: '{json:[0].url}',
      ErrorMessage: '{json:error.message}',
    })
    expect(config).not.toHaveProperty('ResponsePath')
  })

  it('builds the documented MWeb custom uploader fields', () => {
    expect(mwebConfig(origin, token, 'cfr2')).toEqual({
      name: 'Inkstone imgbed',
      apiUrl: `${origin}/api/imgbed/upload?returnFormat=full&uploadChannel=cfr2`,
      postFileName: 'file',
      headers: JSON.stringify({ Authorization: `Bearer ${token}` }),
      body: '{}',
      imageUrlPath: '0/url',
      imageUrlPrefix: '',
    })
  })

  it('builds the documented uPic custom uploader fields', () => {
    expect(upicConfig(origin, token, 'cfr2')).toEqual({
      name: 'Inkstone imgbed',
      apiUrl: `${origin}/api/imgbed/upload?returnFormat=full&uploadChannel=cfr2`,
      method: 'POST',
      fileField: 'file',
      headers: JSON.stringify({ Authorization: `Bearer ${token}` }),
      urlPath: '[0,"url"]',
      domain: '',
    })
  })
})
