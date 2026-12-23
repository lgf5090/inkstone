import { useEffect, useState } from 'react'
import { Copy, RefreshCw } from 'lucide-react'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { IconButton } from '../../../components/primitives'
import { copySecret } from './utils/clipboard'
import { advanceHotpCounter, normalizeTotpSecret, parseTotpConfig, totpCode, totpSecondsRemaining } from './utils/totp'

/**
 * The live code for an account's TOTP secret, with the seconds left in the current step.
 *
 * The secret is normalised here rather than on every keystroke: a half-typed secret is not base32
 * and the field must stay editable while it is being pasted. HOTP secrets keep their explicit
 * counter; advancing them is handed back to the form so the new counter is persisted on save.
 */
export function TotpCodeLine({
  secret,
  onAdvanceHotp,
}: {
  secret: string
  onAdvanceHotp?: (nextSecret: string) => void
}) {
  const [now, setNow] = useState(() => Date.now())

  const normalized = normalizeTotpSecret(secret)
  const config = normalized ? parseTotpConfig(normalized) : null
  const code = normalized ? totpCode(normalized, now) : null
  const isTimeBased = config?.kind === 'totp' && Boolean(code)

  useEffect(() => {
    if (!isTimeBased) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [isTimeBased, config?.period])

  if (!code) return null

  const remaining = totpSecondsRemaining(now, config?.period)

  const handleCopy = () => {
    void copySecret(code).catch(() => {
      useUi.getState().toast({ title: t('tools.password.common.copy_failed'), tone: 'danger' })
    })
  }

  const handleAdvance = () => {
    if (!onAdvanceHotp) return
    const next = advanceHotpCounter(normalized)
    if (next) onAdvanceHotp(next)
  }

  return (
    <div className="mt-1.5 flex items-center gap-2" data-testid="totp-code-line">
      <span
        data-testid="totp-code"
        className="font-mono text-[length:var(--text-15)] font-semibold tracking-[0.25em] text-[var(--text-primary)]"
      >
        {code.slice(0, 3)} {code.slice(3)}
      </span>
      <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
        {config?.kind === 'hotp'
          ? t('tools.password.account.hotp_counter', { counter: String(config.counter ?? 0) })
          : t('tools.password.account.totp_remaining', { seconds: String(remaining) })}
      </span>
      {config?.kind === 'hotp' && onAdvanceHotp && (
        <IconButton
          label={t('tools.password.account.hotp_advance')}
          size="sm"
          variant="ghost"
          onClick={handleAdvance}
          data-testid="totp-hotp-advance"
        >
          <RefreshCw size={13} />
        </IconButton>
      )}
      <IconButton
        label={t('tools.password.account.copy_totp')}
        size="sm"
        variant="ghost"
        onClick={handleCopy}
        data-testid="totp-copy-btn"
      >
        <Copy size={13} />
      </IconButton>
    </div>
  )
}