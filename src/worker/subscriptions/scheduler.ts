/**
 * The due-driven sweep: who is due, who has already been told, and what actually went out.
 *
 * It runs on every cron fire, but the first query only returns accounts with an expired auto-renewal or a
 * reminder inside its lead window. One-shot rules claim by local day; expired repeats keep their hourly
 * interval. A claim is only taken once a channel exists, and is released when every delivery fails, so a
 * window that could not deliver is still open on the next tick. Routine minutes write nothing, while an
 * hourly heartbeat preserves a visible scheduler status.
 *
 * Each candidate account is swept inside its own try, so one broken configuration cannot stop the others,
 * and a thrown sweep always writes the error line a reader needs to diagnose stopped reminders.
 */
import type { ReminderRule, SubscriptionItem, SubscriptionSettings } from '@shared/subscriptions/model'
import { hourIsOpen } from '@shared/subscriptions/model'
import { shouldFire } from '@shared/subscriptions/reminder-engine'
import { MS_PER_HOUR, getDaysBetween, getNowInTimezone, localDayKey, localHourKey } from '@shared/subscriptions/time'
import type { Env } from '../env'
import { dispatch } from './channels'
import { buildDigestBody, buildNotificationBody, subjectOf, type NotifySubject } from './notify-content'
import { writeNotifyLog, writeScheduleLog } from './logs'
import { enabledChannels, dueDigestAccounts, loadSettings, markDigestSent } from './settings'
import { SubscriptionsStore, type StoreContext } from './store'

export interface SweepResult {
  accounts: number
  renewed: number
  matched: number
  deduped: number
  sent: number
  failed: number
  digested: number
}

interface Candidate {
  item: SubscriptionItem
  rule: ReminderRule
  daysRemaining: number
  hoursRemaining: number
  targetDate: string
}

const CANDIDATE_GRACE_MS = 2 * 86_400_000
const MAX_ERROR_STACK_LINES = 20

function errorDetail(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (!(error instanceof Error) || !error.stack) return message
  return [message, ...error.stack.split(/\r?\n/).slice(0, MAX_ERROR_STACK_LINES)].join('\n')
}

function notifyLogDetail(channelDetail: string, ready: readonly Candidate[]): string {
  if (ready.length <= 1) return channelDetail
  return JSON.stringify({
    candidates: ready.map(({ item, rule }) => ({ subscriptionId: item.id, ruleId: rule.id })),
    channelDetail,
  })
}

