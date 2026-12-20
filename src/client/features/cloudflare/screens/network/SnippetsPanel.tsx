/**
 * Snippets: account-level Worker snippets and the rules that bind them to zone URLs.
 */
import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { Empty, LoadingBlock } from '../../../../components/feedback'
import { Field, Input, Textarea } from '../../../../components/form'
import { Modal, confirm } from '../../../../components/overlay'
import { Button, IconButton } from '../../../../components/primitives'
import { t as uiT } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { cfErrorText } from '../../api/client'
import { networkApi, type SnippetsResponse } from '../../api/network'
import { useCfT } from '../../i18n'
import { TBody, Table, TableScroll, Td, THead, Th, Tr } from '../../components/Table'
import { Panel, PanelEmpty, PanelError } from '../dashboard/Panel'
import { BadgeForEnabled, useNetworkLoad } from './shared'

const DEFAULT_SNIPPET = `export default {
  async fetch(request) {
    return fetch(request)
  },
}
`

export function SnippetsPanel({ accountId, zoneId, readOnly }: { accountId: string; zoneId: string; readOnly: boolean }) {
  const tcf = useCfT()
  const toast = useUi((state) => state.toast)
  const { data, loading, error, reload } = useNetworkLoad(
    () => networkApi.snippets(accountId, zoneId),
    `${accountId}:${zoneId}:snippets`,
  )
  const [busy, setBusy] = useState(false)
  const [snippetOpen, setSnippetOpen] = useState(false)
  const [name, setName] = useState('')
  const [content, setContent] = useState(DEFAULT_SNIPPET)
  const [expression, setExpression] = useState('')
  const [description, setDescription] = useState('')

  async function createSnippet(): Promise<void> {
    setBusy(true)
    try {
      await networkApi.createSnippet(accountId, zoneId, {
        name: name.trim(),
        content,
        ...(expression.trim() ? { expression: expression.trim() } : {}),
        ...(description.trim() ? { description: description.trim() } : {}),
      })
      toast({ title: tcf('cloudflare.network.created'), tone: 'success' })
      setSnippetOpen(false)
      setName('')
      setExpression('')
      setDescription('')
      reload()
    } catch (reason) {
      toast({ title: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function removeSnippet(snippetName: string): Promise<void> {
    const ok = await confirm({
      title: uiT('common.delete'),
      description: tcf('cloudflare.network.delete_confirm', { name: snippetName }),
      confirmLabel: uiT('common.delete'),
      cancelLabel: uiT('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      await networkApi.deleteSnippet(accountId, zoneId, snippetName)
      toast({ title: tcf('cloudflare.network.deleted'), tone: 'success' })
      reload()
    } catch (reason) {
      toast({ title: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function removeRule(ruleId: string): Promise<void> {
    const ok = await confirm({
      title: uiT('common.delete'),
      description: tcf('cloudflare.network.delete_confirm', { name: ruleId }),
      confirmLabel: uiT('common.delete'),
      cancelLabel: uiT('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      await networkApi.deleteSnippetRule(accountId, zoneId, ruleId)
      toast({ title: tcf('cloudflare.network.deleted'), tone: 'success' })
      reload()
    } catch (reason) {
      toast({ title: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }
  if (!zoneId) return <Empty compact title={tcf('cloudflare.network.select_zone')} />
  if (loading) return <LoadingBlock />
  if (error || !data) return <PanelError message={error ?? '—'} onRetry={reload} />

  const snippets = data as SnippetsResponse
  if (!snippets.supported) {
    return (
      <Panel title={tcf('cloudflare.network.snippets.title')}>
        <div className="space-y-2">
          <PanelEmpty>{tcf('cloudflare.network.snippets.unsupported')}</PanelEmpty>
          {snippets.reason ? <p className="text-center text-[length:var(--text-11)] text-[var(--text-tertiary)]">{snippets.reason}</p> : null}
        </div>
      </Panel>
    )
  }

  return (
    <div className="space-y-3">
      <Panel
        title={tcf('cloudflare.network.snippets.list')}
        bodyClassName="p-0"
        actions={(
          <Button
            size="sm"
            variant="secondary"
            icon={<Plus size={13} />}
            disabled={readOnly}
            onClick={() => setSnippetOpen(true)}
          >
            {tcf('cloudflare.network.snippets.add')}
          </Button>
        )}
      >
        {snippets.snippets.length === 0 ? <PanelEmpty>{tcf('cloudflare.network.snippets.no_snippets')}</PanelEmpty> : (
          <TableScroll label={tcf('cloudflare.network.snippets.list')}>
            <Table>
              <THead><Tr>
                <Th>{tcf('cloudflare.network.lb.name')}</Th>
                <Th>{tcf('cloudflare.network.snippets.modified')}</Th>
                <Th>{tcf('cloudflare.network.actions')}</Th>
              </Tr></THead>
              <TBody>
                {snippets.snippets.map((snippet) => (
                  <Tr key={snippet.id}>
                    <Td className="font-mono text-[length:var(--text-11-5)]">{snippet.name || snippet.id}</Td>
                    <Td className="whitespace-nowrap text-[var(--text-tertiary)]">{snippet.modifiedOn || '—'}</Td>
                    <Td>
                      <IconButton
                        label={uiT('common.delete')}
                        size="xs"
                        disabled={readOnly || busy}
                        onClick={() => { void removeSnippet(snippet.name || snippet.id) }}
                      >
                        <Trash2 size={13} />
                      </IconButton>
                    </Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          </TableScroll>
        )}
      </Panel>
      <Panel title={tcf('cloudflare.network.snippets.rules')} bodyClassName="p-0">
        {snippets.rules.length === 0 ? <PanelEmpty>{tcf('cloudflare.network.snippets.no_rules')}</PanelEmpty> : (
          <TableScroll label={tcf('cloudflare.network.snippets.rules')}>
            <Table>
              <THead><Tr>
                <Th>{tcf('cloudflare.network.snippets.snippet')}</Th>
                <Th>{tcf('cloudflare.network.snippets.phase')}</Th>
                <Th>{tcf('cloudflare.network.snippets.expression')}</Th>
                <Th>{tcf('cloudflare.network.status')}</Th>
                <Th>{tcf('cloudflare.network.actions')}</Th>
              </Tr></THead>
              <TBody>
                {snippets.rules.map((rule) => (
                  <Tr key={rule.id}>
                    <Td className="font-mono text-[length:var(--text-11-5)]">{rule.snippetName || rule.id}</Td>
                    <Td>{rule.phase || '—'}</Td>
                    <Td className="max-w-80 truncate font-mono text-[length:var(--text-11-5)]" title={rule.expression}>{rule.expression || '—'}</Td>
                    <Td><BadgeForEnabled enabled={rule.enabled} /></Td>
                    <Td>
                      <IconButton
                        label={uiT('common.delete')}
                        size="xs"
                        disabled={readOnly || busy}
                        onClick={() => { void removeRule(rule.id) }}
                      >
                        <Trash2 size={13} />
                      </IconButton>
                    </Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          </TableScroll>
        )}
      </Panel>

      <Modal
        open={snippetOpen}
        onClose={() => setSnippetOpen(false)}
        title={tcf('cloudflare.network.snippets.add')}
        width={680}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setSnippetOpen(false)}>{uiT('common.cancel')}</Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={!name.trim() || !content.trim()}
              onClick={() => { void createSnippet() }}
            >
              {tcf('cloudflare.network.snippets.add')}
            </Button>
          </>
        )}
      >
        <div className="space-y-3">
          <Field label={tcf('cloudflare.network.snippets.name')}>
            <Input
              value={name}
              className="font-mono text-[length:var(--text-11-5)]"
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Field label={tcf('cloudflare.network.snippets.content')}>
            <Textarea
              value={content}
              rows={8}
              className="font-mono text-[length:var(--text-11-5)]"
              onChange={(event) => setContent(event.target.value)}
            />
          </Field>
          <Field label={tcf('cloudflare.network.snippets.expression')}>
            <Input
              value={expression}
              className="font-mono text-[length:var(--text-11-5)]"
              onChange={(event) => setExpression(event.target.value)}
            />
          </Field>
          <Field label={tcf('cloudflare.network.snippets.description')}>
            <Input value={description} onChange={(event) => setDescription(event.target.value)} />
          </Field>
        </div>
      </Modal>
    </div>
  )
}
