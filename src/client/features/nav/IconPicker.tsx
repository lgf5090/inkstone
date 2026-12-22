import { useEffect, useMemo, useRef, useState } from 'react'
import { isEmojiIcon, normalizeIconName } from '@shared/nav/model'
import { NAV_ICON_NAMES } from '@shared/nav/icon-catalog'
import { Input, Segmented } from '../../components/form'
import { Button, IconButton } from '../../components/primitives'
import { t } from '../../lib/i18n'
import { EMOJI_ICON_ENTRIES } from '../../lib/emoji-catalog-data'
import { searchEmojiIn } from '../../lib/emoji-catalog-core'
import { usePinyinVersion } from '../../lib/pinyin'
import { NavIcon } from './nav-icons'

type IconTab = 'emoji' | 'lucide'
const ICON_BATCH_SIZE = 80

export function IconPicker({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [tab, setTab] = useState<IconTab>(() => (isEmojiIcon(value) ? 'emoji' : 'lucide'))
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(ICON_BATCH_SIZE)
  const gridRef = useRef<HTMLDivElement>(null)
  const pinyinVersion = usePinyinVersion()
  const normalized = normalizeIconName(value)
  const emojiEntries = useMemo(
    () => (query.trim() ? searchEmojiIn(EMOJI_ICON_ENTRIES, query) : EMOJI_ICON_ENTRIES),
    [query, pinyinVersion],
  )
  const emojiIndex = useMemo(() => new Map(emojiEntries.map((entry, index) => [entry.char, index])), [emojiEntries])
  const lucideNames = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return needle ? NAV_ICON_NAMES.filter((name) => name.includes(needle)) : NAV_ICON_NAMES
  }, [query])
  const lucideIndex = useMemo(() => new Map(lucideNames.map((name, index) => [name, index])), [lucideNames])
  const total = tab === 'emoji' ? emojiEntries.length : lucideNames.length
  const visibleEmoji = emojiEntries.slice(0, limit)
  const visibleLucide = lucideNames.slice(0, limit)

  useEffect(() => {
    setLimit(ICON_BATCH_SIZE)
    if (gridRef.current) gridRef.current.scrollTop = 0
  }, [tab, query])

  // One tab stop for the whole grid: a few hundred buttons in the tab ring made the keyboard walk out of
  // the dialog before reaching the fields below it. Arrows move the cursor inside the grid instead.
  const gridEntryIndex = tab === 'emoji'
    ? emojiIndex.get(value) ?? -1
    : lucideIndex.get(normalized) ?? -1
  const roving = (index: number, selected: boolean): number => (selected || index === Math.max(gridEntryIndex, 0) ? 0 : -1)

  function moveWithinGrid(event: React.KeyboardEvent<HTMLDivElement>): void {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown'
      ? 1
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
        ? -1
        : 0
    if (!step && event.key !== 'Home' && event.key !== 'End') return
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')]
    if (!buttons.length) return
    event.preventDefault()
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? buttons.length - 1
        : Math.min(buttons.length - 1, Math.max(0, (at < 0 ? 0 : at) + step))
    buttons[next]?.focus()
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented<IconTab>
          label={t('nav.category.icon')}
          size="sm"
          value={tab}
          options={[
            { value: 'emoji', label: t('nav.icon.emoji') },
            { value: 'lucide', label: t('nav.icon.lucide') },
          ]}
          onChange={setTab}
        />
        <Input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label={t('nav.icon.search')}
          placeholder={t('nav.icon.search')}
          autoComplete="off"
          spellCheck={false}
          className="min-w-0 flex-1"
        />
      </div>
      <div className="flex items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-2.5 py-1.5">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-[var(--r-sm)] bg-[var(--bg-surface)]">
          <NavIcon name={value} size={15} />
        </span>
        <span className="text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{t('nav.icon.current')}</span>
        <span className="min-w-0 flex-1 truncate text-right text-[length:var(--text-12)] text-[var(--text-secondary)]">
          {isEmojiIcon(value) ? value : normalized}
        </span>
      </div>
      {total === 0 ? (
        <p className="rounded-[var(--r-md)] border border-[var(--border-subtle)] px-3 py-6 text-center text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">
          {t('nav.empty_search.title')}
        </p>
      ) : (
        <div
          ref={gridRef}
          role="group"
          aria-label={tab === 'emoji' ? t('nav.icon.emoji') : t('nav.icon.lucide')}
          onKeyDown={moveWithinGrid}
          className="grid max-h-56 grid-cols-[repeat(auto-fill,minmax(2.5rem,1fr))] content-start gap-1 overflow-y-auto rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
        >
          {tab === 'emoji'
            ? visibleEmoji.map((entry) => {
                const active = value === entry.char
                return (
                  <IconButton
                    key={entry.char}
                    label={entry.char}
                    active={active}
                    tabIndex={roving(emojiIndex.get(entry.char) ?? -1, active)}
                    onClick={() => onChange(entry.char)}
                    className="text-[length:var(--text-15)] leading-none"
                  >
                    <span aria-hidden="true">{entry.char}</span>
                  </IconButton>
                )
              })
            : visibleLucide.map((name) => {
                const active = normalized === name
                return (
                  <IconButton
                    key={name}
                    label={name}
                    active={active}
                    tabIndex={roving(lucideIndex.get(name) ?? -1, active)}
                    onClick={() => onChange(name)}
                  >
                    <NavIcon name={name} size={17} />
                  </IconButton>
                )
              })}
        </div>
      )}
      {total > limit && (
        <Button size="sm" variant="ghost" onClick={() => setLimit((current) => current + ICON_BATCH_SIZE)}>
          {t('nav.icon.load_more')}
        </Button>
      )}
    </div>
  )
}
