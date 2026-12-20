import { useCallback, useEffect, useRef, useState } from 'react'
import { Library, LayoutTemplate, MoreHorizontal, PanelRight, Plus, Settings, Sparkles, Upload, X, FileText, Share2, LockKeyhole, Unlock, BookOpen } from 'lucide-react'
import { t } from '../../lib/i18n'
import { isImeComposing, isEnterKey } from '../../lib/ime'
import { cn } from '../../lib/cn'
import { useBreakpoint, useResizeObserver } from '../../lib/hooks'
import { navigateToPath, replaceAddress } from '../../lib/app-history'
import { Button, IconButton } from '../../components/primitives'
import { ConfirmHost, Drawer, Menu, Modal, PromptHost, confirm, prompt, type MenuItem } from '../../components/overlay'
import { Empty, LoadingBlock } from '../../components/feedback'
import { useUi } from '../../store/ui'
import { IS_DEMO_MODE } from '../../lib/runtime'
import { inknoteApi } from './api'
import { inknoteTextDefaults, inknoteToolState } from './tool-state'
import { DEFAULT_INKNOTE_SETTINGS } from '@shared/inknote/constants'
import { INKNOTE_ASSISTANT_NOTE_TEXT_MAX } from '@shared/inknote/assistant-context'

import { answerTextBoxes } from '../../lib/inknote/assistant-answer'
import { randomLocalId } from '../../lib/random-id'
import type { InknoteFavorite, InknoteSettings } from '@shared/inknote/types'
import { useInknoteStore, type InknoteSaveState } from './store'
import { inknoteDisplayName, inknoteNoteTitle } from './names'
import { InkCanvasArea } from './components/InkCanvasArea'
import { InknoteLockedView } from './InknoteLockedView'
import { clearInknoteSession, hasInknoteSession, inknoteAssetIds, openInknotePayload, retainInknoteSession, sealInknotePayload } from './note-lock'
import { NoteLockSession } from '@shared/crypto'
import { InkPagesPanel } from './components/InkPagesPanel'
import { InkToolbar } from './components/InkToolbar'
import { LibraryPanel } from './library/LibraryPanel'
import { NotePickerDialog } from './library/NotePickerDialog'
import { SettingsDrawer } from './panels/SettingsDrawer'
import { FindDialog, OutlineDialog, StatsDialog } from './panels/NoteToolsDialogs'
import { LayersDialog } from './panels/LayersDialog'
import { StickerDialog } from './panels/StickerDialog'
import { VersionHistoryDialog } from './panels/VersionHistoryDialog'
import { LinksDialog } from './panels/LinksDialog'
import { ShareDialog } from './panels/ShareDialog'
import { StudyDialog } from './panels/StudyDialog'
import { TemplateCenter } from './panels/TemplateCenter'
import { ShortcutsDialog, WelcomeDialog } from './panels/InkHelpDialogs'
import { useInknoteHotkeys } from './use-inknote-hotkeys'
import { PresentationOverlay } from './tools/PresentationOverlay'
import { RecordingPanel } from './tools/RecordingPanel'
import { AssistantDock } from '../chat/AssistantDock'
import { AttachmentsDialog } from './io/AttachmentsDialog'
import { ExportPdfDialog } from './io/ExportPdfDialog'
import { ExportLibraryPdfDialog } from './io/ExportLibraryPdfDialog'
import { ExportProgressDialog } from './io/ExportProgressDialog'
import { PdfImportDialog } from './io/PdfImportDialog'
import { ScanDialog } from './io/ScanDialog'
import { ImportNoteDialog } from './io/ImportNoteDialog'
import { useInknoteTts } from './tools/use-inknote-tts'
import { exportLongImage, exportNotebookFile, exportNoteFile, exportPagePng, exportTextFile, insertImage } from './io/operations'
import type { InknoteEngineApi } from './engine/inknote-engine'
import type { InknoteToolState } from './engine/inknote-engine-types'

const SIDEBAR_MIN_WIDTH = 1280
const SIDEBAR_AI_MIN_WIDTH = 1660

