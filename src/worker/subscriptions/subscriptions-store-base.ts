/** Shared D1 state and domain contracts for SubscriptionsStore. */
import type { LabelEntry, LabelKind, SubscriptionDetail, SubscriptionExpiryPage, SubscriptionItem, SubscriptionInput, ReminderRule, ReminderRuleInput, RenewOptions } from '@shared/subscriptions/model'
import { type BulkAction } from '@shared/subscriptions/model'
import type { CreateManyOutcome, ItemRow, PaidTotals, PaymentRow, RuleRow, StoreContext } from './subscriptions-store-support'
export abstract class SubscriptionsStoreBase {

  protected static labelTable(kind: LabelKind): 'sub_type' | 'sub_category' {
    return kind === 'type' ? 'sub_type' : 'sub_category'
  }

  constructor(
    protected readonly db: D1Database,
    readonly userId: string,
  ) {}
  abstract list(context: StoreContext, view?: 'live' | 'trash', options?: { paymentTotals?: boolean }): Promise<SubscriptionItem[]>;

  abstract searchRows(context: StoreContext, query: string, limit: number): Promise<SubscriptionItem[]>;
  abstract listExpiring(context: StoreContext, day: string, limit?: number, cursor?: string): Promise<SubscriptionExpiryPage>;
  abstract get(id: string, context: StoreContext): Promise<SubscriptionDetail | null>;
  abstract create(input: SubscriptionInput, context: StoreContext): Promise<SubscriptionDetail>;
  abstract createMany(inputs: readonly SubscriptionInput[], context: StoreContext): Promise<CreateManyOutcome>;
  abstract createStatementsFor(id: string, input: SubscriptionInput, context: StoreContext, now: number): D1PreparedStatement[];
  abstract update(id: string, input: SubscriptionInput, context: StoreContext): Promise<SubscriptionDetail | null>;
  abstract trash(id: string, context: StoreContext): Promise<boolean>;
  abstract restore(id: string, context: StoreContext): Promise<SubscriptionDetail | null>;
  abstract purge(id: string): Promise<boolean>;
  abstract emptyTrash(): Promise<number>;
  abstract bulk(ids: readonly string[], action: BulkAction, options?: { category?: string }): Promise<number>;
  abstract trashCount(): Promise<number>;
  abstract setActive(id: string, isActive: boolean, context: StoreContext): Promise<SubscriptionDetail | null>;
  abstract renew(id: string, options: RenewOptions, context: StoreContext): Promise<SubscriptionDetail | null>;
  abstract autoRenew(id: string, context: StoreContext): Promise<SubscriptionItem | null>;
    abstract addRefund(id: string, input: { date: string; amount: number; currency?: string; note: string }, context: StoreContext): Promise<SubscriptionDetail | null>;
  abstract updatePayment(id: string, paymentId: string, patch: { date?: string; amount?: number; currency?: string; note?: string }, context: StoreContext): Promise<SubscriptionDetail | null>;
  abstract deletePayment(id: string, paymentId: string, context: StoreContext): Promise<SubscriptionDetail | null>;
  abstract replaceRules(id: string, rules: readonly ReminderRuleInput[]): Promise<ReminderRule[] | null>;
  abstract addRule(id: string, input: ReminderRuleInput): Promise<'not_found' | 'limit' | ReminderRule>;
  abstract updateRule(id: string, ruleId: string, patch: ReminderRuleInput): Promise<ReminderRule | null>;
  abstract acknowledgeRule(id: string, ruleId: string, context: StoreContext): Promise<ReminderRule | null>;
  abstract clearAcknowledgementsStatement(subscriptionId: string): D1PreparedStatement;
  abstract deleteRule(id: string, ruleId: string): Promise<boolean>;
  abstract listLabels(kind: LabelKind): Promise<LabelEntry[]>;
  abstract registerLabels(kind: LabelKind, raw: string | null | undefined): Promise<void>;
  abstract labelInsertStatements(kind: LabelKind, raws: ReadonlyArray<string | null | undefined>, now: number): D1PreparedStatement[];
  abstract renameLabel(kind: LabelKind, from: string, to: string): Promise<boolean>;
  abstract setLabelStyle(kind: LabelKind, name: string, style: { icon?: string | null; color?: string | null }): Promise<LabelEntry | null>;
  abstract removeLabel(kind: LabelKind, name: string): Promise<boolean>;
  abstract allPayments(): Promise<Array<{ subscriptionId: string; paidAt: number; amount: number; currency: string; note: string; periodCount: number }>>;
  abstract itemRow(id: string): Promise<ItemRow | null>;
  abstract paymentRows(id: string): Promise<PaymentRow[]>;
  abstract ruleRows(id: string): Promise<RuleRow[]>;
  abstract insertRuleStatement(subscriptionId: string, rule: ReminderRule): D1PreparedStatement;
  abstract toItem(row: ItemRow, context: StoreContext, now: number, paid: PaidTotals | undefined, rules: ReminderRule[]): SubscriptionItem;
  abstract resolveExpiry(input: SubscriptionInput, context: StoreContext, now: number): number;
  abstract addLunarPeriods(from: number, value: number, unit: 'day' | 'week' | 'month' | 'year', timezone: string): number;
}
