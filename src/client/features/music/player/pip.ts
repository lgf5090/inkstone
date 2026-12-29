/**
 * Document Picture-in-Picture windows for the music player.
 *
 * Two modes share the same browser-managed floating document: `controls` mirrors the mini transport,
 * and `lyrics` shows the active lyric lines with view controls (single/double line, font size,
 * opacity and a lock that stops accidental lyric selection). The popup document never receives
 * credentials or stream URLs. Browsers without the API keep the in-page surfaces and callers show an
 * explicit unsupported hint.
 */
import { formatDuration, musicArtistNames } from '@shared/music/format'
import { selectCurrentTrack, useMusicPlayer } from '../store/player'
import { musicText } from '../components/labels'

interface DocumentPip {
  requestWindow(options?: { width?: number; height?: number }): Promise<Window>
  readonly window: Window | null
}

function documentPip(): DocumentPip | null {
  const candidate = (window as unknown as { documentPictureInPicture?: DocumentPip }).documentPictureInPicture
  return candidate && typeof candidate.requestWindow === 'function' ? candidate : null
}

export function supportsDocumentPip(): boolean {
  return documentPip() !== null
}

export type MusicPipMode = 'controls' | 'lyrics'
export type LyricPipLineMode = 'single' | 'double'

export interface LyricPipViewSettings {
  lineMode: LyricPipLineMode
  fontSize: number
  opacity: number
  locked: boolean
}

export const LYRIC_PIP_FONT_RANGE = { min: 14, max: 44, step: 2 } as const
export const LYRIC_PIP_OPACITY_RANGE = { min: 0.3, max: 1 } as const
export const DEFAULT_LYRIC_PIP_VIEW: LyricPipViewSettings = {
  lineMode: 'double',
  fontSize: 22,
  opacity: 0.9,
  locked: false,
}
const PIP_VIEW_STORAGE_KEY = 'inkstone.music.pip.view'

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function sanitizeLyricPipView(input: unknown): LyricPipViewSettings {
  const record = input && typeof input === 'object' && !Array.isArray(input)
    ? input as Record<string, unknown>
    : {}
  const lineMode: LyricPipLineMode = record.lineMode === 'single'
    ? 'single'
    : record.lineMode === 'double'
      ? 'double'
      : DEFAULT_LYRIC_PIP_VIEW.lineMode
  const fontSize = typeof record.fontSize === 'number' && Number.isFinite(record.fontSize)
    ? Math.round(clamp(record.fontSize, LYRIC_PIP_FONT_RANGE.min, LYRIC_PIP_FONT_RANGE.max))
    : DEFAULT_LYRIC_PIP_VIEW.fontSize
  const opacity = typeof record.opacity === 'number' && Number.isFinite(record.opacity)
    ? Math.round(clamp(record.opacity, LYRIC_PIP_OPACITY_RANGE.min, LYRIC_PIP_OPACITY_RANGE.max) * 100) / 100
    : DEFAULT_LYRIC_PIP_VIEW.opacity
  return {
    lineMode,
    fontSize,
    opacity,
    locked: record.locked === true,
  }
}

export function readLyricPipView(): LyricPipViewSettings {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_LYRIC_PIP_VIEW }
    const raw = localStorage.getItem(PIP_VIEW_STORAGE_KEY)
    return raw ? sanitizeLyricPipView(JSON.parse(raw)) : { ...DEFAULT_LYRIC_PIP_VIEW }
  } catch {
    // A corrupted or unavailable preference falls back to the documented defaults.
    return { ...DEFAULT_LYRIC_PIP_VIEW }
  }
}

export function writeLyricPipView(view: LyricPipViewSettings): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(PIP_VIEW_STORAGE_KEY, JSON.stringify(sanitizeLyricPipView(view)))
  } catch {
    // Private mode or a full quota keeps the view in memory for the open window.
  }
}

function requestPipWindow(width: number, height: number): Promise<Window | null> {
  const pip = documentPip()
  if (!pip) return Promise.resolve(null)
  return pip.requestWindow({ width, height }).catch(() => null)
}