export async function sweepSubscriptions(env: Env, now = Date.now()): Promise<SweepResult> {
  const result: SweepResult = { accounts: 0, renewed: 0, matched: 0, deduped: 0, sent: 0, failed: 0, digested: 0 }
  const [due, digestUsers] = await Promise.all([
    env.DB.prepare(`
    SELECT DISTINCT i.user_id
      FROM sub_item i
     WHERE i.deleted_at IS NULL AND i.is_active = 1
       AND (i.paused_until IS NULL OR i.paused_until <= ?1)
       AND (
         (i.auto_renew = 1 AND i.expiry_date <= ?1)
         OR (i.trial_ends_at IS NOT NULL AND i.trial_ends_at <= ?1
           AND NOT EXISTS (
             SELECT 1 FROM sub_payment p
              WHERE p.user_id = i.user_id AND p.subscription_id = i.id
                AND p.id = 'trial:' || i.id || ':' || i.trial_ends_at
           ))
         OR EXISTS (
           SELECT 1 FROM sub_reminder_rule r
            WHERE r.user_id = i.user_id AND r.subscription_id = i.id AND r.enabled = 1
              AND (
                (r.kind = 'after_expiry' AND i.expiry_date <= ?1)
                OR (r.kind = 'before_trial_end' AND i.trial_ends_at > ?2 AND i.trial_ends_at <= ?1 + CASE r.unit WHEN 'hours' THEN r.value * 3600000 ELSE r.value * 86400000 END + 86400000
                  AND NOT EXISTS (
                    SELECT 1 FROM sub_payment p
                     WHERE p.user_id = i.user_id AND p.subscription_id = i.id
                       AND p.id = 'trial:' || i.id || ':' || i.trial_ends_at
                  ))
                OR (r.kind = 'on_expiry' AND i.expiry_date > ?2 AND i.expiry_date <= ?1 + 86400000)
                OR (r.kind = 'before_expiry' AND i.expiry_date > ?2 AND i.expiry_date <= ?1 + CASE r.unit WHEN 'hours' THEN r.value * 3600000 ELSE r.value * 86400000 END + 86400000)
              )
           )
         )
  `).bind(now, now - CANDIDATE_GRACE_MS).all<{ user_id: string }>(),
    dueDigestAccounts(env.DB, now),
  ])
  const userIds = [...new Set([...due.results.map((row) => row.user_id), ...digestUsers])]
  for (const userId of userIds) {
    result.accounts++
    try {
      const tally = await sweepAccount(env, userId, now, digestUsers.includes(userId))
      result.renewed += tally.renewed
      result.matched += tally.matched
      result.deduped += tally.deduped
      result.sent += tally.sent
      result.failed += tally.failed
      result.digested += tally.digested
    } catch (error) {
      await writeScheduleLog(env.DB, userId, {
        startedAt: now,
        finishedAt: Date.now(),
        timezone: 'UTC',
        hour: '00',
        hours: [],
        inWindow: false,
        checkedCount: 0,
        matchedCount: 0,
        dedupedCount: 0,
        sentCount: 0,
        renewedCount: 0,
        status: 'error',
        reason: error instanceof Error ? error.message : String(error),
        detail: errorDetail(error),
      })
    }
  }
  return result
}

interface AccountTally {
  renewed: number
  matched: number
  deduped: number
  sent: number
  failed: number
  digested: number
}

