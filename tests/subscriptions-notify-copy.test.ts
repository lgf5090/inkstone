import { describe, expect, it } from 'vitest'
import { EN_US_SUBSCRIPTIONS_NOTIFY } from '../src/shared/locales/en-US-subscriptions-notify'
import { ZH_CN_SUBSCRIPTIONS_NOTIFY } from '../src/shared/locales/zh-CN-subscriptions-notify'
import { DEFAULT_SETTINGS, type SubscriptionItem } from '../src/shared/subscriptions/model'
import { solar2lunar } from '../src/shared/subscriptions/lunar'
import { describeTimezone, fill, notifyCopy } from '../src/shared/subscriptions/notify-copy'
import { buildNotificationBody, subjectOf } from '../src/worker/subscriptions/notify-content'

const placeholders = (value: string): string[] => [...value.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!).sort()

describe('the notification catalog', () => {
  it('has the same keys in both languages', () => {
    expect(Object.keys(ZH_CN_SUBSCRIPTIONS_NOTIFY).sort()).toEqual(Object.keys(EN_US_SUBSCRIPTIONS_NOTIFY).sort())
  })

  it('has the same placeholders in both languages', () => {
    for (const [key, value] of Object.entries(EN_US_SUBSCRIPTIONS_NOTIFY)) {
      if (typeof value !== 'string') continue
      const twin = (ZH_CN_SUBSCRIPTIONS_NOTIFY as Record<string, unknown>)[key]
      expect(typeof twin).toBe('string')
      expect(placeholders(twin as string)).toEqual(placeholders(value))
    }
  })

  it('names the same time zones in both languages', () => {
    expect(Object.keys(ZH_CN_SUBSCRIPTIONS_NOTIFY.zoneNames).sort())
      .toEqual(Object.keys(EN_US_SUBSCRIPTIONS_NOTIFY.zoneNames).sort())
  })
})

describe('copy helpers', () => {
  it('picks the catalog the account asked for', () => {
    expect(notifyCopy('en-US').title).toBe(EN_US_SUBSCRIPTIONS_NOTIFY.title)
    expect(notifyCopy('zh-CN').title).toBe(ZH_CN_SUBSCRIPTIONS_NOTIFY.title)
    expect(notifyCopy(undefined).title).toBe(ZH_CN_SUBSCRIPTIONS_NOTIFY.title)
  })

  it('fills a count and drops an unknown key', () => {
    expect(fill('Due in {count} days', { count: 3 })).toBe('Due in 3 days')
    expect(fill('{missing}', {})).toBe('')
  })

  it('names a zone with its offset', () => {
    expect(describeTimezone(notifyCopy('en-US'), 'Asia/Shanghai')).toBe('China Standard Time (UTC+8)')
    expect(describeTimezone(notifyCopy('en-US'), 'Mars/Olympus')).toBe('Mars/Olympus (UTC+0)')
  })
})

describe('the notification body', () => {
  const item = (): SubscriptionItem => ({
    id: 'sub-1',
    name: 'Trial plan',
    customType: 'software',
    category: 'work',
    amount: 60,
    currency: 'CNY',
    startDate: '2026-12-19',
    expiryDate: '2027-01-10T00:00:00+08:00',
    periodValue: 1,
    periodUnit: 'month',
    subscriptionMode: 'cycle',
    useLunar: true,
    isActive: true,
    autoRenew: true,
    notes: '',
    lastPaymentDate: null,
    trialEndsAt: '2026-12-26T00:00:00+08:00',
    paymentMethod: '',
    managementUrl: '',
    pausedUntil: null,
    fixedTerm: false,
    introPrice: null,
    deletedAt: null,
    createdAt: '2026-12-19T00:00:00+08:00',
    updatedAt: '2026-12-19T00:00:00+08:00',
    daysRemaining: 18,
    hoursRemaining: 0,
    trialDaysRemaining: 3,
    nextReminderAt: null,
    paymentCount: 0,
    paidByCurrency: [],
  })

  it('writes the lunar date of a trial reminder from the trial end, not the billing expiry', () => {
    const trialEnd = '2026-12-26T00:00:00+08:00'
    const subject = subjectOf(item(), 3, 0, trialEnd, { type: 'before_trial_end', value: 3, unit: 'days', repeatInterval: null })
    const body = buildNotificationBody([subject], { ...DEFAULT_SETTINGS, showLunar: true, timezone: 'Asia/Shanghai' })
    const trialLunar = solar2lunar(2026, 12, 26)
    const expiryLunar = solar2lunar(2027, 1, 10)
    expect(trialLunar).not.toBeNull()
    expect(expiryLunar).not.toBeNull()
    expect(body.content).toContain(trialLunar!.fullStr)
    expect(body.content).not.toContain(expiryLunar!.fullStr)
  })
})
