// @vitest-environment node
/**
 * The panel's three tables, scoped by the reader.
 *
 * What matters is that a change is a change of behaviour: the settings row is read back with the defaults
 * applied, an address belongs to one account, and the history counts every run rather than the page
 * being drawn.
 */
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { TOOLS_NETWORK_PANEL_SCHEMA_STATEMENTS } from '../src/worker/tools/network-panel/schema'
import { NetworkPanelStore } from '../src/worker/tools/network-panel/store'
import { NETWORK_PANEL_LIMITS } from '../src/shared/tools/network-panel/types'
import { makeD1 } from './doubles/d1-sqlite'

const USER = 'u1'
const OTHER = 'u2'

let sqlite: DatabaseSync
let db: D1Database

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of TOOLS_NETWORK_PANEL_SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
})

describe('network panel settings', () => {
  it('reads the shipped defaults before anything was saved', async () => {
    const settings = await new NetworkPanelStore(db, USER).getSettings()
    expect(settings).toMatchObject({
      threads: 8,
      autoStart: false,
      background: false,
      showChart: false,
      saveHistory: true,
      autoRefreshInfo: true,
      maxDataBytes: 0,
      maxSpeedBps: 0,
      durationSec: 15,
      direction: 'download',
      nodeId: 'builtin',
    })
  })

  it('merges a one-field patch and keeps the other fields', async () => {
    const store = new NetworkPanelStore(db, USER)
    const afterThreads = await store.saveSettings({ threads: 32 })
    expect(afterThreads.threads).toBe(32)
    expect(afterThreads.showChart).toBe(false)
    const afterCap = await store.saveSettings({ maxDataBytes: 1024 ** 3, background: true })
    expect(afterCap).toMatchObject({ threads: 32, maxDataBytes: 1024 ** 3, background: true })
    expect((await store.getSettings()).maxDataBytes).toBe(1024 ** 3)
  })

  it('keeps two accounts apart', async () => {
    const alice = new NetworkPanelStore(db, USER)
    const bob = new NetworkPanelStore(db, OTHER)
    await alice.saveSettings({ threads: 64 })
    expect((await bob.getSettings()).threads).toBe(8)
    await bob.saveSettings({ threads: 2 })
    expect((await alice.getSettings()).threads).toBe(64)
  })

  it('stores direction and duration and refuses an unknown node id', async () => {
    const store = new NetworkPanelStore(db, USER)
    const saved = await store.saveSettings({ direction: 'upload', durationSec: 60 })
    expect(saved).toMatchObject({ direction: 'upload', durationSec: 60 })
    await expect(store.saveSettings({ nodeId: 'not-saved' })).rejects.toThrow('unknown_node')
    expect((await store.getSettings()).nodeId).toBe('builtin')
  })

  it('falls back to the built-in node when the saved address has disappeared', async () => {
    const store = new NetworkPanelStore(db, USER)
    const node = await store.createNode({ id: 'gone', label: 'Gone', url: '/x' })
    await store.saveSettings({ nodeId: node.id })
    sqlite.prepare('DELETE FROM tools_NetworkPanel_nodes WHERE user_id = ? AND id = ?').run(USER, node.id)
    expect((await store.getSettings()).nodeId).toBe('builtin')
  })
})

describe('network panel addresses', () => {
  it('lists newest first and deletes only its owner\'s rows', async () => {
    const store = new NetworkPanelStore(db, USER)
    const first = await store.createNode({ id: 'n1', label: 'First', url: '/api/tools/network-panel/download' })
    const second = await store.createNode({ id: 'n2', label: 'Second', url: 'https://example.com/file' })
    const nodes = await store.listNodes()
    expect(nodes).toHaveLength(2)
    expect(nodes[0]!.id).toBe(second.id)
    expect(first.label).toBe('First')
    expect(await store.deleteNode('n1')).toBe(true)
    expect(await store.deleteNode('n1')).toBe(false)
    expect(await new NetworkPanelStore(db, OTHER).deleteNode('n2')).toBe(false)
  })

  it('refuses a list past the documented ceiling', async () => {
    const store = new NetworkPanelStore(db, USER)
    for (let index = 0; index < NETWORK_PANEL_LIMITS.maxNodes; index += 1) {
      await store.createNode({ id: `n${index}`, label: `Address ${index}`, url: '/x' })
    }
    await expect(store.createNode({ id: 'extra', label: 'Extra', url: '/x' })).rejects.toThrow('node_limit')
  })

  it('resets the selected node to built-in when that address is deleted', async () => {
    const store = new NetworkPanelStore(db, USER)
    const node = await store.createNode({ id: 'n1', label: 'First', url: '/x' })
    await store.saveSettings({ nodeId: node.id })
    expect(await store.deleteNode(node.id)).toBe(true)
    expect((await store.getSettings()).nodeId).toBe('builtin')
  })
})

