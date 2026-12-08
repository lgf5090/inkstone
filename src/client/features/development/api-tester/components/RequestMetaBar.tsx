import { useId, useRef, useState } from 'react'
import { Tag as TagIcon } from 'lucide-react'
import type { TagNode } from '@shared/development/api-tester/types'
import { Checkbox, Input } from '../../../../components/form'
import { useClickOutside, useEscape } from '../../../../components/overlay'
import { Button } from '../../../../components/primitives'
import { t } from '../../../../lib/i18n'
import { tagColorValue } from '../lib/tag-colors'
import { tagPath } from '../lib/variables'

/** The request's own name and tag picker: everything above the URL row. */
export function RequestMetaBar({
  name,
  tags,
  selectedTagIds,
  onNameChange,
  onTagsChange,
}: {
  name: string
  tags: TagNode[]
  selectedTagIds: string[]
  onNameChange: (name: string) => void
  onTagsChange: (tagIds: string[]) => void
}) {
  const tagPanelId = useId()
  const tagTriggerRef = useRef<HTMLButtonElement | null>(null)
  const tagPanelRef = useRef<HTMLDivElement | null>(null)
  const [tagsOpen, setTagsOpen] = useState(false)

  const closeTags = () => setTagsOpen(false)
  const closeTagsWithFocus = () => {
    setTagsOpen(false)
    tagTriggerRef.current?.focus()
  }
  useClickOutside([tagTriggerRef, tagPanelRef], tagsOpen, closeTags)
  useEscape(tagsOpen, closeTagsWithFocus)

  const toggleTag = (tagId: string) => {
    onTagsChange(
      selectedTagIds.includes(tagId)
        ? selectedTagIds.filter((id) => id !== tagId)
        : [...selectedTagIds, tagId],
    )
  }

  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
      <Input
        value={name}
        placeholder={t('development.apitester.request_name_placeholder')}
        aria-label={t('development.apitester.request_name')}
        density="sm"
        className="min-w-0 flex-1 border-transparent bg-transparent px-0 text-[length:var(--text-13)] font-medium"
        onChange={(event) => onNameChange(event.target.value)}
      />
      <div className="relative shrink-0">
        <Button
          ref={tagTriggerRef}
          variant="secondary"
          size="sm"
          aria-haspopup="true"
          aria-expanded={tagsOpen}
          aria-controls={tagsOpen ? tagPanelId : undefined}
          icon={<TagIcon size={13} />}
          onClick={() => setTagsOpen((open) => !open)}
        >
          {selectedTagIds.length > 0
            ? t('development.apitester.tags_selected', { count: selectedTagIds.length })
            : t('development.apitester.tags')}
        </Button>
        {tagsOpen && (
          <div
            id={tagPanelId}
            ref={tagPanelRef}
            role="group"
            aria-label={t('development.apitester.tags')}
            className="absolute top-full right-0 z-[var(--z-popover)] mt-1 max-h-72 w-64 overflow-y-auto rounded-[var(--r-md)] border border-[var(--border-default)] bg-[var(--bg-overlay)] p-1 shadow-[var(--shadow-pop)]"
          >
            {tags.length === 0 ? (
              <p className="px-2 py-1.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                {t('development.apitester.no_tags_hint')}
              </p>
            ) : (
              tags.map((tag) => {
                const path = tagPath(tags, tag.id)
                return (
                  <div
                    key={tag.id}
                    className="flex items-center gap-1.5 rounded-[var(--r-sm)] px-1 hover:bg-[var(--bg-hover)]"
                  >
                    <span
                      aria-hidden="true"
                      className="size-2 shrink-0 rounded-full"
                      style={{ backgroundColor: tagColorValue(tag.color) ?? undefined }}
                    />
                    <Checkbox
                      checked={selectedTagIds.includes(tag.id)}
                      onChange={() => toggleTag(tag.id)}
                      ariaLabel={path}
                      label={<span className="truncate">{path}</span>}
                      className="min-w-0 flex-1"
                    />
                  </div>
                )
              })
            )}
          </div>
        )}
      </div>
    </div>
  )
}
