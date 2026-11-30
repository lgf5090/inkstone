// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { profileFiles, profileSuccess, profileUploadForm } from '../src/worker/imgbed/client-profiles'
import type { UploadResult } from '../src/worker/imgbed/upload-service'

const result: UploadResult = {
  src: 'https://img.example.com/imgbed/file/photo.png',
  url: 'https://img.example.com/imgbed/file/photo.png',
  id: 'photo.png',
  fileName: 'photo.png',
  fileType: 'image/png',
  size: 10,
  width: 1,
  height: 1,
  channel: 'CloudflareR2',
  channelName: 'R2',
}

describe('imgbed client profiles', () => {
  it('accepts the Obsidian custom uploader imagefile field', () => {
    const form = new FormData()
    form.append('imagefile', new File(['image'], 'photo.png', { type: 'image/png' }))
    expect(profileFiles(form, 'custom-image-auto-uploader').map((file) => file.name)).toEqual(['photo.png'])
    expect(profileSuccess('custom-image-auto-uploader', [result])).toEqual({
      status: true,
      message: 'success',
      data: { imageUrl: result.src },
    })
  })

  it('accepts repeated list fields for remote batch uploads', () => {
    const form = new FormData()
    form.append('list', new File(['one'], 'one.png', { type: 'image/png' }))
    form.append('list', new File(['two'], 'two.png', { type: 'image/png' }))
    expect(profileFiles(form, 'image-auto-upload-remote').map((file) => file.name)).toEqual(['one.png', 'two.png'])
    expect(profileSuccess('image-auto-upload-remote', [result, { ...result, id: 'two.png', src: 'https://img.example.com/imgbed/file/two.png' }])).toEqual({
      success: true,
      result: [result.src, 'https://img.example.com/imgbed/file/two.png'],
    })
  })

  it('normalizes profile files to the standard upload field', () => {
    const form = profileUploadForm(new File(['image'], 'photo.png', { type: 'image/png' }))
    expect(form.get('file')).toBeInstanceOf(File)
    expect(form.get('imagefile')).toBeNull()
  })
})
