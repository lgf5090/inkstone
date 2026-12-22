import type { ReactNode } from 'react'
import type { EmailContact, EmailGroupWithMembers } from '@shared/email/contacts'
import type { EmailLoadStatus } from './store'
import { EmailContactsTab, EmailFavoritesTab, EmailGroupsTab } from './EmailContactSidebar'

export function mailboxSidebarTabs({
  contacts,
  groups,
  contactsStatus,
  contactsError,
  groupsStatus,
  groupsError,
  activeContactId,
  activeGroupId,
  onSelectContact,
  onSelectGroup,
  onEditContact,
  onEditGroup,
  onSelectStarredMessages,
  onNewContact,
  onNewGroup,
  onManage,
  onChanged,
  onReload,
  onClose,
}: {
  contacts: readonly EmailContact[]
  groups: readonly EmailGroupWithMembers[]
  contactsStatus: EmailLoadStatus
  contactsError: string | null
  groupsStatus: EmailLoadStatus
  groupsError: string | null
  activeContactId: string | null
  activeGroupId: string | null
  onSelectContact: (contact: EmailContact) => void
  onSelectGroup: (group: EmailGroupWithMembers) => void
  onEditContact: (contact: EmailContact) => void
  onEditGroup: (group: EmailGroupWithMembers) => void
  onSelectStarredMessages: () => void
  onNewContact: () => void
  onNewGroup: () => void
  onManage: () => void
  onChanged: () => void
  onReload: () => void
  onClose: () => void
}): { favorites: ReactNode, contacts: ReactNode, groups: ReactNode } {
  return {
    favorites: (
      <EmailFavoritesTab
        contacts={contacts}
        groups={groups}
        activeContactId={activeContactId}
        activeGroupId={activeGroupId}
        onSelectContact={onSelectContact}
        onSelectGroup={onSelectGroup}
        onSelectStarredMessages={onSelectStarredMessages}
        onEditContact={onEditContact}
        onEditGroup={onEditGroup}
        onManage={onManage}
        onChanged={onChanged}
        onReload={onReload}
        onClose={onClose}
      />
    ),
    contacts: (
      <EmailContactsTab
        contacts={contacts}
        contactsStatus={contactsStatus}
        contactsError={contactsError}
        activeContactId={activeContactId}
        onSelectContact={onSelectContact}
        onNewContact={onNewContact}
        onEditContact={onEditContact}
        onManage={onManage}
        onChanged={onChanged}
        onReload={onReload}
        onClose={onClose}
      />
    ),
    groups: (
      <EmailGroupsTab
        groups={groups}
        groupsStatus={groupsStatus}
        groupsError={groupsError}
        activeGroupId={activeGroupId}
        onSelectGroup={onSelectGroup}
        onSelectContact={onSelectContact}
        onNewGroup={onNewGroup}
        onEditGroup={onEditGroup}
        onEditContact={onEditContact}
        onManage={onManage}
        onChanged={onChanged}
        onReload={onReload}
        onClose={onClose}
      />
    ),
  }
}