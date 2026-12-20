import { MAX_BATCH_STATEMENTS } from '../db/writes'

export interface RowStatementGroup {
  statements: D1PreparedStatement[]
  /** Index of the UPDATE whose change count decides whether the row was written. */
  updateIndex: number | null
}

/** Run per-row statement groups inside as few D1 batches as the statement ceiling allows. */
export async function runStatementGroups(
  db: D1Database,
  groups: readonly RowStatementGroup[],
  onUpdated: (groupIndex: number) => void,
): Promise<void> {
  let statements: D1PreparedStatement[] = []
  let tracked: Array<{ index: number; groupIndex: number }> = []
  const flush = async () => {
    if (!statements.length) return
    const results = await db.batch(statements)
    for (const entry of tracked) {
      if (results[entry.index]?.meta.changes) onUpdated(entry.groupIndex)
    }
    statements = []
    tracked = []
  }
  for (const [groupIndex, group] of groups.entries()) {
    if (statements.length + group.statements.length > MAX_BATCH_STATEMENTS) await flush()
    const base = statements.length
    statements.push(...group.statements)
    if (group.updateIndex !== null) tracked.push({ index: base + group.updateIndex, groupIndex })
  }
  await flush()
}