/** Todo editor recurrence rule and recurrence sequence fields. */
import { X } from 'lucide-react'
import { t } from '../../lib/i18n'
import { Button } from '../../components/primitives'
import { Checkbox, Input, Field } from '../../components/form'
import { SelectMenu } from '../../components/select-menu'
import { DatePicker } from '../../components/date-picker'
import { localDate } from '@shared/assistant-time'
import {
  MAX_REPEAT_COUNT,
  MAX_REPEAT_INTERVAL,
  MIN_REPEAT_COUNT,
  MIN_REPEAT_INTERVAL,
  REPEAT_FREQUENCIES,
  type RepeatFrequency,
  type RepeatMonthlyMode,
} from '@shared/todos/model'
import { NTH_CHOICES, NTH_LABELS, WEEKDAY_CHOICES, countOrNull, endOfLocalDay } from './task-editor-support'
import type { RepeatSeries } from './task-editor-support'

interface NthWeekday {
  year: number
  month: number
  nth: number
  weekday: number
  hour: number
  minute: number
  timed: boolean
}

interface TaskEditorRepeatFieldProps {
  repeat: 'none' | RepeatFrequency
  setRepeat: (value: 'none' | RepeatFrequency) => void
  interval: number
  setInterval: (value: number) => void
  weekdays: number[]
  setWeekdays: (updater: (current: number[]) => number[]) => void
  monthlyMode: RepeatMonthlyMode
  setMonthlyMode: (value: RepeatMonthlyMode) => void
  timezone: string
  nthWeekday: NthWeekday
  pickNthWeekday: (nth: number, weekday?: number) => void
  series: RepeatSeries
  patchSeries: (patch: Partial<RepeatSeries>) => void
  excludedDays: string[]
  nextOccurrenceDay: string | null
  excludeDay: (day: string) => void
}

