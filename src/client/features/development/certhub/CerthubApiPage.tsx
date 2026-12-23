import { useEffect, useState } from 'react'
import { Download, Play } from 'lucide-react'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { Badge, Button, SectionLabel } from '../../../components/primitives'
import { CopyButton } from '../../../components/copy-button'
import { Input, Textarea } from '../../../components/form'
import { SelectMenu } from '../../../components/select-menu'
import { Panel, formatDate } from './CerthubShared'
import { BASE, api } from './certhub-app-support'
import type { CerthubApiLogView, CerthubTokenView } from '../../../../shared/development/certhub/types'
import {
  CERTHUB_API_ENDPOINTS,
  CERTHUB_API_ERROR_CODES,
  CERTHUB_API_RATE_LIMITS,
  buildCerthubOpenApi,
  curlSnippet,
  fetchSnippet,
  type CerthubApiEndpointDoc,
} from './certhub-api-docs'

export function ApiPage() {
  const [open, setOpen] = useState<string | null>('orders_create')
  const [tryEndpointId, setTryEndpointId] = useState(CERTHUB_API_ENDPOINTS[0]!.id)
  const [tryToken, setTryToken] = useState('')
  const [tryOrderId, setTryOrderId] = useState('')
  const [tryQuery, setTryQuery] = useState('')
  const [tryBody, setTryBody] = useState(CERTHUB_API_ENDPOINTS[0]!.body ?? '')
  const [tryBusy, setTryBusy] = useState(false)
  const [tryResult, setTryResult] = useState<{ status: number; durationMs: number; body: string } | null>(null)
  const [logs, setLogs] = useState<CerthubApiLogView[]>([])
  const [tokens, setTokens] = useState<CerthubTokenView[]>([])
  const [logTokenFilter, setLogTokenFilter] = useState('')
  const [logsLoading, setLogsLoading] = useState(true)
  const [logsNonce, setLogsNonce] = useState(0)
  const tryEndpoint = CERTHUB_API_ENDPOINTS.find((endpoint) => endpoint.id === tryEndpointId) ?? CERTHUB_API_ENDPOINTS[0]!
  useEffect(() => {
    let cancelled = false
    api<{ items: CerthubTokenView[] }>('/tokens')
      .then((result) => { if (!cancelled) setTokens(result.items) })
      .catch((reason) => { console.warn('[certhub] token list failed to load:', reason instanceof Error ? reason.name : 'unknown') })
    return () => { cancelled = true }
  }, [])
  useEffect(() => {
    let cancelled = false
    setLogsLoading(true)
    const query = logTokenFilter ? `?tokenId=${encodeURIComponent(logTokenFilter)}` : ''
    api<{ items: CerthubApiLogView[] }>(`/api-logs${query}`)
      .then((result) => { if (!cancelled) setLogs(result.items) })
      .catch((reason) => {
        console.warn('[certhub] api logs failed to load:', reason instanceof Error ? reason.name : 'unknown')
        if (!cancelled) setLogs([])
      })
      .finally(() => { if (!cancelled) setLogsLoading(false) })
    return () => { cancelled = true }
  }, [logTokenFilter, logsNonce])
  const runTry = async () => {
    if (tryBusy) return
    if (!tryToken.trim()) {
      useUi.getState().toast({ title: t('development.certhub.api.tryit_token_required'), tone: 'danger' })
      return
    }
    if (tryEndpoint.path.includes(':id') && !tryOrderId.trim()) {
      useUi.getState().toast({ title: t('development.certhub.api.tryit_order_required'), tone: 'danger' })
      return
    }
    const path = tryEndpoint.path.replace(':id', encodeURIComponent(tryOrderId.trim()))
    const query = tryQuery.trim().replace(/^\?/, '')
    const headers: Record<string, string> = { Authorization: `Bearer ${tryToken.trim()}`, 'X-Client': '1' }
    const init: RequestInit = { method: tryEndpoint.method, headers }
    if (tryEndpoint.method === 'POST') {
      headers['Content-Type'] = 'application/json'
      init.body = tryBody.trim() || '{}'
    }
    const startedAt = performance.now()
    setTryBusy(true)
    setTryResult(null)
    try {
      const response = await fetch(`${BASE}${path}${query ? `?${query}` : ''}`, init)
      const text = await response.text()
      setTryResult({
        status: response.status,
        durationMs: Math.round(performance.now() - startedAt),
        body: text.length > 80000 ? `${text.slice(0, 80000)}…` : text,
      })
      setLogsNonce((value) => value + 1)
    } catch (reason) {
      console.warn('[certhub] api tryit failed:', reason instanceof Error ? reason.name : 'unknown')
      useUi.getState().toast({ title: t('development.certhub.api.tryit_failed'), tone: 'danger' })
    } finally {
      setTryBusy(false)
    }
  }
  const endpointOptions = CERTHUB_API_ENDPOINTS.map((endpoint) => ({
    value: endpoint.id,
    label: `${endpoint.method} ${endpoint.path}`,
  }))
  const tokenOptions = [
    { value: '', label: t('development.certhub.api.logs_all_tokens') },
    ...tokens.map((token) => ({ value: token.id, label: token.name })),
  ]
  const downloadOpenApi = () => {
    try {
      const json = JSON.stringify(buildCerthubOpenApi(), null, 2)
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = 'certhub-openapi.json'
      anchor.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 0)
      useUi.getState().toast({ title: t('development.certhub.api.downloaded'), tone: 'success' })
    } catch (reason) {
      console.warn('[certhub] OpenAPI export failed:', reason instanceof Error ? reason.name : 'unknown')
      useUi.getState().toast({ title: t('development.certhub.error.generic'), tone: 'danger' })
    }
  }
  const allSnippets = CERTHUB_API_ENDPOINTS.map((endpoint) => `# ${endpoint.method} ${endpoint.path}\n${curlSnippet(endpoint)}`).join('\n\n')
  return (
    <div className="grid gap-3">
      <Panel
        title={t('development.certhub.api.title')}
        subtitle={t('development.certhub.api.subtitle')}
        actions={<Button size="sm" icon={<Download size={14} />} onClick={downloadOpenApi}>{t('development.certhub.api.openapi_download')}</Button>}
      >
        <div className="space-y-2 text-[length:var(--text-12)]">
          <div className="rounded-[var(--r-md)] bg-[var(--bg-sunken)] p-3">
            <p className="font-medium">{t('development.certhub.api.base_url')}</p>
            <code className="mt-1 block break-all text-[length:var(--text-11-5)]">{`${BASE}/v1`}</code>
          </div>
          <div className="rounded-[var(--r-md)] bg-[var(--bg-sunken)] p-3">
            <p className="font-medium">{t('development.certhub.api.auth')}</p>
            <p className="mt-1 text-[var(--text-tertiary)]">{t('development.certhub.api.auth_hint')}</p>
            <p className="mt-1 text-[var(--text-tertiary)]">{t('development.certhub.api.reauth_hint')}</p>
            <pre className="mt-2 overflow-x-auto text-[length:var(--text-11-5)]">{'Authorization: Bearer crt_xxx\nX-Certhub-Token: crt_xxx'}</pre>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <CopyButton text={`${BASE}/v1`} label={t('development.certhub.api.copy_base')} />
            <CopyButton text={allSnippets} label={t('development.certhub.api.copy_all')} />
          </div>
        </div>
      </Panel>
      <Panel title={t('development.certhub.api.endpoints')}>
        <div className="space-y-2">
          {CERTHUB_API_ENDPOINTS.map((endpoint) => (
            <EndpointCard key={endpoint.id} endpoint={endpoint} open={open === endpoint.id} onToggle={() => setOpen(open === endpoint.id ? null : endpoint.id)} />
          ))}
        </div>
      </Panel>
      <Panel title={t('development.certhub.api.errors')}>
        <p className="mb-2 text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('development.certhub.api.error_format')}</p>
        <pre className="mb-3 overflow-x-auto rounded-[var(--r-md)] bg-[var(--bg-sunken)] p-2 text-[length:var(--text-11-5)]">{'{\n  "ok": false,\n  "error": { "code": "order_state_conflict", "message": "..." }\n}'}</pre>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[420px] text-left text-[length:var(--text-11-5)]">
            <thead className="text-[var(--text-quaternary)]"><tr><th className="px-2 py-1">{t('development.certhub.api.error_code')}</th><th className="px-2 py-1">{t('development.certhub.api.error_meaning')}</th></tr></thead>
            <tbody>
              {CERTHUB_API_ERROR_CODES.map((code) => (
                <tr key={code} className="border-t border-[var(--border-subtle)]">
                  <td className="px-2 py-1 font-mono">{code}</td>
                  <td className="px-2 py-1">{t(`development.certhub.api.error.${code}` as never)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
      <Panel title={t('development.certhub.api.limits')}>
        <ul className="space-y-1 text-[length:var(--text-12)]">
          {CERTHUB_API_RATE_LIMITS.map((limit) => (
            <li key={limit.key} className="flex flex-wrap justify-between gap-2 rounded-[var(--r-md)] bg-[var(--bg-sunken)] p-2">
              <span>{t(limit.key as never)}</span>
              <span className="text-[var(--text-tertiary)]">{limit.value}</span>
            </li>
          ))}
        </ul>
      </Panel>
      <Panel title={t('development.certhub.api.tryit')} subtitle={t('development.certhub.api.tryit_subtitle')}>
        <div className="grid gap-2 text-[length:var(--text-12)]">
          <SelectMenu
            label={t('development.certhub.api.endpoint')}
            value={tryEndpointId}
            options={endpointOptions}
            onChange={(value) => {
              setTryEndpointId(value)
              const next = CERTHUB_API_ENDPOINTS.find((endpoint) => endpoint.id === value)
              setTryBody(next?.body ?? '')
            }}
            size="sm"
            width={320}
          />
          <div className="grid gap-2 sm:grid-cols-2">
            <Input
              type="password"
              autoComplete="off"
              aria-label={t('development.certhub.api.tryit_token')}
              value={tryToken}
              onChange={(event) => setTryToken(event.target.value)}
              placeholder={t('development.certhub.api.tryit_token_placeholder')}
            />
            <Input
              aria-label={t('development.certhub.api.tryit_order_id')}
              value={tryOrderId}
              onChange={(event) => setTryOrderId(event.target.value)}
              placeholder={t('development.certhub.api.tryit_order_id')}
              disabled={!tryEndpoint.path.includes(':id')}
            />
          </div>
          <Input
            aria-label={t('development.certhub.api.tryit_query')}
            value={tryQuery}
            onChange={(event) => setTryQuery(event.target.value)}
            placeholder={t('development.certhub.api.tryit_query')}
          />
          {tryEndpoint.method === 'POST' ? (
            <Textarea
              aria-label={t('development.certhub.api.tryit_body')}
              value={tryBody}
              onChange={(event) => setTryBody(event.target.value)}
              rows={4}
              className="font-mono text-[length:var(--text-11-5)]"
            />
          ) : null}
          <div className="flex items-center gap-2">
            <Button size="sm" icon={<Play size={14} />} loading={tryBusy} onClick={() => { void runTry() }}>
              {t('development.certhub.api.tryit_send')}
            </Button>
          </div>
          {tryResult ? (
            <div className="rounded-[var(--r-md)] bg-[var(--bg-sunken)] p-2">
              <p className="font-medium">
                {t('development.certhub.api.tryit_result')}: {tryResult.status} · {t('development.certhub.api.duration_ms', { ms: tryResult.durationMs })}
              </p>
              <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-all text-[length:var(--text-11-5)]">{tryResult.body}</pre>
            </div>
          ) : null}
        </div>
      </Panel>
      <Panel
        title={t('development.certhub.api.logs')}
        subtitle={t('development.certhub.api.logs_subtitle')}
        actions={<Button size="sm" onClick={() => setLogsNonce((value) => value + 1)} loading={logsLoading}>{t('development.certhub.api.logs_refresh')}</Button>}
      >
        <div className="mb-2">
          <SelectMenu
            label={t('development.certhub.api.logs_token')}
            value={logTokenFilter}
            options={tokenOptions}
            onChange={setLogTokenFilter}
            size="sm"
            width={220}
          />
        </div>
        {logs.length === 0 && !logsLoading ? (
          <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('development.certhub.api.logs_empty')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[620px] text-left text-[length:var(--text-11-5)]">
              <thead className="text-[var(--text-quaternary)]">
                <tr>
                  <th className="px-2 py-1">{t('development.certhub.api.logs_time')}</th>
                  <th className="px-2 py-1">{t('development.certhub.api.logs_method')}</th>
                  <th className="px-2 py-1">{t('development.certhub.api.logs_path')}</th>
                  <th className="px-2 py-1">{t('development.certhub.api.logs_status')}</th>
                  <th className="px-2 py-1">{t('development.certhub.api.logs_duration')}</th>
                  <th className="px-2 py-1">{t('development.certhub.api.logs_error')}</th>
                </tr>
              </thead>
              <tbody>
                {logs.map((log) => (
                  <tr key={log.id} className="border-t border-[var(--border-subtle)]">
                    <td className="px-2 py-1 whitespace-nowrap">{formatDate(log.createdAt)}</td>
                    <td className="px-2 py-1 font-mono">{log.method}</td>
                    <td className="px-2 py-1 font-mono break-all">{log.path}</td>
                    <td className="px-2 py-1">{log.status}</td>
                    <td className="px-2 py-1">{t('development.certhub.api.duration_ms', { ms: log.durationMs })}</td>
                    <td className="px-2 py-1 font-mono">{log.errorCode ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  )
}

function EndpointCard({ endpoint, open, onToggle }: { endpoint: CerthubApiEndpointDoc; open: boolean; onToggle: () => void }) {
  const curl = curlSnippet(endpoint)
  const code = fetchSnippet(endpoint)
  return (
    <div className="rounded-[var(--r-lg)] border border-[var(--border-subtle)]">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full flex-wrap items-center gap-2 rounded-[var(--r-lg)] p-2 text-left"
      >
        <Badge tone={endpoint.method === 'POST' ? 'accent' : 'neutral'}>{endpoint.method}</Badge>
        <code className="min-w-0 flex-1 break-all text-[length:var(--text-12)]">{BASE}{endpoint.path}</code>
        {endpoint.scopes.map((scope) => <Badge key={scope} tone="warning">{scope}</Badge>)}
      </button>
      {open ? (
        <div className="space-y-2 border-t border-[var(--border-subtle)] p-3 text-[length:var(--text-12)]">
          <p>{t(endpoint.summaryKey as never)}</p>
          {endpoint.query ? <p><span className="text-[var(--text-quaternary)]">{t('development.certhub.api.query')}: </span><code className="break-all">{endpoint.query}</code></p> : null}
          <p className="text-[var(--text-quaternary)]">{t('development.certhub.api.response')}: {endpoint.successStatus}</p>
          {endpoint.body ? (
            <div>
              <SectionLabel>{t('development.certhub.api.request_body')}</SectionLabel>
              <pre className="mt-1 overflow-x-auto rounded-[var(--r-md)] bg-[var(--bg-sunken)] p-2 text-[length:var(--text-11-5)]">{endpoint.body}</pre>
            </div>
          ) : null}
          <div>
            <div className="flex items-center justify-between gap-2"><SectionLabel>{'curl'}</SectionLabel><CopyButton text={curl} label={t('common.copy')} /></div>
            <pre className="mt-1 overflow-x-auto rounded-[var(--r-md)] bg-[var(--bg-sunken)] p-2 text-[length:var(--text-11-5)]">{curl}</pre>
          </div>
          <div>
            <div className="flex items-center justify-between gap-2"><SectionLabel>{'fetch'}</SectionLabel><CopyButton text={code} label={t('common.copy')} /></div>
            <pre className="mt-1 overflow-x-auto rounded-[var(--r-md)] bg-[var(--bg-sunken)] p-2 text-[length:var(--text-11-5)]">{code}</pre>
          </div>
        </div>
      ) : null}
    </div>
  )
}