import {
  CalendarDays,
  Clipboard,
  Contact,
  Globe,
  Mail,
  MapPin,
  Minus,
  Phone,
  Plus,
  QrCode,
  RotateCcw,
  Type,
  UserRound,
  Wifi,
} from 'lucide-react'
import { useQrCodeStore } from '../store'
import { cn } from '../../../../lib/cn'
import { t } from '../../../../lib/i18n'
import { Button, IconButton } from '../../../../components/primitives'
import { useUi } from '../../../../store/ui'
import { Tabs } from '../../../../components/tabs'
import { Tooltip } from '../../../../components/overlay'
import { TextContentForm } from './TextContentForm'
import { UrlContentForm } from './UrlContentForm'
import { WifiContentForm } from './WifiContentForm'
import { VCardContentForm } from './VCardContentForm'
import { EmailContentForm } from './EmailContentForm'
import { PhoneContentForm } from './PhoneContentForm'
import { GeoContentForm } from './GeoContentForm'
import { VEventContentForm } from './VEventContentForm'
import { MeCardContentForm } from './MeCardContentForm'
import { detectQrContentType } from '../../../../../shared/tools/qrcode/payload'
import { writeRecentContentType } from '../preferences'

const CONTENT_TABS = [
  { id: 'url', labelKey: 'tools.qrcode.content.tab_url', icon: Globe },
  { id: 'text', labelKey: 'tools.qrcode.content.tab_text', icon: Type },
  { id: 'wifi', labelKey: 'tools.qrcode.content.tab_wifi', icon: Wifi },
  { id: 'vcard', labelKey: 'tools.qrcode.content.tab_vcard', icon: Contact },
  { id: 'email', labelKey: 'tools.qrcode.content.tab_email', icon: Mail },
  { id: 'phone', labelKey: 'tools.qrcode.content.tab_phone', icon: Phone },
  { id: 'geo', labelKey: 'tools.qrcode.content.tab_geo', icon: MapPin },
  { id: 'vevent', labelKey: 'tools.qrcode.content.tab_vevent', icon: CalendarDays },
  { id: 'mecard', labelKey: 'tools.qrcode.content.tab_mecard', icon: UserRound },
] as const

export function QrContentEditor() {
  const isOpen = useQrCodeStore((s) => s.contentAccordionOpen)
  const toggleOpen = useQrCodeStore((s) => s.toggleContentAccordion)
  const contentType = useQrCodeStore((s) => s.contentType)
  const setContentType = useQrCodeStore((s) => s.setContentType)
  const clearContent = useQrCodeStore((s) => s.clearContent)
  const setTextContent = useQrCodeStore((s) => s.setTextContent)
  const setUrlContent = useQrCodeStore((s) => s.setUrlContent)
  const restoreContent = useQrCodeStore((s) => s.restoreContent)
  const textContent = useQrCodeStore((s) => s.textContent)
  const urlContent = useQrCodeStore((s) => s.urlContent)

  const rawEditable = contentType === 'text' ? textContent : contentType === 'url' ? urlContent : ''
  const detectedType = rawEditable.trim().length > 3 ? detectQrContentType(rawEditable) : contentType
  const showDetectHint =
    Boolean(rawEditable.trim()) && detectedType !== contentType && (detectedType !== 'text' || contentType === 'url')

  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText()
      if (text) {
        if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text.trim())) {
          setContentType('url')
          writeRecentContentType('url')
          setUrlContent(text.trim())
        } else {
          setContentType('text')
          writeRecentContentType('text')
          setTextContent(text)
        }
      }
    } catch (error) {
      // Clipboard permission denied or unsupported: tell the reader instead of failing silently.
      console.warn('[qrcode/content] clipboard paste failed', error)
      useUi.getState().toast({ title: t('tools.qrcode.content.paste_failed'), tone: 'danger' })
    }
  }

  return (
    <section
      aria-label={t('tools.qrcode.content.accordion_title')}
      className="flex flex-col rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] shadow-sm"
    >
      <Button
        variant="ghost"
        block
        aria-expanded={isOpen}
        onClick={toggleOpen}
        className={cn(
          'h-12 justify-between px-3.5 rounded-b-none',
          isOpen && 'border-b border-[var(--border-subtle)]'
        )}
      >
        <span className="flex items-center gap-2.5">
          <QrCode size={18} className="text-[var(--accent)]" />
          <span className="text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
            {t('tools.qrcode.content.accordion_title')}
          </span>
        </span>
        <span className="text-[var(--text-tertiary)]">
          {isOpen ? <Minus size={16} /> : <Plus size={16} />}
        </span>
      </Button>

      {isOpen && (
        <div className="flex flex-col gap-3.5 p-3.5">
          <div className="flex items-center justify-between gap-2">
            <Tabs
              className="min-w-0 flex-wrap"
              panelId="qr-content-panel"
              label={t('tools.qrcode.content.accordion_title')}
              value={contentType}
              onChange={(next) => {
                setContentType(next)
                writeRecentContentType(next)
              }}
              items={CONTENT_TABS.map((tab) => {
                const Icon = tab.icon
                return {
                  id: tab.id,
                  label: (
                    <>
                      <Icon size={13} />
                      <span>{t(tab.labelKey)}</span>
                    </>
                  ),
                }
              })}
            />

            <div className="flex items-center gap-1 shrink-0">
              <Tooltip label={t('tools.qrcode.content.paste_clipboard')}>
                <IconButton
                  size="sm"
                  label={t('tools.qrcode.content.paste_clipboard')}
                  onClick={handlePaste}
                >
                  <Clipboard size={14} />
                </IconButton>
              </Tooltip>
              <Tooltip label={t('tools.qrcode.content.clear_content')}>
                <IconButton
                  size="sm"
                  label={t('tools.qrcode.content.clear_content')}
                  onClick={clearContent}
                >
                  <RotateCcw size={14} />
                </IconButton>
              </Tooltip>
            </div>
          </div>

          <div
            id="qr-content-panel"
            role="tabpanel"
            aria-labelledby={`qr-content-panel-tab-${contentType}`}
            tabIndex={0}
            className="min-h-0"
          >
            {contentType === 'text' && <TextContentForm />}
            {contentType === 'url' && <UrlContentForm />}
            {contentType === 'wifi' && <WifiContentForm />}
            {contentType === 'vcard' && <VCardContentForm />}
            {contentType === 'email' && <EmailContentForm />}
            {contentType === 'phone' && <PhoneContentForm />}
            {contentType === 'geo' && <GeoContentForm />}
            {contentType === 'vevent' && <VEventContentForm />}
            {contentType === 'mecard' && <MeCardContentForm />}
          </div>

          {showDetectHint && (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2 text-[length:var(--text-12)] text-[var(--text-secondary)]"
            >
              <span>{t('tools.qrcode.content.auto_detect_hint')}</span>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  restoreContent({ contentType: detectedType, contentRaw: rawEditable })
                  writeRecentContentType(useQrCodeStore.getState().contentType)
                }}
              >
                {`${t('tools.qrcode.content.auto_detect_switch')} ${t(`tools.qrcode.content.tab_${detectedType}` as Parameters<typeof t>[0])}`}
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
