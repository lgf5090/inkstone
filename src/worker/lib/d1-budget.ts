import { utf8ByteLength } from '@shared/text-utils'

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

export interface D1BudgetLimits {
  maxQueries: number
  maxResultBytes: number
  queryError: (maxQueries: number) => Error
  resultError: (maxResultBytes: number) => Error
}

export class D1Budget {
  private queries = 0
  private resultBytes = 0
  private readonly nativeStatements = new WeakMap<D1PreparedStatement, D1PreparedStatement>()
  readonly db: D1Database

  constructor(inner: D1Database, private readonly limits: D1BudgetLimits) {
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
    if (this.queries >= this.limits.maxQueries) throw this.limits.queryError(this.limits.maxQueries)
    this.queries += 1
  }

  private chargeRows(rows: readonly unknown[]): void {
    let bytes = 0
    for (const row of rows) bytes += estimateJsonBytes(row)
    if (bytes > this.limits.maxResultBytes) throw this.limits.resultError(this.limits.maxResultBytes)
    this.resultBytes = Math.max(this.resultBytes, bytes)
  }
}