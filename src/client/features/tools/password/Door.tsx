import { useState, useRef, useEffect, type KeyboardEvent } from 'react'
import { AlertCircle, KeyRound, Lock, ShieldCheck } from 'lucide-react'
import { t } from '../../../lib/i18n'
import { cn } from '../../../lib/cn'
import { isImeComposing, isEnterKey } from '../../../lib/ime'
import { Button, Spinner } from '../../../components/primitives'
import { useUi } from '../../../store/ui'
import { usePasswordVaultStore } from './store'
import { MASTER_PASSWORD_MAX_LENGTH } from '@shared/tools/password/types'
import { PasswordApiError, passwordApi } from './api'
import { passwordErrorMessage } from './utils/password-error'
import { deriveVaultKey, getKeyIv } from './crypto'

export interface DoorProps {
  className?: string
}

export function Door({ className }: DoorProps) {
  const [password, setPassword] = useState('')
  const [isCapsLock, setIsCapsLock] = useState(false)
  const [isComposing, setIsComposing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [shake, setShake] = useState(false)
  const [loading, setLoading] = useState(false)

  const inputRef = useRef<HTMLInputElement>(null)
  const shakeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const unlock = usePasswordVaultStore((s) => s.unlock)
  const openRecover = usePasswordVaultStore((s) => s.openRecover)
  const openReset = usePasswordVaultStore((s) => s.openReset)

  useEffect(() => {
    inputRef.current?.focus()
    return () => {
      if (shakeTimerRef.current) clearTimeout(shakeTimerRef.current)
    }
  }, [])

  const triggerFail = (msg: string) => {
    setError(msg)
    setShake(true)
    if (shakeTimerRef.current) clearTimeout(shakeTimerRef.current)
    shakeTimerRef.current = setTimeout(() => {
      setShake(false)
    }, 500)
    inputRef.current?.select()
  }

  const handleSubmit = async () => {
    if (loading) return

    if (!password) {
      triggerFail(t('tools.password.door.placeholder'))
      return
    }

    setLoading(true)
    setError(null)

    try {
      // The server answers whether this is the master password — it holds a verifier and a rate
      // limit. An empty salt marks a vault from before the salted derivation; it is re-sealed now,
      // which is the only moment the password is in hand.
      const { salt } = await passwordApi.unlock(password)
      if (salt) {
        unlock(deriveVaultKey(password, salt))
      } else {
        try {
          await usePasswordVaultStore.getState().upgradeLegacyVault(password)
        } catch {
          // The vault still opens under the legacy derivation; the upgrade retries next unlock.
          unlock(getKeyIv(password))
          useUi.getState().toast({
            title: t('tools.password.upgrade.failed'),
            tone: 'warning',
          })
        }
      }
    } catch (err) {
      triggerFail(
        err instanceof PasswordApiError && err.code === 'wrong_password'
          ? t('tools.password.door.fail')
          : passwordErrorMessage(err, 'tools.password.door.fail'),
      )
    } finally {
      setLoading(false)
    }
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    setIsCapsLock(e.getModifierState('CapsLock'))
    // Enter accepts an input-method candidate rather than submitting, and the local composition flag
    // says nothing about the keystroke that just committed one — so the shared helper answers.
    if (isEnterKey(e) && !isImeComposing(e)) {
      e.preventDefault()
      void handleSubmit()
    }
  }

  const handleKeyUp = (e: KeyboardEvent<HTMLInputElement>) => {
    setIsCapsLock(e.getModifierState('CapsLock'))
  }

  return (
    <div
      data-testid="password-door"
      className={cn(
        'flex min-h-0 flex-1 items-center justify-center p-4 bg-[var(--bg-base)]',
        className,
      )}
    >
      <div
        data-testid="password-door-card"
        className={cn(
          'w-full max-w-sm rounded-[var(--r-xl)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 shadow-lg',
          'transition-[box-shadow,border-color] duration-[var(--dur-base)]',
          shake && 'door-fail',
        )}
      >
        <div className="flex flex-col items-center text-center">
          <div className="mb-3 flex size-12 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
            <KeyRound size={24} />
          </div>
          <h2 className="text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">
            {t('tools.password.door.title')}
          </h2>
          <p className="mt-1 flex items-center gap-1 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
            <ShieldCheck size={13} className="text-[var(--accent)]" />
            <span>{t('tools.password.door.vault_tag')}</span>
          </p>
        </div>

        <div className="mt-6 space-y-3">
          <div className="relative">
            <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-[var(--text-tertiary)]">
              <Lock size={16} />
            </div>
            <input
              ref={inputRef}
              data-testid="password-door-input"
              type="password"
              autoComplete="current-password"
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              inputMode="text"
              maxLength={MASTER_PASSWORD_MAX_LENGTH}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value)
                if (error) setError(null)
              }}
              onKeyDown={handleKeyDown}
              onKeyUp={handleKeyUp}
              onCompositionStart={() => setIsComposing(true)}
              onCompositionEnd={() => setIsComposing(false)}
              placeholder={t('tools.password.door.placeholder')}
              aria-label={t('tools.password.door.title')}
              aria-invalid={Boolean(error)}
              className={cn(
                'block w-full rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] py-2.5 pl-9 pr-3 text-[length:var(--text-14)] tracking-wider text-[var(--text-primary)]',
                'placeholder:text-[var(--text-tertiary)] placeholder:tracking-normal',
                'focus:border-[var(--accent)] focus:outline-none focus:ring-1 focus:ring-[var(--accent)]',
                error && 'border-[var(--danger)] focus:border-[var(--danger)] focus:ring-[var(--danger)]',
              )}
            />
          </div>

          {/* CapsLock detection warning */}
          {isCapsLock && (
            <div
              data-testid="password-door-caps-lock"
              role="alert"
              className="flex items-center gap-1.5 rounded-[var(--r-sm)] bg-[var(--warning-softer)] px-2.5 py-1.5 text-[length:var(--text-12)] text-[var(--warning)]"
            >
              <AlertCircle size={14} className="shrink-0" />
              <span>{t('tools.password.door.caps_lock')}</span>
            </div>
          )}

          {/* Chinese IME composition warning */}
          {isComposing && (
            <div
              data-testid="password-door-ime-warn"
              role="alert"
              className="flex items-center gap-1.5 rounded-[var(--r-sm)] bg-[var(--warning-softer)] px-2.5 py-1.5 text-[length:var(--text-12)] text-[var(--warning)]"
            >
              <AlertCircle size={14} className="shrink-0" />
              <span>{t('tools.password.door.ime_warn')}</span>
            </div>
          )}

          {/* Validation error feedback */}
          {error && (
            <div
              data-testid="password-door-error"
              role="alert"
              className="text-center text-[length:var(--text-12)] font-medium text-[var(--danger)]"
            >
              {error}
            </div>
          )}

          <Button
            data-testid="password-door-submit"
            variant="primary"
            className="w-full justify-center"
            onClick={() => void handleSubmit()}
            disabled={loading}
          >
            {loading ? <Spinner size={16} /> : t('tools.password.door.title')}
          </Button>

          <div className="flex items-center justify-between pt-2 text-[length:var(--text-12)]">
            <button
              data-testid="password-door-forgot"
              type="button"
              onClick={openRecover}
              className="text-[var(--accent)] transition-colors hover:underline"
            >
              {t('tools.password.door.forgot')}
            </button>
            <button
              data-testid="password-door-modify"
              type="button"
              onClick={openReset}
              className="text-[var(--text-tertiary)] transition-colors hover:text-[var(--text-primary)] hover:underline"
            >
              {t('tools.password.door.modify')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
