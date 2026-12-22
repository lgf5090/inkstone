// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import type { AppBindings, Env } from '../src/worker/env'
import { createApp } from '../src/worker/app'
import { todoImportRoutes } from '../src/worker/routes/todo-import'
import { AssistantStore } from '../src/worker/assistant/store'
import type { TodoTask } from '../src/shared/todos/model'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'
import {
  MAX_TODO_CSV_BYTES,
  MAX_TODO_CSV_ROWS,
  TodoCsvError,
  parseTodoCsv,
} from '../src/worker/todos/import-csv'

const ZONE = 'Asia/Shanghai'

/** The instant a bare `YYYY-MM-DD` means in the account's zone: the end of that local day. */
function endOfDay(day: string): number {
  return Date.parse(`${day}T23:59:00+08:00`)
}

describe('the CSV reader', () => {
  it('reads a BOM, CRLF, doubled quotes and a line break inside a quoted cell', () => {
    const csv = '\uFEFFtitle,notes,due,priority,list,tags,completed\r\n'
      + '"Plan, ""2027""","line one\r\nline two",2027-01-05 09:30,P1,Work,home;errand;home,true\r\n'
      + 'Second,,2027-02-01,4,,,false\r\n'

    const parsed = parseTodoCsv(csv, ZONE)

    expect(parsed.errors).toEqual([])
    expect(parsed.rows).toHaveLength(2)
    const [first, second] = parsed.rows
    expect(first).toMatchObject({
      line: 2,
      title: 'Plan, "2027"',
      notes: 'line one\nline two',
      dueAt: Date.parse('2027-01-05T01:30:00Z'),
      priority: 'urgent',
      listName: 'Work',
      tags: ['home', 'errand'],
      completed: true,
    })
    expect(second).toMatchObject({
      line: 4,
      title: 'Second',
      notes: '',
      dueAt: endOfDay('2027-02-01'),
      priority: 'low',
      listName: null,
      tags: [],
      completed: false,
    })
  })

  it('keeps the good rows and reports bad ones by their source line', () => {
    const csv = [
      'title,due',
      'Good,2027-01-05',
      ',2027-01-06',
      'Bad date,next week',
      'Last,',
    ].join('\n')

    const parsed = parseTodoCsv(csv, ZONE)

    expect(parsed.rows.map((row) => row.title)).toEqual(['Good', 'Last'])
    expect(parsed.rows.map((row) => row.line)).toEqual([2, 5])
    expect(parsed.errors).toEqual([
      { line: 3, reason: 'title is required' },
      { line: 4, reason: 'due date "next week" is not a date this app can read' },
    ])
  })

  it('reports an unterminated quoted field without losing the rows before it', () => {
    const parsed = parseTodoCsv('title\nFirst\n"unterminated', ZONE)

    expect(parsed.rows.map((row) => row.title)).toEqual(['First'])
    expect(parsed.errors).toEqual([{ line: 3, reason: 'unterminated quoted field' }])
  })

  it('finds the columns by lower-case name and reads description as notes', () => {
    const parsed = parseTodoCsv(
      'Title,Description,Priority,Tags,Completed\nRead,From the library,P2,#focus; deep work,Yes',
      ZONE,
    )

    expect(parsed.errors).toEqual([])
    expect(parsed.rows[0]).toMatchObject({
      title: 'Read',
      notes: 'From the library',
      priority: 'high',
      tags: ['focus', 'deep work'],
      completed: true,
    })
  })

  it('maps every priority spelling to one of the four levels', () => {
    const rows = ['1', '2', 'P3', 'low', 'urgent', 'medium', 'high', 'P4', '1', 'nonsense']
      .map((priority) => `Task,${priority}`)
      .join('\n')
    const parsed = parseTodoCsv(`title,priority\n${rows}`, ZONE)

    expect(parsed.errors).toEqual([])
    expect(parsed.rows.map((row) => row.priority)).toEqual([
      'urgent', 'high', 'medium', 'low', 'urgent', 'medium', 'high', 'low', 'urgent', 'medium',
    ])
  })

  it('leaves completion alone when the file has no completed column', () => {
    const withoutColumn = parseTodoCsv('title\nNo column', ZONE)
    const withColumn = parseTodoCsv('title,completed\nEmpty,\nNo,0\nDone,yes', ZONE)

    expect(withoutColumn.errors).toEqual([])
    expect(withoutColumn.rows[0]!.completed).toBeNull()
    expect(withColumn.errors).toEqual([])
    expect(withColumn.rows.map((row) => row.completed)).toEqual([false, false, true])
  })

  it('reads a date-only due as the end of that local day and a full instant as itself', () => {
    const parsed = parseTodoCsv(
      'title,due\nDate only,2027-01-05\nInstant,2027-01-05T01:30:00Z',
      ZONE,
    )

    expect(parsed.errors).toEqual([])
    expect(parsed.rows[0]!.dueAt).toBe(endOfDay('2027-01-05'))
    expect(parsed.rows[1]!.dueAt).toBe(Date.parse('2027-01-05T01:30:00Z'))
  })

  it('counts a bad row after a multiline cell on the line the row starts', () => {
    const parsed = parseTodoCsv('title,notes\n"two\nlines",x\n,broken', ZONE)

    expect(parsed.rows.map((row) => row.line)).toEqual([2])
    expect(parsed.errors).toEqual([{ line: 4, reason: 'title is required' }])
  })

  it('refuses a file with no title column or no rows at all', () => {
    expect(() => parseTodoCsv('name,notes\nTask,x', ZONE)).toThrow(TodoCsvError)
    expect(() => parseTodoCsv('\uFEFF\r\n', ZONE)).toThrow(TodoCsvError)
  })
})

