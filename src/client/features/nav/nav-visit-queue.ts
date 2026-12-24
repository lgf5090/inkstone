export interface VisitQueueDeps {
  currentUserId: () => string | null
  send: (batchId: string, visits: Array<{ linkId: string; count: number }>, keepalive: boolean) => Promise<unknown>
  onStatus: (sync: 'saved' | 'error') => void
  flush: (keepalive?: boolean) => void
}

export interface VisitQueue {
  record: (linkId: string) => boolean
  flush: (keepalive?: boolean) => void
  reset: () => void
}

function newVisitBatchId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return `visit-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export function createVisitQueue(deps: VisitQueueDeps): VisitQueue {
  let timer: ReturnType<typeof setTimeout> | null = null
  let pendingVisits = new Map<string, number>()
  let pendingVisitBatchId: string | null = null
  let visitEpoch = 0
  let visitUserId: string | null = null

  const schedule = (delay: number): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => deps.flush(false), delay)
  }

  return {
    record(linkId: string): boolean {
      const user = deps.currentUserId()
      if (!user) return false
      if (visitUserId && visitUserId !== user) {
        visitEpoch += 1
        pendingVisits = new Map()
        pendingVisitBatchId = null
      }
      visitUserId = user
      pendingVisits.set(linkId, (pendingVisits.get(linkId) ?? 0) + 1)
      schedule(2000)
      return true
    },

    flush(keepalive = false): void {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      const user = visitUserId ?? deps.currentUserId()
      const epoch = visitEpoch
      if (!user || !pendingVisits.size) return
      const visits = [...pendingVisits].map(([linkId, count]) => ({ linkId, count }))
      pendingVisits = new Map()
      const batchId = pendingVisitBatchId ?? (pendingVisitBatchId = newVisitBatchId())
      void deps.send(batchId, visits, keepalive).then(() => {
        if (pendingVisitBatchId === batchId) pendingVisitBatchId = null
        if (epoch === visitEpoch && deps.currentUserId() === user) deps.onStatus('saved')
      }).catch((error) => {
        if (epoch !== visitEpoch || deps.currentUserId() !== user) return
        for (const visit of visits) pendingVisits.set(visit.linkId, (pendingVisits.get(visit.linkId) ?? 0) + visit.count)
        deps.onStatus('error')
        console.warn('[inkstone] Navigation visit sync failed; retrying', error instanceof Error ? error.message : error)
        if (!timer) schedule(5000)
      })
    },

    reset(): void {
      visitEpoch += 1
      visitUserId = null
      if (timer) clearTimeout(timer)
      timer = null
      pendingVisits = new Map()
      pendingVisitBatchId = null
    },
  }
}