import { Bookmark, ContactRound, FolderClosed, Star, Tags, Users } from 'lucide-react'
import { cn } from '../../lib/cn'
import { t, type MessageKey } from '../../lib/i18n'

export type EmailSidebarTab = 'folders' | 'tags' | 'favorites' | 'contacts' | 'groups' | 'searches'

interface TabSpec {
  id: EmailSidebarTab
  labelKey: MessageKey
  icon: React.ReactNode
}

export const EMAIL_SIDEBAR_PANEL_ID = 'email-sidebar-panel'

export function emailSidebarTabId(tab: EmailSidebarTab): string {
  return `email-sidebar-tab-${tab}`
}

const TAB_SPECS: readonly TabSpec[] = [
  { id: 'folders', labelKey: 'email.sidebar.tab_folders', icon: <FolderClosed size={14} aria-hidden /> },
  { id: 'tags', labelKey: 'email.sidebar.tab_tags', icon: <Tags size={14} aria-hidden /> },
  { id: 'favorites', labelKey: 'email.sidebar.tab_favorites', icon: <Star size={14} aria-hidden /> },
  { id: 'searches', labelKey: 'email.sidebar.tab_searches', icon: <Bookmark size={14} aria-hidden /> },
  { id: 'contacts', labelKey: 'email.sidebar.tab_contacts', icon: <ContactRound size={14} aria-hidden /> },
  { id: 'groups', labelKey: 'email.sidebar.tab_groups', icon: <Users size={14} aria-hidden /> },
]

const TAB_GROUPS: readonly { labelKey: MessageKey, tabs: readonly EmailSidebarTab[] }[] = [
  { labelKey: 'email.sidebar.group_mail', tabs: ['folders', 'tags', 'favorites', 'searches'] },
  { labelKey: 'email.sidebar.group_people', tabs: ['contacts', 'groups'] },
]

export function EmailSidebarTabs({
  active,
  onSelect,
}: {
  active: EmailSidebarTab
  onSelect: (tab: EmailSidebarTab) => void
}) {
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>, groupTabs: readonly EmailSidebarTab[]): void => {
    const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    const current = tabs.findIndex((tab) => tab === document.activeElement)
    if (current < 0) return
    const columns = 2
    let next = current
    if (event.key === 'ArrowRight') {
      next = current % columns < columns - 1 && current + 1 < tabs.length ? current + 1 : current
    } else if (event.key === 'ArrowLeft') {
      next = current % columns > 0 ? current - 1 : current
    } else if (event.key === 'ArrowDown') {
      next = current + columns < tabs.length ? current + columns : current
    } else if (event.key === 'ArrowUp') {
      next = current - columns >= 0 ? current - columns : current
    } else if (event.key === 'Home') {
      next = 0
    } else if (event.key === 'End') {
      next = tabs.length - 1
    } else {
      return
    }
    event.preventDefault()
    if (next === current) return
    const target = tabs[next]
    if (!target) return
    target.focus()
    const id = target.dataset.tab as EmailSidebarTab | undefined
    if (id && groupTabs.includes(id)) onSelect(id)
  }

  return (
    <div className="mx-2 mb-1.5 flex shrink-0 flex-col gap-1.5 rounded-[var(--r-md)] bg-[var(--bg-inset)] p-1">
      {TAB_GROUPS.map((group) => {
        const groupLabelId = `email-sidebar-group-${group.labelKey}`
        const groupHasActive = group.tabs.includes(active)
        return (
          <div key={group.labelKey} className="flex min-w-0 flex-col gap-0.5">
            <span id={groupLabelId} className="px-1 text-[length:var(--text-12)] font-medium text-[var(--text-tertiary)]">
              {t(group.labelKey)}
            </span>
            <div
              role="tablist"
              aria-labelledby={groupLabelId}
              onKeyDown={(event) => onKeyDown(event, group.tabs)}
              className="grid grid-cols-2 gap-0.5"
            >
              {group.tabs.map((tabId) => {
                const spec = TAB_SPECS.find((candidate) => candidate.id === tabId)!
                const label = t(spec.labelKey)
                const selected = spec.id === active
                return (
                  <button
                    key={spec.id}
                    type="button"
                    role="tab"
                    id={emailSidebarTabId(spec.id)}
                    data-email-sidebar-tab={spec.id}
                    data-tab={spec.id}
                    aria-selected={selected}
                    aria-controls={EMAIL_SIDEBAR_PANEL_ID}
                    tabIndex={selected || (!groupHasActive && tabId === group.tabs[0]) ? 0 : -1}
                    onClick={() => onSelect(spec.id)}
                    className={cn(
                      'flex h-7 min-w-0 items-center gap-1.5 rounded-[var(--r-sm)] px-1.5 text-left transition-colors',
                      selected
                        ? 'bg-[var(--bg-raised)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]'
                        : 'text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]',
                    )}
                  >
                    <span className="shrink-0">{spec.icon}</span>
                    <span className="min-w-0 truncate text-[length:var(--text-12)]">{label}</span>
                  </button>
                )
              })}
            </div>
          </div>
        )
      })}
    </div>
  )
}
