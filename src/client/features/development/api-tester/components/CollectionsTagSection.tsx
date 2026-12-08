import { useState } from 'react'
import { Settings2, Tag as TagIcon, X } from 'lucide-react'
import type { TagNode } from '@shared/development/api-tester/types'
import { IconButton } from '../../../../components/primitives'
import { t } from '../../../../lib/i18n'
import { SearchField } from './SearchField'
import { TagTree } from './TagTree'

/** The tag half of the sidebar: filter by tag, search tags, and the way into tag management. */
export function CollectionsTagSection({
  tags,
  counts,
  activeTagId,
  onSelectTag,
  onOpenTagManager,
}: {
  tags: TagNode[]
  counts: Map<string, number>
  activeTagId: string | null
  /** `null` clears the filter; the same tag toggles off. */
  onSelectTag: (tagId: string | null) => void
  onOpenTagManager: () => void
}) {
  const [tagSearch, setTagSearch] = useState('')

  return (
    <>
      <div className="flex shrink-0 items-center gap-1 border-b border-[var(--border-subtle)] px-2 py-1.5">
        <TagIcon size={12} className="shrink-0 text-[var(--text-tertiary)]" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-[length:var(--text-11)] font-medium text-[var(--text-secondary)]">
          {t('development.apitester.tags')}
        </span>
        {activeTagId && (
          <IconButton size="xs" label={t('development.apitester.clear')} onClick={() => onSelectTag(null)}>
            <X size={11} />
          </IconButton>
        )}
        <IconButton size="xs" label={t('development.apitester.manage_tags')} onClick={onOpenTagManager}>
          <Settings2 size={12} />
        </IconButton>
      </div>
      <div className="shrink-0 px-2 py-1">
        <SearchField value={tagSearch} onChange={setTagSearch} placeholder={t('development.apitester.search_tags')} />
      </div>
      <div className="max-h-[38%] min-h-[56px] shrink-0 overflow-y-auto overscroll-contain px-1 pb-1">
        <TagTree
          tags={tags}
          counts={counts}
          activeTagId={activeTagId}
          searchKeyword={tagSearch}
          onSelect={(id) => onSelectTag(activeTagId === id ? null : id)}
        />
      </div>
    </>
  )
}
