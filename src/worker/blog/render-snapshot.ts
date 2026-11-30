import type { BlogRenderSnapshot, BlogPostRow } from '@shared/blog/model'

function renderSnapshotKey(noteId: string, contentHash: string): string {
  return `blog/txt/renders/${noteId}/${contentHash}.json`
}

export async function readRenderSnapshot(
  bucket: R2Bucket | undefined,
  row: Pick<BlogPostRow, 'render_key'>,
): Promise<BlogRenderSnapshot | null> {
  if (!bucket || !row.render_key) return null
  const object = await bucket.get(row.render_key)
  if (!object) return null
  try {
    return JSON.parse(await object.text()) as BlogRenderSnapshot
  } catch {
    return null
  }
}

export async function writeRenderSnapshot(
  bucket: R2Bucket,
  noteId: string,
  snapshot: BlogRenderSnapshot,
): Promise<string> {
  const key = renderSnapshotKey(noteId, snapshot.contentHash)
  await bucket.put(key, JSON.stringify(snapshot), {
    httpMetadata: { contentType: 'application/json', cacheControl: 'public, max-age=31536000, immutable' },
  })
  return key
}

