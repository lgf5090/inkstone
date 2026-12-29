
import { ChevronDown, ChevronUp, LayoutTemplate, Link2, ListTree, MessagesSquare, Plus, Sparkles, Star, Trash2, X } from 'lucide-react'
import { t } from '../../lib/i18n'
import { cn } from '../../lib/cn'
import { Button } from '../../components/primitives'
import { Checkbox, Input, Segmented, Textarea } from '../../components/form'
import { TagPill } from '../../components/TagChip'
import { DatePicker } from '../../components/date-picker'
import { Menu, Modal } from '../../components/overlay'
import { TaskFinder } from './TaskFinder'
import { dueValue } from './todo-ui'
import { ColorPicker } from './OrganizerEditors'
import { ListIconPicker } from './ListIconPicker'
import { openConversationInChat, startChatAboutTask } from "@/features/chat/start-chat"
import { parseLocalTime } from '@shared/assistant-time'
import { MAX_REMINDERS_PER_TASK, normalizeReminderTimes, type RemindOffset, type TaskRef, type TaskStep } from '@shared/todos/model'
import { isTaskDone } from '@shared/todos/status'
import type { TodoTemplate } from '@shared/types'
import { TaskHistory } from './TaskHistory'
import { TaskAttachments } from './TaskAttachments'
import { TaskTimeSection } from './TaskTimeSection'
import { EditorIconButton } from './task-editor-support'
import type { RepeatSeries, TaskAskState, TodoPriority } from './task-editor-support'
import { TaskEditorRepeatField } from './TaskEditorRepeatField'
import { TaskEditorAskPanel } from './TaskEditorAskPanel'
import { TaskEditorScheduleFields } from './TaskEditorScheduleFields'

import type { TodoTask, TaskTag } from '@shared/todos/model-core'
import type { RefObject, Dispatch, SetStateAction } from 'react'
import type { TaskListEntry } from '../../lib/api-core'
export interface TaskEditorViewProps {
  open: boolean;
  requestClose: () => void;
  submitting: boolean;
  pendingDraft: boolean;
  restoreDraft: () => void;
  dismissDraft: () => void;
  existing: TodoTask | null;
  remove: () => Promise<void>;
  templates: TodoTemplate[];
  templateRef: RefObject<HTMLButtonElement | null>;
  templateMenuOpen: boolean;
  setTemplateMenuOpen: Dispatch<SetStateAction<boolean>>;
  saveAsTemplate: () => Promise<void>;
  title: string;
  estimateInvalid: boolean;
  save: () => Promise<void>;
  applyTemplate: (template: TodoTemplate) => void;
  starred: boolean;
  setStarred: Dispatch<SetStateAction<boolean>>;
  setTitle: Dispatch<SetStateAction<string>>;
  notesMode: "edit" | "preview";
  setNotesMode: Dispatch<SetStateAction<"edit" | "preview">>;
  notes: string;
  setNotes: Dispatch<SetStateAction<string>>;
  notesHtml: string;
  leaveEditor: (after: () => void) => Promise<void>;
  close: () => void;
  Boolean: BooleanConstructor;
  askQuestion: string;
  setAskQuestion: Dispatch<SetStateAction<string>>;
  askState: TaskAskState;
  setAskState: Dispatch<SetStateAction<TaskAskState>>;
  ask: () => Promise<void>;
  priority: TodoPriority;
  setPriority: Dispatch<SetStateAction<TodoPriority>>;
  listId: string;
  setListId: Dispatch<SetStateAction<string>>;
  lists: TaskListEntry[];
  dueText: string;
  setDueText: Dispatch<SetStateAction<string>>;
  dueAllDay: boolean;
  setDueAllDay: Dispatch<SetStateAction<boolean>>;
  quickDates: { key: string; label: string; value: string; }[];
  startText: string;
  setStartText: Dispatch<SetStateAction<string>>;
  seed: number;
  estimate: number | null;
  setEstimate: Dispatch<SetStateAction<number | null>>;
  setEstimateInvalid: Dispatch<SetStateAction<boolean>>;
  remind: "due" | "none" | "5m" | "10m" | "15m" | "30m" | "1h" | "1d" | "3d" | "1w";
  addPreset: (offset: RemindOffset) => void;
  repeat: "none" | "daily" | "workday" | "weekly" | "monthly" | "yearly" | "lunar";
  setRepeat: Dispatch<SetStateAction<"none" | "daily" | "workday" | "weekly" | "monthly" | "yearly" | "lunar">>;
  interval: number;
  setInterval: Dispatch<SetStateAction<number>>;
  weekdays: number[];
  setWeekdays: Dispatch<SetStateAction<number[]>>;
  monthlyMode: "day" | "lastDay" | "nthWeekday";
  setMonthlyMode: Dispatch<SetStateAction<"day" | "lastDay" | "nthWeekday">>;
  timezone: string;
  nthWeekday: { year: number; month: number; nth: number; weekday: number; hour: number; minute: number; timed: boolean; };
  pickNthWeekday: (nth: number, weekday?: number) => void;
  series: RepeatSeries;
  patchSeries: (patch: Partial<RepeatSeries>) => void;
  excludedDays: string[];
  nextOccurrenceDay: string | null;
  excludeDay: (day: string) => void;
  color: string | null;
  setColor: Dispatch<SetStateAction<string | null>>;
  icon: string | null;
  setIcon: Dispatch<SetStateAction<string | null>>;
  reminders: number[];
  setReminders: Dispatch<SetStateAction<number[]>>;
  tagNames: string[];
  tags: TaskTag[];
  setTagNames: Dispatch<SetStateAction<string[]>>;
  tagRef: RefObject<HTMLInputElement | null>;
  tagInput: string;
  tagMenuOpen: boolean;
  tagSuggestions: TaskTag[];
  setTagInput: Dispatch<SetStateAction<string>>;
  setTagMenuOpen: Dispatch<SetStateAction<boolean>>;
  addTag: () => void;
  parentId: string | null;
  parentUnreadable: boolean;
  parentTitle: string | null;
  setParentId: Dispatch<SetStateAction<string | null>>;
  setParentTitle: Dispatch<SetStateAction<string | null>>;
  setParentUnreadable: Dispatch<SetStateAction<boolean>>;
  dependsOn: TaskRef[];
  setDependsOn: Dispatch<SetStateAction<TaskRef[]>>;
  steps: TaskStep[];
  setSteps: Dispatch<SetStateAction<TaskStep[]>>;
  updateStep: (taskId: string, stepId: string, patch: { text?: string; done?: boolean; }) => Promise<void>;
  ordering: boolean;
  moveStep: (index: number, delta: -1 | 1) => Promise<void>;
  removeStep: (taskId: string, stepId: string) => Promise<void>;
  stepInput: string;
  setStepInput: Dispatch<SetStateAction<string>>;
  commitStep: () => void;
}

