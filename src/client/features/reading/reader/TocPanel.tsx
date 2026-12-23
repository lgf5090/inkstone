/**
 * The book's own table of contents.
 *
 * The entries come from the file rather than from what the reader has seen: an EPUB's nav document names
 * sections the spine may reach mid-document, so the target is resolved to a chapter here rather than
 * cached at import, where a fragment would have been thrown away.
 */
import { useMemo, useState } from 'react'
import { t } from '../../../lib/i18n'
import { compileQuery, queryKeeps } from '../../../lib/query-match'
import { usePinyinVersion } from '../../../lib/pinyin'
import { spineIndexFor, stripFragment, fragmentOf } from '../engine/epub-package'
import { treeIndent } from '../../../lib/tree'
import type { EpubHandle } from './useEpubHandle'
import type { BookRecord } from '../types'
import type { BookPosition } from '../position'
import { FilterInput } from '../../../components/FilterInput'

export interface TocPanelProps {
  book: BookRecord
  handle: EpubHandle | null
  onJump: (position: BookPosition, fragment?: string) => void
}

export function TocPanel({ book, handle, onJump }: TocPanelProps) {
  const [query, setQuery] = useState('')
  const filter = useMemo(() => compileQuery(query), [query])
  const pinyinVersion = usePinyinVersion()
  // An EPUB's entries resolve against the open package (fragments and all); a PDF or comic has no
  // package to ask, so its outline — imported into `book.toc` as fixed page positions — is the contents.
  const rows = useMemo(() => {
    const all: { label: string; level: number; marker: number; jump: () => void }[] = handle
      ? handle.pkg.toc.flatMap((entry) => {
          const slot = spineIndexFor(handle.pkg, stripFragment(entry.href))
          if (slot < 0) return []
          return [{
            label: entry.label,
            level: entry.level,
            marker: slot + 1,
            jump: () => onJump({ kind: 'epub', chapter: slot, offset: 0 }, fragmentOf(entry.href) || undefined),
          }]
        })
      : book.toc.flatMap((entry) => {
          const position = entry.position
          return position?.kind === 'fixed'
            ? [{ label: entry.label, level: entry.level, marker: position.page, jump: () => onJump(position) }]
            : []
        })
    return all.filter((entry) => queryKeeps(filter, entry.label))
  }, [book.toc, filter, handle, onJump, pinyinVersion])

  const hasContents = handle ? handle.pkg.toc.length > 0 : book.toc.some((entry) => entry.position?.kind === 'fixed')
  if (!hasContents) {
    return <p className="px-3 py-6 text-center text-[length:var(--text-12)] opacity-60">{t('reading.no_contents')}</p>
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 p-2 pb-1">
        <FilterInput
          value={query}
          onChange={setQuery}
          query={filter}
          label={t('reading.filter_contents')}
          placeholder={t('reading.filter_contents_placeholder')}
          size="panel"
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1 pb-2">
        {rows.length === 0 ? (
          <p className="px-3 py-6 text-center text-[length:var(--text-12)] opacity-60">{t('reading.no_contents_match')}</p>
        ) : (
          <ul className="space-y-px">
            {rows.map((entry, index) => (
              <li key={`${entry.marker}-${entry.label}-${index}`}>
                <button
                  type="button"
                  onClick={entry.jump}
                  className="flex w-full items-start gap-2 rounded-[var(--r-sm)] px-2 py-1.5 text-left text-[length:var(--text-12-5)] leading-snug hover:bg-[color-mix(in_oklab,currentColor_10%,transparent)]"
                  // The nav and NCX walkers descend to whatever depth the book nests, so TOC levels have
                  // no ceiling to clamp to; the `min-w-0` label absorbs the indent the way every other
                  // tree row in the app does.
                  style={{ paddingLeft: treeIndent(entry.level) }}
                >
                  <span className="min-w-0 flex-1">{entry.label}</span>
                  <span className="shrink-0 text-[length:var(--text-10-5)] tabular opacity-50">{entry.marker}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
