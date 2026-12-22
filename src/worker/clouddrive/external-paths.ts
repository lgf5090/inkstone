/** External cloud drive write conflict and destination path resolution. */
import { filenameOf, foldedName, parentPathOf } from '@shared/clouddrive/model'
import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import type { CloudDriveMountInfo } from './lib'
import { listExternal } from './external-listing'

export async function resolveExternalWritePath(
  env: Env,
  db: D1Database,
  mount: CloudDriveMountInfo,
  path: string,
  conflict: 'rename' | 'skip' | 'overwrite',
): Promise<{ path: string; skipped: boolean }> {
  if (conflict === 'overwrite') return { path, skipped: false }
  const parent = parentPathOf(path)
  const name = filenameOf(path)
  const listing = await listExternal(env, db, mount, parent)
  const names = [...listing.folders, ...listing.files]
  const exists = names.some((entry) => foldedName(entry.name) === foldedName(name))
  if (!exists) return { path, skipped: false }
  if (conflict === 'skip') return { path, skipped: true }
  for (let attempt = 1; attempt <= 100; attempt++) {
    const dot = name.lastIndexOf('.')
    const base = dot > 0 ? name.slice(0, dot) : name
    const extension = dot > 0 ? name.slice(dot) : ''
    const candidate = `${base} (${attempt})${extension}`
    if (!names.some((entry) => foldedName(entry.name) === foldedName(candidate))) {
      return { path: parent === '/' ? `/${candidate}` : `${parent}/${candidate}`, skipped: false }
    }
  }
  throw ApiError.conflict('Too many files share this name')
}