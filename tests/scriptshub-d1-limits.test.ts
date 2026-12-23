// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../src/worker/lib/errors'
import { SCRIPTSHUB_SCHEMA_STATEMENTS } from '../src/worker/scriptshub/schema'
import { ScriptsHubStore } from '../src/worker/scriptshub/store'
import { makeD1 } from './doubles/d1-sqlite'

let sqlite: DatabaseSync
let db: D1Database
let store: ScriptsHubStore

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec(SCRIPTSHUB_SCHEMA_STATEMENTS.join(';'))
  db = makeD1(sqlite, { maxBoundParameters: 100 })
  store = new ScriptsHubStore(db, 'user-a')
})

function validId(index: number): string {
  const alphabet = '0123456789abcdefghjkmnpqrstvwxyz'
  let value = index
  let encoded = ''
  do {
    encoded = alphabet[value % alphabet.length]! + encoded
    value = Math.floor(value / alphabet.length)
  } while (value > 0)
  return encoded.padStart(26, '0')
}

function seedSnippet(index: number): string {
  const id = validId(index)
  const now = index + 1
  sqlite.prepare(`INSERT INTO scriptshub_snippets (user_id, id, title, description, rev, row_version, file_count, char_count, preview, created_at, updated_at)
    VALUES ('user-a', ?, ?, '', 1, 0, 1, ?, ?, ?, ?)`).run(id, `Snippet ${index}`, `echo ${index}\n`.length, `echo ${index} `, now, now)
  sqlite.prepare(`INSERT INTO scriptshub_files (user_id, id, snippet_id, name, language, content, position, created_at, updated_at)
    VALUES ('user-a', ?, ?, 'main.sh', 'shell', ?, 0, ?, ?)`).run(`file-${id}`, id, `echo ${index}\n`, now, now)
  return id
}

function importEntry(title: string, content = 'echo imported\n') {
  return { title, description: '', tags: ['ops'], files: [{ name: 'main.sh', language: 'shell' as const, content }] }
}

async function expectStatus(promise: Promise<unknown>, status: ApiError['status']): Promise<void> {
  await expect(promise).rejects.toMatchObject({ status } satisfies Partial<ApiError>)
}

describe('ScriptsHub D1 bound parameter limits', () => {
  it('lists 100 snippets and attaches relations with at most 100 bindings per statement', async () => {
    for (let index = 0; index < 100; index++) seedSnippet(index)
    const result = await store.listSnippets({ limit: 100, offset: 0 })
    expect(result.items).toHaveLength(100)
    expect(result.total).toBe(100)
  })

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, 0, 101, 1.5])(
    'rejects invalid limit %s before querying',
    async (limit) => {
      const prepare = vi.spyOn(db, 'prepare')
      await expectStatus(store.listSnippets({ limit, offset: 0 }), 400)
      expect(prepare).not.toHaveBeenCalled()
    },
  )

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, 1.5])(
    'rejects invalid offset %s before querying',
    async (offset) => {
      const prepare = vi.spyOn(db, 'prepare')
      await expectStatus(store.listSnippets({ limit: 10, offset }), 400)
      expect(prepare).not.toHaveBeenCalled()
    },
  )

  it.each(['move', 'delete', 'tag'] as const)('applies a 100-id %s batch without truncation', async (action) => {
    const ids = Array.from({ length: 100 }, (_, index) => seedSnippet(index))
    const tag = await store.createTag({ name: 'ops' })
    const result = await store.batch({ action, ids, ...(action === 'tag' ? { tagIds: [tag.id] } : {}) })
    expect(result).toEqual({ affected: 100, skipped: 0 })
    const count = sqlite.prepare('SELECT COUNT(*) AS n FROM scriptshub_snippets WHERE user_id = ?').get('user-a')
    const active = sqlite.prepare('SELECT COUNT(*) AS n FROM scriptshub_snippets WHERE user_id = ? AND deleted_at IS NULL').get('user-a')
    expect(Number((active as { n: number }).n)).toBe(action === 'delete' ? 0 : 100)
    expect(Number((count as { n: number }).n)).toBe(100)
    if (action === 'tag') {
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM scriptshub_snippet_tags').get()).toEqual({ n: 100 })
    }
  })

  it('rejects more than 100 batch ids with 400 instead of silently slicing them', async () => {
    const prepare = vi.spyOn(db, 'prepare')
    await expectStatus(store.batch({ action: 'delete', ids: Array.from({ length: 101 }, (_, index) => validId(index)) }), 400)
    expect(prepare).not.toHaveBeenCalled()
  })
})

