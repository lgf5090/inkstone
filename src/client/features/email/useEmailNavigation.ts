import type { EmailAccount, EmailSummary } from '@shared/email/model'
import { navigateToAddress, navigateToPath } from '../../lib/app-history'
import type { EmailComposeMode } from './email-address'
import { emailFolderPath, emailSearchPath } from './email-address'
import { emailTagSearchQuery } from './email-org'

export interface EmailNavigation {
  goList: () => void
  openSummary: (summary: EmailSummary) => void
  compose: (mode: EmailComposeMode) => void
  editDraft: (draftId: string) => void
  cancelCompose: () => void
  openSearch: (searchQuery: string) => void
  selectTag: (name: string) => void
}

function searchMessageAddress(
  accountId: string,
  query: string,
  messageId: string,
  contactId?: string | null,
): { path: string; search: string } {
  return {
    path: `/email/accounts/${encodeURIComponent(accountId)}/search`,
    search: `q=${encodeURIComponent(query)}&message=${encodeURIComponent(messageId)}${contactId ? `&contact=${encodeURIComponent(contactId)}` : ''}`,
  }
}

/** Folder and search URLs for the mailbox page; every handler ends in a client-side navigation. */
export function useEmailNavigation({
  account,
  folderId,
  query,
  searchMode,
  messageId,
  selectedMessage,
  activeContactId,
}: {
  account: EmailAccount
  folderId: string | null
  query: string
  searchMode: boolean
  messageId: string | null
  selectedMessage: EmailSummary | null
  activeContactId: string | null
}): EmailNavigation {
  const goList = (): void => {
    if (searchMode) {
      navigateToAddress(
        `/email/accounts/${encodeURIComponent(account.id)}/search`,
        `q=${encodeURIComponent(query)}`,
      )
      return
    }
    navigateToPath(emailFolderPath(account.id, folderId ?? 'inbox'))
  }

  const openSummary = (summary: EmailSummary): void => {
    if (searchMode) {
      const target = searchMessageAddress(account.id, query, summary.id, activeContactId)
      navigateToAddress(target.path, target.search)
      return
    }
    navigateToAddress(
      emailFolderPath(account.id, folderId ?? summary.folderId ?? 'inbox'),
      `message=${encodeURIComponent(summary.id)}`,
    )
  }

  const compose = (mode: EmailComposeMode): void => {
    const base = emailFolderPath(account.id, selectedMessage?.folderId ?? folderId ?? 'inbox')
    const params = new URLSearchParams({ compose: mode })
    if (messageId) params.set('message', messageId)
    navigateToAddress(base, params.toString())
  }

  const editDraft = (draftId: string): void => {
    navigateToAddress(emailFolderPath(account.id, 'draft'), `compose=new&draft=${encodeURIComponent(draftId)}`)
  }

  const cancelCompose = (): void => {
    if (messageId) {
      navigateToAddress(
        emailFolderPath(account.id, selectedMessage?.folderId ?? folderId ?? 'inbox'),
        `message=${encodeURIComponent(messageId)}`,
      )
    } else {
      goList()
    }
  }

  const openSearch = (searchQuery: string): void => {
    const target = emailSearchPath(account.id, searchQuery)
    const cut = target.indexOf('?')
    navigateToAddress(cut < 0 ? target : target.slice(0, cut), cut < 0 ? '' : target.slice(cut + 1))
  }

  const selectTag = (name: string): void => {
    openSearch(emailTagSearchQuery(name))
  }

  return { goList, openSummary, compose, editDraft, cancelCompose, openSearch, selectTag }
}
