/** list tool definitions. */
import { MAX_BATCH_TASKS, MAX_LIST_NAME_CHARS, MAX_STEPS_PER_TASK, MAX_STEP_TEXT_CHARS, MAX_TAG_NAME_CHARS } from '@shared/todos/model'
import { organizerColorOrNull } from '@shared/organizer-colors'
import { isTaskDone } from '@shared/todos/status'
import { ToolError, type ToolDefinition } from './tool-contract'
import { localDateField, quoted, tool } from './tool-kit'
import { dueMillis, resolveListId, resolveStepOrThrow, resolveTagOrThrow, resolveTaskOrThrow } from './task-tools-support'
export const TASK_LIST_TOOLS: ToolDefinition[] = [
  tool({
      name: 'rename_task_tag',
      permission: 'write',
      maxCallsPerTurn: 3,
      description: 'Rename a tag the reader uses on tasks. Every task carrying it shows the new name.',
      fields: {
        tag: { type: 'string', description: 'Tag name or id.', minLength: 1, maxLength: MAX_TAG_NAME_CHARS },
        name: { type: 'string', description: 'The new tag name.', minLength: 1, maxLength: MAX_TAG_NAME_CHARS },
      },
      async run(args, ctx) {
        const tag = await resolveTagOrThrow(args.tag, ctx)
        const name = String(args.name)
        // The table's unique index refuses a duplicate name with a database error; naming the clash is the
        // answer the reader can act on, and the call writes nothing.
        const clash = await ctx.store.findTaskTagByName(name)
        if (clash && clash.id !== tag.id) throw new ToolError(`A tag named "${name}" already exists.`)
        const updated = await ctx.store.updateTaskTag(tag.id, { name })
        if (!updated) throw new ToolError('This tag no longer exists.')
        return { updated: { id: updated.id, name: updated.name, open: updated.openCount } }
      },
    }),
  tool({
      name: 'delete_task_tag',
      permission: 'destructive',
      maxCallsPerTurn: 3,
      description: 'Propose deleting a tag from every task carrying it. Nothing is deleted until the reader approves it.',
      fields: {
        tag: { type: 'string', description: 'Tag name or id.', minLength: 1, maxLength: MAX_TAG_NAME_CHARS },
      },
      async prepare(args, ctx) {
        const tag = await resolveTagOrThrow(args.tag, ctx)
        return { targetId: tag.id, targetLabel: quoted(tag.name) }
      },
      async commit(targetId, ctx) {
        const tag = await ctx.store.getTaskTag(targetId)
        if (!tag) throw new ToolError('This tag no longer exists.')
        await ctx.store.deleteTaskTag(tag.id)
      },
    }),
  tool({
      name: 'list_task_lists',
      permission: 'read',
      maxCallsPerTurn: 3,
      description: 'List the reader\'s to-do lists, with how many tasks each still has open.',
      fields: {},
      async run(_args, ctx) {
        const lists = await ctx.store.listTaskLists()
        return {
          lists: lists.map((list) => ({
            id: list.id,
            name: list.name,
            open: list.openCount,
            total: list.openCount + list.doneCount,
          })),
        }
      },
    }),
  tool({
      name: 'create_task_list',
      permission: 'write',
      maxCallsPerTurn: 3,
      description: 'Create a to-do list. A list whose name already exists is returned instead of duplicated.',
      fields: {
        name: { type: 'string', minLength: 1, maxLength: MAX_LIST_NAME_CHARS },
        color: { type: 'string', description: 'A hex colour from the app palette.', maxLength: 7, optional: true },
      },
      async run(args, ctx) {
        const list = await ctx.store.createTaskList({
          name: String(args.name),
          color: typeof args.color === 'string' ? args.color : null,
        })
        return { list: { id: list.id, name: list.name, open: list.openCount, total: list.openCount + list.doneCount } }
      },
    }),
  tool({
      name: 'update_task_list',
      permission: 'write',
      maxCallsPerTurn: 3,
      description: 'Change a to-do list: its name, colour, icon or archive state. Use list_task_lists first if unsure which list it is.',
      fields: {
        list: { type: 'string', description: 'List name or id.', minLength: 1, maxLength: 200 },
        name: { type: 'string', minLength: 1, maxLength: MAX_LIST_NAME_CHARS, optional: true },
        color: { type: 'string', description: 'A hex colour; null clears it.', maxLength: 7, optional: true, nullable: true },
        icon: { type: 'string', description: 'One emoji or an icon name; null clears it.', maxLength: 40, optional: true, nullable: true },
        archived: { type: 'boolean', description: 'Archive the list (true) or put it back (false).', optional: true },
      },
      async run(args, ctx) {
        const listId = await resolveListId(args.list, ctx)
        if (!listId) throw new ToolError('A list is named by its name or id.')
        let color: string | null | undefined
        if (args.color !== undefined) {
          if (args.color === null) color = null
          else {
            color = organizerColorOrNull(args.color)
            if (!color) throw new ToolError('That colour is not one of the palette.')
          }
        }
        const icon = args.icon === undefined
          ? undefined
          : args.icon === null
            ? null
            : (String(args.icon).replace(/[\u0000-\u001f\u007f]/g, '').trim() || null)
        const patch = {
          ...(args.name !== undefined ? { name: String(args.name) } : {}),
          ...(color !== undefined ? { color } : {}),
          ...(icon !== undefined ? { icon } : {}),
          ...(args.archived !== undefined ? { archivedAt: args.archived === true ? Date.now() : null } : {}),
        }
        if (!Object.keys(patch).length) throw new ToolError('Name a new name, colour or icon to change.')
        const list = await ctx.store.updateTaskList(listId, patch)
        if (!list) throw new ToolError('This list no longer exists.')
        return {
          updated: {
            id: list.id,
            name: list.name,
            icon: list.icon,
            color: list.color,
            open: list.openCount,
            total: list.openCount + list.doneCount,
          },
        }
      },
    }),
  tool({
      name: 'delete_task_list',
      permission: 'destructive',
      maxCallsPerTurn: 2,
      description: 'Propose deleting a to-do list. Its tasks move to the inbox, not the trash; nothing changes until the reader approves it.',
      fields: {
        list: { type: 'string', description: 'List name or id.', minLength: 1, maxLength: 200 },
      },
      async prepare(args, ctx) {
        const listId = await resolveListId(args.list, ctx)
        if (!listId) throw new ToolError('A list is named by its name or id.')
        const list = await ctx.store.getTaskList(listId)
        if (!list) throw new ToolError('This list no longer exists.')
        return { targetId: list.id, targetLabel: quoted(list.name) }
      },
      async commit(targetId, ctx) {
        const list = await ctx.store.getTaskList(targetId)
        if (!list) throw new ToolError('This list no longer exists.')
        await ctx.store.deleteTaskList(list.id)
      },
    }),
  tool({
      name: 'delete_completed_tasks',
      permission: 'destructive',
      maxCallsPerTurn: 1,
      description: `Propose clearing completed tasks, up to ${MAX_BATCH_TASKS} rows per approval — the batch way to remove many at once, so do not call delete_task once per row. A second call takes the next batch if the first said more remain.`,
      fields: {},
      async prepare(_args, ctx) {
        // One page, in the completed list's own order: the cap is the batch route's ceiling, and the count
        // says whether this approval covers all of them or only the first page.
        const completed = await ctx.store.listTasks({ status: 'all', view: 'completed', limit: MAX_BATCH_TASKS })
        if (!completed.length) throw new ToolError('There are no completed tasks to delete.')
        const total = await ctx.store.countTasks({ status: 'all', view: 'completed' })
        const count = completed.length
        return {
          targetId: completed.map((task) => task.id).join(','),
          targetLabel: count < total
            ? `${count} of ${total} completed tasks`
            : `${count} completed task${count === 1 ? '' : 's'}`,
        }
      },
      async commit(targetId, ctx) {
        // Only the rows that were completed when the card was raised: a task the reader reopened in the
        // meantime is work again, and the approval was not a statement about it.
        const ids = targetId.split(',').filter(Boolean)
        let deleted = 0
        for (const id of ids) {
          const task = await ctx.store.getTask(id)
          if (!task || !isTaskDone(task.status)) continue
          await ctx.store.deleteTask(id)
          deleted++
        }
        if (!deleted) throw new ToolError('Those tasks are no longer completed.')
        return { deleted }
      },
    }),
  tool({
      name: 'add_task_step',
      permission: 'write',
      maxCallsPerTurn: 8,
      description: 'Add one step (sub-task) to a task, at the end of its list.',
      fields: {
        task: { type: 'string', description: 'Task id, or a title that matches exactly one task.', minLength: 1, maxLength: 300 },
        text: { type: 'string', minLength: 1, maxLength: MAX_STEP_TEXT_CHARS },
      },
      async run(args, ctx) {
        const task = await resolveTaskOrThrow(args.task, ctx)
        const step = await ctx.store.addStep(task.id, String(args.text))
        if (!step) throw new ToolError('This task already has the maximum number of steps.')
        return { added: step.text, steps: (await ctx.store.listSteps(task.id)).length }
      },
    }),
  tool({
      name: 'check_task_step',
      permission: 'write',
      maxCallsPerTurn: 10,
      description: 'Tick or untick one step of a task. The step is matched by its text.',
      fields: {
        task: { type: 'string', description: 'Task id, or a title that matches exactly one task.', minLength: 1, maxLength: 300 },
        step: { type: 'string', description: 'The step\'s text, or enough of it to match exactly one step.', minLength: 1, maxLength: MAX_STEP_TEXT_CHARS },
        done: { type: 'boolean', description: 'Defaults to true.', optional: true },
      },
      async run(args, ctx) {
        const task = await resolveTaskOrThrow(args.task, ctx)
        const step = await resolveStepOrThrow(task, args.step, ctx)
        const done = args.done !== false
        await ctx.store.updateStep(task.id, step.id, { done })
        return { step: step.text, done }
      },
    }),
  tool({
      name: 'delete_task_step',
      permission: 'destructive',
      maxCallsPerTurn: 3,
      description: 'Propose deleting one step of a task. Nothing is deleted until the reader approves it.',
      fields: {
        task: { type: 'string', description: 'Task id, or a title that matches exactly one task.', minLength: 1, maxLength: 300 },
        step: { type: 'string', description: 'The step\'s text, or enough of it to match exactly one step.', minLength: 1, maxLength: MAX_STEP_TEXT_CHARS },
      },
      async prepare(args, ctx) {
        const task = await resolveTaskOrThrow(args.task, ctx)
        const step = await resolveStepOrThrow(task, args.step, ctx)
        // The separator cannot occur in an id: both are minted from the same alphabet, which has no colon.
        return { targetId: `${task.id}:${step.id}`, targetLabel: quoted(`${task.title} · ${step.text}`) }
      },
      async commit(targetId, ctx) {
        const [taskId, stepId] = targetId.split(':')
        if (!taskId || !stepId) throw new ToolError('This action no longer exists.')
        const task = await ctx.store.getTask(taskId)
        if (!task) throw new ToolError('This task no longer exists.')
        const steps = await ctx.store.listSteps(task.id)
        const step = steps.find((entry) => entry.id === stepId)
        if (!step) throw new ToolError('This step no longer exists.')
        if (!(await ctx.store.deleteStep(task.id, step.id))) throw new ToolError('This step no longer exists.')
      },
    }),
  tool({
      name: 'decompose_task',
      permission: 'write',
      maxCallsPerTurn: 3,
      description: 'Propose a step-by-step breakdown of one task, optionally with the day the whole thing should be finished by. This is a draft: it writes nothing. The reader accepts or edits the steps in the task editor, so do not add them one by one with add_task_step afterwards.',
      fields: {
        task: { type: 'string', description: 'Task id, or a title that matches exactly one task.', minLength: 1, maxLength: 300 },
        steps: { type: 'array', items: 'string', maxItems: MAX_STEPS_PER_TASK, maxLength: MAX_STEP_TEXT_CHARS, description: 'The proposed steps, in the order they should be done.' },
        by: localDateField('When the whole task should be finished.'),
      },
      async run(args, ctx) {
        const task = await resolveTaskOrThrow(args.task, ctx)
        const steps = (args.steps as string[]).filter(Boolean)
        if (!steps.length) throw new ToolError('A breakdown needs at least one step.')
        const byAt = dueMillis(args.by, ctx) ?? null
        // A draft rather than a write: the steps are answered to the model and shown to the reader, and
        // only the task editor's own save turns them into rows. The same rule as an approval card, for a
        // change too small to deserve one.
        return {
          draft: true,
          task: { id: task.id, title: task.title, steps: task.stepTotal },
          steps,
          ...(byAt !== null ? { due_at: byAt } : {}),
          note: 'Nothing was saved: this is a proposal for the reader to accept or edit in the task editor. Do not call add_task_step for these steps unless the reader asks.',
        }
      },
    })
]