export function TaskEditorView({
  open,
  requestClose,
  submitting,
  pendingDraft,
  restoreDraft,
  dismissDraft,
  existing,
  remove,
  templates,
  templateRef,
  templateMenuOpen,
  setTemplateMenuOpen,
  saveAsTemplate,
  title,
  estimateInvalid,
  save,
  applyTemplate,
  starred,
  setStarred,
  setTitle,
  notesMode,
  setNotesMode,
  notes,
  setNotes,
  notesHtml,
  leaveEditor,
  close,
  Boolean,
  askQuestion,
  setAskQuestion,
  askState,
  setAskState,
  ask,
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
  repeat,
  setRepeat,
  interval,
  setInterval,
  weekdays,
  setWeekdays,
  monthlyMode,
  setMonthlyMode,
  timezone,
  nthWeekday,
  pickNthWeekday,
  series,
  patchSeries,
  excludedDays,
  nextOccurrenceDay,
  excludeDay,
  color,
  setColor,
  icon,
  setIcon,
  reminders,
  setReminders,
  tagNames,
  tags,
  setTagNames,
  tagRef,
  tagInput,
  tagMenuOpen,
  tagSuggestions,
  setTagInput,
  setTagMenuOpen,
  addTag,
  parentId,
  parentUnreadable,
  parentTitle,
  setParentId,
  setParentTitle,
  setParentUnreadable,
  dependsOn,
  setDependsOn,
  steps,
  setSteps,
  updateStep,
  ordering,
  moveStep,
  removeStep,
  stepInput,
  setStepInput,
  commitStep,
}: TaskEditorViewProps) {
  return (<Modal
      open={open}
      onClose={requestClose}
      dismissible={!submitting}
      title={existing ? t('todo.task.edit_title') : t('todo.task.new_title')}
      width={560}
      footer={(
        <div className="flex w-full items-center gap-2">
          {existing && (
            <Button variant="danger" size="sm" className="min-h-11 md:min-h-7" disabled={submitting} onClick={() => { void remove() }}>
              <Trash2 size={14} />{t('todo.action.delete')}
            </Button>
          )}
          {!existing && templates.length > 0 && (
            <Button ref={templateRef} variant="ghost" size="sm" className="min-h-11 md:min-h-7" aria-haspopup="menu" aria-expanded={templateMenuOpen} onClick={() => setTemplateMenuOpen((value) => !value)}>
              <LayoutTemplate size={14} />{t('todo.template.use')}
            </Button>
          )}
          {existing && (
            <Button variant="ghost" size="sm" className="min-h-11 md:min-h-7" disabled={submitting} onClick={() => { void saveAsTemplate() }}>
              <LayoutTemplate size={14} />{t('todo.template.save')}
            </Button>
          )}
          <span className="ml-auto" />
          <Button variant="ghost" size="sm" className="min-h-11 md:min-h-7" disabled={submitting} onClick={requestClose}>{t('todo.action.cancel')}</Button>
          <Button size="sm" className="min-h-11 md:min-h-7" loading={submitting} disabled={!title.trim() || estimateInvalid} onClick={() => { void save() }}>{submitting ? t('todo.task.saving') : t('todo.action.save')}</Button>
          <Menu
            anchor={templateRef}
            open={templateMenuOpen}
            onClose={() => setTemplateMenuOpen(false)}
            align="start"
            width={240}
            label={t('todo.template.use')}
            items={templates.map((template) => ({
              id: template.id,
              label: template.name,
              icon: <LayoutTemplate size={13} />,
              onSelect: () => {
                setTemplateMenuOpen(false)
                applyTemplate(template)
              },
            }))}
          />
        </div>
      )}
    >
      <div className="flex flex-col gap-3">
        {pendingDraft && (
          <div role="status" className="flex flex-wrap items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] px-3 py-2 text-[length:var(--text-12)] text-[var(--text-secondary)]">
            <span className="min-w-[12rem] flex-1">{t('todo.task.unsaved_found')}</span>
            <Button size="sm" className="min-h-11 md:min-h-7" disabled={submitting} onClick={restoreDraft}>{t('todo.task.restore_draft')}</Button>
            <Button variant="ghost" size="sm" className="min-h-11 md:min-h-7" disabled={submitting} onClick={dismissDraft}>{t('todo.task.dismiss_draft')}</Button>
          </div>
        )}
        <div className="flex items-start gap-2">
          <EditorIconButton
            label={starred ? t('todo.task.unstar') : t('todo.task.star')}
            active={starred}
            size="sm"
            onClick={() => setStarred((value) => !value)}
          >
            <Star size={15} className={starred ? 'text-[var(--warning)]' : 'text-[var(--text-quaternary)]'} fill={starred ? 'currentColor' : 'none'} />
          </EditorIconButton>
          <Input
            autoFocus
            value={title}
            placeholder={t('todo.task.title_label')}
            aria-label={t('todo.task.title_label')}
            onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) void save() }}
            className="flex-1"
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[length:var(--text-11)] font-medium text-[var(--text-secondary)]">{t('todo.task.notes_label')}</span>
            <Segmented
              size="sm"
              value={notesMode}
              onChange={setNotesMode}
              label={t('todo.task.notes_view')}
              options={[
                { value: 'edit', label: t('todo.action.edit') },
                { value: 'preview', label: t('common.preview') },
              ]}
            />
          </div>
          {notesMode === 'edit' ? (
            <Textarea
              value={notes}
              rows={3}
              placeholder={t('todo.task.notes_label')}
              aria-label={t('todo.task.notes_label')}
              onChange={(event) => setNotes(event.target.value)}
            />
          ) : (
            // `notesHtml` is what `renderMarkdown` sanitized, never the note text: the same hand-off
            // every chat message and preview card makes.
            <div
              role="region"
              aria-label={t('todo.task.notes_preview')}
              className="min-h-10 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-2"
            >
              {notesHtml
                ? <div className="ink-prose text-[length:var(--text-12-5)] text-[var(--text-primary)]" dangerouslySetInnerHTML={{ __html: notesHtml }} />
                : <span className="text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{t('todo.task.notes_preview_empty')}</span>}
            </div>
          )}
        </div>

        {/* Where the task came from, and the way back into a conversation about it. Both close the
            panel first: the chat tab is a different container, and a dialog left open over it would
            cover the composer the reader was just handed. */}
        {existing && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="ghost" size="sm" disabled={submitting} onClick={() => { void leaveEditor(() => { close(); startChatAboutTask(existing) }) }}>
              <Sparkles size={13} />{t('todo.task.ask_ai')}
            </Button>
            {existing.conversationId && (
              <Button variant="ghost" size="sm" disabled={submitting} onClick={() => { void leaveEditor(() => { close(); openConversationInChat(existing.conversationId!) }) }}>
                <MessagesSquare size={13} />{t('todo.task.from_chat')}
              </Button>
            )}
          </div>
        )}

        <TaskEditorAskPanel
          existing={Boolean(existing)}
          askQuestion={askQuestion}
          setAskQuestion={setAskQuestion}
          askState={askState}
          setAskState={setAskState}
          ask={ask}
        />

        {/* One column on a phone: two date pickers across 360px leave each one too narrow to read. */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <TaskEditorScheduleFields
          priority={priority}
          setPriority={setPriority}
          listId={listId}
          setListId={setListId}
          lists={lists}
          dueText={dueText}
          setDueText={setDueText}
          dueAllDay={dueAllDay}
          setDueAllDay={setDueAllDay}
          quickDates={quickDates}
          startText={startText}
          setStartText={setStartText}
          seed={seed}
          estimate={estimate}
          setEstimate={setEstimate}
          setEstimateInvalid={setEstimateInvalid}
          remind={remind}
          addPreset={addPreset}
        />
        <TaskEditorRepeatField
          repeat={repeat}
          setRepeat={setRepeat}
          interval={interval}
          setInterval={setInterval}
          weekdays={weekdays}
          setWeekdays={setWeekdays}
          monthlyMode={monthlyMode}
          setMonthlyMode={setMonthlyMode}
          timezone={timezone}
          nthWeekday={nthWeekday}
          pickNthWeekday={pickNthWeekday}
          series={series}
          patchSeries={patchSeries}
          excludedDays={excludedDays}
          nextOccurrenceDay={nextOccurrenceDay}
          excludeDay={excludeDay}
        />
        </div>

        {/* The task's own face, in the two fields that set it. Neither is required: a task that names
            neither wears its list's, which is what every row showed before a task could have one of
            its own — so the colour panel leads with "none of its own" instead of a default. */}
        <div className="flex flex-col gap-1.5">
          <span className="text-[length:var(--text-11)] font-medium text-[var(--text-secondary)]">{t('todo.task.color')}</span>
          <ColorPicker value={color} onChange={setColor} allowNone />
        </div>
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[length:var(--text-11)] font-medium text-[var(--text-secondary)]">{t('todo.task.icon')}</span>
            {icon && (
              <EditorIconButton label={t('todo.list.icon_clear')} size="sm" onClick={() => setIcon(null)}>
                <X size={12} />
              </EditorIconButton>
            )}
          </div>
          <ListIconPicker value={icon} onChange={setIcon} />
        </div>

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[length:var(--text-11)] font-medium text-[var(--text-secondary)]">{t('todo.task.reminders_label')}</span>
            <span className="text-[length:var(--text-10-5)] tabular-nums text-[var(--text-quaternary)]">
              {reminders.length}/{MAX_REMINDERS_PER_TASK}
            </span>
          </div>
          {reminders.length === 0 && (
            <span className="text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{t('todo.task.reminder_none')}</span>
          )}
          {reminders.map((at, index) => (
            <div key={`${at}-${index}`} className="flex items-center gap-1.5">
              <DatePicker
                label={t('todo.task.reminder_add')}
                value={dueValue(at, timezone)}
                withTime
                onChange={(value) => {
                  const parsed = parseLocalTime(value, timezone)
                  setReminders((current) => normalizeReminderTimes(parsed === null
                    ? current.filter((_, position) => position !== index)
                    : current.map((entry, position) => (position === index ? parsed : entry))))
                }}
              />
              <EditorIconButton
                label={t('todo.task.reminder_remove')}
                size="sm"
                onClick={() => setReminders((current) => current.filter((_, position) => position !== index))}
              >
                <X size={12} />
              </EditorIconButton>
            </div>
          ))}
          {reminders.length < MAX_REMINDERS_PER_TASK && (
            <div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  // A row has to start somewhere: the due date when there is one, otherwise an hour
                  // from now. The picker that appears is the reader's to change.
                  const fallback = parseLocalTime(dueText, timezone) ?? Date.now() + 60 * 60_000
                  setReminders((current) => normalizeReminderTimes([...current, fallback]))
                }}
              >
                <Plus size={13} />{t('todo.task.reminder_add')}
              </Button>
            </div>
          )}
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-[length:var(--text-11)] font-medium text-[var(--text-secondary)]">{t('todo.task.tags_label')}</span>
          <div className="flex flex-wrap items-center gap-1">
            {tagNames.map((name) => {
              const known = tags.find((tag) => tag.name.toLowerCase() === name.toLowerCase())
              return (
                <TagPill
                  key={name}
                  tone="tinted"
                  label={name}
                  color={known?.color ?? 'var(--text-secondary)'}
                  trailing={(
                    <button
                      type="button"
                      aria-label={`${t('todo.action.delete')} ${name}`}
                      onClick={() => setTagNames((current) => current.filter((entry) => entry !== name))}
                      /* 28px rather than the 16px glyph it replaces: a 16px × is a target a thumb misses,
                         and it was the smallest control in the panel. The negative block margin keeps
                         the pill's own height, so the row does not grow around it. */
                      className="-my-1 ml-0.5 flex size-7 items-center justify-center rounded-full text-current opacity-60 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                    >
                      <X size={11} />
                    </button>
                  )}
                />
              )
            })}
            <Input
              ref={tagRef}
              value={tagInput}
              placeholder={t('todo.task.tags_label')}
              aria-label={t('todo.task.tags_label')}
              aria-expanded={tagMenuOpen && tagSuggestions.length > 0}
              aria-haspopup="menu"
              onChange={(event) => { setTagInput(event.target.value); setTagMenuOpen(true) }}
              onFocus={() => setTagMenuOpen(true)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); addTag(); setTagMenuOpen(false) }
                if (event.key === 'Escape') setTagMenuOpen(false)
              }}
              className="w-32"
            />
            {/* The notebook's tag list, offered as the menu a `<datalist>` could not be: real rows with
                the tag's colour, reachable by keyboard, and no native popup in the middle of a dialog. */}
            <Menu
              anchor={tagRef}
              open={tagMenuOpen && tagSuggestions.length > 0}
              onClose={() => setTagMenuOpen(false)}
              align="start"
              width={200}
              label={t('todo.task.tags_label')}
              items={tagSuggestions.map((tag) => ({
                id: tag.id,
                label: tag.name,
                icon: <span className="size-2 rounded-full" style={{ backgroundColor: tag.color ?? 'var(--accent)' }} aria-hidden="true" />,
                onSelect: () => {
                  setTagNames((current) => [...current, tag.name])
                  setTagInput('')
                  setTagMenuOpen(false)
                },
              }))}
            />
          </div>
        </div>

        {/* Where this row sits in a tree. A parent gathers rows on screen and says nothing about their
            status: a child keeps its own list, dates, hours and counts, so the panel writes an id rather
            than a kind. Clearing it puts the row back at the top, which is an answer and not an absence. */}
        <div className="flex flex-col gap-1.5">
          <span className="text-[length:var(--text-11)] font-medium text-[var(--text-secondary)]">{t('todo.task.parent_label')}</span>
          {parentId === null ? (
            <span className="text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{t('todo.task.no_parent')}</span>
          ) : (
            <div className="flex min-w-0 items-center gap-2">
              <ListTree size={12} className="shrink-0 text-[var(--text-quaternary)]" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-[length:var(--text-12-5)]">
                {parentUnreadable ? t('todo.task.parent_unreadable') : parentTitle ?? t('common.loading')}
              </span>
              <EditorIconButton
                label={t('todo.task.parent_clear')}
                size="xs"
                onClick={() => setParentId(null)}
              >
                <X size={11} />
              </EditorIconButton>
            </div>
          )}
          {parentId === null && (
            <TaskFinder
              findLabel={t('todo.task.parent_find')}
              statusId="todo-parent-status"
              excludeIds={existing ? [existing.id] : []}
              onPick={(hit) => {
                setParentId(hit.id)
                setParentTitle(hit.title)
                setParentUnreadable(false)
              }}
            />
          )}
        </div>

        {/* What this row waits on. A dependency is a reason, not a filter: the blocked task stays on the
            board, in the badges and on the calendar exactly where it was, and what it gains is the ability
            to say out loud why it is still open. The finder searches the server rather than the page in
            hand, because the task worth naming is usually not one currently on screen. */}
        <div className="flex flex-col gap-1.5">
          <span className="text-[length:var(--text-11)] font-medium text-[var(--text-secondary)]">{t('todo.task.depends_label')}</span>
          {dependsOn.length === 0 && (
            <span className="text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{t('todo.task.no_depends')}</span>
          )}
          {dependsOn.map((entry) => (
            <div key={entry.id} className="flex min-w-0 items-center gap-2">
              <Link2 size={12} className="shrink-0 text-[var(--text-quaternary)]" aria-hidden="true" />
              <span className={cn('min-w-0 flex-1 truncate text-[length:var(--text-12-5)]', isTaskDone(entry.status) && 'text-[var(--text-tertiary)] line-through')}>
                {entry.title}
              </span>
              {isTaskDone(entry.status) && <span className="shrink-0 text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">{t('todo.smart.completed')}</span>}
              <EditorIconButton
                label={`${t('todo.action.delete')} ${entry.title}`}
                size="xs"
                onClick={() => setDependsOn((current) => current.filter((one) => one.id !== entry.id))}
              >
                <X size={11} />
              </EditorIconButton>
            </div>
          ))}
          <TaskFinder
            findLabel={t('todo.task.depends_find')}
            statusId="todo-depends-status"
            excludeIds={[...(existing ? [existing.id] : []), ...dependsOn.map((entry) => entry.id)]}
            onPick={(hit) => setDependsOn((current) => [...current, hit])}
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-[length:var(--text-11)] font-medium text-[var(--text-secondary)]">{t('todo.task.steps_label')}</span>
          {steps.length === 0 && <span className="text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{t('todo.task.no_steps')}</span>}
          {steps.map((step, index) => (
            <div key={step.id} className="flex items-center gap-2">
              <Checkbox
                checked={step.done}
                onChange={(done) => {
                  setSteps((current) => current.map((entry) => (entry.id === step.id ? { ...entry, done } : entry)))
                  if (existing) void updateStep(existing.id, step.id, { done })
                }}
                label={<span className={cn('block min-w-0 truncate text-[length:var(--text-12-5)]', step.done && 'text-[var(--text-tertiary)] line-through')}>{step.text}</span>}
                className="min-w-0 flex-1"
              />
              <EditorIconButton
                label={t('quickadd.move_step_up')}
                size="sm"
                disabled={index === 0 || ordering}
                onClick={() => { void moveStep(index, -1) }}
              >
                <ChevronUp size={12} />
              </EditorIconButton>
              <EditorIconButton
                label={t('quickadd.move_step_down')}
                size="sm"
                disabled={index === steps.length - 1 || ordering}
                onClick={() => { void moveStep(index, 1) }}
              >
                <ChevronDown size={12} />
              </EditorIconButton>
              <EditorIconButton
                label={t('todo.action.delete')}
                size="sm"
                onClick={() => {
                  setSteps((current) => current.filter((entry) => entry.id !== step.id))
                  if (existing) void removeStep(existing.id, step.id)
                }}
              >
                <X size={12} />
              </EditorIconButton>
            </div>
          ))}
          <div className="flex items-center gap-1.5">
            <Input
              value={stepInput}
              placeholder={t('todo.task.step_add')}
              aria-label={t('todo.task.step_add')}
              onChange={(event) => setStepInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
                event.preventDefault()
                commitStep()
              }}
            />
            <EditorIconButton label={t('todo.task.step_add')} size="sm" onClick={commitStep}>
              <Plus size={13} />
            </EditorIconButton>
          </div>
        </div>

        {existing && <TaskTimeSection key={`time-${existing.id}`} taskId={existing.id} timezone={timezone} />}
        {existing && <TaskAttachments key={`attachments-${existing.id}`} taskId={existing.id} />}
        {existing && <TaskHistory key={existing.id} taskId={existing.id} />}
      </div>
    </Modal>);
}
