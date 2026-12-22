import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2 } from 'lucide-react'
import type { AssistantKeyProbe, AssistantKeyRotation, AssistantProvider } from '@shared/assistant'
import type { KeyBalance, ProviderBalanceAnswer } from '@shared/provider-balance'
import { t } from '../../lib/i18n'
import { api } from '../../lib/api'

import { Tooltip } from '../../components/overlay'
import { cn } from '../../lib/cn'

import { BALANCE_FAILED_COUNT } from './request-log-keys'

export const REVEAL_MS = 15_000

/**
 * Where one key sits in the order a turn walks the ring.
 *
 * The first place is marked rather than numbered: "1" reads as a rank a key earned, and this is a turn
 * order that changes every time one of them answers. The rest keep their number, which is what a reader
 * checks after a key starts resting.
 */
export function TurnOrder({ entry }: { entry: AssistantKeyRotation | undefined }) {
  if (!entry) return null
  if (entry.position === 1) {
    return (
      <Tooltip label={t('assistant.keys.next_mark')} side="top">
        <span className="flex shrink-0 items-center gap-1 rounded-full bg-[color-mix(in_oklab,var(--success)_14%,transparent)] px-1.5 text-[length:var(--text-10-5)] text-[var(--success)]">
          <span className="size-1 rounded-full bg-[var(--success)]" aria-hidden />
          {t('assistant.keys.next')}
        </span>
      </Tooltip>
    )
  }
  if (entry.modelBlocked) {
    return (
      <Tooltip label={t('assistant.keys.blocked_model')} side="top">
        <span className="shrink-0 tabular text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">#{entry.position}</span>
      </Tooltip>
    )
  }
  return <span className="shrink-0 tabular text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">#{entry.position}</span>
}

/** When a key last answered, in the reader's own words rather than as a timestamp. */
export function lastUsed(at: number | null): string {
  if (!at) return t('assistant.keys.never_used')
  return new Date(at).toLocaleString()
}

/**
 * What a balance is worth saying, in one of five sentences.
 *
 * Written out rather than assembled from the reason, because a key built at runtime is a key nobody can
 * find with a search and the translation gate cannot see either.
 */
export function balanceWords(reading: KeyBalance): string {
  if (reading.ok) {
    return t('assistant.balance.amount', {
      amount: reading.amount.toLocaleString(undefined, { maximumFractionDigits: 3 }),
      currency: reading.currency,
    })
  }
  switch (reading.reason) {
    case 'unauthorized': return t('assistant.balance.unauthorized')
    case 'unreachable': return t('assistant.balance.unreachable')
    case 'unsupported': return t('assistant.balance.unsupported')
    case 'unreadable': return t('assistant.balance.unreadable')
  }
}

/**
 * One key's wallet, worn by the row that owns it.
 *
 * The number is short and the question behind it is not: with three keys on a provider, the only way a reader
 * can tell whose balance they are looking at is the row it sits in, so the tooltip names that row out loud —
 * the label they gave it and the last four characters. A failed reading is shown in the same place rather
 * than hidden, because "this vendor refused this key" is worth knowing about that key.
 */
export function BalanceChip({ reading, name }: { reading: KeyBalance | undefined, name: string }) {
  if (!reading) return null
  return (
    <Tooltip label={t('assistant.balance.tip', { key: name, hint: reading.keyHint })} side="top">
      <span
        className={cn(
          'flex shrink-0 items-center gap-1 tabular text-[length:var(--text-10-5)]',
          reading.ok
            ? 'text-[var(--text-secondary)]'
            : 'rounded-full bg-[color-mix(in_oklab,var(--danger)_14%,transparent)] px-1.5 font-medium text-[var(--danger)]',
        )}
      >
        {!reading.ok && <AlertTriangle size={10} aria-hidden />}
        {balanceWords(reading)}
      </span>
    </Tooltip>
  )
}

/**
 * What the last probe said about one key, and why.
 *
 * Three words, not two. "Cannot tell" is a real answer — a limit, an outage or a timeout says nothing
 * about the credential — and the tooltip carries the reason, because a badge has room for one word and
 * the reader's next move depends on which one it is.
 */
