import { useEffect, useMemo, useRef, useState } from 'react'
import { ShieldCheck, ShieldAlert } from 'lucide-react'
import type { DecryptedAccount } from '@shared/tools/password/types'
import { t } from '../../../lib/i18n'
import { Empty } from '../../../components/feedback'
import { Button } from '../../../components/primitives'
import { useUi } from '../../../store/ui'
import { usePasswordVaultStore } from './store'
import { analyzeVault } from './utils/health'
import { breachCount } from './utils/breach'

/** One request per distinct password, and the server allows 60 per ten minutes. */
const BREACH_CHECK_LIMIT = 50

/** Small parallel window: fast enough to finish in seconds without tripping the server budget. */
const BREACH_CONCURRENCY = 3

/** Long health lists start folded so a 10k-row vault does not mount thousands of buttons at once. */
const HEALTH_SECTION_PREVIEW = 50

const SECTIONS = [
  { key: 'weak', labelKey: 'tools.password.health.weak', tone: 'text-[var(--danger)]' },
  { key: 'reused', labelKey: 'tools.password.health.reused', tone: 'text-[var(--warning)]' },
  {
    key: 'stale',
    labelKey: 'tools.password.health.stale',
    tone: 'text-[var(--warning)]',
    hintKey: 'tools.password.health.stale_hint',
  },
  { key: 'incomplete', labelKey: 'tools.password.health.incomplete', tone: 'text-[var(--text-secondary)]' },
  { key: 'totpUnreadable', labelKey: 'tools.password.health.totp_unreadable', tone: 'text-[var(--danger)]' },
  { key: 'decryptUnreadable', labelKey: 'tools.password.health.decrypt_unreadable', tone: 'text-[var(--danger)]' },
] as const

/**
 * What the vault looks like from the inside: weak, repeated, old and half-filled credentials.
 *
 * Everything is computed from the decrypted rows the module already keeps in memory, so this view
 * costs one pass over the list and sends nothing anywhere.
 */
