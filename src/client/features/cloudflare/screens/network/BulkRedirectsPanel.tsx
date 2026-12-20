/**
 * Bulk Redirects: lists and their ordered items, written by replacing the whole item list.
 */
import { useEffect, useMemo, useState } from 'react'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { LoadingBlock } from '../../../../components/feedback'
import { Checkbox, Field, Input } from '../../../../components/form'
import { Modal, confirm } from '../../../../components/overlay'
import { Badge, Button, IconButton } from '../../../../components/primitives'
import { SelectMenu } from '../../../../components/select-menu'
import { t as uiT } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { cfErrorText } from '../../api/client'
import {
  networkApi,
  type BulkRedirectItem,
  type BulkRedirectList,
} from '../../api/network'
import { useCfT } from '../../i18n'
import { SearchField } from '../../components/SearchField'
import { TBody, Table, TableScroll, Td, THead, Th, Tr } from '../../components/Table'
import { Panel, PanelEmpty, PanelError } from '../dashboard/Panel'

export function BulkRedirectsPanel({ accountId, readOnly }: { accountId: string; readOnly: boolean }) {
  const tcf = useCfT()
  const toast = useUi((state) => state.toast)
  const [supported, setSupported] = useState(true)
  const [reason, setReason] = useState('')
  const [lists, setLists] = useState<BulkRedirectList[]>([])
  const [listId, setListId] = useState('')
  const [items, setItems] = useState<BulkRedirectItem[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [itemsLoading, setItemsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const [busy, setBusy] = useState(false)
  const [listOpen, setListOpen] = useState(false)
  const [listName, setListName] = useState('')
  const [itemOpen, setItemOpen] = useState(false)
  const [editingItem, setEditingItem] = useState<BulkRedirectItem | null>(null)
  const [sourceUrl, setSourceUrl] = useState('')
  const [targetUrl, setTargetUrl] = useState('')
  const [statusCode, setStatusCode] = useState<'301' | '302' | '307' | '308'>('301')
  const [preserveQuery, setPreserveQuery] = useState(false)
  const [includeSubdomains, setIncludeSubdomains] = useState(false)

  useEffect(() => {
    if (!accountId) return
    let cancelled = false
    setLoading(true)
    setError(null)
    void networkApi.redirectLists(accountId)
      .then((body) => {
        if (cancelled) return
        setSupported(body.supported)
        setReason(body.reason ?? '')
        setLists(body.lists)
        setListId(body.lists[0]?.id ?? '')
      })
      .catch((failure: unknown) => {
        if (!cancelled) setError(cfErrorText(failure))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [accountId, nonce])

  useEffect(() => {
    if (!accountId || !listId) {
      setItems([])
      setCursor(null)
      return
    }
    let cancelled = false
    setItemsLoading(true)
    void networkApi.redirectItems(accountId, listId)
      .then((body) => {
        if (cancelled) return
        setItems(body.items)
        setCursor(body.cursor)
      })
      .catch((failure: unknown) => {
        if (!cancelled) setError(cfErrorText(failure))
      })
      .finally(() => {
        if (!cancelled) setItemsLoading(false)
      })
    return () => { cancelled = true }
  }, [accountId, listId])

  const visible = useMemo(() => {
    const query = search.trim().toLowerCase()
    if (!query) return items
    return items.filter((item) => `${item.sourceUrl} ${item.targetUrl}`.toLowerCase().includes(query))
  }, [items, search])

  async function loadMore(): Promise<void> {
    if (!cursor || !listId) return
    setItemsLoading(true)
    try {
      const body = await networkApi.redirectItems(accountId, listId, cursor)
      setItems((current) => [...current, ...body.items])
      setCursor(body.cursor)
    } catch (failure) {
      setError(cfErrorText(failure))
    } finally {
      setItemsLoading(false)
    }
  }

  async function createList(): Promise<void> {
    setBusy(true)
    try {
      await networkApi.createRedirectList(accountId, listName.trim())
      toast({ title: tcf('cloudflare.network.created'), tone: 'success' })
      setListOpen(false)
      setListName('')
      setNonce((value) => value + 1)
    } catch (failure) {
      toast({ title: cfErrorText(failure), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  function openCreateItem(): void {
    setEditingItem(null)
    setSourceUrl('')
    setTargetUrl('')
    setStatusCode('301')
    setPreserveQuery(false)
    setIncludeSubdomains(false)
    setItemOpen(true)
  }

  function openEditItem(item: BulkRedirectItem): void {
    setEditingItem(item)
    setSourceUrl(item.sourceUrl)
    setTargetUrl(item.targetUrl)
    setStatusCode(String(item.statusCode ?? 301) as typeof statusCode)
    setPreserveQuery(item.preserveQueryString)
    setIncludeSubdomains(item.includeSubdomains)
    setItemOpen(true)
  }

  async function saveItem(): Promise<void> {
    if (!listId) return
    setBusy(true)
    try {
      const input = {
        sourceUrl: sourceUrl.trim(),
        targetUrl: targetUrl.trim(),
        statusCode: Number(statusCode),
        preserveQueryString: preserveQuery,
        includeSubdomains,
      }
      if (editingItem) {
        await networkApi.updateRedirectItem(accountId, listId, editingItem.id, input)
        toast({ title: tcf('cloudflare.network.redirects.item_updated'), tone: 'success' })
      } else {
        await networkApi.createRedirectItem(accountId, listId, input)
        toast({ title: tcf('cloudflare.network.created'), tone: 'success' })
      }
      setItemOpen(false)
      setEditingItem(null)
      setSourceUrl('')
      setTargetUrl('')
      setPreserveQuery(false)
      setIncludeSubdomains(false)
      setNonce((value) => value + 1)
    } catch (failure) {
      toast({ title: cfErrorText(failure), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function deleteItem(item: BulkRedirectItem): Promise<void> {
    if (!listId) return
    const ok = await confirm({
      title: uiT('common.delete'),
      description: tcf('cloudflare.network.redirects.delete_item_confirm', { source: item.sourceUrl || item.id }),
      confirmLabel: uiT('common.delete'),
      cancelLabel: uiT('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      await networkApi.deleteRedirectItem(accountId, listId, item.id)
      toast({ title: tcf('cloudflare.network.deleted'), tone: 'success' })
      setNonce((value) => value + 1)
    } catch (failure) {
      toast({ title: cfErrorText(failure), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function deleteList(): Promise<void> {
    if (!listId) return
    const list = lists.find((entry) => entry.id === listId)
    const ok = await confirm({
      title: uiT('common.delete'),
      description: tcf('cloudflare.network.delete_confirm', { name: list?.name || listId }),
      confirmLabel: uiT('common.delete'),
      cancelLabel: uiT('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      await networkApi.deleteRedirectList(accountId, listId)
      toast({ title: tcf('cloudflare.network.deleted'), tone: 'success' })
      setListId('')
      setNonce((value) => value + 1)
    } catch (failure) {
      toast({ title: cfErrorText(failure), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  if (loading) return <LoadingBlock />
  if (error) return <PanelError message={error} onRetry={() => setNonce((value) => value + 1)} />
  if (!supported) {
    return (
      <Panel title={tcf('cloudflare.network.redirects.title')}>
        <div className="space-y-2">
          <PanelEmpty>{tcf('cloudflare.network.redirects.unsupported')}</PanelEmpty>
          {reason ? <p className="text-center text-[length:var(--text-11)] text-[var(--text-tertiary)]">{reason}</p> : null}
        </div>
      </Panel>
    )
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="w-56">
          <Field label={tcf('cloudflare.network.redirects.list')}>
            <div>
              <SelectMenu
                label={tcf('cloudflare.network.redirects.list')}
                value={listId}
                options={lists.map((list) => ({ value: list.id, label: `${list.name || list.id} (${list.itemCount})` }))}
                onChange={setListId}
                width={220}
              />
            </div>
          </Field>
        </div>
        <SearchField
          value={search}
          onChange={setSearch}
          placeholder={tcf('cloudflare.network.redirects.search')}
          label={tcf('cloudflare.network.redirects.search')}
          className="w-56"
        />
        <Button
          size="sm"
          variant="secondary"
          icon={<Plus size={13} />}
          disabled={readOnly}
          onClick={() => setListOpen(true)}
        >
          {tcf('cloudflare.network.redirects.new_list')}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          icon={<Plus size={13} />}
          disabled={readOnly || !listId}
          onClick={openCreateItem}
        >
          {tcf('cloudflare.network.redirects.add_item')}
        </Button>
        <IconButton
          label={uiT('common.delete')}
          size="xs"
          disabled={readOnly || !listId || busy}
          onClick={() => { void deleteList() }}
        >
          <Trash2 size={13} />
        </IconButton>
        <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{tcf('cloudflare.network.redirects.search_hint')}</p>
      </div>
      <Panel title={tcf('cloudflare.network.redirects.items')} bodyClassName="p-0">
        {itemsLoading && items.length === 0 ? <LoadingBlock /> : visible.length === 0 ? (
          <PanelEmpty>{tcf('cloudflare.network.redirects.no_items')}</PanelEmpty>
        ) : (
          <>
            <TableScroll label={tcf('cloudflare.network.redirects.items')}>
              <Table>
                <THead><Tr>
                  <Th>{tcf('cloudflare.network.redirects.source')}</Th>
                  <Th>{tcf('cloudflare.network.redirects.target')}</Th>
                  <Th>{tcf('cloudflare.network.redirects.status_code')}</Th>
                  <Th>{tcf('cloudflare.network.redirects.flags')}</Th>
                  <Th>{tcf('cloudflare.network.actions')}</Th>
                </Tr></THead>
                <TBody>
                  {visible.map((item) => (
                    <Tr key={item.id}>
                      <Td className="max-w-72 truncate font-mono text-[length:var(--text-11-5)]" title={item.sourceUrl}>{item.sourceUrl}</Td>
                      <Td className="max-w-72 truncate font-mono text-[length:var(--text-11-5)]" title={item.targetUrl}>{item.targetUrl}</Td>
                      <Td className="tabular">{item.statusCode ?? '—'}</Td>
                      <Td>
                        <div className="flex flex-wrap gap-1">
                          {item.enabled ? null : <Badge tone="neutral">{tcf('cloudflare.network.disabled')}</Badge>}
                          {item.preserveQueryString ? <Badge tone="accent">{tcf('cloudflare.network.redirects.preserve_query')}</Badge> : null}
                          {item.includeSubdomains ? <Badge tone="accent">{tcf('cloudflare.network.redirects.include_subdomains')}</Badge> : null}
                        </div>
                      </Td>
                      <Td>
                        <div className="flex items-center gap-1">
                          <IconButton
                            label={tcf('cloudflare.network.redirects.edit_item')}
                            size="xs"
                            disabled={readOnly || busy}
                            onClick={() => openEditItem(item)}
                          >
                            <Pencil size={13} />
                          </IconButton>
                          <IconButton
                            label={uiT('common.delete')}
                            size="xs"
                            disabled={readOnly || busy}
                            onClick={() => void deleteItem(item)}
                          >
                            <Trash2 size={13} />
                          </IconButton>
                        </div>
                      </Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            </TableScroll>
            {cursor ? (
              <div className="flex justify-end px-3 py-2">
                <Button size="sm" variant="secondary" loading={itemsLoading} onClick={() => void loadMore()}>
                  {tcf('cloudflare.network.load_more')}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </Panel>

      <Modal
        open={listOpen}
        onClose={() => setListOpen(false)}
        title={tcf('cloudflare.network.redirects.new_list')}
        width={480}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setListOpen(false)}>{uiT('common.cancel')}</Button>
            <Button variant="primary" loading={busy} disabled={!listName.trim()} onClick={() => { void createList() }}>
              {tcf('cloudflare.network.redirects.new_list')}
            </Button>
          </>
        )}
      >
        <Field label={tcf('cloudflare.network.redirects.list_name')}>
          <Input value={listName} onChange={(event) => setListName(event.target.value)} />
        </Field>
      </Modal>

      <Modal
        open={itemOpen}
        onClose={() => setItemOpen(false)}
        title={editingItem ? tcf('cloudflare.network.redirects.edit_item') : tcf('cloudflare.network.redirects.add_item')}
        width={560}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setItemOpen(false)}>{uiT('common.cancel')}</Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={!sourceUrl.trim() || !targetUrl.trim()}
              onClick={() => { void saveItem() }}
            >
              {uiT('common.save')}
            </Button>
          </>
        )}
      >
        <div className="space-y-3">
          <Field label={tcf('cloudflare.network.redirects.source_url')}>
            <Input
              value={sourceUrl}
              placeholder="https://example.com/old"
              className="font-mono text-[length:var(--text-11-5)]"
              onChange={(event) => setSourceUrl(event.target.value)}
            />
          </Field>
          <Field label={tcf('cloudflare.network.redirects.target_url')}>
            <Input
              value={targetUrl}
              placeholder="https://example.com/new"
              className="font-mono text-[length:var(--text-11-5)]"
              onChange={(event) => setTargetUrl(event.target.value)}
            />
          </Field>
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-32">
              <SelectMenu
                label={tcf('cloudflare.network.redirects.status_code')}
                value={statusCode}
                options={[
                  { value: '301', label: '301' },
                  { value: '302', label: '302' },
                  { value: '307', label: '307' },
                  { value: '308', label: '308' },
                ]}
                onChange={setStatusCode}
              />
            </div>
            <Checkbox checked={preserveQuery} onChange={setPreserveQuery} label={tcf('cloudflare.network.redirects.preserve_query')} />
            <Checkbox checked={includeSubdomains} onChange={setIncludeSubdomains} label={tcf('cloudflare.network.redirects.include_subdomains')} />
          </div>
        </div>
      </Modal>
    </div>
  )
}
