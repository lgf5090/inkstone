/**
 * One side's text, as the reader can put it there.
 *
 * A drop target and a button, not a styled file input: the control a keyboard reaches is the button,
 * and the hidden `<input type=file>` behind it only carries the picker. The text area is the fallback
 * for the copy a reader has in the clipboard rather than in a file.
 */
import { useId, useRef, useState } from 'react'
import { FileText, Upload, X } from 'lucide-react'
import { Button, IconButton } from '../../../../components/primitives'
import { Tooltip } from '../../../../components/overlay'
import { Textarea } from '../../../../components/form'
import { cn } from '../../../../lib/cn'
import { t } from '../../../../lib/i18n'
import type { TextEncoding } from '@shared/tools/compare/encoding'
import type { CompareSide } from '../store'

const ENCODINGS: readonly { value: TextEncoding; label: string }[] = [
  { value: 'utf-8', label: 'UTF-8' },
  { value: 'utf-16le', label: 'UTF-16 LE' },
  { value: 'utf-16be', label: 'UTF-16 BE' },
  { value: 'gbk', label: 'GBK' },
]

export interface TextSideCardProps {
  side: CompareSide
  label: string
  placeholder: string
  onChange: (text: string) => void
  onFile: (file: File, encoding?: TextEncoding) => void
  onClear: () => void
  busy?: boolean
  error?: 'unknown-encoding' | 'binary' | 'too-large' | 'decode-failed' | null
  onPickEncoding?: (encoding: TextEncoding) => void
  progress?: string | null
}

export function TextSideCard({
  side,
  label,
  placeholder,
  onChange,
  onFile,
  onClear,
  busy,
  error,
  onPickEncoding,
  progress,
}: TextSideCardProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const dragDepth = useRef(0)
  const [over, setOver] = useState(false)
  const errorId = useId()

  const hasError = Boolean(error)
  const errorText = error === 'unknown-encoding'
    ? t('tools.compare.text.encoding_unknown')
    : error === 'binary'
      ? t('tools.compare.text.encoding_binary')
      : error === 'too-large'
        ? t('tools.compare.text.file_too_large')
        : error === 'decode-failed'
          ? t('tools.compare.text.decode_failed')
          : null

  return (
    <section
      aria-label={label}
      className="flex min-h-0 flex-col gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-2.5"
    >
      <header className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <FileText size={14} aria-hidden="true" className="shrink-0 text-[var(--text-tertiary)]" />
          <h3 className="truncate text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{label}</h3>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {side.encoding && (
            <span className="rounded-full border border-[var(--border-subtle)] px-1.5 py-0.5 font-mono text-[length:var(--text-10-5)] uppercase text-[var(--text-tertiary)]">
              {side.encoding}
            </span>
          )}
          {side.name && (
            <span className="max-w-[140px] truncate text-[length:var(--text-11)] text-[var(--text-quaternary)]" title={side.name}>
              {side.name}
            </span>
          )}
          <Tooltip label={t('tools.compare.text.clear')}>
            <IconButton size="sm" label={t('tools.compare.text.clear')} onClick={onClear} disabled={!side.text && !side.loaded}>
              <X size={13} />
            </IconButton>
          </Tooltip>
        </div>
      </header>

      <div
        onDragEnter={(event) => {
          event.preventDefault()
          dragDepth.current += 1
          setOver(true)
        }}
        onDragOver={(event) => {
          event.preventDefault()
        }}
        onDragLeave={(event) => {
          event.preventDefault()
          dragDepth.current = Math.max(0, dragDepth.current - 1)
          if (dragDepth.current === 0) setOver(false)
        }}
        onDrop={(event) => {
          event.preventDefault()
          dragDepth.current = 0
          setOver(false)
          const file = event.dataTransfer.files?.[0]
          if (file) onFile(file)
        }}
        className={cn(
          'flex min-h-0 flex-1 rounded-[var(--r-sm)] border transition-colors duration-[var(--dur-fast)]',
          over ? 'border-[var(--accent)]' : 'border-transparent',
        )}
      >
        <Textarea
          value={side.text}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          aria-label={label}
          aria-invalid={hasError}
          aria-describedby={hasError ? errorId : undefined}
          spellCheck={false}
          className="min-h-[160px] flex-1 resize-none font-mono text-[length:var(--text-12)]"
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button size="sm" variant="secondary" loading={busy} onClick={() => inputRef.current?.click()}>
          <span className="flex items-center gap-1"><Upload size={13} aria-hidden="true" />{t('tools.compare.text.import_file')}</span>
        </Button>
        {progress && <span className="font-mono text-[length:var(--text-11)] text-[var(--text-tertiary)]">{progress}</span>}
      </div>

      {errorText && (
        <div
          id={errorId}
          role="alert"
          className={cn(
            'flex flex-col gap-1.5 rounded-[var(--r-sm)] border p-2',
            error === 'binary'
              ? 'border-[var(--warning)]/40 bg-[var(--warning)]/10'
              : 'border-[var(--danger)]/40 bg-[var(--danger)]/10',
          )}
        >
          <p className={cn('text-[length:var(--text-11)]', error === 'binary' ? 'text-[var(--warning)]' : 'text-[var(--danger)]')}>
            {errorText}
          </p>
          {(error === 'unknown-encoding' || error === 'binary') && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[length:var(--text-11)] text-[var(--text-secondary)]">
                {error === 'binary' ? t('tools.compare.text.encoding_binary_choose') : t('tools.compare.text.encoding_choose')}
              </span>
              {ENCODINGS.map((encoding) => (
                <Button
                  key={encoding.value}
                  size="sm"
                  variant="ghost"
                  onClick={() => onPickEncoding?.(encoding.value)}
                >
                  {encoding.label}
                </Button>
              ))}
            </div>
          )}
        </div>
      )}

      <input
        ref={inputRef}
        type="file"
        className="hidden"
        aria-label={label}
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) onFile(file)
          event.target.value = ''
        }}
      />
    </section>
  )
}