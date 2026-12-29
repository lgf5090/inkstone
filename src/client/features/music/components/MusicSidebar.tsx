/**
 * The music app's own navigation rail: what to open, the shelves the reader already has, and the
 * assistant that can act on them. The page under it owns the h1; this rail is landmark navigation and
 * never repeats the title.
 */
import { type ReactElement } from 'react'
import { Settings, Sparkles, UserRound } from 'lucide-react'
import { cn } from '../../../lib/cn'
import { navigateToAddress } from '../../../lib/app-history'
import { musicText } from './labels'
import { PlaylistFolderSection } from './PlaylistFolderSection'
import { PlaylistInvitesSection } from './PlaylistInvitesSection'
import { MUSIC_NAV_SECTIONS, isMusicNavActive, type MusicNavItem } from '../music-nav'

function NavLink({ item, current }: { item: MusicNavItem; current: string }): ReactElement {
  const Icon = item.icon
  const isActive = isMusicNavActive(current, item.path)
  return (
    <a
      href={item.path}
      aria-current={isActive ? 'page' : undefined}
      onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        navigateToAddress(item.path)
      }}
      className={cn(
        'flex min-h-9 items-center gap-2 rounded-[var(--r-md)] px-2.5 text-[length:var(--text-13)]',
        'transition-colors duration-[var(--dur-fast)] ease-[var(--ease-out)]',
        'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)]',
        isActive
          ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent-on-soft)]'
          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
      )}
    >
      <Icon size={15} className="shrink-0" />
      <span className="truncate">{musicText(item.labelKey)}</span>
    </a>
  )
}

export function MusicSidebar({
  pathname,
  assistantOpen,
  onToggleAssistant,
}: {
  pathname: string
  assistantOpen: boolean
  onToggleAssistant: () => void
}): ReactElement {
  return (
    <aside className="flex h-full min-h-0 w-[232px] shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-base)] px-2 py-3">
      <div className="px-2.5 pb-3">
        <p className="text-[length:var(--text-15)] font-semibold tracking-[var(--tracking-title)] text-[var(--text-primary)]">
          {musicText('music.page.home')}
        </p>
      </div>
      {MUSIC_NAV_SECTIONS.map((section) => (
        <div
          key={section.id}
          className={cn(section.id !== 'primary' && 'mt-4 flex flex-col gap-0.5 border-t border-[var(--border-subtle)] pt-2')}
        >
          {section.labelKey && (
            <p className="px-2.5 pb-1 text-[length:var(--text-10-5)] font-semibold uppercase tracking-[var(--tracking-section)] text-[var(--text-quaternary)]">
              {musicText(section.labelKey)}
            </p>
          )}
          <nav
            aria-label={section.labelKey ? undefined : musicText('music.nav.label')}
            className="flex flex-col gap-0.5"
          >
            {section.items
              .filter((item) => section.id !== 'account' || item.path !== '/music/user')
              .map((item) => <NavLink key={item.path} item={item} current={pathname} />)}
          </nav>
        </div>
      ))}
      <PlaylistInvitesSection />
      <PlaylistFolderSection pathname={pathname} />
      <div className="mt-2 flex flex-col gap-0.5 border-t border-[var(--border-subtle)] pt-2">
        <button
          type="button"
          aria-pressed={assistantOpen}
          onClick={onToggleAssistant}
          className={cn(
            'flex min-h-9 items-center gap-2 rounded-[var(--r-md)] px-2.5 text-[length:var(--text-13)]',
            'transition-colors duration-[var(--dur-fast)] ease-[var(--ease-out)]',
            'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)]',
            assistantOpen
              ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent-on-soft)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
          )}
        >
          <Sparkles size={15} className="shrink-0" />
          <span className="truncate">{musicText('music.nav.assistant')}</span>
        </button>
        <NavLink item={{ path: '/music/settings', labelKey: 'music.nav.settings', icon: Settings }} current={pathname} />
      </div>
    </aside>
  )
}
