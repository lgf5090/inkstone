import { useState, type ReactElement } from 'react'
import { Button } from '../../../components/primitives'
import { clearBlocklist, hydrateBlocklist, readBlocklist, removeBlocklistEntry } from '../blocklist'
import { musicText } from './labels'

/** Settings panel listing every blocked track/artist key with single-item and bulk removal. */
export function BlocklistPanel(): ReactElement {
  const [items, setItems] = useState<string[]>(() => readBlocklist())


  return (
    <div className="flex flex-col gap-3 py-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
          {musicText('music.blocklist.summary', { count: items.length })}
        </p>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="ghost" onClick={() => { void hydrateBlocklist().then(setItems) }}>
            {musicText('music.blocklist.sync')}
          </Button>
          {items.length > 0 && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              clearBlocklist()
              setItems(readBlocklist())
            }}
          >
            {musicText('music.blocklist.clear_all')}
          </Button>
          )}
        </div>
      </div>
      {items.length === 0 ? (
        <p className="py-2 text-[length:var(--text-12)] text-[var(--text-tertiary)]">{musicText('music.blocklist.empty')}</p>
      ) : (
        <ul aria-label={musicText('music.settings.blocklist.title')} className="flex max-h-56 flex-col gap-1 overflow-y-auto">
          {items.map((key) => (
            <li
              key={key}
              className="flex items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] px-2.5 py-1.5"
            >
              <span className="min-w-0 flex-1 truncate text-[length:var(--text-12)] text-[var(--text-primary)]" title={key}>
                {key}
              </span>
              <Button
                size="sm"
                variant="ghost"
                aria-label={musicText('music.blocklist.remove_item', { key })}
                onClick={() => {
                  removeBlocklistEntry(key)
                  setItems(readBlocklist())
                }}
              >
                {musicText('music.blocklist.remove')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
