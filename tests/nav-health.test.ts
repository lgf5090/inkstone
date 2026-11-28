// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NAV_SCHEMA_STATEMENTS } from '../src/worker/nav/schema'
import { NavStore } from '../src/worker/nav/store'
import { runScheduledNavHealthChecks } from '../src/worker/nav/health'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const checkMock = vi.hoisted(() => vi.fn())
vi.mock('../src/worker/nav/link-check', () => ({ checkOne: checkMock }))

const USER = 'health-user'
let sqlite: DatabaseSync
let env: ReturnType<typeof testBindings>

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of NAV_SCHEMA_STATEMENTS) sqlite.exec(statement)
  env = testBindings(makeD1(sqlite))
  checkMock.mockReset().mockImplementation(async (url: string) => ({ url, status: 404, ok: false, level: 'broken', durationMs: 1, errorCode: 'http_error' }))
})

afterEach(() => sqlite.close())

describe('scheduled navigation health checks', () => {
  it('checks a bounded visible batch, skips locked categories and records the run cursor', async () => {
    const nav = new NavStore(env.DB, USER)
    const open = await nav.createCategory({ name: 'Open', icon: 'folder', parentId: null, passwordHash: null, useDefaultPassword: false })
    await nav.createLink({ title: 'One', url: 'https://one.example/', icon: null, description: null, categoryId: open.id, pinned: false })
    await nav.createLink({ title: 'Two', url: 'https://two.example/', icon: null, description: null, categoryId: open.id, pinned: false })
    sqlite.prepare(`INSERT INTO nav_categories (id, user_id, name, icon, parent_id, password_hash, use_default_password, sort_order, created_at, updated_at)
      VALUES ('locked', ?, 'Locked', 'folder', NULL, 'hash', 0, 1, 1, 1)`).run(USER)
    await nav.createLink({ title: 'Hidden', url: 'https://hidden.example/', icon: null, description: null, categoryId: 'locked', pinned: false })
    sqlite.prepare("INSERT INTO nav_settings (user_id, key, value, updated_at) VALUES (?, 'display', ?, 1)").run(USER, JSON.stringify({ healthSchedule: 'daily' }))

    expect(await runScheduledNavHealthChecks(env)).toBe(2)
    expect(checkMock).toHaveBeenCalledTimes(2)
    expect(checkMock.mock.calls.map(([url]) => url)).not.toContain('https://hidden.example/')
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM nav_link_health').get()).toEqual({ n: 2 })
    expect(sqlite.prepare('SELECT cursor FROM nav_health_runs').get()).toEqual({ cursor: expect.any(String) })
    const bootstrap = await nav.bootstrap(new Set())
    expect(bootstrap.links.find((link) => link.title === 'One')?.health?.level).toBe('broken')
    expect(await runScheduledNavHealthChecks(env)).toBe(0)
    expect(checkMock).toHaveBeenCalledTimes(2)
  })
})
