/** Shared error, warning and color controls for calendar administration dialogs. */
import { type ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'
import { t } from '../../lib/i18n'
import { useUi } from '../../store/ui'
import { ColorWellField } from '../../components/color-field'
import { CALENDAR_COLOR_LABEL_KEYS, CALENDAR_COLOR_PRESETS } from './model'

export interface DialogBaseProps {
  open: boolean
  onClose: () => void
  onSaved: () => void | Promise<void>
}

export function errorMessage(
  error: unknown,
  fallbackKey: 'calendar.calendar.action_failed' | 'calendar.import.failed' | 'calendar.subscription.failed' | 'calendar.group.failed' | 'calendar.share.failed' | 'calendar.share.load_failed',
): string {
  if (error instanceof Error && error.message) return error.message
  return t(fallbackKey)
}

export function DialogError({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="mt-2 flex items-start gap-1.5 text-[length:var(--text-12)] leading-relaxed text-[var(--danger)]">
      <AlertTriangle size={13} className="mt-[var(--sp-0-5)] shrink-0" aria-hidden="true" />
      <span>{children}</span>
    </p>
  )
}

export interface CalendarWarning {
  code: string
  message: string
  line?: number
  uid?: string
}

export function WarningList({ warnings }: { warnings: readonly CalendarWarning[] }) {
  if (warnings.length === 0) return null
  return (
    <section aria-label={t('calendar.import.warning_title', { count: warnings.length })} className="mt-3 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-2">
      <h3 className="text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">
        {t('calendar.import.warning_title', { count: warnings.length })}
      </h3>
      <ul className="mt-1 max-h-40 space-y-1 overflow-y-auto text-[length:var(--text-11)] leading-relaxed text-[var(--text-secondary)]">
        {warnings.map((warning, index) => (
          <li key={`${warning.code}-${warning.line ?? index}-${warning.uid ?? ''}`}>
            {warning.line
              ? t('calendar.import.warning_line', { line: warning.line, message: warning.message })
              : warning.message}
          </li>
        ))}
      </ul>
    </section>
  )
}

/** The write already succeeded; a refresh failure must not present the write as failed or invite a retry. */
export async function closeAfterRefresh(onSaved: () => void | Promise<void>, onClose: () => void): Promise<void> {
  try {
    await onSaved()
  } catch (error) {
    useUi.getState().toast({
      title: t('calendar.error.refresh'),
      description: error instanceof Error && error.message ? error.message : undefined,
      tone: 'danger',
    })
  }
  onClose()
}

export function colorLabel(color: string): string {
  const index = CALENDAR_COLOR_PRESETS.findIndex(preset => preset === color)
  return t(index < 0 ? 'calendar.calendar.custom_color' : CALENDAR_COLOR_LABEL_KEYS[index]!)
}

export function ColorPresets({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  return (
    <div role="group" aria-label={t('calendar.calendar.color')} className="flex flex-wrap items-center gap-1.5">
      {CALENDAR_COLOR_PRESETS.map((color) => (
        <button
          key={color}
          type="button"
          aria-label={colorLabel(color)}
          aria-pressed={value.toLowerCase() === color}
          onClick={() => onChange(color)}
          className="relative size-6 rounded-full border border-[var(--border-subtle)] transition-transform hover:scale-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
          style={{ backgroundColor: color }}
        >
          {value.toLowerCase() === color && <span className="absolute inset-1 rounded-full ring-2 ring-[var(--bg-base)]" aria-hidden="true" />}
        </button>
      ))}
      <ColorWellField value={value} label={t('calendar.calendar.custom_color')} onChange={onChange} />
    </div>
  )
}
