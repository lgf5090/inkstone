/**
 * The to-do settings page: the zone its days are read in, the reminder a new task starts with, the
 * daily and weekly goals the statistics screen measures against, and the focus and finish-day settings
 * the time-tracking screens run on.
 *
 * The worker answers `dayEnd` and every due-date comparison from a single stored zone, because "today" is
 * a span in the reader's own day rather than something a browser can compute once it is a thousand
 * kilometres from where the reader wrote the task. That value is the account's scheduling zone — the same
 * one the assistant's automations re-schedule against — and until now it was only reachable from the
 * chat's own settings tab, which left a reader who never opens the assistant looking at a "today" that
 * begins eight hours away from their own.
 *
 * It stays one stored value rather than becoming a second, todo-shaped one: two zones for one account is
 * two answers to "what is today", and the app would have to pick which lie to show.
 *
 * The default reminder is the other value here and it is stored with the note settings, not with the
 * assistant's: it is a rule for tasks the to-do app creates, and the worker reads it when a task arrives
 * without a reminder of its own.
 */
import { useEffect, useId, useMemo, useState } from 'react'

import type { AssistantSettings, Automation } from '@shared/assistant'
import { isValidTimeZone } from '@shared/time-zone'
import { DEFAULT_TODO_FOCUS, DEFAULT_TODO_WORKDAY, TODO_FOCUS_MINUTES_RANGE, TODO_FOCUS_STRATEGIES, TODO_GOAL_RANGE, TODO_POMODORO_EVERY_RANGE, TODO_FLOWTIME_BREAK_PERCENT_RANGE, TODO_WORKDAY_ESTIMATE_RANGE } from '@shared/constants'
import { REMIND_OFFSETS, type RemindOffset } from '@shared/todos/model'
import type { TodoFocusSettings, TodoFocusStrategy, TodoWorkdaySettings } from '@shared/types'
import { t } from '../../lib/i18n'

import { todoSettingsService } from './todo-settings-service'

import { Button } from '../../components/primitives'
import { Input, Select, SettingRow, Switch } from '../../components/form'
import { LoadingBlock } from '../../components/feedback'
import { useSession } from '../../store/session'
import { FeedSettings } from './FeedSettings'
import { MailToTaskSettings } from './MailToTaskSettings'

/** The hour a daily plan starts at before the reader picks one: the same default the chat's editor offers. */
import { DEFAULT_DIGEST_TIME, TIME_OF_DAY, describeError } from './todo-settings-support'
import { OptionalCountField, CountField, SavedFiltersRow, TodoTemplatesRow, TodoImportRow, TodoShareTargetRow, TodoJsonImportRow } from './todo-settings-sections'

