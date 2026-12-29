import { useEffect, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'
import type { EmailAccount, EmailFolder } from '@shared/email/model'
import type { EmailAssistantContext } from '@shared/email/assistant-context'
import { t } from '../../lib/i18n'
import { Button, IconButton } from '../../components/primitives'
import { DEFAULT_LAYOUT, PANEL_WIDTHS } from '../../store/ui'
import { Resizer } from "@/features/shell/Resizer"
import { AssistantDock } from "@/features/chat/AssistantDock"
import { EmailAccountSwitcher } from './EmailAccountSwitcher'
import { EmailAccountCard } from './AccountCard'
import { FolderSidebarRail } from './FolderSidebar'

const NAV_RAIL_WIDTH = 48

function focusFirstElement(root: HTMLElement): void {
  const heading = root.querySelector<HTMLElement>('[data-email-pane-heading], h1, h2, h3')
  if (heading) {
    if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1')
    heading.focus({ preventScroll: true })
    return
  }
  const focusable = root.querySelector<HTMLElement>(
    'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
  )
  if (focusable) {
    focusable.focus({ preventScroll: true })
    return
  }
  root.focus({ preventScroll: true })
}

export function MailboxLayout({
  actionError,
  foldersError,
  onClearActionError,
  onRetryFolders,
  desktop,
  navCollapsed,
  navWidth,
  onNavWidthChange,
  listCollapsed,
  listWidth,
  onListWidthChange,
  accounts,
  account,
  folders,
  folderId,
  onSelectFolder,
  onExpandNav,
  onManageAccounts,
  sidebar,
  listPane,
  pane,
  showPane,
  assistantDockOpen,
  assistantContext,
  overlays,
}: {
  actionError: string | null
  foldersError: string | null
  onClearActionError: () => void
  onRetryFolders: () => void
  desktop: boolean
  navCollapsed: boolean
  navWidth: number
  onNavWidthChange: (width: number) => void
  listCollapsed: boolean
  listWidth: number
  onListWidthChange: (width: number) => void
  accounts: EmailAccount[]
  account: EmailAccount
  folders: readonly EmailFolder[]
  folderId: string | null
  onSelectFolder: (folderId: string) => void
  onExpandNav: () => void
  onManageAccounts: () => void
  sidebar: (compactCard?: boolean) => ReactNode
  listPane: ReactNode
  pane: ReactNode
  showPane: boolean
  assistantDockOpen: boolean
  assistantContext: EmailAssistantContext
  overlays: ReactNode
}) {
  const paneRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const previousShowPane = useRef(showPane)

  useEffect(() => {
    if (desktop) {
      previousShowPane.current = showPane
      return
    }
    if (previousShowPane.current === showPane) return
    previousShowPane.current = showPane
    const root = showPane ? paneRef.current : listRef.current
    if (!root) return
    if (!showPane) {
      const active = document.activeElement
      if (active && active !== root && root.contains(active)) return
    }
    focusFirstElement(root)
  }, [desktop, showPane])

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-base)]">
      {actionError && (
        <div role="alert" className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--danger-soft)] px-3 py-1.5 text-[length:var(--text-11)] text-[var(--danger)]">
          <span className="min-w-0 flex-1">{actionError}</span>
          <IconButton label={t('common.close')} size="xs" onClick={onClearActionError}>
            <X size={12} />
          </IconButton>
        </div>
      )}
      {foldersError && (
        <div role="alert" className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-raised)] px-3 py-1.5 text-[length:var(--text-11)] text-[var(--warning)]">
          <span className="min-w-0 flex-1">{foldersError}</span>
          <Button size="sm" variant="ghost" onClick={onRetryFolders}>{t('common.retry')}</Button>
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        {desktop ? (
          <>
            <div
              style={{ width: navCollapsed ? NAV_RAIL_WIDTH : navWidth }}
              className="shrink-0 overflow-hidden border-r border-[var(--border-subtle)] transition-[width] duration-[var(--dur-slow)] ease-[var(--ease-out)]"
            >
              {navCollapsed
                ? (
                    <FolderSidebarRail
                      folders={folders}
                      activeFolderId={folderId}
                      onSelect={onSelectFolder}
                      onExpand={onExpandNav}
                      accountSwitcher={(
                        <EmailAccountSwitcher
                          accounts={accounts}
                          activeAccountId={account.id}
                          onManageAccounts={onManageAccounts}
                          compact
                        />
                      )}
                      footer={<EmailAccountCard accounts={accounts} activeAccountId={account.id} compact onManageAccounts={onManageAccounts} />}
                    />
                  )
                : sidebar()}
            </div>
            {!navCollapsed && (
              <Resizer
                label={t('shell.resize_navigation_panel')}
                value={navWidth}
                min={PANEL_WIDTHS.emailNav.min}
                max={PANEL_WIDTHS.emailNav.max}
                onChange={onNavWidthChange}
                onReset={() => onNavWidthChange(DEFAULT_LAYOUT.emailNavWidth)}
              />
            )}
            {!listCollapsed && (
              <>
                <div style={{ width: listWidth }} className="flex shrink-0 flex-col border-r border-[var(--border-subtle)]">
                  {listPane}
                </div>
                <Resizer
                  label={t('shell.resize_email_list')}
                  value={listWidth}
                  min={PANEL_WIDTHS.emailList.min}
                  max={PANEL_WIDTHS.emailList.max}
                  onChange={onListWidthChange}
                  onReset={() => onListWidthChange(DEFAULT_LAYOUT.emailListWidth)}
                />
              </>
            )}
            <div className="flex min-w-0 flex-1 flex-col overflow-hidden">{pane}</div>
          </>
        ) : (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {showPane ? (
              <div ref={paneRef} tabIndex={-1} data-email-pane="" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden focus:outline-none">
                {pane}
              </div>
            ) : (
              <div ref={listRef} tabIndex={-1} data-email-list-region="" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden focus:outline-none">
                {listPane}
              </div>
            )}
          </div>
        )}
        {assistantDockOpen && <AssistantDock surface="email" email={assistantContext} />}
      </div>
      {overlays}
    </div>
  )
}
