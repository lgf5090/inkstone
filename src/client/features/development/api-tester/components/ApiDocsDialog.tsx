import { useMemo, useState } from 'react'
import { Code2, Download, FileText } from 'lucide-react'
import { Modal } from '../../../../components/overlay'
import { Button } from '../../../../components/primitives'
import { t } from '../../../../lib/i18n'
import { downloadBlob, downloadJson } from '../lib/download'
import { collectApiDocOperations, generateApiHtml, generateApiMarkdown, generateOpenApi } from '../lib/api-docs'
import { useApiTesterStore } from '../store'

type DocsFormat = 'preview' | 'markdown' | 'openapi'

export function ApiDocsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const state = useApiTesterStore((s) => s.state)
  const workspaces = useApiTesterStore((s) => s.workspaces)
  const activeWorkspaceId = useApiTesterStore((s) => s.activeWorkspaceId)
  const [format, setFormat] = useState<DocsFormat>('preview')
  const title = workspaces.find((workspace) => workspace.id === activeWorkspaceId)?.name
    ? `${workspaces.find((workspace) => workspace.id === activeWorkspaceId)?.name} API`
    : t('development.apitester.docs_title')
  const operations = useMemo(() => collectApiDocOperations(state), [state])
  const markdown = useMemo(() => generateApiMarkdown(state, title), [state, title])
  const openapi = useMemo(() => generateOpenApi(state, title), [state, title])
  const openapiText = useMemo(() => JSON.stringify(openapi, null, 2), [openapi])

  const safeName = title.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'api-docs'

  const exportHtml = () => {
    downloadBlob(`${safeName}.html`, new Blob([generateApiHtml(state, title)], { type: 'text/html' }))
  }
  const exportMarkdown = () => {
    downloadBlob(`${safeName}.md`, new Blob([markdown], { type: 'text/markdown' }))
  }
  const exportOpenApi = () => {
    downloadJson(`${safeName}-openapi.json`, openapi)
  }

  return (
    <Modal open={open} onClose={onClose} title={t('development.apitester.docs_title')} description={t('development.apitester.docs_desc')} width={900}>
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] pb-2">
          {([
            ['preview', t('development.apitester.docs_preview'), FileText],
            ['markdown', t('development.apitester.docs_markdown'), Code2],
            ['openapi', t('development.apitester.docs_openapi'), Code2],
          ] as const).map(([id, label, Icon]) => (
            <Button key={id} size="sm" variant={format === id ? 'secondary' : 'ghost'} className="gap-1" onClick={() => setFormat(id)} aria-pressed={format === id}>
              <Icon size={12} /> {label}
            </Button>
          ))}
          <div className="flex-1" />
          <Button size="sm" variant="secondary" className="gap-1" onClick={exportMarkdown}>
            <Download size={12} /> {t('development.apitester.docs_markdown')}
          </Button>
          <Button size="sm" variant="secondary" className="gap-1" onClick={exportHtml}>
            <Download size={12} /> {t('development.apitester.docs_html')}
          </Button>
          <Button size="sm" variant="secondary" className="gap-1" onClick={exportOpenApi}>
            <Download size={12} /> {t('development.apitester.docs_openapi')}
          </Button>
        </div>

        {format === 'preview' && (
          <div className="max-h-[60vh] space-y-4 overflow-y-auto overscroll-contain pr-1">
            <div>
              <h2 className="text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">{title}</h2>
              <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                {t('development.apitester.docs_count', { count: operations.length })}
              </p>
            </div>
            {operations.length === 0 && (
              <p className="py-8 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                {t('development.apitester.docs_empty')}
              </p>
            )}
            {operations.map((operation) => (
              <article key={operation.id} className="space-y-1.5 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-[var(--r-xs)] bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[length:var(--text-10-5)] font-semibold text-[var(--accent)]">
                    {operation.method}
                  </span>
                  <h3 className="text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">{operation.name}</h3>
                  {operation.folderPath.length > 0 && (
                    <span className="text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">
                      {operation.folderPath.join(' / ')}
                    </span>
                  )}
                </div>
                {operation.description && (
                  <p className="text-[length:var(--text-12)] text-[var(--text-secondary)]">{operation.description}</p>
                )}
                <pre className="overflow-x-auto rounded-[var(--r-sm)] bg-[var(--bg-inset)] px-2 py-1.5 font-mono text-[length:var(--text-11)] text-[var(--text-secondary)]">
                  {operation.url}
                </pre>
                {operation.authType !== 'none' && operation.authType !== 'inherit' && (
                  <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                    {t('development.apitester.docs_auth')}: {operation.authType}
                  </p>
                )}
                {operation.params.length > 0 && (
                  <div>
                    <p className="text-[length:var(--text-10-5)] font-medium text-[var(--text-tertiary)]">
                      {t('development.apitester.docs_params')}
                    </p>
                    <ul className="mt-0.5 space-y-0.5">
                      {operation.params.map((param) => (
                        <li key={param.id} className="font-mono text-[length:var(--text-11)] text-[var(--text-secondary)]">
                          {param.key} = {param.value}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {operation.bodyType !== 'none' && operation.body.trim() && (
                  <pre className="max-h-52 overflow-auto rounded-[var(--r-sm)] bg-[var(--bg-inset)] p-2 font-mono text-[length:var(--text-11)] text-[var(--text-secondary)]">
                    {operation.body}
                  </pre>
                )}
                {operation.lastStatus && (
                  <p className="text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">
                    {t('development.apitester.docs_last_status')}: {operation.lastStatus}
                  </p>
                )}
              </article>
            ))}
          </div>
        )}
        {format === 'markdown' && (
          <pre className="max-h-[60vh] overflow-auto rounded-[var(--r-sm)] bg-[var(--bg-inset)] p-3 font-mono text-[length:var(--text-11)] whitespace-pre-wrap text-[var(--text-secondary)]">
            {markdown}
          </pre>
        )}
        {format === 'openapi' && (
          <pre className="max-h-[60vh] overflow-auto rounded-[var(--r-sm)] bg-[var(--bg-inset)] p-3 font-mono text-[length:var(--text-11)] text-[var(--text-secondary)]">
            {openapiText}
          </pre>
        )}
      </div>
    </Modal>
  )
}