export function InknoteApp() {
  const initialized = useInknoteStore((state) => state.initialized)
  const loading = useInknoteStore((state) => state.loading)
  const opening = useInknoteStore((state) => state.opening)
  const error = useInknoteStore((state) => state.error)
  const unauthorized = useInknoteStore((state) => state.unauthorized)
  const library = useInknoteStore((state) => state.library)
  const note = useInknoteStore((state) => state.note)
  const pages = useInknoteStore((state) => state.pages)
  const activePageId = useInknoteStore((state) => state.activePageId)
  const tabs = useInknoteStore((state) => state.tabs)
  const saveState = useInknoteStore((state) => state.saveState)
  const offlineCacheError = useInknoteStore((state) => state.offlineCacheError)
  const backupError = useInknoteStore((state) => state.backupError)
  const retryAutoSnapshot = useInknoteStore((state) => state.retryAutoSnapshot)
  const conflicts = useInknoteStore((state) => state.conflicts)
  const drafts = useInknoteStore((state) => state.drafts)
  const restoreDrafts = useInknoteStore((state) => state.restoreDrafts)
  const discardDrafts = useInknoteStore((state) => state.discardDrafts)
  const replayOfflineDrafts = useInknoteStore((state) => state.replayOfflineDrafts)
  const bootstrap = useInknoteStore((state) => state.bootstrap)
  const openNote = useInknoteStore((state) => state.openNote)
  const closeTab = useInknoteStore((state) => state.closeTab)
  const setActivePage = useInknoteStore((state) => state.setActivePage)
  const createNote = useInknoteStore((state) => state.createNote)
  const createPage = useInknoteStore((state) => state.createPage)
  const duplicatePage = useInknoteStore((state) => state.duplicatePage)
  const deletePage = useInknoteStore((state) => state.deletePage)
  const clearPage = useInknoteStore((state) => state.clearPage)
  const deleteBlankPages = useInknoteStore((state) => state.deleteBlankPages)
  const reorderPages = useInknoteStore((state) => state.reorderPages)
  const updateNoteMeta = useInknoteStore((state) => state.updateNoteMeta)
  const updateSettings = useInknoteStore((state) => state.updateSettings)
  const saveAll = useInknoteStore((state) => state.saveAll)
  const undoHistory = useInknoteStore((state) => state.undo)
  const redoHistory = useInknoteStore((state) => state.redo)
  const canUndo = useInknoteStore((state) => state.undoStack.length > 0)
  const canRedo = useInknoteStore((state) => state.redoStack.length > 0)
  const copyPageTo = useInknoteStore((state) => state.copyPageTo)
  const clearConflict = useInknoteStore((state) => state.clearConflict)
  const toast = useUi((state) => state.toast)
  const assistantDockOpen = useUi((state) => state.assistantDockOpen)
  const toggleAssistantDock = useUi((state) => state.toggleAssistantDock)
  const breakpoint = useBreakpoint()
  const appRef = useRef<HTMLDivElement>(null)
  const [appWidth, setAppWidth] = useState(() => window.innerWidth)
  useResizeObserver(appRef, (rect) => setAppWidth(rect.width))
  const sidebarsAvailable = breakpoint === 'desktop' && appWidth >= (assistantDockOpen ? SIDEBAR_AI_MIN_WIDTH : SIDEBAR_MIN_WIDTH)
  const compact = !sidebarsAvailable
  const [selectedNotebook, setSelectedNotebook] = useState<string | null>(null)
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [libraryVisible, setLibraryVisible] = useState(true)
  const [pagesOpen, setPagesOpen] = useState(false)
  const [pagesVisible, setPagesVisible] = useState(true)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [snapshotsOpen, setSnapshotsOpen] = useState(false)
  const [presentationOpen, setPresentationOpen] = useState(false)
  const [recordingOpen, setRecordingOpen] = useState(false)
  const [findOpen, setFindOpen] = useState(false)
  const [outlineOpen, setOutlineOpen] = useState(false)
  const [statsOpen, setStatsOpen] = useState(false)
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const [layersOpen, setLayersOpen] = useState(false)
  const [stickersOpen, setStickersOpen] = useState(false)
  const [versionsOpen, setVersionsOpen] = useState(false)
  const [linksOpen, setLinksOpen] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [studyOpen, setStudyOpen] = useState(false)
  const [lockBusy, setLockBusy] = useState(false)
  const [unlockedView, setUnlockedView] = useState(false)
  const [activeLayerId, setActiveLayerId] = useState<string | null>(null)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [attachmentsOpen, setAttachmentsOpen] = useState(false)
  const [pdfExportOpen, setPdfExportOpen] = useState(false)
  const [pickerMode, setPickerMode] = useState<'open' | 'copy' | null>(null)
  const [pdfFile, setPdfFile] = useState<File | null>(null)
  const [scanOpen, setScanOpen] = useState(false)
  const [libraryPdfOpen, setLibraryPdfOpen] = useState(false)
  const [longImageOpen, setLongImageOpen] = useState(false)
  const [notebookExportOpen, setNotebookExportOpen] = useState(false)
  const [importFile, setImportFile] = useState<File | null>(null)
  const [moreMenu, setMoreMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null)
  const imageInput = useRef<HTMLInputElement>(null)
  const cameraInput = useRef<HTMLInputElement>(null)
  const pdfInput = useRef<HTMLInputElement>(null)
  const attachInput = useRef<HTMLInputElement>(null)
  const importInput = useRef<HTMLInputElement>(null)
  const [markup, setMarkup] = useState(false)
  const [conflictBusy, setConflictBusy] = useState(false)
  const [title, setTitle] = useState('')
  const engineRef = useRef<InknoteEngineApi | null>(null)
  const settings = library?.settings
  const activePage = pages.find((page) => page.id === activePageId) ?? pages[0] ?? null
  const activeIndex = activePage ? pages.findIndex((page) => page.id === activePage.id) : 0
  const tool = settings ? inknoteToolState(settings) : inknoteToolState(DEFAULT_INKNOTE_SETTINGS)
  const assistantContext = note ? {
    noteId: note.id,
    noteTitle: note.title,
    notebookName: inknoteDisplayName(library?.notebooks.find((entry) => entry.id === note.notebookId)?.name ?? ''),
    pageIndex: activeIndex,
    pageCount: pages.length,
    pageText: (activePage?.content.texts ?? []).map((item) => item.text).join('\n').slice(0, 6000),
    noteText: pages.map((page) => page.content.texts.map((item) => item.text).join('\n')).join('\n\n').slice(0, INKNOTE_ASSISTANT_NOTE_TEXT_MAX),
    ...(settings?.aiPrompt ? { rolePrompt: settings.aiPrompt } : {}),
  } : null

  useEffect(() => { void bootstrap() }, [bootstrap])
  useEffect(() => { if (note) setTitle(note.title) }, [note?.id, note?.title])
  useEffect(() => {
    setUnlockedView(Boolean(note?.id && hasInknoteSession(note.id)))
  }, [note?.id, note?.encrypted])
  useEffect(() => {
    const id = note?.id
    return () => { if (id) clearInknoteSession(id) }
  }, [note?.id])
  useEffect(() => {
    const visible = activePage?.content.layers?.filter((layer) => layer.visible)
    setActiveLayerId((previous) => previous && visible?.some((layer) => layer.id === previous)
      ? previous
      : visible?.length ? visible[visible.length - 1]!.id : null)
    // The page's layer list is owned by the layer dialog; switching pages is what resets the choice.

  }, [activePage?.id, activePage?.content.layers])
  useEffect(() => {
    if (note) replaceAddress(`/inknote/note/${note.id}`)
  }, [initialized, note?.id])
  useEffect(() => {
    if (!initialized || note) return
    const match = /^\/inknote\/note\/([0-9a-hjkmnp-tv-z]{26})(?:\/page\/(\d+))?\/?$/.exec(window.location.pathname)
    if (!match) return
    void openNote(match[1]!, match[2] ? Number(match[2]) : 0)
  }, [initialized, note, openNote])

  useEffect(() => {
    if (!initialized || !settings) return
    const same = tabs.length === settings.openTabs.length && tabs.every((id, index) => id === settings.openTabs[index])
    if (same) return
    const timer = window.setTimeout(() => { void updateSettings({ openTabs: tabs }) }, 500)
    return () => window.clearTimeout(timer)
  }, [initialized, settings, tabs, updateSettings])


  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return
    const channel = new BroadcastChannel('inknote-tabs')
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; noteId?: string; pageId?: string; rev?: number } | null
      if (data?.type !== 'page-saved' || !data.noteId || !data.pageId || typeof data.rev !== 'number') return
      const state = useInknoteStore.getState()
      if (state.note?.id !== data.noteId || state.saveState !== 'saved') return
      if (engineRef.current?.isInteracting()) return
      const page = state.pages.find((entry) => entry.id === data.pageId)
      if (!page || page.rev >= data.rev) return
      void state.openNote(data.noteId, state.activePageIndex)
    }
    channel.addEventListener('message', onMessage)
    return () => { channel.removeEventListener('message', onMessage); channel.close() }
  }, [])

  useEffect(() => {
    const handler = () => { void saveAll() }
    const online = () => { void saveAll(); void replayOfflineDrafts() }
    window.addEventListener('pagehide', handler)
    window.addEventListener('online', online)
    document.addEventListener('visibilitychange', handler)
    return () => { window.removeEventListener('pagehide', handler); window.removeEventListener('online', online); document.removeEventListener('visibilitychange', handler) }
  }, [saveAll, replayOfflineDrafts])

  const persistTitle = () => {
    if (!note || note.encrypted) return
    const next = title.trim()
    if (!next) { setTitle(note.title); return }
    if (next !== note.title) void updateNoteMeta({ title: next }).then((saved) => {
      if (!saved) { setTitle(note.title); toast({ title: t('inknote.save_failed'), tone: 'danger' }) }
    })
  }

  const openLockedPayload = async () => {
    if (!note?.sealed) return null
    const password = await prompt({
      title: t('inknote.lock.password'),
      inputType: 'password',
      placeholder: t('inknote.lock.password'),
      confirmLabel: t('inknote.lock.unlock_view'),
    })
    if (!password) return null
    const session = await NoteLockSession.fromEnvelope(password, note.sealed.payload)
    const opened = await openInknotePayload(session, note.id, note.sealed.payload)
    return { session, opened }
  }

  const unlockView = async () => {
    if (!note || lockBusy) return
    setLockBusy(true)
    try {
      const result = await openLockedPayload()
      if (!result) return
      retainInknoteSession(note.id, result.session)
      const meta = new Map(pages.map((page) => [page.id, page]))
      useInknoteStore.setState((state) => ({
        note: state.note ? { ...state.note, title: result.opened.title } : state.note,
        pages: result.opened.pages.map((page) => ({
          id: page.id,
          content: page.content,
          encrypted: true,
          position: meta.get(page.id)?.position ?? 0,
          rev: meta.get(page.id)?.rev ?? 1,
          updatedAt: meta.get(page.id)?.updatedAt ?? Date.now(),
        })),
        saveState: 'saved',
        saveError: null,
      }))
      setTitle(result.opened.title)
      setUnlockedView(true)
    } catch (error) {
      toast({ title: t('inknote.lock.unlock_failed'), tone: 'danger' })
    } finally {
      setLockBusy(false)
    }
  }

  const unlockForEdit = async () => {
    if (!note || lockBusy) return
    setLockBusy(true)
    try {
      const result = await openLockedPayload()
      if (!result) return
      await inknoteApi.unlockNote(note.id, result.opened.title, result.opened.pages.map((page) => ({ id: page.id, content: page.serialized })), note.rev)
      clearInknoteSession(note.id)
      setUnlockedView(false)
      await openNote(note.id)
    } catch (error) {
      toast({ title: t('inknote.lock.unlock_failed'), tone: 'danger' })
    } finally {
      setLockBusy(false)
    }
  }

  const relock = async () => {
    if (!note || lockBusy) return
    setLockBusy(true)
    try {
      clearInknoteSession(note.id)
      setUnlockedView(false)
      await openNote(note.id)
    } finally {
      setLockBusy(false)
    }
  }

  const lockNote = async () => {
    if (!note || lockBusy) return
    setLockBusy(true)
    try {
      const password = await prompt({
        title: t('inknote.lock.create'),
        inputType: 'password',
        placeholder: t('inknote.lock.password'),
        confirmLabel: t('inknote.lock.action'),
      })
      if (!password) return
      if (!await confirm({
        title: t('inknote.lock.create'),
        description: t('inknote.lock.confirm_description'),
        confirmLabel: t('inknote.lock.action'),
        tone: 'danger',
      })) return
      await saveAll()
      const current = useInknoteStore.getState()
      if (!current.note) return
      const session = await NoteLockSession.create(password)
      const payload = await sealInknotePayload(session, current.note.id, current.note.title, current.pages)
      await inknoteApi.lockNote(current.note.id, payload, inknoteAssetIds(current.note, current.pages), current.note.rev)
      clearInknoteSession(current.note.id)
      setUnlockedView(false)
      await openNote(current.note.id)
    } catch (error) {
      toast({ title: t('inknote.lock.lock_failed'), tone: 'danger' })
    } finally {
      setLockBusy(false)
    }
  }

  const reloadConflict = async () => {
    if (!note || !activePage || conflictBusy) return
    setConflictBusy(true)
    try {
      await inknoteApi.note(note.id)
      clearConflict(activePage.id)
      await openNote(note.id, activeIndex)
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' })
    } finally {
      setConflictBusy(false)
    }
  }

  const saveConflictAsNew = async () => {
    if (!note || !activePage || conflictBusy) return
    setConflictBusy(true)
    try {
      const content = JSON.stringify(activePage.content)
      await inknoteApi.createPage(note.id, { afterPageId: activePage.id, content })
      clearConflict(activePage.id)
      await openNote(note.id)
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' })
    } finally {
      setConflictBusy(false)
    }
  }

  const discardAllDrafts = async () => {
    if (!await confirm({ title: t('inknote.drafts.discard'), description: t('inknote.drafts.discard_confirm'), confirmLabel: t('inknote.drafts.discard'), tone: 'danger' })) return
    if (!await discardDrafts()) toast({ title: t('inknote.save_failed'), tone: 'danger' })
  }

  const clearActivePage = () => {
    if (!activePage) return
    void confirm({ title: t('inknote.page.clear'), description: t('inknote.page.clear_confirm'), confirmLabel: t('inknote.page.clear') }).then((ok) => ok ? clearPage(activePage.id) : undefined)
  }

  const removeBlankPages = () => {
    void deleteBlankPages()
      .then((count) => toast({ title: count > 0 ? t('inknote.page.blank_removed', { count: String(count) }) : t('inknote.page.no_blank') }))
      .catch((error) => toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' }))
  }

  const removePage = (id: string) => {
    void confirm({ title: t('inknote.page.delete'), description: t('inknote.page.delete_confirm'), confirmLabel: t('inknote.delete'), tone: 'danger' })
      .then((ok) => ok ? deletePage(id) : undefined)
      .catch((error) => toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' }))
  }

  const movePage = (id: string, direction: -1 | 1) => {
    const index = pages.findIndex((page) => page.id === id)
    if (index < 0 || !pages[index + direction]) return
    const ids = pages.map((page) => page.id)
    ids.splice(index, 1)
    ids.splice(index + direction, 0, id)
    void reorderPages(ids).catch((error) => toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' }))
  }

  const exportActivePagePng = () => {
    if (note && activePage && settings) {
      void exportPagePng(note, activePage, settings).catch((error) => toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' }))
    }
  }

  useInknoteHotkeys({
    enabled: () => Boolean(useInknoteStore.getState().note && !useInknoteStore.getState().note?.encrypted),
    undo: () => { void undoHistory() },
    redo: () => { void redoHistory() },
    save: () => { void saveAll().then((saved) => toast(saved ? { title: t('inknote.saved') } : { title: t('inknote.save_failed'), tone: 'danger' })) },
    newNote: () => { void createNote(note?.notebookId ?? library?.notebooks[0]?.id) },
    find: () => setFindOpen(true),
    outline: () => setOutlineOpen(true),
    present: () => { if (note) setPresentationOpen(true) },
    exportPage: exportActivePagePng,
    previousPage: () => { const state = useInknoteStore.getState(); const previous = state.pages[state.activePageIndex - 1]; if (previous) state.setActivePage(previous.id) },
    nextPage: () => { const state = useInknoteStore.getState(); const next = state.pages[state.activePageIndex + 1]; if (next) state.setActivePage(next.id) },
    selectAll: () => { engineRef.current?.selectAll(); engineRef.current?.renderNow() },
    copySelection: () => { engineRef.current?.copySelection() },
    pasteSelection: () => { engineRef.current?.pasteSelection(); engineRef.current?.renderNow() },
    deleteSelection: () => { engineRef.current?.deleteSelection(); engineRef.current?.renderNow() },
  })

  const changeTool = (patch: Partial<InknoteToolState>) => {
    if (!settings) return
    if (patch.tool !== undefined) { void updateSettings({ tool: patch.tool }); return }
    if (patch.color !== undefined) {
      if (settings.tool === 'highlighter') void updateSettings({ hlColor: patch.color, color: patch.color })
      else if (settings.tool === 'pen') void updateSettings({ penColor: patch.color, color: patch.color })
      else if (settings.tool === 'ballpen') void updateSettings({ ballpenColor: patch.color, color: patch.color })
      else void updateSettings({ color: patch.color })
      return
    }
    if (patch.width !== undefined) {
      if (settings.tool === 'highlighter') void updateSettings({ hlWidth: patch.width })
      else if (settings.tool === 'pen') void updateSettings({ penWidth: patch.width })
      else void updateSettings({ ballpenWidth: patch.width })
      return
    }
    if (patch.style !== undefined) void updateSettings(settings.tool === 'pen' ? { penStyle: patch.style } : { ballpenStyle: patch.style })
    if (patch.shape !== undefined) void updateSettings({ shape: patch.shape })
    if (patch.shapeFill !== undefined) void updateSettings({ shapeFill: patch.shapeFill })
    if (patch.eraserSize !== undefined) void updateSettings({ eraserSize: patch.eraserSize })
    if (patch.eraserMode !== undefined) void updateSettings({ eraserMode: patch.eraserMode })
  }

  const tts = useInknoteTts({
    pages,
    activePageId,
    activePageIndex: activeIndex,
    rate: settings?.ttsRate ?? 1,
    language: typeof document === 'undefined' ? 'zh-CN' : document.documentElement.lang || 'zh-CN',
    onPage: setActivePage,
    onCue: (cue) => { if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('inknote:tts-cue', { detail: cue })) },
  })

  const insertAssistantAnswer = async (text: string) => {
    const page = activePage
    if (!page || !settings || !note) return
    const items = answerTextBoxes(text, { pageHeight: note.pageHeight, textSize: settings.textSize })
      .map((box) => ({ ...inknoteTextDefaults(), id: randomLocalId(), ...box, ...(activeLayerId ? { layer: activeLayerId } : {}) }))
    if (await useInknoteStore.getState().appendText(page.id, items)) toast({ title: t('assistant.inknote.inserted') })
    else toast({ title: t('inknote.save_failed'), tone: 'danger' })
  }

  const readAssistantAnswer = (text: string) => {
    if (typeof window.speechSynthesis === 'undefined') { toast({ title: t('inknote.read.unsupported'), tone: 'danger' }); return }
    window.speechSynthesis.cancel()
    const utterance = new SpeechSynthesisUtterance(text)
    utterance.lang = document.documentElement.lang || 'zh-CN'
    utterance.rate = settings?.ttsRate ?? 1
    window.speechSynthesis.speak(utterance)
  }

  const saveFavorite = () => {
    if (!settings) return
    const state = inknoteToolState(settings)
    const favorite: InknoteFavorite = { tool: state.tool, color: state.color, width: state.width, style: state.style, eraserSize: state.eraserSize }
    const same = (entry: InknoteFavorite) => entry.tool === favorite.tool && entry.color === favorite.color && entry.width === favorite.width && entry.style === favorite.style && entry.eraserSize === favorite.eraserSize
    void updateSettings({ favorites: [favorite, ...settings.favorites.filter((entry) => !same(entry))].slice(0, 20), favoritesBar: true })
  }

  const applyFavorite = (favorite: InknoteFavorite) => {
    if (!settings) return
    const patch: Partial<InknoteSettings> = { tool: favorite.tool, color: favorite.color, eraserSize: favorite.eraserSize }
    if (favorite.tool === 'highlighter') { patch.hlColor = favorite.color; patch.hlWidth = favorite.width }
    else if (favorite.tool === 'pen') { patch.penColor = favorite.color; patch.penWidth = favorite.width; patch.penStyle = favorite.style }
    else if (favorite.tool === 'ballpen') { patch.ballpenColor = favorite.color; patch.ballpenWidth = favorite.width; patch.ballpenStyle = favorite.style }
    void updateSettings(patch)
  }

  const readAloud = () => {
    if (!tts.supported) { toast({ title: t('inknote.read.unsupported'), tone: 'danger' }); return }
    if (tts.active) { tts.stop(); return }
    if ((activePage?.content.texts ?? []).every((item) => !item.text.trim())) { toast({ title: t('inknote.read.empty') }); return }
    tts.togglePage()
  }

  const readWholeNote = () => {
    if (!tts.supported) { toast({ title: t('inknote.read.unsupported'), tone: 'danger' }); return }
    if (tts.active) { tts.stop(); return }
    if (pages.every((page) => page.content.texts.every((item) => !item.text.trim()))) { toast({ title: t('inknote.read.empty') }); return }
    tts.readAll()
  }

  function moreItems(): MenuItem[] {
    if (!note || !settings || note.encrypted) return []
    return [
      ...(compact ? [
        { id: 'lock', label: t('inknote.lock.action'), onSelect: () => { setMoreMenu(null); void lockNote() } },
        { id: 'ai', label: t('inknote.action.ai'), onSelect: () => { setMoreMenu(null); toggleAssistantDock() } },
      ] as MenuItem[] : []),
      { id: 'image', label: t('inknote.action.add_image'), separatorBefore: compact, onSelect: () => { setMoreMenu(null); imageInput.current?.click() } },
      { id: 'camera', label: t('inknote.action.camera'), onSelect: () => { setMoreMenu(null); cameraInput.current?.click() } },
      { id: 'scan', label: t('inknote.action.scan'), onSelect: () => { setMoreMenu(null); setScanOpen(true) } },
      { id: 'pdf', label: t('inknote.action.import_pdf'), onSelect: () => { setMoreMenu(null); pdfInput.current?.click() } },
      { id: 'attach', label: t('inknote.action.attach'), onSelect: () => { setMoreMenu(null); attachInput.current?.click() } },
      { id: 'attachments', label: t('inknote.attachments.title'), onSelect: () => { setMoreMenu(null); setAttachmentsOpen(true) } },
      { id: 'share', label: t('inknote.share.manage'), onSelect: () => { setMoreMenu(null); setShareOpen(true) } },
      { id: 'study', label: t('inknote.study.title'), onSelect: () => { setMoreMenu(null); setStudyOpen(true) } },
      { id: 'import', label: t('inknote.action.import'), onSelect: () => { setMoreMenu(null); importInput.current?.click() } },
      { id: 'present', label: t('inknote.action.presentation'), separatorBefore: true, onSelect: () => { setMoreMenu(null); window.requestAnimationFrame(() => setPresentationOpen(true)) } },
      { id: 'pdf-export', label: t('inknote.action.export_pdf'), separatorBefore: true, onSelect: () => { setMoreMenu(null); setPdfExportOpen(true) } },
      { id: 'png-export', label: t('inknote.action.export_page_png'), onSelect: () => { setMoreMenu(null); exportActivePagePng() } },
      { id: 'library-pdf', label: t('inknote.action.export_library_pdf'), onSelect: () => { setMoreMenu(null); setLibraryPdfOpen(true) } },
      { id: 'long-image', label: t('inknote.action.export_long_image'), onSelect: () => { setMoreMenu(null); setLongImageOpen(true) } },
      { id: 'note-export', label: t('inknote.action.export_note'), onSelect: () => { setMoreMenu(null); void exportNoteFile(note, pages) } },
      { id: 'notebook-export', label: t('inknote.action.export_notebook'), onSelect: () => { setMoreMenu(null); setNotebookExportOpen(true) } },
      { id: 'text-export', label: t('inknote.action.export_text'), onSelect: () => { setMoreMenu(null); exportTextFile(note, pages, 'txt') } },
      { id: 'md-export', label: t('inknote.action.export_markdown'), onSelect: () => { setMoreMenu(null); exportTextFile(note, pages, 'md') } },
      { id: 'rtf-export', label: t('inknote.action.export_rtf'), onSelect: () => { setMoreMenu(null); exportTextFile(note, pages, 'rtf') } },
      { id: 'find', label: t('inknote.action.find'), separatorBefore: true, onSelect: () => { setMoreMenu(null); setFindOpen(true) } },
      { id: 'layers', label: t('inknote.action.layers'), onSelect: () => { setMoreMenu(null); setLayersOpen(true) } },
      { id: 'outline', label: t('inknote.action.outline'), onSelect: () => { setMoreMenu(null); setOutlineOpen(true) } },
      { id: 'stats', label: t('inknote.action.stats'), onSelect: () => { setMoreMenu(null); setStatsOpen(true) } },
      { id: 'templates', label: t('inknote.action.templates'), onSelect: () => { setMoreMenu(null); setTemplatesOpen(true) } },
      { id: 'read-all', label: t('inknote.action.read_all'), onSelect: () => { setMoreMenu(null); readWholeNote() } },
      { id: 'snapshot', label: t('inknote.settings.snapshots'), onSelect: () => { setMoreMenu(null); setSnapshotsOpen(true) } },
    ]
  }

  if (!initialized && loading) return <div className="flex h-full items-center justify-center bg-[var(--bg-base)]"><LoadingBlock /></div>
  if (unauthorized) return (
    <div className="flex h-full items-center justify-center bg-[var(--bg-base)] p-6">
      <Empty title={t('inknote.login_required')} description={t('inknote.login_body')} action={<Button size="sm" variant="primary" onClick={() => navigateToPath('/login')}>{t('inknote.login')}</Button>} />
    </div>
  )
  if (error && !library) return (
    <div className="flex h-full items-center justify-center bg-[var(--bg-base)] p-6">
      <Empty title={error} action={<Button size="sm" variant="secondary" onClick={() => void bootstrap()}>{t('inknote.reload')}</Button>} />
    </div>
  )

  const closePresentation = () => {
    setPresentationOpen(false)
    window.requestAnimationFrame(() => {
      const label = t('inknote.action.more')
      Array.from(document.querySelectorAll<HTMLButtonElement>('.inknote-app button'))
        .find((button) => button.getAttribute('aria-label') === label)?.focus()
    })
  }

  const showLibrary = !compact && !markup && libraryVisible
  const showPages = !compact && !markup && pagesVisible && !note?.encrypted
  const leftToolbar = !compact && !markup && settings?.toolbar === 'left' && !note?.encrypted
  const conflictPage = activePage ? conflicts[activePage.id] : undefined

  return (
    <div ref={appRef} className="inknote-app relative flex h-full min-h-0 flex-col overflow-hidden bg-[var(--bg-base)] pt-[env(safe-area-inset-top)]" inert={presentationOpen || undefined}>
      <header className={cn('flex h-11 shrink-0 items-center border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2', compact ? 'gap-0.5' : 'gap-2')}>
        <IconButton label={t('inknote.library')} size="sm" active={!compact && libraryVisible} onClick={() => compact ? setLibraryOpen(true) : setLibraryVisible((value) => !value)}><Library size={16}/></IconButton>
        <input
          value={note?.encrypted && !unlockedView ? t('inknote.locked_title') : title}
          onChange={(event) => setTitle(event.target.value)}
          onBlur={persistTitle}
          onKeyDown={(event) => { if (isImeComposing(event)) return; if (isEnterKey(event)) { event.preventDefault(); event.currentTarget.blur() } }}
          placeholder={t('inknote.untitled')}
          aria-label={t('inknote.rename')}
          className="min-w-0 flex-1 rounded-[var(--r-sm)] bg-transparent px-1 text-[length:var(--text-14)] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          disabled={!note || note.encrypted}
        />
        <span data-save-state={saveState} aria-live="polite" className="hidden shrink-0 text-[length:var(--text-11)] text-[var(--text-tertiary)] sm:inline">
          {saveStateLabel(saveState)}
        </span>
        <span data-save-state={saveState} role="status" aria-label={saveStateLabel(saveState)} title={saveStateLabel(saveState)} className={cn('size-1.5 shrink-0 rounded-full sm:hidden', saveState === 'saved' ? 'bg-[var(--success)]' : saveState === 'error' ? 'bg-[var(--danger)]' : 'bg-[var(--text-tertiary)]')} />
        {markup && <Button size="sm" variant="secondary" onClick={() => setMarkup(false)}>{t('inknote.action.exit_markup')}</Button>}
        {note?.sourcePdf && !note.encrypted && <IconButton label={t('inknote.pdf.source_open')} size="sm" onClick={() => window.open(note.sourcePdf!.url, '_blank', 'noopener,noreferrer')}><FileText size={15}/></IconButton>}
        {note && (!compact || note.encrypted) && <IconButton label={t(note.encrypted ? (unlockedView ? 'inknote.lock.relock' : 'inknote.lock.unlock_view') : 'inknote.lock.action')} size="sm" onClick={() => note.encrypted ? (unlockedView ? void relock() : void unlockView()) : void lockNote()} disabled={lockBusy}>{note.encrypted ? <LockKeyhole size={15}/> : <Unlock size={15}/>}</IconButton>}
        {note && !note.encrypted && !compact && <IconButton label={t('inknote.share.manage')} size="sm" onClick={() => setShareOpen(true)}><Share2 size={15}/></IconButton>}
        {note && !note.encrypted && !compact && <IconButton label={t('inknote.study.title')} size="sm" onClick={() => setStudyOpen(true)}><BookOpen size={15}/></IconButton>}
        {!note?.encrypted && !compact && <IconButton label={t('inknote.action.ai')} size="sm" onClick={() => toggleAssistantDock()}><Sparkles size={15}/></IconButton>}
        {!note?.encrypted && <IconButton label={t('inknote.action.more')} size="sm" onClick={(event) => setMoreMenu({ x: event.clientX, y: event.clientY, items: moreItems() })}><MoreHorizontal size={15}/></IconButton>}
        <IconButton label={t('inknote.action.settings')} size="sm" onClick={() => setSettingsOpen(true)}><Settings size={15}/></IconButton>
        {compact && <IconButton label={t('inknote.action.pages')} size="sm" onClick={() => setPagesOpen(true)}><PanelRight size={16}/></IconButton>}
      </header>

      {error && (
        <div role="alert" className="flex shrink-0 items-center gap-2 border-b border-[var(--danger)] bg-[var(--danger-soft)] px-3 py-1.5 text-[length:var(--text-12)]">
          <span className="min-w-0 flex-1 truncate" title={error}>{error}</span>
          <button type="button" className="underline" onClick={() => void (note ? openNote(note.id, activeIndex) : bootstrap())}>{t('inknote.retry')}</button>
        </div>
      )}
      {IS_DEMO_MODE && (
        <div role="status" className="flex shrink-0 items-center justify-center border-b border-[var(--border-subtle)] bg-[var(--warning-soft)] px-3 py-1 text-[length:var(--text-11)] text-[var(--text-secondary)]">{t('inknote.demo_readonly')}</div>
      )}
      {!markup && settings && !leftToolbar && !note?.encrypted && (
        <div className={cn('relative z-[var(--z-float)] shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]', settings.toolbar === 'bottom' && 'order-3 border-b-0 border-t')}>
          <InkToolbar
            tool={tool}
            onUndo={() => void undoHistory()}
            onRedo={() => void redoHistory()}
            canUndo={canUndo}
            canRedo={canRedo}
            onChange={changeTool}
            onPages={() => compact ? setPagesOpen(true) : setPagesVisible((value) => !value)}
            onLayers={() => setLayersOpen(true)}
            onSettings={() => setSettingsOpen(true)}
            onRecord={() => setRecordingOpen(true)}
            onRead={readAloud}
            onMarkup={() => setMarkup((value) => !value)}
            onStickers={() => setStickersOpen(true)}
            onVersions={() => setVersionsOpen(true)}
            onLinks={() => setLinksOpen(true)}
            onAi={() => toggleAssistantDock()}
            favorites={settings.favorites}
            showFavorites={settings.favoritesBar}
            onApplyFavorite={applyFavorite}
            onSaveFavorite={saveFavorite}
          />
        </div>
      )}

      {conflictPage && (
        <div role="alert" className="flex shrink-0 items-center gap-2 border-b border-[var(--danger)] bg-[var(--danger-soft)] px-3 py-1.5 text-[length:var(--text-12)]">
          <span className="min-w-0 flex-1 truncate">{t('inknote.conflict')}</span>
          <button type="button" className="underline disabled:opacity-50" disabled={conflictBusy} onClick={() => void reloadConflict()}>{t('inknote.reload')}</button>
          <button type="button" className="underline disabled:opacity-50" disabled={conflictBusy} onClick={() => void saveConflictAsNew()}>{t('inknote.save_as_new_page')}</button>
        </div>
      )}

      {Object.keys(drafts).length > 0 && (
        <div role="status" className="flex shrink-0 items-center gap-2 border-b border-[var(--warning)] bg-[var(--warning-soft)] px-3 py-1.5 text-[length:var(--text-12)]">
          <span className="min-w-0 flex-1 truncate">{t('inknote.drafts.found', { count: String(Object.keys(drafts).length) })}</span>
          <button type="button" className="underline" onClick={() => void restoreDrafts()}>{t('inknote.drafts.restore')}</button>
          <button type="button" className="underline" onClick={() => void discardAllDrafts()}>{t('inknote.drafts.discard')}</button>
        </div>
      )}
      {settings?.autoBackup && backupError && (
        <div role="alert" className="flex shrink-0 items-center gap-2 border-b border-[var(--danger)] bg-[var(--danger-soft)] px-3 py-1.5 text-[length:var(--text-12)]">
          <span className="min-w-0 flex-1 truncate" title={backupError}>{t('inknote.backup_failed')}</span>
          <button type="button" className="underline" onClick={() => void retryAutoSnapshot()}>{t('inknote.backup_retry')}</button>
          <button type="button" className="underline" onClick={() => setNotebookExportOpen(true)}>{t('inknote.backup_export')}</button>
        </div>
      )}
      {offlineCacheError && (
        <div role="alert" className="flex shrink-0 items-center gap-2 border-b border-[var(--warning)] bg-[var(--warning-soft)] px-3 py-1.5 text-[length:var(--text-12)]">
          <span className="min-w-0 flex-1 truncate">{t('inknote.offline_cache_failed')}</span>
        </div>
      )}
      {(saveState === 'offline' || saveState === 'error') && !conflictPage && (
        <div role="alert" className="flex shrink-0 items-center gap-2 border-b border-[var(--warning)] bg-[var(--warning-soft)] px-3 py-1.5 text-[length:var(--text-12)]">
          <span className="min-w-0 flex-1 truncate">{saveState === 'offline' ? t('inknote.offline_hint') : t('inknote.save_failed')}</span>
          <button type="button" className="underline" onClick={() => void saveAll()}>{t('inknote.retry')}</button>
        </div>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {showLibrary && (
          <div className="w-[282px] shrink-0">
            <LibraryPanel selectedNotebookId={selectedNotebook} onSelectNotebook={setSelectedNotebook} />
          </div>
        )}
        <main className={cn('relative flex min-w-0 flex-1 overflow-hidden', leftToolbar ? 'flex-row' : 'flex-col')}>
          {opening && <div className="absolute inset-0 z-[var(--z-float)] flex items-center justify-center bg-[var(--bg-overlay)]"><LoadingBlock /></div>}
          {leftToolbar && settings && (
            <div className="relative z-[var(--z-float)] w-11 shrink-0 border-r border-[var(--border-subtle)] bg-[var(--bg-surface)]">
              <InkToolbar
                tool={tool}
                orientation="vertical"
                onUndo={() => void undoHistory()}
                onRedo={() => void redoHistory()}
                canUndo={canUndo}
                canRedo={canRedo}
                onChange={changeTool}
                onPages={() => setPagesOpen(true)}
                onLayers={() => setLayersOpen(true)}
                onSettings={() => setSettingsOpen(true)}
                onRecord={() => setRecordingOpen(true)}
                onRead={readAloud}
                onMarkup={() => setMarkup((value) => !value)}
                onStickers={() => setStickersOpen(true)}
                onVersions={() => setVersionsOpen(true)}
                onLinks={() => setLinksOpen(true)}
                onAi={() => toggleAssistantDock()}
                favorites={settings.favorites}
                showFavorites={settings.favoritesBar}
                onApplyFavorite={applyFavorite}
                onSaveFavorite={saveFavorite}
              />
            </div>
          )}
          {note && activePage && settings
            ? note.encrypted
              ? <InknoteLockedView note={note} pages={pages} unlocked={unlockedView} busy={lockBusy} onUnlock={() => void unlockView()} onUnlockEdit={() => void unlockForEdit()} onLock={() => void relock()} />
              : <InkCanvasArea
                note={note}
                page={activePage}
                pageIndex={activeIndex}
                pageCount={pages.length}
                previousPage={pages[activeIndex - 1] ?? null}
                nextPage={pages[activeIndex + 1] ?? null}
                settings={settings}
                tool={tool}
                activeLayerId={activeLayerId}
                onPrevPage={() => { const previous = pages[activeIndex - 1]; if (previous) setActivePage(previous.id) }}
                onNextPage={() => { const next = pages[activeIndex + 1]; if (next) setActivePage(next.id) }}
                onSelectPage={setActivePage}
                onEngine={(engine) => { engineRef.current = engine }}
              />
            : <div className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto p-6">
                <div className="my-auto w-full">
                <Empty title={t('inknote.empty_title')} description={t('inknote.empty_body')} action={
                  <div className="flex flex-col items-center gap-2">
                    <Button size="sm" variant="primary" icon={<Plus size={13}/>} disabled={!library?.notebooks[0]} onClick={() => void createNote(library?.notebooks[0]?.id)}>{t('inknote.new_note')}</Button>
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      <Button size="sm" variant="secondary" icon={<LayoutTemplate size={13}/>} onClick={() => setTemplatesOpen(true)}>{t('inknote.empty_templates')}</Button>
                      <Button size="sm" variant="secondary" icon={<Upload size={13}/>} disabled={IS_DEMO_MODE} onClick={() => importInput.current?.click()}>{t('inknote.empty_import')}</Button>
                    </div>
                  </div>
                } />
                </div>
              </div>}
        </main>
        {showPages && note && settings && (
          <InkPagesPanel note={note} pages={pages} activePageId={activePageId} settings={settings} onSelect={setActivePage} onClear={clearActivePage} onDeleteBlank={removeBlankPages} onCopyTo={() => setPickerMode('copy')} onAdd={() => void createPage(activePageId ?? undefined)} onDuplicate={(id) => void duplicatePage(id)} onDelete={removePage} onMove={movePage} />
        )}
        {assistantDockOpen && !note?.encrypted && <AssistantDock surface="inknote" inknote={assistantContext} onInsertAnswer={insertAssistantAnswer} onReadAnswer={readAssistantAnswer}/>}
      </div>

      {tabs.length > 0 && (
        <div role="toolbar" aria-label={t('inknote.tabs.label')} className="flex h-[calc(2rem+env(safe-area-inset-bottom))] shrink-0 items-center gap-0.5 border-t border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-1 pb-[env(safe-area-inset-bottom)]">
          <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
          {tabs.map((id) => {
            const meta = library?.notes.find((entry) => entry.id === id)
            if (!meta) return null
            return (
              <div key={id} className={cn('flex max-w-40 shrink-0 items-center rounded-[var(--r-xs)]', note?.id === id ? 'bg-[var(--bg-surface)]' : 'text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)]')}>
                <button type="button" aria-current={note?.id === id ? 'page' : undefined} onClick={() => void openNote(id)} className="min-w-0 flex-1 truncate px-2 py-1 text-left text-[length:var(--text-11)]">
                  {inknoteNoteTitle(meta)}
                </button>
                <IconButton label={t('inknote.close')} size="xs" onClick={() => { closeTab(id); if (note?.id === id) replaceAddress('/inknote') }}><X size={10}/></IconButton>
              </div>
            )
          })}
          </div>
          <IconButton label={t('inknote.open_note')} size="xs" onClick={() => setPickerMode('open')}><Plus size={11}/></IconButton>
        </div>
      )}

      <Drawer open={libraryOpen} onClose={() => setLibraryOpen(false)} title={t('inknote.library')} side="left" width={300}>
        <LibraryPanel selectedNotebookId={selectedNotebook} onSelectNotebook={setSelectedNotebook} onAfterOpen={() => setLibraryOpen(false)} embedded />
      </Drawer>
      <Drawer open={pagesOpen} onClose={() => setPagesOpen(false)} title={t('inknote.action.pages')} side="right" width={190}>
        {note && settings && <InkPagesPanel note={note} pages={pages} activePageId={activePageId} settings={settings} onSelect={(id) => { setActivePage(id); setPagesOpen(false) }} onClear={clearActivePage} onDeleteBlank={removeBlankPages} onCopyTo={() => setPickerMode('copy')} onAdd={() => void createPage(activePageId ?? undefined)} onDuplicate={(id) => void duplicatePage(id)} onDelete={removePage} onMove={movePage} />}
      </Drawer>
      {settings && <SettingsDrawer open={settingsOpen} onClose={() => setSettingsOpen(false)} note={note} settings={settings} onOpenSnapshots={() => { setSettingsOpen(false); setSnapshotsOpen(true) }} onOpenShortcuts={() => { setSettingsOpen(false); setShortcutsOpen(true) }} onOpenTemplates={() => { setSettingsOpen(false); setTemplatesOpen(true) }} pageCount={pages.length} onAddPage={() => void createPage(activePageId ?? undefined)} onDuplicatePage={() => { if (activePageId) void duplicatePage(activePageId) }} onClearPage={clearActivePage} onDeleteBlankPages={removeBlankPages} />}
      <SnapshotsDialog open={snapshotsOpen} onClose={() => setSnapshotsOpen(false)} />
      <RecordingPanel open={recordingOpen} noteId={note?.id ?? null} onClose={() => setRecordingOpen(false)} getEngine={() => engineRef.current} onPage={setActivePage} />
      <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file && note && activePage) void insertImage(file, note, activePage, activeLayerId).then((saved) => toast(saved ? { title: t('inknote.saved') } : { title: t('inknote.save_failed'), tone: 'danger' })).catch((error) => toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' })) }} />
      <input ref={imageInput} type="file" accept="image/*" hidden onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file && note && activePage) void insertImage(file, note, activePage, activeLayerId).then((saved) => toast(saved ? { title: t('inknote.saved') } : { title: t('inknote.save_failed'), tone: 'danger' })).catch((error) => toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' })) }} />
      <input ref={pdfInput} type="file" accept="application/pdf,.pdf" hidden onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) setPdfFile(file) }} />
      <input ref={attachInput} type="file" hidden onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file && note) void inknoteApi.uploadAsset(file, 'attachment', note.id).then(() => toast({ title: t('inknote.saved') })).catch((error) => toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' })) }} />
      <input ref={importInput} type="file" accept=".note,.notebook,.json,application/json" hidden onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) setImportFile(file) }} />
      {moreMenu && <Menu anchor={{ x: moreMenu.x, y: moreMenu.y }} open onClose={() => setMoreMenu(null)} items={moreMenu.items} />}
      {note && <FindDialog open={findOpen} onClose={() => setFindOpen(false)} pages={pages} onJump={(id) => { setActivePage(id); setFindOpen(false) }}/>}
      {note && <OutlineDialog open={outlineOpen} onClose={() => setOutlineOpen(false)} pages={pages} onJump={(id) => { setActivePage(id); setOutlineOpen(false) }}/>}
      {note && <StatsDialog open={statsOpen} onClose={() => setStatsOpen(false)} pages={pages} note={note}/>}
      <NotePickerDialog open={pickerMode !== null} onClose={() => setPickerMode(null)} title={pickerMode === 'copy' ? t('inknote.copy_page_to') : t('inknote.open_note')} excludeIds={pickerMode === 'open' ? tabs : []} onPick={(picked) => {
        if (pickerMode === 'copy') {
          if (!activePageId) return
          void copyPageTo(picked.id, activePageId).then(() => toast({ title: t('inknote.copied_page', { title: picked.title }) })).catch((error) => toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' }))
          return
        }
        void openNote(picked.id)
      }}/>
      <TemplateCenter open={templatesOpen} onClose={() => setTemplatesOpen(false)} notebookId={note?.notebookId ?? library?.notebooks[0]?.id ?? null}/>
      <LayersDialog open={layersOpen} onClose={() => setLayersOpen(false)} page={activePage} activeLayerId={activeLayerId} onActiveLayer={setActiveLayerId}/>
      {note && activePage && <StickerDialog open={stickersOpen} onClose={() => setStickersOpen(false)} noteId={note.id} pageId={activePage.id} layerId={activeLayerId}/>}
      {note && !note.encrypted && <VersionHistoryDialog open={versionsOpen} onClose={() => setVersionsOpen(false)} noteId={note.id} onRestored={() => openNote(note.id)}/>}
      {note && !note.encrypted && <LinksDialog open={linksOpen} onClose={() => setLinksOpen(false)} note={note} activePageId={activePageId}/>}
      {note && !note.encrypted && <ShareDialog open={shareOpen} onClose={() => setShareOpen(false)} noteId={note.id}/>}
      {note && activePage && !note.encrypted && <StudyDialog open={studyOpen} onClose={() => setStudyOpen(false)} noteId={note.id} pageId={activePage.id} onOpenNote={(targetNoteId, targetPageId) => {
        setStudyOpen(false)
        void openNote(targetNoteId).then(() => {
          const state = useInknoteStore.getState()
          if (state.pages.some((page) => page.id === targetPageId)) state.setActivePage(targetPageId)
        })
      }}/>}
      <AttachmentsDialog open={attachmentsOpen} onClose={() => setAttachmentsOpen(false)} note={note}/>
      <ScanDialog open={scanOpen} onClose={() => setScanOpen(false)} notebookId={note?.notebookId ?? library?.notebooks[0]?.id ?? null}/>
      {note && settings && <ExportLibraryPdfDialog open={libraryPdfOpen} onClose={() => setLibraryPdfOpen(false)} notes={(library?.notes ?? []).filter((entry) => entry.notebookId === note.notebookId)} settings={settings}/>}
      {note && settings && <ExportProgressDialog open={longImageOpen} onClose={() => setLongImageOpen(false)} title={t('inknote.action.export_long_image')} actionLabel={t('inknote.action.export_long_image')} doneMessage={t('inknote.export.long_done')} run={(options) => exportLongImage(note, pages, settings, { title: note.title, ...options })}/>}
      <ExportProgressDialog open={notebookExportOpen} onClose={() => setNotebookExportOpen(false)} title={t('inknote.action.export_notebook')} hint={t('inknote.export.notebook_hint')} actionLabel={t('inknote.action.export_notebook')} doneMessage={t('inknote.export.notebook_done')} run={exportNotebookFile}/>
      <ImportNoteDialog open={importFile !== null} onClose={() => setImportFile(null)} file={importFile} notebookId={note?.notebookId ?? library?.notebooks[0]?.id ?? null}/>
      <PdfImportDialog open={pdfFile !== null} onClose={() => setPdfFile(null)} file={pdfFile} notebookId={note?.notebookId ?? library?.notebooks[0]?.id ?? null}/>
      {note && settings && <ExportPdfDialog open={pdfExportOpen} onClose={() => setPdfExportOpen(false)} note={note} pages={pages} settings={settings}/>}
      <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)}/>
      {settings && <WelcomeDialog open={initialized && !settings.welcomeSeen} onStart={() => void updateSettings({ welcomeSeen: true })} onClose={() => void updateSettings({ welcomeSeen: true })}/>}
      {presentationOpen && note && <PresentationOverlay note={note} pages={pages} initialIndex={activeIndex} onClose={closePresentation} />}
      <ConfirmHost />
      <PromptHost />
    </div>
  )
}

