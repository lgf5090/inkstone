
import { YOUTUBE_MAX_EXPANDED_TAGS } from './prefs'
import type { YouTubeState } from './store'
import type { YouTubeActionContext } from './youtube-actions-context'

export function createYoutubePrefActions(ctx: YouTubeActionContext): Pick<YouTubeState, 'setPrefs' | 'toggleSidebar' | 'setSidebarWidth' | 'setSplitRatio' | 'toggleSection' | 'toggleTagExpanded' | 'expandTag' | 'setExpandedTags'> {
  const { get, runtime } = ctx
  return {
    setPrefs(patch) {
      runtime.persist(patch)
    },
    toggleSidebar() {
      runtime.persist({ sidebarCollapsed: !get().sidebarCollapsed })
    },
    setSidebarWidth(width) {
      runtime.persist({ sidebarWidth: width })
    },
    setSplitRatio(ratio) {
      runtime.persist({ splitRatio: ratio })
    },
    toggleSection(section) {
      const current = get().expandedSections
      runtime.persist({
        expandedSections: current.includes(section)
          ? current.filter((entry) => entry !== section)
          : [...current, section],
      })
    },
    toggleTagExpanded(tagId) {
      const current = get().expandedTags
      runtime.persist({
        expandedTags: current.includes(tagId)
          ? current.filter((entry) => entry !== tagId)
          : [...current, tagId].slice(-YOUTUBE_MAX_EXPANDED_TAGS),
      })
    },
    expandTag(tagId) {
      const current = get().expandedTags
      if (current.includes(tagId)) return
      runtime.persist({ expandedTags: [...current, tagId].slice(-YOUTUBE_MAX_EXPANDED_TAGS) })
    },
    setExpandedTags(ids) {
      runtime.persist({ expandedTags: [...new Set(ids)].slice(-YOUTUBE_MAX_EXPANDED_TAGS) })
    },
  }
}
