import { useEffect } from 'react'
import type { Dispatch, SetStateAction, MutableRefObject } from 'react'
import { replaceAddress } from '../../lib/app-history'
import { useInknoteStore } from './store'
import type { InknoteEngineApi } from './engine/inknote-engine'
import { clearInknoteSession, hasInknoteSession } from './note-lock'

/** Lifecycle, routing, tab-sync and cross-tab refresh effects for the Inknote workspace. */
export function useInknoteAppSync({ engineRef, setTitle, setUnlockedView, setActiveLayerId }: {
  engineRef: MutableRefObject<InknoteEngineApi | null>
  setTitle: Dispatch<SetStateAction<string>>
  setUnlockedView: Dispatch<SetStateAction<boolean>>
  setActiveLayerId: Dispatch<SetStateAction<string | null>>
}): void {
  const bootstrap = useInknoteStore((state) => state.bootstrap)
  const initialized = useInknoteStore((state) => state.initialized)
  const note = useInknoteStore((state) => state.note)
  const openNote = useInknoteStore((state) => state.openNote)
  const activePage = useInknoteStore((state) => state.pages.find((page) => page.id === state.activePageId) ?? state.pages[0] ?? null)
  const settings = useInknoteStore((state) => state.library?.settings)
  const tabs = useInknoteStore((state) => state.tabs)
  const updateSettings = useInknoteStore((state) => state.updateSettings)
  const saveAll = useInknoteStore((state) => state.saveAll)
  const replayOfflineDrafts = useInknoteStore((state) => state.replayOfflineDrafts)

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
}