describe('network panel history', () => {
  const run = (bytes: number, speed: number) => ({
    node_label: 'This deployment',
    node_url: '/api/tools/network-panel/download',
    bytes_used: bytes,
    avg_speed_bps: speed,
    duration_ms: 2_000,
    threads: 8,
    stop_reason: 'manual' as const,
  })

  it('records a run and counts every one in the summary', async () => {
    const store = new NetworkPanelStore(db, USER)
    const recorded = await store.recordRun(run(1000, 500))
    expect(recorded.id).toMatch(/[A-Za-z0-9_-]{8,}/)
    await store.recordRun(run(3_000, 1500))
    const history = await store.listRuns(10, 0)
    expect(history.total).toBe(2)
    expect(history.items).toHaveLength(2)
    expect(history.summary.count).toBe(2)
    expect(history.summary.bytes).toBe(4_000)
    expect(history.summary.best_speed_bps).toBe(1500)
    expect(history.summary.avg_speed_bps).toBe(1000)
  })

  it('pages without losing the total', async () => {
    const store = new NetworkPanelStore(db, USER)
    for (let index = 0; index < 5; index += 1) await store.recordRun(run(index, index))
    const page = await store.listRuns(2, 2)
    expect(page.items).toHaveLength(2)
    expect(page.total).toBe(5)
  })

  it('filters by direction and node and follows the cursor without duplicating rows', async () => {
    const store = new NetworkPanelStore(db, USER)
    for (let index = 0; index < 5; index += 1) {
      await store.recordRun({
        ...run(100 + index, 100 + index),
        node_label: index % 2 === 0 ? 'Node A' : 'Node B',
        direction: index === 4 ? 'upload' : 'download',
      })
    }
    const first = await store.listRuns(2, 0, { direction: 'download', node: 'Node A' })
    expect(first.total).toBe(2)
    expect(first.items).toHaveLength(2)
    expect(first.items.every((item) => item.direction === 'download' && item.node_label === 'Node A')).toBe(true)
    // A page that fills exactly hands out an optimistic cursor; the next call reports the end.
    expect(first.next_cursor).not.toBeNull()
    const firstTail = await store.listRuns(2, 0, { cursor: first.next_cursor, direction: 'download', node: 'Node A' })
    expect(firstTail.items).toHaveLength(0)
    expect(firstTail.next_cursor).toBeNull()
    const allFirst = await store.listRuns(2, 0)
    expect(allFirst.items).toHaveLength(2)
    expect(allFirst.next_cursor).toMatch(/^\d+:[^:]+$/)
    const allSecond = await store.listRuns(2, 0, { cursor: allFirst.next_cursor })
    expect(allSecond.items).toHaveLength(2)
    expect(allSecond.items.map((item) => item.id)).not.toEqual(allFirst.items.map((item) => item.id))
    const allThird = await store.listRuns(2, 0, { cursor: allSecond.next_cursor })
    expect(allThird.items).toHaveLength(1)
    expect(allThird.next_cursor).toBeNull()
    const uploads = await store.listRuns(10, 0, { direction: 'upload' })
    expect(uploads.total).toBe(1)
    expect(uploads.items[0]!.direction).toBe('upload')
  })

  it('stores the new run metrics and defaults old rows to safe values', async () => {
    const store = new NetworkPanelStore(db, USER)
    const recorded = await store.recordRun({
      ...run(4096, 2048),
      direction: 'upload',
      latency_ms: 15,
      jitter_ms: 2.5,
      loaded_latency_ms: 32,
      quality_score: 77,
    })
    expect(recorded).toMatchObject({
      direction: 'upload',
      latency_ms: 15,
      jitter_ms: 2.5,
      loaded_latency_ms: 32,
      quality_score: 77,
    })
    sqlite.prepare(
      `INSERT INTO tools_NetworkPanel_runs
         (user_id, id, node_label, node_url, bytes_used, avg_speed_bps, duration_ms, threads, stop_reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(USER, 'legacy0001', 'Old', '/x', 100, 50, 1000, 1, 'manual', 123)
    const history = await store.listRuns(10, 0)
    const legacy = history.items.find((item) => item.id === 'legacy0001')
    expect(legacy).toMatchObject({ direction: 'download', latency_ms: 0, jitter_ms: 0, loaded_latency_ms: 0, quality_score: 0 })
  })

  it('deletes one row, clears the rest, and never touches another account', async () => {
    const store = new NetworkPanelStore(db, USER)
    const other = new NetworkPanelStore(db, OTHER)
    const aliceRun = await store.recordRun(run(2000, 800))
    await other.recordRun(run(4000, 900))
    expect(await store.deleteRun(aliceRun.id)).toBe(true)
    expect((await other.listRuns(10, 0)).total).toBe(1)
    await other.recordRun(run(100, 60))
    expect(await other.clearRuns()).toBe(2)
    expect((await store.listRuns(10, 0)).total).toBe(0)
    expect(await other.clearRuns()).toBe(0)
  })

  it('prunes a ledger older than the retention window', async () => {
    const store = new NetworkPanelStore(db, USER)
    for (let index = 0; index < NETWORK_PANEL_LIMITS.runRetention + 5; index += 1) {
      await store.recordRun(run(index, index))
    }
    const history = await store.listRuns(NETWORK_PANEL_LIMITS.runPageMax, 0)
    expect(history.total).toBe(NETWORK_PANEL_LIMITS.runRetention)
  })
})