export function TodoSettings() {
  const [settings, setSettings] = useState<AssistantSettings | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [digest, setDigest] = useState<Automation | null>(null)
  const [digestTime, setDigestTime] = useState(DEFAULT_DIGEST_TIME)
  const [digestState, setDigestState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [digestError, setDigestError] = useState<string | null>(null)
  const [digestBusy, setDigestBusy] = useState(false)
  const zoneId = useId()
  const remindId = useId()
  const strategyId = useId()
  const digestHintId = useId()
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const defaultRemind = useSession((state) => state.settings.todo.defaultRemind)
  const singleKeyShortcuts = useSession((state) => state.settings.todo.singleKeyShortcuts !== false)
  const dailyGoal = useSession((state) => state.settings.todo.dailyGoal) ?? null
  const weeklyGoal = useSession((state) => state.settings.todo.weeklyGoal) ?? null
  // The two subgroups arrive whole from the settings merge, so the fallback only stands in for a
  // session object that predates them; the module constant keeps the selector's result stable.
  const focus = useSession((state) => state.settings.todo.focus) ?? DEFAULT_TODO_FOCUS
  const workday = useSession((state) => state.settings.todo.workday) ?? DEFAULT_TODO_WORKDAY
  const updateSettings = useSession((state) => state.updateSettings)

  useEffect(() => {
    let wanted = true
    void todoSettingsService.loadSettings()
      .then((answer) => { if (wanted) { setSettings(answer.settings); setError(null) } })
      .catch((cause: unknown) => { if (wanted) setError(describeError(cause)) })
    return () => { wanted = false }
  }, [])

  /**
   * The daily plan is the assistant's own `task_digest` routine, read as the automation it is.
   *
   * The settings page cannot keep a second schedule of its own: the worker fires the automation, and a
   * page that stored "09:00" somewhere else would be a second answer to when the digest runs. A failed
   * read is told apart from an absent routine — the switch stays disabled until the list has answered,
   * because "no digest" and "could not ask" would otherwise both look like an off switch that creates one.
   */
  const loadDigest = async (): Promise<void> => {
    setDigestState('loading')
    try {
      const { automations } = await todoSettingsService.listAutomations()
      const found = automations.find((entry) => entry.kind === 'task_digest') ?? null
      setDigest(found)
      const stored = found?.schedule.time
      if (stored && TIME_OF_DAY.test(stored)) setDigestTime(stored)
      setDigestError(null)
      setDigestState('ready')
    } catch (cause) {
      setDigestError(describeError(cause))
      setDigestState('failed')
    }
  }

  useEffect(() => {
    // Once per visit: a routine the reader edits in the chat while this page is open is re-read by the
    // retry, and a background poll here would fight that editor for no visible gain.
    void loadDigest()
  }, [])

  const zones = useMemo(() => {
    if (!settings) return [browserZone]
    const list = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [browserZone]
    // A stored zone the shipped data set does not name still has to be selectable, or saving anything
    // else would silently move the reader's day.
    return list.includes(settings.timezone) ? list : [settings.timezone, ...list]
  }, [browserZone, settings])

  async function save(timezone: string) {
    setSaving(true)
    try {
      const answer = await todoSettingsService.saveSettings({ timezone })
      setSettings(answer.settings)
      setError(null)
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setSaving(false)
    }
  }

  function saveDefaultRemind(offset: RemindOffset): void {
    updateSettings({ todo: { defaultRemind: offset === 'none' ? null : offset } })
  }

  /**
   * Writes one focus key with the rest of the subgroup around it.
   *
   * A settings patch replaces a subgroup whole rather than key by key, so a row that sent only its own
   * field would have the other five filled back in from the defaults by the merge on the way to the
   * server. The same rule holds for the two nested groups.
   */
  function saveFocus(patch: Partial<TodoFocusSettings>): void {
    updateSettings({ todo: { focus: { ...focus, ...patch } } })
  }

  function savePomodoro(patch: Partial<TodoFocusSettings['pomodoro']>): void {
    saveFocus({ pomodoro: { ...focus.pomodoro, ...patch } })
  }

  function saveFlowtime(patch: Partial<TodoFocusSettings['flowtime']>): void {
    saveFocus({ flowtime: { ...focus.flowtime, ...patch } })
  }

  function saveWorkday(patch: Partial<TodoWorkdaySettings>): void {
    updateSettings({ todo: { workday: { ...workday, ...patch } } })
  }

  /**
   * Turns the daily plan on or off on the automation the worker already fires.
   *
   * There is no digest yet — the first press creates the routine the chat's own editor would create:
   * a `task_digest` at the chosen wall time, with no model behind it. Every later press is a PATCH, so
   * the row never ends up with two routines that both notify at nine.
   */
  async function saveDigestEnabled(next: boolean): Promise<void> {
    if (!digest && !next) return
    setDigestBusy(true)
    try {
      if (!digest) {
        const answer = await todoSettingsService.createAutomation({
          name: t('settings.todo_digest'),
          kind: 'task_digest',
          message: '',
          schedule: { type: 'daily', time: digestTime },
          enabled: true,
        })
        setDigest(answer.automation)
      } else {
        const answer = await todoSettingsService.updateAutomation(digest.id, { enabled: next })
        setDigest(answer.automation)
      }
      setDigestError(null)
    } catch (cause) {
      setDigestError(describeError(cause))
    } finally {
      setDigestBusy(false)
    }
  }

  /** Writes the picked wall time as a daily schedule; the worker arms it in the account's own zone. */
  async function saveDigestTime(next: string): Promise<void> {
    setDigestTime(next)
    if (!TIME_OF_DAY.test(next) || !digest) return
    setDigestBusy(true)
    try {
      const answer = await todoSettingsService.updateAutomation(digest.id, { schedule: { type: 'daily', time: next } })
      setDigest(answer.automation)
      setDigestError(null)
    } catch (cause) {
      setDigestError(describeError(cause))
      // The field goes back to what is stored, so a refused write cannot look like a saved one.
      const stored = digest.schedule.time
      if (stored && TIME_OF_DAY.test(stored)) setDigestTime(stored)
    } finally {
      setDigestBusy(false)
    }
  }

  if (!settings && !error) return <LoadingBlock />

  return (
    <div className="flex flex-col gap-4">
      {error && (
        <div className="flex items-center justify-between gap-3 rounded-[var(--r-md)] border border-[var(--border-subtle)] px-3 py-2">
          <p className="min-w-0 text-[length:var(--text-12-5)] text-[var(--danger)]">{error}</p>
          <Button size="sm" variant="ghost" disabled={saving} onClick={() => void save(settings?.timezone ?? browserZone)}>
            {t('common.retry')}
          </Button>
        </div>
      )}
      {!error && !settings ? null : (
        <SettingRow
          title={t('assistant.settings.timezone')}
          description={settings && settings.timezone !== browserZone
            ? t('assistant.settings.timezone_use_device', { zone: browserZone })
            : t('assistant.settings.timezone_hint')}
          controlId={zoneId}
        >
          <div className="flex items-center gap-2">
            {settings && settings.timezone !== browserZone && isValidTimeZone(browserZone) && (
              <Button size="sm" variant="ghost" disabled={saving} onClick={() => void save(browserZone)}>
                {t('assistant.settings.timezone_detect')}
              </Button>
            )}
            <Select
              id={zoneId}
              value={settings?.timezone ?? browserZone}
              disabled={saving}
              onChange={(event) => void save(event.target.value)}
              className="max-w-[240px]"
            >
              {zones.map((zone) => <option key={zone} value={zone}>{zone}</option>)}
            </Select>
          </div>
        </SettingRow>
      )}
      <SettingRow
        title={t('settings.todo_digest')}
        description={(
          <div className="flex flex-col gap-1">
            <span id={digestHintId}>
              {t('settings.todo_digest_hint', { zone: settings?.timezone ?? browserZone })}
            </span>
            {digestError && <span role="alert" className="text-[var(--danger)]">{digestError}</span>}
          </div>
        )}
      >
        <div className="flex items-center gap-2">
          {digestState === 'failed' && (
            <Button size="sm" variant="ghost" disabled={digestBusy} onClick={() => void loadDigest()}>
              {t('common.retry')}
            </Button>
          )}
          <Input
            type="time"
            aria-label={t('settings.todo_digest_time')}
            aria-describedby={digestHintId}
            value={digestTime}
            disabled={digestBusy || digestState !== 'ready'}
            onChange={(event) => void saveDigestTime(event.target.value)}
            className="w-[132px]"
          />
          <Switch
            checked={digest?.enabled ?? false}
            disabled={digestBusy || digestState !== 'ready'}
            label={t('settings.todo_digest')}
            onChange={(next) => void saveDigestEnabled(next)}
          />
        </div>
      </SettingRow>
      <SettingRow
        title={t('settings.todo_default_remind')}
        description={t('settings.todo_default_remind_hint')}
        controlId={remindId}
      >
        <Select
          id={remindId}
          value={defaultRemind ?? 'none'}
          onChange={(event) => saveDefaultRemind(event.target.value as RemindOffset)}
          className="max-w-[240px]"
        >
          {REMIND_OFFSETS.map((offset) => (
            <option key={offset} value={offset}>
              {offset === 'none' ? t('settings.todo_default_remind_none') : t(`todo.remind.${offset}`)}
            </option>
          ))}
        </Select>
      </SettingRow>
      <SettingRow
        title={t('settings.todo_single_key_shortcuts')}
        description={t('settings.todo_single_key_shortcuts_hint')}
      >
        <Switch
          checked={singleKeyShortcuts}
          label={t('settings.todo_single_key_shortcuts')}
          onChange={(next) => updateSettings({ todo: { singleKeyShortcuts: next } })}
        />
      </SettingRow>
      <SettingRow
        title={t('settings.todo_goals')}
        description={t('settings.todo_goals_hint')}
      >
        <div className="flex items-center gap-2">
          <OptionalCountField
            label={t('todo.goal.daily')}
            value={dailyGoal}
            min={TODO_GOAL_RANGE[0]}
            max={TODO_GOAL_RANGE[1]}
            onChange={(value) => updateSettings({ todo: { dailyGoal: value } })}
          />
          <OptionalCountField
            label={t('todo.goal.weekly')}
            value={weeklyGoal}
            min={TODO_GOAL_RANGE[0]}
            max={TODO_GOAL_RANGE[1]}
            onChange={(value) => updateSettings({ todo: { weeklyGoal: value } })}
          />
        </div>
      </SettingRow>
      <SettingRow
        title={t('settings.todo_focus')}
        description={t('settings.todo_focus_hint')}
      >
        <Switch
          checked={focus.enabled}
          label={t('settings.todo_focus')}
          onChange={(next) => saveFocus({ enabled: next })}
        />
      </SettingRow>
      <SettingRow
        title={t('settings.todo_focus_strategy')}
        description={t('settings.todo_focus_strategy_hint')}
        controlId={strategyId}
      >
        <Select
          id={strategyId}
          value={focus.strategy}
          onChange={(event) => saveFocus({ strategy: event.target.value as TodoFocusStrategy })}
          className="max-w-[240px]"
        >
          {TODO_FOCUS_STRATEGIES.map((strategy) => (
            <option key={strategy} value={strategy}>{t(`settings.todo_focus_strategy_${strategy}`)}</option>
          ))}
        </Select>
      </SettingRow>
      <SettingRow
        title={t('settings.todo_focus_minutes')}
        description={t('settings.todo_focus_minutes_hint')}
      >
        <CountField
          label={t('settings.todo_focus_minutes')}
          value={focus.defaultMinutes}
          min={TODO_FOCUS_MINUTES_RANGE[0]}
          max={TODO_FOCUS_MINUTES_RANGE[1]}
          onChange={(value) => saveFocus({ defaultMinutes: value })}
        />
      </SettingRow>
      {/* Four lengths side by side do not fit the row's default two columns, so the controls stack
          under their own title. jsdom has no layout: this pairing is on the screenshot list. */}
      <SettingRow
        title={t('settings.todo_focus_pomodoro')}
        description={t('settings.todo_focus_pomodoro_hint')}
        className="md:flex-col md:items-stretch"
      >
        <div className="flex w-full flex-wrap items-center gap-x-4 gap-y-2">
          <CountField
            label={t('settings.todo_focus_pomodoro_work')}
            value={focus.pomodoro.work}
            min={TODO_FOCUS_MINUTES_RANGE[0]}
            max={TODO_FOCUS_MINUTES_RANGE[1]}
            onChange={(value) => savePomodoro({ work: value })}
          />
          <CountField
            label={t('settings.todo_focus_pomodoro_short')}
            value={focus.pomodoro.short}
            min={TODO_FOCUS_MINUTES_RANGE[0]}
            max={TODO_FOCUS_MINUTES_RANGE[1]}
            onChange={(value) => savePomodoro({ short: value })}
          />
          <CountField
            label={t('settings.todo_focus_pomodoro_long')}
            value={focus.pomodoro.long}
            min={TODO_FOCUS_MINUTES_RANGE[0]}
            max={TODO_FOCUS_MINUTES_RANGE[1]}
            onChange={(value) => savePomodoro({ long: value })}
          />
          <CountField
            label={t('settings.todo_focus_pomodoro_every')}
            value={focus.pomodoro.every}
            min={TODO_POMODORO_EVERY_RANGE[0]}
            max={TODO_POMODORO_EVERY_RANGE[1]}
            onChange={(value) => savePomodoro({ every: value })}
          />
        </div>
      </SettingRow>
      <SettingRow
        title={t('settings.todo_focus_flowtime')}
        description={t('settings.todo_focus_flowtime_hint')}
      >
        <div className="flex items-center gap-2">
          <Switch
            checked={focus.flowtime.breakEnabled}
            label={t('settings.todo_focus_flowtime_break')}
            onChange={(next) => saveFlowtime({ breakEnabled: next })}
          />
          <CountField
            label={t('settings.todo_focus_flowtime_percent')}
            value={focus.flowtime.breakPercentage}
            min={TODO_FLOWTIME_BREAK_PERCENT_RANGE[0]}
            max={TODO_FLOWTIME_BREAK_PERCENT_RANGE[1]}
            onChange={(value) => saveFlowtime({ breakPercentage: value })}
          />
        </div>
      </SettingRow>
      <SettingRow
        title={t('settings.todo_focus_pause_break')}
        description={t('settings.todo_focus_pause_break_hint')}
      >
        <Switch
          checked={focus.pauseTrackingDuringBreak}
          label={t('settings.todo_focus_pause_break')}
          onChange={(next) => saveFocus({ pauseTrackingDuringBreak: next })}
        />
      </SettingRow>
      <SettingRow
        title={t('settings.todo_workday_estimate')}
        description={t('settings.todo_workday_estimate_hint')}
      >
        <OptionalCountField
          label={t('settings.todo_workday_estimate')}
          value={workday.dailyEstimateMinutes}
          min={TODO_WORKDAY_ESTIMATE_RANGE[0]}
          max={TODO_WORKDAY_ESTIMATE_RANGE[1]}
          onChange={(value) => saveWorkday({ dailyEstimateMinutes: value })}
        />
      </SettingRow>
      <SettingRow
        title={t('settings.todo_finish_day')}
        description={t('settings.todo_finish_day_hint')}
      >
        <Switch
          checked={workday.finishDayEnabled}
          label={t('settings.todo_finish_day')}
          onChange={(next) => saveWorkday({ finishDayEnabled: next })}
        />
      </SettingRow>
      <SavedFiltersRow />
      <TodoTemplatesRow />
      <FeedSettings />
      <MailToTaskSettings />
      <TodoImportRow />
      <TodoJsonImportRow />
      <TodoShareTargetRow />
    </div>
  )
}
