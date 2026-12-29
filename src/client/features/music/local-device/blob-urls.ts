/**
 * Blob URL ownership for device-local playback and covers.
 *
 * Files are read straight from FileSystem handles, so every playable source and cover is an object
 * URL. The registry is the single place that creates and revokes them; playback code passes the old
 * URL back when it replaces the element source, and removing a directory revokes everything it owns.
 */
const audioUrlByTrack = new Map<string, string>()
const audioTrackByUrl = new Map<string, string>()
const coverUrlByTrack = new Map<string, string>()

function createUrl(blob: Blob): string {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return ''
  return URL.createObjectURL(blob)
}

function revokeUrl(url: string): void {
  if (!url || typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return
  URL.revokeObjectURL(url)
}

export function localDeviceAudioUrl(trackId: string): string | undefined {
  return audioUrlByTrack.get(trackId)
}

export function registerLocalDeviceAudioUrl(trackId: string, blob: Blob): string {
  const existing = audioUrlByTrack.get(trackId)
  if (existing) return existing
  const url = createUrl(blob)
  if (!url) return ''
  audioUrlByTrack.set(trackId, url)
  audioTrackByUrl.set(url, trackId)
  return url
}

/** Revoke one audio source URL created for a track, if it is still the registered one. */
export function revokeLocalDeviceUrl(url: string): void {
  if (!url) return
  const trackId = audioTrackByUrl.get(url)
  if (!trackId) return
  audioTrackByUrl.delete(url)
  audioUrlByTrack.delete(trackId)
  revokeUrl(url)
}

export function revokeLocalDeviceAudioTrackUrl(trackId: string): void {
  const url = audioUrlByTrack.get(trackId)
  if (!url) return
  audioUrlByTrack.delete(trackId)
  audioTrackByUrl.delete(url)
  revokeUrl(url)
}

export function registerLocalDeviceCoverUrl(trackId: string, blob: Blob): string {
  revokeLocalDeviceCoverTrackUrl(trackId)
  const url = createUrl(blob)
  if (url) coverUrlByTrack.set(trackId, url)
  return url
}

export function revokeLocalDeviceCoverTrackUrl(trackId: string): void {
  const url = coverUrlByTrack.get(trackId)
  if (!url) return
  coverUrlByTrack.delete(trackId)
  revokeUrl(url)
}

export function revokeAllLocalDeviceUrls(): void {
  for (const trackId of [...audioUrlByTrack.keys()]) revokeLocalDeviceAudioTrackUrl(trackId)
  for (const trackId of [...coverUrlByTrack.keys()]) revokeLocalDeviceCoverTrackUrl(trackId)
}