describe('a file from another app', () => {
  it('reads a Todoist export with its own headers and its own priority scale', () => {
    // Todoist's `4` is the most urgent and this app's is the least, so a generic read would invert
    // every row; `CONTENT` is its title and `DESCRIPTION` its note, the other way round from TickTick.
    const csv = 'TYPE,CONTENT,DESCRIPTION,PRIORITY,DUE DATE,LABELS,PROJECT\n'
      + 'task,Ship the release,Check the changelog,4,2027-03-01,work;release,Inkstone\n'
      + 'task,Water the plants,,1,2027-03-02,home,Personal\n'

    const parsed = parseTodoCsv(csv, ZONE)

    expect(parsed.errors).toEqual([])
    expect(parsed.rows).toHaveLength(2)
    expect(parsed.rows[0]).toMatchObject({
      title: 'Ship the release',
      notes: 'Check the changelog',
      priority: 'urgent',
      listName: 'Inkstone',
      tags: ['work', 'release'],
      dueAt: endOfDay('2027-03-01'),
    })
    expect(parsed.rows[1]).toMatchObject({ priority: 'low', listName: 'Personal' })
  })

  it('reads a TickTick export, where Content is the note and 5 is the highest', () => {
    const csv = 'Title,Content,Priority,Due Date,Tags,List\n'
      + 'Write the report,Include the numbers,5,2027-04-01,work,Office\n'
      + 'Call the bank,,3,2027-04-02,,Personal\n'

    const parsed = parseTodoCsv(csv, ZONE)

    expect(parsed.errors).toEqual([])
    expect(parsed.rows[0]).toMatchObject({
      title: 'Write the report',
      notes: 'Include the numbers',
      priority: 'high',
      listName: 'Office',
      tags: ['work'],
    })
    // TickTick's middle step is 3, not 2; its scale has gaps and a generic read would call this medium
    // by accident rather than by the table.
    expect(parsed.rows[1]).toMatchObject({ priority: 'medium', listName: 'Personal' })
  })

  it('keeps reading a hand-made file with the generic vocabulary', () => {
    // No vendor signature, so the generic table still applies — including its own priority spellings.
    const csv = 'Title,Notes,Priority,List,Tags\nPlain row,A note,P1,Work,tag\n'
    const parsed = parseTodoCsv(csv, ZONE)
    expect(parsed.rows[0]).toMatchObject({ title: 'Plain row', notes: 'A note', priority: 'urgent', listName: 'Work' })
  })
})