function preparePipDocument(pipWindow: Window, title: string, height: number): Document {
  const doc = pipWindow.document
  doc.title = title
  doc.body.className = document.body.className
  for (const node of Array.from(document.head.querySelectorAll('link[rel="stylesheet"], style'))) {
    doc.head.appendChild(node.cloneNode(true))
  }
  const style = doc.createElement('style')
  style.textContent = `body{margin:0;min-height:${height}px;background:var(--bg-surface,Canvas);color:var(--text-primary,CanvasText);font-family:system-ui,sans-serif}button{font:inherit;color:inherit;background:var(--bg-raised,ButtonFace);border:1px solid var(--border-subtle,ButtonBorder);border-radius:6px;padding:3px 7px;cursor:pointer}button:disabled{opacity:.45;cursor:default}input[type="range"]{accent-color:var(--accent,Highlight)}`
  doc.head.appendChild(style)
  return doc
}

function makeButton(doc: Document, text: string): HTMLButtonElement {
  const button = doc.createElement('button')
  button.type = 'button'
  button.textContent = text
  return button
}

export async function openMusicPip(
  options: MusicPipMode | {
    mode?: MusicPipMode
    getLyricContent?: () => LyricPipContent
    view?: Partial<LyricPipViewSettings>
  } = 'controls',
): Promise<boolean> {
  const resolved = typeof options === 'string' ? { mode: options } : options
  const mode = resolved.mode ?? 'controls'
  if (mode === 'lyrics') {
    return resolved.getLyricContent
      ? openLyricsPipWindow(resolved.getLyricContent, resolved.view)
      : false
  }
  return openControlsPipWindow()
}

async function openControlsPipWindow(): Promise<boolean> {
  const pipWindow = await requestPipWindow(360, 132)
  if (!pipWindow) return false
  const doc = preparePipDocument(pipWindow, musicText('music.miniplayer.label'), 132)

  const root = doc.createElement('div')
  root.className = 'music-miniplayer'
  const text = doc.createElement('div')
  text.className = 'music-miniplayer__text'
  const title = doc.createElement('strong')
  title.className = 'music-miniplayer__title'
  const artist = doc.createElement('span')
  artist.className = 'music-miniplayer__artist'
  text.append(title, artist)
  const controls = doc.createElement('div')
  controls.style.display = 'flex'
  controls.style.gap = '8px'
  const playButton = makeButton(doc, '')
  const prevButton = makeButton(doc, '')
  const nextButton = makeButton(doc, '')
  controls.append(prevButton, playButton, nextButton)
  root.append(text, controls)
  doc.body.replaceChildren(root)

  let lastTrackId = ''
  let lastPlayButtonLabel = ''
  const render = (): void => {
    const player = useMusicPlayer.getState()
    const track = selectCurrentTrack(player)
    if (!track) return
    if (track.id !== lastTrackId) {
      lastTrackId = track.id
      nextButton.textContent = musicText('music.playbar.next')
      prevButton.textContent = musicText('music.playbar.previous')
      prevButton.setAttribute('aria-label', musicText('music.playbar.previous'))
      nextButton.setAttribute('aria-label', musicText('music.playbar.next'))
      lastPlayButtonLabel = ''
    }
    title.textContent = track.title
    artist.textContent = `${musicArtistNames(track)} · ${formatDuration(track.durationMs)}`
    const playLabel = musicText(player.status === 'playing' ? 'music.playbar.pause' : 'music.playbar.play')
    playButton.textContent = playLabel
    if (playLabel !== lastPlayButtonLabel) {
      lastPlayButtonLabel = playLabel
      playButton.setAttribute('aria-label', playLabel)
    }
  }
  const unsubscribe = useMusicPlayer.subscribe(render)
  const onPlay = (): void => { void useMusicPlayer.getState().toggle() }
  const onPrev = (): void => { void useMusicPlayer.getState().prev() }
  const onNext = (): void => { void useMusicPlayer.getState().next('user') }
  playButton.addEventListener('click', onPlay)
  prevButton.addEventListener('click', onPrev)
  nextButton.addEventListener('click', onNext)
  const onPageHide = (): void => {
    // The picture-in-picture window is closing: drop the store subscription and button listeners.
    unsubscribe()
    playButton.removeEventListener('click', onPlay)
    prevButton.removeEventListener('click', onPrev)
    nextButton.removeEventListener('click', onNext)
  }
  pipWindow.addEventListener('pagehide', onPageHide, { once: true })
  render()
  return true
}

