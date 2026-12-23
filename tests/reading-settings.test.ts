// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_READER_SETTINGS, readerProfile, useReaderSettings } from '../src/client/features/reading/store/reader-settings'
import type { ReaderSettings } from '../src/client/features/reading/store/reader-settings'
import { READER_THEME_ORDER, type ReaderThemeName } from '../src/client/features/reading/themes'

type Key = keyof typeof DEFAULT_READER_SETTINGS

/** One legal value per setting, none of them the default, so a dropped write is visible. */
const CHANGED: ReaderSettings = {
  theme: 'night', fontSize: 22, lineHeight: 2, letterSpacing: 0.1, paragraphSpacing: 1.5,
  fontFamily: 'sans', customFamily: 'Noto Serif',
  importedFonts: [{ id: 'f1', family: 'Inkstone Test', label: 'test.ttf', bytes: 2048 }],
  columns: 2, margin: 40, textAlign: 'justify', hyphenate: true, firstLineIndent: false,
  readMode: 'scroll', writingMode: 'vertical', punctuationSpacing: false, shelfView: 'covers', focusParagraph: true, pageTurnAnimation: false, showFigures: false, loadExternalImages: true, immersive: false,
  pageButtons: 'hover', defaultHighlightColor: 'blue', selectionLabels: true, timerEnabled: false,
  dailyGoalMinutes: 30, translateEnabled: true, translateTo: 'en', translateEngine: 'ai',
  tapZones: 'edges', swipeTurns: false, showScrubber: false, estimateTimeLeft: false,
  dimming: 0.4, autoScrollSpeed: 60, exportColors: false, coverFits: { 'book-1': 'contain' }, autoBookNote: false, quoteBacklinks: false, notesFolder: 'Reading',
}

/**
 * What a setting is for: it is still there after a reload.
 *
 * The store sanitises through an explicit rule per non-flag key, which is where a new key silently
 * stops persisting — the panel shows the switch, the switch works, and the page forgets it on reload.
 */
describe('reader settings persistence', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.resetModules()
  })

  it('names every setting, so a new one cannot go untested', () => {
    expect(Object.keys(CHANGED).sort()).toEqual(Object.keys(DEFAULT_READER_SETTINGS).sort())
    for (const key of Object.keys(CHANGED)) {
      // Walked through the setting keys, not through a `Record<string, unknown>` view of the object:
      // `ReaderSettings` is an interface and carries no index signature, so that view was a claim the
      // checker could not confirm — while `key as Key` is checked against the defaults it is compared to.
      expect(CHANGED[key as Key], `${key} must differ from its default to prove the round trip`).not.toEqual(DEFAULT_READER_SETTINGS[key as Key])
    }
  })

  it('keeps every setting across a reload', async () => {
    useReaderSettings.getState().patch(CHANGED)
    const { useReaderSettings: reloaded } = await import('../src/client/features/reading/store/reader-settings')
    for (const key of Object.keys(CHANGED)) {
      expect(reloaded.getState()[key as Key], key).toEqual(CHANGED[key as Key])
    }
  })

  const repairs: [string, Key, unknown][] = [
    ['{"fontSize":"big"}', 'fontSize', 19],
    ['{"margin":-500}', 'margin', 0],
    ['{"fontSize":9999}', 'fontSize', 34],
    ['{"theme":"<script>"}', 'theme', 'auto'],
    ['{"columns":7}', 'columns', 1],
    ['{"readMode":"teleport"}', 'readMode', 'paged'],
    ['{"writingMode":"sideways"}', 'writingMode', 'horizontal'],
    ['{"punctuationSpacing":"yes"}', 'punctuationSpacing', true],
    ['{"hyphenate":"yes"}', 'hyphenate', false],
    ['{"pageTurnAnimation":1}', 'pageTurnAnimation', true],
    ['{"importedFonts":[{"family":{}}]}', 'importedFonts', []],
    ['{"notesFolder":{"toString":1}}', 'notesFolder', ''],
  ]
  for (const [raw, key, fallback] of repairs) {
    it(`repairs a hand-edited record: ${raw}`, async () => {
      localStorage.setItem(storageKey(), raw)
      vi.resetModules()
      const { useReaderSettings: reloaded } = await import('../src/client/features/reading/store/reader-settings')
      expect(reloaded.getState()[key]).toEqual(fallback)
    })
  }

  it('persists a remote settings copy so a reload keeps it instead of its older local record', async () => {
    const key = storageKey()
    localStorage.setItem(key, JSON.stringify({ ...DEFAULT_READER_SETTINGS, fontSize: 16 }))
    localStorage.setItem(`${key}.updated-at`, '100')
    useReaderSettings.getState().applyRemote({ fontSize: 26 }, 200)
    expect(useReaderSettings.getState().fontSize).toBe(26)
    expect(localStorage.getItem(`${key}.updated-at`)).toBe('200')

    vi.resetModules()
    const { useReaderSettings: reloaded } = await import('../src/client/features/reading/store/reader-settings')
    expect(reloaded.getState().fontSize).toBe(26)
    // A second delivery with the same timestamp is not replayed, and a newer one still applies.
    reloaded.getState().applyRemote({ fontSize: 30 }, 200)
    expect(reloaded.getState().fontSize).toBe(26)
    reloaded.getState().applyRemote({ fontSize: 30 }, 300)
    expect(reloaded.getState().fontSize).toBe(30)
  })

  it('keeps every theme the picker offers, including the one added last', async () => {
    // Named as the setting's own type, so the loop cannot hand `patch` a string the store would refuse.
    const themes: ReaderThemeName[] = ['auto', ...READER_THEME_ORDER]
    for (const theme of themes) {
      localStorage.clear()
      useReaderSettings.getState().patch({ theme })
      vi.resetModules()
      const { useReaderSettings: reloaded } = await import('../src/client/features/reading/store/reader-settings')
      expect(reloaded.getState().theme, theme).toBe(theme)
    }
  })
})

