import { useRef, useState } from 'react'
import { AlertTriangle, MoreHorizontal, Radio, Webhook, X } from 'lucide-react'
import type { CollectionNode, RequestKind, ResponseResult } from '@shared/development/api-tester/types'
import { Menu, type MenuItem } from '../../../../components/overlay'
import { cn } from '../../../../lib/cn'
import { t } from '../../../../lib/i18n'
import { STATUS_TEXT_CLASS, statusTone } from '../lib/status-tone'

function kindOf(node: CollectionNode): RequestKind {
  return (node.kind ?? 'rest') as RequestKind
}

export function TabBar({
  tabs,
  activeId,
  results,
  loading,
  saveError,
  onSelect,
  onClose,
  onCloseOthers,
  onCloseAll,
  onReorder,
  panelId,
}: {
  tabs: CollectionNode[]
  activeId: string | null
  results: Record<string, ResponseResult>
  loading: Record<string, boolean>
  /** A workspace save that failed leaves every open tab unsaved, so the strip says so. */
  saveError?: string | null
  onSelect: (id: string) => void
  onClose: (id: string) => void
  onCloseOthers?: (id: string) => void
  onCloseAll?: () => void
  onReorder?: (fromId: string, toId: string) => void
  /** The workspace region the active request renders into. */
  panelId?: string
}) {
  const moreRef = useRef<HTMLButtonElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const dragId = useRef<string | null>(null)
  if (tabs.length === 0) return null

  const menuItems: MenuItem[] = [
    {
      id: 'close-others',
      label: t('development.apitester.tabs.close_others'),
      disabled: !activeId || tabs.length < 2,
      onSelect: () => {
        if (activeId) onCloseOthers?.(activeId)
        setMenuOpen(false)
      },
    },
    {
      id: 'close-all',
      label: t('development.apitester.tabs.close_all'),
      onSelect: () => {
        onCloseAll?.()
        setMenuOpen(false)
      },
    },
  ]

  return (
    <div className="flex h-11 shrink-0 items-stretch border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] md:h-9">
      <div role="tablist" aria-label={t('development.apitester.tabs.label')} className="flex min-w-0 flex-1 items-stretch overflow-x-auto">
        {tabs.map((node) => {
          const active = node.id === activeId
          const kind = kindOf(node)
          const status = results[node.id]?.status ?? node.lastStatus ?? 0
          return (
            <div
              key={node.id}
              role="presentation"
              draggable
              onDragStart={(event) => {
                dragId.current = node.id
                if (!event.dataTransfer) return
                event.dataTransfer.effectAllowed = 'move'
                event.dataTransfer.setData('text/plain', node.id)
              }}
              onDragOver={(event) => {
                if (!dragId.current || dragId.current === node.id) return
                event.preventDefault()
              }}
              onDrop={(event) => {
                event.preventDefault()
                const fromId = dragId.current ?? event.dataTransfer?.getData('text/plain') ?? ''
                dragId.current = null
                if (fromId && fromId !== node.id) onReorder?.(fromId, node.id)
              }}
              data-tab-strip={node.id}
              className={cn(
                'group flex min-w-[132px] max-w-[220px] items-center gap-1.5 border-r border-[var(--border-subtle)] px-2',
                'border-t-2 text-[length:var(--text-12)] transition-colors',
                active
                  ? 'border-t-[var(--accent)] bg-[var(--bg-base)] text-[var(--text-primary)]'
                  : 'border-t-transparent text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)]',
              )}
            >
              <button
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls={panelId}
                tabIndex={active ? 0 : -1}
                onClick={() => onSelect(node.id)}
                aria-keyshortcuts="Delete Backspace"
                onKeyDown={(event) => {
                  const list = event.currentTarget.closest('[role="tablist"]')
                  if (event.key === 'Delete' || event.key === 'Backspace') {
                    event.preventDefault()
                    const index = tabs.findIndex((entry) => entry.id === node.id)
                    const neighbor = tabs[index + 1] ?? tabs[index - 1]
                    onClose(node.id)
                    // An imported node id is arbitrary text; an unescaped one closes the selector with a
                    // SyntaxError instead of moving focus.
                    if (neighbor) list?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(neighbor.id)}"]`)?.focus()
                    return
                  }
                  if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
                  event.preventDefault()
                  const index = tabs.findIndex((entry) => entry.id === node.id)
                  const next = tabs[(index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length]
                  if (next) {
                    list?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(next.id)}"]`)?.focus()
                    onSelect(next.id)
                  }
                }}
                data-tab={node.id}
                className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left"
              >
                {kind === 'websocket' ? (
                  <Radio size={12} className="shrink-0 text-[var(--accent)]" />
                ) : kind === 'graphql' ? (
                  <Webhook size={12} className="shrink-0 text-[var(--accent)]" />
                ) : (
                  <span className="shrink-0 font-mono text-[length:var(--text-10)] font-semibold text-[var(--text-secondary)]">
                    {node.request?.method?.slice(0, 4) ?? 'GET'}
                  </span>
                )}
                <span className="min-w-0 flex-1 truncate">{node.name}</span>
                {saveError && (
                  <AlertTriangle
                    size={11}
                    role="img"
                    aria-label={t('development.apitester.app.save_failed')}
                    className="shrink-0 text-[var(--warning)]"
                  />
                )}
                {status > 0 && <span className={cn('shrink-0 font-mono text-[length:var(--text-10)]', STATUS_TEXT_CLASS[statusTone(status)])}>{status}</span>}
                {loading[node.id] && <span className="size-2 shrink-0 animate-pulse rounded-full bg-[var(--accent)]" />}
              </button>
              <button
                type="button"
                tabIndex={-1}
                aria-label={t('development.apitester.tabs.close')}
                title={t('development.apitester.tabs.close')}
                onClick={() => onClose(node.id)}
                className="ink-tap-pad relative flex size-4 shrink-0 items-center justify-center rounded text-[var(--text-quaternary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X size={12} />
              </button>
            </div>
          )
        })}
      </div>
      <button
        ref={moreRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-label={t('development.apitester.tabs.more')}
        title={t('development.apitester.tabs.more')}
        onClick={() => setMenuOpen((open) => !open)}
        className="ink-tap-pad flex w-8 shrink-0 items-center justify-center border-l border-[var(--border-subtle)] text-[var(--text-quaternary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
      >
        <MoreHorizontal size={14} />
      </button>
      <Menu anchor={moreRef} open={menuOpen} onClose={() => setMenuOpen(false)} items={menuItems} width={180} label={t('development.apitester.tabs.more')} />
    </div>
  )
}
