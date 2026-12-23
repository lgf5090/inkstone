import { useMemo, useState } from 'react'
import { History, Pin, PinOff, Search, Trash2, X } from 'lucide-react'
import { XGET_PLATFORM_BY_KEY } from '@shared/development/xget/catalog'
import { t } from '../../../../lib/i18n'
import { fullTime, shortTime } from '../../../../lib/time'
import { Button, IconButton } from '../../../../components/primitives'
import { Input } from '../../../../components/form'
import { confirm } from '../../../../components/overlay'
import type { XgetHistoryItem } from '../lib/history'
import { PlatformIcon } from './PlatformIcon'

export function HistoryCard({
  history,
  onReuse,
  onTogglePin,
  onRemove,
  onClear,
}: {
  history: XgetHistoryItem[]
  onReuse: (item: XgetHistoryItem) => void
  onTogglePin: (item: XgetHistoryItem) => void
  onRemove: (item: XgetHistoryItem) => void
  onClear: () => void
}) {
  const [query, setQuery] = useState('')
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const sorted = [...history].sort(
      (left, right) => Number(Boolean(right.pinned)) - Number(Boolean(left.pinned)) || right.time - left.time,
    )
    if (!needle) return sorted
    return sorted.filter((item) =>
      `${item.url} ${item.result} ${item.key}`.toLowerCase().includes(needle),
    )
  }, [history, query])

  if (history.length === 0) return null

  async function clear(): Promise<void> {
    if (await confirm({ title: t('development.xget.converter.clear_history'), description: t('development.xget.converter.clear_confirm'), tone: 'danger' })) {
      onClear()
    }
  }

  return (
    <section className="mt-4 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)]">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
        <h2 className="flex items-center gap-2 text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">
          <History size={15} className="text-[var(--accent)]" />
          {t('development.xget.converter.history')}
        </h2>
        <div className="flex min-w-0 flex-1 items-center justify-end gap-2">
          <div className="w-full max-w-56">
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label={t('development.xget.converter.history_search')}
              placeholder={t('development.xget.converter.history_search')}
              leading={<Search size={13} />}
              trailing={
                query ? (
                  <IconButton
                    label={t('development.xget.platforms.clear_search')}
                    size="sm"
                    onClick={() => setQuery('')}
                  >
                    <X size={12} />
                  </IconButton>
                ) : undefined
              }
              className="text-[length:var(--text-12)]"
            />
          </div>
          <Button variant="ghost" size="sm" icon={<Trash2 size={13} />} onClick={() => void clear()} className="shrink-0 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
            {t('development.xget.converter.clear_history')}
          </Button>
        </div>
      </header>
      <div className="max-h-56 space-y-1.5 overflow-y-auto p-2">
        {visible.length === 0 ? (
          <p className="px-2 py-3 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">
            {t('development.xget.converter.history_empty_filter')}
          </p>
        ) : visible.map((item) => {
          const platform = XGET_PLATFORM_BY_KEY[item.key as keyof typeof XGET_PLATFORM_BY_KEY]
          const itemKey = `${item.time}-${item.result}`
          return (
            <div
              key={itemKey}
              className="flex items-center gap-1 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] pr-1.5 transition-colors hover:bg-[var(--bg-hover)]"
            >
              <button
                type="button"
                onClick={() => onReuse(item)}
                className="flex min-h-10 min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left md:min-h-0"
              >
                <PlatformIcon
                  platformKey={item.key}
                  category={platform?.category ?? 'misc'}
                  size="sm"
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-mono text-[length:var(--text-12)] text-[var(--text-primary)]">
                    {item.result}
                  </span>
                  <span className="mt-0.5 flex items-center gap-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                    <span className="font-mono">{item.key}</span>
                    <span title={fullTime(item.time)}>{shortTime(item.time)}</span>
                    {item.redacted && (
                      <span className="truncate text-[var(--warning)]">
                        {t('development.xget.converter.history_redacted')}
                      </span>
                    )}
                  </span>
                </span>
              </button>
              <IconButton
                label={item.pinned ? t('development.xget.converter.history_unpin') : t('development.xget.converter.history_pin')}
                size="sm"
                aria-pressed={Boolean(item.pinned)}
                onClick={() => onTogglePin(item)}
              >
                {item.pinned ? <PinOff size={13} /> : <Pin size={13} />}
              </IconButton>
              <IconButton
                label={t('development.xget.converter.history_remove')}
                size="sm"
                onClick={() => onRemove(item)}
              >
                <X size={13} />
              </IconButton>
            </div>
          )
        })}
      </div>
    </section>
  )
}