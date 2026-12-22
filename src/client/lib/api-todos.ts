/** To-do API methods. */
import { TODO_CSV_IMPORT_SLICE, TODO_JSON_IMPORT_SLICE, request, toQuery, withReminderList } from './api-core'
import type { TaskListEntry, TodoCsvImportResult, TodoCsvImportSlice, TodoFeedInfo, TodoJsonImportResult, TodoJsonImportSlice } from './api-core'
import { MAX_BATCH_TASKS, type CounterKind, type CounterReadings, type CounterStop, type CounterTick, type FinishDay, type TaskBatchDone, type TaskBatchFailure, type TaskBatchRequestOp, type TaskBatchResult, type TaskCounts, type TaskEvent, type TaskPage, type TaskStatsBucket, type TaskStep, type TaskTag, type TaskTrashPage, type TodoCounter, type TodoExportDocument, type TodoFocusRun, type TodoFocusStats, type TodoStats, type TodoTask, type TodoTimeEntry, type Worklog } from '@shared/todos/model'
import type { Attachment } from '@shared/types'

export const todosApi = {
  todos: {
    /**
     * One page of the listing the to-do screen states.
     *
     * Every filter is a parameter and the answer is the server's: the view, the collection, the search
     * text and the offset are decided in SQL, and `total` says how many rows match beside the page.
     */
    list: (params: {
      status?: string, view?: string, list?: string, tag?: string, priority?: string, starred?: string,
      q?: string, dueFrom?: string, dueTo?: string, completedFrom?: string, completedTo?: string,
      archived?: string, scope?: string,
      sort?: string, limit?: number, offset?: number
    } = {}, signal?: AbortSignal) =>
      request<TaskPage>(`/api/todos${toQuery(params)}`, { signal }),
    /**
     * The sidebar's numbers, without a task row attached.
     *
     * `counts`, `dayEnd` and `timezone` are the three fields a `TaskPage` carries beside `tasks` and
     * `total`. A screen that only has to redraw its badges used to ask for a page of one task to get
     * them, which read a whole row and re-ran the listing's filter for three scalars; this is the same
     * aggregate the listing runs, on its own.
     */
    counts: () => request<{ counts: TaskCounts, dayEnd: number, timezone: string }>('/api/todos/counts'),
    /**
     * The whole list, as the file the reader keeps.
     *
     * JSON is the lossless answer and comes back typed; CSV is the interchange one and comes back as the
     * exact bytes the server wrote, because re-stringifying a spreadsheet's text would be a second chance
     * to change what a cell says. Both are handed to `saveFile` by the caller.
     */
    exportJson: () => request<TodoExportDocument>('/api/todos/export?format=json'),
    exportCsv: () => request<string>('/api/todos/export?format=csv'),
    get: (id: string) => request<{ task: TodoTask, steps: TaskStep[] }>(`/api/todos/${id}`),
    /** Upload one file through the task route, which owns storage validation and the link row. */
    uploadAttachment: (id: string, file: File) => {
      const formData = new FormData()
      formData.set('file', file)
      return request<{ attachment: Attachment }>(`/api/todos/${encodeURIComponent(id)}/attachments`, {
        method: 'POST',
        formData,
      })
    },
    /** The files linked to one live task, in the route's own order. */
    attachments: (id: string, signal?: AbortSignal) =>
      request<{ attachments: Attachment[] }>(`/api/todos/${encodeURIComponent(id)}/attachments`, { signal }),
    /** Remove one task link without deleting the shared stored file. */
    removeAttachment: (id: string, attachmentId: string) =>
      request<{ deleted: true }>(
        `/api/todos/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attachmentId)}`,
        { method: 'DELETE' },
      ),
    /**
     * One task's history — its birth and every move between statuses, newest first.
     *
     * Read when the panel's history section is opened rather than with the task, so a panel that is
     * opened to change a title does not pay for a table nobody asked to see.
     */
    events: (id: string) => request<{ events: TaskEvent[] }>(`/api/todos/${id}/events`),
    /**
     * A new task.
     *
     * `idempotencyKey` is what a replay of a queued create sends: the row the queue already holds is
     * the one operation the server must recognise twice, and a fresh press from the app names none.
     */
    create: (body: Record<string, unknown>, idempotencyKey?: string) =>
      request<{ task: TodoTask }>('/api/todos', {
        method: 'POST',
        body: withReminderList(body),
        ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      }),
    /**
     * `next` is present when the patch finished a repeating task and it filed the next occurrence.
     *
     * `rev` is the revision the row was read at. Naming it makes the write conditional: a stale one is
     * refused with a 409 instead of replacing an edit this client never saw.
     */
    update: (id: string, body: Record<string, unknown>, rev?: number, idempotencyKey?: string) =>
      request<{ task: TodoTask, next?: TodoTask }>(`/api/todos/${id}`, {
        method: 'PATCH',
        body: withReminderList(body),
        ...(rev === undefined ? {} : { ifMatch: String(rev) }),
        ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      }),
    /**
     * Picks a task into a day, or takes it back out with `null`.
     *
     * The day is an account-zone `YYYY-MM-DD`, not an instant: "planned for today" is a calendar
     * membership that lapses on its own when the day changes, not a timestamp that has to be cleared.
     * `rev` names the revision the row was read at, so a pick computed from a stale screen is refused
     * rather than painted over whatever the row became in the meantime.
     */
    plan: (id: string, date: string | null, rev?: number) =>
      request<{ task: TodoTask }>(`/api/todos/${id}/plan`, {
        method: 'POST',
        body: { date },
        ...(rev === undefined ? {} : { ifMatch: String(rev) }),
      }),
    /**
     * Places a task before another row, or at the end when `beforeId` is null.
     *
     * `listId` is absent for a move inside the task's own list, null for the inbox, and an id for a
     * cross-list move — the destination and the place land in one write, so a task never sits in the
     * old list with a position meant for the new one.
     */
    move: (id: string, body: { beforeId: string | null, listId?: string | null }) =>
      request<{ task: TodoTask }>(`/api/todos/${id}/move`, { method: 'POST', body }),
    /**
     * "Remind me again": adds one reminder `minutes` from now and answers with the whole pending list.
     * The earlier reminders stay — a snooze is a second chance, not a cancellation. `rev` is the same
     * conditional guard a pick carries, so a snooze replayed from a row that moved since is refused.
     */
    snooze: (id: string, minutes: number, rev?: number) =>
      request<{ task: TodoTask, reminders: number[] }>(`/api/todos/${id}/snooze`, {
        method: 'POST',
        body: { minutes },
        ...(rev === undefined ? {} : { ifMatch: String(rev) }),
      }),
    /**
     * The account's one running interval, started on this task.
     *
     * A live press names no instant: "now" is the server's clock, and only a client that was away from
     * the network has a timestamp of its own to defend. Another task's interval is closed where this
     * one begins — the database holds "at most one open row", not this screen's politeness — and a
     * start that is already running answers with the row that is.
     */
    startTimer: (id: string, body: { startAt?: number } = {}) =>
      request<{ entry: TodoTimeEntry }>(`/api/todos/${id}/timer/start`, { method: 'POST', body }),
    /**
     * Stop this task's running interval, split into one row per account day it crossed.
     *
     * `endAt` is absent for the same reason `startAt` is: a reader who presses the button while the
     * device is online means "now", and the server's now is the one the ledger trusts. A 404 means
     * nothing was running on this task, which is the state a stop wants.
     */
    stopTimer: (id: string, body: { endAt?: number } = {}) =>
      request<{ entries: TodoTimeEntry[] }>(`/api/todos/${id}/timer/stop`, { method: 'POST', body }),
    /** Every ledger row for one task, including the open timer row when there is one. */
    time: (id: string, signal?: AbortSignal) =>
      request<{ entries: TodoTimeEntry[] }>(`/api/todos/${encodeURIComponent(id)}/time`, { signal }),
    /**
     * Back-fill one span by hand: the answer to "I worked on this and never started the timer".
     *
     * The caller names both ends, because unlike the two timer gestures this one is *about* a period
     * that has already happened. The route refuses a span past its ceiling with a reason rather than
     * trimming it, and splits what crossed the account's midnight into one row per day.
     */
    addTime: (id: string, body: { startAt: number, endAt: number }) =>
      request<{ entries: TodoTimeEntry[] }>(`/api/todos/${id}/time`, { method: 'POST', body }),
    /** Remove one ledger row; the route scopes the entry to the signed-in account. */
    removeTime: (entryId: string) =>
      request<{ deleted: true }>(`/api/todos/time/${encodeURIComponent(entryId)}`, { method: 'DELETE' }),
    remove: (id: string) => request<{ deleted: true }>(`/api/todos/${id}`, { method: 'DELETE' }),

    /**
     * The trash and its two doors.
     *
     * `trash` pages the rows every other read hides, newest deletion first. `restore` puts the same
     * row back — the undo after a delete uses it rather than creating a copy — and `purge` removes a
     * trashed row for good; both answer 404 for a live task or another account's id.
     */
    trash: (params: { limit?: number, offset?: number } = {}) =>
      request<TaskTrashPage>(`/api/todos/trash${toQuery(params)}`),
    restore: (id: string) =>
      request<{ task: TodoTask, droppedReminders: number }>(`/api/todos/${id}/restore`, { method: 'POST' }),
    purge: (id: string) => request<{ purged: true }>(`/api/todos/${id}/purge`, { method: 'DELETE' }),

    /**
     * One change applied to a set of tasks.
     *
     * The answer is always 200 and names both halves: the ids that changed and the ids that did not,
     * with the reason. A row from another account is `not found`, exactly as it would be on its own
     * route, so a partial answer never tells the caller which ids exist elsewhere.
     *
     * A selection larger than `MAX_BATCH_TASKS` is walked in slices of that ceiling, in order, and
     * answered as one result: the server refuses a larger batch so one request stays inside its D1
     * budget, and the caller does not have to know that ceiling exists.
     */
    batch: async (body: { ids: string[], op: TaskBatchRequestOp, value?: string | string[] | null }) => {
      if (body.ids.length <= MAX_BATCH_TASKS) {
        return await request<TaskBatchResult>('/api/todos/batch', { method: 'POST', body })
      }
      const done: TaskBatchDone[] = []
      const failed: TaskBatchFailure[] = []
      for (let start = 0; start < body.ids.length; start += MAX_BATCH_TASKS) {
        const slice = await request<TaskBatchResult>('/api/todos/batch', {
          method: 'POST',
          body: { ...body, ids: body.ids.slice(start, start + MAX_BATCH_TASKS) },
        })
        done.push(...slice.done)
        failed.push(...slice.failed)
      }
      return { done, failed }
    },

    /**
     * One range of the account's statistics.
     *
     * The bounds are account-zone calendar days; leaving them out asks for the route's own default
     * (the last 30 days), and the answer echoes the range it actually measured so the client never
     * has to guess which days the numbers describe.
     */
    /**
     * The worklog over a window, grouped one dimension at a time.
     *
     * Its own request rather than a field of `stats`: the two read different tables and answer about
     * different things, and a screen that shows only one should not pay for the other.
     */
    worklog: (params: { from: string, to: string, group?: string }) =>
      request<Worklog>(`/api/todos/worklog${toQuery(params)}`),
    /**
     * The focus history over a window, plus today's own reading.
     *
     * A record is posted when a pomodoro phase ends, so the statistics can show work and break time
     * without inferring it from a second table.
     */
    focus: (params: { from: string, to: string }) =>
      request<TodoFocusStats>(`/api/todos/focus${toQuery(params)}`),
    recordFocus: (body: {
      taskId: string | null, kind: 'work' | 'short_break' | 'long_break',
      startedAt: number, endedAt: number, plannedMs: number, actualMs: number, completed: boolean,
    }) => request<{ run: TodoFocusRun }>('/api/todos/focus', { method: 'POST', body }),
    /**
     * The end-of-day pass: what the day finished, what it touched and left open, what fell behind, and
     * what tomorrow already holds.
     *
     * One request rather than four listings, because this screen files rows while it is open: four reads
     * made one at a time would let the third answer describe a day the first two had already changed.
     */
    finishDay: (params: { day?: string, limit?: number } = {}) =>
      request<FinishDay>(`/api/todos/finish-day${toQuery(params)}`),
    stats: (params: { from?: string, to?: string, bucket?: TaskStatsBucket } = {}) =>
      request<TodoStats>(`/api/todos/stats${toQuery(params)}`),

    /**
     * The habits screen: every habit with the days behind it, in one read.
     *
     * The days travel with the rows because the screen shades a year under every name; asking per habit
     * would be one round trip per habit, and the server already reads them in one pass.
     */
    counters: () => request<CounterReadings>('/api/todos/counters'),
    createCounter: (body: { title: string, kind?: CounterKind, goal?: number | null, icon?: string | null, color?: string | null }) =>
      request<{ counter: TodoCounter }>('/api/todos/counters', { method: 'POST', body }),
    updateCounter: (id: string, body: { title?: string, kind?: CounterKind, goal?: number | null, icon?: string | null, color?: string | null }) =>
      request<{ counter: TodoCounter }>(`/api/todos/counters/${id}`, { method: 'PATCH', body }),
    removeCounter: (id: string) =>
      request<{ deleted: true }>(`/api/todos/counters/${id}`, { method: 'DELETE' }),
    /**
     * One press on one habit. `day` is the only way a habit reaches a past date, and the server decides
     * which day a press lands on when the caller names none.
     */
    tickCounter: (id: string, body: { delta: number, day?: string }) =>
      request<CounterTick>(`/api/todos/counters/${id}/tick`, { method: 'POST', body }),
    startCounter: (id: string) =>
      request<{ counter: TodoCounter }>(`/api/todos/counters/${id}/timer/start`, { method: 'POST' }),
    /** The server's own clock starts and stops the run; a device never names the instant it began. */
    stopCounter: (id: string) =>
      request<CounterStop>(`/api/todos/counters/${id}/timer/stop`, { method: 'POST' }),

    addStep: (id: string, text: string) =>
      request<{ step: TaskStep }>(`/api/todos/${id}/steps`, { method: 'POST', body: { text } }),
    updateStep: (id: string, stepId: string, body: { text?: string, done?: boolean }) =>
      request<{ step: TaskStep }>(`/api/todos/${id}/steps/${stepId}`, { method: 'PATCH', body }),
    removeStep: (id: string, stepId: string) =>
      request<{ deleted: true }>(`/api/todos/${id}/steps/${stepId}`, { method: 'DELETE' }),

    lists: (params: { archived?: '1' } = {}) =>
      request<{ lists: TaskListEntry[] }>(`/api/todos/lists${toQuery(params)}`),
    createList: (body: { name: string, icon?: string | null, color?: string | null }) =>
      request<{ list: TaskListEntry }>('/api/todos/lists', { method: 'POST', body }),
    updateList: (id: string, body: { name?: string, icon?: string | null, color?: string | null, position?: number, archived?: boolean, parentId?: string | null }) =>
      request<{ list: TaskListEntry }>(`/api/todos/lists/${id}`, { method: 'PATCH', body }),
    removeList: (id: string) => request<{ deleted: true }>(`/api/todos/lists/${id}`, { method: 'DELETE' }),

    tags: () => request<{ tags: TaskTag[] }>('/api/todos/tags'),
    createTag: (body: { name: string, color?: string | null }) =>
      request<{ tag: TaskTag }>('/api/todos/tags', { method: 'POST', body }),
    updateTag: (id: string, body: { name?: string, color?: string | null }) =>
      request<{ tag: TaskTag }>(`/api/todos/tags/${id}`, { method: 'PATCH', body }),
    removeTag: (id: string) => request<{ deleted: true }>(`/api/todos/tags/${id}`, { method: 'DELETE' }),

    /**
     * Import tasks from a CSV the reader picked.
     *
     * The file is the document; `conflict` is the one rule it cannot answer for itself — keep what is here,
     * let the file win, or file a second copy. A row costs several D1 statements, so one request writes
     * only a slice of the file: this walks the slices until the route says the file is done, adding the
     * counters up and reporting how far it has read. Rows the parser refused come back in `errors` while
     * the rest still land, so the screen can honestly print both numbers.
     *
     * A failed slice stops the walk. Its message names the offset to resume from, because starting the
     * file again would re-read what already landed.
     */
    importCsv: async (
      file: File,
      conflict: 'skip' | 'newer' | 'duplicate' = 'skip',
      onProgress?: (processed: number, total: number) => void,
    ): Promise<TodoCsvImportResult> => {
      const totals: TodoCsvImportResult = {
        created: 0,
        updated: 0,
        skipped: 0,
        invalid: 0,
        missingLists: 0,
        total: 0,
        errors: [],
      }
      let offset = 0
      for (;;) {
        const form = new FormData()
        form.append('file', file)
        form.append('conflict', conflict)
        form.append('offset', String(offset))
        form.append('limit', String(TODO_CSV_IMPORT_SLICE))
        let slice: TodoCsvImportSlice
        try {
          slice = await request<TodoCsvImportSlice>('/api/todos/import', { method: 'POST', formData: form })
        } catch (cause) {
          const reason = cause instanceof Error ? cause.message : String(cause)
          throw new Error(`${reason} (stopped at offset ${offset}; resume from there)`)
        }
        totals.created += slice.created
        totals.updated += slice.updated
        totals.skipped += slice.skipped
        // The route answers these two for the file rather than for the slice, so they are assigned.
        totals.invalid = slice.invalid
        totals.total = slice.total
        totals.missingLists += slice.missingLists
        totals.errors.push(...slice.errors)
        if (slice.nextOffset === null) {
          onProgress?.(slice.total, slice.total)
          return totals
        }
        onProgress?.(slice.nextOffset, slice.total)
        offset = slice.nextOffset
      }
    },

    /**
     * The document walks the route in slices.
     *
     * A full export costs several D1 statements per task, more than one Worker invocation may run, so
     * the same `offset`/`limit` loop the CSV import uses applies here: every answer names the next
     * slice and carries the `resolved` map of source ids to created task ids, which the next slice
     * echoes back in the document so a child can link the parent an earlier slice wrote. Each slice
     * spends its own idempotency key, derived from the picker's key and the offset, so a retry of one
     * slice replays instead of importing it twice.
     */
    importJson: async (
      file: File,
      conflict: 'skip' | 'duplicate',
      idempotencyKey: string,
      onProgress?: (processed: number, total: number) => void,
    ): Promise<TodoJsonImportResult> => {
      const parsed = JSON.parse(await file.text()) as unknown
      const plain = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      const totals: TodoJsonImportResult = { total: 0, created: 0, skipped: 0, failed: 0, partial: false, imported: [], errors: [], warnings: [] }
      let resolved: Record<string, string | null> = {}
      let offset = 0
      for (;;) {
        const body = plain && Object.keys(resolved).length
          ? { ...(parsed as Record<string, unknown>), resolved }
          : parsed
        let slice: TodoJsonImportSlice
        try {
          slice = await request<TodoJsonImportSlice>(
            `/api/todos/import-json?conflict=${conflict}&offset=${offset}&limit=${TODO_JSON_IMPORT_SLICE}`,
            {
              method: 'POST',
              body,
              idempotencyKey: offset === 0 ? idempotencyKey : `${idempotencyKey}:${offset}`,
            },
          )
        } catch (cause) {
          const reason = cause instanceof Error ? cause.message : String(cause)
          throw new Error(`${reason} (stopped at offset ${offset}; resume from there)`)
        }
        // `total` and `partial` describe the document as answered so far; the rest adds up over slices.
        totals.total = slice.total
        totals.created += slice.created
        totals.skipped += slice.skipped
        totals.failed += slice.failed
        totals.partial = totals.partial || slice.partial
        totals.imported.push(...slice.imported)
        totals.errors.push(...slice.errors)
        totals.warnings.push(...slice.warnings)
        resolved = slice.resolved
        if (slice.nextOffset === null) {
          onProgress?.(slice.total, slice.total)
          return totals
        }
        onProgress?.(slice.nextOffset, slice.total)
        offset = slice.nextOffset
      }
    },

    /**
     * The calendar subscriptions this account published.
     *
     * `create` mints a new address every time — a feed is never replaced, and revoking one never frees
     * its slug. The passcode is an optional plaintext on the way in only; the answer carries the
     * `hasPassword` marker, and a protected feed's subscriber appends `?key=` to the copied address.
     */
    /**
     * The address this account may post mail to, and the three verbs that own it.
     *
     * One address per account, so `create` both issues the first one and rotates an existing one: the
     * old token stops resolving the moment the new row lands. The address is read back rather than
     * hashed because the owner's settings screen has to show it again — the token is the capability.
     */
    mailToken: {
      get: () => request<{ address: string | null, createdAt: number | null }>('/api/todos/mail-token'),
      create: () => request<{ address: string, createdAt: number }>('/api/todos/mail-token', { method: 'POST' }),
      remove: () => request<{ revoked: true }>('/api/todos/mail-token', { method: 'DELETE' }),
    },
    feed: {
      list: () => request<{ feeds: TodoFeedInfo[] }>('/api/todos/feed'),
      create: (body: { password?: string | null, expiresIn?: number | null } = {}) =>
        request<{ feed: TodoFeedInfo }>('/api/todos/feed', { method: 'POST', body }),
      remove: (slug: string) =>
        request<{ ok: true }>(`/api/todos/feed/${slug}`, { method: 'DELETE' }),
    },
  },
}
