
import { decryptAssistantKey } from '../lib/crypto'
import { assertScoped } from './assistant-store-core'
import { unreadableStoredCredential } from './assistant-store-task-contracts'
import { AssistantStoreBase } from './assistant-store-base'
export abstract class AssistantStoreFoundation extends AssistantStoreBase {

  async decryptKey(ciphertext: string): Promise<string> {
    const held = this.decryptedKeys.get(ciphertext)
    if (held !== undefined) return held
    const key = await decryptAssistantKey(this.env, this.userId, ciphertext)
    if (!key) throw unreadableStoredCredential()
    this.decryptedKeys.set(ciphertext, key)
    return key
  }

  rows<T>(sql: string, ...binds: unknown[]): Promise<T[]> {
    assertScoped(sql)
    return this.db.prepare(sql).bind(...binds).all<T>().then((r) => r.results ?? [])
  }

  async one<T>(sql: string, ...binds: unknown[]): Promise<T | null> {
    const list = await this.rows<T>(sql, ...binds)
    return list[0] ?? null
  }

  async write(sql: string, ...binds: unknown[]): Promise<number> {
    assertScoped(sql)
    const result = await this.db.prepare(sql).bind(this.userId, ...binds).run()
    return result.meta?.changes ?? 0
  }

  /**
   * A write whose binds already carry the account, because a `Query` built them.
   *
   * `write` prepends the user id, which is what every hand-written statement expects; a statement whose
   * WHERE clause came out of `Query` already has it as `?1`, and prepending it again would bind one
   * value more than there are placeholders.
   */
  async runScoped(sql: string, ...binds: unknown[]): Promise<number> {
    assertScoped(sql)
    const result = await this.db.prepare(sql).bind(...binds).run()
    return result.meta?.changes ?? 0
  }

  /**
   * A partial `UPDATE`: the columns the caller named, and nothing else.
   *
   * Writing the whole row back from a snapshot read before the write is what loses an update two requests
   * make at once — the later one restamps columns it never mentioned with whatever it read at the start.
   * Placeholders are numbered here so a value cannot drift away from its own slot; the table names are
   * literals from this module, and the caller-supplied part is only ever a value.
   */
  async partialUpdate(
    table: 'chat_models' | 'chat_providers' | 'chat_projects' | 'chat_knowledge_bases' | 'chat_cursor_commands' | 'todos_tasks' | 'todos_lists' | 'todos_tags',
    id: string,
    fields: readonly (readonly [column: string, value: unknown])[],
  ): Promise<number> {
    if (!fields.length) return 0
    const sets = fields.map(([column], index) => `${column} = ?${index + 2}`)
    // The id binds last so its placeholder number follows whatever length the caller ended with.
    return await this.write(
      `UPDATE ${table} SET ${sets.join(', ')} WHERE user_id = ?1 AND id = ?${fields.length + 2}`,
      ...fields.map(([, value]) => value), id,
    )
  }
}