function saveStateLabel(state: InknoteSaveState): string {
  if (state === 'saving') return t('inknote.saving')
  if (state === 'pending') return t('inknote.save')
  if (state === 'offline') return t('inknote.offline')
  if (state === 'error') return t('inknote.save_failed')
  if (state === 'conflict') return t('inknote.conflict')
  if (state === 'idle') return t('inknote.not_saved')
  return t('inknote.saved')
}

function snapSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function SnapshotsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const toast = useUi((state) => state.toast)
  const [items, setItems] = useState<{ id: string; label: string; noteCount: number; size: number; createdAt: number }[]>([])
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const load = useCallback(() => {
    if (!open) return
    setLoading(true)
    setLoadError(false)
    void inknoteApi.snapshots().then((response) => {
      setItems(response.snapshots)
      setLoading(false)
    }).catch(() => {
      setLoadError(true)
      setLoading(false)
    })
  }, [open])
  useEffect(() => { void load() }, [load])
  return (
    <Modal open={open} onClose={onClose} title={t('inknote.settings.snapshots')} width={520}>
      <div className="space-y-1">
        <div className="mb-2 flex items-center gap-2">
          <Button size="sm" variant="primary" loading={busy} onClick={() => { setBusy(true); void inknoteApi.createSnapshot('manual').then(load).catch((error) => toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' })).finally(() => setBusy(false)) }}>{t('inknote.settings.snapshots')}</Button>
          <span className="text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">{t('inknote.snapshots.retention')}</span>
        </div>
        {loading && <LoadingBlock />}
        {loadError && (
          <div role="alert" className="py-4 text-center">
            <p className="text-[length:var(--text-12)] text-[var(--danger)]">{t('inknote.load_failed')}</p>
            <Button size="sm" variant="secondary" className="mt-2" onClick={load}>{t('inknote.retry')}</Button>
          </div>
        )}
        {!loading && !loadError && items.length === 0 && <p className="py-4 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('inknote.snapshots.empty')}</p>}
        {!loading && !loadError && items.map((item) => (
          <div key={item.id} className="flex items-center gap-2 rounded-[var(--r-sm)] border border-[var(--border-subtle)] px-2 py-1.5">
            <span className="min-w-0 flex-1 truncate text-[length:var(--text-12)]">{new Date(item.createdAt).toLocaleString()} · {t('inknote.snapshots.notes', { count: String(item.noteCount) })} · {snapSize(item.size)}{item.label !== 'manual' ? ` · ${item.label}` : ''}</span>
            <button type="button" className="text-[length:var(--text-11)] underline" onClick={() => void (async () => {
              const ok = await confirm({ title: t('inknote.restore'), description: t('inknote.snapshots.restore_confirm'), confirmLabel: t('inknote.restore') })
              if (!ok) return
              try {
                await inknoteApi.restoreSnapshot(item.id)
                onClose()
                void useInknoteStore.getState().bootstrap()
              } catch (error) {
                toast({ title: String(error), tone: 'danger' })
              }
            })()}>{t('inknote.restore')}</button>
            <button type="button" className="text-[length:var(--text-11)] text-[var(--danger)]" onClick={() => void inknoteApi.deleteSnapshot(item.id).then(load).catch((error) => toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' }))}>{t('inknote.delete')}</button>
          </div>
        ))}
      </div>
    </Modal>
  )
}