async function sweepAccount(env: Env, userId: string, now: number, digestDue: boolean): Promise<AccountTally> {
  const settings = await loadSettings(env.DB, userId)
  const store = new SubscriptionsStore(env.DB, userId)
  const context: StoreContext = { timezone: settings.timezone, notificationHours: settings.notificationHours, paymentLimit: settings.paymentHistoryLimit, now }

  const items = await store.list(context, 'live', { paymentTotals: false })
  let renewed = 0
  const current: SubscriptionItem[] = []
  for (const item of items) {
    if (item.isActive && (item.autoRenew || (item.fixedTerm && item.trialEndsAt !== null)) && (item.daysRemaining < 0 || (item.trialEndsAt !== null && Date.parse(item.trialEndsAt) <= now))) {
      const next = await store.autoRenew(item.id, context)
      if (next) {
        renewed++
        current.push(next)
        continue
      }
    }
    current.push(item)
  }

  const lastFires = await recentFireTimes(env.DB, userId)
  const nowDate = new Date(now)
  const nowIso = nowDate.toISOString()
  const clock = getNowInTimezone(settings.timezone, nowDate)
  let digested = 0
  if (digestDue && clock.hourString === String(settings.digestHour).padStart(2, '0')) {
    digested = await sendDigest(env, userId, settings, current, now)
  }

  let checked = 0
  let matched = 0
  const candidates: Candidate[] = []
  for (const item of current) {
    if (!item.isActive || (item.pausedUntil !== null && Date.parse(item.pausedUntil) > now)) continue
    checked++
    const expiry = Date.parse(item.expiryDate)
    if (!Number.isFinite(expiry)) continue
    const daysDiff = getDaysBetween(now, expiry, settings.timezone)
    const hoursDiff = (expiry - now) / MS_PER_HOUR
    const trialEnd = item.trialEndsAt === null ? null : Date.parse(item.trialEndsAt)
    const trialDaysDiff = trialEnd === null || !Number.isFinite(trialEnd) ? undefined : getDaysBetween(now, trialEnd, settings.timezone)
    const trialHoursDiff = trialEnd === null || !Number.isFinite(trialEnd) ? undefined : (trialEnd - now) / MS_PER_HOUR
    for (const rule of item.reminderRules ?? []) {
      const lastFireAt = lastFires.get(`${item.id}:${rule.id}`)
      const decision = shouldFire(rule, {
        daysDiff,
        hoursDiff,
        trialDaysDiff,
        trialHoursDiff,
        lastFireAt: lastFireAt === undefined ? null : new Date(lastFireAt).toISOString(),
        nowIso,
      })
      if (!decision.fire) continue
      matched++
      const isTrialRule = rule.type === 'before_trial_end'
      candidates.push({
        item,
        rule,
        daysRemaining: isTrialRule ? trialDaysDiff! : daysDiff,
        hoursRemaining: isTrialRule ? trialHoursDiff! : hoursDiff,
        targetDate: isTrialRule ? item.trialEndsAt! : item.expiryDate,
      })
    }
  }

  const base = {
    startedAt: now,
    finishedAt: Date.now(),
    timezone: settings.timezone,
    hour: clock.hourString,
    hours: settings.notificationHours,
    checkedCount: checked,
    renewedCount: renewed,
  }

  if (!hourIsOpen(settings.notificationHours, clock.hourString)) {
    if (renewed > 0 || await shouldWriteHeartbeat(env.DB, userId, now)) {
      await writeScheduleLog(env.DB, userId, {
        ...base,
        finishedAt: Date.now(),
        inWindow: false,
        matchedCount: matched,
        dedupedCount: 0,
        sentCount: 0,
        status: 'skipped',
        reason: `Hour ${clock.hourString} is outside the notification window`,
        detail: '',
      })
    }
    return { renewed, matched, deduped: 0, sent: 0, failed: 0, digested }
  }

  const channels = await enabledChannels(env, env.DB, userId)
  if (channels.length === 0) {
    if (renewed > 0 || await shouldWriteHeartbeat(env.DB, userId, now)) {
      await writeScheduleLog(env.DB, userId, {
        ...base,
        finishedAt: Date.now(),
        inWindow: true,
        matchedCount: matched,
        dedupedCount: 0,
        sentCount: 0,
        status: 'skipped',
        reason: candidates.length > 0 ? 'No notification channel is enabled' : 'No reminder rule came due this hour',
        detail: '',
      })
    }
    return { renewed, matched, deduped: 0, sent: 0, failed: 0, digested }
  }

  const claimed: Array<{ candidate: Candidate; key: string }> = []
  let deduped = 0
  for (const candidate of candidates) {
    const key = candidate.rule.type === 'after_expiry' ? localHourKey(settings.timezone, nowDate) : localDayKey(settings.timezone, nowDate)
    if (await claim(env.DB, userId, candidate, key, now)) claimed.push({ candidate, key })
    else deduped++
  }
  const ready = claimed.map((entry) => entry.candidate)

  if (ready.length === 0) {
    if (matched > deduped || renewed > 0 || await shouldWriteHeartbeat(env.DB, userId, now)) {
      await writeScheduleLog(env.DB, userId, {
        ...base,
        finishedAt: Date.now(),
        inWindow: true,
        matchedCount: matched,
        dedupedCount: deduped,
        sentCount: 0,
        status: 'skipped',
        reason: matched > 0
          ? `Matched ${matched} rule(s), all already claimed in this hour`
          : 'No reminder rule came due this hour',
        detail: '',
      })
    }
    return { renewed, matched, deduped, sent: 0, failed: 0, digested }
  }

  ready.sort((left, right) => left.daysRemaining - right.daysRemaining)
  const subjects: NotifySubject[] = ready.map((candidate) => subjectOf(
    candidate.item,
    candidate.daysRemaining,
    candidate.hoursRemaining,
    candidate.targetDate,
    {
      type: candidate.rule.type,
      value: candidate.rule.value,
      unit: candidate.rule.unit,
      repeatInterval: candidate.rule.repeatInterval,
    },
  ))
  const body = buildNotificationBody(subjects, settings, now)
  const primary = ready[0]!

  const delivered = await dispatch(
    {
      title: body.title,
      content: body.content,
      subscriptionId: primary.item.id,
      metadata: {
        tags: ready.map((candidate) => candidate.item.name),
        daysRemaining: primary.daysRemaining,
        ruleType: primary.rule.type,
        ruleValue: primary.rule.value,
      },
    },
    channels,
    { timezone: settings.timezone, locale: settings.locale, now },
    { env, userId },
  )

  if (delivered.successCount === 0) {
    for (const entry of claimed) await releaseClaim(env.DB, userId, entry)
  }

  for (const outcome of delivered.results) {
    await writeNotifyLog(env.DB, userId, {
      subscriptionId: primary.item.id,
      ruleId: primary.rule.id,
      channel: outcome.channel,
      status: outcome.success ? 'success' : 'failed',
      title: body.title,
      body: body.content,
      error: outcome.error ?? '',
      detail: notifyLogDetail(outcome.detail ?? '', ready),
    })
  }

  await writeScheduleLog(env.DB, userId, {
    ...base,
    finishedAt: Date.now(),
    inWindow: true,
    matchedCount: matched,
    dedupedCount: deduped,
    sentCount: delivered.successCount,
    status: delivered.failedCount > 0 && delivered.successCount === 0 ? 'error' : 'ok',
    reason: delivered.attempted > 0
      ? `Sent to ${delivered.attempted} channel(s): ${delivered.successCount} succeeded, ${delivered.failedCount} failed`
      : 'No notification channel is enabled',
    detail: `${describeCandidates(ready)}\n${JSON.stringify(delivered.results.map((outcome) => ({ channel: outcome.channel, ok: outcome.success, error: outcome.error ?? '' })))}`,
  })

  return { renewed, matched, deduped, sent: delivered.successCount, failed: delivered.failedCount, digested }
}

