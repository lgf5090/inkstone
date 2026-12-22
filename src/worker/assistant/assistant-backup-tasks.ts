
import { TASK_PRIORITIES, TASK_STATUSES, type AssistantImportSummary } from '@shared/assistant'
import { parseScheduleSpec } from '@shared/assistant-schedule'
import { taskColorOrNull, taskIconOrNull, COUNTER_KINDS, TIME_ENTRY_SOURCES } from '@shared/todos/model'
import { isTaskOpen } from '@shared/todos/status'
import { AUTOMATION_KINDS } from '@shared/assistant'
import { AssistantStore } from './store'

import type { AssistantImportSummary } from '@shared/assistant'
import { counterAmount, counterGoal, dateValue, dayValue, fileReminders, idValue, notificationLinkValue, numberOrNull, numberValue, oneOf, rows, storedRepeatRule, targetIdValue, textValue } from './assistant-backup-support'

/** Import task lists, tasks, tags, attachments, time entries and habit counters. */
export async function importTodoBackup(
  store: AssistantStore,
  data: Record<string, unknown>,
  summary: AssistantImportSummary,
  skipped: string[],
  knownProjects: Set<string>,
): Promise<void> {
  // Lists travel before the tasks that point at them, so a restored task can keep its list. A list
  // already in the account wins: it is the reader's own object, and the file's copy has no newer claim.
  const listRows: Record<string, unknown>[] = []
  const knownLists = new Set<string>()
  // The nesting is resolved in a second pass on purpose: a file may carry a child list before its parent,
  // and a parent looked up while walking would be dropped for a reason as accidental as array order.
  for (const list of rows(data.task_lists)) {
    const id = idValue(list.id)
    if (id) knownLists.add(id)
  }
  for (const list of rows(data.task_lists)) {
    const id = idValue(list.id)
    if (!id) continue
    // `parent_id` is kept only when it names a list this file actually contains, and a list that names
    // itself is dropped to the top level: that pair is a cycle no screen can draw. Without the check a
    // restored account would hold a child whose parent is nobody, and the list it belongs to would be
    // missing from every screen that reads the nesting.
    const parentId = idValue(list.parent_id)
    listRows.push({
      id,
      name: textValue(list.name, 60) || 'List',
      icon: typeof list.icon === 'string' ? list.icon.slice(0, 40) : null,
      color: typeof list.color === 'string' && /^#[0-9a-f]{6}$/i.test(list.color) ? list.color : null,
      position: numberValue(list.position),
      // The stamp and the parent are the two facts a restored account cannot rediscover: an archived
      // collection that came back un-archived puts every finished day back on the working page, and a
      // child that lost its parent stops being the section it was inside.
      archived_at: numberOrNull(list.archived_at),
      parent_id: parentId !== null && parentId !== id && knownLists.has(parentId) ? parentId : null,
      created_at: numberValue(list.created_at, Date.now()),
      updated_at: numberValue(list.updated_at, Date.now()),
    })
  }
  await store.importRows('todos_lists', listRows)

  const taskEntries = rows(data.tasks)
  const localTaskAt = await store.storedUpdatedAts(
    'todos_tasks',
    taskEntries.map((entry) => idValue(entry.id)).filter((id): id is string => id !== null),
  )
  const taskInserts: Record<string, unknown>[] = []
  const taskUpdates: { id: string, row: Record<string, unknown> }[] = []
  for (const task of taskEntries) {
    const id = idValue(task.id)
    if (!id) continue
    const projectId = idValue(task.project_id)
    const listId = idValue(task.list_id)
    const repeat = storedRepeatRule(task.repeat_rule)
    const status = oneOf(task.status, TASK_STATUSES, 'todo')
    const row = {
      id,
      title: textValue(task.title, 300) || 'Untitled task',
      description: textValue(task.description, 10_000),
      // The shared enums, not a copy: a reader who abandoned a task and restored it as `todo` got work
      // back they had already let go of, and the second half of that story is a rate on the statistics
      // page that no longer describes the plate.
      status,
      priority: oneOf(task.priority, TASK_PRIORITIES, 'medium'),
      due_at: numberOrNull(task.due_at),
      start_at: numberOrNull(task.start_at),
      project_id: projectId && knownProjects.has(projectId) ? projectId : null,
      // A list the file did not carry leaves the task in the inbox rather than pointing at nothing.
      list_id: listId && knownLists.has(listId) ? listId : null,
      // The task's own face, through the same guards that wrote it: a file that names a 400-character
      // icon or a colour outside the palette gets null, which is "wear the list's", not the junk.
      icon: taskIconOrNull(task.icon),
      color: taskColorOrNull(task.color),
      starred: task.starred === true || task.starred === 1 ? 1 : 0,
      repeat_rule: repeat ? JSON.stringify(repeat) : null,
      // The pending instants, both shapes of them folded into one list. They are not a column of the
      // task row — `todos_reminders` owns them, and `importRows` turns this field into those rows — and
      // a fired reminder never comes back as a pending one, because a restore is not a delivery.
      reminders: fileReminders(task),
      note_id: idValue(task.note_id),
      conversation_id: idValue(task.conversation_id),
      created_at: numberValue(task.created_at, Date.now()),
      updated_at: numberValue(task.updated_at, Date.now()),
      completed_at: numberOrNull(task.completed_at),
      // The two day columns are what the statistics' buckets and the streak read, so a restore that
      // forgot them left every restored task with no day at all until a boot backfilled it — and the
      // fingerprint note means a boot after a restore does not come back through that repair.
      // `completed_on` is carried only for a row that ended: naming a finish day for a task still owed
      // would let a file invent a day the reader never closed.
      created_on: dayValue(task.created_on),
      completed_on: isTaskOpen(status) ? null : dayValue(task.completed_on),
      // The planned length travels with the row it belongs to: a restored task that forgot its
      // estimate lost the half of the worklog that compares hours spent against hours intended.
      // Nullable, so a file written before the column exists simply does not name it.
      time_estimate_ms: numberOrNull(task.time_estimate_ms),
      // The shelf travels, unlike the trash: work the reader put away is still theirs, and a restore
      // that lost the stamp would refill today's board with the days they have already closed.
      archived_at: numberOrNull(task.archived_at),
      // The manual order, which nothing else in the row can rebuild: the reader set it by dragging, and
      // a restore that dropped it handed the account back sorted by whatever the query read first.
      // Nullable, so a file written before the column travelled lands an unplaced row rather than none.
      position: numberOrNull(task.position),
    }
    // A task the reader has checked off or edited here since the file was written stays theirs.
    const localAt = localTaskAt.get(id) ?? null
    if (localAt !== null && localAt >= row.updated_at) {
      skipped.push(`task ${id} was newer here`)
      continue
    }
    if (localAt !== null) taskUpdates.push({ id, row })
    else taskInserts.push(row)
  }
  await store.importRows('todos_tasks', taskInserts, (landed) => { summary.tasks += landed })
  await store.importUpdates('todos_tasks', taskUpdates, (landed) => { summary.tasks += landed })

  // Tags are this app's own objects, like a notebook tag: the file's list is restored first, then a
  // link is kept only when both ends exist here. A link to a tag the reader deleted is not restored.
  const tagRows: Record<string, unknown>[] = []
  for (const tag of rows(data.task_tags)) {
    const id = idValue(tag.id)
    if (!id) continue
    tagRows.push({
      id,
      name: textValue(tag.name, 40) || 'Tag',
      color: typeof tag.color === 'string' && /^#[0-9a-f]{6}$/i.test(tag.color) ? tag.color : null,
      created_at: numberValue(tag.created_at, Date.now()),
      updated_at: numberValue(tag.updated_at, Date.now()),
    })
  }
  await store.importRows('todos_tags', tagRows)
  const liveTags = new Set((await store.listTaskTags()).map((tag) => tag.id))
  const linkEntries = rows(data.task_tag_links)
  const heldTasks = await store.hasRows('todos_tasks', linkEntries.map((entry) => idValue(entry.task_id)).filter((id): id is string => id !== null))
  const taskLinkRows: Record<string, unknown>[] = []
  for (const link of linkEntries) {
    const taskId = idValue(link.task_id)
    const tagId = idValue(link.tag_id)
    if (!taskId || !tagId || !heldTasks.has(taskId) || !liveTags.has(tagId)) continue
    taskLinkRows.push({ task_id: taskId, tag_id: tagId, created_at: Date.now() })
  }
  await store.importRows('todos_tag_links', taskLinkRows)

  const stepEntries = rows(data.task_steps)
  const stepTaskIds = stepEntries.map((entry) => idValue(entry.task_id)).filter((id): id is string => id !== null)
  const tasksWithSteps = await store.hasRows('todos_tasks', stepTaskIds)
  const stepRows: Record<string, unknown>[] = []
  for (const step of stepEntries) {
    const id = idValue(step.id)
    const taskId = idValue(step.task_id)
    if (!id || !taskId || !tasksWithSteps.has(taskId)) continue
    stepRows.push({
      id,
      task_id: taskId,
      text: textValue(step.text, 200),
      done: step.done === true || step.done === 1 ? 1 : 0,
      position: numberValue(step.position),
      created_at: numberValue(step.created_at, Date.now()),
    })
  }
  await store.importRows('todos_steps', stepRows)

  // Which file each task shows. The file's own row lives in the attachment hub and travels in no backup,
  // so a link whose task is not here is dropped rather than left pointing at nothing, and one whose file
  // the device no longer holds resolves to nothing on read — the join that lists a task's files already
  // insists the file belongs to this account, so restoring the link can neither leak nor lie.
  const attachmentEntries = rows(data.task_attachments)
  const attachmentTaskIds = attachmentEntries
    .map((entry) => idValue(entry.task_id))
    .filter((id): id is string => id !== null)
  const tasksWithFiles = await store.hasRows('todos_tasks', attachmentTaskIds)
  const attachmentRows: Record<string, unknown>[] = []
  for (const link of attachmentEntries) {
    const taskId = idValue(link.task_id)
    // An attachment id is one of this app's own ids, so it goes through the same gate as every other
    // key the file names; anything shaped differently cannot be a file of this account.
    const attachmentId = idValue(link.attachment_id)
    if (!taskId || !attachmentId || !tasksWithFiles.has(taskId)) continue
    attachmentRows.push({
      task_id: taskId,
      attachment_id: attachmentId,
      created_at: numberValue(link.created_at, Date.now()),
    })
  }
  await store.importRows('todos_attachments', attachmentRows)

  // The time ledger lands after the tasks it belongs to, and an interval whose task is not here goes
  // with it: the file carries hours spent, and hours no task owns are a fact nothing will ever read
  // again. A row whose `end_at` is missing is skipped for the export's own reason (D13): the running
  // timer is one device's state, and no file gets to resurrect it on another. `day` is the day the
  // server fixed at write time — the restore keeps it rather than recomputing, because the whole
  // point of the column is that the account's calendar, not this machine's clock, decided it.
  const timeEntryEntries = rows(data.task_time_entries)
  const timeEntryTaskIds = timeEntryEntries
    .map((entry) => idValue(entry.task_id))
    .filter((id): id is string => id !== null)
  const tasksWithLedger = await store.hasRows('todos_tasks', timeEntryTaskIds)
  const timeEntryRows: Record<string, unknown>[] = []
  for (const entry of timeEntryEntries) {
    const id = idValue(entry.id)
    const taskId = idValue(entry.task_id)
    const day = dateValue(entry.day)
    const endAt = numberOrNull(entry.end_at)
    if (!id || !taskId || !tasksWithLedger.has(taskId) || day === null || endAt === null) continue
    timeEntryRows.push({
      id,
      task_id: taskId,
      start_at: numberValue(entry.start_at),
      end_at: endAt,
      day,
      source: oneOf(entry.source, TIME_ENTRY_SOURCES, 'timer'),
      created_at: numberValue(entry.created_at, Date.now()),
      updated_at: numberValue(entry.updated_at, Date.now()),
    })
  }
  await store.importRows('todos_time_entries', timeEntryRows)

  // A habit is nothing's child, so its own id is all the file has to get right. Two things it does not
  // bring back: a run in progress, which the export deliberately does not carry, and a kind this app has
  // no screen for — an unknown word reads as the counting habit rather than as a timer the restore
  // invented beside it.
  const counterRows: Record<string, unknown>[] = []
  for (const entry of rows(data.counters)) {
    const id = idValue(entry.id)
    if (!id) continue
    counterRows.push({
      id,
      title: textValue(entry.title, 60) || 'Habit',
      kind: oneOf(entry.kind, COUNTER_KINDS, 'clicks'),
      icon: taskIconOrNull(entry.icon),
      color: taskColorOrNull(entry.color),
      goal: counterGoal(entry.goal),
      created_at: numberValue(entry.created_at, Date.now()),
      updated_at: numberValue(entry.updated_at, Date.now()),
    })
  }
  await store.importRows('todos_counters', counterRows)

  // The days follow their habit, and a day whose habit the file does not carry is a record of a habit
  // nobody can name — the rule the ledger applies to a task that is not in the file, at the same cost:
  // an orphan row no screen reaches is a leak that outlives the restore. A day of nothing is dropped for
  // the other half of the same reason: the writer removes a zero rather than storing it, and a restore
  // that kept one would be a second spelling of "this day held nothing".
  const tickEntries = rows(data.counter_ticks)
  const knownCounters = await store.hasRows(
    'todos_counters',
    tickEntries.map((entry) => idValue(entry.counter_id)).filter((id): id is string => id !== null),
  )
  const tickRows: Record<string, unknown>[] = []
  for (const entry of tickEntries) {
    const counterId = idValue(entry.counter_id)
    // `dayValue` rather than `dateValue`: a habit's day is the whole key of its row and the screen matches
    // it as a string, so a file's `2026` is a day no window ever lands on.
    const day = dayValue(entry.day)
    if (!counterId || day === null || !knownCounters.has(counterId)) continue
    const amount = counterAmount(entry.amount)
    if (amount <= 0) continue
    tickRows.push({ counter_id: counterId, day, amount })
  }
  await store.importRows('todos_counter_ticks', tickRows)
}

