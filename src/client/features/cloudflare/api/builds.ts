/**
 * The platform screen's door to Workers Builds.
 */
import { cfRequest } from './client'

export interface BuildWorker {
  name: string
  tag: string
}

export interface WorkerBuild {
  uuid: string
  status: string
  outcome: string
  branch: string
  commitHash: string
  createdOn: string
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

const BASE = '/builds'

export const buildsApi = {
  workers: (accountId: string) =>
    cfRequest<{ workers: BuildWorker[] }>(`${BASE}/${encodeURIComponent(accountId)}/workers`),

  builds: (accountId: string, tag: string) =>
    cfRequest<{ builds: WorkerBuild[] }>(
      `${BASE}/${encodeURIComponent(accountId)}/workers/${encodeURIComponent(tag)}/builds`,
    ),

  logs: (accountId: string, buildUuid: string, cursor = '') =>
    cfRequest<BuildLogs>(
      `${BASE}/${encodeURIComponent(accountId)}/builds/${encodeURIComponent(buildUuid)}/logs${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
    ),

  cancel: (accountId: string, buildUuid: string) =>
    cfRequest<{ outcome: string; stoppedOn: string }>(
      `${BASE}/${encodeURIComponent(accountId)}/builds/${encodeURIComponent(buildUuid)}/cancel`,
      { method: 'PUT' },
    ),
}
