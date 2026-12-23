// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { installTestGlobals } from '../src/client/lib/test-render'
import { useIdPhotoStore } from '../src/client/features/tools/id-photo/store'

class FakeImage {
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  naturalWidth = 295
  naturalHeight = 413
  width = 295
  height = 413

  set src(value: string) {
    queueMicrotask(() => (value.includes('broken') ? this.onerror?.() : this.onload?.()))
  }
}

describe('loading an archived ID photo for editing', () => {
  beforeEach(() => {
    installTestGlobals()
    vi.stubGlobal('Image', FakeImage)
    useIdPhotoStore.setState({
      imageSrc: null,
      imageElement: null,
      workingSize: null,
      selectedSpecId: 'cn_one_inch',
      customSpecs: [],
      renderMode: 'source',
      adjustOptions: { ...useIdPhotoStore.getState().adjustOptions, brightness: 0, cropX: undefined, cropY: undefined, cropWidth: undefined, cropHeight: undefined },
    })
  })

  it('loads a finished portrait without re-applying destructive adjustments, while keeping crop', async () => {
    const outcome = await useIdPhotoStore.getState().loadArchivedRecord({
      src: '/api/tools/id-photo/records/idp_1/file',
      specId: 'cn_two_inch',
      optionsJson: JSON.stringify({
        brightness: 40,
        contrast: 20,
        smoothness: 50,
        whitening: 30,
        sharpness: 20,
        attireId: 'male_suit_navy',
        bgType: 'gradient',
        bgColor: '#438EDB',
        rotation: 90,
        cropX: 12,
        cropY: 24,
        cropWidth: 200,
        cropHeight: 280,
      }),
      bgColor: '#438EDB',
    })
    expect(outcome).toBe('ok')
    const state = useIdPhotoStore.getState()
    expect(state.selectedSpecId).toBe('cn_two_inch')
    expect(state.renderMode).toBe('archived')
    expect(state.adjustOptions.bgColor).toBe('#438EDB')
    expect(state.adjustOptions.bgType).toBe('solid')
    expect(state.adjustOptions.brightness).toBe(0)
    expect(state.adjustOptions.smoothness).toBe(0)
    expect(state.adjustOptions.attireId).toBeUndefined()
    expect(state.adjustOptions.rotation).toBe(0)
    expect(state.adjustOptions.cropX).toBe(12)
    expect(state.adjustOptions.cropWidth).toBe(200)
  })

  it('leaves the studio untouched when the archived options are malformed', async () => {
    const outcome = await useIdPhotoStore.getState().loadArchivedRecord({
      src: '/api/tools/id-photo/records/idp_1/file',
      specId: 'cn_two_inch',
      optionsJson: '{"brightness":9999}',
      bgColor: '#ffffff',
    })
    expect(outcome).toBe('invalid_options')
    const state = useIdPhotoStore.getState()
    expect(state.selectedSpecId).toBe('cn_one_inch')
    expect(state.imageSrc).toBeNull()
  })

  it('keeps the previous selection instead of writing a deleted spec id', async () => {
    const outcome = await useIdPhotoStore.getState().loadArchivedRecord({
      src: '/api/tools/id-photo/records/idp_1/file',
      specId: 'deleted_spec',
      optionsJson: '{}',
      bgColor: '#ffffff',
    })
    expect(outcome).toBe('spec_missing')
    expect(useIdPhotoStore.getState().selectedSpecId).toBe('cn_one_inch')
  })

  it('does not change state when the archived image fails to decode', async () => {
    const outcome = await useIdPhotoStore.getState().loadArchivedRecord({
      src: '/api/tools/id-photo/records/broken/file',
      specId: 'cn_two_inch',
      optionsJson: '{}',
      bgColor: '#ffffff',
    })
    expect(outcome).toBe('decode_failed')
    expect(useIdPhotoStore.getState().imageSrc).toBeNull()
  })
})