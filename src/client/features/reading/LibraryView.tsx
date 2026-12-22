/**
 * The shelf.
 *
 * What a reader looks for on a bookshelf is the cover and where they stopped, so the card is a cover
 * first and a caption second (see `ShelfCard`). The shelf itself is per device — see
 * `store/library.ts` for why the files cannot live on the server — so the export/import pair here is
 * what carries a reader's marks and positions to another machine.
 */
import { Z_INDEX } from '../../lib/z-index'
import { useMemo, useRef, useState, type DragEvent } from 'react'
import { CheckSquare, Download, FolderInput, Globe, Maximize2, MessageSquareQuote, Pencil, Star, Trash2, Upload } from 'lucide-react'
import { Button } from '../../components/primitives'
import { Menu, confirm, prompt, submenuFor, useContextMenu, type MenuItem } from '../../components/overlay'
import { t } from '../../lib/i18n'
import { navigateToPath } from '../../lib/app-history'
import { useNotes } from '../../store/notes'
import { useUi } from '../../store/ui'
import { useLibrary } from './store/library'
import { useReadingPage } from './page-context'
import { hasBookExtension } from './engine/book-import'
import { parseRemoteBookUrl } from './engine/remote-import'
import { downloadAsBlob } from '../../lib/transfer'
import { api } from '../../lib/api'
import { IDLE_SYNC } from './store/cloud'
import { stoppedAtLabel } from './position'
import { dropBookHandle } from './reader/useEpubHandle'
import { ShelfCard } from './ShelfCard'
import { ShelfRow } from './ShelfRow'
import { ShelfGroups } from './ShelfGroups'
import { groupsHolding, sortGroups } from './book-groups'
import { SHELF_NARROW_QUERY, resolveShelfView } from './shelf-view'
import { useReaderSettings } from './store/reader-settings'
import { useMediaQuery } from '../../lib/hooks'
import { compileQuery, queryKeeps } from '../../lib/query-match'
import { usePinyinVersion } from '../../lib/pinyin'
import { cn } from '../../lib/cn'
import { SyncLine } from './SyncLine'
import { LibraryHeader } from './LibraryHeader'
import { EmptyShelf } from './EmptyShelf'
import { ShelfToolbar } from './ShelfToolbar'
import { BookMetadataModal } from './reader/BookMetadataModal'
import { OpdsImportModal } from './reader/OpdsImportModal'
import type { BookRecord, ImportFailure } from './types'

const FAILURE_KEYS = {
  format: 'reading.error_format',
  size: 'reading.error_size',
  corrupt: 'reading.error_corrupt',
  duplicate: 'reading.error_duplicate',
  storage: 'reading.error_storage',
} as const

const ACCEPT = '.epub,.pdf,.cbz,.txt,application/epub+zip,application/pdf,text/plain'

