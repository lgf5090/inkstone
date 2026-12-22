/** Todo editor fields for priority, list, date, planned duration, and reminder presets. */
import { t } from '../../lib/i18n'
import { cn } from '../../lib/cn'
import { Field, Segmented, Switch } from '../../components/form'
import { SelectMenu } from '../../components/select-menu'
import { DatePicker } from '../../components/date-picker'
import { EstimatePicker } from './estimate-picker'
import { ListIcon } from './list-icons'
import { priorityDot, priorityLabel } from './todo-ui'
import { REMIND_OFFSETS, type RemindOffset } from '@shared/todos/model'
import { PRIORITIES } from './task-editor-support'
import type { TodoPriority } from './task-editor-support'

interface QuickDateChoice {
  key: string
  label: string
  value: string
}

interface TaskListOption {
  id: string
  name: string
  icon: string | null
  color: string | null
}

interface TaskEditorScheduleFieldsProps {
  priority: TodoPriority
  setPriority: (value: TodoPriority) => void
  listId: string
  setListId: (value: string) => void
  lists: TaskListOption[]
  dueText: string
  setDueText: (value: string | ((current: string) => string)) => void
  dueAllDay: boolean
  setDueAllDay: (value: boolean) => void
  quickDates: QuickDateChoice[]
  startText: string
  setStartText: (value: string) => void
  seed: number
  estimate: number | null
  setEstimate: (value: number | null) => void
  setEstimateInvalid: (value: boolean) => void
  remind: RemindOffset
  addPreset: (offset: RemindOffset) => void
}

export function TaskEditorScheduleFields({
  priority,
  setPriority,
  listId,
  setListId,
  lists,
  dueText,
  setDueText,
  dueAllDay,
  setDueAllDay,
  quickDates,
  startText,
  setStartText,
  seed,
  estimate,
  setEstimate,
  setEstimateInvalid,
  remind,
  addPreset,
}: TaskEditorScheduleFieldsProps) {
  return (
    <>
          <Field label={t('todo.task.priority_label')}>
            <Segmented<TodoPriority>
              value={priority}
              onChange={setPriority}
              label={t('todo.task.priority_label')}
              className="w-full [&_button]:flex-1"
              options={PRIORITIES.map((entry) => ({
                value: entry,
                label: (
                  <span className="inline-flex items-center gap-1.5">
                    <span className={cn('size-1.5 shrink-0 rounded-full', priorityDot(entry))} aria-hidden="true" />
                    {priorityLabel(entry)}
                  </span>
                ),
              }))}
            />
          </Field>
          <Field label={t('todo.task.list_label')}>
            <SelectMenu
              label={t('todo.task.list_label')}
              value={listId}
              onChange={setListId}
              options={[
                { value: '', label: t('todo.smart.inbox') },
                ...lists.map((list) => ({
                  value: list.id,
                  label: list.name,
                  icon: list.icon
                    ? <ListIcon icon={list.icon} size={13} />
                    : <span className="size-2 rounded-full" style={{ backgroundColor: list.color ?? 'var(--accent)' }} aria-hidden="true" />,
                })),
              ]}
            />
          </Field>
          <Field label={t('todo.task.due_label')}>
            <div className="flex flex-col gap-1.5">
              <DatePicker label={t('todo.task.due_label')} value={dueText} withTime={!dueAllDay} onChange={setDueText} />
              <div className="flex items-center justify-between gap-2">
                <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('todo.task.all_day')}</span>
                <Switch
                  label={t('todo.task.all_day')}
                  checked={dueAllDay}
                  onChange={(checked) => {
                    setDueAllDay(checked)
                    if (checked) setDueText((value) => value.slice(0, 10))
                  }}
                />
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {quickDates.map((choice) => (
                  <button
                    key={choice.key}
                    type="button"
                    onClick={() => setDueText(dueAllDay ? choice.value.slice(0, 10) : choice.value)}
                    className={cn(
                      'inline-flex min-h-9 items-center rounded-full border px-2.5 text-[length:var(--text-11)] transition-colors',
                      dueText.slice(0, 10) === choice.value
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-on-soft)]'
                        : 'border-[var(--border-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    {choice.label}
                  </button>
                ))}
                {dueText && (
                  <button
                    type="button"
                    onClick={() => setDueText('')}
                    className="inline-flex min-h-9 items-center rounded-full px-2 text-[length:var(--text-11)] text-[var(--text-tertiary)] hover:text-[var(--danger)]"
                  >
                    {t('todo.date.clear')}
                  </button>
                )}
              </div>
            </div>
          </Field>
          {/* The day the work becomes available, separate from the day it is owed. Left empty is the
              ordinary case: a task is actionable from the moment it is filed. */}
          <Field label={t('todo.task.start_label')}>
            <DatePicker label={t('todo.task.start_label')} value={startText} withTime onChange={setStartText} />
          </Field>
          {/* How long the reader plans the work to take, on the row's own ladder and in the row's own
              grammar: the same `EstimatePicker` the chip on the listing opens, so one screen never says
              `90` while the other means an hour and a half. This is the other door to the plan — the one
              a task reaches when it is being written up rather than timed. */}
          <Field label={t('todo.time.label')}>
            <div className="flex flex-col gap-1.5">
              <EstimatePicker
                key={seed}
                estimate={estimate}
                onChange={(edit) => {
                  setEstimate(edit.value)
                  setEstimateInvalid(edit.invalid)
                }}
              />
            </div>
          </Field>
          {/* The select sits where the single-reminder field always did and adds one instant to the
              list below; the list, not the select, is what the task saves. */}
          <Field label={t('todo.task.reminder_preset')}>
            <SelectMenu
              label={t('todo.task.reminder_preset')}
              value={remind}
              onChange={(next) => addPreset(next as RemindOffset)}
              options={REMIND_OFFSETS.map((entry) => ({ value: entry, label: t(`todo.remind.${entry}`) }))}
            />
          </Field>
    </>
  )
}
