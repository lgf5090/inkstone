import { useMemo } from 'react'
import { create } from 'zustand'
import type {
  QrCodeSettings,
  QrContentType,
  QrEmailContent,
  QrErrorCorrectionLevel,
  QrExportFormat,
  QrEyeShape,
  QrGeoContent,
  QrMeCardContent,
  QrPhoneContent,
  QrPreset,
  QrStylingOptions,
  QrToolkitOptions,
  QrVCardContent,
  QrVEventContent,
  QrWifiContent,
} from '../../../../shared/tools/qrcode/types'
import { DEFAULT_QR_OPTIONS } from './engine/qr-engine'
import { encodeQrData, parseQrPayload } from '../../../../shared/tools/qrcode/payload'
import {
  QR_EXPORT_SIZE_MAX,
  QR_EXPORT_SIZE_MIN,
} from '../../../../shared/tools/qrcode/schemas'

export type BeautifyTab =
  | 'template'
  | 'shape'
  | 'logo'
  | 'frame'
  | 'text'
  | 'color'
  | 'ai'

// The export size the slider offers and the workbench accepts; server defaults are clamped into it.
export const EXPORT_SIZE_MIN = QR_EXPORT_SIZE_MIN
export const EXPORT_SIZE_MAX = QR_EXPORT_SIZE_MAX
export const EXPORT_SIZE_STEP = 100
export const EXPORT_SIZE_DEFAULT = 1000

export const QR_ECC_LEVELS: QrErrorCorrectionLevel[] = ['L', 'M', 'Q', 'H']
export interface QrCodeState {
  contentAccordionOpen: boolean
  beautifyAccordionOpen: boolean
  activeBeautifyTab: BeautifyTab

  contentType: QrContentType
  textContent: string
  urlContent: string
  wifiContent: QrWifiContent
  vcardContent: QrVCardContent
  emailContent: QrEmailContent
  phoneContent: QrPhoneContent
  geoContent: QrGeoContent
  veventContent: QrVEventContent
  mecardContent: QrMeCardContent

  options: QrStylingOptions
  currentEyeShape: QrEyeShape

  exportSize: number
  exportFormat: QrExportFormat
  autoSaveHistory: boolean
  defaultsApplied: boolean

  infoModalOpen: boolean
  fullscreenModalOpen: boolean

  toggleContentAccordion: () => void
  setContentAccordionOpen: (open: boolean) => void
  toggleBeautifyAccordion: () => void
  setBeautifyAccordionOpen: (open: boolean) => void
  setActiveBeautifyTab: (tab: BeautifyTab) => void

  setContentType: (type: QrContentType) => void
  setTextContent: (text: string) => void
  setUrlContent: (url: string) => void
  setWifiContent: (wifi: Partial<QrWifiContent>) => void
  setVcardContent: (vcard: Partial<QrVCardContent>) => void
  setEmailContent: (email: Partial<QrEmailContent>) => void
  setPhoneContent: (phone: Partial<QrPhoneContent>) => void
  setGeoContent: (geo: Partial<QrGeoContent>) => void
  setVeventContent: (vevent: Partial<QrVEventContent>) => void
  setMecardContent: (mecard: Partial<QrMeCardContent>) => void
  restoreContent: (record: { contentType: QrContentType; contentRaw: string }) => void
  clearContent: () => void

  setOptions: (options: Partial<QrStylingOptions>) => void
  setToolkitOptions: (toolkit: Partial<QrToolkitOptions>) => void
  setEyeShape: (shape: QrEyeShape) => void
  applyPreset: (preset: QrPreset) => void
  resetOptions: () => void

  setExportSize: (size: number) => void
  setExportFormat: (format: QrExportFormat) => void
  applyServerDefaults: (settings: QrCodeSettings) => void
  applyServerSettings: (settings: QrCodeSettings) => void

  setInfoModalOpen: (open: boolean) => void
  setFullscreenModalOpen: (open: boolean) => void
}

