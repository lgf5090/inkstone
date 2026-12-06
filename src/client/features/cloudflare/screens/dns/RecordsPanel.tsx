/**
 * The Records tab: the zone's DNS records, their proxy switches, and the add/edit/delete actions.
 */
import { useMemo, useState } from 'react'
import { Empty, LoadingBlock } from '../../../../components/feedback'
import { Checkbox, Switch } from '../../../../components/form'
import { confirm } from '../../../../components/overlay'
import { Badge, Button } from '../../../../components/primitives'
import { CopyButton } from '../../components/CopyButton'
import { Table, TableScroll, TBody, Td, THead, Th, Tr, SortableHead } from '../../components/Table'
import { sortRows, useSort } from '../../lib/sort'
import { t as uiT } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { cfErrorText } from '../../api/client'
import { dnsApi, type DnsRecord } from '../../api/dns'
import { useCfT } from '../../i18n'
import { DnsTransferDialog } from './DnsTransferDialog'
import { PanelError } from './PanelError'
import { RecordDialog } from './RecordDialog'
import { usePanelLoad } from './use-panel-load'

export function RecordsPanel({
  domain,
  accountId,
  zoneId,
}: {
  domain: string
  accountId?: string
  zoneId?: string
}) {
  const t = useCfT()
  const toast = useUi((state) => state.toast)
  const [truncated, setTruncated] = useState(false)
  const hint = { accountId, zoneId }
  const { data, loading, error, reload, setData } = usePanelLoad(async () => {
    const listing = await dnsApi.listRecords(domain, hint)
    setTruncated(listing.truncated)
    return listing.records
  }, domain)
  const sort = useSort<DnsRecord>()
  const [editing, setEditing] = useState<{ record: DnsRecord | null } | null>(null)
  const [transfer, setTransfer] = useState<'import' | 'export' | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [deleting, setDeleting] = useState(false)

  const records = useMemo(() => data ?? [], [data])
  const rows = useMemo(() => sortRows(records, sort.state, (record) => (
    (record as unknown as Record<string, unknown>)[sort.state.key ?? '']
  )), [records, sort.state])
  const allSelected = rows.length > 0 && rows.every((record) => selected.has(record.id))

  async function toggleProxy(record: DnsRecord, proxied: boolean): Promise<void> {
    try {
      await dnsApi.updateProxy(domain, record.id, proxied, hint)
      setData((current) => current?.map((item) => (
        item.id === record.id ? { ...item, proxied } : item
      )) ?? current)
      toast({ title: t('cloudflare.dns.msg.proxy_updated'), tone: 'success' })
    } catch (reason) {
      toast({
        title: t('cloudflare.dns.msg.update_failed'),
        description: cfErrorText(reason),
        tone: 'danger',
      })
    }
  }

  async function remove(record: DnsRecord): Promise<void> {
    const ok = await confirm({
      title: t('cloudflare.dns.msg.delete_confirm'),
      description: t('cloudflare.dns.msg.delete_record_confirm', {
        type: record.type,
        name: record.name,
        content: record.content,
      }),
      confirmLabel: uiT('common.delete'),
      cancelLabel: uiT('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    try {
      await dnsApi.deleteRecord(domain, record.id, hint)
      toast({ title: t('cloudflare.dns.msg.record_deleted'), tone: 'success' })
      reload()
    } catch (reason) {
      toast({
        title: t('cloudflare.dns.msg.delete_failed'),
        description: cfErrorText(reason),
        tone: 'danger',
      })
    }
  }

  function toggleSelected(id: string, next: boolean): void {
    setSelected((current) => {
      const copy = new Set(current)
      if (next) copy.add(id)
      else copy.delete(id)
      return copy
    })
  }

  function toggleAll(next: boolean): void {
    setSelected(next ? new Set(rows.map((record) => record.id)) : new Set())
  }

  async function removeSelected(): Promise<void> {
    if (deleting || selected.size === 0) return
    const ok = await confirm({
      title: t('cloudflare.dns.batch_delete_title'),
      description: t('cloudflare.dns.batch_delete_confirm', { count: selected.size }),
      confirmLabel: uiT('common.delete'),
      cancelLabel: uiT('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    setDeleting(true)
    try {
      const result = await dnsApi.batchRecords(domain, { deletes: [...selected] }, hint)
      toast({ title: t('cloudflare.dns.batch_deleted', { count: result.deleted }), tone: 'success' })
      setSelected(new Set())
      reload()
    } catch (reason) {
      toast({
        title: t('cloudflare.dns.msg.delete_failed'),
        description: cfErrorText(reason),
        tone: 'danger',
      })
    } finally {
      setDeleting(false)
    }
  }

  if (loading && !data) return <LoadingBlock />
  if (error && !data) return <PanelError message={error} onRetry={reload} />

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">
          {t('cloudflare.dns.records')}
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          {selected.size > 0 && (
            <Button size="sm" variant="secondary" loading={deleting} onClick={() => void removeSelected()}>
              {t('cloudflare.dns.delete_selected', { count: selected.size })}
            </Button>
          )}
          <Button size="sm" variant="secondary" onClick={() => setTransfer('import')}>
            {t('cloudflare.dns.import_btn')}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setTransfer('export')}>
            {t('cloudflare.dns.export_btn')}
          </Button>
          <Button size="sm" variant="primary" onClick={() => setEditing({ record: null })}>
            {t('cloudflare.dns.add_record')}
          </Button>
        </div>
      </div>

      {error && <PanelError message={error} onRetry={reload} />}

      {truncated && records.length > 0 ? (
        <p className="mb-1 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
          {t('cloudflare.dns.records_truncated', { count: records.length })}
        </p>
      ) : null}

      {records.length === 0 ? (
        <Empty compact title={t('cloudflare.compact_card.no_data')} />
      ) : (
        <TableScroll label={t('cloudflare.dns.records')}>
          <Table>
            <THead>
              <Tr>
                <Th>
                  <Checkbox
                    checked={allSelected}
                    indeterminate={!allSelected && selected.size > 0}
                    onChange={toggleAll}
                    ariaLabel={t('cloudflare.dns.select_all')}
                  />
                </Th>
                <SortableHead
                  label={t('cloudflare.dns.record_type')}
                  sortKey="type"
                  sort={sort.state}
                  onToggle={sort.toggle}
                />
                <SortableHead
                  label={t('cloudflare.dns.record_name')}
                  sortKey="name"
                  sort={sort.state}
                  onToggle={sort.toggle}
                />
                <SortableHead
                  label={t('cloudflare.dns.record_content')}
                  sortKey="content"
                  sort={sort.state}
                  onToggle={sort.toggle}
                />
                <SortableHead
                  label={t('cloudflare.dns.ttl')}
                  sortKey="ttl"
                  sort={sort.state}
                  onToggle={sort.toggle}
                />
                <SortableHead
                  label={t('cloudflare.dns.proxied')}
                  sortKey="proxied"
                  sort={sort.state}
                  onToggle={sort.toggle}
                />
                <Th>{t('cloudflare.tunnels.table.actions')}</Th>
              </Tr>
            </THead>
            <TBody>
              {rows.map((record) => (
                <Tr key={record.id}>
                  <Td>
                    <Checkbox
                      checked={selected.has(record.id)}
                      onChange={(next) => toggleSelected(record.id, next)}
                      ariaLabel={`${t('cloudflare.dns.select_record')} ${record.name}`}
                    />
                  </Td>
                  <Td><Badge tone="accent">{record.type}</Badge></Td>
                  <Td className="max-w-40 truncate" title={record.name}>{record.name}</Td>
                  <Td className="max-w-60" title={record.content}>
                    <div className="flex min-w-0 items-center gap-1">
                      <span className="min-w-0 truncate font-mono text-[length:var(--text-11-5)]">{record.content}</span>
                      <CopyButton text={record.content} size="xs" />
                    </div>
                  </Td>
                  <Td>{record.ttl === 1 ? t('cloudflare.dns.ttl_auto') : String(record.ttl)}</Td>
                  <Td>
                    <Switch
                      checked={record.proxied}
                      onChange={(next) => void toggleProxy(record, next)}
                      label={`${t('cloudflare.dns.proxied')} ${record.name}`}
                    />
                  </Td>
                  <Td>
                    <div className="flex gap-1">
                      <Button size="sm" variant="ghost" onClick={() => setEditing({ record })}>
                        {uiT('common.edit')}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => void remove(record)}>
                        {uiT('common.delete')}
                      </Button>
                    </div>
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        </TableScroll>
      )}

      {editing && (
        <RecordDialog
          domain={domain}
          hint={hint}
          record={editing.record}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            reload()
          }}
        />
      )}

      {transfer && (
        <DnsTransferDialog
          domain={domain}
          hint={hint}
          mode={transfer}
          onClose={() => setTransfer(null)}
          onImported={reload}
        />
      )}
    </div>
  )
}
