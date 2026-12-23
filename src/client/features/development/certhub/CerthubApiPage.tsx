/** Public API reference: every open endpoint, auth headers, snippets, errors, limits, and OpenAPI export. */
import { useState } from 'react'
import { Download } from 'lucide-react'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { Badge, Button, SectionLabel } from '../../../components/primitives'
import { CopyButton } from '../../../components/copy-button'
import { Panel } from './CerthubShared'
import { BASE } from './certhub-app-support'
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