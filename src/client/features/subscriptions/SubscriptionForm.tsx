/**
 * The form a subscription is created or corrected with.
 *
 * The order is the order a reader thinks in — what it is, what it costs, when it ends — and the expiry
 * field is the only one that is required, because a subscription whose date is unknown is not a
 * subscription this app can do anything with. The two derived affordances are what make the form worth
 * having over a JSON editor: "compute the expiry from the cycle" fills the date the reader would have
 * counted on their fingers, and the line under it says what that date means in days and in the lunar
 * calendar when that is switched on.
 */
import { useId, useMemo, useState, type ReactElement } from 'react'
import { Calculator, Plus, Sparkles } from 'lucide-react'
import { t } from '../../lib/i18n'
import { Button } from '../../components/primitives'
import { Field, Input, Select, Switch, Textarea } from '../../components/form'
import { Modal } from '../../components/overlay'
import { DatePicker } from '../../components/date-picker'
import { formatAmount, periodUnitKey } from '@shared/subscriptions/format'
import { addLunarPeriod, lunar2solar, solar2lunar } from '@shared/subscriptions/lunar'
import { addCalendarPeriodInTimezone, formatDateInputInTimezone, getTimezoneDateParts, getTimestampForTimezoneParts, parseDateInputInTimezone } from '@shared/subscriptions/time'
import {
  labelNamesOf,
  PERIOD_UNITS,
  PERIOD_VALUE_MAX,
  NEW_RULE_DRAFT,
  PRESET_RULE_DRAFTS,
  RULES_LIMIT,
  type CurrencyCode,
  type PeriodUnit,
  type ReminderRuleInput,
  type SubscriptionDetail,
  type SubscriptionInput,
  type SubscriptionMode,
} from '@shared/subscriptions/model'
import { CurrencySelect } from './currency-flag'
import { SERVICE_TEMPLATES, type ServiceTemplate } from '@shared/subscriptions/templates'
import { LabelGlyph, LabelStylePicker, useLabelIdentity } from './label-identity'
import { LunarDateButton } from './LunarDateButton'
import { ReminderRuleRow } from './ReminderRuleRow'
import { useSubscriptions } from './store'

interface Draft {
  name: string
  customType: string
  category: string
  amount: string
  currency: CurrencyCode
  startDate: string
  expiryDate: string
  periodValue: string
  periodUnit: PeriodUnit
  subscriptionMode: SubscriptionMode
  useLunar: boolean
  isActive: boolean
  autoRenew: boolean
  notes: string
  trialEndsAt: string
  paymentMethod: string
  managementUrl: string
  pausedUntil: string
  fixedTerm: boolean
  introPrice: string
  rules: ReminderRuleInput[]
}

function draftOf(detail: SubscriptionDetail | null, timezone: string): Draft {
  const today = formatDateInputInTimezone(Date.now(), timezone)
  if (!detail) {
    return {
      name: '',
      customType: '',
      category: '',
      amount: '',
      currency: 'CNY',
      startDate: today,
      expiryDate: '',
      periodValue: '1',
      periodUnit: 'month',
      subscriptionMode: 'cycle',
      useLunar: false,
      isActive: true,
      autoRenew: true,
      notes: '',
      trialEndsAt: '',
      paymentMethod: '',
      managementUrl: '',
      pausedUntil: '',
      fixedTerm: false,
      introPrice: '',
      rules: PRESET_RULE_DRAFTS.map((rule) => ({ ...rule })),
    }
  }
  const { item } = detail
  return {
    name: item.name,
    customType: item.customType,
    category: item.category,
    amount: item.amount === null ? '' : String(item.amount),
    currency: item.currency,
    startDate: item.startDate ? formatDateInputInTimezone(item.startDate, timezone) : '',
    expiryDate: formatDateInputInTimezone(item.expiryDate, timezone),
    periodValue: String(item.periodValue),
    periodUnit: item.periodUnit,
    subscriptionMode: item.subscriptionMode,
    useLunar: item.useLunar,
    isActive: item.isActive,
    autoRenew: item.autoRenew,
    notes: item.notes,
    trialEndsAt: item.trialEndsAt ? formatDateInputInTimezone(item.trialEndsAt, timezone) : '',
    paymentMethod: item.paymentMethod,
    managementUrl: item.managementUrl,
    pausedUntil: item.pausedUntil ? formatDateInputInTimezone(item.pausedUntil, timezone) : '',
    fixedTerm: item.fixedTerm,
    introPrice: item.introPrice === null ? '' : String(item.introPrice),
    // Carried with their ids so the worker replaces this set rather than appending a second copy of it.
    rules: detail.rules.map((rule) => ({ ...rule })),
  }
}

