import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '../../../../components/primitives'
import { t } from '../../../../lib/i18n'
import { insertSanitizedHtml } from '../../../../lib/sanitized-dom'
import { renderRequestDescription } from '../lib/description-markdown'
import { ScriptField } from './ScriptField'

/** The description tab: a Markdown editor and the preview it promises. */
export function DescriptionPanel({
  value,
  onChange,
}: {
  value: string
  onChange: (value: string) => void
}) {
  const [preview, setPreview] = useState(false)
  const previewRef = useRef<HTMLDivElement | null>(null)
  const html = useMemo(() => renderRequestDescription(value), [value])

  useEffect(() => {
    const node = previewRef.current
    if (!node || !preview) return
    insertSanitizedHtml(node, html)
  }, [html, preview])

  return (
    <div className="space-y-1">
      <div role="group" aria-label={t('development.apitester.desc')} className="flex items-center gap-0.5">
        <Button
          size="sm"
          variant={preview ? 'ghost' : 'secondary'}
          aria-pressed={!preview}
          className="px-2 text-[length:var(--text-11)]"
          onClick={() => setPreview(false)}
        >
          {t('common.edit')}
        </Button>
        <Button
          size="sm"
          variant={preview ? 'secondary' : 'ghost'}
          aria-pressed={preview}
          className="px-2 text-[length:var(--text-11)]"
          onClick={() => setPreview(true)}
        >
          {t('development.apitester.preview')}
        </Button>
      </div>
      {preview ? (
        value.trim() ? (
          <div
            ref={previewRef}
            data-slot="apitester-description-preview"
            className="ink-prose min-h-[220px] overflow-y-auto rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3 text-[length:var(--text-12)]"
          />
        ) : (
          <p className="py-4 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">
            {t('development.apitester.desc_preview_empty')}
          </p>
        )
      ) : (
        <ScriptField
          value={value}
          placeholder={t('development.apitester.desc_placeholder')}
          label={t('development.apitester.desc')}
          hint={t('development.apitester.desc_hint')}
          onChange={onChange}
        />
      )}
    </div>
  )
}
