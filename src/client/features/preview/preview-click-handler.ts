import type * as React from 'react'
import { t } from '../../lib/i18n'
import { decodeDataValue } from '../../lib/markdown/data-attr'
import { parseSerializedNoteButtonSpec } from '@shared/note-button'
import { canRunButtonInReadOnly, runNoteButtonSpec } from './note-button-runner'
import { parseWikiTarget } from '../../lib/markdown/renderer'
import { toggleCodeBlockCollapse } from '../../lib/markdown/enhance'
import { useNotes } from '../../store/notes'
import { findNoteByTitle } from '../../store/notes-selectors'
import { useUi } from '../../store/ui'
import { selectMarkdownTab } from './markdown-tabs'
import { resetMermaidNode } from '../../lib/markdown/enhance'
import { capturePreviewViewport, restorePreviewViewport } from './preview-viewport'
import { revealPreviewTarget } from './markdown-tabs'
import { scrollElementIntoView, scrollToWikiTarget } from './preview-scroll'
import { handleBlockToolbarClick } from './block-actions'
import type { BlockActionContext } from './block-overlay'
import { openTagPageByName, wantsTagPage } from "@/features/tags/tagMutations"
import { preferredScrollBehavior } from '../../lib/motion'

export function createPreviewClickHandler({
  hostRef,
  scrollerRef,
  blockActionContext,
  startMermaidRender,
  copyResetTimersRef,
  content,
  committedSourceRef,
  sourceNoteId,
  editContent,
  toast,
  readOnly,
  tabScope,
  wikiScrollCleanupRef,
  wikiNavigationRef,
  onWikiLink,
  onTagClick,
  openNote,
  createNote,
  openView,
  setLightbox,
}: {
  hostRef: React.RefObject<HTMLDivElement | null>
  scrollerRef: React.RefObject<HTMLDivElement | null>
  blockActionContext: () => BlockActionContext
  startMermaidRender: () => void
  copyResetTimersRef: React.RefObject<Map<HTMLElement, number>>
  content: string
  committedSourceRef: React.RefObject<string>
  sourceNoteId: string | null | undefined
  editContent: (id: string, content: string) => void
  toast: (input: { title: string; tone: 'danger' | 'warning' | 'success' }) => void
  readOnly: boolean
  tabScope: { noteId: string | null; userId: string | null }
  wikiScrollCleanupRef: React.RefObject<() => void>
  wikiNavigationRef: React.RefObject<number>
  onWikiLink?: (target: ReturnType<typeof parseWikiTarget>) => boolean
  onTagClick?: (name: string) => boolean
  openNote: (id: string) => Promise<unknown>
  createNote: (input: { title: string; open: boolean }) => Promise<string | null | undefined>
  openView: (view: 'tag', options: { tag: string }) => void
  setLightbox: (input: { src: string; alt: string }) => void
}) {
  return (event: React.MouseEvent) => {
    const target = event.target as HTMLElement

    if (handleBlockToolbarClick(event, target, blockActionContext())) return

    const noteButton = target.closest<HTMLButtonElement>('[data-note-button]')
    if (noteButton) {
      event.preventDefault()
      if (noteButton.disabled) return
      const spec = parseSerializedNoteButtonSpec(decodeDataValue(noteButton.dataset.buttonSpec))
      if (!spec) {
        toast({ title: t('preview.button_invalid'), tone: 'warning' })
        return
      }
      if (readOnly && !canRunButtonInReadOnly(spec)) return
      void runNoteButtonSpec(spec, {
        noteId: sourceNoteId ?? null,
        content,
        readOnly,
        openNote,
        editContent,
        ...(onWikiLink ? { onWikiLink } : {}),
      }).catch(() => toast({ title: t('preview.button_action_failed'), tone: 'danger' }))
      return
    }

    const mermaidRetry = target.closest<HTMLElement>('[data-mermaid-retry]')
    if (mermaidRetry) {
      const block = mermaidRetry.closest<HTMLElement>('[data-mermaid]')
      if (block) {
        const scroller = scrollerRef.current
        const host = hostRef.current
        const snapshot =
          scroller && host ? capturePreviewViewport(scroller, host) : null
        resetMermaidNode(block)
        if (snapshot && scroller && host) restorePreviewViewport(scroller, host, snapshot)
        startMermaidRender()
      }
      return
    }

    const copyButton = target.closest<HTMLElement>('[data-copy]')
    if (copyButton) {
      const code = copyButton.closest('.code-block')?.querySelector('pre')?.textContent ?? ''
      if (!navigator.clipboard?.writeText) {
        toast({ title: t("preview.could_not_copy"), tone: 'danger' })
        return
      }
      void navigator.clipboard
        .writeText(code)
        .then(() => {
          if (!hostRef.current?.contains(copyButton)) return
          const existingTimer = copyResetTimersRef.current.get(copyButton)
          if (existingTimer !== undefined) window.clearTimeout(existingTimer)
          copyButton.textContent = t("common.copied")
          copyButton.classList.add('copied')
          const timer = window.setTimeout(() => {
            if (hostRef.current?.contains(copyButton)) {
              copyButton.textContent = t("common.copy")
              copyButton.classList.remove('copied')
            }
            copyResetTimersRef.current.delete(copyButton)
          }, 900)
          copyResetTimersRef.current.set(copyButton, timer)
        })
        .catch(() => toast({ title: t("preview.could_not_copy"), tone: 'danger' }))
      return
    }

    const collapseButton = target.closest<HTMLButtonElement>('[data-code-collapse]')
    if (collapseButton) {
      toggleCodeBlockCollapse(collapseButton)
      return
    }

    const checkbox = target.closest<HTMLInputElement>('input[type="checkbox"]')
    if (checkbox) {
      if (checkbox.disabled || checkbox.closest('.note-embed-body')) return
      // A published article has no note to write a tick back to, so the box keeps its state.
      if (readOnly) {
        event.preventDefault()
        return
      }

      const checked = checkbox.checked
      const line = Number(checkbox.dataset.taskLine)
      if (Number.isInteger(line) && line >= 0) {
        const committedSource = committedSourceRef.current
        if (content !== committedSource) {
          checkbox.checked = !checked
          toast({ title: t("preview.the_preview_is_updating_try_again_in_a_moment"), tone: 'warning' })
          return
        }
        // The same primitive the editor and the query results use, so a tick here advances the
        // reader's status cycle rather than forcing the box to `x` regardless of what it was.
        // Only the module import is async; the rewrite itself is a pure string function.
        void import('../../lib/tasks/service').then(({ toggleTaskLinesInSource }) => {
          const next = toggleTaskLinesInSource(committedSource, [line])
          if (next === null || !sourceNoteId) {
            checkbox.checked = !checked
            toast({ title: t("preview.could_not_update_this_task"), tone: 'warning' })
            return
          }
          editContent(sourceNoteId, next)
        })
      }
      return
    }

    const tabButton = target.closest<HTMLButtonElement>('[data-tab-button]')
    if (tabButton) {
      event.preventDefault()
      selectMarkdownTab(tabButton, tabScope)
      return
    }

    const wikilink = target.closest<HTMLElement>('[data-wikilink]')
    if (wikilink) {
      event.preventDefault()
      const parsed = parseWikiTarget(decodeDataValue(wikilink.dataset.wikilink))
      if (readOnly) {
        // A public page resolves note links through its host; a heading or block target points
        // inside this very article, so it scrolls exactly as it does in the note app.
        if (parsed.noteTitle) onWikiLink?.(parsed)
        else wikiScrollCleanupRef.current = scrollToWikiTarget(hostRef, parsed, () => true)
        return
      }
      wikiScrollCleanupRef.current()
      const navigation = ++wikiNavigationRef.current
      const note = parsed.noteTitle ? findNoteByTitle(parsed.noteTitle) : sourceNoteId ? useNotes.getState().notes[sourceNoteId] : undefined
      if (note) {
        void openNote(note.id).then(() => {
          const isCurrent = () =>
            navigation === wikiNavigationRef.current &&
            useUi.getState().activeNoteId === note.id
          if (!isCurrent()) return
          wikiScrollCleanupRef.current = scrollToWikiTarget(hostRef, parsed, isCurrent)
        })
      } else if (parsed.noteTitle) {
        void createNote({ title: parsed.noteTitle, open: false }).then((id) => {
          if (!id) return
          toast({ title: t("preview.created_title", { title: parsed.noteTitle }), tone: 'success' })
          if (
            navigation === wikiNavigationRef.current &&
            useUi.getState().activeNoteId === sourceNoteId
          ) {
            void openNote(id)
          }
        })
      }
      return
    }

    const blockReference = target.closest<HTMLElement>('[data-block-ref]')
    if (blockReference) {
      event.preventDefault()
      scrollElementIntoView(hostRef.current?.querySelector(`#${CSS.escape(`^${blockReference.dataset.blockRef ?? ''}`)}`))
      return
    }

    const tag = target.closest<HTMLElement>('[data-tag]')
    if (tag) {
      event.preventDefault()
      const name = decodeDataValue(tag.dataset.tag)
      if (readOnly) {
        onTagClick?.(name)
        return
      }
      // Alt/opt or cmd/ctrl turns a tag in the reading view into its tag page, the way the
      // reference plugin does; a plain click still just filters.
      if (wantsTagPage(event)) {
        void openTagPageByName(name)
        return
      }
      openView('tag', { tag: name })
      return
    }

    const image = target.closest<HTMLImageElement>('img')
    if (image?.src) {
      event.preventDefault()
      setLightbox({ src: image.src, alt: image.alt })
      return
    }

    const anchor = target.closest<HTMLAnchorElement>('a[href^="#"]')
    if (anchor) {
      event.preventDefault()
      const rawId = anchor.getAttribute('href')!.slice(1)
      let id = rawId
      try {
        id = decodeURIComponent(rawId)
      } catch {
        // A heading id is percent-encoded by the renderer, but a hand-written href may hold a bare
        // `%`, which is not a valid escape; falling back to the raw fragment is what a browser does,
        // so a failed decode is not worth reporting.
      }
      const heading = hostRef.current?.querySelector(`#${CSS.escape(id)}`)
      revealPreviewTarget(heading)
      heading?.scrollIntoView({ behavior: preferredScrollBehavior(), block: 'start' })
    }
  }

}