export const useQrCodeStore = create<QrCodeState>((set, get) => ({
  contentAccordionOpen: true,
  beautifyAccordionOpen: true,
  activeBeautifyTab: 'template',

  contentType: 'url',
  textContent: '',
  urlContent: 'https://github.com',
  wifiContent: {
    ssid: '',
    password: '',
    encryption: 'WPA',
    hidden: false,
  },
  vcardContent: {
    firstName: '',
    lastName: '',
    phone: '',
    mobile: '',
    email: '',
    organization: '',
    title: '',
    url: '',
    address: '',
  },
  emailContent: {
    to: '',
    subject: '',
    body: '',
  },
  phoneContent: {
    phone: '',
    message: '',
  },
  geoContent: {
    latitude: '',
    longitude: '',
    label: '',
  },
  veventContent: {
    title: '',
    location: '',
    start: '',
    end: '',
    description: '',
  },
  mecardContent: {
    name: '',
    phone: '',
    email: '',
    url: '',
    company: '',
    address: '',
  },

  options: { ...DEFAULT_QR_OPTIONS },
  currentEyeShape: 'square',

  exportSize: EXPORT_SIZE_DEFAULT,
  exportFormat: 'png',
  autoSaveHistory: true,
  defaultsApplied: false,

  infoModalOpen: false,
  fullscreenModalOpen: false,

  toggleContentAccordion: () => set((s) => ({ contentAccordionOpen: !s.contentAccordionOpen })),
  setContentAccordionOpen: (open) => set({ contentAccordionOpen: open }),
  toggleBeautifyAccordion: () => set((s) => ({ beautifyAccordionOpen: !s.beautifyAccordionOpen })),
  setBeautifyAccordionOpen: (open) => set({ beautifyAccordionOpen: open }),
  setActiveBeautifyTab: (tab) => set({ activeBeautifyTab: tab }),

  setContentType: (type) => set({ contentType: type }),
  setTextContent: (text) => set({ textContent: text }),
  setUrlContent: (url) => set({ urlContent: url }),
  setWifiContent: (wifi) => set((s) => ({ wifiContent: { ...s.wifiContent, ...wifi } })),
  setVcardContent: (vcard) => set((s) => ({ vcardContent: { ...s.vcardContent, ...vcard } })),
  setEmailContent: (email) => set((s) => ({ emailContent: { ...s.emailContent, ...email } })),
  setPhoneContent: (phone) => set((s) => ({ phoneContent: { ...s.phoneContent, ...phone } })),
  setGeoContent: (geo) => set((s) => ({ geoContent: { ...s.geoContent, ...geo } })),
  setVeventContent: (vevent) => set((s) => ({ veventContent: { ...s.veventContent, ...vevent } })),
  setMecardContent: (mecard) => set((s) => ({ mecardContent: { ...s.mecardContent, ...mecard } })),
  restoreContent: (record) => {
    const parsed = parseQrPayload(record.contentType, record.contentRaw)
    set({
      contentType: parsed.contentType,
      ...(parsed.state.textContent !== undefined ? { textContent: parsed.state.textContent } : {}),
      ...(parsed.state.urlContent !== undefined ? { urlContent: parsed.state.urlContent } : {}),
      ...(parsed.state.wifiContent ? { wifiContent: parsed.state.wifiContent } : {}),
      ...(parsed.state.vcardContent ? { vcardContent: parsed.state.vcardContent } : {}),
      ...(parsed.state.emailContent ? { emailContent: parsed.state.emailContent } : {}),
      ...(parsed.state.phoneContent ? { phoneContent: parsed.state.phoneContent } : {}),
      ...(parsed.state.geoContent ? { geoContent: parsed.state.geoContent } : {}),
      ...(parsed.state.veventContent ? { veventContent: parsed.state.veventContent } : {}),
      ...(parsed.state.mecardContent ? { mecardContent: parsed.state.mecardContent } : {}),
    })
  },
  clearContent: () =>
    set({
      textContent: '',
      urlContent: '',
      wifiContent: { ssid: '', password: '', encryption: 'WPA', hidden: false },
      vcardContent: { firstName: '', lastName: '', phone: '', mobile: '', email: '', organization: '', title: '', url: '', address: '' },
      emailContent: { to: '', subject: '', body: '' },
      phoneContent: { phone: '', message: '' },
      geoContent: { latitude: '', longitude: '', label: '' },
      veventContent: { title: '', location: '', start: '', end: '', description: '' },
      mecardContent: { name: '', phone: '', email: '', url: '', company: '', address: '' },
    }),

  setOptions: (newOpts) =>
    set((s) => ({
      options: {
        ...s.options,
        ...newOpts,
        dotsOptions: { ...s.options.dotsOptions, ...newOpts.dotsOptions },
        cornersSquareOptions: { ...s.options.cornersSquareOptions, ...newOpts.cornersSquareOptions },
        cornersDotOptions: { ...s.options.cornersDotOptions, ...newOpts.cornersDotOptions },
        backgroundOptions: { ...s.options.backgroundOptions, ...newOpts.backgroundOptions },
        frameOptions: { ...s.options.frameOptions, ...newOpts.frameOptions },
        textOptions: { ...s.options.textOptions, ...newOpts.textOptions },
        logoOptions: { ...s.options.logoOptions, ...newOpts.logoOptions },
        toolkitOptions: { ...s.options.toolkitOptions, ...newOpts.toolkitOptions },
      },
    })),

  setToolkitOptions: (toolkit) =>
    set((s) => ({
      options: {
        ...s.options,
        toolkitOptions: {
          ...s.options.toolkitOptions,
          ...toolkit,
        },
      },
    })),

  setEyeShape: (shape) => set({ currentEyeShape: shape }),

  applyPreset: (preset) =>
    set((s) => ({
      options: {
        ...s.options,
        ...preset.options,
        dotsOptions: { ...s.options.dotsOptions, ...preset.options.dotsOptions },
        cornersSquareOptions: { ...s.options.cornersSquareOptions, ...preset.options.cornersSquareOptions },
        cornersDotOptions: { ...s.options.cornersDotOptions, ...preset.options.cornersDotOptions },
        backgroundOptions: { ...s.options.backgroundOptions, ...preset.options.backgroundOptions },
        frameOptions: { ...s.options.frameOptions, ...preset.options.frameOptions },
      },
      currentEyeShape: preset.options.cornersSquareOptions?.type === 'dot' ? 'circle' : 'square',
    })),

  resetOptions: () => set({ options: { ...DEFAULT_QR_OPTIONS }, currentEyeShape: 'square' }),

  setExportSize: (size) =>
    set({ exportSize: Math.min(EXPORT_SIZE_MAX, Math.max(EXPORT_SIZE_MIN, Math.round(size))) }),
  setExportFormat: (format) => set({ exportFormat: format }),

  applyServerDefaults: (settings) => {
    // Starting values land once per session: re-applying them on every visit to the tools tab would
    // overwrite styling the reader already changed in this workbench.
    if (get().defaultsApplied) return
    get().applyServerSettings(settings)
  },

  applyServerSettings: (settings) => {
    const size = Math.min(EXPORT_SIZE_MAX, Math.max(EXPORT_SIZE_MIN, Math.round(settings.defaultSize)))
    const eccKnown = QR_ECC_LEVELS.includes(settings.defaultErrorCorrection)
    set((s) => ({
      defaultsApplied: true,
      exportSize: size,
      exportFormat: settings.defaultFormat,
      autoSaveHistory: settings.autoSaveHistory !== false,
      options: eccKnown ? { ...s.options, errorCorrectionLevel: settings.defaultErrorCorrection } : s.options,
    }))
  },

  setInfoModalOpen: (open) => set({ infoModalOpen: open }),
  setFullscreenModalOpen: (open) => set({ fullscreenModalOpen: open }),
}))