describe('ScriptsHub D1 value limits', () => {
  it('rejects a multibyte 1.5-million-character snapshot with 413 without changing files or revisions', async () => {
    const snippet = await store.createSnippet({ title: 'Large' })
    const before = sqlite.prepare('SELECT COUNT(*) AS n FROM scriptshub_revisions').get() as { n: number }
    await expectStatus(store.saveSnippet(snippet.id, {
      title: 'Large', description: '', folderId: null, language: 'shell', sourceUrl: '', notes: '', tags: [],
      files: ['one.sh', 'two.sh', 'three.sh'].map((name) => ({ name, language: 'shell' as const, content: '汉'.repeat(500_000) })),
    }), 413)
    expect((await store.getSnippet(snippet.id)).files[0]!.content).toBe('')
    expect((sqlite.prepare('SELECT COUNT(*) AS n FROM scriptshub_revisions').get() as { n: number }).n).toBe(before.n)
  })

  it('measures serialized JSON escaping rather than only source characters', async () => {
    const snippet = await store.createSnippet({ title: 'Escaped' })
    await expectStatus(store.saveSnippet(snippet.id, {
      title: 'Escaped', description: '', folderId: null, language: 'shell', sourceUrl: '', notes: '', tags: [],
      files: [{ name: 'escaped.sh', language: 'shell', content: '"'.repeat(500_000) }, { name: 'second.sh', language: 'shell', content: '"'.repeat(500_000) }],
    }), 413)
    expect((await store.getSnippet(snippet.id)).rev).toBe(1)
  })

  it('rejects an oversized import snapshot with 413 before creating snippets or tags', async () => {
    const entry = { ...importEntry('Large import'), files: ['one.sh', 'two.sh', 'three.sh'].map((name) => ({
      name, language: 'shell' as const, content: '汉'.repeat(500_000),
    })) }
    await expectStatus(store.importEntries([entry], 'skip', null), 413)
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM scriptshub_snippets').get()).toEqual({ n: 0 })
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM scriptshub_tags').get()).toEqual({ n: 0 })
  })

  it('still accepts a 1.5-million-character ASCII snapshot within the safe byte budget', async () => {
    const snippet = await store.createSnippet({ title: 'ASCII' })
    const saved = await store.saveSnippet(snippet.id, {
      title: 'ASCII', description: '', folderId: null, language: 'shell', sourceUrl: '', notes: '', tags: [],
      files: ['one.sh', 'two.sh', 'three.sh'].map((name) => ({ name, language: 'shell' as const, content: 'a'.repeat(500_000) })),
    })
    expect(saved.files.map((file) => file.content.length)).toEqual([500_000, 500_000, 500_000])
    expect(saved.rev).toBe(2)
  })
})

