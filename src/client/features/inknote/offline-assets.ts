import { useSession } from '../../store/session'
import { readCachedAsset, saveCachedAsset } from './offline-library'

export interface ResolvedInknoteAsset {
  url: string
  release: () => void
}

export async function cacheInknoteAssetUrl(url: string): Promise<void> {
  const match = /^\/api\/inknote\/assets\/([^/?]+)/.exec(url)
  const userId = useSession.getState().user?.id
  if (!match || !userId) return
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Inknote asset request failed with ${response.status}`)
  await saveCachedAsset(userId, match[1]!, await response.blob())
}

export async function resolveInknoteAssetUrl(url: string): Promise<ResolvedInknoteAsset> {
  const match = /^\/api\/inknote\/assets\/([^/?]+)/.exec(url)
  const userId = useSession.getState().user?.id
  if (!match || !userId) return { url, release: () => {} }
  const cached = await readCachedAsset(userId, match[1]!)
  if (!cached) return { url, release: () => {} }
  const objectUrl = URL.createObjectURL(cached.blob)
  return { url: objectUrl, release: () => URL.revokeObjectURL(objectUrl) }
}
