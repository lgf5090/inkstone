/** MCP tool registration for to-dos, steps, lists and tags. */
import { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { MAX_TASK_TITLE_CHARS, TASK_PRIORITIES, TASK_STATUSES } from '@shared/assistant'
import { MAX_LIST_NAME_CHARS, MAX_REPEAT_INTERVAL, MAX_STEPS_PER_TASK, MAX_STEP_TEXT_CHARS, MAX_TAGS_PER_TASK, MAX_TAG_NAME_CHARS, MAX_TASK_ICON_CHARS, MAX_TASK_QUERY_CHARS, MAX_TASKS_PER_QUERY, MIN_REPEAT_INTERVAL, REMIND_OFFSETS, REPEAT_FREQUENCIES, SNOOZE_MINUTES, TASK_VIEWS, TODO_TRASH_RETENTION_DAYS, isSnoozeMinutes } from '@shared/todos/model'
import { MAX_DEPS_PER_TASK } from '../assistant/store'
import { MCP_SCOPES } from './settings'
import { MAX_TASK_TOOL_DESCRIPTION_CHARS, addMcpTaskStep, archiveMcpTask, checkMcpTaskStep, completeMcpTask, createMcpTask, createMcpTaskList, deleteMcpTask, deleteMcpTaskList, deleteMcpTaskStep, deleteMcpTaskTag, getMcpTask, listMcpTaskLists, listMcpTaskTrash, listMcpTasks, planMcpTask, renameMcpTaskTag, restoreMcpTask, snoozeMcpTask, todoStats, updateMcpTaskList, updateMcpTask } from './todos'
import { generalOutputSchema, localTime, noteId, operationId, readOnlyAnnotations, readTool, taskId, todoContext, writeAnnotations, writeTool } from './server-support'
import type { InkstoneMcpServerOptions } from './server-support'
export function registerTodoTools(server: McpServer, options: InkstoneMcpServerOptions): void {
  server.registerTool(
    'list_todos',
    {
      title: 'List to-dos',
      description: 'List the reader\'s tasks by view, list, tag, priority, star or text, with the account\'s own counts and the timezone they are measured in. Requires todos:read.',
      inputSchema: z.object({
        view: z.enum(TASK_VIEWS).default('open')
          .describe('inbox, today, upcoming, overdue, open, completed, starred or all'),
        list: z.string().trim().min(1).max(MAX_LIST_NAME_CHARS).optional()
          .describe('A list name or id; see list_todo_lists for the names'),
        tag: z.string().trim().min(1).max(MAX_TAG_NAME_CHARS).optional()
          .describe('A tag name, with or without a leading #'),
        priority: z.enum(TASK_PRIORITIES).optional(),
        starred: z.boolean().optional(),
        query: z.string().trim().min(1).max(MAX_TASK_QUERY_CHARS).optional()
          .describe('A substring of a title or a task note'),
        limit: z.number().int().min(1).max(MAX_TASKS_PER_QUERY).default(25),
        offset: z.number().int().min(0).default(0),
      }),
      outputSchema: generalOutputSchema,
      annotations: readOnlyAnnotations(),
    },
    async (input, ctx) => readTool(ctx, options, MCP_SCOPES.todoRead, () => listMcpTasks(
      todoContext(ctx, options),
      input,
    )),
  )

  server.registerTool(
    'get_todo',
    {
      title: 'Read one to-do',
      description: 'Read one task with its steps in order, so a caller can see which step is done before changing it. Requires todos:read.',
      inputSchema: z.object({ task_id: taskId }),
      outputSchema: generalOutputSchema,
      annotations: readOnlyAnnotations(),
    },
    async ({ task_id }, ctx) => readTool(ctx, options, MCP_SCOPES.todoRead, () => getMcpTask(
      todoContext(ctx, options),
      task_id,
    )),
  )

  server.registerTool(
    'list_todo_lists',
    {
      title: 'List to-do lists',
      description: 'List the reader\'s to-do lists with how many tasks each still has open. Requires todos:read.',
      inputSchema: z.object({}),
      outputSchema: generalOutputSchema,
      annotations: readOnlyAnnotations(),
    },
    async (_input, ctx) => readTool(ctx, options, MCP_SCOPES.todoRead, () => listMcpTaskLists(todoContext(ctx, options))),
  )

  server.registerTool(
    'create_todo',
    {
      title: 'Create to-do',
      description: 'Create a task in the reader\'s list. Use for an action, not for a fact. Requires todos:write and an operation_id for safe retry; a list or tag named by a value the account does not have is refused rather than filed in the inbox, and so is a parent or a task to wait on.',
      inputSchema: z.object({
        operation_id: operationId,
        title: z.string().trim().min(1).max(MAX_TASK_TITLE_CHARS),
        description: z.string().max(MAX_TASK_TOOL_DESCRIPTION_CHARS).optional(),
        priority: z.enum(TASK_PRIORITIES).optional().describe('Defaults to medium'),
        due: localTime.optional(),
        remind: z.enum(REMIND_OFFSETS).optional()
          .describe('When to remind, measured back from the due time; needs a due date to be measured from'),
        list: z.string().trim().min(1).max(MAX_LIST_NAME_CHARS).optional(),
        parent: taskId.optional().describe('The task this one is a step of; a child is an ordinary task, the parent only groups it on screen'),
        waits_on: z.array(taskId).max(MAX_DEPS_PER_TASK).optional()
          .describe('Tasks this one waits on, by id; a waiting task is still listed and counted, it just says why'),
        tags: z.array(z.string().trim().min(1).max(MAX_TAG_NAME_CHARS)).max(MAX_TAGS_PER_TASK).optional()
          .describe('Tag names; one the account does not have yet is created'),
        steps: z.array(z.string().trim().min(1).max(MAX_STEP_TEXT_CHARS)).max(MAX_STEPS_PER_TASK).optional()
          .describe('Sub-tasks, in order'),
        repeat: z.enum(REPEAT_FREQUENCIES).optional().describe('Leave it out for a one-off'),
        repeat_interval: z.number().int().min(MIN_REPEAT_INTERVAL).max(MAX_REPEAT_INTERVAL).optional()
          .describe('Units of the frequency; defaults to 1'),
        starred: z.boolean().optional(),
        note: noteId.optional().describe('The id of a note this task came from; needs notes:read'),
      }),
      outputSchema: generalOutputSchema,
      annotations: writeAnnotations(true),
    },
    async (input, ctx) => writeTool(ctx, options, MCP_SCOPES.todoWrite, () => createMcpTask(todoContext(ctx, options), {
      operationId: input.operation_id,
      title: input.title,
      description: input.description,
      priority: input.priority,
      due: input.due,
      remind: input.remind,
      list: input.list,
      parent: input.parent,
      waitsOn: input.waits_on,
      tags: input.tags,
      steps: input.steps,
      repeat: input.repeat,
      repeatInterval: input.repeat_interval,
      starred: input.starred,
      note: input.note,
    })),
  )

  server.registerTool(
    'update_todo',
    {
      title: 'Update to-do',
      description: 'Change only the fields named: title, note, status, priority, due date, list, parent, the tasks it waits on, tags, repeat, reminder, star or source note. Requires todos:write. Naming `done` as the status completes the task, so a repeating one files its next occurrence.',
      inputSchema: z.object({
        operation_id: operationId,
        task_id: taskId,
        title: z.string().trim().min(1).max(MAX_TASK_TITLE_CHARS).optional(),
        description: z.string().max(MAX_TASK_TOOL_DESCRIPTION_CHARS).optional(),
        status: z.enum(TASK_STATUSES).optional(),
        priority: z.enum(TASK_PRIORITIES).optional(),
        due: localTime.nullable().optional(),
        list: z.string().trim().min(1).max(MAX_LIST_NAME_CHARS).nullable().optional()
          .describe('A list name or id; null moves the task to the inbox'),
        parent: taskId.nullable().optional()
          .describe('The task this one is a step of; null puts it back at the top'),
        waits_on: z.array(taskId).max(MAX_DEPS_PER_TASK).optional()
          .describe('The tasks this one waits on, replacing the set it has; an empty list waits on nothing'),
        tags: z.array(z.string().trim().min(1).max(MAX_TAG_NAME_CHARS)).max(MAX_TAGS_PER_TASK).optional()
          .describe('The task\'s tags, replacing the ones it has'),
        repeat: z.enum([...REPEAT_FREQUENCIES, 'none']).optional()
          .describe('Set or clear how often it comes back'),
        repeat_interval: z.number().int().min(MIN_REPEAT_INTERVAL).max(MAX_REPEAT_INTERVAL).optional(),
        remind: z.enum(REMIND_OFFSETS).optional(),
        starred: z.boolean().optional(),
        note: noteId.nullable().optional().describe('The id of a note this task came from; needs notes:read'),
      }),
      outputSchema: generalOutputSchema,
      annotations: writeAnnotations(true),
    },
    async (input, ctx) => writeTool(ctx, options, MCP_SCOPES.todoWrite, () => updateMcpTask(todoContext(ctx, options), {
      operationId: input.operation_id,
      taskId: input.task_id,
      title: input.title,
      description: input.description,
      status: input.status,
      priority: input.priority,
      due: input.due,
      list: input.list,
      parent: input.parent,
      waitsOn: input.waits_on,
      tags: input.tags,
      repeat: input.repeat,
      repeatInterval: input.repeat_interval,
      remind: input.remind,
      starred: input.starred,
      note: input.note,
    })),
  )

  server.registerTool(
    'complete_todo',
    {
      title: 'Complete to-do',
      description: 'Mark one task done. A repeating task files its next occurrence and returns it as `next`; say that new date. Requires todos:write.',
      inputSchema: z.object({ operation_id: operationId, task_id: taskId }),
      outputSchema: generalOutputSchema,
      annotations: writeAnnotations(true),
    },
    async ({ operation_id, task_id }, ctx) => writeTool(ctx, options, MCP_SCOPES.todoWrite, () => completeMcpTask(
      todoContext(ctx, options),
      { operationId: operation_id, taskId: task_id },
    )),
  )

  server.registerTool(
    'delete_todo',
    {
      title: 'Delete to-do',
      description: `Delete one task: it moves to the trash, where it stays restorable for ${TODO_TRASH_RETENTION_DAYS} days until the retention sweep erases it. Requires the separately consented todos:danger. No MCP tool brings it back — the reader restores it from the app's trash, or asks the in-app assistant, whose tools are named list_trash and restore_task — so report a deleted to-do as trashed with its window, not as gone past recall.`,
      inputSchema: z.object({ operation_id: operationId, task_id: taskId }),
      outputSchema: generalOutputSchema,
      annotations: { ...writeAnnotations(true), destructiveHint: true },
    },
    async ({ operation_id, task_id }, ctx) => writeTool(ctx, options, MCP_SCOPES.todoDanger, () => deleteMcpTask(
      todoContext(ctx, options),
      { operationId: operation_id, taskId: task_id },
    )),
  )

  server.registerTool(
    'add_todo_step',
    {
      title: 'Add to-do step',
      description: 'Append one step (sub-task) to a task. Requires todos:write and an operation_id.',
      inputSchema: z.object({
        operation_id: operationId,
        task_id: taskId,
        text: z.string().trim().min(1).max(MAX_STEP_TEXT_CHARS),
      }),
      outputSchema: generalOutputSchema,
      annotations: writeAnnotations(false),
    },
    async ({ operation_id, task_id, text }, ctx) => writeTool(ctx, options, MCP_SCOPES.todoWrite, () => addMcpTaskStep(
      todoContext(ctx, options),
      { operationId: operation_id, taskId: task_id, text },
    )),
  )

  server.registerTool(
    'check_todo_step',
    {
      title: 'Check or uncheck a to-do step',
      description: 'Mark one step done or not done. Requires todos:write and an operation_id.',
      inputSchema: z.object({
        operation_id: operationId,
        task_id: taskId,
        step_id: z.string().trim().min(1).max(64),
        done: z.boolean().default(true),
      }),
      outputSchema: generalOutputSchema,
      annotations: writeAnnotations(false),
    },
    async ({ operation_id, task_id, step_id, done }, ctx) => writeTool(ctx, options, MCP_SCOPES.todoWrite, () => checkMcpTaskStep(
      todoContext(ctx, options),
      { operationId: operation_id, taskId: task_id, stepId: step_id, done },
    )),
  )

  server.registerTool(
    'delete_todo_step',
    {
      title: 'Delete a to-do step',
      description: 'Remove one step from a task. Requires todos:write and an operation_id.',
      inputSchema: z.object({
        operation_id: operationId,
        task_id: taskId,
        step_id: z.string().trim().min(1).max(64),
      }),
      outputSchema: generalOutputSchema,
      annotations: { ...writeAnnotations(true), destructiveHint: true },
    },
    async ({ operation_id, task_id, step_id }, ctx) => writeTool(ctx, options, MCP_SCOPES.todoWrite, () => deleteMcpTaskStep(
      todoContext(ctx, options),
      { operationId: operation_id, taskId: task_id, stepId: step_id },
    )),
  )

  server.registerTool(
    'list_todo_trash',
    {
      title: 'List the to-do trash',
      description: 'List the reader\'s trashed tasks, newest deletion first, so one can be restored by id. Requires todos:read.',
      inputSchema: z.object({
        limit: z.number().int().min(1).max(MAX_TASKS_PER_QUERY).default(25),
        offset: z.number().int().min(0).default(0),
      }),
      outputSchema: generalOutputSchema,
      annotations: readOnlyAnnotations(),
    },
    async (input, ctx) => readTool(ctx, options, MCP_SCOPES.todoRead, () => listMcpTaskTrash(
      todoContext(ctx, options),
      input,
    )),
  )

  server.registerTool(
    'restore_todo',
    {
      title: 'Restore a to-do from the trash',
      description: `Take one trashed task back out. Reminders whose moment passed while it was away are dropped rather than detonated on restore, and the answer says how many. Requires todos:write.`,
      inputSchema: z.object({ operation_id: operationId, task_id: taskId }),
      outputSchema: generalOutputSchema,
      annotations: writeAnnotations(false),
    },
    async ({ operation_id, task_id }, ctx) => writeTool(ctx, options, MCP_SCOPES.todoWrite, () => restoreMcpTask(
      todoContext(ctx, options),
      { operationId: operation_id, taskId: task_id },
    )),
  )

  server.registerTool(
    'plan_todo',
    {
      title: 'Plan a to-do into a day',
      description: 'Pick a task into one calendar day in the reader\'s zone, or clear the pick with null. This does not change the due date. Requires todos:write and an operation_id.',
      inputSchema: z.object({
        operation_id: operationId,
        task_id: taskId,
        day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().describe('YYYY-MM-DD, or null to clear the pick.'),
      }),
      outputSchema: generalOutputSchema,
      annotations: writeAnnotations(false),
    },
    async ({ operation_id, task_id, day }, ctx) => writeTool(ctx, options, MCP_SCOPES.todoWrite, () => planMcpTask(
      todoContext(ctx, options),
      { operationId: operation_id, taskId: task_id, day },
    )),
  )

  server.registerTool(
    'snooze_todo',
    {
      title: 'Snooze a to-do',
      description: `Remind about a task again in ${SNOOZE_MINUTES.join(', ')} minutes. The new reminder is added to the ones it already has. Requires todos:write and an operation_id.`,
      inputSchema: z.object({
        operation_id: operationId,
        task_id: taskId,
        minutes: z.coerce.number().refine(isSnoozeMinutes, `A snooze must be ${SNOOZE_MINUTES.join(', ')} minutes.`),
      }),
      outputSchema: generalOutputSchema,
      annotations: writeAnnotations(false),
    },
    async ({ operation_id, task_id, minutes }, ctx) => writeTool(ctx, options, MCP_SCOPES.todoWrite, () => snoozeMcpTask(
      todoContext(ctx, options),
      { operationId: operation_id, taskId: task_id, minutes },
    )),
  )

  server.registerTool(
    'archive_todo',
    {
      title: 'Archive or unarchive a to-do',
      description: 'Put a task on the shelf, or take it back down with archived=false. Archiving is not deleting: the row, its hours and its place in the statistics stay. Requires todos:write and an operation_id.',
      inputSchema: z.object({
        operation_id: operationId,
        task_id: taskId,
        archived: z.boolean().default(true),
      }),
      outputSchema: generalOutputSchema,
      annotations: writeAnnotations(false),
    },
    async ({ operation_id, task_id, archived }, ctx) => writeTool(ctx, options, MCP_SCOPES.todoWrite, () => archiveMcpTask(
      todoContext(ctx, options),
      { operationId: operation_id, taskId: task_id, archived },
    )),
  )

  server.registerTool(
    'create_todo_list',
    {
      title: 'Create a to-do list',
      description: 'Create a list. A list whose name already exists is answered with the one the account has, rather than a duplicate. Requires todos:write and an operation_id.',
      inputSchema: z.object({
        operation_id: operationId,
        name: z.string().trim().min(1).max(MAX_LIST_NAME_CHARS),
        icon: z.string().trim().max(MAX_TASK_ICON_CHARS).optional().nullable(),
        color: z.string().trim().max(16).optional().nullable().describe('A palette colour or a six-digit hex.'),
      }),
      outputSchema: generalOutputSchema,
      annotations: writeAnnotations(false),
    },
    async (input, ctx) => writeTool(ctx, options, MCP_SCOPES.todoWrite, () => createMcpTaskList(
      todoContext(ctx, options),
      { operationId: input.operation_id, name: input.name, icon: input.icon, color: input.color },
    )),
  )

  server.registerTool(
    'update_todo_list',
    {
      title: 'Update a to-do list',
      description: 'Change only the fields named: name, icon, colour, or archive state. Requires todos:write and an operation_id.',
      inputSchema: z.object({
        operation_id: operationId,
        list_id: z.string().trim().min(1).max(64),
        name: z.string().trim().min(1).max(MAX_LIST_NAME_CHARS).optional(),
        icon: z.string().trim().max(MAX_TASK_ICON_CHARS).optional().nullable(),
        color: z.string().trim().max(16).optional().nullable(),
        archived: z.boolean().optional(),
      }),
      outputSchema: generalOutputSchema,
      annotations: writeAnnotations(false),
    },
    async (input, ctx) => writeTool(ctx, options, MCP_SCOPES.todoWrite, () => updateMcpTaskList(
      todoContext(ctx, options),
      {
        operationId: input.operation_id,
        listId: input.list_id,
        name: input.name,
        icon: input.icon,
        color: input.color,
        archived: input.archived,
      },
    )),
  )

  server.registerTool(
    'delete_todo_list',
    {
      title: 'Delete a to-do list',
      description: 'Delete one list. Its tasks are not deleted: they move to the inbox. Requires the separately consented todos:danger and an operation_id.',
      inputSchema: z.object({ operation_id: operationId, list_id: z.string().trim().min(1).max(64) }),
      outputSchema: generalOutputSchema,
      annotations: { ...writeAnnotations(true), destructiveHint: true },
    },
    async ({ operation_id, list_id }, ctx) => writeTool(ctx, options, MCP_SCOPES.todoDanger, () => deleteMcpTaskList(
      todoContext(ctx, options),
      { operationId: operation_id, listId: list_id },
    )),
  )

  server.registerTool(
    'rename_todo_tag',
    {
      title: 'Rename a to-do tag',
      description: 'Rename one tag by name or id. Requires todos:write and an operation_id.',
      inputSchema: z.object({
        operation_id: operationId,
        tag: z.string().trim().min(1).max(MAX_TAG_NAME_CHARS),
        name: z.string().trim().min(1).max(MAX_TAG_NAME_CHARS),
      }),
      outputSchema: generalOutputSchema,
      annotations: writeAnnotations(false),
    },
    async ({ operation_id, tag, name }, ctx) => writeTool(ctx, options, MCP_SCOPES.todoWrite, () => renameMcpTaskTag(
      todoContext(ctx, options),
      { operationId: operation_id, tag, name },
    )),
  )

  server.registerTool(
    'delete_todo_tag',
    {
      title: 'Delete a to-do tag',
      description: 'Delete one tag; the tasks that carried it keep their other tags. Requires the separately consented todos:danger and an operation_id.',
      inputSchema: z.object({ operation_id: operationId, tag: z.string().trim().min(1).max(MAX_TAG_NAME_CHARS) }),
      outputSchema: generalOutputSchema,
      annotations: { ...writeAnnotations(true), destructiveHint: true },
    },
    async ({ operation_id, tag }, ctx) => writeTool(ctx, options, MCP_SCOPES.todoDanger, () => deleteMcpTaskTag(
      todoContext(ctx, options),
      { operationId: operation_id, tag },
    )),
  )

  server.registerTool(
    'todo_stats',
    {
      title: 'Read to-do statistics',
      description: 'Read the reader\'s to-do statistics for a date range: completed, created, completion and on-time rates, streaks, overdue and the per-list split. Defaults to the last seven days in the reader\'s zone. Requires todos:read.',
      inputSchema: z.object({
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        bucket: z.enum(['day', 'week', 'month']).default('day'),
      }),
      outputSchema: generalOutputSchema,
      annotations: readOnlyAnnotations(),
    },
    async (input, ctx) => readTool(ctx, options, MCP_SCOPES.todoRead, () => todoStats(
      todoContext(ctx, options),
      input,
    )),
  )
}


