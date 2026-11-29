export const IMGBED_CLIENT_PROFILES = ['custom-image-auto-uploader', 'image-auto-upload-remote'] as const

export type ImgbedClientProfile = (typeof IMGBED_CLIENT_PROFILES)[number]

export interface ImgbedClientProfileDefinition {
  id: ImgbedClientProfile
  fileFields: readonly string[]
  batch: boolean
}

export const IMGBED_CLIENT_PROFILE_DEFINITIONS: Record<ImgbedClientProfile, ImgbedClientProfileDefinition> = {
  'custom-image-auto-uploader': {
    id: 'custom-image-auto-uploader',
    fileFields: ['imagefile', 'file'],
    batch: false,
  },
  'image-auto-upload-remote': {
    id: 'image-auto-upload-remote',
    fileFields: ['list', 'file'],
    batch: true,
  },
}

export function isImgbedClientProfile(value: string): value is ImgbedClientProfile {
  return (IMGBED_CLIENT_PROFILES as readonly string[]).includes(value)
}
