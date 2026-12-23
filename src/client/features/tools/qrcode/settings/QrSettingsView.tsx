import { useCallback, useEffect, useState } from 'react'
import { Palette, Save } from 'lucide-react'
import type { QrErrorCorrectionLevel, QrExportFormat } from '../../../../../shared/tools/qrcode/types'
import { fetchQrSettings, updateQrSettings } from '../api'
import { EXPORT_SIZE_MAX, EXPORT_SIZE_MIN, EXPORT_SIZE_STEP, useQrCodeStore } from '../store'
import { QR_PRESETS } from '../../../../../shared/tools/qrcode/presets'
import { readDefaultPresetId, writeDefaultPresetId } from '../preferences'
import { Field, Segmented, Slider, Switch } from '../../../../components/form'
import { Button } from '../../../../components/primitives'
import { LoadingBlock } from '../../../../components/feedback'
import { useUi } from '../../../../store/ui'
import { t } from '../../../../lib/i18n'

export function QrSettingsView() {
  const [errorCorrection, setErrorCorrection] = useState<QrErrorCorrectionLevel>('Q')
  const [format, setFormat] = useState<QrExportFormat>('png')
  const [size, setSize] = useState(EXPORT_SIZE_MIN)
  const [autoSaveHistory, setAutoSaveHistory] = useState(true)
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [saving, setSaving] = useState(false)
  const [defaultPresetId, setDefaultPresetId] = useState<string>(() => readDefaultPresetId() || '')

  const load = useCallback(async () => {
    setLoadState('loading')
    try {
      const settings = await fetchQrSettings()
      setErrorCorrection(settings.defaultErrorCorrection)
      setFormat(settings.defaultFormat)
      setSize(Math.min(EXPORT_SIZE_MAX, Math.max(EXPORT_SIZE_MIN, settings.defaultSize)))
      setAutoSaveHistory(settings.autoSaveHistory !== false)
      setLoadState('ready')
    } catch {
      setLoadState('error')
      useUi.getState().toast({ title: t('tools.qrcode.settings.load_error'), tone: 'danger' })
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const handleSave = async () => {
    setSaving(true)
    try {
      const saved = await updateQrSettings({
        defaultErrorCorrection: errorCorrection,
        defaultFormat: format,
        defaultSize: size,
        autoSaveHistory,
      })
      // The saved preferences take effect in the open workbench right away instead of waiting for a reload.
      if (saved) useQrCodeStore.getState().applyServerSettings(saved)
      writeDefaultPresetId(defaultPresetId || null)
      useUi.getState().toast({ title: t('tools.qrcode.settings.save_success'), tone: 'success' })
    } catch {
      useUi.getState().toast({ title: t('tools.qrcode.settings.save_error'), tone: 'danger' })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex h-full w-full justify-center p-4 md:p-8 overflow-y-auto">
      <div className="flex w-full max-w-3xl flex-col gap-6">
        <div className="border-b border-[var(--border-subtle)] pb-4">
          <h2 className="text-[length:var(--text-18)] font-bold text-[var(--text-primary)]">
            {t('tools.qrcode.settings.title')}
          </h2>
          <p className="text-[length:var(--text-13)] text-[var(--text-secondary)] mt-0.5">
            {t('tools.qrcode.settings.subtitle')}
          </p>
        </div>

        {loadState === 'loading' && <LoadingBlock />}

        {loadState === 'error' && (
          <div
            role="alert"
            className="flex flex-col items-start gap-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-4"
          >
            <p className="text-[length:var(--text-13)] text-[var(--text-secondary)]">
              {t('tools.qrcode.settings.load_error')}
            </p>
            <Button variant="secondary" size="sm" onClick={() => void load()}>
              {t('tools.qrcode.settings.retry')}
            </Button>
          </div>
        )}

        {loadState !== 'error' && (
          <div className="flex flex-col gap-5">
            <div className="flex flex-col gap-4 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-4 md:p-5 shadow-xs">
              <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] pb-3">
                <Palette size={16} className="text-[var(--accent)]" />
                <h3 className="text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
                  {t('tools.qrcode.settings.defaults_section')}
                </h3>
              </div>

              <div className="flex flex-col gap-4 pt-1">
                <Field label={t('tools.qrcode.settings.default_correction')}>
                  <Segmented<QrErrorCorrectionLevel>
                    value={errorCorrection}
                    onChange={setErrorCorrection}
                    options={[
                      { value: 'L', label: '7% (L)' },
                      { value: 'M', label: '15% (M)' },
                      { value: 'Q', label: '25% (Q)' },
                      { value: 'H', label: '30% (H)' },
                    ]}
                  />
                </Field>

                <Field label={t('tools.qrcode.settings.default_format')}>
                  <Segmented<QrExportFormat>
                    value={format}
                    onChange={setFormat}
                    options={[
                      { value: 'png', label: 'PNG' },
                      { value: 'jpeg', label: 'JPEG' },
                      { value: 'svg', label: 'SVG' },
                      { value: 'webp', label: 'WEBP' },
                    ]}
                  />
                </Field>

                <Field label={`${t('tools.qrcode.settings.default_size')}: ${size}px`}>
                  <Slider
                    value={size}
                    min={EXPORT_SIZE_MIN}
                    max={EXPORT_SIZE_MAX}
                    step={EXPORT_SIZE_STEP}
                    onChange={setSize}
                  />
                </Field>

                <Field label={t('tools.qrcode.settings.default_template')}>
                  <select
                    value={defaultPresetId}
                    onChange={(e) => setDefaultPresetId(e.target.value)}
                    className="w-full rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-3 py-2 text-[length:var(--text-12)] text-[var(--text-primary)]"
                  >
                    <option value="">{t('tools.qrcode.settings.default_template_none')}</option>
                    {QR_PRESETS.map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {t(preset.nameKey)}
                      </option>
                    ))}
                  </select>
                </Field>

                <div className="flex items-center justify-between gap-3 py-1">
                  <div className="min-w-0">
                    <span
                      className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]"
                    >
                      {t('tools.qrcode.settings.auto_save_history')}
                    </span>
                    <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                      {t('tools.qrcode.settings.auto_save_history_desc')}
                    </p>
                  </div>
                  <Switch
                    aria-label={t('tools.qrcode.settings.auto_save_history')}
                    checked={autoSaveHistory}
                    onChange={setAutoSaveHistory}
                  />
                </div>
              </div>
            </div>

            <div className="flex justify-end pt-2">
              <Button
                variant="primary"
                size="md"
                loading={saving}
                disabled={loadState !== 'ready' || saving}
                onClick={handleSave}
                icon={<Save size={15} />}
              >
                {t('tools.qrcode.settings.save_button')}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
