import { AlertTriangle, Download, RefreshCw, ShieldAlert, Upload } from 'lucide-react'
import { API_TESTER_STATE_VERSION } from '@shared/development/api-tester/limits'
import { stateDataOf } from '@shared/development/api-tester/state'
import { t } from '../../../../lib/i18n'
import { Button } from '../../../../components/primitives'
import { confirm } from '../../../../components/overlay'
import { useApiTesterStore } from '../store'

function downloadLocalCopy(): void {
  const state = useApiTesterStore.getState().state
  const blob = new Blob([JSON.stringify(stateDataOf(state), null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `api-tester-local-${new Date().toISOString().slice(0, 10)}.json`
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}

export function ConflictBanner() {
  const conflict = useApiTesterStore((s) => s.conflict)
  const dismissConflict = useApiTesterStore((s) => s.dismissConflict)
  const keepLocalConflict = useApiTesterStore((s) => s.keepLocalConflict)
  if (!conflict) return null
  const reload = async () => {
    const ok = await confirm({
      title: t('development.apitester.app.reload_server'),
      description: t('development.apitester.app.reload_confirm'),
      tone: 'danger',
      confirmLabel: t('development.apitester.app.reload_server'),
      cancelLabel: t('common.cancel'),
    })
    if (ok) dismissConflict()
  }
  const keepMine = async () => {
    const ok = await confirm({
      title: t('development.apitester.app.keep_local_title'),
      description: t('development.apitester.app.keep_local_confirm'),
      tone: 'danger',
      confirmLabel: t('development.apitester.app.keep_local'),
      cancelLabel: t('common.cancel'),
    })
    if (ok) await keepLocalConflict()
  }
  return (
    <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--warning)]/40 bg-[var(--warning-softer)] px-3 py-2 text-[length:var(--text-12)]">
      <AlertTriangle size={15} className="shrink-0 text-[var(--warning)]" />
      <span className="font-medium text-[var(--text-primary)]">{t('development.apitester.app.conflict_title')}</span>
      <span className="min-w-0 flex-1 text-[var(--text-secondary)]">{t('development.apitester.app.conflict_hint')}</span>
      <Button size="sm" variant="secondary" onClick={() => void keepMine()} className="gap-1">
        <Upload size={13} /> {t('development.apitester.app.keep_local')}
      </Button>
      <Button size="sm" variant="secondary" onClick={() => void reload()} className="gap-1">
        <RefreshCw size={13} /> {t('development.apitester.app.reload_server')}
      </Button>
      <Button size="sm" variant="ghost" onClick={downloadLocalCopy} className="gap-1">
        <Download size={13} /> {t('development.apitester.app.download_local')}
      </Button>
    </div>
  )
}

/**
 * The stored copy came from a newer client, so this build can read it but must not write over it.
 *
 * Edits are still allowed in memory — freezing the inputs would make the workspace unusable for the
 * copy-and-export path that is the only way out — but the banner says plainly that they are not saved.
 */
export function ReadOnlyBanner() {
  const readOnlyVersion = useApiTesterStore((s) => s.readOnlyVersion)
  if (readOnlyVersion === null) return null
  return (
    <div role="status" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-inset)] px-3 py-2 text-[length:var(--text-12)]">
      <ShieldAlert size={15} className="shrink-0 text-[var(--text-tertiary)]" />
      <span className="font-medium text-[var(--text-primary)]">{t('development.apitester.app.read_only_title')}</span>
      <span className="min-w-0 flex-1 text-[var(--text-secondary)]">
        {t('development.apitester.app.read_only_hint', { version: readOnlyVersion, current: API_TESTER_STATE_VERSION })}
      </span>
    </div>
  )
}
