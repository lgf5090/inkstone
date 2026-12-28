import { useState, type ReactElement } from 'react'
import type { MessageKey } from '@shared/locales/en-US'
import { MUSIC_ACCOUNT_PROVIDERS, type MusicAccountProvider } from '@shared/music/model'
import { Button } from '../../../components/primitives'
import { confirm } from '../../../components/overlay'
import { useUi } from '../../../store/ui'
import { t } from '../../../lib/i18n'
import { musicApi } from '../api'

interface UnbindSummary {
  failed: MusicAccountProvider[]
  message: string
  tone: 'success' | 'danger'
}

function logoutFailed(result: PromiseSettledResult<{ ok: boolean }>): boolean {
  return result.status === 'rejected' || result.value.ok !== true
}

export function UnbindAllAccountsButton({ onDone }: { onDone: () => void }): ReactElement {
  const [unbinding, setUnbinding] = useState(false)
  const [summary, setSummary] = useState<UnbindSummary | null>(null)

  const runUnbind = async (targets: readonly MusicAccountProvider[]): Promise<void> => {
    if (unbinding || targets.length === 0) return
    setUnbinding(true)
    const results = await Promise.allSettled(
      targets.map((provider) => musicApi.logoutProvider(provider)),
    )
    const failed = targets.filter((_, index) => {
      const result = results[index]
      return result ? logoutFailed(result) : true
    })
    const names = failed
      .map((provider) => t(`music.settings.provider.${provider}` as MessageKey))
      .join(', ')
    let message: string
    let tone: 'success' | 'danger'
    if (failed.length === 0) {
      message = t('music.settings.account.unbound_all')
      tone = 'success'
    } else if (failed.length < targets.length) {
      message = t('music.settings.account.unbind_partial', {
        ok: targets.length - failed.length,
        failed: failed.length,
        names,
      })
      tone = 'danger'
    } else {
      message = t('music.settings.account.unbind_failed', { failed: failed.length, names })
      tone = 'danger'
    }
    setSummary({ failed, message, tone })
    setUnbinding(false)
    if (tone === 'danger') useUi.getState().toast({ title: message, tone: 'danger' })
    onDone()
  }

  const handleUnbindAll = async (): Promise<void> => {
    const approved = await confirm({
      title: t('music.settings.account.unbind_confirm_title'),
      description: t('music.settings.account.unbind_confirm_body'),
      confirmLabel: t('music.settings.account.unbind_all'),
      tone: 'danger',
    })
    if (!approved) return
    await runUnbind(MUSIC_ACCOUNT_PROVIDERS)
  }

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="secondary"
          disabled={unbinding}
          onClick={() => { void handleUnbindAll() }}
        >
          {t('music.settings.account.unbind_all')}
        </Button>
        {summary && summary.failed.length > 0 && (
          <Button
            size="sm"
            variant="ghost"
            disabled={unbinding}
            onClick={() => { void runUnbind(summary.failed) }}
          >
            {t('music.settings.account.retry_failed_unbind')}
          </Button>
        )}
      </div>
      {summary && (
        <p
          role={summary.tone === 'danger' ? 'alert' : 'status'}
          className={`w-full text-right text-[length:var(--text-11-5)] ${summary.tone === 'danger' ? 'text-[var(--danger)]' : 'text-[var(--text-tertiary)]'}`}
        >
          {summary.message}
        </p>
      )}
    </div>
  )
}
