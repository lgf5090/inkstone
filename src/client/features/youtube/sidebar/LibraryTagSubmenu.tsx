import type { YouTubeTag } from '@shared/youtube/model'
import { t } from '../../../lib/i18n'
import { MenuSubmenuList, type MenuItem } from '../../../components/overlay'

export function libraryTagMenuItems(
  tags: readonly YouTubeTag[],
  tagIds: readonly string[],
  onToggle: (tagId: string) => void,
): MenuItem[] {
  return tags.map((tag) => ({
    id: tag.id,
    label: tag.name,
    checked: tagIds.includes(tag.id),
    onSelect: () => onToggle(tag.id),
  }))
}

export function LibraryTagSubmenu({
  tags,
  tagIds,
  onToggle,
}: {
  tags: readonly YouTubeTag[]
  tagIds: readonly string[]
  onToggle: (tagId: string) => void
}) {
  return (
    <div className="max-h-[min(20rem,calc(100vh-2rem))] overflow-y-auto overscroll-contain">
      <MenuSubmenuList
        label={t('youtube.tags.assign')}
        items={libraryTagMenuItems(tags, tagIds, onToggle)}
        width={220}
      />
    </div>
  )
}
