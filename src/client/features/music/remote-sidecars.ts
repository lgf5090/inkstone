/**
 * Pair remote WebDAV/Alist files with same-directory sidecars from an already fetched listing.
 *
 * The browser never re-lists a remote folder per track: it reuses the listing the cloud drive
 * already holds, matches normalized stems and folder cover names, and returns the exact sidecar
 * paths the metadata scrape route may read.
 */
import { parseMusicAlistProviderId, parseMusicWebdavProviderId, type MusicTrack } from '@shared/music/model'
import { sidecarKind } from './upload-sidecars'

export interface RemoteSidecarEntry {
  name: string
  path: string
  isDirectory: boolean
}

export interface RemoteSidecarPaths {
  lrcPath: string | null
  coverPath: string | null
}

const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif']
const FOLDER_COVER_STEMS = new Set(['cover', 'folder', 'front'])

function normalizeStem(stem: string): string {
  return stem.normalize('NFC').trim().replace(/[ .]+$/u, '').toLocaleLowerCase()
}

function splitPath(path: string): { dir: string; stem: string; ext: string } {
  const normalized = path.replace(/\\/g, '/')
  const slash = normalized.lastIndexOf('/')
  const dir = slash >= 0 ? normalized.slice(0, slash).normalize('NFC').toLocaleLowerCase() : ''
  const base = slash >= 0 ? normalized.slice(slash + 1) : normalized
  const dot = base.lastIndexOf('.')
  const stem = dot > 0 ? base.slice(0, dot) : base
  const ext = dot > 0 ? base.slice(dot + 1).toLocaleLowerCase() : ''
  return { dir, stem: normalizeStem(stem), ext }
}

function imageRank(ext: string): number {
  const rank = IMAGE_EXTENSIONS.indexOf(ext)
  return rank < 0 ? IMAGE_EXTENSIONS.length : rank
}

function compareImages(left: RemoteSidecarEntry, right: RemoteSidecarEntry): number {
  const leftInfo = splitPath(left.path)
  const rightInfo = splitPath(right.path)
  return imageRank(leftInfo.ext) - imageRank(rightInfo.ext)
    || left.name.localeCompare(right.name)
    || left.path.localeCompare(right.path)
}

export function remoteAudioPath(track: Pick<MusicTrack, 'provider' | 'providerId'>): string | null {
  if (track.provider === 'webdav') return parseMusicWebdavProviderId(track.providerId)?.path ?? null
  if (track.provider === 'alist') return parseMusicAlistProviderId(track.providerId)?.path ?? null
  return null
}

export function remoteSidecarPathsForTrack(
  track: Pick<MusicTrack, 'provider' | 'providerId'>,
  entries: readonly RemoteSidecarEntry[],
): RemoteSidecarPaths {
  const audioPath = remoteAudioPath(track)
  if (!audioPath) return { lrcPath: null, coverPath: null }
  const audio = splitPath(audioPath)
  const lyrics: RemoteSidecarEntry[] = []
  const images: RemoteSidecarEntry[] = []
  for (const entry of entries) {
    if (entry.isDirectory) continue
    const kind = sidecarKind(entry.name)
    if (kind !== 'lyrics' && kind !== 'image') continue
    const entryInfo = splitPath(entry.path)
    if (entryInfo.dir !== audio.dir) continue
    if (kind === 'lyrics') {
      if (entryInfo.stem === audio.stem) lyrics.push(entry)
    } else {
      images.push(entry)
    }
  }
  const lrcEntry = lyrics.sort((left, right) => left.name.localeCompare(right.name) || left.path.localeCompare(right.path))[0]
  const sameStemImages = images
    .filter((entry) => splitPath(entry.path).stem === audio.stem)
    .sort(compareImages)
  const folderImages = images
    .filter((entry) => FOLDER_COVER_STEMS.has(splitPath(entry.path).stem))
    .sort(compareImages)
  const coverEntry = sameStemImages[0] ?? folderImages[0]
  return {
    lrcPath: lrcEntry?.path ?? null,
    coverPath: coverEntry?.path ?? null,
  }
}
