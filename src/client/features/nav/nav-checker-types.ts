export type CheckPhase = 'idle' | 'scanning' | 'done' | 'cancelled'
export type CheckFilter = 'all' | 'broken' | 'warning' | 'ok' | 'skipped'

export interface BatchReport {
  action: 'delete' | 'move' | 'rewrite'
  ids: string[]
  titles: Record<string, string>
  result: import('@shared/nav/model').NavBatchResult
}
