// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { picgoConfig, sharexConfig } from '../src/client/features/imgbed/client-config'

describe('imgbed client config export', () => {
  it('builds a PicGo-compatible HTTP uploader template', () => {
    const config = picgoConfig('https://img.example.com', 'img_token', 'cfr2')
    expect(config).toMatchObject({
      uploadUrl: 'https://img.example.com/api/imgbed/upload?uploadChannel=cfr2',
      headers: { Authorization: 'Bearer img_token' },
      formField: 'file',
      responsePath: '0.src',
    })
  })

  it('builds a ShareX custom uploader template', () => {
    const config = sharexConfig('https://img.example.com', 'img_token', 's3')
    expect(config).toMatchObject({
      RequestURL: 'https://img.example.com/api/imgbed/upload?uploadChannel=s3',
      Headers: { Authorization: 'Bearer img_token' },
      FileFormName: 'file',
    })
  })
})
