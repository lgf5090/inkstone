import { useEffect, useId, useState } from 'react'
import { Check, Plus, Trash2 } from 'lucide-react'
import { HTTP_METHODS, type MockMethod, type MockRoute, type MockWorkspace } from '@shared/development/api-tester/types'
import { Checkbox, Input, Select, Textarea } from '../../../../components/form'
import { Modal } from '../../../../components/overlay'
import { Button } from '../../../../components/primitives'
import { CopyButton } from '../../../../components/copy-button'
import { t } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { createMock, deleteMock, errorMessage, listMocks, mockUrl, updateMock } from '../api'
import { useApiTesterStore } from '../store'

interface Draft {
  id: string | null
  name: string
  method: MockMethod
  path: string
  status: string
  delayMs: string
  headersText: string
  body: string
  enabled: boolean
}

function emptyDraft(): Draft {
  return {
    id: null,
    name: '',
    method: 'GET',
    path: '/',
    status: '200',
    delayMs: '0',
    headersText: 'Content-Type: application/json\n',
    body: '{\n  "ok": true\n}',
    enabled: true,
  }
}

function draftFrom(route: MockRoute): Draft {
  return {
    id: route.id,
    name: route.name,
    method: route.method,
    path: route.path,
    status: String(route.status),
    delayMs: String(route.delayMs),
    headersText: route.headers.map((header) => `${header.key}: ${header.value}`).join('\n'),
    body: route.body,
    enabled: route.enabled,
  }
}

function parseHeaders(text: string): Array<{ key: string; value: string }> {
  const headers: Array<{ key: string; value: string }> = []
  for (const line of text.split('\n')) {
    const index = line.indexOf(':')
    if (index <= 0) continue
    const key = line.slice(0, index).trim()
    if (key) headers.push({ key, value: line.slice(index + 1).trim() })
  }
  return headers
}