export function PasswordHealthView() {
  const accounts = usePasswordVaultStore((s) => s.accounts)
  const decryptedAccounts = usePasswordVaultStore((s) => s.decryptedAccounts)
  const setSelectedAccountId = usePasswordVaultStore((s) => s.setSelectedAccountId)
  const setActiveView = usePasswordVaultStore((s) => s.setActiveView)
  const toast = useUi((s) => s.toast)
  const ensureAllAccounts = usePasswordVaultStore((s) => s.ensureAllAccounts)

  // Health is a statement about the whole vault, so the first page is not enough. Wait until every
  // decryption chunk has been published before presenting counts, otherwise a big vault shows
  // "healthy" just because the remaining rows were not decrypted yet.
  const [loadingAll, setLoadingAll] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  useEffect(() => {
    let cancelled = false
    setLoadingAll(true)
    setLoadFailed(false)
    void ensureAllAccounts()
      .then(() => {
        if (!cancelled) setLoadingAll(false)
      })
      .catch(() => {
        if (!cancelled) {
          setLoadingAll(false)
          setLoadFailed(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [ensureAllAccounts])

  const rows = useMemo(
    () =>
      accounts
        .map((account) => decryptedAccounts[account.id])
        .filter((account): account is DecryptedAccount => Boolean(account)),
    [accounts, decryptedAccounts],
  )
  const health = useMemo(() => analyzeVault(rows), [rows])

  const [breach, setBreach] = useState<{
    status: 'idle' | 'running' | 'done' | 'failed'
    checked: number
    total: number
    truncated: boolean
    remaining: number
    hits: DecryptedAccount[]
  }>({ status: 'idle', checked: 0, total: 0, truncated: false, remaining: 0, hits: [] })
  const [expandedSections, setExpandedSections] = useState<Set<string>>(new Set())
  const breachRunRef = useRef(0)
  const breachCacheRef = useRef<Map<string, number>>(new Map())

  const openAccount = (id: string) => {
    setSelectedAccountId(id)
    setActiveView('all')
  }

  /**
   * Checks distinct passwords in a small parallel window. Everything stays local except the
   * five-character prefix of each password's SHA-1; a failed lookup stops the run with a toast
   * and leaves the rest of the page usable, because health information must never block the vault.
   */
  const runBreachCheck = async () => {
    const unique: DecryptedAccount[] = []
    const seen = new Set<string>()
    for (const account of rows) {
      if (!account.password || seen.has(account.password)) continue
      seen.add(account.password)
      unique.push(account)
    }
    const targets = unique.slice(0, BREACH_CHECK_LIMIT)
    const runId = breachRunRef.current + 1
    breachRunRef.current = runId
    setBreach({
      status: 'running',
      checked: 0,
      total: targets.length,
      truncated: unique.length > targets.length,
      remaining: unique.length - targets.length,
      hits: [],
    })

    const hits: DecryptedAccount[] = []
    let checked = 0
    let nextIndex = 0
    let failed = false
    const cache = breachCacheRef.current
    const worker = async () => {
      while (!failed && breachRunRef.current === runId) {
        const index = nextIndex
        nextIndex += 1
        const account = targets[index]
        if (!account) return
        try {
          let count = cache.get(account.password)
          if (count === undefined) {
            count = await breachCount(account.password)
            cache.set(account.password, count)
          }
          if (breachRunRef.current !== runId) return
          if (count > 0) hits.push(account)
          checked += 1
          setBreach({
            status: 'running',
            checked,
            total: targets.length,
            truncated: unique.length > targets.length,
            remaining: unique.length - targets.length,
            hits: [...hits],
          })
        } catch {
          failed = true
          return
        }
      }
    }
    await Promise.all(Array.from({ length: BREACH_CONCURRENCY }, () => worker()))
    if (breachRunRef.current !== runId) return
    if (failed) {
      toast({ title: t('tools.password.breach.failed'), tone: 'warning' })
      setBreach((previous) => ({ ...previous, status: 'failed' }))
      return
    }
    setBreach({
      status: 'done',
      checked,
      total: targets.length,
      truncated: unique.length > targets.length,
      remaining: unique.length - targets.length,
      hits,
    })
  }

  const cancelBreachCheck = () => {
    breachRunRef.current += 1
    setBreach((previous) => ({ ...previous, status: 'done' }))
  }

  return (
    <div
      data-testid="password-health-view"
      className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto bg-[var(--bg-base)] p-4 md:p-6"
    >
      <header className="flex items-start gap-3">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-[var(--r-lg)] bg-[var(--accent-soft)] text-[var(--accent)]">
          <ShieldCheck size={20} aria-hidden="true" />
        </div>
        <div>
          <h2 className="text-[length:var(--text-15)] font-semibold text-[var(--text-primary)]">
            {t('tools.password.health.title')}
          </h2>
          <p className="mt-0.5 text-[length:var(--text-12)] text-[var(--text-secondary)]">
            {t('tools.password.health.summary', {
              total: String(health.total),
              totp: String(health.withTotp),
            })}
          </p>
        </div>
      </header>

      {loadingAll && (
        <p
          data-testid="password-health-loading"
          role="status"
          className="mt-4 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-[length:var(--text-12)] text-[var(--text-secondary)]"
        >
          {t('tools.password.health.loading')}
        </p>
      )}

      {loadFailed && (
        <p
          data-testid="password-health-load-failed"
          role="alert"
          className="mt-4 rounded-[var(--r-md)] bg-[var(--warning-soft)] px-3 py-2 text-[length:var(--text-12)] text-[var(--text-primary)]"
        >
          {t('tools.password.health.load_failed')}
        </p>
      )}

      {health.total > 0 && (
        <section
          data-testid="password-breach-section"
          aria-labelledby="health-breach"
          className="mt-4 flex flex-col rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
        >
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-subtle)] p-3">
            <div className="min-w-0">
              <h3
                id="health-breach"
                className="flex items-center gap-1.5 text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]"
              >
                <ShieldAlert size={14} className="shrink-0 text-[var(--warning)]" aria-hidden="true" />
                {t('tools.password.breach.title')}
              </h3>
              <p className="mt-0.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                {t('tools.password.breach.hint')}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {breach.status === 'running' && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  data-testid="password-breach-cancel"
                  onClick={cancelBreachCheck}
                >
                  {t('tools.password.breach.cancel')}
                </Button>
              )}
              <Button
                type="button"
                variant="secondary"
                size="sm"
                data-testid="password-breach-run"
                onClick={() => void runBreachCheck()}
                loading={breach.status === 'running'}
              >
                {t('tools.password.breach.run')}
              </Button>
            </div>
          </div>

          <div className="p-3">
            {breach.status === 'idle' ? null : breach.status === 'running' ? (
              <p className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
                {t('tools.password.breach.running', {
                  checked: String(breach.checked),
                  total: String(breach.total),
                })}
              </p>
            ) : breach.status === 'failed' ? (
              <p className="text-[length:var(--text-12)] text-[var(--warning)]">
                {t('tools.password.breach.failed')}
              </p>
            ) : breach.hits.length === 0 ? (
              <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                {t('tools.password.breach.empty')}
              </p>
            ) : (
              <ul className="max-h-40 divide-y divide-[var(--border-subtle)] overflow-y-auto">
                {breach.hits.map((account) => (
                  <li key={`breach-${account.id}`}>
                    <button
                      type="button"
                      data-testid="password-breach-row"
                      onClick={() => openAccount(account.id)}
                      className="flex w-full items-center gap-2 px-1 py-2 text-left transition-colors hover:bg-[var(--bg-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    >
                      <span className="min-w-0 flex-1 truncate text-[length:var(--text-12)] text-[var(--text-primary)]">
                        {account.title || t('tools.password.account.title')}
                      </span>
                      <span className="min-w-0 max-w-[45%] truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                        {account.username || account.link}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {breach.status === 'done' && (
              <p
                data-testid="password-breach-coverage"
                className="mt-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]"
              >
                {t('tools.password.breach.coverage', {
                  checked: String(breach.checked),
                  hits: String(breach.hits.length),
                  remaining: String(breach.remaining),
                })}
              </p>
            )}
            {breach.truncated && (
              <p className="mt-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                {t('tools.password.breach.truncated', { limit: String(BREACH_CHECK_LIMIT) })}
              </p>
            )}
          </div>
        </section>
      )}

      {health.total === 0 ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <Empty art="notes" title={t('tools.password.health.empty')} />
        </div>
      ) : (
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          {SECTIONS.map((section) => {
            const items = health[section.key]
            const expanded = expandedSections.has(section.key)
            const shown = expanded ? items : items.slice(0, HEALTH_SECTION_PREVIEW)
            const hiddenCount = items.length - shown.length
            return (
              <section
                key={section.key}
                aria-labelledby={`health-${section.key}`}
                className="flex flex-col rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
              >
                <div className="flex items-baseline justify-between gap-2 border-b border-[var(--border-subtle)] p-3">
                  <h3
                    id={`health-${section.key}`}
                    className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]"
                  >
                    {t(section.labelKey)}
                  </h3>
                  <span className={`text-[length:var(--text-12)] font-medium ${section.tone}`}>
                    {items.length}
                  </span>
                </div>

                {items.length === 0 ? (
                  <p className="p-3 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                    {t('tools.password.health.clear')}
                  </p>
                ) : (
                  <>
                    {'hintKey' in section && section.hintKey ? (
                      <p className="border-b border-[var(--border-subtle)] px-3 pb-2 pt-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                        {t(section.hintKey)}
                      </p>
                    ) : null}
                    <ul className="max-h-56 divide-y divide-[var(--border-subtle)] overflow-y-auto">
                      {shown.map((account) => (
                        <li key={`${section.key}-${account.id}`}>
                          <button
                            type="button"
                            onClick={() => openAccount(account.id)}
                            className="flex w-full items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-[var(--bg-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                          >
                            <span className="min-w-0 flex-1 truncate text-[length:var(--text-12)] text-[var(--text-primary)]">
                              {account.title || t('tools.password.account.title')}
                            </span>
                            <span className="min-w-0 max-w-[45%] truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                              {account.username || account.link}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                    {items.length > HEALTH_SECTION_PREVIEW && (
                      <button
                        type="button"
                        data-testid={`health-toggle-${section.key}`}
                        onClick={() =>
                          setExpandedSections((previous) => {
                            const next = new Set(previous)
                            if (next.has(section.key)) next.delete(section.key)
                            else next.add(section.key)
                            return next
                          })
                        }
                        className="border-t border-[var(--border-subtle)] px-3 py-2 text-left text-[length:var(--text-11)] font-medium text-[var(--accent)] hover:bg-[var(--bg-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)]"
                      >
                        {expanded
                          ? t('tools.password.health.show_less')
                          : t('tools.password.health.show_all', { count: String(hiddenCount) })}
                      </button>
                    )}
                  </>
                )}
              </section>
            )
          })}
        </div>
      )}
    </div>
  )
}