/**
 * Claim one delivery for this hour.
 *
 * The insert is the lock: `INSERT OR IGNORE` on a primary key of (account, subscription, rule, hour)
 * either takes the row or finds it taken, and the answer is the same across two isolates racing on the
 * same tick. A read followed by a write would let both see nothing and both send.
 */
async function claim(db: D1Database, userId: string, candidate: Candidate, hourKey: string, now: number): Promise<boolean> {
  const result = await db.prepare(
    `INSERT OR IGNORE INTO sub_notify_dedupe (user_id, subscription_id, rule_id, hour_key, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5)`,
  ).bind(userId, candidate.item.id, candidate.rule.id, hourKey, now).run()
  return (result.meta.changes ?? 0) > 0
}

async function releaseClaim(db: D1Database, userId: string, entry: { candidate: Candidate; key: string }): Promise<void> {
  await db.prepare(
    `DELETE FROM sub_notify_dedupe WHERE user_id = ?1 AND subscription_id = ?2 AND rule_id = ?3 AND hour_key = ?4`,
  ).bind(userId, entry.candidate.item.id, entry.candidate.rule.id, entry.key).run()
}

async function sendDigest(env: Env, userId: string, settings: SubscriptionSettings, items: readonly SubscriptionItem[], now: number): Promise<number> {
  const nowDate = new Date(now)
  const dayKey = localDayKey(settings.timezone, nowDate)
  const parts = getNowInTimezone(settings.timezone, nowDate).parts
  const weekday = new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay()
  const weekStart = new Date(Date.UTC(parts.year, parts.month - 1, parts.day - (weekday === 0 ? 6 : weekday - 1))).toISOString().slice(0, 10)
  const key = settings.digest === 'weekly' ? weekStart : dayKey
  const ruleId = `digest:${settings.digest}`
  const base = {
    startedAt: now, finishedAt: 0, timezone: settings.timezone, hour: String(settings.digestHour).padStart(2, '0'),
    hours: settings.notificationHours, inWindow: true, checkedCount: items.length, matchedCount: 0, dedupedCount: 0,
    sentCount: 0, renewedCount: 0,
  }
  const channels = await enabledChannels(env, env.DB, userId)
  if (channels.length === 0) {
    await writeScheduleLog(env.DB, userId, {
      ...base,
      finishedAt: Date.now(),
      status: 'skipped',
      reason: 'Digest has no enabled notification channel',
      detail: '',
    })
    return 0
  }
  const claimed = await env.DB.prepare(
    `INSERT OR IGNORE INTO sub_notify_dedupe (user_id, subscription_id, rule_id, hour_key, created_at)
     VALUES (?1, '', ?2, ?3, ?4)`,
  ).bind(userId, ruleId, key, now).run()
  if ((claimed.meta.changes ?? 0) === 0) return 0
  const body = buildDigestBody(items, settings, now)
  const delivered = await dispatch(
    { title: body.title, content: body.content, metadata: { tags: ['digest'] } },
    channels,
    { timezone: settings.timezone, locale: settings.locale, now },
    { env, userId },
  )
  for (const outcome of delivered.results) {
    await writeNotifyLog(env.DB, userId, {
      subscriptionId: '', ruleId, channel: outcome.channel,
      status: outcome.success ? 'success' : 'failed',
      title: body.title, body: body.content, error: outcome.error ?? '', detail: outcome.detail ?? '',
    })
  }
  if (delivered.successCount === 0) {
    await env.DB.prepare(
      `DELETE FROM sub_notify_dedupe WHERE user_id = ?1 AND subscription_id = '' AND rule_id = ?2 AND hour_key = ?3`,
    ).bind(userId, ruleId, key).run()
  } else {
    await markDigestSent(env.DB, userId, settings, now)
  }
  await writeScheduleLog(env.DB, userId, {
    ...base,
    finishedAt: Date.now(),
    sentCount: delivered.successCount,
    status: delivered.successCount === 0 ? 'error' : 'ok',
    reason: `Digest sent to ${delivered.attempted} channel(s): ${delivered.successCount} succeeded, ${delivered.failedCount} failed`,
    detail: JSON.stringify(delivered.results.map((outcome) => ({ channel: outcome.channel, ok: outcome.success, error: outcome.error ?? '' }))),
  })
  return delivered.successCount > 0 ? 1 : 0
}