describe('the CSV import ceilings', () => {
  it('names a 1000-row and a 2 MiB ceiling', () => {
    expect(MAX_TODO_CSV_ROWS).toBe(1000)
    expect(MAX_TODO_CSV_BYTES).toBe(2 * 1024 * 1024)
  })
})

const USER = '0123456789abcdefghjkmnpqrs'
const OTHER = '0123456789abcdefghjkmnpqrt'

const mocks = vi.hoisted(() => ({ userId: '' }))

vi.mock('../src/worker/middleware/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/worker/middleware/auth')>()
  return {
    ...actual,
    requireAuth: async (
      c: { set: (key: string, value: string) => void },
      next: () => Promise<void>,
    ) => {
      c.set('userId', mocks.userId)
      await next()
    },
  }
})

interface ImportAnswer {
  created: number
  updated: number
  skipped: number
  invalid: number
  missingLists: number
  total: number
  errors: Array<{ line: number; reason: string }>
  nextOffset: number | null
}

let sqlite: DatabaseSync
let env: Env

function app(): Hono<AppBindings> {
  const instance = new Hono<AppBindings>()
  instance.onError((err, c) => errorResponse(c, err))
  instance.route('/api/todos/import', todoImportRoutes)
  return instance
}

async function importCsv(
  text: string,
  options: { conflict?: string; name?: string; offset?: number; limit?: number } = {},
): Promise<Response> {
  const form = new FormData()
  form.append('file', new File([text], options.name ?? 'todos.csv', { type: 'text/csv' }))
  if (options.conflict !== undefined) form.append('conflict', options.conflict)
  if (options.offset !== undefined) form.append('offset', String(options.offset))
  if (options.limit !== undefined) form.append('limit', String(options.limit))
  return await app().request('/api/todos/import', { method: 'POST', body: form }, env)
}

async function answer(response: Response): Promise<ImportAnswer> {
  return await response.json() as ImportAnswer
}

async function tasksOf(userId: string): Promise<TodoTask[]> {
  return await new AssistantStore(env.DB, userId, env).listTasks({ status: 'all', sort: 'created' })
}

/** A unique 26-character account id so one case's import budget does not spend another's. */
function freshUser(seed: string): string {
  return `${seed}${'0'.repeat(26)}`.slice(0, 26)
}

/** The D1 double with a tally of the statements that actually execute. */
function countingD1(inner: D1Database): { db: D1Database; count: () => number } {
  let statements = 0
  const db = {
    prepare(sql: string) {
      const statement = inner.prepare(sql)
      const wrapped = {
        bind(...values: unknown[]) {
          statement.bind(...values)
          return wrapped
        },
        async first<T>() { statements++; return statement.first<T>() },
        async all<T>() { statements++; return statement.all<T>() },
        async run<T>() { statements++; return statement.run<T>() },
        async raw<T>() { statements++; return statement.raw<T>() },
      }
      return wrapped
    },
    async batch(prepared: D1PreparedStatement[]) {
      return inner.batch(prepared as never)
    },
  } as unknown as D1Database
  return { db, count: () => statements }
}

beforeEach(async () => {
  mocks.userId = USER
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec('PRAGMA journal_mode = OFF')
  sqlite.exec(SCHEMA_STATEMENTS.join(';'))
  env = testBindings(makeD1(sqlite), { PUBLIC_URL: 'http://localhost' })
  const store = new AssistantStore(env.DB, USER, env)
  await store.saveSettings({ ...(await store.getSettings()), timezone: ZONE })
})

afterEach(() => {
  vi.restoreAllMocks()
  sqlite.close()
})

describe('the import route wiring', () => {
  it('owns /api/todos/import before the task router can read it as an id', () => {
    const routes = createApp().routes.map((route) => `${route.method} ${route.path}`)

    expect(routes).toContain('POST /api/todos/import')
    expect(routes.indexOf('POST /api/todos/import')).toBeLessThan(routes.indexOf('GET /api/todos/:id'))
  })
})

