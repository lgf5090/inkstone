/** tracking tool definitions. */
import { MAX_COUNTER_DAY_AMOUNT, MAX_SINGLE_TIME_ENTRY_MS, MAX_TIME_ESTIMATE_MS } from '@shared/todos/model'
import { DEFAULT_PLAN_TODAY_SUGGESTIONS, MAX_PLAN_TODAY_CANDIDATES, MAX_PLAN_TODAY_SUGGESTIONS, planSuggestions } from '@shared/todos/plan-suggestions'
import { isTaskDone } from '@shared/todos/status'
import { addCounterTick, loadCounterReadings } from '../todos/counters'
import { localDate } from '@shared/assistant-time'
import { addDays, isStatsDay, loadTodoStats } from '../todos/stats'
import { ToolError, type ToolDefinition } from './tool-contract'
import { localDateField, tool } from './tool-kit'
import { dueMillis, findHabit, presentTask, resolveTaskOrThrow } from './task-tools-support'
export const TASK_TRACKING_TOOLS: ToolDefinition[] = [
  tool({
      name: 'plan_today',
      permission: 'write',
      maxCallsPerTurn: 2,
      description: 'Propose which open tasks belong in today, and why. This is a draft: it writes nothing. The result carries suggestions with a reason code — overdue, starred_due (starred and due within the coming week) or unscheduled (no plan and not due today) — and the reader accepts them in the Today screen, which calls the plan endpoint one row at a time. Do not plan, update or complete anything yourself.',
      fields: {
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: MAX_PLAN_TODAY_SUGGESTIONS,
          description: `How many suggestions to return. Defaults to ${DEFAULT_PLAN_TODAY_SUGGESTIONS}.`,
          optional: true,
        },
      },
      async run(args, ctx) {
        const now = Date.now()
        const today = localDate(now, ctx.timezone)
        // One page, read in the order the list itself is read, and one rule — the same one the Today
        // screen runs, in `shared/todos/plan-suggestions`. The tool used to carry its own copy of the
        // three passes, with a comment promising the two agreed and nothing making them.
        const pool = await ctx.store.listTasks({
          status: 'open',
          view: 'open',
          limit: MAX_PLAN_TODAY_CANDIDATES,
        })
        const asked = typeof args.limit === 'number' ? args.limit : DEFAULT_PLAN_TODAY_SUGGESTIONS
        return {
          draft: true,
          today,
          suggestions: planSuggestions(pool, { today, dayEnd: ctx.dayEnd, now, limit: asked }),
          note: 'Nothing was saved. The reason is a code: overdue, starred_due or unscheduled. The reader accepts these in the Today screen; do not call update_task or complete_task for them.',
        }
      },
    }),
  tool({
      name: 'task_stats',
      permission: 'read',
      maxCallsPerTurn: 2,
      description: 'Read the reader\'s to-do statistics for a date range: completed, created, completion rate, abandoned rate (tasks given up, counted separately from the completion rate rather than inside it), on-time rate, current and longest streak, overdue, and the per-list split. Call this first when writing a weekly review, then base the review on these numbers rather than recounting the list. Defaults to the last seven days ending today in the reader\'s zone.',
      fields: {
        from: {
          type: 'string',
          description: 'First day to count, YYYY-MM-DD in the reader\'s zone. Defaults to six days before the end of the range.',
          maxLength: 10,
          optional: true,
        },
        to: {
          type: 'string',
          description: 'Last day to count, inclusive, YYYY-MM-DD in the reader\'s zone. Defaults to today.',
          maxLength: 10,
          optional: true,
        },
      },
      async run(args, ctx) {
        const now = Date.now()
        const today = localDate(now, ctx.timezone)
        const to = typeof args.to === 'string' && args.to ? args.to : today
        const from = typeof args.from === 'string' && args.from ? args.from : addDays(to, -6)
        if (!isStatsDay(from) || !isStatsDay(to)) {
          throw new ToolError('"from" and "to" must be calendar days like 2026-01-31.')
        }
        if (from > to) throw new ToolError('"from" must not be after "to".')
        // The numbers are the statistics screen's own: the same range reader, the same arithmetic. A
        // second formula here would let the review and the screen disagree about the same week.
        const stats = await loadTodoStats(ctx.env.DB, ctx.store.userId, {
          from,
          to,
          bucket: 'day',
          timezone: ctx.timezone,
          now,
        })
        const { summary } = stats
        return {
          range: stats.range,
          summary: {
            completed: summary.completed,
            created: summary.created,
            open: summary.open,
            completionRate: summary.completionRate,
            abandoned: summary.abandoned,
            abandonedRate: summary.abandonedRate,
            onTime: summary.onTime,
            onTimeDue: summary.onTimeDue,
            onTimeRate: summary.onTimeRate,
            currentStreak: summary.currentStreak,
            longestStreak: summary.longestStreak,
            overdue: summary.overdue,
            medianLeadTimeMs: summary.medianLeadTimeMs,
          },
          by_list: stats.distributions.byList,
          note: 'These are the Statistics screen\'s own numbers; base the review on them rather than recounting the list. The range is the reader\'s calendar, so say which days it covers.',
        }
      },
    }),
  tool({
      name: 'set_task_face',
      permission: 'write',
      maxCallsPerTurn: 5,
      description: 'Give a task its own icon and colour, or clear them so it wears its list\'s. The icon is one emoji or an icon name; the colour is one of the palette. An unusable value is answered as null with the reason rather than written.',
      fields: {
        task: { type: 'string', description: 'Task id, or a title that matches exactly one task.', minLength: 1, maxLength: 300 },
        icon: { type: 'string', description: 'One emoji or an icon name; null clears it.', maxLength: 40, optional: true, nullable: true },
        color: { type: 'string', description: 'A colour from the palette; null clears it.', maxLength: 40, optional: true, nullable: true },
      },
      async run(args, ctx) {
        if (args.icon === undefined && args.color === undefined) {
          throw new ToolError('Name an icon, a colour, or both.')
        }
        const task = await resolveTaskOrThrow(args.task, ctx)
        const updated = await ctx.store.updateTask(task.id, {
          ...(args.icon !== undefined ? { icon: args.icon as string | null } : {}),
          ...(args.color !== undefined ? { color: args.color as string | null } : {}),
        })
        if (!updated) throw new ToolError('This task no longer exists.')
        // The row could not carry what was asked of it: say which half was lost rather than promising a
        // face the reader will not see.
        if (updated.droppedFace?.length) {
          // The fields the row could not carry, in the shape the guards named them, so the answer says
          // what to send instead rather than a sentence a caller has to parse.
          return { task: presentTask(updated), dropped: updated.droppedFace }
        }
        return { task: presentTask(updated) }
      },
    }),
  tool({
      name: 'set_time_estimate',
      permission: 'write',
      maxCallsPerTurn: 5,
      description: 'Say how long a task is expected to take, in milliseconds, or clear the estimate with null. "No estimate" and "an estimate of none" are different answers, so null is a real value.',
      fields: {
        task: { type: 'string', description: 'Task id, or a title that matches exactly one task.', minLength: 1, maxLength: 300 },
        ms: {
          type: 'integer',
          minimum: 0,
          maximum: MAX_TIME_ESTIMATE_MS,
          description: `Whole milliseconds between 0 and ${MAX_TIME_ESTIMATE_MS} (about 10 days); null clears it.`,
          optional: true,
          nullable: true,
        },
      },
      async run(args, ctx) {
        if (args.ms === undefined) throw new ToolError('Name an estimate in milliseconds, or null to clear it.')
        const task = await resolveTaskOrThrow(args.task, ctx)
        const updated = await ctx.store.updateTask(task.id, {
          timeEstimateMs: args.ms === null ? null : Number(args.ms),
        })
        if (!updated) throw new ToolError('This task no longer exists.')
        return { task: presentTask(updated), time_estimate_ms: updated.timeEstimateMs }
      },
    }),
  tool({
      name: 'archive_task',
      permission: 'write',
      maxCallsPerTurn: 5,
      description: 'Put a task on the shelf, or take it back down with false. Archiving is not deleting: the row, its hours and its place in the statistics stay, and it simply leaves every list the reader browses.',
      fields: {
        task: { type: 'string', description: 'Task id, or a title that matches exactly one task.', minLength: 1, maxLength: 300 },
        archived: { type: 'boolean', description: 'True shelves it, false brings it back.', optional: true },
      },
      async run(args, ctx) {
        const task = await resolveTaskOrThrow(args.task, ctx)
        const shelf = args.archived === undefined ? true : args.archived === true
        const updated = await ctx.store.updateTask(task.id, {
          archivedAt: shelf ? Date.now() : null,
        })
        if (!updated) throw new ToolError('This task no longer exists.')
        return { task: presentTask(updated), archived: updated.archivedAt !== null }
      },
    }),
  tool({
      name: 'start_task_timer',
      permission: 'write',
      maxCallsPerTurn: 5,
      description: 'Start the account\'s one running interval on this task. The task also moves to in_progress, because "am I working on this" has to have one answer. Starting another task\'s timer closes this one first.',
      fields: {
        task: { type: 'string', description: 'Task id, or a title that matches exactly one task.', minLength: 1, maxLength: 300 },
      },
      async run(args, ctx) {
        const task = await resolveTaskOrThrow(args.task, ctx)
        if (!isTaskDone(task.status) && task.status !== 'in_progress') {
          const moved = await ctx.store.updateTask(task.id, { status: 'in_progress' })
          if (!moved) throw new ToolError('This task no longer exists.')
        }
        const entry = await ctx.store.openTimeEntry(task.id, Date.now())
        if (!entry) throw new ToolError('This task no longer exists.')
        return { entry, running: true }
      },
    }),
  tool({
      name: 'stop_task_timer',
      permission: 'write',
      maxCallsPerTurn: 5,
      description: 'Stop this task\'s running interval. The row keeps whatever status it had: putting a task down is not finishing it.',
      fields: {
        task: { type: 'string', description: 'Task id, or a title that matches exactly one task.', minLength: 1, maxLength: 300 },
      },
      async run(args, ctx) {
        const task = await resolveTaskOrThrow(args.task, ctx)
        const entries = await ctx.store.closeTimeEntry(task.id, Date.now())
        if (!entries) throw new ToolError('No timer is running for this task.')
        const ms = entries.reduce((total, entry) => total + ((entry.endAt ?? 0) - entry.startAt), 0)
        return { entries, stopped: true, minutes: Math.round(ms / 60_000) }
      },
    }),
  tool({
      name: 'log_task_time',
      permission: 'write',
      maxCallsPerTurn: 5,
      description: 'Record a span of work that was never timed, in the reader\'s own clock. The span is refused past four hours rather than trimmed, and the account\'s own day ceiling still applies.',
      fields: {
        task: { type: 'string', description: 'Task id, or a title that matches exactly one task.', minLength: 1, maxLength: 300 },
        start: localDateField('When the work began.'),
        end: localDateField('When it finished.'),
      },
      async run(args, ctx) {
        const startAt = dueMillis(args.start, ctx)
        const endAt = dueMillis(args.end, ctx)
        if (startAt == null || endAt == null) throw new ToolError('Name both ends of the span.')
        if (endAt <= startAt) throw new ToolError('The span ends before it begins.')
        if (endAt - startAt > MAX_SINGLE_TIME_ENTRY_MS) {
          throw new ToolError(`One span cannot be longer than ${MAX_SINGLE_TIME_ENTRY_MS / 3_600_000} hours — log it in shorter pieces.`)
        }
        const task = await resolveTaskOrThrow(args.task, ctx)
        const entries = await ctx.store.addManualTime(task.id, startAt, endAt)
        if (!entries) throw new ToolError('This task no longer exists.')
        const ms = entries.reduce((total, entry) => total + ((entry.endAt ?? 0) - entry.startAt), 0)
        return { entries, minutes: Math.round(ms / 60_000) }
      },
    }),
  tool({
      name: 'list_habits',
      permission: 'read',
      maxCallsPerTurn: 2,
      description: 'List the reader\'s habits with their target, their kind and how much of today is already done.',
      fields: {},
      async run(_args, ctx) {
        const today = localDate(Date.now(), ctx.timezone)
        const readings = await loadCounterReadings(ctx.env.DB, ctx.store.userId, today)
        return {
          today,
          habits: readings.map((reading) => ({
            id: reading.counter.id,
            title: reading.counter.title,
            kind: reading.counter.kind,
            goal: reading.counter.goal,
            // The day's own amount, read off the window the screen reads rather than counted again here.
            today: reading.days.find((day) => day.day === today)?.amount ?? 0,
          })),
        }
      },
    }),
  tool({
      name: 'tick_habit',
      permission: 'write',
      maxCallsPerTurn: 5,
      description: 'Record one press of a habit, adding to or taking back from today\'s amount. A habit that counts seconds is not a stopwatch: use the timer tools on a task for that.',
      fields: {
        habit: { type: 'string', description: 'Habit id, or a title that matches exactly one habit.', minLength: 1, maxLength: 60 },
        delta: {
          type: 'integer',
          minimum: -MAX_COUNTER_DAY_AMOUNT,
          maximum: MAX_COUNTER_DAY_AMOUNT,
          description: 'How much to add (or take back with a negative number). Zero changes nothing.',
        },
      },
      async run(args, ctx) {
        if (!Number.isInteger(args.delta) || args.delta === 0) {
          throw new ToolError('A tick is a whole number of the habit\'s own unit, and zero changes nothing.')
        }
        const today = localDate(Date.now(), ctx.timezone)
        const counter = await findHabit(ctx, String(args.habit))
        const amount = await addCounterTick(ctx.env.DB, ctx.store.userId, counter.id, today, args.delta as number)
        return { habit: counter.title, day: today, amount }
      },
    })
]