export interface LyricPipContent {
  title: string
  primary: string
  secondary: string
  next: string
  playing?: boolean
}

async function openLyricsPipWindow(
  getContent: () => LyricPipContent,
  viewOverride?: Partial<LyricPipViewSettings>,
): Promise<boolean> {
  const pipWindow = await requestPipWindow(560, 184)
  if (!pipWindow) return false
  const doc = preparePipDocument(pipWindow, musicText('music.lyrics.title'), 184)
  const view = sanitizeLyricPipView({ ...readLyricPipView(), ...viewOverride })

  const root = doc.createElement('div')
  root.style.cssText = 'display:flex;flex-direction:column;justify-content:space-between;box-sizing:border-box;height:100vh;padding:8px 14px;gap:4px;overflow:hidden'
  const top = doc.createElement('div')
  top.style.cssText = 'display:flex;align-items:center;gap:8px;min-height:24px'
  const title = doc.createElement('div')
  title.style.cssText = 'flex:1;min-width:0;font-size:11px;color:var(--text-tertiary,GrayText);white-space:nowrap;overflow:hidden;text-overflow:ellipsis'
  const lockButton = makeButton(doc, '')
  lockButton.style.cssText = 'font-size:11px;padding:2px 6px'
  top.append(title, lockButton)

  const lines = doc.createElement('div')
  lines.style.cssText = 'display:flex;flex:1;min-height:0;flex-direction:column;justify-content:center;gap:2px'
  const primary = doc.createElement('div')
  primary.style.cssText = 'font-weight:600;line-height:1.25;overflow-wrap:anywhere'
  const translation = doc.createElement('div')
  translation.style.cssText = 'color:var(--text-secondary,GrayText);line-height:1.3;overflow-wrap:anywhere'
  const next = doc.createElement('div')
  next.style.cssText = 'color:var(--text-quaternary,GrayText);line-height:1.3;overflow-wrap:anywhere'
  lines.append(primary, translation, next)

  const toolbar = doc.createElement('div')
  toolbar.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:5px;font-size:11px'
  const lineButton = makeButton(doc, '')
  lineButton.setAttribute('aria-label', musicText('music.lyrics.pip_line_mode'))
  const fontDown = makeButton(doc, 'A-')
  fontDown.setAttribute('aria-label', musicText('music.lyrics.pip_font_down'))
  const fontUp = makeButton(doc, 'A+')
  fontUp.setAttribute('aria-label', musicText('music.lyrics.pip_font_up'))
  const opacityLabel = doc.createElement('label')
  opacityLabel.style.cssText = 'display:inline-flex;align-items:center;gap:3px'
  opacityLabel.textContent = musicText('music.lyrics.pip_opacity_short')
  const opacityInput = doc.createElement('input')
  opacityInput.type = 'range'
  opacityInput.min = String(Math.round(LYRIC_PIP_OPACITY_RANGE.min * 100))
  opacityInput.max = String(Math.round(LYRIC_PIP_OPACITY_RANGE.max * 100))
  opacityInput.step = '5'
  opacityInput.setAttribute('aria-label', musicText('music.lyrics.pip_opacity'))
  opacityLabel.append(opacityInput)
  const prevButton = makeButton(doc, musicText('music.playbar.previous'))
  prevButton.setAttribute('aria-label', musicText('music.playbar.previous'))
  const playButton = makeButton(doc, musicText('music.playbar.play'))
  playButton.setAttribute('aria-label', musicText('music.playbar.play'))
  const nextButton = makeButton(doc, musicText('music.playbar.next'))
  nextButton.setAttribute('aria-label', musicText('music.playbar.next'))
  toolbar.append(lineButton, fontDown, fontUp, opacityLabel, prevButton, playButton, nextButton)
  root.append(top, lines, toolbar)
  doc.body.replaceChildren(root)

  const updateView = (patch: Partial<LyricPipViewSettings>, persist = true): void => {
    Object.assign(view, sanitizeLyricPipView({ ...view, ...patch }))
    if (persist) writeLyricPipView(view)
    applyView()
  }

  const applyView = (): void => {
    primary.style.fontSize = `${view.fontSize}px`
    translation.style.fontSize = `${Math.max(12, Math.round(view.fontSize * 0.64))}px`
    next.style.fontSize = `${Math.max(11, view.fontSize - 4)}px`
    lines.style.opacity = String(view.opacity)
    lines.style.pointerEvents = view.locked ? 'none' : 'auto'
    lines.style.userSelect = view.locked ? 'none' : 'text'
    next.style.display = view.lineMode === 'double' ? '' : 'none'
    toolbar.style.display = view.locked ? 'none' : 'flex'
    lockButton.textContent = musicText(view.locked ? 'music.lyrics.pip_unlock' : 'music.lyrics.pip_lock')
    lockButton.setAttribute('aria-pressed', String(view.locked))
    lockButton.title = musicText('music.lyrics.pip_lock_hint')
    lineButton.textContent = musicText(view.lineMode === 'double' ? 'music.lyrics.pip_lines_double' : 'music.lyrics.pip_lines_single')
    opacityInput.value = String(Math.round(view.opacity * 100))
  }

  const render = (): void => {
    const content = getContent()
    title.textContent = content.title
    primary.textContent = content.primary
    translation.textContent = content.secondary
    translation.style.display = content.secondary ? '' : 'none'
    next.textContent = content.next
    next.style.display = view.lineMode === 'double' && content.next ? '' : 'none'
    const player = useMusicPlayer.getState()
    const playing = content.playing ?? player.status === 'playing'
    const playLabel = musicText(playing ? 'music.playbar.pause' : 'music.playbar.play')
    playButton.textContent = playLabel
    playButton.setAttribute('aria-label', playLabel)
  }

  const onLineMode = (): void => updateView({ lineMode: view.lineMode === 'double' ? 'single' : 'double' })
  const onFontDown = (): void => updateView({ fontSize: view.fontSize - LYRIC_PIP_FONT_RANGE.step })
  const onFontUp = (): void => updateView({ fontSize: view.fontSize + LYRIC_PIP_FONT_RANGE.step })
  const onOpacity = (): void => updateView({ opacity: Number(opacityInput.value) / 100 })
  const onLock = (): void => updateView({ locked: !view.locked })
  const onPrev = (): void => { void useMusicPlayer.getState().prev() }
  const onPlay = (): void => { void useMusicPlayer.getState().toggle() }
  const onNext = (): void => { void useMusicPlayer.getState().next('user') }
  lineButton.addEventListener('click', onLineMode)
  fontDown.addEventListener('click', onFontDown)
  fontUp.addEventListener('click', onFontUp)
  opacityInput.addEventListener('input', onOpacity)
  lockButton.addEventListener('click', onLock)
  prevButton.addEventListener('click', onPrev)
  playButton.addEventListener('click', onPlay)
  nextButton.addEventListener('click', onNext)

  const unsubscribe = useMusicPlayer.subscribe(render)
  const timer = pipWindow.setInterval(render, 500)
  const onLyricPageHide = (): void => {
    // The lyric picture-in-picture window is closing: drop the store subscription and render timer.
    unsubscribe()
    pipWindow.clearInterval(timer)
  }
  pipWindow.addEventListener('pagehide', onLyricPageHide, { once: true })
  applyView()
  render()
  return true
}

export async function openLyricPip(
  getContent: () => LyricPipContent,
  view?: Partial<LyricPipViewSettings>,
): Promise<boolean> {
  return openLyricsPipWindow(getContent, view)
}