export function ProbeBadge({ probe }: { probe: AssistantKeyProbe | undefined }) {
  if (!probe) return null
  const words = probe.outcome === 'passed'
    ? t('assistant.keys.probe_passed')
    : probe.outcome === 'failed'
      ? t('assistant.keys.probe_failed')
      : t('assistant.keys.probe_unknown')
  const reason = probe.reason ? t(`assistant.keys.probe_reason.${probe.reason}`) : ''
  // The round-trip of a passing probe is the only number here worth a reader's attention: it is how two
  // working keys are told apart when one of them is slower than the other.
  const latency = probe.outcome === 'passed' && probe.latencyMs !== null
    ? ` ${t('assistant.keys.probe_latency', { ms: probe.latencyMs })}`
    : ''
  return (
    <Tooltip label={`${words}${reason ? ` · ${reason}` : ''} · ${lastUsed(probe.probedAt)}`} side="top">
      <span
        className={cn(
          'flex shrink-0 items-center gap-1 tabular text-[length:var(--text-10-5)]',
          probe.outcome === 'passed'
            ? 'text-[var(--text-secondary)]'
            : probe.outcome === 'failed'
              ? 'rounded-full bg-[color-mix(in_oklab,var(--danger)_14%,transparent)] px-1.5 font-medium text-[var(--danger)]'
              : 'text-[var(--text-quaternary)]',
        )}
      >
        {probe.outcome === 'failed' && <AlertTriangle size={10} aria-hidden />}
        {probe.outcome === 'passed' && <CheckCircle2 size={10} className="text-[var(--success)]" aria-hidden />}
        {words}{latency}
      </span>
    </Tooltip>
  )
}

/** The name a chip has to say out loud: the row's own words, never its secret. */
export function keyName(reading: KeyBalance): string {
  if (!reading.keyId) return t('assistant.keys.primary')
  return reading.label || t('assistant.keys.unnamed')
}

/**
 * What one provider's keys are worth, held by the card that owns them.
 *
 * The readings are asked with the card rather than with the panel because the reader wants the number while
 * deciding which provider to look at — but one owner still matters: the header chips and the rows below
 * show the same facts, and asking twice would put two numbers beside each other that could disagree.
 */
export interface ProviderWallet {
  balances: ProviderBalanceAnswer | null
  problem: string | null
  busy: boolean
  reload: () => Promise<void>
}

export function useProviderBalances(provider: AssistantProvider): ProviderWallet {
  const [balances, setBalances] = useState<ProviderBalanceAnswer | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const reload = useCallback(async () => {
    setBusy(true)
    setProblem(null)
    try {
      setBalances(await api.assistant.providerBalance(provider.id))
    } catch (error) {
      setBalances(null)
      setProblem(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }, [provider.id])

  useEffect(() => {
    void reload()
  }, [reload])

  return { balances, problem, busy, reload }
}

/**
 * What the card is worth, worn by its header.
 *
 * Only the readings that answered are shown here: a refusal needs a sentence to be honest about itself, and
 * the header has no room for one — the rows in the ring below carry those. A provider that reports nothing
 * shows nothing, which is the same silence as a wallet this vendor will not talk about, and the expanded
 * ring is where that gets said out loud.
 */
export function WalletChips({ wallet }: { wallet: ProviderWallet }) {
  const readings = wallet.balances?.readings ?? []
  const readable = readings.filter((entry): entry is KeyBalance & { ok: true } => entry.ok)
  const failed = readings.length - readable.length
  if (readable.length === 0 && failed === 0) return null
  // The failure marker is a plain span, not a Tooltip chip: the header states plainly how many reads
  // failed, with the same danger colour and icon a failed probe badge uses.
  return (
    <div className="flex min-w-0 shrink-0 flex-wrap items-center justify-end gap-x-2">
      {readable.map((reading) => (
        <BalanceChip key={reading.keyId || 'own'} reading={reading} name={keyName(reading)} />
      ))}
      {failed > 0 && (
        <span className="flex shrink-0 items-center gap-1 rounded-full bg-[color-mix(in_oklab,var(--danger)_14%,transparent)] px-1.5 font-medium text-[length:var(--text-10-5)] text-[var(--danger)]">
          <AlertTriangle size={10} aria-hidden />
          {t(BALANCE_FAILED_COUNT, { count: failed })}
        </span>
      )}
    </div>
  )
}
