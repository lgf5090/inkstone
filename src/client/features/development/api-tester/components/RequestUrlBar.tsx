import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Loader2, Play } from 'lucide-react'
import { TIMEOUT_OPTIONS } from '@shared/development/api-tester/limits'
import { HTTP_METHODS, type HttpMethod, type HttpRequestConfig } from '@shared/development/api-tester/types'
import { Select } from '../../../../components/form'
import { Menu, type MenuItem } from '../../../../components/overlay'
import { Button } from '../../../../components/primitives'
import { cn } from '../../../../lib/cn'
import { t } from '../../../../lib/i18n'
import { isImeComposing } from '../../../../lib/ime'
import { onRequestUrlFocus } from '../lib/url-focus'
import { VariableAutocomplete, type AutocompleteVariable } from './VariableAutocomplete'

const METHOD_TONE: Record<HttpMethod, string> = {
  GET: 'text-[var(--success)]',
  POST: 'text-[var(--warning)]',
  PUT: 'text-[var(--accent)]',
  PATCH: 'text-[var(--chart-5)]',
  DELETE: 'text-[var(--danger)]',
  HEAD: 'text-[var(--text-tertiary)]',
  OPTIONS: 'text-[var(--text-tertiary)]',
}

/** Method, URL, timeout and the send button: the row a request is actually fired from. */
export function RequestUrlBar({
  request,
  variables,
  isGraphql,
  loading,
  onCancel,
  onSend,
  onRequestChange,
  onUrlChange,
  onPaste,
}: {
  request: HttpRequestConfig
  variables: readonly AutocompleteVariable[]
  isGraphql: boolean
  loading: boolean
  onCancel?: () => void
  onSend: () => void
  onRequestChange: (patch: Partial<HttpRequestConfig>) => void
  onUrlChange: (url: string) => void
  onPaste: (event: React.ClipboardEvent) => void
}) {
  const methodTriggerRef = useRef<HTMLButtonElement | null>(null)
  const barRef = useRef<HTMLDivElement | null>(null)
  const [methodOpen, setMethodOpen] = useState(false)

  useEffect(
    () =>
      onRequestUrlFocus(() => {
        const field = barRef.current?.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea')
        field?.focus()
        field?.select()
      }),
    [],
  )

  const handleUrlKeyDown = (event: React.KeyboardEvent) => {
    // The module-level Cmd/Ctrl+Enter handler owns the modified key, so this answers the bare key only.
    if (event.metaKey || event.ctrlKey) return
    if (event.key !== 'Enter' || loading || !request.url || isImeComposing(event)) return
    event.preventDefault()
    onSend()
  }

  const methodItems: MenuItem[] = HTTP_METHODS.map((method) => ({
    id: method,
    label: method,
    checked: method === request.method,
    icon: <span aria-hidden="true" className={cn('size-1.5 rounded-full bg-current', METHOD_TONE[method])} />,
    onSelect: () => onRequestChange({ method }),
  }))

  return (
    <div ref={barRef} className="flex shrink-0 items-center gap-1.5 border-b border-[var(--border-subtle)] px-3 py-2">
      {!isGraphql && (
        <div className="relative shrink-0">
          <button
            ref={methodTriggerRef}
            type="button"
            aria-haspopup="menu"
            aria-expanded={methodOpen}
            aria-label={`${t('development.apitester.request')} ${request.method}`}
            onClick={() => setMethodOpen((open) => !open)}
            className="inline-flex h-11 items-center gap-1 rounded-[var(--r-sm)] border border-[var(--border-default)] bg-[var(--bg-inset)] px-2 hover:border-[var(--border-strong)] md:h-8"
          >
            <span className={cn('font-mono text-[length:var(--text-12)] font-semibold', METHOD_TONE[request.method])}>
              {request.method}
            </span>
            <ChevronDown size={12} aria-hidden="true" className="text-[var(--text-quaternary)]" />
          </button>
          <Menu
            anchor={methodTriggerRef}
            open={methodOpen}
            onClose={() => setMethodOpen(false)}
            items={methodItems}
            width={160}
            label={t('development.apitester.request')}
          />
        </div>
      )}
      <VariableAutocomplete
        value={request.url}
        variables={variables}
        placeholder={t(isGraphql ? 'development.apitester.graphql_url_placeholder' : 'development.apitester.url_placeholder')}
        ariaLabel={t(isGraphql ? 'development.apitester.query' : 'development.apitester.request')}
        wrapperClassName="min-w-0 flex-1"
        density="sm"
        className="font-mono text-[length:var(--text-12)]"
        onValueChange={onUrlChange}
        onPaste={onPaste}
        onKeyDown={handleUrlKeyDown}
      />
      <Select
        aria-label={t('development.apitester.toolbar.timeout')}
        value={request.timeoutMs ? String(request.timeoutMs) : ''}
        onChange={(event) => onRequestChange({ timeoutMs: event.target.value ? Number(event.target.value) : undefined })}
        density="sm"
        wrapperClassName="w-20 shrink-0 md:w-24"
        className="text-[length:var(--text-10-5)]"
      >
        <option value="">{t('development.apitester.timeout_default')}</option>
        {TIMEOUT_OPTIONS.map((ms) => (
          <option key={ms} value={ms}>{t('development.apitester.timeout_seconds', { sec: ms / 1000 })}</option>
        ))}
      </Select>
      <button
        type="button"
        aria-pressed={request.stream === true}
        aria-label={t('development.apitester.stream_toggle')}
        title={t('development.apitester.stream_hint')}
        onClick={() => onRequestChange({ stream: request.stream === true ? undefined : true })}
        className={cn(
          'inline-flex h-11 shrink-0 items-center rounded-[var(--r-sm)] border px-2 font-mono text-[length:var(--text-10-5)] md:h-8',
          request.stream === true
            ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
            : 'border-[var(--border-default)] bg-[var(--bg-inset)] text-[var(--text-tertiary)] hover:border-[var(--border-strong)]',
        )}
      >
        {t('development.apitester.stream_badge')}
      </button>
      {loading ? (
        <Button
          variant="danger"
          size="sm"
          className="shrink-0"
          disabled={!onCancel}
          icon={<Loader2 size={13} className="animate-spin" />}
          onClick={onCancel}
        >
          {t('development.apitester.cancel')}
        </Button>
      ) : (
        <Button
          variant="primary"
          size="sm"
          className="shrink-0"
          disabled={!request.url}
          icon={<Play size={13} />}
          onClick={onSend}
        >
          {t(isGraphql ? 'development.apitester.query' : 'development.apitester.send')}
        </Button>
      )}
    </div>
  )
}
