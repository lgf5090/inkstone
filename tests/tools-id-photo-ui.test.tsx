// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement } from '../src/client/lib/test-render'
import { IdPhotoApp } from '../src/client/features/tools/id-photo/IdPhotoApp'
import { useIdPhotoStore } from '../src/client/features/tools/id-photo/store'
import { useToolsStore } from '../src/client/features/tools/store'

describe('ID Photo Studio UI Integration Tests', () => {
  beforeEach(async () => {
    installTestGlobals()
    await initI18n()
    Object.defineProperty(URL, 'createObjectURL', {
      value: () => 'blob:id-photo-stub',
      configurable: true,
      writable: true,
    })
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: () => undefined,
      configurable: true,
      writable: true,
    })
    window.innerWidth = 1280
    window.innerHeight = 800

    useToolsStore.setState({
      activeSubmodule: 'id_photo',
      idPhotoModuleExpanded: true,
      activeIdPhotoView: 'studio',
    })

    useIdPhotoStore.setState({
      activeOptionsTab: 'spec',
      optionsAccordionOpen: true,
      selectedSpecId: 'cn_one_inch',
      imageSrc: null,
      originalImageSrc: null,
      imageElement: null,
      exportFormat: 'jpg',
    })
  })

  it('renders IdPhotoApp workbench in studio view with all core panels', async () => {
    const view = await renderElement(<IdPhotoApp />)

    const root = view.container.querySelector('[data-testid="id-photo-app-root"]')
    expect(root).not.toBeNull()

    // Upload & Options panel headers
    expect(view.container.textContent).toContain(t('tools.id_photo.content.accordion_title'))
    expect(view.container.textContent).toContain(t('tools.id_photo.options.accordion_title'))
    expect(view.container.textContent).toContain(t('tools.id_photo.export.title'))

    view.unmount()
  })

  it('renders specification cards with national flag emojis', async () => {
    const view = await renderElement(<IdPhotoApp />)

    // Specifications should include country flags
    expect(view.container.textContent).toContain('🇨🇳')
    expect(view.container.textContent).toContain('🇺🇸')
    expect(view.container.textContent).toContain('🇪🇺')

    // Find and select US Passport spec
    const usPassportCard = Array.from(view.container.querySelectorAll('h4')).find((h) =>
      h.textContent?.includes('US Passport') || h.textContent?.includes('美国护照')
    )
    expect(usPassportCard).toBeDefined()

    view.unmount()
  })

  it('switches options tabs across spec, color, retouch, and attire', async () => {
    const view = await renderElement(<IdPhotoApp />)

    // Switch to Color tab
    act(() => {
      useIdPhotoStore.getState().setActiveOptionsTab('color')
    })
    expect(view.container.textContent).toContain(t('tools.id_photo.color.preset_title'))

    // Switch to Retouch tab
    act(() => {
      useIdPhotoStore.getState().setActiveOptionsTab('retouch')
    })
    expect(view.container.textContent).toContain(t('tools.id_photo.retouch.brightness'))

    // Switch to Attire tab
    act(() => {
      useIdPhotoStore.getState().setActiveOptionsTab('attire')
    })
    expect(view.container.textContent).toContain(t('tools.id_photo.attire.none'))

    view.unmount()
  })

  it('opens the fullscreen review dialog from the preview toolbar', async () => {
    const view = await renderElement(<IdPhotoApp />)

    expect(document.querySelector('[role="dialog"]')).toBeNull()

    const trigger = view.container.querySelector(
      `button[aria-label="${t('tools.id_photo.preview.fullscreen')}"]`,
    ) as HTMLButtonElement | null
    expect(trigger).not.toBeNull()
    expect(trigger?.disabled).toBe(true)

    act(() => {
      useIdPhotoStore.setState({ imageSrc: 'data:image/png;base64,AA==', draftOwnerId: null })
    })
    expect(trigger?.disabled).toBe(false)

    act(() => {
      trigger?.click()
    })

    expect(useIdPhotoStore.getState().fullscreenModalOpen).toBe(true)
    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.textContent).toContain(t('tools.id_photo.preview.fullscreen'))

    act(() => {
      useIdPhotoStore.getState().setFullscreenModalOpen(false)
    })
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    act(() => {
      useIdPhotoStore.getState().setImageSrc(null)
    })
    view.unmount()
  })

  it('opens the custom spec dialog from the studio spec tab', async () => {
    const view = await renderElement(<IdPhotoApp />)

    const addButton = Array.from(view.container.querySelectorAll('button')).find((button) =>
      (button.textContent ?? '').includes(t('tools.id_photo.spec.add_custom')),
    )
    expect(addButton).toBeDefined()

    act(() => {
      addButton?.click()
    })

    expect(useIdPhotoStore.getState().customSpecModalOpen).toBe(true)
    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.textContent).toContain(t('tools.id_photo.spec.add_custom'))

    act(() => {
      useIdPhotoStore.getState().setCustomSpecModalOpen(false)
    })
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    view.unmount()
  })

  it('loads saved custom specs on mount so they stay selectable', async () => {
    const customSpec = {
      id: 'spec_custom_1',
      name: 'My 3x4',
      category: 'custom',
      countryCode: '',
      countryNameKey: '',
      widthMm: 30,
      heightMm: 40,
      widthPx: 354,
      heightPx: 472,
      dpi: 300,
      recommendedBgColors: ['#ffffff'],
      faceRatioMin: 0.6,
      faceRatioMax: 0.8,
      isBuiltin: false,
    }
    useIdPhotoStore.setState({ customSpecs: [] })
    const fetchMock = vi.fn<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>(
      async () => Response.json({ ok: true, data: [customSpec] }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const view = await renderElement(<IdPhotoApp />)
    await act(async () => {
      await vi.waitFor(() => {
        expect(useIdPhotoStore.getState().customSpecs.map((s) => s.id)).toContain('spec_custom_1')
      })
    })
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes('/api/tools/id-photo/specs'))).toBe(true)

    vi.unstubAllGlobals()
    view.unmount()
  })

  it('renders Print View when activeIdPhotoView is print', async () => {
    useToolsStore.setState({ activeIdPhotoView: 'print' })
    const view = await renderElement(<IdPhotoApp />)

    expect(view.container.textContent).toContain(t('tools.id_photo.print.title'))
    expect(view.container.textContent).toContain(t('tools.id_photo.print.paper_select'))
    expect(view.container.textContent).toContain(t('tools.id_photo.print.crop_marks'))

    view.unmount()
  })

  it('renders Compliance View when activeIdPhotoView is compliance', async () => {
    useToolsStore.setState({ activeIdPhotoView: 'compliance' })
    const view = await renderElement(<IdPhotoApp />)

    expect(view.container.textContent).toContain(t('tools.id_photo.compliance.title'))
    expect(view.container.textContent).toContain(t('tools.id_photo.compliance.score_label'))
    expect(view.container.textContent).toContain(t('tools.id_photo.compliance.export_hint'))
    expect(view.container.textContent).toContain(t('tools.id_photo.compliance.empty_title'))
    expect(view.container.querySelector('[data-compliance-verdict="incomplete"]')).not.toBeNull()
    expect(view.container.querySelector('[data-compliance-verdict="pass"]')).toBeNull()
    expect(view.container.textContent).not.toContain(t('tools.id_photo.compliance.check_face_ratio'))

    view.unmount()
  })

  it('renders Specs Directory View when activeIdPhotoView is specs', async () => {
    useToolsStore.setState({ activeIdPhotoView: 'specs' })
    const view = await renderElement(<IdPhotoApp />)

    expect(view.container.textContent).toContain(t('tools.id_photo.nav.specs'))
    expect(view.container.textContent).toContain(t('tools.id_photo.spec.add_custom'))

    view.unmount()
  })

  it('renders Batch View when activeIdPhotoView is batch', async () => {
    useToolsStore.setState({ activeIdPhotoView: 'batch' })
    const view = await renderElement(<IdPhotoApp />)

    expect(view.container.textContent).toContain(t('tools.id_photo.batch.title'))
    expect(view.container.textContent).toContain(t('tools.id_photo.batch.upload_btn'))

    view.unmount()
  })

  it('offers the archived print sheet for download', async () => {
    const record = {
      id: 'idp_test_1',
      userId: 'u1',
      title: 'Standard 1-Inch',
      specId: 'cn_one_inch',
      specName: 'Standard 1-Inch',
      widthPx: 295,
      heightPx: 413,
      widthMm: 25,
      heightMm: 35,
      dpi: 300,
      bgColor: '#ffffff',
      optionsJson: '{}',
      hasPrintSheet: true,
      fileType: 'jpg',
      fileSize: 4096,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
    }
    const downloadRequests: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>(
        async (input) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
          if (url.includes('/print-file?download=1')) {
            downloadRequests.push(url)
            return new Response('print-sheet', {
              status: 200,
              headers: { 'content-type': 'image/jpeg' },
            })
          }
          if (url.endsWith('/specs')) return Response.json({ ok: true, data: [] })
          if (url.endsWith('/settings')) {
            return Response.json({
              ok: true,
              data: { defaultSpecId: 'cn_one_inch', defaultBgColor: '#ffffff', printPaperSize: '6inch' },
            })
          }
          return Response.json({
            ok: true,
            data: {
              records: [
                record,
                { ...record, id: 'idp_test_2', hasPrintSheet: false },
              ],
              total: 2,
              nextCursor: null,
            },
          })
        },
      ),
    )
    const clicked: string[] = []
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function click(this: HTMLAnchorElement) {
        clicked.push(this.getAttribute('href') ?? '')
      })
    const createObjectUrl = vi.fn(() => 'blob:id-photo-print')
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: createObjectUrl, revokeObjectURL: vi.fn() }))
    useToolsStore.setState({ activeIdPhotoView: 'history' })

    const view = await renderElement(<IdPhotoApp />)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30))
    })

    const printButtons = Array.from(view.container.querySelectorAll('button')).filter(
      (button) => button.getAttribute('aria-label') === t('tools.id_photo.export.download_print'),
    )
    expect(printButtons.length).toBe(1)
    const printButton = printButtons[0]
    await act(async () => {
      printButton?.click()
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(downloadRequests).toContain('/api/tools/id-photo/records/idp_test_1/print-file?download=1')
    expect(clicked).toContain('blob:id-photo-print')

    clickSpy.mockRestore()
    vi.unstubAllGlobals()
    view.unmount()
    useToolsStore.setState({ activeIdPhotoView: 'studio' })
  })

  it('marks a custom specification as favourite through the API', async () => {
    const custom = {
      id: 'spec_custom_9',
      name: 'Desk badge',
      category: 'custom',
      countryCode: '',
      countryNameKey: '',
      widthMm: 32,
      heightMm: 40,
      widthPx: 378,
      heightPx: 472,
      dpi: 300,
      recommendedBgColors: ['#ffffff'],
      faceRatioMin: 0.6,
      faceRatioMax: 0.8,
      isBuiltin: false,
      isFavorite: false,
    }
    const patchBody = vi.hoisted(() => ({ current: '' }))
    vi.stubGlobal(
      'fetch',
      vi.fn<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>(
        async (_input, init) => {
          if (String(init?.method) === 'PATCH') {
            patchBody.current = String(init?.body)
            return Response.json({ ok: true, data: { ...custom, isFavorite: true } })
          }
          return Response.json({ ok: true, data: [{ ...custom, isFavorite: true }] })
        },
      ),
    )
    useIdPhotoStore.setState({ customSpecs: [custom] as never })
    useToolsStore.setState({ activeIdPhotoView: 'specs' })

    const view = await renderElement(<IdPhotoApp />)
    const star = view.container.querySelector(
      `button[aria-label="${t('tools.id_photo.specs.favorite')}"]`,
    ) as HTMLButtonElement | null
    expect(star).not.toBeNull()

    act(() => {
      star?.click()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })

    expect(patchBody.current).toContain('"isFavorite":true')
    expect(useIdPhotoStore.getState().customSpecs[0]?.isFavorite).toBe(true)

    view.unmount()
    vi.unstubAllGlobals()
    useIdPhotoStore.setState({ customSpecs: [] })
    useToolsStore.setState({ activeIdPhotoView: 'studio' })
  })

  it('mounts a single preview surface in the studio', async () => {
    const view = await renderElement(<IdPhotoApp />)
    const guidesToggles = view.container.querySelectorAll(
      `button[aria-label="${t('tools.id_photo.preview.show_guides')}"]`,
    )
    expect(guidesToggles.length).toBe(1)
    const exportPanels = Array.from(view.container.querySelectorAll('h3, p, span')).filter(
      (node) => node.textContent === t('tools.id_photo.export.title'),
    )
    expect(exportPanels.length).toBe(1)
    view.unmount()
  })

  it('exposes pressed state, labelled switches and a valid accordion structure', async () => {
    const view = await renderElement(<IdPhotoApp />)

    const accordionButton = view.container.querySelector('section h3 button[aria-expanded]')
    expect(accordionButton).not.toBeNull()
    expect(view.container.querySelector('button h3')).toBeNull()

    const formatGroup = view.container.querySelector(
      '[role="group"][aria-labelledby="id-photo-export-format-label"]',
    )
    expect(formatGroup).not.toBeNull()
    const pngButton = Array.from(formatGroup!.querySelectorAll('button')).find(
      (button) => button.textContent === 'png',
    ) as HTMLButtonElement | undefined
    expect(pngButton?.getAttribute('aria-pressed')).toBe('false')

    act(() => {
      pngButton?.click()
    })
    expect(pngButton?.getAttribute('aria-pressed')).toBe('true')
    expect(useIdPhotoStore.getState().exportFormat).toBe('png')

    act(() => {
      useIdPhotoStore.getState().setActiveOptionsTab('color')
    })
    const gradientSwitch = view.container.querySelector('[role="switch"]')
    expect(gradientSwitch?.getAttribute('aria-label')).toBe(
      t('tools.id_photo.color.gradient_toggle'),
    )
    const presetGroup = view.container.querySelector(
      '[role="group"][aria-labelledby="id-photo-color-preset-label"]',
    )
    expect(presetGroup).not.toBeNull()
    expect(
      presetGroup!.querySelectorAll('button[aria-pressed="true"]').length,
    ).toBeGreaterThanOrEqual(1)

    act(() => {
      useIdPhotoStore.getState().setActiveOptionsTab('attire')
    })
    const attireGroup = view.container.querySelector(
      `[role="group"][aria-label="${t('tools.id_photo.options.tab_attire')}"]`,
    )
    expect(attireGroup).not.toBeNull()
    const attireButtons = Array.from(attireGroup!.querySelectorAll('button'))
    expect(attireButtons[0]?.getAttribute('aria-pressed')).toBe('true')
    act(() => {
      attireButtons[1]?.click()
    })
    expect(attireButtons[1]?.getAttribute('aria-pressed')).toBe('true')
    expect(view.container.textContent).toContain(t('tools.id_photo.attire.offset_x'))
    expect(view.container.textContent).toContain(t('tools.id_photo.attire.decorative_hint'))

    view.unmount()
  })

  it('puts the upload card before the preview when the container is narrow', async () => {
    window.innerWidth = 700
    const view = await renderElement(<IdPhotoApp />)
    const text = view.container.textContent ?? ''
    const uploadIndex = text.indexOf(t('tools.id_photo.content.accordion_title'))
    const previewIndex = text.indexOf(t('tools.id_photo.preview.empty_title'))
    expect(uploadIndex).toBeGreaterThanOrEqual(0)
    expect(previewIndex).toBeGreaterThanOrEqual(0)
    expect(uploadIndex).toBeLessThan(previewIndex)
    view.unmount()
  })
})
