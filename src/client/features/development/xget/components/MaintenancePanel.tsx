import { useState } from 'react'
import { Download, RefreshCw, Upload } from 'lucide-react'
import type { XgetSettings } from '@shared/development/xget/types'
import { t } from '../../../../lib/i18n'
import { useUiStore } from '../../../../lib/ui-store'
import { Button } from '../../../../components/primitives'
import { Textarea } from '../../../../components/form'
import { confirm } from '../../../../components/overlay'
import { xgetApi, describeXgetError } from '../api'

export function MaintenancePanel({
  settings,
  disabled,
  onReload,
}: {
  settings: XgetSettings
  disabled: boolean
  onReload: () => Promise<void> | void
}) {
  const [importText, setImportText] = useState('')
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<Record<string, unknown> | null>(null)

  async function exportConfig(): Promise<void> {
    if (disabled || busy) return
    setBusy(true)
    try {
      const exported = await xgetApi.exportSettings()
      const blob = new Blob([JSON.stringify(exported, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = 'xget-settings.json'
      anchor.click()
      URL.revokeObjectURL(url)
      useUiStore.getState().toast(t('development.xget.settings.export_done'), 'success')
    } catch (cause) {
      useUiStore.getState().toast(`${t('development.xget.settings.export_failed')}: ${describeXgetError(cause)}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  async function purgeCache(): Promise<void> {
    if (disabled || busy) return
    const ok = await confirm({
      title: t('development.xget.settings.purge_confirm_title'),
      description: t('development.xget.settings.purge_confirm_desc'),
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      const result = await xgetApi.purgeCache()
      useUiStore.getState().toast(
        t('development.xget.settings.purge_done', { generation: result.cache_generation }),
        'success',
      )
      await onReload()
    } catch (cause) {
      useUiStore.getState().toast(`${t('development.xget.settings.purge_failed')}: ${describeXgetError(cause)}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  function parseImport(): Record<string, unknown> | null {
    try {
      const parsed: unknown = JSON.parse(importText)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
      const record = parsed as Record<string, unknown>
      if (record.version !== 1 || !record.config || typeof record.config !== 'object') return null
      return record.config as Record<string, unknown>
    } catch {
      return null
    }
  }

  async function importConfig(): Promise<void> {
    if (disabled || busy) return
    const config = preview ?? parseImport()
    if (!config) {
      useUiStore.getState().toast(t('development.xget.settings.import_invalid'), 'error')
      return
    }
    if (!preview) {
      setPreview(config)
      return
    }
    const summary = Object.entries(config)
      .map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(', ') : String(value)}`)
      .join('\n')
      .slice(0, 400)
    const ok = await confirm({
      title: t('development.xget.settings.import_confirm_title'),
      description: `${t('development.xget.settings.import_confirm_desc')}\n\n${summary}`,
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      const saved = await xgetApi.importSettings(config, settings.config_version)
      setPreview(null)
      setImportText('')
      useUiStore.getState().toast(t('development.xget.settings.import_done'), 'success')
      await onReload()
      if (!saved) return
    } catch (cause) {
      useUiStore.getState().toast(`${t('development.xget.settings.import_failed')}: ${describeXgetError(cause)}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)]">
      <header className="border-b border-[var(--border-subtle)] px-4 py-3">
        <h2 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">
          {t('development.xget.settings.maintenance')}
        </h2>
        <p className="mt-0.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          {t('development.xget.settings.maintenance_desc')}
        </p>
      </header>
      <div className="space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            icon={<Download size={14} />}
            loading={busy}
            disabled={disabled || busy}
            onClick={() => void exportConfig()}
          >
            {t('development.xget.settings.export_config')}
          </Button>
          <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {t('development.xget.settings.export_hint')}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw size={14} />}
            loading={busy}
            disabled={disabled || busy}
            onClick={() => void purgeCache()}
          >
            {t('development.xget.settings.purge_cache')}
          </Button>
          <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {t('development.xget.settings.purge_cache_hint', { generation: settings.config.cache_generation })}
          </span>
        </div>
        <Textarea
          value={importText}
          onChange={(event) => {
            setImportText(event.target.value)
            setPreview(null)
          }}
          rows={4}
          disabled={disabled || busy}
          aria-label={t('development.xget.settings.import_placeholder')}
          placeholder={t('development.xget.settings.import_placeholder')}
          className="font-mono text-[length:var(--text-11)]"
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            icon={<Upload size={14} />}
            loading={busy}
            disabled={disabled || busy || !importText.trim()}
            onClick={() => void importConfig()}
          >
            {preview ? t('development.xget.settings.import_apply') : t('development.xget.settings.import_preview')}
          </Button>
          {preview && (
            <span className="text-[length:var(--text-11)] text-[var(--warning)]">
              {t('development.xget.settings.import_preview_ready')}
            </span>
          )}
        </div>
      </div>
    </section>
  )
}