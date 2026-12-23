import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Paperclip, Plus, Send, Trash2 } from 'lucide-react'
import { MAX_WS_FRAME_BYTES } from '@shared/development/api-tester/limits'
import { kv } from '@shared/development/api-tester/state'
import type { CollectionNode, KeyValue } from '@shared/development/api-tester/types'
import { Button, IconButton } from '../../../../components/primitives'
import { Checkbox, Input } from '../../../../components/form'
import { t } from '../../../../lib/i18n'
import { cn } from '../../../../lib/cn'
import { isImeComposing } from '../../../../lib/ime'
import { useUi } from '../../../../store/ui'
import { resolveVariable, type Variable } from '../lib/variables'
import {
  connectWs,
  disconnectWs,
  sendWsBinary,
  sendWsMessage,
  subscribeWsSessions,
  wsSessionOf,
  type WsStatus,
} from '../ws-session'

const STATUS_CLASS: Record<WsStatus, string> = {
  idle: 'text-[var(--text-tertiary)]',
  connecting: 'text-[var(--warning)]',
  open: 'text-[var(--success)]',
  closed: 'text-[var(--text-tertiary)]',
  error: 'text-[var(--danger)]',
}

export function WebSocketPanel({
  node,
  variables,
  onChange,
}: {
  node: CollectionNode
  variables: readonly Variable[]
  onChange: (patch: Partial<CollectionNode>) => void
}) {
  const ws = node.ws ?? { url: '', headers: [] }
  const session = useSyncExternalStore(
    subscribeWsSessions,
    () => wsSessionOf(node.id),
    () => wsSessionOf(node.id),
  )
  const { status, messages } = session
  const [input, setInput] = useState('')
  const [search, setSearch] = useState('')
  const fileInputRef = useRef<HTMLInputElement>(null)
  const logRef = useRef<HTMLDivElement>(null)
  // Follow new messages only while the reader is already at the bottom; a transcript yanked away from
  // someone scrolling back is worse than a missed line.
  const pinnedRef = useRef(true)

  const needle = search.trim().toLowerCase()
  const visible = needle
    ? messages.filter((message) => message.data.toLowerCase().includes(needle))
    : messages

  useEffect(() => {
    const log = logRef.current
    if (log && pinnedRef.current) log.scrollTop = log.scrollHeight
  }, [messages])

  const trackPinned = () => {
    const log = logRef.current
    if (!log) return
    pinnedRef.current = log.scrollHeight - log.scrollTop - log.clientHeight < 32
  }

  const connect = () => {
    const protocols = (ws.protocols ?? '')
      .split(',')
      .map((protocol) => protocol.trim())
      .filter(Boolean)
    void connectWs(
      node.id,
      resolveVariable(ws.url, variables),
      ws.headers
        .filter((header) => header.enabled && header.key)
        .map((header) => ({ key: resolveVariable(header.key, variables), value: resolveVariable(header.value, variables) })),
      { autoReconnect: ws.autoReconnect, protocols },
    )
  }

  const send = () => {
    if (sendWsMessage(node.id, input)) setInput('')
  }

  const sendFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const target = event.target
    const file = target.files?.[0]
    target.value = ''
    if (!file) return
    if (file.size > MAX_WS_FRAME_BYTES) {
      useUi.getState().toast({ title: t('api.error.payload_too_large'), tone: 'warning' })
      return
    }
    const bytes = await file.arrayBuffer()
    if (!sendWsBinary(node.id, bytes)) {
      useUi.getState().toast({ title: t('development.apitester.ws_not_connected'), tone: 'warning' })
    }
  }

  const updateHeaders = (headers: KeyValue[]) => onChange({ ws: { ...ws, headers } })

  const closeDetail = session.closeCode !== undefined
    ? ` (${session.closeCode}${session.closeReason ? ` ${session.closeReason}` : ''})`
    : ''
  const statusLabel: Record<WsStatus, string> = {
    idle: t('development.apitester.disconnected'),
    connecting: t('development.apitester.connecting'),
    open: t('development.apitester.connected'),
    closed: session.closedByUser
      ? t('development.apitester.disconnected')
      : `${t('development.apitester.ws_closed_server')}${closeDetail}`,
    error: `${t('development.apitester.ws_error')}${closeDetail}`,
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)] px-2 py-1.5">
        <Input
          value={ws.url}
          onChange={(event) => onChange({ ws: { ...ws, url: event.target.value } })}
          placeholder={t('development.apitester.ws_url_placeholder')}
          aria-label={t('development.apitester.ws_url_placeholder')}
          density="sm"
          className="min-w-[160px] flex-1 font-mono text-[length:var(--text-11-5)]"
        />
        <span role="status" aria-live="polite" className={cn('shrink-0 text-[length:var(--text-11)]', STATUS_CLASS[status])}>{statusLabel[status]}</span>
        <Checkbox
          checked={Boolean(ws.autoReconnect)}
          onChange={(checked) => onChange({ ws: { ...ws, autoReconnect: checked } })}
          ariaLabel={t('development.apitester.ws_auto_reconnect')}
          label={<span className="whitespace-nowrap">{t('development.apitester.ws_auto_reconnect')}</span>}
          className="shrink-0 text-[length:var(--text-11)] text-[var(--text-tertiary)]"
        />
        {status === 'open' ? (
          <Button size="sm" variant="danger" onClick={() => disconnectWs(node.id)}>{t('development.apitester.disconnect')}</Button>
        ) : (
          <Button size="sm" disabled={!ws.url || status === 'connecting'} onClick={connect}>{t('development.apitester.connect')}</Button>
        )}
      </div>
      <details className="shrink-0 border-b border-[var(--border-subtle)] px-2 py-1">
        <summary className="cursor-pointer text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.apitester.ws_options')}</summary>
        <div className="space-y-1 py-1">
          <Input
            value={ws.protocols ?? ''}
            onChange={(event) => onChange({ ws: { ...ws, protocols: event.target.value } })}
            placeholder={t('development.apitester.ws_protocols_placeholder')}
            aria-label={t('development.apitester.ws_protocols')}
            density="sm"
            className="w-full font-mono text-[length:var(--text-11)]"
          />
          {ws.headers.map((header, index) => (
            <div key={header.id} className="flex items-center gap-1">
              <Input
                value={header.key}
                onChange={(event) => updateHeaders(ws.headers.map((entry) => entry.id === header.id ? { ...entry, key: event.target.value } : entry))}
                placeholder={t('development.apitester.key_name')}
                aria-label={`${t('development.apitester.key_name')} ${index + 1}`}
                density="sm"
                className="min-w-0 flex-1 font-mono text-[length:var(--text-11)]"
              />
              <Input
                value={header.value}
                onChange={(event) => updateHeaders(ws.headers.map((entry) => entry.id === header.id ? { ...entry, value: event.target.value } : entry))}
                placeholder={t('development.apitester.key_value')}
                aria-label={`${t('development.apitester.key_value')} ${index + 1}`}
                density="sm"
                className="min-w-0 flex-1 font-mono text-[length:var(--text-11)]"
              />
              <IconButton label={`${t('development.apitester.delete')} ${index + 1}`} size="sm" onClick={() => updateHeaders(ws.headers.filter((entry) => entry.id !== header.id))}>
                <Trash2 size={12} />
              </IconButton>
            </div>
          ))}
          <div className="flex items-center gap-2">
            <Button size="sm" variant="ghost" className="gap-1 text-[length:var(--text-11)]" onClick={() => updateHeaders([...ws.headers, kv()])}>
              <Plus size={12} /> {t('development.apitester.add')}
            </Button>
            <span className="text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{t('development.apitester.ws.relay_hint')}</span>
          </div>
        </div>
      </details>
      <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] px-2 py-1">
        <Input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder={t('development.apitester.ws_search_placeholder')}
          aria-label={t('development.apitester.ws_search_placeholder')}
          density="sm"
          className="min-w-0 flex-1 font-mono text-[length:var(--text-11)]"
        />
        {needle && (
          <span role="status" className="shrink-0 text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">
            {t('development.apitester.ws_search_summary', { matched: visible.length, total: messages.length })}
          </span>
        )}
      </div>
      <div className="relative min-h-0 flex-1">
        <div ref={logRef} onScroll={trackPinned} role="log" aria-live={messages.length > 20 ? 'off' : 'polite'} className="h-full overflow-y-auto overscroll-contain bg-[var(--bg-sunken)] p-2 font-mono text-[length:var(--text-11)]">
          {visible.length === 0 ? (
            <div className="flex h-full items-center justify-center text-[var(--text-tertiary)]">
              {needle ? t('development.apitester.ws_search_empty') : t('development.apitester.no_messages')}
            </div>
          ) : (
            visible.map((message) => (
              <div key={message.id} className="mb-1 flex gap-1">
                <span className="shrink-0 text-[var(--text-quaternary)]">[{new Date(message.ts).toLocaleTimeString()}]</span>
                <span className={cn(
                  'min-w-0 break-all',
                  message.direction === 'in' ? 'text-[var(--success)]' : message.direction === 'out' ? 'text-[var(--accent)]' : 'italic text-[var(--text-tertiary)]',
                )}>{message.data}</span>
              </div>
            ))
          )}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5 border-t border-[var(--border-subtle)] p-2">
        <Input
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || isImeComposing(event)) return
            // Sending into a socket that is not open fails silently; say why instead.
            if (status !== 'open') {
              useUi.getState().toast({ title: t('development.apitester.ws_not_connected'), tone: 'warning' })
              return
            }
            send()
          }}
          placeholder={t('development.apitester.message_placeholder')}
          aria-label={t('development.apitester.message_placeholder')}
          density="sm"
          className="min-w-0 flex-1 font-mono text-[length:var(--text-11-5)]"
        />
        <input
          ref={fileInputRef}
          type="file"
          className="sr-only"
          tabIndex={-1}
          aria-label={t('development.apitester.ws_send_file')}
          onChange={(event) => void sendFile(event)}
        />
        <IconButton
          label={t('development.apitester.ws_send_file')}
          size="sm"
          disabled={status !== 'open'}
          onClick={() => fileInputRef.current?.click()}
        >
          <Paperclip size={13} />
        </IconButton>
        <Button size="sm" className="gap-1" disabled={status !== 'open' || !input} onClick={send}>
          <Send size={13} /> {t('development.apitester.send_message')}
        </Button>
      </div>
    </div>
  )
}
