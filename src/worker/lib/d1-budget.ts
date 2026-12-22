import { utf8ByteLength } from '@shared/text-utils'
import { ApiError } from './errors'

/**
 * A per-request ceiling on the work one D1 database handle may do.
 *
 * D1 bounds how many queries a single Worker invocation may run. A handler that loops over
 * caller-sized input can cross that ceiling halfway through, leaving a partial write and a 500 that
 * says nothing about why. Wrapping the request's `DB` in this view turns the query that would cross
 * the ceiling into a refusal before it reaches D1, so the statement that does not fit never runs and
 * the caller is told which surface's budget was reached.
 */
export interface D1BudgetOptions {
  /** Named in the refusal so a caller can tell which surface's budget was reached. */
  label: string
  /** Most D1 round trips one request may spend. */
  maxQueries: number
  /** Largest serialized result a single query may return; omitted means no byte ceiling. */
  maxResultBytes?: number
  /** The refusal status: 429 by default, or 400 for a surface whose contract already answers that way. */
  refusalStatus?: 400 | 429
}

export interface D1BudgetLimits {
  maxQueries: number
  maxResultBytes: number
  queryError: (maxQueries: number) => Error
  resultError: (maxResultBytes: number) => Error
}

export function estimateJsonBytes(value: unknown): number {
  if (value === null) return 4
  if (typeof value === 'string') return utf8ByteLength(value) + 2
  if (typeof value === 'number') return 8
  if (typeof value === 'boolean') return 5
  if (typeof value === 'bigint') return 16
  if (value instanceof ArrayBuffer) return value.byteLength
  if (ArrayBuffer.isView(value)) return value.byteLength
  if (Array.isArray(value)) {
    let total = 2 + Math.max(0, value.length - 1)
    for (const entry of value) total += estimateJsonBytes(entry)
    return total
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value)
    let total = 2 + Math.max(0, entries.length - 1)
    for (const [key, entry] of entries) total += utf8ByteLength(key) + 3 + estimateJsonBytes(entry)
    return total
  }
  return 0
}

export class D1Budget {
  private queries = 0
  private resultBytes = 0
  private readonly nativeStatements = new WeakMap<D1PreparedStatement, D1PreparedStatement>()
  private readonly options: D1BudgetOptions | D1BudgetLimits
  readonly db: D1Database

  constructor(inner: D1Database, options: D1BudgetOptions | D1BudgetLimits) {
    this.options = options
    const budget = this
    this.db = {
      prepare: (sql: string) => {
        const wrap = (native: D1PreparedStatement): D1PreparedStatement => {
          const wrapped = {
            bind(...values: unknown[]) {
              return wrap(native.bind(...values))
            },
            async first<T = unknown>(): Promise<T | null> {
              budget.chargeQuery()
              const row = await native.first<T>()
              budget.chargeRows(row === null ? [] : [row])
              return row
            },
            async all<T = unknown>(): Promise<D1Result<T>> {
              budget.chargeQuery()
              const result = await native.all<T>()
              budget.chargeRows(result.results ?? [])
              return result
            },
            async raw<T = unknown[]>(options?: { columnNames?: false }): Promise<T[]> {
              budget.chargeQuery()
              const rows = await native.raw<T>(options)
              budget.chargeRows(rows)
              return rows
            },
            async run<T = unknown>(): Promise<D1Result<T>> {
              budget.chargeQuery()
              return native.run<T>()
            },
          } as D1PreparedStatement
          this.nativeStatements.set(wrapped, native)
          return wrapped
        }
        return wrap(inner.prepare(sql))
      },
      batch: async <T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> => {
        this.chargeQuery()
        const native = statements.map((statement) => this.nativeStatements.get(statement) ?? statement)
        const results = await inner.batch<T>(native)
        for (const result of results) this.chargeRows(result.results ?? [])
        return results
      },
      exec: async (sql: string) => {
        this.chargeQuery()
        return inner.exec(sql)
      },
      dump: async () => {
        this.chargeQuery()
        return inner.dump()
      },
    } as unknown as D1Database
  }

  snapshot(): { queries: number; resultBytes: number } {
    return { queries: this.queries, resultBytes: this.resultBytes }
  }

  private chargeQuery(): void {
    const maxQueries = this.options.maxQueries
    if (this.queries >= maxQueries) {
      throw 'queryError' in this.options
        ? this.options.queryError(maxQueries)
        : this.refuse(`This ${this.options.label} request exceeds the ${maxQueries}-query D1 budget`)
    }
    this.queries += 1
  }

  private chargeRows(rows: readonly unknown[]): void {
    const maxResultBytes = this.options.maxResultBytes
    if (maxResultBytes === undefined) return
    let bytes = 0
    for (const row of rows) bytes += estimateJsonBytes(row)
    if (bytes > maxResultBytes) {
      throw 'resultError' in this.options
        ? this.options.resultError(maxResultBytes)
        : ApiError.tooLarge(`This ${this.options.label} query exceeds the ${maxResultBytes}-byte D1 result budget`)
    }
    this.resultBytes = Math.max(this.resultBytes, bytes)
  }

  private refuse(message: string): ApiError {
    return 'label' in this.options && this.options.refusalStatus === 400 ? ApiError.badRequest(message) : ApiError.tooManyRequests(message)
  }
}