export function TaskEditorRepeatField({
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
}: TaskEditorRepeatFieldProps) {
  return (
      <Field label={t('todo.task.repeat_label')}>
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-1.5">
            <SelectMenu
              className="flex-1"
              label={t('todo.task.repeat_label')}
              value={repeat}
              onChange={(next) => setRepeat(next as 'none' | RepeatFrequency)}
              options={[
                { value: 'none', label: t('todo.repeat.none') },
                ...REPEAT_FREQUENCIES.map((entry) => ({ value: entry, label: t(`todo.repeat.${entry}`) })),
              ]}
            />
            {repeat !== 'none' && (
              <Input
                type="number"
                min={MIN_REPEAT_INTERVAL}
                max={MAX_REPEAT_INTERVAL}
                value={interval}
                aria-label={t('todo.repeat.every', { count: interval, unit: '' })}
                onChange={(event) => setInterval(Number(event.target.value) || 1)}
                className="w-16"
              />
            )}
          </div>
          {/* No day picked is the plain "every N weeks" rhythm; picking days narrows it to those
              days, which is what "every Monday, Wednesday and Friday" is. */}
          {repeat === 'weekly' && (
            <div role="group" aria-label={t('todo.repeat.weekdays')} className="flex flex-wrap items-center gap-1">
              {WEEKDAY_CHOICES.map((choice) => {
                const active = weekdays.includes(choice.day)
                return (
                  <button
                    key={choice.day}
                    type="button"
                    aria-pressed={active}
                    aria-label={t(choice.label)}
                    onClick={() => setWeekdays((current) => (active
                      ? current.filter((day) => day !== choice.day)
                      : [...current, choice.day]))}
                    className="flex size-9 items-center justify-center rounded-[var(--r-sm)] border border-[var(--border-subtle)] text-[length:var(--text-11)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] aria-pressed:border-[var(--accent)] aria-pressed:bg-[var(--accent-soft)] aria-pressed:text-[var(--accent-on-soft)] md:size-7"
                  >
                    {t(choice.label)}
                  </button>
                )
              })}
            </div>
          )}
          {repeat === 'monthly' && (
            <SelectMenu
              label={t('todo.repeat.monthly_mode')}
              value={monthlyMode}
              onChange={(next) => setMonthlyMode(next as RepeatMonthlyMode)}
              options={[
                { value: 'day', label: t('todo.repeat.monthly_day') },
                { value: 'lastDay', label: t('todo.repeat.last_day') },
                { value: 'nthWeekday', label: t('todo.repeat.nth_weekday') },
              ]}
            />
          )}
          {repeat === 'monthly' && monthlyMode === 'nthWeekday' && (
            // The rule reads its position off the due date, so these two controls move that date
            // rather than storing a third answer: picking "the 3rd Friday" makes the task owed on
            // the 3rd Friday, and every month after it lands on the same one.
            <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <SelectMenu
                  className="w-auto min-w-[96px]"
                  label={t('todo.repeat.nth')}
                  value={String(nthWeekday.nth)}
                  onChange={(next) => pickNthWeekday(Number(next))}
                  options={NTH_CHOICES.map((entry) => ({ value: String(entry), label: t(NTH_LABELS[entry]) }))}
                />
                <div role="group" aria-label={t('todo.repeat.weekdays')} className="flex flex-wrap items-center gap-1">
                  {WEEKDAY_CHOICES.map((choice) => (
                    <button
                      key={choice.day}
                      type="button"
                      aria-pressed={choice.day === nthWeekday.weekday}
                      aria-label={t(choice.label)}
                      onClick={() => pickNthWeekday(nthWeekday.nth, choice.day)}
                      className="flex size-9 items-center justify-center rounded-[var(--r-sm)] border border-[var(--border-subtle)] text-[length:var(--text-11)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] aria-pressed:border-[var(--accent)] aria-pressed:bg-[var(--accent-soft)] aria-pressed:text-[var(--accent-on-soft)] md:size-7"
                    >
                      {t(choice.label)}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
          {repeat !== 'none' && (
            // The series around the rhythm: how often comes from the four controls above, how long
            // is set here. A reader who asks for "every Monday for six weeks" sets both, and the
            // two are stored in the one rule the server replaces whole.
            <div
              role="group"
              aria-label={t('todo.repeat.series')}
              className="flex flex-col gap-1.5 border-t border-[var(--border-subtle)] pt-1.5"
            >
              <span className="text-[length:var(--text-11)] font-medium text-[var(--text-secondary)]">
                {t('todo.repeat.series')}
              </span>
              <div className="flex items-center gap-1.5">
                <DatePicker
                  className="flex-1"
                  label={t('todo.repeat.until')}
                  value={series.untilAt != null ? localDate(series.untilAt, timezone) : ''}
                  onChange={(value) => patchSeries({ untilAt: endOfLocalDay(value, timezone) })}
                />
                <Input
                  type="number"
                  min={MIN_REPEAT_COUNT}
                  max={MAX_REPEAT_COUNT}
                  value={series.count ?? ''}
                  aria-label={t('todo.repeat.count')}
                  onChange={(event) => patchSeries({ count: countOrNull(event.target.value) })}
                  className="w-16"
                />
              </div>
              <Checkbox
                checked={series.fromCompletionDate === true}
                onChange={(next) => patchSeries({ fromCompletionDate: next })}
                label={t('todo.repeat.from_completion')}
              />
              <Checkbox
                checked={series.paused === true}
                onChange={(next) => patchSeries({ paused: next })}
                label={t('todo.repeat.paused')}
              />
              <div className="flex flex-col gap-1">
                <span className="text-[length:var(--text-11)] font-medium text-[var(--text-secondary)]">
                  {t('todo.repeat.excluded_label')}
                </span>
                {!excludedDays.length && (
                  <span className="text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">
                    {t('todo.repeat.excluded_none')}
                  </span>
                )}
                {!!excludedDays.length && (
                  <div role="group" aria-label={t('todo.repeat.excluded_label')} className="flex flex-wrap items-center gap-1">
                    {excludedDays.map((day) => (
                      <button
                        key={day}
                        type="button"
                        aria-label={t('todo.repeat.excluded_remove', { day })}
                        onClick={() => patchSeries({ excludedDays: excludedDays.filter((entry) => entry !== day) })}
                        className="flex h-7 items-center gap-1 rounded-[var(--r-sm)] border border-[var(--border-subtle)] px-1.5 text-[length:var(--text-11)] tabular-nums text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                      >
                        {day}
                        <X size={11} />
                      </button>
                    ))}
                  </div>
                )}
                {nextOccurrenceDay && (
                  <Button variant="ghost" size="sm" onClick={() => excludeDay(nextOccurrenceDay)}>
                    {t('todo.repeat.skip_next')}
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>
      </Field>
  )
}