export function MockServerDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const workspaceId = useApiTesterStore((s) => s.activeWorkspaceId)
  const [workspace, setWorkspace] = useState<MockWorkspace | null>(null)
  const [draft, setDraft] = useState<Draft>(emptyDraft)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pendingDelete, setPendingDelete] = useState<string | null>(null)
  const ids = { name: useId(), path: useId(), status: useId(), delay: useId(), headers: useId(), body: useId() }

  const load = async () => {
    if (!workspaceId) return
    setLoading(true)
    setError(null)
    try {
      setWorkspace(await listMocks(workspaceId))
    } catch (loadError) {
      setError(errorMessage(loadError))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!open) return
    setDraft(emptyDraft())
    setPendingDelete(null)
    void load()
  }, [open, workspaceId])

  const save = async () => {
    const status = Number(draft.status)
    const delayMs = Number(draft.delayMs)
    if (!draft.name.trim() || !draft.path.trim().startsWith('/')) {
      setError(t('development.apitester.mock_validation'))
      return
    }
    if (!Number.isInteger(status) || status < 200 || status > 599 || !Number.isInteger(delayMs) || delayMs < 0) {
      setError(t('development.apitester.mock_validation'))
      return
    }
    setSaving(true)
    setError(null)
    try {
      const input = {
        name: draft.name.trim(),
        method: draft.method,
        path: draft.path.trim(),
        status,
        delayMs,
        headers: parseHeaders(draft.headersText),
        body: draft.body,
        enabled: draft.enabled,
      }
      const routes = draft.id
        ? await updateMock(workspaceId, draft.id, input)
        : await createMock({ workspaceId, ...input })
      setWorkspace((current) => ({ token: current?.token ?? '', routes }))
      const saved = draft.id ? routes.find((route) => route.id === draft.id) : routes[routes.length - 1]
      setDraft(saved ? draftFrom(saved) : emptyDraft())
      useUi.getState().toast({ title: t('development.apitester.mock_saved'), tone: 'success' })
    } catch (saveError) {
      setError(errorMessage(saveError))
    } finally {
      setSaving(false)
    }
  }

  const remove = async (id: string) => {
    if (pendingDelete !== id) {
      setPendingDelete(id)
      return
    }
    setSaving(true)
    setError(null)
    try {
      const routes = await deleteMock(workspaceId, id)
      setWorkspace((current) => ({ token: current?.token ?? '', routes }))
      if (draft.id === id) setDraft(emptyDraft())
      setPendingDelete(null)
    } catch (deleteError) {
      setError(errorMessage(deleteError))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={t('development.apitester.mock_server_title')} description={t('development.apitester.mock_server_desc')} width={920}>
      <div className="space-y-3">
        {error && (
          <p role="alert" className="rounded-[var(--r-sm)] border border-[var(--danger)]/40 bg-[var(--danger-softer)] px-2 py-1.5 text-[length:var(--text-11)] text-[var(--danger)]">
            {error}
          </p>
        )}
        <div className="flex min-h-[440px] flex-col gap-3 sm:flex-row">
          <div className="flex min-h-0 w-full flex-col gap-2 sm:w-72">
            <div className="flex items-center gap-2">
              <Button size="sm" variant="secondary" className="gap-1" icon={<Plus size={12} />} onClick={() => { setDraft(emptyDraft()); setPendingDelete(null) }}>
                {t('development.apitester.mock_new')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => void load()} disabled={loading}>
                {t('development.apitester.mock_reload')}
              </Button>
            </div>
            {workspace && (
              <div className="rounded-[var(--r-sm)] border border-[var(--border-subtle)] p-2">
                <p className="text-[length:var(--text-10-5)] font-medium text-[var(--text-tertiary)]">
                  {t('development.apitester.mock_base_url')}
                </p>
                <div className="mt-1 flex items-center gap-1">
                  <code className="min-w-0 flex-1 truncate font-mono text-[length:var(--text-10-5)] text-[var(--text-secondary)]">
                    {mockUrl(workspaceId, workspace.token, '')}
                  </code>
                  <CopyButton text={mockUrl(workspaceId, workspace.token, '')} label={t('development.apitester.common.copy')} toastMessage={t('development.apitester.copied_to_clipboard')} />
                </div>
              </div>
            )}
            <div className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain">
              {loading && (
                <p className="py-6 text-center text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  {t('development.apitester.mock_loading')}
                </p>
              )}
              {!loading && workspace?.routes.length === 0 && (
                <p className="py-6 text-center text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  {t('development.apitester.mock_empty')}
                </p>
              )}
              {workspace?.routes.map((route) => (
                <div
                  key={route.id}
                  className={`flex items-center gap-1.5 rounded-[var(--r-sm)] border px-2 py-1.5 ${draft.id === route.id ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-[var(--border-subtle)]'}`}
                >
                  <button type="button" className="min-w-0 flex-1 text-left" onClick={() => { setDraft(draftFrom(route)); setPendingDelete(null) }}>
                    <span className="flex items-center gap-1.5">
                      <span className="shrink-0 rounded bg-[var(--bg-inset)] px-1 font-mono text-[length:var(--text-10)] font-semibold text-[var(--accent)]">
                        {route.method}
                      </span>
                      <span className="truncate font-mono text-[length:var(--text-11)] text-[var(--text-primary)]">{route.path}</span>
                    </span>
                    <span className="block truncate text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">
                      {route.name} · {route.status}{route.enabled ? '' : ` · ${t('development.apitester.mock_disabled')}`}
                    </span>
                  </button>
                  <div className="flex shrink-0 items-center gap-0.5">
                    {workspace && (
                      <CopyButton
                        text={mockUrl(workspaceId, workspace.token, route.path.replace(/:([^/]+)/g, '1').replace(/\/?\*$/, ''))}
                        label={t('development.apitester.common.copy')}
                        toastMessage={t('development.apitester.copied_to_clipboard')}
                      />
                    )}
                    <Button size="sm" variant={pendingDelete === route.id ? 'danger' : 'ghost'} className="gap-1 px-1.5" onClick={() => void remove(route.id)}>
                      <Trash2 size={12} />
                      {pendingDelete === route.id ? t('development.apitester.mock_confirm_delete') : <span className="sr-only">{t('development.apitester.common.delete')}</span>}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="min-w-0 flex-1 space-y-2 border-t border-[var(--border-subtle)] pt-2 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-3">
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label htmlFor={ids.name} className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  {t('development.apitester.mock_name')}
                </label>
                <Input id={ids.name} density="sm" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                <div className="space-y-1">
                  <label htmlFor={`${ids.path}-method`} className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                    {t('development.apitester.mock_method')}
                  </label>
                  <Select id={`${ids.path}-method`} density="sm" value={draft.method} onChange={(event) => setDraft({ ...draft, method: event.target.value as MockMethod })}>
                    <option value="ANY">{t('development.apitester.mock_any')}</option>
                    {HTTP_METHODS.map((method) => <option key={method} value={method}>{method}</option>)}
                  </Select>
                </div>
                <div className="space-y-1">
                  <label htmlFor={ids.status} className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                    {t('development.apitester.mock_status')}
                  </label>
                  <Input id={ids.status} type="number" min={200} max={599} density="sm" value={draft.status} onChange={(event) => setDraft({ ...draft, status: event.target.value })} />
                </div>
                <div className="space-y-1">
                  <label htmlFor={ids.delay} className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                    {t('development.apitester.mock_delay')}
                  </label>
                  <Input id={ids.delay} type="number" min={0} max={10_000} density="sm" value={draft.delayMs} onChange={(event) => setDraft({ ...draft, delayMs: event.target.value })} />
                </div>
              </div>
            </div>
            <div className="space-y-1">
              <label htmlFor={ids.path} className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                {t('development.apitester.mock_path')}
              </label>
              <Input id={ids.path} density="sm" className="font-mono" value={draft.path} placeholder={t('development.apitester.mock_path_placeholder')} onChange={(event) => setDraft({ ...draft, path: event.target.value })} />
            </div>
            <div className="space-y-1">
              <label htmlFor={ids.headers} className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                {t('development.apitester.mock_headers')}
              </label>
              <Textarea id={ids.headers} value={draft.headersText} className="min-h-[56px] font-mono text-[length:var(--text-11)]" spellCheck={false} onChange={(event) => setDraft({ ...draft, headersText: event.target.value })} />
            </div>
            <div className="space-y-1">
              <label htmlFor={ids.body} className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                {t('development.apitester.mock_body')}
              </label>
              <Textarea id={ids.body} value={draft.body} className="min-h-[140px] resize-y font-mono text-[length:var(--text-11)]" spellCheck={false} onChange={(event) => setDraft({ ...draft, body: event.target.value })} />
              <p className="text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">
                {t('development.apitester.mock_template_hint')}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Checkbox checked={draft.enabled} onChange={(checked) => setDraft({ ...draft, enabled: checked })} label={t('development.apitester.mock_enabled')} />
              <div className="flex-1" />
              <Button size="sm" className="gap-1" disabled={saving} onClick={() => void save()}>
                <Check size={12} /> {t('development.apitester.common.save')}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </Modal>
  )
}