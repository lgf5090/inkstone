import type { ParsedReference } from '@shared/development/database/types'
import { quoteIdent } from '@shared/development/database/sql-utils'
import type { StudioDriver } from './drivers'

const cache = new WeakMap<StudioDriver, Map<string, Promise<string[]>>>()

function cacheFor(driver: StudioDriver): Map<string, Promise<string[]>> {
  let entries = cache.get(driver)
  if (!entries) {
    entries = new Map()
    cache.set(driver, entries)
  }
  return entries
}

async function resolveReferenceColumn(driver: StudioDriver, reference: ParsedReference): Promise<string> {
  if (reference.column) return reference.column
  const result = await driver.query(`PRAGMA table_info(${quoteIdent(reference.table)})`)
  const pk = result.rows.find((row) => Number(row[5]) > 0)
  if (!pk || typeof pk[1] !== 'string') throw new Error(`No primary key found for ${reference.table}`)
  return pk[1]
}

export function clearForeignKeyOptionCache(driver: StudioDriver): void {
  cache.delete(driver)
}

export function loadForeignKeyOptions(driver: StudioDriver, reference: ParsedReference): Promise<string[]> {
  const entries = cacheFor(driver)
  const key = `${reference.table.toLowerCase()}\u0000${reference.column?.toLowerCase() ?? ''}`
  const cached = entries.get(key)
  if (cached) return cached
  const pending = (async () => {
    const column = await resolveReferenceColumn(driver, reference)
    const result = await driver.query(
      `SELECT DISTINCT ${quoteIdent(column)} AS value FROM ${quoteIdent(reference.table)} WHERE ${quoteIdent(column)} IS NOT NULL ORDER BY ${quoteIdent(column)} LIMIT 200`,
    )
    return result.rows
      .map((row) => row[0])
      .filter((value) => value !== null && value !== undefined)
      .map((value) => String(value))
  })()
  entries.set(key, pending)
  pending.catch((error) => {
    entries.delete(key)
    console.warn('[inkstone] Development database foreign key options failed:', error)
  })
  return pending
}