/**
 * The encoded payload as a render-time value. A component that read it through a store getter during
 * render stayed stale: the getter is a stable function reference, so editing the content never
 * re-rendered the panel and it kept drawing — and exporting — the previous payload.
 */
export function useQrPayload(): string {
  const contentType = useQrCodeStore((s) => s.contentType)
  const textContent = useQrCodeStore((s) => s.textContent)
  const urlContent = useQrCodeStore((s) => s.urlContent)
  const wifiContent = useQrCodeStore((s) => s.wifiContent)
  const vcardContent = useQrCodeStore((s) => s.vcardContent)
  const emailContent = useQrCodeStore((s) => s.emailContent)
  const phoneContent = useQrCodeStore((s) => s.phoneContent)
  const geoContent = useQrCodeStore((s) => s.geoContent)
  const veventContent = useQrCodeStore((s) => s.veventContent)
  const mecardContent = useQrCodeStore((s) => s.mecardContent)
  return useMemo(
    () =>
      encodeQrData(contentType, {
        textContent,
        urlContent,
        wifiContent,
        vcardContent,
        emailContent,
        phoneContent,
        geoContent,
        veventContent,
        mecardContent,
      }),
    [
      contentType,
      textContent,
      urlContent,
      wifiContent,
      vcardContent,
      emailContent,
      phoneContent,
      geoContent,
      veventContent,
      mecardContent,
    ],
  )
}
