/**
 * Workers Builds: the worker tags that have a build configuration, their recent builds and logs.
 *
 * The Builds API addresses a Worker by its tag, not its script name, so the first call maps scripts
 * to tags and every later call uses the tag the reader selected.
 */
import type { CloudflareAuth } from './cf-api'
import { cfFetch } from './cf-api'
import { ApiError } from '../lib/errors'

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

export interface BuildWorker {
  name: string
  tag: string
}

export async function listBuildWorkers(auth: CloudflareAuth, accountId: string): Promise<BuildWorker[]> {
  const body = await cfFetch<{ result?: unknown[] }>(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/workers/scripts?per_page=50`,
  )
  return asArray(body.result)
    .map((value) => {
      const row = asRecord(value)
      return { name: textOf(row.id), tag: textOf(row.tag) }
    })
    .filter((row) => row.name && row.tag)
}

export interface WorkerBuild {
  uuid: string
  status: string
  outcome: string
  branch: string
  commitHash: string
  createdOn: string
}

export function toWorkerBuild(value: unknown): WorkerBuild | null {
  const row = asRecord(value)
  const uuid = textOf(row.build_uuid)
  if (!uuid) return null
  const trigger = asRecord(row.build_trigger_metadata)
  return {
    uuid,
    status: textOf(row.status),
    outcome: textOf(row.build_outcome),
    branch: textOf(trigger.branch),
    commitHash: textOf(trigger.commit_hash),
    createdOn: textOf(row.created_on),
  }
}

export async function listWorkerBuilds(
  auth: CloudflareAuth,
  accountId: string,
  workerTag: string,
): Promise<WorkerBuild[]> {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(workerTag)) throw ApiError.badRequest('Invalid worker tag')
  const body = await cfFetch<{ result?: unknown[] }>(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/builds/workers/${encodeURIComponent(workerTag)}/builds`,
  )
  return asArray(body.result).map(toWorkerBuild).filter((row): row is WorkerBuild => row !== null)
}

export interface BuildLog {
  line: string
  ts: number | null
}

export interface BuildLogs {
  lines: BuildLog[]
  cursor: string
  truncated: boolean
}

export async function readBuildLogs(
  auth: CloudflareAuth,
  accountId: string,
  buildUuid: string,
  cursor: string,
): Promise<BuildLogs> {
  if (!/^[A-Za-z0-9-]{1,64}$/.test(buildUuid)) throw ApiError.badRequest('Invalid build id')
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''
  const body = await cfFetch<{ result?: unknown }>(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/builds/builds/${encodeURIComponent(buildUuid)}/logs${query}`,
  )
  const row = asRecord(body.result)
  return {
    cursor: textOf(row.cursor),
    truncated: row.truncated === true,
    lines: asArray(row.lines).map((value) => {
      const pair = asArray(value)
      return { ts: typeof pair[0] === 'number' ? pair[0] : null, line: typeof pair[1] === 'string' ? pair[1] : '' }
    }).filter((line) => line.line.length > 0),
  }
}

export async function cancelWorkerBuild(
  auth: CloudflareAuth,
  accountId: string,
  buildUuid: string,
): Promise<{ outcome: string; stoppedOn: string }> {
  if (!/^[A-Za-z0-9-]{1,64}$/.test(buildUuid)) throw ApiError.badRequest('Invalid build id')
  const body = await cfFetch<{ result?: unknown }>(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/builds/builds/${encodeURIComponent(buildUuid)}/cancel`,
    { method: 'PUT' },
  )
  const row = asRecord(body.result)
  return { outcome: textOf(row.build_outcome), stoppedOn: textOf(row.stopped_on) }
}