describe('the CSV import endpoint', () => {
  it('writes the good rows with their list, tags, priority and due date', async () => {
    const home = await new AssistantStore(env.DB, USER, env).createTaskList({ name: 'Home' })
    const csv = [
      'title,notes,due,priority,list,tags,completed',
      'Pay rent,January,2027-01-05 09:00,high,Home,home;money,false',
      '"Plan, ""2027""",,2027-02-01,1,,,',
    ].join('\n')

    const response = await importCsv(csv)

    expect(response.status).toBe(200)
    expect(await answer(response)).toMatchObject({
      created: 2,
      updated: 0,
      skipped: 0,
      invalid: 0,
      missingLists: 0,
      total: 2,
    })
    const tasks = await tasksOf(USER)
    const rent = tasks.find((task) => task.title === 'Pay rent')!
    expect(rent.description).toBe('January')
    expect(rent.dueAt).toBe(Date.parse('2027-01-05T01:00:00Z'))
    expect(rent.priority).toBe('high')
    expect(rent.listId).toBe(home.id)
    expect(rent.tags.map((tag) => tag.name).sort()).toEqual(['home', 'money'])
    const plan = tasks.find((task) => task.title === 'Plan, "2027"')!
    expect(plan.dueAt).toBe(endOfDay('2027-02-01'))
    expect(plan.priority).toBe('urgent')
    expect(plan.status).toBe('todo')
    expect(plan.listId).toBeNull()
  })

  it('keeps the good rows when other rows cannot be read', async () => {
    const response = await importCsv('title,due\nGood,2027-01-05\n,2027-01-06\nBad date,next week')

    expect(response.status).toBe(200)
    expect(await answer(response)).toEqual({
      created: 1,
      updated: 0,
      skipped: 0,
      invalid: 2,
      missingLists: 0,
      total: 3,
      errors: [
        { line: 3, reason: 'title is required' },
        { line: 4, reason: 'due date "next week" is not a date this app can read' },
      ],
      nextOffset: null,
    })
    expect((await tasksOf(USER)).map((task) => task.title)).toEqual(['Good'])
  })

  it('imports a task without a list when the named list does not exist, and never reaches another account', async () => {
    const other = new AssistantStore(env.DB, OTHER, env)
    await other.createTaskList({ name: 'Shared' })
    const otherTask = await other.createTask({ title: 'Shared task', dueAt: endOfDay('2027-01-05') })

    const response = await importCsv('title,due,list,tags\nShared task,2027-01-05,Shared,SharedTag', {
      conflict: 'skip',
    })

    expect(response.status).toBe(200)
    expect(await answer(response)).toMatchObject({ created: 1, skipped: 0, missingLists: 1 })
    const mine = await tasksOf(USER)
    expect(mine).toHaveLength(1)
    expect(mine[0]!.listId).toBeNull()
    expect(mine[0]!.tags.map((tag) => tag.name)).toEqual(['SharedTag'])
    expect(await new AssistantStore(env.DB, USER, env).listTaskLists()).toEqual([])
    expect((await tasksOf(OTHER)).map((task) => task.id)).toEqual([otherTask.id])
  })

  it('refuses more than 1000 rows before writing anything', async () => {
    const csv = ['title', ...Array.from({ length: MAX_TODO_CSV_ROWS + 1 }, (_, index) => `Task ${index}`)].join('\n')

    const response = await importCsv(csv)

    expect(response.status).toBe(400)
    expect((await response.json() as { error: { message: string } }).error.message).toContain('1000')
    expect(await tasksOf(USER)).toHaveLength(0)
  })

  it('refuses a file larger than 2 MiB', async () => {
    const response = await importCsv(`title\n"${'x'.repeat(MAX_TODO_CSV_BYTES)}"`)

    expect(response.status).toBe(413)
    expect(await tasksOf(USER)).toHaveLength(0)
  })

  it('does not duplicate a file imported twice with conflict skip', async () => {
    const csv = 'title,due,completed\nOne,2027-01-05,false\nTwo,,true'

    const first = await importCsv(csv, { conflict: 'skip' })
    const second = await importCsv(csv, { conflict: 'skip' })

    expect(await answer(first)).toMatchObject({ created: 2, skipped: 0 })
    expect(await answer(second)).toMatchObject({ created: 0, updated: 0, skipped: 2 })
    const tasks = await tasksOf(USER)
    expect(tasks).toHaveLength(2)
    expect(tasks.find((task) => task.title === 'Two')!.status).toBe('done')
  })

  it('treats a newer import as the source of truth and skips it when nothing changed', async () => {
    const first = await importCsv('title,due,notes\nOne,2027-01-05,first', { conflict: 'newer' })
    const unchanged = await importCsv('title,due,notes\nOne,2027-01-05,first', { conflict: 'newer' })
    const changed = await importCsv('title,due,notes\nOne,2027-01-05,second', { conflict: 'newer' })

    expect(await answer(first)).toMatchObject({ created: 1 })
    expect(await answer(unchanged)).toMatchObject({ created: 0, updated: 0, skipped: 1 })
    expect(await answer(changed)).toMatchObject({ created: 0, updated: 1, skipped: 0 })
    const tasks = await tasksOf(USER)
    expect(tasks).toHaveLength(1)
    expect(tasks[0]!.description).toBe('second')
  })

  it('creates every row again with conflict duplicate', async () => {
    const csv = 'title\nOne\nTwo'

    await importCsv(csv, { conflict: 'duplicate' })
    const second = await importCsv(csv, { conflict: 'duplicate' })

    expect(await answer(second)).toMatchObject({ created: 2, updated: 0, skipped: 0 })
    expect(await tasksOf(USER)).toHaveLength(4)
  })

  it('refuses a file without a title column, an unknown conflict and a missing attachment', async () => {
    expect((await importCsv('name\nx')).status).toBe(400)
    expect((await importCsv('title\nx', { conflict: 'merge' })).status).toBe(400)

    const form = new FormData()
    form.append('conflict', 'skip')
    const response = await app().request('/api/todos/import', { method: 'POST', body: form }, env)
    expect(response.status).toBe(400)
  })
})

