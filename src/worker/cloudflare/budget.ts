/**
 * Subrequest budget for one Worker invocation.
 *
 * Cloudflare Workers on the free plan allow 50 upstream calls per invocation (1,000 on paid), and a
 * request that crosses the cap fails as a whole — mid-way, with nothing to show for the calls already
 * made. A budget turns that cliff into a graceful stop: callers reserve a call with `take()` before
 * each upstream request and report "partial" when the budget, not the data, ended the walk.
 */
export interface SubrequestBudget {
  /** The number of upstream calls this invocation may still spend. */
  readonly total: number
  /** Calls reserved so far. */
  readonly used: number
  remaining(): number
  /**
   * Reserve `count` calls. Returns false — and reserves nothing — when that would exceed the budget
   * or `count` is not a non-negative integer. A zero reservation is a no-op that succeeds.
   */
  take(count?: number): boolean
}

export function createSubrequestBudget(total: number): SubrequestBudget {
  let used = 0
  return {
    total,
    get used(): number {
      return used
    },
    remaining(): number {
      return Math.max(0, total - used)
    },
    take(count = 1): boolean {
      if (!Number.isInteger(count) || count < 0) return false
      if (used + count > total) return false
      used += count
      return true
    },
  }
}