/** Import reminder notifications and paused automation schedules. */
export async function importNotificationAutomationBackup(
  store: AssistantStore,
  data: Record<string, unknown>,
  summary: AssistantImportSummary,
  skipped: string[],
): Promise<void> {
  skipped.push('calendar feed links and the mail inbox address are not part of a backup — regenerate them in Settings')
  skipped.push('the task history the cumulative flow replays is not part of a backup — the flow starts again from this restore')

  const notificationEntries = rows(data.notifications)
  const heldNotifications = await store.hasRows(
    'chat_notifications',
    notificationEntries.map((entry) => idValue(entry.id)).filter((id): id is string => id !== null),
  )
  const notificationRows: Record<string, unknown>[] = []
  for (const notification of notificationEntries) {
    const id = idValue(notification.id)
    if (!id) continue
    if (heldNotifications.has(id)) continue
    notificationRows.push({
      id,
      title: textValue(notification.title, 200) || 'Reminder',
      body: textValue(notification.body, 8000),
      automation_id: idValue(notification.automation_id),
      // The pointer travels with the notice, and it is named here rather than left to what the row does
      // not say: `importRows` writes the columns the row names and nothing else, so an import that omits
      // this one restores a reminder whose press opens a list instead of the task it was about — the
      // quiet half of the loss, because the row itself still lands.
      link: notificationLinkValue(notification.link),
      subscription_id: idValue(notification.subscription_id),
      read_at: numberOrNull(notification.read_at),
      created_at: numberValue(notification.created_at, Date.now()),
    })
  }
  await store.importRows('chat_notifications', notificationRows, (landed) => { summary.notifications += landed })
  let paused = 0
  const automationRows: Record<string, unknown>[] = []
  for (const automation of rows(data.automations)) {
    const id = idValue(automation.id)
    // A stored schedule is JSON text; a hand-written backup may carry the object.
    const schedule = parseScheduleSpec(
      typeof automation.schedule === 'string'
        ? (() => {
            try {
              return JSON.parse(automation.schedule)
            } catch {
              return null
            }
          })()
        : automation.schedule,
    )
    if (!id || !schedule) continue
    const existing = await store.getAutomation(id)
    if (existing) {
      // The one change a backup may make to a schedule the reader already has is the safe one: pause it.
      if (automation.enabled === false && existing.enabled) {
        await store.updateAutomation(id, { enabled: false, status: 'paused', nextRun: null })
        paused++
      }
      continue
    }
    const automationRow = {
      id,
      name: textValue(automation.name, 200) || 'Imported schedule',
      kind: oneOf(automation.kind, AUTOMATION_KINDS, 'reminder'),
      message: textValue(automation.message, 4000),
      schedule: JSON.stringify(schedule),
      enabled: 0,
      status: 'paused',
      next_run: null,
      last_run: numberOrNull(automation.last_run),
      last_result: typeof automation.last_result === 'string' ? automation.last_result.slice(0, 2000) : null,
      last_error: typeof automation.last_error === 'string' ? automation.last_error.slice(0, 1000) : null,
      run_count: numberValue(automation.run_count),
      // The two targets ride along. A schedule that writes a page and comes back without its target would
      // answer the prompt every time it fires and file the answer nowhere, which is the one failure this
      // row can cause silently — `EXPORT_COLUMNS` has to list the columns for the same reason, or
      // `INSERT OR IGNORE` drops the whole row on the way back in. A target belonging to another account is
      // not resolved here: the row lands paused, and the sweep names the missing page or folder before it
      // spends anything, so the reader sees why rather than watching a schedule that writes nothing.
      target_folder_id: targetIdValue(automation.target_folder_id),
      target_note_id: targetIdValue(automation.target_note_id),
      created_at: numberValue(automation.created_at, Date.now()),
      updated_at: Date.now(),
    }
    automationRows.push(automationRow)
  }
  await store.importRows('chat_automations', automationRows, (landed) => { summary.automations += landed })
  if (summary.automations) skipped.push(`${summary.automations} imported paused`)
  if (paused) skipped.push(`${paused} existing paused by the backup`)
}