/** Walks a file the way the client does: one slice at a time until the route says it is done. */
async function importAll(
  text: string,
  options: { conflict?: string; limit?: number } = {},
): Promise<ImportAnswer[]> {
  const answers: ImportAnswer[] = []
  let offset = 0
  for (;;) {
    const body = await answer(await importCsv(text, { ...options, offset }))
    answers.push(body)
    if (body.nextOffset === null) return answers
    offset = body.nextOffset
  }
}

describe('the sliced CSV import', () => {
  const ROWS = 120
  const titles = Array.from({ length: ROWS }, (_, index) => `Task ${index}`)
  const csv = ['title', ...titles].join('\n')

  it('walks 120 rows in three 50-row slices whose union is the whole file', async () => {
    const answers = await importAll(csv, { limit: 50 })

    expect(answers).toHaveLength(3)
    expect(answers.map((slice) => slice.created)).toEqual([50, 50, 20])
    expect(answers.map((slice) => slice.nextOffset)).toEqual([50, 100, null])
    expect(answers.every((slice) => slice.total === ROWS)).toBe(true)
    expect((await tasksOf(USER)).map((task) => task.title).sort()).toEqual([...titles].sort())

    // The same file walked in 100-row slices lands the same tasks: the slice is a transport detail.
    mocks.userId = OTHER
    const wider = await importAll(csv, { limit: 100 })
    expect(wider.map((slice) => slice.created)).toEqual([100, 20])
    expect((await tasksOf(OTHER)).map((task) => task.title).sort()).toEqual([...titles].sort())
  })

  it('answers a bad line once, in the slice that follows it, with its absolute line number', async () => {
    const lines = ['title']
    for (let index = 0; index < ROWS; index++) {
      // The bad record sits between readable rows 59 and 60, so only the second slice may answer it.
      if (index === 60) lines.push(',bad')
      lines.push(titles[index]!)
    }

    const answers = await importAll(lines.join('\n'), { limit: 50 })

    expect(answers.map((slice) => slice.errors)).toEqual([
      [],
      [{ line: 62, reason: 'title is required' }],
      [],
    ])
    // `invalid` describes the file, so every slice reports the one bad line it was parsed with.
    expect(answers.map((slice) => slice.invalid)).toEqual([1, 1, 1])
    expect(answers.map((slice) => slice.nextOffset)).toEqual([50, 100, null])
  })

  it('sees the earlier slices on a second walk with conflict skip', async () => {
    await importAll(csv, { conflict: 'skip', limit: 50 })
    const second = await importAll(csv, { conflict: 'skip', limit: 50 })

    expect(second.map((slice) => slice.created)).toEqual([0, 0, 0])
    expect(second.map((slice) => slice.skipped)).toEqual([50, 50, 20])
    expect(await tasksOf(USER)).toHaveLength(ROWS)
  })

  it('trims a larger limit to the ceiling and refuses a negative offset', async () => {
    const body = await answer(await importCsv(csv, { limit: 500 }))

    expect(body.created).toBe(100)
    expect(body.nextOffset).toBe(100)
    expect((await importCsv(csv, { offset: -1 })).status).toBe(400)
  })

  it('recognises existing rows without loading their details, once per slice', async () => {
    const user = freshUser('scanskip')
    mocks.userId = user
    const insert = sqlite.prepare(
      `INSERT INTO todos_tasks (user_id, id, title, status, priority, created_at, updated_at)
       VALUES (?1, ?2, ?3, 'todo', 'medium', ?4, ?4)`,
    )
    for (let index = 0; index < ROWS; index++) {
      insert.run(user, `existing${String(index).padStart(18, '0')}`, titles[index]!, index + 1)
    }
    const candidateScan = vi.spyOn(AssistantStore.prototype, 'listImportCandidates')
    const fullList = vi.spyOn(AssistantStore.prototype, 'listTasks')
    const fullRead = vi.spyOn(AssistantStore.prototype, 'getTask')

    const answers = await importAll(csv, { conflict: 'skip', limit: 50 })

    expect(answers.map((slice) => slice.skipped)).toEqual([50, 50, 20])
    expect(candidateScan).toHaveBeenCalledTimes(3)
    expect(fullList, 'the importer loaded every existing task with its details').not.toHaveBeenCalled()
    expect(fullRead, 'skip read full rows it never compared').not.toHaveBeenCalled()
  })

  it('loads a full existing row only when conflict newer has to compare fields', async () => {
    const user = freshUser('newerscan')
    mocks.userId = user
    const before = await new AssistantStore(env.DB, user, env).createTask({ title: 'Task 0', description: 'first' })
    const fullRead = vi.spyOn(AssistantStore.prototype, 'getTask')

    const response = await importCsv('title,notes\nTask 0,second\nTask 1,fresh', { conflict: 'newer' })

    expect(await answer(response)).toMatchObject({ created: 1, updated: 1 })
    expect(fullRead.mock.calls.some(([id]) => id === before.id), 'the matched row was never loaded').toBe(true)
    expect((await tasksOf(user)).find((task) => task.title === 'Task 0')!.description).toBe('second')
  })

  it('does not scan existing rows at all with conflict duplicate', async () => {
    mocks.userId = freshUser('dupescan')
    const candidateScan = vi.spyOn(AssistantStore.prototype, 'listImportCandidates')

    const response = await importCsv('title\nOne\nTwo', { conflict: 'duplicate' })

    expect(await answer(response)).toMatchObject({ created: 2 })
    expect(candidateScan).not.toHaveBeenCalled()
  })

  it('keeps a three-slice walk over a large account inside the query budget', async () => {
    const user = freshUser('bigaccount')
    mocks.userId = user
    const insert = sqlite.prepare(
      `INSERT INTO todos_tasks (user_id, id, title, status, priority, created_at, updated_at)
       VALUES (?1, ?2, ?3, 'todo', 'medium', ?4, ?4)`,
    )
    for (let index = 0; index < 600; index++) {
      insert.run(user, `existing${String(index).padStart(18, '0')}`, `Task ${index}`, index + 1)
    }
    const counted = countingD1(env.DB)
    env = testBindings(counted.db, { PUBLIC_URL: 'http://localhost' })

    const answers = await importAll(csv, { conflict: 'skip', limit: 50 })

    expect(answers.map((slice) => slice.skipped)).toEqual([50, 50, 20])
    // Three slices, each scanning two pages of identity columns and writing nothing. Loading every
    // existing row with its details instead cost a detail read per row per slice.
    expect(counted.count()).toBeLessThan(80)
  })
})
