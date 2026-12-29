/**
 * Pure batch-upload preflight: extension/size filtering, in-batch deduplication, name conflicts
 * against a target folder, deterministic renaming and a capacity budget estimate.
 */
import { formatFromFilename } from '@shared/music/constants'
import { collectSidecars, rememberOriginalUploadName, type SidecarCollection } from './upload-sidecars'

export type UploadConflictStrategy = 'rename' | 'skip'

export type UploadPreflightReason = 'unsupported' | 'empty' | 'too_large' | 'duplicate' | 'conflict' | 'quota'

export interface UploadPreflightSkip {
  name: string
  reason: UploadPreflightReason
}

export interface UploadPreflightPlan {
  accepted: File[]
  skipped: UploadPreflightSkip[]
  sidecars: SidecarCollection
  conflictsRenamed: number
  totalBytes: number
  remainingBytes: number | null
}

/** Append a deterministic numeric suffix before the extension: song.mp3 -> song (2).mp3. */
export function suffixedUploadName(name: string, counter: number): string {
  if (counter <= 1) return name
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  return `${stem} (${counter})${ext}`
}

/** Join a base cloud directory with the folder portion of a webkitRelativePath, rejecting traversal. */
export function resolveCloudTargetDir(baseDir: string, relativePath: string): string | null {
  if (!relativePath || !relativePath.includes('/')) return baseDir
  const parts = relativePath.split('/').slice(0, -1).map((part) => part.trim())
  if (parts.some((part) => !part || part === '.' || part === '..' || part.includes('\\'))) return null
  return [baseDir.replace(/^\/+|\/+$/g, ''), ...parts].filter(Boolean).join('/')
}

export function uniqueUploadFilename(name: string, taken: ReadonlySet<string>): string {
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  let candidate = name
  let counter = 2
  const lowerTaken = new Set(Array.from(taken, (item) => item.toLocaleLowerCase()))
  while (lowerTaken.has(candidate.toLocaleLowerCase())) {
    candidate = `${stem} (${counter})${ext}`
    counter += 1
  }
  return candidate
}

export function planBatchUpload(input: {
  files: readonly File[]
  maxFileBytes: number
  existingNames?: readonly string[]
  conflictStrategy?: UploadConflictStrategy
  capacityRemainingBytes?: number | null
}): UploadPreflightPlan {
  const seenBatch = new Set<string>()
  const takenNames = new Set((input.existingNames ?? []).map((name) => name.toLocaleLowerCase()))
  const strategy: UploadConflictStrategy = input.conflictStrategy ?? 'rename'
  const capacityRemainingBytes = input.capacityRemainingBytes ?? null
  const accepted: File[] = []
  const skipped: UploadPreflightSkip[] = []
  const sidecars = collectSidecars(input.files)
  const sidecarSet = new Set<File>([...sidecars.files, ...sidecars.ignoredLrcx])
  let conflictsRenamed = 0
  let remainingBytes = capacityRemainingBytes

  for (const file of input.files) {
    if (sidecarSet.has(file)) continue
    if (!formatFromFilename(file.name)) {
      skipped.push({ name: file.name, reason: 'unsupported' })
      continue
    }
    if (file.size <= 0) {
      skipped.push({ name: file.name, reason: 'empty' })
      continue
    }
    if (file.size > input.maxFileBytes) {
      skipped.push({ name: file.name, reason: 'too_large' })
      continue
    }
    const fingerprint = `${file.webkitRelativePath || file.name}\0${file.size}\0${file.lastModified}`
    if (seenBatch.has(fingerprint)) {
      skipped.push({ name: file.name, reason: 'duplicate' })
      continue
    }
    seenBatch.add(fingerprint)

    let nextFile = file
    if (takenNames.has(file.name.toLocaleLowerCase())) {
      if (strategy === 'skip') {
        skipped.push({ name: file.name, reason: 'conflict' })
        continue
      }
      const uniqueName = uniqueUploadFilename(file.name, takenNames)
      nextFile = new File([file], uniqueName, { type: file.type, lastModified: file.lastModified })
      rememberOriginalUploadName(nextFile, file.name)
      if (file.webkitRelativePath) {
        const slash = file.webkitRelativePath.lastIndexOf('/')
        const prefix = slash >= 0 ? file.webkitRelativePath.slice(0, slash + 1) : ''
        Object.defineProperty(nextFile, 'webkitRelativePath', { value: `${prefix}${uniqueName}`, configurable: true })
      }
      conflictsRenamed += 1
    }

    if (remainingBytes !== null) {
      if (nextFile.size > remainingBytes) {
        skipped.push({ name: file.name, reason: 'quota' })
        continue
      }
      remainingBytes -= nextFile.size
    }
    takenNames.add(nextFile.name.toLocaleLowerCase())
    accepted.push(nextFile)
  }

  return {
    accepted,
    skipped,
    sidecars,
    conflictsRenamed,
    totalBytes: accepted.reduce((sum, file) => sum + file.size, 0),
    remainingBytes,
  }
}

export function summarizeSkippedReasons(skipped: readonly UploadPreflightSkip[]): Partial<Record<UploadPreflightReason, number>> {
  const counts: Partial<Record<UploadPreflightReason, number>> = {}
  for (const item of skipped) counts[item.reason] = (counts[item.reason] ?? 0) + 1
  return counts
}
