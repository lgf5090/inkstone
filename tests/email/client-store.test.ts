// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EmailAccount, EmailFolder, EmailInboxSettings, EmailMessage, EmailSummary, EmailTag } from '@shared/email/model'
import { EMAIL_INBOX_DEFAULTS } from '@shared/email/model'
import type { EmailSavedSearch } from '@shared/email/searches'
import { api } from '../../src/client/lib/api'
import { useEmailStore } from '../../src/client/features/email/store'

const original = useEmailStore.getState()

function message(patch: Partial<EmailMessage> = {}): EmailMessage {
  return {
    id: 'm1',
    folderId: 'inbox',
    subject: 'Quarterly report',
    sender: 'Ada <ada@example.com>',
    recipient: 'me@example.com',
    cc: null,
    bcc: null,
    date: '2026-01-01T10:00:00.000Z',
    read: false,
    starred: false,
    threadId: 't1',
    threadCount: 1,
    snippet: 'The numbers are ready.',
    body: '<p>The numbers are ready.</p>',
    bodySource: null,
    inReplyTo: null,
    references: [],
    messageId: null,
    rawHeaders: [],
    attachments: [],
    ...patch,
  }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason: unknown) => void } {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

function folder(patch: Partial<EmailFolder> = {}): EmailFolder {
  return {
    id: 'inbox',
    name: 'Inbox',
    isDeletable: false,
    unreadCount: 1,
    totalCount: 1,
    parentId: null,
    color: null,
    sortOrder: 0,
    ...patch,
  }
}

beforeEach(() => {
  useEmailStore.setState(original, true)
})

afterEach(() => {
  vi.restoreAllMocks()
  useEmailStore.setState(original, true)
})

describe('the mailbox store', () => {
  it('applies a star immediately and rolls it back when the write fails', async () => {
    const row = message()
    useEmailStore.setState({
      accountId: 'a1',
      messages: [row],
      total: 1,
      selectedId: row.id,
      selectedMessage: row,
      thread: [row],
      listStatus: 'ready',
    })
    const update = vi.spyOn(api.email, 'updateEmail').mockResolvedValue({ ...row, starred: true })
    const applied = useEmailStore.getState().toggleStar('a1', row.id)
    expect(useEmailStore.getState().messages[0]!.starred).toBe(true)
    expect(useEmailStore.getState().selectedMessage!.starred).toBe(true)
    await expect(applied).resolves.toBe(true)
    expect(update).toHaveBeenCalledWith('a1', row.id, { starred: true })

    useEmailStore.setState({
      accountId: 'a1',
      messages: [row],
      total: 1,
      selectedId: row.id,
      selectedMessage: row,
      thread: [row],
      listStatus: 'ready',
      actionError: null,
    })
    update.mockRejectedValueOnce(new Error('network down'))
    const failed = useEmailStore.getState().toggleStar('a1', row.id)
    expect(useEmailStore.getState().messages[0]!.starred).toBe(true)
    await expect(failed).resolves.toBe(false)
    expect(useEmailStore.getState().messages[0]!.starred).toBe(false)
    expect(useEmailStore.getState().actionError).toBe('network down')
  })

  it.each([
    {
      name: 'markThreadRead',
      start: (row: EmailMessage) => {
        const pending = deferred<void>()
        vi.spyOn(api.email, 'markThreadRead').mockReturnValue(pending.promise)
        return { pending, run: () => useEmailStore.getState().markThreadRead('a1', row) }
      },
    },
    {
      name: 'setRead',
      start: (row: EmailMessage) => {
        const pending = deferred<EmailMessage>()
        vi.spyOn(api.email, 'updateEmail').mockReturnValue(pending.promise)
        return { pending, run: () => useEmailStore.getState().setRead('a1', row.id, true) }
      },
    },
    {
      name: 'toggleStar',
      start: (row: EmailMessage) => {
        const pending = deferred<EmailMessage>()
        vi.spyOn(api.email, 'updateEmail').mockReturnValue(pending.promise)
        return { pending, run: () => useEmailStore.getState().toggleStar('a1', row.id) }
      },
    },
    {
      name: 'toggleImportant',
      start: (row: EmailMessage) => {
        const pending = deferred<EmailMessage>()
        vi.spyOn(api.email, 'updateEmail').mockReturnValue(pending.promise)
        return { pending, run: () => useEmailStore.getState().toggleImportant('a1', row.id) }
      },
    },
    {
      name: 'muteThread',
      start: (row: EmailMessage) => {
        const pending = deferred<void>()
        vi.spyOn(api.email, 'muteThread').mockReturnValue(pending.promise)
        return { pending, run: () => useEmailStore.getState().muteThread('a1', row.threadId!, true) }
      },
    },
    {
      name: 'moveMessage',
      start: (row: EmailMessage) => {
        const pending = deferred<void>()
        vi.spyOn(api.email, 'moveEmail').mockReturnValue(pending.promise)
        return { pending, run: () => useEmailStore.getState().moveMessage('a1', row.id, 'archive') }
      },
    },
    {
      name: 'deleteMessage',
      start: (row: EmailMessage) => {
        const pending = deferred<void>()
        vi.spyOn(api.email, 'deleteEmail').mockReturnValue(pending.promise)
        return { pending, run: () => useEmailStore.getState().deleteMessage('a1', row.id) }
      },
    },
  ])('does not roll $name state back after switching accounts', async ({ start }) => {
    const row = message()
    useEmailStore.setState({
      accountId: 'a1',
      folderId: 'inbox',
      messages: [row],
      total: 1,
      trash: [row],
      trashTotal: 1,
      selectedId: row.id,
      selectedMessage: row,
      thread: [row],
      folders: [folder()],
      selectedIds: new Set([row.id]),
      selectionAnchorId: row.id,
      actionError: null,
    })
    const { pending, run } = start(row)
    const applied = run()
    const other = message({ id: 'other', read: true, starred: true, important: true, muted: true })
    useEmailStore.setState({
      accountId: 'b1',
      folderId: 'sent',
      messages: [other],
      total: 7,
      trash: [],
      trashTotal: 0,
      selectedId: other.id,
      selectedMessage: other,
      thread: [other],
      folders: [folder({ id: 'sent', unreadCount: 0, totalCount: 7 })],
      selectedIds: new Set([other.id]),
      selectionAnchorId: other.id,
    })
    const beforeFailure = useEmailStore.getState()
    pending.reject(new Error('account A failed'))
    await expect(applied).resolves.toBe(false)
    expect(useEmailStore.getState()).toEqual(beforeFailure)
  })

  it('does not let an older failed mutation roll back a newer request', async () => {
    const first = message({ id: 'm1' })
    const second = message({ id: 'm2' })
    const older = deferred<EmailMessage>()
    const newer = deferred<EmailMessage>()
    vi.spyOn(api.email, 'updateEmail')
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise)
    useEmailStore.setState({ accountId: 'a1', messages: [first, second], total: 2 })
    const olderApplied = useEmailStore.getState().setRead('a1', first.id, true)
    const newerApplied = useEmailStore.getState().setRead('a1', second.id, true)
    older.reject(new Error('older request failed'))
    await expect(olderApplied).resolves.toBe(false)
    expect(useEmailStore.getState().messages).toEqual([first, { ...second, read: true }])
    expect(useEmailStore.getState().actionError).toBe('older request failed')
    newer.reject(new Error('newer request failed'))
    await expect(newerApplied).resolves.toBe(false)
    expect(useEmailStore.getState().messages).toEqual([
      first,
      second,
    ])
    expect(useEmailStore.getState().actionError).toBe('newer request failed')
  })

  it('does not roll an old A mutation back after switching A, B, then A again', async () => {
    const row = message()
    const pending = deferred<EmailMessage>()
    vi.spyOn(api.email, 'updateEmail').mockReturnValue(pending.promise)
    vi.spyOn(api.email, 'listEmails').mockResolvedValue({ emails: [], totalCount: 0 })
    useEmailStore.setState({ accountId: 'a1', messages: [row], total: 1 })
    const applied = useEmailStore.getState().setRead('a1', row.id, true)
    await useEmailStore.getState().loadList('b1', 'inbox')
    const current = message({ id: 'current', read: false })
    await useEmailStore.getState().loadList('a1', 'inbox')
    useEmailStore.setState({ accountId: 'a1', messages: [current], total: 1 })
    const beforeFailure = useEmailStore.getState()
    pending.reject(new Error('old A request failed'))
    await expect(applied).resolves.toBe(false)
    expect(useEmailStore.getState()).toEqual(beforeFailure)
  })

  it('ignores a successful update from an account that is no longer active', async () => {
    const row = message()
    const pending = deferred<EmailMessage>()
    vi.spyOn(api.email, 'updateEmail').mockReturnValue(pending.promise)
    useEmailStore.setState({ accountId: 'a1', messages: [row], total: 1 })
    const applied = useEmailStore.getState().setRead('a1', row.id, true)
    const other = message({ id: 'other', read: false })
    useEmailStore.setState({ accountId: 'b1', messages: [other], total: 1 })
    const beforeResponse = useEmailStore.getState()
    pending.resolve({ ...row, read: false })
    await expect(applied).resolves.toBe(true)
    expect(useEmailStore.getState()).toEqual(beforeResponse)
  })

  it('deletes a draft that exists only inside the open thread', async () => {
    const inbound = message({ id: 'm1' })
    const draft = message({ id: 'd1', folderId: 'draft', threadId: 't1' })
    useEmailStore.setState({
      messages: [inbound],
      total: 1,
      selectedId: inbound.id,
      selectedMessage: inbound,
      thread: [inbound, draft],
      listStatus: 'ready',
    })
    const remove = vi.spyOn(api.email, 'deleteEmail').mockResolvedValue(undefined)
    await expect(useEmailStore.getState().deleteMessage('a1', 'd1')).resolves.toBe(true)
    expect(remove).toHaveBeenCalledWith('a1', 'd1', false)
  })

  it('ignores a stale list answer that arrives after a newer one', async () => {
    const first = deferred<{ emails: EmailSummary[]; totalCount: number }>()
    const second = deferred<{ emails: EmailSummary[]; totalCount: number }>()
    const list = vi.spyOn(api.email, 'listEmails')
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    const firstLoad = useEmailStore.getState().loadList('a1', 'inbox')
    const secondLoad = useEmailStore.getState().loadList('a1', 'sent')
    second.resolve({ emails: [message({ id: 'new', folderId: 'sent' })], totalCount: 1 })
    await secondLoad
    expect(useEmailStore.getState().messages[0]!.id).toBe('new')
    first.resolve({ emails: [message({ id: 'old' })], totalCount: 1 })
    await firstLoad
    expect(useEmailStore.getState().messages[0]!.id).toBe('new')
    expect(useEmailStore.getState().folderId).toBe('sent')
    expect(list).toHaveBeenCalledTimes(2)
  })

  it('toggles, ranges, selects all and clears the batch selection', () => {
    const rows = [
      message({ id: 'm1' }),
      message({ id: 'm2' }),
      message({ id: 'm3' }),
    ]
    useEmailStore.setState({ messages: rows })
    const state = useEmailStore.getState()
    state.toggleSelected('m1')
    state.toggleSelected('m3')
    expect([...useEmailStore.getState().selectedIds]).toEqual(['m1', 'm3'])
    state.selectRange('m2')
    expect([...useEmailStore.getState().selectedIds].sort()).toEqual(['m1', 'm2', 'm3'])
    state.toggleSelected('m2')
    expect([...useEmailStore.getState().selectedIds].sort()).toEqual(['m1', 'm3'])
    state.selectAll(['m1', 'm2', 'm3'], true)
    expect([...useEmailStore.getState().selectedIds].sort()).toEqual(['m1', 'm2', 'm3'])
    state.selectAll(['m1', 'm2', 'm3'], false)
    expect(useEmailStore.getState().selectedIds.size).toBe(0)
    state.toggleSelected('m1')
    state.clearSelection()
    expect(useEmailStore.getState().selectedIds.size).toBe(0)
    expect(useEmailStore.getState().selectionAnchorId).toBeNull()
  })

  it('sends the selected ids once and refreshes the list after a batch action', async () => {
    const rows = [message({ id: 'm1' }), message({ id: 'm2' })]
    useEmailStore.setState({
      messages: rows,
      total: rows.length,
      accountId: 'a1',
      folderId: 'inbox',
      listMode: 'folder',
      page: 1,
      listStatus: 'ready',
      selectedIds: new Set(['m1', 'm2']),
      selectionAnchorId: 'm2',
    })
    const batch = vi.spyOn(api.email, 'batchEmails').mockResolvedValue({ updated: 2 })
    const folders = vi.spyOn(api.email, 'listFolders').mockResolvedValue([])
    const list = vi.spyOn(api.email, 'listEmails').mockResolvedValue({
      emails: rows.map((row) => ({ ...row, read: true })),
      totalCount: 2,
    })

    await expect(useEmailStore.getState().batchEmails('a1', 'read')).resolves.toBe(true)
    expect(batch).toHaveBeenCalledWith('a1', { ids: ['m1', 'm2'], action: 'read' })
    expect(useEmailStore.getState().selectedIds.size).toBe(0)
    expect(useEmailStore.getState().selectionAnchorId).toBeNull()
    expect(folders).toHaveBeenCalledWith('a1')
    expect(list).toHaveBeenCalledWith('a1', {
      folder: 'inbox',
      page: 1,
      limit: 25,
      threaded: 'true',
    }, expect.anything())
    expect(useEmailStore.getState().messages.every((row) => row.read)).toBe(true)
  })

  it('undoes batches through the server endpoint and refreshes the list', async () => {
    useEmailStore.setState({
      accountId: 'a1',
      folderId: 'inbox',
      listMode: 'folder',
      page: 1,
      listStatus: 'ready',
    })
    const undoTokens = ['token-1', 'token-2']
    const undo = vi.spyOn(api.email, 'undoEmails').mockResolvedValue({ restored: 2 })
    const listFolders = vi.spyOn(api.email, 'listFolders').mockResolvedValue([])
    const listEmails = vi.spyOn(api.email, 'listEmails').mockResolvedValue({ emails: [], totalCount: 0 })
    await expect(useEmailStore.getState().undoEmails('a1', undoTokens)).resolves.toBe(true)
    expect(undo).toHaveBeenCalledWith('a1', { tokens: undoTokens })
    expect(listFolders).toHaveBeenCalledWith('a1')
    expect(listEmails).toHaveBeenCalled()
  })

  it('collects one server undo token per chunk for a cross-page move', async () => {
    const ids = Array.from({ length: 101 }, (_, index) => `m${index}`)
    useEmailStore.setState({
      accountId: 'a1',
      folderId: 'inbox',
      listMode: 'folder',
      page: 1,
      listStatus: 'ready',
      selectedIds: new Set(ids),
      selectionAnchorId: ids[0]!,
    })
    const batch = vi.spyOn(api.email, 'batchEmails')
      .mockResolvedValueOnce({ updated: 100, undoToken: 'token-chunk-1' })
      .mockResolvedValueOnce({ updated: 1, undoToken: 'token-chunk-2' })
    vi.spyOn(api.email, 'listFolders').mockResolvedValue([])
    vi.spyOn(api.email, 'listEmails').mockResolvedValue({ emails: [], totalCount: 0 })

    await expect(useEmailStore.getState().batchEmailsWithUndo('a1', 'archive', undefined, ids)).resolves.toEqual({
      updated: 101,
      undoTokens: ['token-chunk-1', 'token-chunk-2'],
    })
    expect(batch).toHaveBeenCalledTimes(2)
    expect(batch.mock.calls[0]?.[1]).toEqual({ ids: ids.slice(0, 100), action: 'archive' })
    expect(batch.mock.calls[1]?.[1]).toEqual({ ids: ids.slice(100), action: 'archive' })
  })

  it('resolves a cross-page selection with the active list filters', async () => {
    const account: EmailAccount = {
      id: 'a1',
      address: 'owner@example.com',
      displayName: 'Owner',
      settings: { inbox: { threadView: true, readOnOpen: 'thread', undoSeconds: 9, trashRetentionDays: 30, shortcuts: true } },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
    useEmailStore.setState({
      accountId: 'a1',
      accounts: [account],
      listMode: 'folder',
      folderId: 'inbox',
      searchQuery: '',
      readFilter: 'unread',
      focusFilter: 'focused',
      selectedIds: new Set(['m1']),
      selectionAnchorId: 'm1',
    })
    const match = vi.spyOn(api.email, 'matchEmails').mockResolvedValue({ ids: ['m2', 'm3'], totalCount: 4, capped: true })
    await expect(useEmailStore.getState().collectMatchingIds('a1', 500)).resolves.toEqual({ ids: ['m2', 'm3'], totalCount: 4, capped: true })
    expect(match).toHaveBeenCalledWith('a1', {
      scope: {
        mode: 'folder',
        folderId: 'inbox',
        readFilter: 'unread',
        focusFilter: 'focused',
        threaded: true,
      },
      limit: 500,
    })

    useEmailStore.setState({ listMode: 'search', searchQuery: 'Invoice is:unread' })
    await useEmailStore.getState().collectMatchingIds('a1', 100)
    expect(match).toHaveBeenLastCalledWith('a1', {
      scope: { mode: 'search', query: 'Invoice is:unread' },
      limit: 100,
    })
  })

  it('clears the batch selection when the visible filters change', () => {
    useEmailStore.setState({ selectedIds: new Set(['m1']), selectionAnchorId: 'm1', readFilter: 'all', focusFilter: 'all' })
    useEmailStore.getState().setReadFilter('unread')
    expect(useEmailStore.getState().selectedIds.size).toBe(0)
    useEmailStore.setState({ selectedIds: new Set(['m2']), selectionAnchorId: 'm2' })
    useEmailStore.getState().setFocusFilter('focused')
    expect(useEmailStore.getState().selectedIds.size).toBe(0)
  })

  it('keeps the batch selection and reports a failed batch action', async () => {
    const rows = [message({ id: 'm1' })]
    useEmailStore.setState({
      messages: rows,
      accountId: 'a1',
      folderId: 'inbox',
      selectedIds: new Set(['m1']),
      selectionAnchorId: 'm1',
      actionError: null,
    })
    vi.spyOn(api.email, 'batchEmails').mockRejectedValue(new Error('network down'))
    await expect(useEmailStore.getState().batchEmails('a1', 'star')).resolves.toBe(false)
    expect([...useEmailStore.getState().selectedIds]).toEqual(['m1'])
    expect(useEmailStore.getState().actionError).toBe('network down')
  })

  it('passes the target folder when moving a batch', async () => {
    useEmailStore.setState({
      messages: [message({ id: 'm1' })],
      accountId: 'a1',
      folderId: 'inbox',
      selectedIds: new Set(['m1']),
    })
    const batch = vi.spyOn(api.email, 'batchEmails').mockResolvedValue({ updated: 1 })
    vi.spyOn(api.email, 'listFolders').mockResolvedValue([])
    vi.spyOn(api.email, 'listEmails').mockResolvedValue({ emails: [], totalCount: 0 })
    await expect(useEmailStore.getState().batchEmails('a1', 'move', 'archive')).resolves.toBe(true)
    expect(batch).toHaveBeenCalledWith('a1', { ids: ['m1'], action: 'move', folderId: 'archive' })
  })
})

describe('the mailbox refresh', () => {
  it('ignores the first A folder response after loading A, B, then A again', async () => {
    const older = deferred<EmailFolder[]>()
    const other = deferred<EmailFolder[]>()
    const current = deferred<EmailFolder[]>()
    vi.spyOn(api.email, 'listFolders')
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(other.promise)
      .mockReturnValueOnce(current.promise)
    const olderLoad = useEmailStore.getState().loadFolders('a1')
    const otherLoad = useEmailStore.getState().loadFolders('b1')
    const currentLoad = useEmailStore.getState().loadFolders('a1')
    other.resolve([folder({ id: 'b-folder', name: 'B' })])
    await otherLoad
    current.resolve([folder({ id: 'a-current', name: 'Current A' })])
    await currentLoad
    older.resolve([folder({ id: 'a-old', name: 'Old A' })])
    await olderLoad
    expect(useEmailStore.getState().folders.map((entry) => entry.id)).toEqual(['a-current'])
    expect(useEmailStore.getState().foldersAccountId).toBe('a1')
    expect(useEmailStore.getState().foldersStatus).toBe('ready')
  })

  it('ignores the first A tag response after loading A, B, then A again', async () => {
    const older = deferred<EmailTag[]>()
    const other = deferred<EmailTag[]>()
    const current = deferred<EmailTag[]>()
    vi.spyOn(api.email, 'listTags')
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(other.promise)
      .mockReturnValueOnce(current.promise)
    const olderLoad = useEmailStore.getState().loadTags('a1')
    const otherLoad = useEmailStore.getState().loadTags('b1')
    const currentLoad = useEmailStore.getState().loadTags('a1')
    other.resolve([{ id: 'b-tag', name: 'B', color: null, count: 1 }])
    await otherLoad
    current.resolve([{ id: 'a-current', name: 'Current A', color: null, count: 2 }])
    await currentLoad
    older.resolve([{ id: 'a-old', name: 'Old A', color: null, count: 3 }])
    await olderLoad
    expect(useEmailStore.getState().tags.map((entry) => entry.id)).toEqual(['a-current'])
    expect(useEmailStore.getState().tagsAccountId).toBe('a1')
    expect(useEmailStore.getState().tagsStatus).toBe('ready')
  })

  it('ignores the first A saved-search response after loading A, B, then A again', async () => {
    const older = deferred<EmailSavedSearch[]>()
    const other = deferred<EmailSavedSearch[]>()
    const current = deferred<EmailSavedSearch[]>()
    vi.spyOn(api.email, 'listSearches')
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(other.promise)
      .mockReturnValueOnce(current.promise)
    const olderLoad = useEmailStore.getState().loadSearches('a1')
    const otherLoad = useEmailStore.getState().loadSearches('b1')
    const currentLoad = useEmailStore.getState().loadSearches('a1')
    other.resolve([{ id: 'b-search', name: 'B', query: 'B', createdAt: '2026-01-01T00:00:00.000Z' }])
    await otherLoad
    current.resolve([{ id: 'a-current', name: 'Current A', query: 'current', createdAt: '2026-01-01T00:00:00.000Z' }])
    await currentLoad
    older.resolve([{ id: 'a-old', name: 'Old A', query: 'old', createdAt: '2026-01-01T00:00:00.000Z' }])
    await olderLoad
    expect(useEmailStore.getState().searches.map((entry) => entry.id)).toEqual(['a-current'])
    expect(useEmailStore.getState().searchesAccountId).toBe('a1')
    expect(useEmailStore.getState().searchesStatus).toBe('ready')
  })

  it('reloads folders, tags, and saved searches together', async () => {
    vi.spyOn(api.email, 'listFolders').mockResolvedValue([])
    vi.spyOn(api.email, 'listTags').mockResolvedValue([{ id: 't1', name: 'ai/demo', color: null, count: 1 }])
    vi.spyOn(api.email, 'listSearches').mockResolvedValue([{ id: 's1', name: 'AI Q4', query: 'Q4', createdAt: '2026-01-01T00:00:00.000Z' }])
    vi.spyOn(api.email, 'listEmails').mockResolvedValue({ emails: [], totalCount: 0 })
    useEmailStore.setState({ accountId: 'a1', folderId: 'inbox', listMode: 'folder' })
    await useEmailStore.getState().refresh()
    expect(useEmailStore.getState().tags.map((tag) => tag.name)).toEqual(['ai/demo'])
    expect(useEmailStore.getState().searches.map((search) => search.name)).toEqual(['AI Q4'])
  })

  it('keeps polling to folders and the current list', async () => {
    const folders = vi.spyOn(api.email, 'listFolders').mockResolvedValue([])
    const list = vi.spyOn(api.email, 'listEmails').mockResolvedValue({ emails: [], totalCount: 0 })
    const tags = vi.spyOn(api.email, 'listTags').mockResolvedValue([])
    const searches = vi.spyOn(api.email, 'listSearches').mockResolvedValue([])
    const contacts = vi.spyOn(api.email, 'listContacts').mockResolvedValue([])
    const scheduled = vi.spyOn(api.email, 'listScheduledSends').mockResolvedValue({ items: [], nextCursor: null })
    useEmailStore.setState({ accountId: 'a1', folderId: 'inbox', listMode: 'folder', scheduledAccountId: null })

    await useEmailStore.getState().pollRefresh()

    expect(folders).toHaveBeenCalledTimes(1)
    expect(list).toHaveBeenCalledTimes(1)
    expect(tags).not.toHaveBeenCalled()
    expect(searches).not.toHaveBeenCalled()
    expect(contacts).not.toHaveBeenCalled()
    expect(scheduled).not.toHaveBeenCalled()
  })

  it('drops a superseded list request instead of reporting its abort as an error', async () => {
    const older = deferred<{ emails: EmailSummary[]; totalCount: number }>()
    vi.spyOn(api.email, 'listEmails')
      .mockReturnValueOnce(older.promise)
      .mockResolvedValueOnce({ emails: [], totalCount: 0 })
    useEmailStore.setState({ accountId: 'a1', listStatus: 'ready' })

    const olderLoad = useEmailStore.getState().loadList('a1', 'inbox')
    await useEmailStore.getState().loadList('a1', 'archive')
    older.reject(new DOMException('aborted', 'AbortError'))
    await olderLoad

    expect(useEmailStore.getState().listStatus).toBe('ready')
    expect(useEmailStore.getState().listError).toBeNull()
  })
})

describe('the inbox preferences', () => {
  function accountWith(inbox: Partial<EmailInboxSettings>): EmailAccount {
    return {
      id: 'a1',
      address: 'me@example.com',
      displayName: 'Me',
      settings: { inbox: { ...EMAIL_INBOX_DEFAULTS, ...inbox } },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
  }

  it('splits a cross-page batch into requests the route accepts', async () => {
    const ids = Array.from({ length: 150 }, (_, index) => `m${index}`)
    const batch = vi.spyOn(api.email, 'batchEmails').mockResolvedValue({ updated: 100 })
    vi.spyOn(api.email, 'listEmails').mockResolvedValue({ emails: [], totalCount: 0 })

    expect(await useEmailStore.getState().batchEmails('a1', 'read', undefined, ids)).toBe(true)

    expect(batch).toHaveBeenCalledTimes(2)
    expect(batch.mock.calls[0]?.[1].ids).toHaveLength(100)
    expect(batch.mock.calls[1]?.[1].ids).toHaveLength(50)
  })

  it('batch organizes 100 messages in one request and keeps failed ids selected', async () => {
    const ids = Array.from({ length: 100 }, (_, index) => `m${index}`)
    const refresh = vi.fn().mockResolvedValue(undefined)
    const loadTags = vi.fn().mockResolvedValue(undefined)
    useEmailStore.setState({ refresh, loadTags, tags: [{ id: 't1', name: 'work', color: null, count: 0 }] })
    const batch = vi.spyOn(api.email, 'batchOrganizeEmails').mockResolvedValue({
      updated: 99,
      failedIds: ['m99'],
    })

    const tagged = await useEmailStore.getState().tagEmails('a1', ids, 't1')
    expect(tagged).toBe(false)
    expect(batch).toHaveBeenCalledTimes(1)
    expect(batch).toHaveBeenCalledWith('a1', { ids, action: 'tag', tagId: 't1' })
    expect(loadTags).toHaveBeenCalledTimes(1)
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(useEmailStore.getState().selectedIds).toEqual(new Set(['m99']))
    expect(useEmailStore.getState().actionError).toBeTruthy()

    batch.mockClear()
    refresh.mockClear()
    batch.mockResolvedValue({ updated: 100, failedIds: [] })
    expect(await useEmailStore.getState().setEmailsImportant('a1', ids, true)).toBe(true)
    expect(batch).toHaveBeenCalledTimes(1)
    expect(batch).toHaveBeenCalledWith('a1', { ids, action: 'important' })
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(useEmailStore.getState().selectedIds.size).toBe(0)

    batch.mockClear()
    refresh.mockClear()
    const until = '2026-12-23T10:00:00.000Z'
    batch.mockResolvedValue({ updated: 100, failedIds: [] })
    expect(await useEmailStore.getState().snoozeEmails('a1', ids, until)).toBe(true)
    expect(batch).toHaveBeenCalledTimes(1)
    expect(batch).toHaveBeenCalledWith('a1', { ids, action: 'snooze', until })
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('asks for an ungrouped list when the conversation view is off', async () => {    useEmailStore.setState({ accounts: [accountWith({ threadView: false })] })
    const list = vi.spyOn(api.email, 'listEmails').mockResolvedValue({ emails: [], totalCount: 0 })
    await useEmailStore.getState().loadList('a1', 'inbox')
    expect(list.mock.calls[0]?.[1]).toMatchObject({ threaded: 'false' })
  })

  it('leaves the read flag alone when read-on-open is off', async () => {
    useEmailStore.setState({ accounts: [accountWith({ readOnOpen: 'never' })] })
    vi.spyOn(api.email, 'getEmail').mockResolvedValue(message())
    vi.spyOn(api.email, 'getThread').mockResolvedValue([message()])
    const update = vi.spyOn(api.email, 'updateEmail')
    const threadRead = vi.spyOn(api.email, 'markThreadRead')
    await useEmailStore.getState().openMessage('a1', 'm1')
    expect(update).not.toHaveBeenCalled()
    expect(threadRead).not.toHaveBeenCalled()
    expect(useEmailStore.getState().selectedMessage?.read).toBe(false)
  })

  it('clears only the opened message when read-on-open says message', async () => {
    useEmailStore.setState({
      accounts: [accountWith({ readOnOpen: 'message' })],
      messages: [{
        id: 'm1',
        folderId: 'inbox',
        subject: 'Quarterly report',
        sender: 'Ada <ada@example.com>',
        recipient: 'me@example.com',
        date: '2026-01-01T10:00:00.000Z',
        read: false,
        starred: false,
        threadId: 't1',
        threadCount: 1,
        snippet: '',
        hasAttachment: false,
      } as EmailSummary],
    })
    vi.spyOn(api.email, 'getEmail').mockResolvedValue(message())
    vi.spyOn(api.email, 'getThread').mockResolvedValue([message(), message({ id: 'm2' })])
    const update = vi.spyOn(api.email, 'updateEmail').mockResolvedValue(message({ id: 'm1', read: true }))
    const threadRead = vi.spyOn(api.email, 'markThreadRead')
    await useEmailStore.getState().openMessage('a1', 'm1')
    expect(threadRead).not.toHaveBeenCalled()
    expect(update).toHaveBeenCalledWith('a1', 'm1', { read: true })
  })
})