async function shouldWriteHeartbeat(db: D1Database, userId: string, now: number): Promise<boolean> {
  const row = await db.prepare(`SELECT started_at FROM sub_schedule_log WHERE user_id = ?1 ORDER BY started_at DESC LIMIT 1`)
    .bind(userId).first<{ started_at: number }>()
  return !row || now - row.started_at >= 3_600_000
}

async function recentFireTimes(db: D1Database, userId: string): Promise<Map<string, number>> {
  const { results } = await db.prepare(
    `SELECT subscription_id, rule_id, MAX(created_at) AS last
       FROM sub_notify_dedupe WHERE user_id = ?1 GROUP BY subscription_id, rule_id`,
  ).bind(userId).all<{ subscription_id: string; rule_id: string; last: number }>()
  return new Map(results.map((row) => [`${row.subscription_id}:${row.rule_id}`, row.last]))
}

function describeCandidates(ready: readonly Candidate[]): string {
  return JSON.stringify(ready.map((candidate) => ({
    subscriptionId: candidate.item.id,
    name: candidate.item.name,
    ruleId: candidate.rule.id,
    ruleType: candidate.rule.type,
    ruleValue: candidate.rule.value,
    daysRemaining: candidate.daysRemaining,
  })))
}

/** The settings a caller needs to explain a schedule, exposed for the diagnostics panel. */
export function describeWindow(settings: SubscriptionSettings, now = Date.now()): { hour: string; open: boolean } {
  const clock = getNowInTimezone(settings.timezone, new Date(now))
  return { hour: clock.hourString, open: hourIsOpen(settings.notificationHours, clock.hourString) }
}