export function LibraryView() {
  const books = useLibrary((state) => state.books)
  const progress = useLibrary((state) => state.progress)
  const highlights = useLibrary((state) => state.highlights)
  const covers = useLibrary((state) => state.covers)
  const noteLinks = useLibrary((state) => state.notes)
  const addFiles = useLibrary((state) => state.addFiles)
  const removeBook = useLibrary((state) => state.removeBook)
  const renameBook = useLibrary((state) => state.renameBook)
  const markFinished = useLibrary((state) => state.markFinished)
  const exportLibrary = useLibrary((state) => state.exportLibrary)
  const shelfView = useReaderSettings((state) => state.shelfView)
  const updateSettings = useReaderSettings((state) => state.update)
  const narrow = useMediaQuery(SHELF_NARROW_QUERY)
  const groups = useLibrary((state) => state.groups)
  const moveBook = useLibrary((state) => state.moveBook)
  const addGroup = useLibrary((state) => state.addGroup)
  const coverFits = useReaderSettings((state) => state.coverFits)
  const setCoverFit = useReaderSettings((state) => state.update)
  const view = resolveShelfView(shelfView, narrow)
  const importLibrary = useLibrary((state) => state.importLibrary)
  const [dragging, setDragging] = useState(false)
  const [busy, setBusy] = useState(false)
  const [fetching, setFetching] = useState(false)
  const [active, setActive] = useState<BookRecord | null>(null)
  const [metadataBook, setMetadataBook] = useState<BookRecord | null>(null)
  const [opdsOpen, setOpdsOpen] = useState(false)
  const [shelfMenuAt, setShelfMenuAt] = useState<{ x: number; y: number } | null>(null)
  const [selectionMode, setSelectionMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const updateBookMetadata = useLibrary((state) => state.updateBookMetadata)
  const fileInput = useRef<HTMLInputElement>(null)
  const dataInput = useRef<HTMLInputElement>(null)
  const menu = useContextMenu()
  const toast = useUi((state) => state.toast)
  const assistantOpen = useUi((state) => state.assistantDockOpen)
  const toggleAssistant = useUi((state) => state.toggleAssistantDock)
  // The filter the shelf is showing is also what the assistant's page context reports, so it lives in
  // the shared reading page state rather than in this component's own `useState`.
  const query = useReadingPage((state) => state.shelfQuery)
  const setQuery = useReadingPage((state) => state.setShelfQuery)
  const filter = useReadingPage((state) => state.shelfFilter)
  const setFilter = useReadingPage((state) => state.setShelfFilter)
  const sort = useReadingPage((state) => state.shelfSort)
  const setSort = useReadingPage((state) => state.setShelfSort)
  const groupFilter = useReadingPage((state) => state.shelfGroupId)
  const setGroupFilter = useReadingPage((state) => state.setShelfGroupId)

  function openBookNote(noteId: string | undefined): void {
    if (!noteId) return
    navigateToPath('/notes')
    useUi.getState().openExplorer()
    void useNotes.getState().openNote(noteId)
  }

  const pinyinVersion = usePinyinVersion()
  const bookQuery = useMemo(() => compileQuery(query), [query])

  const visible = useMemo(() => {
    const list = books.filter((book) => queryKeeps(bookQuery, `${book.title} ${book.author} ${book.filename}`))
      .filter((book) => !groupFilter || (groups.find((one) => one.id === groupFilter)?.bookIds.includes(book.id) ?? false))
      .filter((book) => {
        const state = progress[book.id]
        if (filter === 'reading') return Boolean(state && !state.finishedAt && state.fraction > 0.005)
        if (filter === 'finished') return Boolean(state?.finishedAt)
        if (filter === 'marked') return (highlights[book.id]?.length ?? 0) > 0
        return true
      })
    const sorted = [...list]
    if (sort === 'title') sorted.sort((a, b) => a.title.localeCompare(b.title))
    else if (sort === 'author') sorted.sort((a, b) => (a.author ||
      a.title).localeCompare(b.author || b.title))
    else if (sort === 'added') sorted.sort((a, b) => b.addedAt - a.addedAt)
    else if (sort === 'progress') sorted.sort((a, b) => (progress[b.id]?.fraction ?? 0) - (progress[a.id]?.fraction ?? 0))
    else sorted.sort((a, b) => (progress[b.id]?.updatedAt ?? 0) - (progress[a.id]?.updatedAt ?? 0) || b.addedAt - a.addedAt)
    return sorted
  }, [bookQuery, books, filter, groupFilter, groups, highlights, pinyinVersion, progress, sort])

  const selectedBooks = useMemo(() => books.filter((book) => selectedIds.has(book.id)), [books, selectedIds])
  const allVisibleSelected = visible.length > 0 && visible.every((book) => selectedIds.has(book.id))

  function toggleSelection(id: string): void {
    setSelectedIds((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function selectVisible(checked: boolean): void {
    setSelectedIds((current) => {
      const next = new Set(current)
      for (const book of visible) {
        if (checked) next.add(book.id)
        else next.delete(book.id)
      }
      return next
    })
  }

  function closeSelection(): void {
    setSelectionMode(false)
    setSelectedIds(new Set())
  }

  function setBatchFinished(finished: boolean): void {
    for (const book of selectedBooks) markFinished(book.id, finished)
    toast({ title: t('reading.batch_updated_value0', { value0: selectedBooks.length }), tone: 'success' })
  }

  async function removeSelected(): Promise<void> {
    if (!selectedBooks.length) return
    const ok = await confirm({
      title: t('reading.remove_books_confirm_value0', { value0: selectedBooks.length }),
      description: t('reading.remove_books_confirm_hint'),
      confirmLabel: t('reading.remove'),
      tone: 'danger',
    })
    if (!ok) return
    for (const book of selectedBooks) {
      dropBookHandle(book.id)
      await removeBook(book.id)
    }
    closeSelection()
    toast({ title: t('reading.batch_removed_value0', { value0: selectedBooks.length }), tone: 'success' })
  }

  /** One book's facts, so the grid, the cover wall and the list cannot disagree about what they show. */
  function shelfProps(book: BookRecord) {
    return {
      book,
      coverUrl: covers[book.id] ?? book.coverUrl ?? undefined,
      fraction: progress[book.id]?.fraction ?? 0,
      finished: Boolean(progress[book.id]?.finishedAt),
      highlightCount: highlights[book.id]?.length ?? 0,
      noteCount: noteLinks.byBook[book.id] ? 1 : 0,
      lastReadAt: progress[book.id]?.updatedAt,
      stoppedAt: stoppedAtLabel(progress[book.id]?.position, book),
      groupNames: groupsHolding(groups, book.id).map((one) => one.name),
      coverFit: coverFits[book.id] ?? 'cover',
      onOpen: () => navigateToPath(`/reading/${encodeURIComponent(book.id)}`),
      onOpenNote: () => openBookNote(noteLinks.byBook[book.id]),
      selectionMode,
      selected: selectedIds.has(book.id),
      onSelect: () => toggleSelection(book.id),
      onMenu: (event: React.MouseEvent) => {
        setActive(book)
        menu.onContextMenu(event)
      },
    }
  }

  async function ingest(files: File[]): Promise<void> {
    const wanted = files.filter((file) => hasBookExtension(file.name) || ACCEPT.split(',').includes(file.type))
    const skipped = files.length - wanted.length
    if (!wanted.length) {
      if (skipped) toast({ title: t('reading.nothing_importable'), tone: 'warning' })
      return
    }
    setBusy(true)
    const result = await addFiles(wanted)
    setBusy(false)
    reportFailures(result.failed, skipped)
    if (result.added.length) {
      toast({
        title: t('reading.books_added_value0', { value0: result.added.length }),
        description: t('reading.library_is_local_hint'),
        tone: 'success',
      })
    }
  }

  function reportFailures(failed: ImportFailure[], skippedCount: number): void {
    if (!failed.length && !skippedCount) return
    const parts = failed.slice(0, 3).map((one) => `${one.filename}: ${t(FAILURE_KEYS[one.reason])}`)
    if (failed.length > 3) parts.push(t('reading.and_more_value0', { value0: failed.length - 3 }))
    if (skippedCount) parts.push(t('reading.skipped_not_books_value0', { value0: skippedCount }))
    toast({ title: t('reading.some_files_failed'), description: parts.join('\n'), tone: 'danger' })
  }

  function onDrop(event: DragEvent): void {
    event.preventDefault()
    setDragging(false)
    const files = Array.from(event.dataTransfer?.files ?? [])
    if (files.length) void ingest(files)
  }

  function menuFor(book: BookRecord): MenuItem[] {
    const state = progress[book.id]
    const memberOf = new Set(groupsHolding(groups, book.id).map((one) => one.id))
    const membership: MenuItem[] = sortGroups(groups).map((group) => ({
      id: `group-${group.id}`,
      label: group.name,
      checked: memberOf.has(group.id),
      onSelect: () => moveBook(group.id, book.id),
    }))
    membership.push({
      id: 'group-new',
      label: t('reading.new_group'),
      separatorBefore: membership.length > 0,
      onSelect: () => void newGroupFor(book),
    })
    return [
      {
        id: 'groups',
        label: t('reading.move_to_group'),
        icon: <FolderInput size={13} />,
        subItems: membership,
        submenu: submenuFor(membership, 200),
      },
      { id: 'open', label: t('reading.continue_reading'), onSelect: () => navigateToPath(`/reading/${encodeURIComponent(book.id)}`) },
      ...(noteLinks.byBook[book.id]
        ? [{ id: 'note', label: t('reading.open_note'), icon: <MessageSquareQuote size={13} />, onSelect: () => openBookNote(noteLinks.byBook[book.id]) }]
        : []),
      { id: 'rename', label: t('reading.rename_book'), icon: <Pencil size={13} />, onSelect: () => void rename(book) },
      { id: 'metadata', label: t('reading.edit_metadata'), icon: <Pencil size={13} />, onSelect: () => setMetadataBook(book) },
      {
        id: 'fit',
        label: coverFits[book.id] === 'contain' ? t('reading.cover_fill') : t('reading.cover_whole'),
        icon: <Maximize2 size={13} />,
        onSelect: () => setCoverFit('coverFits', {
          ...coverFits,
          [book.id]: coverFits[book.id] === 'contain' ? 'cover' : 'contain',
        }),
      },
      {
        id: 'finished',
        label: state?.finishedAt ? t('reading.mark_unfinished') : t('reading.mark_finished'),
        icon: <Star size={13} />,
        onSelect: () => markFinished(book.id, !state?.finishedAt),
      },
      {
        id: 'delete',
        label: t('reading.remove_book'),
        icon: <Trash2 size={13} />,
        tone: 'danger',
        separatorBefore: true,
        onSelect: () => void remove(book),
      },
    ]
  }

  /** The menu's own new-group flow: name it, then put this book straight into it. */
  async function newGroupFor(book: BookRecord): Promise<void> {
    const name = await prompt({ title: t('reading.new_group'), confirmLabel: t('reading.create_group') })
    if (name === null) return
    const answer = addGroup(name)
    if (answer.ok) moveBook(answer.groups[answer.groups.length - 1].id, book.id)
  }

  async function rename(book: BookRecord): Promise<void> {
    const next = await prompt({ title: t('reading.rename_book'), defaultValue: book.title, confirmLabel: t('common.save') })
    if (next && next.trim()) renameBook(book.id, next.trim().slice(0, 200))
  }

  async function remove(book: BookRecord): Promise<void> {
    const store = useLibrary.getState()
    const marks = store.highlights[book.id]?.length ?? 0
    const noteId = store.notes.byBook[book.id]
    const ok = await confirm({
      title: t('reading.remove_book_confirm_value0', { value0: book.title }),
      description: marks === 0
        ? t('reading.remove_book_confirm_hint')
        : t(noteId
          ? 'reading.remove_book_in_note_value0'
          : 'reading.remove_book_unsaved_value0', { value0: marks }),
      confirmLabel: t('reading.remove'),
      tone: 'danger',
    })
    if (ok) {
      // The parsed archive is cached for the session so returning to a book is instant; deleting one
      // has to drop that too, or its bytes stay reachable until the tab closes.
      dropBookHandle(book.id)
      await removeBook(book.id)
    }
  }

  async function importFromWebDav(): Promise<void> {
    const answer = await prompt({
      title: t('reading.import_webdav'),
      description: t('reading.import_webdav_hint'),
      placeholder: 'https://webdav.example/books/book.epub',
      confirmLabel: t('reading.import_webdav'),
    })
    if (answer === null) return
    let remote: ReturnType<typeof parseRemoteBookUrl>
    try {
      remote = parseRemoteBookUrl(answer)
    } catch (err) {
      toast({
        title: t('reading.import_webdav_failed'),
        description: t(err instanceof Error && err.message === 'unsupported_format' ? 'reading.webdav_bad_format' : 'reading.webdav_bad_url'),
        tone: 'danger',
      })
      return
    }
    setFetching(true)
    try {
      const blob = await downloadAsBlob(api.readerLibrary.remoteBookDownloadUrl(remote.url))
      const file = new File([blob], remote.filename, { type: blob.type || 'application/octet-stream' })
      const result = await addFiles([file])
      toast(result.added.length
        ? { title: t('reading.import_webdav_done_value0', { value0: remote.filename }), tone: 'success' }
        : { title: t('reading.import_webdav_failed'), description: t(`reading.error_${result.failed[0]?.reason ?? 'corrupt'}`), tone: 'danger' })
    } catch (err) {
      toast({ title: t('reading.import_webdav_failed'), description: err instanceof Error ? err.message : String(err), tone: 'danger' })
    } finally {
      setFetching(false)
    }
  }

  /**
   * A book the reader found on Project Gutenberg, by its number or the page's address.
   *
   * The bytes come from this deployment rather than the mirror directly, because the app's content
   * policy lets the page talk only to its own origin; the number is checked here only so a pasted URL
   * works, and the route checks it again before it becomes a path.
   */
  async function importFromGutenberg(): Promise<void> {
    const answer = await prompt({
      title: t('reading.import_gutenberg'),
      description: t('reading.import_gutenberg_hint'),
      placeholder: '27819',
      confirmLabel: t('reading.import_gutenberg'),
    })
    if (answer === null) return
    const number = (/[0-9]{1,8}/.exec(answer.replace(/[^0-9]/g, ' ')) ?? [])[0] ?? ''
    if (!number) {
      toast({ title: t('reading.import_gutenberg_bad'), tone: 'warning' })
      return
    }
    setFetching(true)
    try {
      const blob = await downloadAsBlob(api.readerLibrary.bookUrl(number), (sent, total) => {
        useLibrary.setState({ sync: { phase: 'downloading', at: 0, bookId: null, sent, total, message: null } })
      })
      const file = new File([blob as unknown as BlobPart], `pg${number}.epub`, { type: 'application/epub+zip' })
      const result = await addFiles([file])
      toast(result.added.length
        ? { title: t('reading.import_gutenberg_done_value0', { value0: number }), tone: 'success' }
        : { title: t('reading.import_gutenberg_failed'), description: t(`reading.error_${result.failed[0]?.reason ?? 'corrupt'}`), tone: 'danger' })
    } catch (err) {
      toast({ title: t('reading.import_gutenberg_failed'), description: err instanceof Error ? err.message : String(err), tone: 'danger' })
    } finally {
      useLibrary.setState({ sync: { ...IDLE_SYNC, at: Date.now() } })
      setFetching(false)
    }
  }

  /** The sample the app ships with, so an empty shelf is not a dead end. */
  async function loadSample(): Promise<void> {
    setBusy(true)
    try {
      const blob = await downloadAsBlob('/reading/tao-te-ching-sample.epub')
      const file = new File([blob as unknown as BlobPart], 'tao-te-ching-sample.epub', { type: 'application/epub+zip' })
      await addFiles([file])
    } catch (err) {
      toast({ title: t('reading.sample_failed'), description: err instanceof Error ? err.message : String(err), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function runExport(): Promise<void> {
    const json = await exportLibrary()
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `inkstone-reading-${new Date().toISOString().slice(0, 10)}.json`
    link.click()
    URL.revokeObjectURL(url)
    toast({ title: t('reading.library_exported'), tone: 'success' })
  }

  async function runImport(file: File): Promise<void> {
    try {
      const result = await importLibrary(await file.text())
      toast({
        title: t('reading.library_imported_value0', { value0: result.books }),
        description: [
          t('reading.library_imported_highlights_value0', { value0: result.highlights }),
          result.rejected ? t('reading.library_imported_rejected_value0', { value0: result.rejected }) : null,
        ].filter(Boolean).join('\n'),
        tone: 'success',
      })
    } catch (err) {
      toast({ title: t('reading.library_import_failed'), description: err instanceof Error ? err.message : String(err), tone: 'danger' })
    }
  }

  const shelfMenuItems: MenuItem[] = [
    { id: 'export', label: t('reading.export_library'), icon: <Download size={13} />, disabled: !books.length, onSelect: () => void runExport() },
    { id: 'import', label: t('reading.import_library'), icon: <Upload size={13} />, onSelect: () => dataInput.current?.click() },
    { id: 'gutenberg', label: t('reading.import_gutenberg'), icon: <Globe size={13} />, onSelect: () => void importFromGutenberg() },
    { id: 'opds', label: t('reading.import_opds'), icon: <Globe size={13} />, onSelect: () => setOpdsOpen(true) },
    { id: 'webdav', label: t('reading.import_webdav'), icon: <FolderInput size={13} />, onSelect: () => void importFromWebDav() },
    { id: 'batch', label: t('reading.batch_select'), icon: <CheckSquare size={13} />, checked: selectionMode, separatorBefore: true, onSelect: () => selectionMode ? closeSelection() : setSelectionMode(true) },
  ]

  const totalMarked = useMemo(
    () => Object.values(highlights).reduce((sum, list) => sum + list.length, 0),
    [highlights],
  )

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      onDragOver={(event) => {
        if (event.dataTransfer?.types?.includes('Files')) {
          event.preventDefault()
          setDragging(true)
        }
      }}
      onDragLeave={(event) => {
        if (event.currentTarget === event.target) setDragging(false)
      }}
      onDrop={onDrop}
    >
      <LibraryHeader
        narrow={narrow}
        totalBooks={books.length}
        totalMarked={totalMarked}
        assistantOpen={assistantOpen}
        onToggleAssistant={() => toggleAssistant()}
        onMore={setShelfMenuAt}
        onExport={() => void runExport()}
        onImportClick={() => dataInput.current?.click()}
        fetching={fetching}
        onGutenberg={() => void importFromGutenberg()}
        onOpds={() => setOpdsOpen(true)}
        onWebDav={() => void importFromWebDav()}
        selectionMode={selectionMode}
        onToggleSelection={() => selectionMode ? closeSelection() : setSelectionMode(true)}
        busy={busy}
        onAddClick={() => fileInput.current?.click()}
        allVisibleSelected={allVisibleSelected}
        onSelectVisible={selectVisible}
        selectedCount={selectedBooks.length}
        onBatchFinished={setBatchFinished}
        onRemoveSelected={() => void removeSelected()}
        onCloseSelection={closeSelection}
      />

      <ShelfToolbar
        query={query}
        onQuery={setQuery}
        bookQuery={bookQuery}
        filter={filter}
        onFilter={setFilter}
        shelfView={shelfView}
        onShelfView={(mode) => updateSettings('shelfView', mode)}
        sort={sort}
        onSort={setSort}
      />

      {books.length ? (
        <div className="shrink-0 px-3 pt-2">
          <ShelfGroups
            active={groupFilter}
            onSelect={setGroupFilter}
            shelfBookIds={new Set(books.map((book) => book.id))}
          />
        </div>
      ) : null}

      <div className="shrink-0 px-3">
        <SyncLine />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {books.length === 0 ? (
          <EmptyShelf busy={busy || fetching} onPick={() => fileInput.current?.click()} onSample={() => void loadSample()} onGutenberg={() => void importFromGutenberg()} />
        ) : visible.length === 0 ? (
          <p className="px-3 py-12 text-center text-[length:var(--text-12-5)] text-[var(--text-quaternary)]">
            {t('reading.no_books_match')}
          </p>
        ) : view === 'list' ? (
          <div className="flex max-w-[1080px] flex-col gap-0.5">
            {visible.map((book) => (
              <ShelfRow key={book.id} {...shelfProps(book)} />
            ))}
          </div>
        ) : (
          <div
            className={cn(
              'grid gap-x-3 gap-y-5',
              view === 'covers'
                ? 'grid-cols-3 sm:grid-cols-5 md:grid-cols-7 xl:grid-cols-10'
                : 'grid-cols-3 sm:grid-cols-4 md:grid-cols-5 xl:grid-cols-7',
            )}
          >
            {visible.map((book) => (
              <ShelfCard key={book.id} captionless={view === 'covers'} {...shelfProps(book)} />
            ))}
          </div>
        )}
      </div>

      <input
        ref={fileInput}
        type="file"
        accept={ACCEPT}
        multiple
        className="hidden"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? [])
          if (files.length) void ingest(files)
          event.target.value = ''
        }}
      />
      <input
        ref={dataInput}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) void runImport(file)
          event.target.value = ''
        }}
      />

      <Menu
        anchor={menu.point ?? { x: 0, y: 0 }}
        open={Boolean(menu.point) && Boolean(active)}
        onClose={menu.close}
        zIndex={Z_INDEX.prompt}
        items={active ? menuFor(active) : []}
      />

      <Menu
        anchor={shelfMenuAt ?? { x: 0, y: 0 }}
        open={Boolean(shelfMenuAt)}
        onClose={() => setShelfMenuAt(null)}
        zIndex={Z_INDEX.prompt}
        items={shelfMenuItems}
      />

      {opdsOpen ? <OpdsImportModal onClose={() => setOpdsOpen(false)} onImport={ingest} /> : null}

      {metadataBook ? (
        <BookMetadataModal
          book={metadataBook}
          onClose={() => setMetadataBook(null)}
          onSave={async (author, metadata) => { updateBookMetadata(metadataBook.id, metadata, author) }}
        />
      ) : null}

      {dragging ? (
        <div className="app-viewport-fixed pointer-events-none fixed inset-0 z-[var(--z-pinned-menu)] flex items-center justify-center bg-[var(--scrim)]">
          <p className="rounded-[var(--r-lg)] border-2 border-dashed border-[var(--accent)] bg-[var(--bg-surface)] px-6 py-5 text-center text-[length:var(--text-13)] font-medium">
            {t('reading.drop_files_here')}
          </p>
        </div>
      ) : null}
    </div>
  )
}

