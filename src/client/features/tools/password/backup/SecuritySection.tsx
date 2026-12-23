import { useSyncExternalStore } from 'react'
import { AlertTriangle } from 'lucide-react'
import { t, type MessageKey } from '../../../../lib/i18n'
import { Checkbox, Segmented, Slider } from '../../../../components/form'
import {
  isFaviconEnabled,
  setFaviconEnabled,
  subscribeFaviconPreference,
} from '../utils/favicon-preference'
import type { PasswordSettings, VerifierTier } from '@shared/tools/password/types'
import {
  AUTO_LOCK_MAX_MINUTES,
  AUTO_LOCK_MIN_MINUTES,
  FREE_PLAN_CPU_MS,
  VERIFIER_TIERS,
} from '@shared/tools/password/types'

export interface SecuritySectionProps {
  autoLockMinutes: number
  settings: PasswordSettings | null
  settingsError: string | null
  isSwitchingVerifier: boolean
  onAutoLockChange: (minutes: number) => void
  onSelectVerifierTier: (tier: VerifierTier) => void
}

/** Auto-lock slider and verifier cost tiers. */
export function SecuritySection({
  autoLockMinutes,
  settings,
  settingsError,
  isSwitchingVerifier,
  onAutoLockChange,
  onSelectVerifierTier,
}: SecuritySectionProps) {
  const faviconEnabled = useSyncExternalStore(
    subscribeFaviconPreference,
    isFaviconEnabled,
    () => true,
  )

  const tierOfCost = (cost: number): VerifierTier | null => {
    const entry = (Object.keys(VERIFIER_TIERS) as VerifierTier[]).find(
      (tier) => VERIFIER_TIERS[tier] === cost,
    )
    return entry ?? null
  }

  const measuredFor = (cost: number): number | null => {
    const value = settings?.verifierSamples[String(cost)]
    return typeof value === 'number' && value > 0 ? value : null
  }

  return (
    <>
      <div className="flex flex-col gap-2 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-4">
        <Slider
          label={t('tools.password.backup.auto_lock')}
          value={autoLockMinutes}
          min={AUTO_LOCK_MIN_MINUTES}
          max={AUTO_LOCK_MAX_MINUTES}
          suffix={t('tools.password.common.minutes')}
          onChange={onAutoLockChange}
        />
        <p className="text-[length:var(--text-11)] text-[var(--text-secondary)]">
          {t('tools.password.backup.auto_lock_desc')}
        </p>
        {settingsError && (
          <p role="alert" className="text-[length:var(--text-11)] text-[var(--danger)]">
            {t('tools.password.settings.load_failed_detail', { message: settingsError })}
          </p>
        )}
      </div>

      <div className="flex flex-col gap-2 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-4">
        <Checkbox
          label={t('tools.password.backup.favicon_toggle')}
          checked={faviconEnabled}
          onChange={(checked) => setFaviconEnabled(checked)}
        />
        <p className="text-[length:var(--text-11)] text-[var(--text-secondary)]">
          {t('tools.password.backup.favicon_toggle_desc')}
        </p>
        <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          {t('tools.password.backup.favicon_privacy_note')}
        </p>
      </div>

      <div
        data-testid="password-verifier-section"
        className="flex flex-col gap-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-4"
      >
        <div className="min-w-0">
          <span className="text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">
            {t('tools.password.settings.title')}
          </span>
          <p className="mt-0.5 text-[length:var(--text-11)] leading-relaxed text-[var(--text-secondary)]">
            {t('tools.password.settings.desc')}
          </p>
        </div>

        <Segmented<VerifierTier>
          value={tierOfCost(settings?.verifierCost ?? VERIFIER_TIERS.standard) ?? 'standard'}
          size="sm"
          label={t('tools.password.settings.title')}
          disabled={isSwitchingVerifier}
          onChange={(tier) => onSelectVerifierTier(tier)}
          options={[
            { value: 'low', label: t('tools.password.settings.tier_low') },
            { value: 'standard', label: t('tools.password.settings.tier_standard') },
            { value: 'high', label: t('tools.password.settings.tier_high') },
          ]}
        />

        <div className="flex flex-col gap-1" data-testid="password-verifier-tiers">
          {(Object.keys(VERIFIER_TIERS) as VerifierTier[]).map((tier) => {
            const cost = VERIFIER_TIERS[tier]
            const measured = measuredFor(cost)
            return (
              <div
                key={tier}
                data-testid={`password-verifier-tier-${tier}`}
                className="flex items-baseline justify-between gap-3 text-[length:var(--text-11)]"
              >
                <span className="text-[var(--text-secondary)]">
                  {t(`tools.password.settings.tier_${tier}` as MessageKey)}
                  <span className="ml-1 text-[var(--text-quaternary)]">{` cost ${cost}`}</span>
                </span>
                <span
                  data-testid={`password-verifier-measured-${tier}`}
                  className="font-mono text-[var(--text-tertiary)]"
                >
                  {measured === null
                    ? t('tools.password.settings.unmeasured')
                    : t('tools.password.settings.measured', { ms: measured.toFixed(1) })}
                </span>
              </div>
            )
          })}
        </div>

        <p
          data-testid="password-verifier-effective"
          className="text-[length:var(--text-11)] text-[var(--text-secondary)]"
        >
          {t('tools.password.settings.effective', {
            target: String(settings?.verifierCost ?? VERIFIER_TIERS.standard),
            stored: String(settings?.verifierStoredCost ?? VERIFIER_TIERS.standard),
          })}
        </p>

        <p className="flex items-start gap-1.5 rounded-[var(--r-sm)] bg-[var(--warning-soft)] px-2.5 py-2 text-[length:var(--text-11)] leading-relaxed text-[var(--text-primary)]">
          <AlertTriangle size={12} className="mt-0.5 shrink-0 text-[var(--warning)]" aria-hidden="true" />
          <span>{t('tools.password.settings.free_note', { limit: String(FREE_PLAN_CPU_MS) })}</span>
        </p>
      </div>
    </>
  )
}