export function SubscriptionForm({
  open,
  detail,
  timezone,
  categories,
  types,
  saving,
  onClose,
  onSubmit,
}: {
  open: boolean
  detail: SubscriptionDetail | null
  timezone: string
  categories: readonly string[]
  types: readonly string[]
  saving: boolean
  onClose: () => void
  onSubmit: (input: SubscriptionInput) => Promise<boolean>
}): ReactElement {
  const [draft, setDraft] = useState<Draft>(() => draftOf(detail, timezone))
  const formId = useId()
  const [touched, setTouched] = useState(false)
  // Which template was applied, so the form can say out loud which two labels it chose on the reader's
  // behalf. Nothing is remembered about the amount, because nothing is chosen about it.
  const [used, setUsed] = useState<ServiceTemplate | null>(null)

  const applyTemplate = (template: ServiceTemplate): void => {
    setDraft((current) => ({
      ...current,
      name: template.name,
      customType: t(template.typeKey),
      category: t(template.categoryKey),
      periodValue: String(template.periodValue),
      periodUnit: template.periodUnit,
    }))
    setUsed(template)
  }

  const set = <K extends keyof Draft>(key: K, value: Draft[K]): void => setDraft(current => ({ ...current, [key]: value }))

  const nameInvalid = touched && !draft.name.trim()
  const expiryInvalid = touched && !draft.expiryDate
  const trialBeforeStart = Boolean(draft.trialEndsAt && draft.startDate && draft.trialEndsAt < draft.startDate)

  const hint = useMemo(() => {
    if (!draft.expiryDate) return ''
    const parsed = parseDateInputInTimezone(draft.expiryDate, timezone)
    if (!Number.isFinite(parsed)) return ''
    const parts = getTimezoneDateParts(parsed, timezone)
    const lunar = draft.useLunar ? solar2lunar(parts.year, parts.month, parts.day) : null
    const days = Math.round((getTimestampForTimezoneParts(parts, timezone) - Date.now()) / 86_400_000)
    return [lunar ? lunar.fullStr : '', t(days < 0 ? 'subscriptions.status.days_overdue' : 'subscriptions.status.days_left', { count: Math.abs(days) })]
      .filter(Boolean)
      .join(' · ')
  }, [draft.expiryDate, draft.useLunar, timezone])

  const computeExpiry = (): void => {
    const start = draft.startDate ? parseDateInputInTimezone(draft.startDate, timezone).getTime() : Date.now()
    const value = Math.max(1, Math.trunc(Number(draft.periodValue) || 1))
    const unit = draft.periodUnit
    let next: number
    if (draft.useLunar) {
      const parts = getTimezoneDateParts(start, timezone)
      const lunar = solar2lunar(parts.year, parts.month, parts.day)
      const shifted = lunar ? addLunarPeriod(lunar, value, unit) : null
      const solar = shifted ? lunar2solar(shifted) : null
      next = solar ? getTimestampForTimezoneParts(solar, timezone) : start
    } else {
      next = addCalendarPeriodInTimezone(start, value, unit, timezone).getTime()
    }
    set('expiryDate', formatDateInputInTimezone(next, timezone))
  }

  const submit = async (): Promise<void> => {
    setTouched(true)
    if (!draft.name.trim() || !draft.expiryDate) return
    const ok = await onSubmit({
      name: draft.name.trim(),
      customType: draft.customType.trim(),
      category: draft.category.trim(),
      amount: draft.amount === '' ? null : Number(draft.amount),
      currency: draft.currency,
      startDate: draft.startDate || null,
      expiryDate: draft.expiryDate,
      periodValue: Math.max(1, Math.trunc(Number(draft.periodValue) || 1)),
      periodUnit: draft.periodUnit,
      subscriptionMode: draft.subscriptionMode,
      useLunar: draft.useLunar,
      isActive: draft.isActive,
      autoRenew: draft.autoRenew,
      notes: draft.notes.trim(),
      trialEndsAt: draft.trialEndsAt || null,
      paymentMethod: draft.paymentMethod.trim(),
      managementUrl: draft.managementUrl.trim(),
      pausedUntil: draft.pausedUntil || null,
      fixedTerm: draft.fixedTerm,
      introPrice: draft.introPrice === '' ? null : Number(draft.introPrice),
      reminderRules: draft.rules,
    })
    if (ok) onClose()
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={detail ? t('subscriptions.edit') : t('subscriptions.add')}
      width={640}
      bodyClassName="px-4 py-3"
      footer={(
        <div className="flex w-full items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-1.5 text-[length:var(--text-11-5)] text-[var(--text-secondary)]">
              <Switch checked={draft.isActive} onChange={(next) => set('isActive', next)} label={t('subscriptions.detail.toggle_on')} />
              {t('subscriptions.detail.toggle_on')}
            </label>
            <label className="flex items-center gap-1.5 text-[length:var(--text-11-5)] text-[var(--text-secondary)]">
              <Switch checked={draft.autoRenew} onChange={(next) => set('autoRenew', next)} label={t('subscriptions.detail.auto_renew')} />
              {t('subscriptions.detail.auto_renew')}
            </label>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={onClose}>{t('subscriptions.cancel')}</Button>
            <Button variant="primary" type="submit" form={formId} loading={saving}>{t('subscriptions.save')}</Button>
          </div>
        </div>
      )}
    >
      <form
        id={formId}
        onSubmit={(event) => { event.preventDefault(); void submit() }}
        className="space-y-4"
      >
        <section className="space-y-2.5">
          <h3 className="text-[length:var(--text-11)] font-medium uppercase tracking-wide text-[var(--text-quaternary)]">{t('subscriptions.form.section_basic')}</h3>
          {/* Only when nothing is being corrected: a template overwrites the name, the two labels and the
              cycle, which is a helpful thing to do to a blank form and a destructive one to do to a plan
              that already exists. */}
          {!detail && (
            <div data-service-template="">
              <Field label={t('subscriptions.form.template')} hint={t('subscriptions.form.template_hint')}>
                <Select
                  value=""
                  onChange={(event) => {
                    const picked = SERVICE_TEMPLATES.find((template) => template.name === event.target.value)
                    if (picked) applyTemplate(picked)
                  }}
                >
                  <option value="">{t('subscriptions.form.template_placeholder')}</option>
                  {SERVICE_TEMPLATES.map((template) => (
                    <option key={template.name} value={template.name}>{template.name}</option>
                  ))}
                </Select>
              </Field>
              {used && (
                <p className="mt-1 text-[length:var(--text-11)] leading-relaxed text-[var(--text-quaternary)]">
                  {t('subscriptions.form.template_used', {
                    name: used.name,
                    type: t(used.typeKey),
                    category: t(used.categoryKey),
                  })}
                </p>
              )}
            </div>
          )}
          <Field label={t('subscriptions.form.name')} required hint={nameInvalid ? t('subscriptions.form.required') : undefined}>
            <Input
              value={draft.name}
              invalid={nameInvalid}
              placeholder={t('subscriptions.form.name_placeholder')}
              onChange={(event) => set('name', event.target.value)}
              autoFocus
            />
          </Field>
          <div className="grid grid-cols-2 gap-2.5">
            <Field label={t('subscriptions.form.type')}>
              <div className="flex items-center gap-1.5">
                <Input
                  className="min-w-0 flex-1"
                  value={draft.customType}
                  list="subscriptions-type-options"
                  aria-label={t('subscriptions.form.type')}
                  placeholder={t('subscriptions.form.type_placeholder')}
                  onChange={(event) => set('customType', event.target.value)}
                />
                <LabelStylePicker
                  kind="type"
                  name={draft.customType}
                  onPick={(style) => void useSubscriptions.getState().setLabelStyle('type', draft.customType, style)}
                />
              </div>
            </Field>
            <Field label={t('subscriptions.detail.category')}>
              <Input
                value={draft.category}
                list="subscriptions-category-options"
                placeholder={t('subscriptions.form.category_placeholder')}
                onChange={(event) => set('category', event.target.value)}
              />
            </Field>
          </div>
          {/* A category is a pile of tags, so the face of "video / music" is two faces and one picker cannot
              answer which it is editing. The type — always one label — gets its picker inline; here the
              reader sees what each tag will look like and sets it from the manager. */}
          <LabelTokenRow value={draft.category} />
          {/* The suggestions live outside the fields: a `Field` holding two children becomes a group, and a
              group names itself instead of naming the input inside it. */}
          <datalist id="subscriptions-type-options">
            {types.map((type) => <option key={type} value={type} />)}
          </datalist>
          <datalist id="subscriptions-category-options">
            {categories.map((category) => <option key={category} value={category} />)}
          </datalist>
        </section>

        <section className="space-y-2.5">
          <h3 className="text-[length:var(--text-11)] font-medium uppercase tracking-wide text-[var(--text-quaternary)]">{t('subscriptions.form.section_cost')}</h3>
          <div className="grid grid-cols-[1fr_120px] gap-2.5">
            <Field label={t('subscriptions.form.amount')}>
              <Input
                type="number"
                min={0}
                step="0.01"
                inputMode="decimal"
                value={draft.amount}
                placeholder="0.00"
                onChange={(event) => set('amount', event.target.value)}
              />
            </Field>
            <Field label={t('subscriptions.form.currency')}>
              <CurrencySelect value={draft.currency} onChange={(code) => set('currency', code)} />
            </Field>
          </div>
          {/* A trial is the one subscription that quietly becomes a bill, so the date it turns is worth a
              field of its own rather than a note the reminder engine cannot read. */}
          <Field label={t('subscriptions.form.trial_ends')} hint={t('subscriptions.form.trial_ends_hint')}>
            <DatePicker
              label={t('subscriptions.form.trial_ends')}
              value={draft.trialEndsAt}
              onChange={(date) => set('trialEndsAt', date)}
              timezone={timezone}
            />
          </Field>
          {trialBeforeStart && (
            <p role="status" className="text-[length:var(--text-11)] leading-relaxed text-[var(--warning)]">
              {t('subscriptions.form.trial_before_start')}
            </p>
          )}
          <Field label={t('subscriptions.form.payment_method')}>
            <Input value={draft.paymentMethod} maxLength={80} onChange={(event) => set('paymentMethod', event.target.value)} />
          </Field>
          <Field label={t('subscriptions.form.management_url')} hint={t('subscriptions.form.management_url_hint')}>
            <Input type="url" value={draft.managementUrl} maxLength={2048} onChange={(event) => set('managementUrl', event.target.value)} placeholder="https://" />
          </Field>
          <Field label={t('subscriptions.form.intro_price')} hint={t('subscriptions.form.intro_price_hint')}>
            <Input type="number" min={0} step="0.01" inputMode="decimal" value={draft.introPrice} onChange={(event) => set('introPrice', event.target.value)} />
          </Field>
          <Field label={t('subscriptions.form.paused_until')} hint={t('subscriptions.form.paused_until_hint')}>
            <DatePicker label={t('subscriptions.form.paused_until')} value={draft.pausedUntil} onChange={(date) => set('pausedUntil', date)} timezone={timezone} />
          </Field>
          <label className="flex items-center gap-1.5 text-[length:var(--text-11-5)] text-[var(--text-secondary)]">
            <Switch checked={draft.fixedTerm} onChange={(next) => set('fixedTerm', next)} label={t('subscriptions.form.fixed_term')} />
            {t('subscriptions.form.fixed_term')}
          </label>
        </section>

        <section className="space-y-2.5">
          <h3 className="text-[length:var(--text-11)] font-medium uppercase tracking-wide text-[var(--text-quaternary)]">{t('subscriptions.form.section_cycle')}</h3>
          <div className="grid grid-cols-2 gap-2.5">
            <Field label={t('subscriptions.form.period_value')}>
              <Input
                type="number"
                min={1}
                max={PERIOD_VALUE_MAX}
                value={draft.periodValue}
                onChange={(event) => set('periodValue', event.target.value)}
              />
            </Field>
            <Field label={t('subscriptions.form.period_unit')}>
              <Select value={draft.periodUnit} onChange={(event) => set('periodUnit', event.target.value as PeriodUnit)}>
                {PERIOD_UNITS.map((unit) => <option key={unit} value={unit}>{t(periodUnitKey(unit))}</option>)}
              </Select>
            </Field>
          </div>
          <Field label={t('subscriptions.detail.mode')}>
            <Select value={draft.subscriptionMode} onChange={(event) => set('subscriptionMode', event.target.value as SubscriptionMode)}>
              <option value="cycle">{t('subscriptions.detail.mode_cycle')}</option>
              <option value="reset">{t('subscriptions.detail.mode_reset')}</option>
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-2.5">
            <Field label={t('subscriptions.detail.start')}>
              <DatePicker label={t('subscriptions.detail.start')} value={draft.startDate} onChange={(date) => set('startDate', date)} timezone={timezone} />
            </Field>
            <Field label={t('subscriptions.detail.expiry')} required hint={expiryInvalid ? t('subscriptions.form.required') : hint}>
              <div className="flex items-center gap-1.5">
                <DatePicker
                  className="min-w-0 flex-1"
                  label={t('subscriptions.detail.expiry')}
                  value={draft.expiryDate}
                  invalid={expiryInvalid}
                  onChange={(date) => set('expiryDate', date)}
                  timezone={timezone}
                />
                {/* The other half of this row: a birthday or an anniversary is remembered by its lunar date
                    for half the accounts this serves, and the solar picker has no way to ask for one. */}
                <LunarDateButton value={draft.expiryDate} onPick={(date) => set('expiryDate', date)} />
              </div>
            </Field>
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="secondary" icon={<Calculator size={13} />} onClick={computeExpiry}>
              {t('subscriptions.form.calculate_expiry')}
            </Button>
            <label className="flex items-center gap-1.5 text-[length:var(--text-11-5)] text-[var(--text-secondary)]">
              <Switch checked={draft.useLunar} onChange={(next) => set('useLunar', next)} label={t('subscriptions.form.use_lunar')} />
              {t('subscriptions.form.use_lunar')}
            </label>
            {draft.amount !== '' && (
              <span className="ml-auto text-[length:var(--text-11)] tabular-nums text-[var(--text-quaternary)]">
                {formatAmount(Number(draft.amount), draft.currency)}
              </span>
            )}
          </div>
        </section>

        <section className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[length:var(--text-11)] font-medium uppercase tracking-wide text-[var(--text-quaternary)]">{t('subscriptions.rules.title')}</h3>
            <div className="flex items-center gap-1">
              <Button
                size="sm"
                variant="ghost"
                icon={<Sparkles size={12} />}
                title={t('subscriptions.rules.preset_hint')}
                onClick={() => set('rules', PRESET_RULE_DRAFTS.map((rule) => ({ ...rule })))}
              >
                {t('subscriptions.rules.preset')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={<Plus size={12} />}
                disabled={draft.rules.length >= RULES_LIMIT}
                onClick={() => set('rules', [...draft.rules, { ...NEW_RULE_DRAFT }])}
              >
                {t('subscriptions.rules.add')}
              </Button>
            </div>
          </div>
          {/* The plan is edited here rather than only afterwards: a reader who knows a service wants a
              week's notice should not have to save it, open it, and then fix the four rules the app
              guessed for them. */}
          {draft.rules.length === 0 ? (
            <p className="px-1 py-1 text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{t('subscriptions.rules.empty')}</p>
          ) : (
            <ul className="space-y-0.5">
              {draft.rules.map((rule, index) => (
                <ReminderRuleRow
                  key={rule.id ?? index}
                  rule={rule}
                  onPatch={(patch) => set('rules', draft.rules.map((entry, position) => position === index ? { ...entry, ...patch } : entry))}
                  onRemove={() => set('rules', draft.rules.filter((_, position) => position !== index))}
                />
              ))}
            </ul>
          )}
          {draft.rules.length >= RULES_LIMIT && (
            <p className="px-1 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{t('subscriptions.rules.limit', { max: RULES_LIMIT })}</p>
          )}
        </section>

        <Field label={t('subscriptions.form.notes')}>
          <Textarea rows={3} value={draft.notes} placeholder={t('subscriptions.form.notes_placeholder')} onChange={(event) => set('notes', event.target.value)} />
        </Field>
      </form>
    </Modal>
  )
}

/**
 * What the typed categories will look like, one chip per tag.
 *
 * Quiet when there is nothing to show: this is a confirmation that a two-tag value landed as
 * two tags rather than one name with a slash in it, which is the mistake the registry used to bake in.
 */
function LabelTokenRow({ value }: { value: string }): ReactElement | null {
  const identityOf = useLabelIdentity()
  const tokens = labelNamesOf(value, 'category')
  if (!tokens.length) return null
  return (
    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
      {tokens.map((token) => {
        const identity = identityOf('category', token)
        return (
          <span
            key={token}
            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[length:var(--text-11)]"
            style={{ color: identity.color, background: `color-mix(in oklab, ${identity.color} 14%, transparent)` }}
          >
            <LabelGlyph identity={identity} label={token} size={10} />
            {token}
          </span>
        )
      })}
    </div>
  )
}
