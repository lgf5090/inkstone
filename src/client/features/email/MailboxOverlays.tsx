import type { ReactNode, RefObject } from 'react'
import { Drawer, Modal } from '../../components/overlay'
import { t } from '../../lib/i18n'
import { navigateToPath } from '../../lib/app-history'
import type { EmailContact, EmailGroupWithMembers } from '@shared/email/contacts'
import { emailSettingsPath } from './email-address'
import type { EmailWorkspacePanel } from './MailboxPage'
import { AccountManagerDialog } from './AccountManagerDialog'
import { AccountSettingsPage } from './AccountSettingsPage'
import { ContactsPage } from './ContactsPage'
import { ContactEditor } from './ContactEditor'
import { GroupEditor } from './GroupEditor'
import { RulesPage } from './RulesPage'
import { ScheduledSendPanel } from './ScheduledSendPanel'
import { StatsPage } from './StatsPage'
import { TemplatesPage } from './TemplatesPage'
import { TrashPanel } from './TrashPanel'

/** The reading-and-managing pages open in one panel shape: same width, same capped height. */
const SETTINGS_PANEL_WIDTH = 1120
const SETTINGS_PANEL_CLASS = 'h-[min(88dvh,900px)]'

export interface ContactEditorState {
  open: boolean
  value: EmailContact | null
}

export interface GroupEditorState {
  open: boolean
  value: EmailGroupWithMembers | null
}

export function MailboxOverlays({
  accountId,
  panel,
  goList,
  settingsCloseGuard,
  desktop,
  railWidth,
  folderDrawerOpen,
  onCloseFolderDrawer,
  sidebar,
  scheduledOpen,
  onCloseScheduled,
  trashOpen,
  trashRetentionDays,
  onCloseTrash,
  accountsOpen,
  onCloseAccounts,
  accountsCreating,
  contactsOpen,
  onCloseContacts,
  contactEditor,
  onChangeContactEditor,
  groupEditor,
  onChangeGroupEditor,
  onContactsChanged,
}: {
  accountId: string
  panel: EmailWorkspacePanel | null
  goList: () => void
  settingsCloseGuard: RefObject<(() => Promise<boolean>) | null>
  desktop: boolean
  railWidth: number
  folderDrawerOpen: boolean
  onCloseFolderDrawer: () => void
  sidebar: ReactNode
  scheduledOpen: boolean
  onCloseScheduled: () => void
  trashOpen: boolean
  trashRetentionDays: number
  onCloseTrash: () => void
  accountsOpen: boolean
  onCloseAccounts: () => void
  accountsCreating: boolean
  contactsOpen: boolean
  onCloseContacts: () => void
  contactEditor: ContactEditorState
  onChangeContactEditor: (state: ContactEditorState) => void
  groupEditor: GroupEditorState
  onChangeGroupEditor: (state: GroupEditorState) => void
  onContactsChanged: () => void
}) {
  return (
    <>
      {!desktop && (
        <Drawer
          open={folderDrawerOpen}
          onClose={onCloseFolderDrawer}
          side="left"
          width={280}
          title={t('email.sidebar.tabs_aria')}
          leftOffset={railWidth}
        >
          {sidebar}
        </Drawer>
      )}
      <ScheduledSendPanel open={scheduledOpen} accountId={accountId} onClose={onCloseScheduled} />
      <TrashPanel open={trashOpen} accountId={accountId} retentionDays={trashRetentionDays} onClose={onCloseTrash} />
      <AccountManagerDialog
        open={accountsOpen}
        onClose={onCloseAccounts}
        activeAccountId={accountId}
        onOpenSettings={(id) => navigateToPath(emailSettingsPath(id))}
        startCreating={accountsCreating}
      />
      <Modal
        open={panel === 'settings'}
        onClose={() => {
          void (async () => {
            if (!settingsCloseGuard.current || await settingsCloseGuard.current()) goList()
          })()
        }}
        ariaLabel={t('email.settings.title')}
        width={SETTINGS_PANEL_WIDTH}
        className={SETTINGS_PANEL_CLASS}
        bodyClassName="flex min-h-0 flex-1 flex-col overflow-hidden p-0 md:p-0"
      >
        <div className="h-full min-h-0"><AccountSettingsPage accountId={accountId} onBack={goList} closeGuardRef={settingsCloseGuard} /></div>
      </Modal>
      <Modal
        open={panel === 'rules'}
        onClose={goList}
        ariaLabel={t('email.rules.title')}
        width={SETTINGS_PANEL_WIDTH}
        className={SETTINGS_PANEL_CLASS}
        bodyClassName="flex min-h-0 flex-1 flex-col overflow-hidden p-0 md:p-0"
      >
        <div className="h-full min-h-0"><RulesPage accountId={accountId} onBack={goList} /></div>
      </Modal>
      <Modal
        open={panel === 'templates'}
        onClose={goList}
        ariaLabel={t('email.templates.title')}
        width={SETTINGS_PANEL_WIDTH}
        className={SETTINGS_PANEL_CLASS}
        bodyClassName="flex min-h-0 flex-1 flex-col overflow-hidden p-0 md:p-0"
      >
        <div className="h-full min-h-0"><TemplatesPage accountId={accountId} onBack={goList} /></div>
      </Modal>
      <Modal
        open={panel === 'stats'}
        onClose={goList}
        ariaLabel={t('email.stats.title')}
        width={SETTINGS_PANEL_WIDTH}
        className={SETTINGS_PANEL_CLASS}
        bodyClassName="flex min-h-0 flex-1 flex-col overflow-hidden p-0 md:p-0"
      >
        <div className="h-full min-h-0"><StatsPage accountId={accountId} onBack={goList} /></div>
      </Modal>
      <Drawer
        open={contactsOpen || panel === 'contacts'}
        onClose={onCloseContacts}
        side="right"
        width={460}
        ariaLabel={t('email.contacts.title')}
      >
        <ContactsPage onBack={onCloseContacts} onChanged={onContactsChanged} />
      </Drawer>
      <ContactEditor
        open={contactEditor.open}
        contact={contactEditor.value}
        onClose={() => onChangeContactEditor({ open: false, value: null })}
        onSaved={onContactsChanged}
      />
      <GroupEditor
        open={groupEditor.open}
        group={groupEditor.value}
        onClose={() => onChangeGroupEditor({ open: false, value: null })}
        onSaved={onContactsChanged}
      />
    </>
  )
}
