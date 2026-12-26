import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, mergeSettings } from '@shared/constants'
import type { NoteSummary } from '@shared/types'
import { initI18n, t } from '../../lib/i18n'
import { useNotes } from '../../store/notes'
import { useSession } from '../../store/session'
import { useUi } from '../../store/ui'
import { openEmojiPicker } from '../../store/emoji-picker'
import { appCommands, findAppCommand, runAppCommand } from './registry'
import { takeRssSection } from '../rss/rss-commands'

vi.mock('../../store/emoji-picker', () => ({ openEmojiPicker: vi.fn() }))

const note: NoteSummary = {
  id: 'note-1', title: 'Alpha', excerpt: 'Text', folderId: null, tags: [],
  isPinned: false, isStarred: false, isArchived: false, wordCount: 1, charCount: 4,
  rev: 1, position: 0, createdAt: 1, updatedAt: 1, deletedAt: null,
}
const originalNotes = useNotes.getState()
const originalUi = useUi.getState()
const originalSession = useSession.getState()

const LINTER_COMMAND_IDS = [
  'cmd-lint-all',
  'cmd-lint-note',
  'cmd-lint-preview',
  'cmd-lint-paste-plain',
  'cmd-lint-folder',
  'cmd-lint-ignore-note',
  'cmd-lint-ignore-folder',
]

function openTheNote(): void {
  useNotes.setState({ notes: { [note.id]: note }, folders: [], tags: [], hydrated: true, loading: false })
  useUi.setState({ activeNoteId: note.id })
}

function setLinter(enabled: boolean): void {
  useSession.setState({ settings: mergeSettings({ linter: { ...DEFAULT_SETTINGS.linter, enabled } }) })
}

beforeEach(async () => {
  await initI18n()
  vi.mocked(openEmojiPicker).mockClear()
  openTheNote()
  setLinter(true)
})

afterEach(() => {
  useNotes.setState(originalNotes)
  useUi.setState(originalUi)
  useSession.setState(originalSession)
})

function renderable(value: unknown): boolean {
  return typeof value === 'function'
    || (typeof value === 'object' && value !== null && '$$typeof' in value)
}

