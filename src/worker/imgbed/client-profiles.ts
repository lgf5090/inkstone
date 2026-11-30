import { IMGBED_CLIENT_PROFILE_DEFINITIONS, type ImgbedClientProfile } from '@shared/imgbed/client-profiles'
import type { UploadResult } from './upload-service'

export function profileFiles(form: FormData, profile: ImgbedClientProfile): File[] {
  const definition = IMGBED_CLIENT_PROFILE_DEFINITIONS[profile]
  const files: File[] = []
  for (const field of definition.fileFields) {
    for (const value of form.getAll(field)) {
      if (value instanceof File) files.push(value)
    }
  }
  return files
}

export function profileUploadForm(file: File): FormData {
  const form = new FormData()
  form.append('file', file)
  return form
}

export function profileSuccess(profile: ImgbedClientProfile, results: UploadResult[]): unknown {
  if (profile === 'custom-image-auto-uploader') {
    const result = results[0]
    return result
      ? { status: true, message: 'success', data: { imageUrl: result.src } }
      : { status: false, message: 'No file was uploaded' }
  }
  return { success: true, result: results.map((result) => result.src) }
}