/** The store picks its own key by mode, so the test reads it back from the write path instead of guessing. */
function storageKey(): string {
  useReaderSettings.getState().patch({ fontSize: 21 })
  const key = Object.keys(localStorage).find((one) => one.endsWith('reader.settings'))
  if (!key) throw new Error('the settings store wrote nothing to localStorage')
  return key
}

/** jsdom answers innerWidth from the window, so the profile is driven by replacing it. */
function setInnerWidth(value: number): void {
  Object.defineProperty(window, 'innerWidth', { value, configurable: true, writable: true })
}

describe('the page a device starts with', () => {
  it('shrinks the type and the margin as the screen does', () => {
    expect(readerProfile(320).fontSize).toBeLessThan(readerProfile(390).fontSize)
    expect(readerProfile(390).fontSize).toBeLessThan(readerProfile(1440).fontSize)
    expect(readerProfile(320).margin).toBeLessThan(readerProfile(768).margin)
    expect(readerProfile(768).margin).toBeLessThan(readerProfile(1440).margin)
    for (const width of [320, 390, 768, 1440]) {
      expect(readerProfile(width).lineHeight, `${width}`).toBeGreaterThanOrEqual(1.6)
    }
  })

  it('seeds an untouched device, then steps behind the reader’s own choice', async () => {
    localStorage.clear()
    setInnerWidth(390)
    vi.resetModules()
    const phone = await import('../src/client/features/reading/store/reader-settings')
    expect(phone.useReaderSettings.getState().fontSize).toBe(readerProfile(390).fontSize)
    expect(phone.useReaderSettings.getState().margin).toBe(readerProfile(390).margin)

    phone.useReaderSettings.getState().update('fontSize', 26)
    setInnerWidth(320)
    vi.resetModules()
    const smaller = await import('../src/client/features/reading/store/reader-settings')
    expect(smaller.useReaderSettings.getState().fontSize).toBe(26)

    // A reset comes back to the device it was pressed on, not to a desktop's page.
    setInnerWidth(1440)
    smaller.useReaderSettings.getState().reset()
    vi.resetModules()
    const desktop = await import('../src/client/features/reading/store/reader-settings')
    expect(desktop.useReaderSettings.getState().fontSize).toBe(readerProfile(1440).fontSize)
    expect(desktop.useReaderSettings.getState().margin).toBe(readerProfile(1440).margin)
    setInnerWidth(1024)
  })
})