describe('the command registry', () => {
  it('lists every command with the pieces the palette renders', () => {
    const commands = appCommands()
    // A snapshot of the list, so a command that quietly disappears is caught. It moves when one is
    // added on purpose — the three P2 entries are the assistant's own: folder summary, tag suggestions,
    // and deep research; the five after them are the chat's actions (`chat-*`); then Templater's four
    // (`cmd-templater-*`: insert, create, replace, and the cursor jump); the four that open the to-do
    // app, put a note selection in it, or read today's list; the three the QR-code tool adds; the
    // thirteen of the colour tool — one per view (`cmd-color-studio` … `cmd-color-settings`) plus the
    // copy, the token scale and the picker; the four email entries (inbox, compose, settings,
    // contacts); today's diary; and the named-workspace save command.
    expect(commands.length, 'the palette used to own this list; nothing may be dropped on the way out').toBe(104)
    expect(new Set(commands.map((entry) => entry.id)).size).toBe(commands.length)
    for (const entry of commands) {
      expect(entry.kind).toBe('command')
      expect(entry.label.trim()).not.toBe('')
      expect(entry.group.trim()).not.toBe('')
      expect(typeof entry.run).toBe('function')
      // Lucide components are forwardRef objects, so a plain `typeof === 'function'` check is wrong.
      expect(renderable(entry.icon), `the icon of ${entry.id}`).toBe(true)
    }
  })

  it('sends the reader to the RSS app and names the screen it asked for', () => {
    const asks = [['cmd-rss-open', 'reader'], ['cmd-rss-manage', 'manage'], ['cmd-rss-discover', 'discover'], ['cmd-rss-health', 'health']] as const
    for (const [id, section] of asks) {
      window.history.replaceState(null, '', '/notes')
      takeRssSection()
      expect(runAppCommand(id).ok, id).toBe(true)
      expect(window.location.pathname, id).toBe('/rss')
      expect(takeRssSection(), id).toBe(section)
    }
    // Taking it clears it, which is what stops the back button reopening the same dialog.
    expect(takeRssSection()).toBeNull()
  })

  it('keeps the note-bound commands out of the list until a note is open', () => {
    expect(findAppCommand('cmd-star')).not.toBeNull()
    useUi.setState({ activeNoteId: null })
    const withoutNote = new Set(appCommands().map((entry) => entry.id))
    expect(withoutNote.has('cmd-new'), 'an app-wide command never needs a note').toBe(true)
    expect(withoutNote.has('cmd-star'), 'starring the current note needs a current note').toBe(false)
  })

  it('takes the linter family away with its own switch, not the note', () => {
    for (const id of LINTER_COMMAND_IDS) expect(findAppCommand(id), id).not.toBeNull()
    setLinter(false)
    const ids = new Set(appCommands().map((entry) => entry.id))
    for (const id of LINTER_COMMAND_IDS) {
      expect(ids.has(id), `the palette already hides ${id}, so a macro must not run it either`).toBe(false)
    }
    expect(ids.has('cmd-star'), 'the rest of the list is untouched').toBe(true)
    expect(runAppCommand('cmd-lint-note')).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('runs a command by id without the palette being open', () => {
    const result = runAppCommand('cmd-emoji')
    expect(result).toEqual({ ok: true })
    expect(openEmojiPicker).toHaveBeenCalledTimes(1)
  })

  it('opens each readable note with equal probability and skips deleted or encrypted notes', () => {
    const readable = [
      note,
      { ...note, id: 'note-2', title: 'Beta', isArchived: true },
      { ...note, id: 'note-3', title: 'Gamma' },
    ]
    const excluded = [
      { ...note, id: 'deleted-note', deletedAt: 2 },
      { ...note, id: 'encrypted-note', isEncrypted: true },
    ]
    useNotes.setState({ notes: Object.fromEntries([...readable, ...excluded].map((entry) => [entry.id, entry])) })
    const openNote = vi.spyOn(useNotes.getState(), 'openNote').mockResolvedValue(undefined)
    try {
      for (const [index, draw] of [0, 0.4, 0.8].entries()) {
        const command = appCommands(() => draw).find((entry) => entry.id === 'cmd-random-note')
        expect(command, 'the random-note command is available to the palette and macros').toBeDefined()
        expect(command!.label).toBe(t('command.random_note'))
        command!.run()
        expect(openNote).toHaveBeenNthCalledWith(index + 1, readable[index]!.id)
      }
      expect(openNote).toHaveBeenCalledTimes(readable.length)
    } finally {
      openNote.mockRestore()
    }
  })

  it('keeps the random-note command available but does nothing when no readable notes exist', () => {
    useNotes.setState({ notes: {
      'deleted-note': { ...note, id: 'deleted-note', deletedAt: 2 },
      'encrypted-note': { ...note, id: 'encrypted-note', isEncrypted: true },
    } })
    useUi.setState({ activeNoteId: null })
    const openNote = vi.spyOn(useNotes.getState(), 'openNote').mockResolvedValue(undefined)
    const random = vi.spyOn(Math, 'random').mockReturnValue(0)
    try {
      expect(runAppCommand('cmd-random-note')).toEqual({ ok: true })
      expect(openNote).not.toHaveBeenCalled()
      expect(random).not.toHaveBeenCalled()
    } finally {
      random.mockRestore()
      openNote.mockRestore()
    }
  })

  it('opens the notes property table from the shared command registry', () => {
    useUi.setState({ panel: null })
    expect(runAppCommand('cmd-notes-property-table')).toEqual({ ok: true })
    expect(useUi.getState().panel).toBe('notes-table')
  })

  it('opens the notes webhook manager from the shared command registry', () => {
    useUi.setState({ panel: null })
    expect(runAppCommand('cmd-notes-webhooks')).toEqual({ ok: true })
    expect(useUi.getState().panel).toBe('notes-webhooks')
  })

  it('refuses an id it does not know instead of doing nothing quietly', () => {
    expect(runAppCommand('cmd-nope')).toEqual({ ok: false, reason: 'unavailable' })
    expect(runAppCommand('   ')).toEqual({ ok: false, reason: 'unavailable' })
    expect(openEmojiPicker).not.toHaveBeenCalled()
  })

  it('refuses a command whose note has gone away', () => {
    useUi.setState({ activeNoteId: null })
    expect(runAppCommand('cmd-delete'), 'the id is known but not offered right now').toEqual({ ok: false, reason: 'unavailable' })
  })

  it('names the three layout commands one family and points each at its own mode', () => {
    const modes = [
      { id: 'cmd-layout-edit', key: 'command.layout_editor_only', layout: 'live' },
      { id: 'cmd-layout-split', key: 'command.layout_split_view', layout: 'split' },
      { id: 'cmd-layout-preview', key: 'command.layout_preview_only', layout: 'preview' },
    ] as const
    const saved = vi.spyOn(useSession.getState(), 'updateSettings').mockImplementation(() => {})
    try {
      for (const mode of modes) {
        const command = findAppCommand(mode.id)
        expect(command, `the palette lost ${mode.id}`).not.toBeNull()
        expect(command!.label, `${mode.id} has to read as a layout command`).toBe(t(mode.key))
        expect(runAppCommand(mode.id)).toEqual({ ok: true })
        expect(saved.mock.lastCall?.[0], `${mode.id} must pick the layout its name promises`)
          .toEqual({ preview: { layout: mode.layout } })
        saved.mockClear()
      }
      // The palette matches on the label, so the shared prefix is what makes one query find all three.
      const shared = modes.map((mode) => findAppCommand(mode.id)!.label).reduce(commonPrefix)
      expect(shared.length, `the three labels no longer start alike: ${JSON.stringify(modes.map((mode) => findAppCommand(mode.id)!.label))}`).toBeGreaterThanOrEqual(3)
    } finally {
      saved.mockRestore()
    }
  })
})

function commonPrefix(one: string, two: string): string {
  let index = 0
  while (index < one.length && index < two.length && one[index] === two[index]) index += 1
  return one.slice(0, index)
}
