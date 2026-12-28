/**
 * Document Picture-in-Picture mini transport.
 *
 * The popup document owns plain DOM controls that mirror the music player store; it never receives
 * credentials or stream URLs. Stylesheets and CSS custom properties are copied from the opener so
 * the floating window matches the app theme. Browsers without the API keep the in-page mini player.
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

export async function openMusicPip(): Promise<boolean> {
  const pip = documentPip()
  if (!pip) return false
  let pipWindow: Window
  try {
    pipWindow = await pip.requestWindow({ width: 360, height: 132 })
  } catch {
    return false
  }
  const doc = pipWindow.document
  doc.title = musicText('music.miniplayer.label')
  doc.body.className = document.body.className
  for (const node of Array.from(document.head.querySelectorAll('link[rel="stylesheet"], style'))) {
    doc.head.appendChild(node.cloneNode(true))
  }
  const style = doc.createElement('style')
  style.textContent = 'body{margin:0;background:var(--bg-surface,Canvas);color:var(--text-primary,CanvasText);font-family:system-ui,sans-serif}'
  doc.head.appendChild(style)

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
  const playButton = doc.createElement('button')
  playButton.type = 'button'
  const nextButton = doc.createElement('button')
  nextButton.type = 'button'
  controls.append(playButton, nextButton)
  root.append(text, controls)
  doc.body.replaceChildren(root)

  let lastTrackId = ''
  const render = (): void => {
    const player = useMusicPlayer.getState()
    const track = selectCurrentTrack(player)
    if (!track) return
    if (track.id !== lastTrackId) {
      lastTrackId = track.id
      nextButton.textContent = musicText('music.playbar.next')
    }
    title.textContent = track.title
    artist.textContent = `${musicArtistNames(track)} · ${formatDuration(track.durationMs)}`
    playButton.textContent = musicText(player.status === 'playing' ? 'music.playbar.pause' : 'music.playbar.play')
  }
  const unsubscribe = useMusicPlayer.subscribe(render)
  const onPlay = (): void => { void useMusicPlayer.getState().toggle() }
  const onNext = (): void => { void useMusicPlayer.getState().next('user') }
  playButton.addEventListener('click', onPlay)
  nextButton.addEventListener('click', onNext)
  const onPageHide = (): void => {
    // The picture-in-picture window is closing: drop the store subscription and button listeners.
    unsubscribe()
    playButton.removeEventListener('click', onPlay)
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
}

/**
 * Open a compact Document Picture-in-Picture window showing the active lyric line and the next one.
 *
 * Like the transport PiP this stays inside the browser's floating window (not an OS always-on-top
 * window) and cleans its subscription and timer on pagehide.
 */
export async function openLyricPip(getContent: () => LyricPipContent): Promise<boolean> {
  const pip = documentPip()
  if (!pip) return false
  let pipWindow: Window
  try {
    pipWindow = await pip.requestWindow({ width: 520, height: 120 })
  } catch {
    return false
  }
  const doc = pipWindow.document
  doc.title = musicText('music.lyrics.title')
  doc.body.className = document.body.className
  for (const node of Array.from(document.head.querySelectorAll('link[rel="stylesheet"], style'))) {
    doc.head.appendChild(node.cloneNode(true))
  }
  const style = doc.createElement('style')
  style.textContent = 'body{margin:0;background:var(--bg-surface,Canvas);color:var(--text-primary,CanvasText);font-family:system-ui,sans-serif}'
  doc.head.appendChild(style)

  const root = doc.createElement('div')
  root.style.cssText = 'display:flex;flex-direction:column;justify-content:center;box-sizing:border-box;height:100vh;padding:10px 18px;gap:4px'
  const title = doc.createElement('div')
  title.style.cssText = 'font-size:11px;color:var(--text-tertiary,GrayText);white-space:nowrap;overflow:hidden;text-overflow:ellipsis'
  const primary = doc.createElement('div')
  primary.style.cssText = 'font-size:19px;font-weight:600;color:var(--text-primary,CanvasText)'
  const secondary = doc.createElement('div')
  secondary.style.cssText = 'font-size:13px;color:var(--text-secondary,GrayText)'
  const next = doc.createElement('div')
  next.style.cssText = 'font-size:12px;color:var(--text-quaternary,GrayText)'
  root.append(title, primary, secondary, next)
  doc.body.replaceChildren(root)

  const render = (): void => {
    const content = getContent()
    title.textContent = content.title
    primary.textContent = content.primary
    secondary.textContent = content.secondary
    next.textContent = content.next
  }
  const unsubscribe = useMusicPlayer.subscribe(render)
  const timer = pipWindow.setInterval(render, 500)
  const onLyricPageHide = (): void => {
    // The lyric picture-in-picture window is closing: drop the store subscription and render timer.
    unsubscribe()
    pipWindow.clearInterval(timer)
  }
  pipWindow.addEventListener('pagehide', onLyricPageHide, { once: true })
  render()
  return true
}