describe('ScriptsHub import and export query budgets', () => {
  it('exports every file and tag in a fixed number of queries', async () => {
    const folder = await store.createFolder({ name: 'Ops' })
    const tag = await store.createTag({ name: 'shell' })
    for (let index = 0; index < 30; index++) {
      const snippet = await store.createSnippet({ title: `Snippet ${index}`, folderId: folder.id, tags: [tag.id] })
      await store.saveSnippet(snippet.id, {
        title: snippet.title, description: '', folderId: folder.id, language: 'shell', sourceUrl: '', notes: '', tags: [tag.id],
        files: [{ name: 'main.sh', language: 'shell', content: `echo ${index}\n` }],
      })
    }
    const prepare = vi.spyOn(db, 'prepare')
    const entries = await store.exportEntries()
    expect(entries).toHaveLength(30)
    expect(entries[0]).toMatchObject({ folder: 'Ops', tags: ['shell'], files: [{ name: 'main.sh', content: 'echo 0\n' }] })
    expect(prepare.mock.calls.length).toBeLessThanOrEqual(4)
  })

  it('imports entries, renames conflicts and creates tags without per-entry reads', async () => {
    await store.createSnippet({ title: 'Duplicate', language: 'shell' })
    const prepare = vi.spyOn(db, 'prepare')
    const batch = vi.spyOn(db, 'batch')
    const result = await store.importEntries([
      importEntry('Duplicate'),
      importEntry('Fresh'),
      importEntry('Fresh'),
      importEntry('Duplicate'),
    ], 'rename', null)
    expect(result).toEqual({ created: 4, overwritten: 0, skipped: 0, renamed: 3, tags: 1 })
    expect(batch).toHaveBeenCalledTimes(1)
    expect(prepare.mock.calls.length - batch.mock.calls[0]![0].length).toBeLessThanOrEqual(3)
    expect((await store.listSnippets({ limit: 100, offset: 0 })).items.map((item) => item.title).sort())
      .toEqual(['Duplicate', 'Duplicate (2)', 'Duplicate (3)', 'Fresh', 'Fresh (2)'])
  })

  it('applies overwrite policy to duplicate titles within the same atomic import', async () => {
    const result = await store.importEntries([importEntry('New', 'first'), importEntry('New', 'last')], 'overwrite', null)
    expect(result).toEqual({ created: 1, overwritten: 1, skipped: 0, renamed: 0, tags: 1 })
    const entries = await store.exportEntries()
    expect(entries).toHaveLength(1)
    expect(entries[0]!.files[0]!.content).toBe('last')
  })

  it('imports 200 snippets with 5 files each inside the statement budget', async () => {
    const batch = vi.spyOn(db, 'batch')
    const entries = Array.from({ length: 200 }, (_, index) => ({
      title: `Bulk ${index}`,
      description: '',
      tags: index === 0 ? ['bulk'] : [],
      files: Array.from({ length: 5 }, (_, fileIndex) => ({
        name: `part-${fileIndex}.sh`,
        language: 'shell' as const,
        content: `echo ${index}-${fileIndex}\n`,
      })),
    }))
    const result = await store.importEntries(entries, 'skip', null)
    expect(result).toMatchObject({ created: 200, skipped: 0, tags: 1 })
    expect(batch.mock.calls.length).toBeGreaterThan(1)
    expect(batch.mock.calls.every((call) => call[0].length <= 400)).toBe(true)
    const totalStatements = batch.mock.calls.reduce((sum, call) => sum + call[0].length, 0)
    expect(totalStatements).toBeLessThanOrEqual(200 * 4 + 3)
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM scriptshub_snippets').get()).toEqual({ n: 200 })
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM scriptshub_files').get()).toEqual({ n: 1000 })
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM scriptshub_snippet_tags').get()).toEqual({ n: 1 })
  })

  it('rolls back the whole import when a later statement fails, leaving no empty or partial snippets', async () => {
    sqlite.exec(`CREATE TRIGGER fail_import BEFORE INSERT ON scriptshub_revisions
      WHEN NEW.title = 'Bad' BEGIN SELECT RAISE(ABORT, 'import failed'); END`)
    await expect(store.importEntries([importEntry('Good'), importEntry('Bad')], 'skip', null)).rejects.toThrow('import failed')
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM scriptshub_snippets').get()).toEqual({ n: 0 })
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM scriptshub_files').get()).toEqual({ n: 0 })
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM scriptshub_tags').get()).toEqual({ n: 0 })
  })

  it('validates the whole import before writing any tags or snippets', async () => {
    await expectStatus(store.importEntries([
      importEntry('Good'),
      { ...importEntry('Invalid'), files: [
        { name: 'same.sh', language: 'shell' as const, content: 'a' },
        { name: 'SAME.SH', language: 'shell' as const, content: 'b' },
      ] },
    ], 'skip', null), 400)
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM scriptshub_snippets').get()).toEqual({ n: 0 })
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM scriptshub_tags').get()).toEqual({ n: 0 })
  })

  it('overwrites atomically while preserving matching file ids and publications', async () => {
    const snippet = await store.createSnippet({ title: 'Existing', language: 'shell' })
    const saved = await store.saveSnippet(snippet.id, {
      title: 'Existing', description: '', folderId: null, language: 'shell', sourceUrl: '', notes: '', tags: [],
      files: [{ name: 'main.sh', language: 'shell', content: 'old' }],
    })
    await store.createPublication(snippet.id, { fileId: saved.files[0]!.id, path: 'existing', visibility: 'public' })
    const result = await store.importEntries([importEntry('Existing', 'new')], 'overwrite', null)
    const detail = await store.getSnippet(snippet.id)
    expect(result.overwritten).toBe(1)
    expect(detail.files[0]).toMatchObject({ id: saved.files[0]!.id, content: 'new' })
    expect(detail.publications.map((entry) => entry.path)).toEqual(['existing'])
  })
})
