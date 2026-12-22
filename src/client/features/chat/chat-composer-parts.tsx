/** Chat composer presentational components and time-based greeting. */

import { ArrowUpRight, FileText, FolderOpen, ListChecks, PanelRight, X } from 'lucide-react'

import { t } from '../../lib/i18n'

import { cn } from '../../lib/cn'
import { relativeTime } from '../../lib/time'

import { useUi } from '../../store/ui'
import { useNotes } from '../../store/notes'
import { useAssistant } from './assistant-store'

import { SUGGESTION_KEYS } from './ChatViewSupport'

export function EmptyChat({ onPick }: { onPick: (text: string) => void }) {
  const agentName = useAssistant((state) => state.settings?.agentName)
  const conversations = useAssistant((state) => state.conversations)
  const openConversation = useAssistant((state) => state.openConversation)
  const greeting = hourGreeting()
  return (
    <div className="mx-auto flex min-h-full w-full max-w-[620px] flex-col justify-center px-5 py-8">
      <p className="text-[length:var(--text-11)] font-semibold uppercase tracking-[var(--tracking-label)] text-[var(--text-quaternary)]">
        {agentName || t('assistant.app.title')}
      </p>
      <h2 className="mt-2 font-serif text-[length:var(--text-22)] font-semibold tracking-[var(--tracking-title)] text-[var(--text-primary)]">
        {greeting}
      </h2>
      <p className="mt-1 text-[length:var(--text-13)] text-[var(--text-secondary)]">{t('assistant.chat.prompt')}</p>
      <ul className="mt-5 flex flex-col gap-1.5">
        {SUGGESTION_KEYS.map((key) => (
          <li key={key}>
            <button
              type="button"
              onClick={() => onPick(t(key))}
              className={cn(
                'group flex w-full items-center justify-between gap-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-left text-[length:var(--text-12-5)]',
                'text-[var(--text-secondary)] transition-[background-color,border-color,color] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
                'hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              <span className="min-w-0">{t(key)}</span>
              <ArrowUpRight size={13} className="shrink-0 text-[var(--text-quaternary)] transition-colors duration-[var(--dur-fast)] group-hover:text-[var(--accent)]" />
            </button>
          </li>
        ))}
      </ul>
      {conversations.length > 0 && (
        <div className="mt-7">
          <p className="mb-1.5 text-[length:var(--text-10-5)] font-semibold uppercase tracking-[var(--tracking-label)] text-[var(--text-quaternary)]">
            {t('assistant.chat.recent')}
          </p>
          <ul className="flex flex-col">
            {conversations.slice(0, 4).map((conversation) => (
              <li key={conversation.id}>
                <button
                  type="button"
                  onClick={() => void openConversation(conversation.id)}
                  className="flex w-full items-baseline justify-between gap-3 rounded-[var(--r-sm)] px-2 py-1 text-left text-[length:var(--text-12)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <span className="min-w-0 truncate">{conversation.title || t('assistant.chat.untitled')}</span>
                  <span className="shrink-0 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{relativeTime(conversation.updatedAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

/**
 * The context the notebook's own pointer is adding to the next turn.
 *
 * The open note and folder ride along with every turn so "summarise this" works without naming anything,
 * but a pointer the reader cannot see is one they cannot correct — so each is drawn here and can be
 * taken off. Taking one off lasts for this thread only; the next thread starts from the pointer again.
 */
export function ContextStrip() {
  const dockSurface = useAssistant((state) => state.dockSurface)
  const activeNoteId = useUi((state) => state.activeNoteId)
  const folderId = useUi((state) => state.folderId)
  const noteTitle = useNotes((state) => (activeNoteId ? state.notes[activeNoteId]?.title : undefined))
  const folderName = useNotes((state) => (folderId ? state.folders.find((folder) => folder.id === folderId)?.name : undefined))
  const noteOn = useAssistant((state) => state.noteContextOn)
  const folderOn = useAssistant((state) => state.folderContextOn)
  const canvasOpen = useAssistant((state) => state.canvasOpen)
  const canvasOn = useAssistant((state) => state.canvasContextOn)
  const activeArtifactId = useAssistant((state) => state.activeArtifactId)
  const artifactTitle = useAssistant((state) => state.artifacts.find((entry) => entry.id === state.activeArtifactId)?.title)
  const todoContext = useAssistant((state) => state.todoContext)
  const todoOn = useAssistant((state) => state.todoContextOn)
  const setNoteContext = useAssistant((state) => state.setNoteContext)
  const setFolderContext = useAssistant((state) => state.setFolderContext)
  const setCanvasContext = useAssistant((state) => state.setCanvasContext)
  const setTodoContextOn = useAssistant((state) => state.setTodoContextOn)
  const chips: Array<{ id: string, icon: React.ReactNode, label: string, onRemove: () => void }> = []
  if (activeNoteId && noteOn) {
    chips.push({ id: 'note', icon: <FileText size={12} />, label: noteTitle || t('assistant.context.note'), onRemove: () => setNoteContext(false) })
  }
  if (folderId && folderOn) {
    chips.push({ id: 'folder', icon: <FolderOpen size={12} />, label: folderName || t('assistant.context.folder'), onRemove: () => setFolderContext(false) })
  }
  if (canvasOpen && canvasOn && activeArtifactId) {
    chips.push({
      id: 'canvas',
      icon: <PanelRight size={12} />,
      label: t('assistant.context.canvas', { title: artifactTitle || t('assistant.canvas.untitled') }),
      onRemove: () => setCanvasContext(false),
    })
  }
  if (dockSurface === 'todos' && todoContext && todoOn) {
    const label = todoContext.taskTitle ?? todoContext.listName ?? todoContext.tagName ?? t('todo.view.board')
    chips.push({ id: 'todo', icon: <ListChecks size={12} />, label, onRemove: () => setTodoContextOn(false) })
  }
  // Outside the notebook the note/folder/canvas pointers name a document the reader is not looking at,
  // so nothing of the notebook is drawn here; the dock draws the context the current surface opened.
  // Mutating the list rather than returning early keeps every hook above on the same path.
  if (dockSurface !== 'notebook') chips.length = 0
  if (!chips.length) return null
  return (
    <div role="group" aria-label={t('assistant.context.title')} className="flex flex-wrap items-center gap-1 px-1 pt-0.5">
      {chips.map((chip) => (
        <span
          key={chip.id}
          className="inline-flex min-w-0 items-center gap-1 rounded-[var(--r-sm)] bg-[var(--bg-inset)] px-1.5 py-0.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]"
        >
          <span aria-hidden className="shrink-0 text-[var(--text-quaternary)]">{chip.icon}</span>
          <span className="max-w-[180px] truncate">{chip.label}</span>
          <button
            type="button"
            aria-label={t('assistant.context.remove', { name: chip.label })}
            onClick={chip.onRemove}
            className="ink-tap-pad relative shrink-0 text-[var(--text-quaternary)] transition-colors hover:text-[var(--text-secondary)]"
          >
            <X size={11} />
          </button>
        </span>
      ))}
    </div>
  )
}

export function hourGreeting(): string {
  const hour = new Date().getHours()
  if (hour < 6) return t('assistant.chat.greeting_late')
  if (hour < 12) return t('assistant.chat.greeting_morning')
  if (hour < 18) return t('assistant.chat.greeting_afternoon')
  return t('assistant.chat.greeting_evening')
}
