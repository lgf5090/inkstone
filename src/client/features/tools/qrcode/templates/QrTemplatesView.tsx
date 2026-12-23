import { useEffect, useRef, useState } from 'react'
import { Download, Pencil, Plus, RefreshCw, Trash2, Undo2, Upload } from 'lucide-react'
import { QR_PRESETS } from '../../../../../shared/tools/qrcode/presets'
import type { QrCodeTemplate, QrPreset, QrStylingOptions, QrTemplateCategory } from '../../../../../shared/tools/qrcode/types'
import { deleteQrTemplate, fetchQrTemplates, saveQrTemplate, updateQrTemplate } from '../api'
import { useQrCodeStore, useQrPayload } from '../store'
import { QrEngine } from '../engine/qr-engine'
import { saveBlobAsFile } from '../engine/export-pipeline'
import { useToolsStore } from '../../store'
import { Button, IconButton } from '../../../../components/primitives'
import { confirm, prompt } from '../../../../components/overlay'
import { useUi } from '../../../../store/ui'
import { t, type MessageKey } from '../../../../lib/i18n'
import { TemplateThumbnail } from './TemplateThumbnail'
import { parseQrStylingOptions } from '../../../../../shared/tools/qrcode/schemas'

const CATEGORIES: readonly { id: 'all' | QrTemplateCategory | 'custom'; labelKey: MessageKey }[] = [
  { id: 'all', labelKey: 'tools.qrcode.templates.cat_all' },
  { id: 'minimal', labelKey: 'tools.qrcode.templates.cat_minimal' },
  { id: 'frame', labelKey: 'tools.qrcode.templates.cat_frame' },
  { id: 'artistic', labelKey: 'tools.qrcode.templates.cat_artistic' },
  { id: 'scenario', labelKey: 'tools.qrcode.templates.cat_scenario' },
  { id: 'custom', labelKey: 'tools.qrcode.templates.custom_section' },
]

export function QrTemplatesView() {
  const [customTemplates, setCustomTemplates] = useState<QrCodeTemplate[]>([])
  const [loading, setLoading] = useState(false)
  const [selectedCategory, setSelectedCategory] = useState<'all' | QrTemplateCategory | 'custom'>('all')
  const importInputRef = useRef<HTMLInputElement>(null)

  const setActiveQrCodeView = useToolsStore((s) => s.setActiveQrCodeView)
  const setOptions = useQrCodeStore((s) => s.setOptions)
  const currentOptions = useQrCodeStore((s) => s.options)
  const payload = useQrPayload()

  const buildPreviewSvg = async (opts: QrStylingOptions): Promise<string | undefined> => {
    try {
      return await new QrEngine(opts, payload || 'https://inkstone.app').renderSvg(320, 320)
    } catch (error) {
      // Preview generation is best effort; the template is still saved with its options.
      console.warn('[qrcode/templates] preview svg generation failed', error)
      return undefined
    }
  }

  const loadTemplates = async () => {
    setLoading(true)
    try {
      const list = await fetchQrTemplates()
      setCustomTemplates(list.filter((tpl) => !tpl.isBuiltin))
    } catch {
      useUi.getState().toast({ title: t('tools.qrcode.templates.load_error'), tone: 'danger' })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadTemplates()
  }, [])

  const handleApplyPreset = (preset: QrPreset) => {
    useQrCodeStore.getState().applyPreset(preset)
    setActiveQrCodeView('generator')
    useUi.getState().toast({ title: t('tools.qrcode.templates.applied'), tone: 'success' })
  }

  const handleApplyCustom = (tpl: QrCodeTemplate) => {
    try {
      const validated = parseQrStylingOptions(JSON.parse(tpl.optionsJson))
      if (!validated) throw new Error('template options rejected')
      setOptions(validated)
      setActiveQrCodeView('generator')
      useUi.getState().toast({ title: t('tools.qrcode.templates.applied'), tone: 'success' })
    } catch {
      useUi.getState().toast({ title: t('tools.qrcode.templates.apply_error'), tone: 'danger' })
    }
  }

  const handleSaveCurrentAsTemplate = async () => {
    const name = await prompt({
      title: t('tools.qrcode.templates.prompt_name'),
    })
    if (!name?.trim()) return

    try {
      const previewSvg = await buildPreviewSvg(currentOptions)
      const created = await saveQrTemplate({
        name: name.trim(),
        category: 'custom',
        previewSvg,
        options: currentOptions,
      })
      setCustomTemplates((prev) => [created, ...prev])
      useUi.getState().toast({ title: t('tools.qrcode.templates.save_success'), tone: 'success' })
    } catch {
      useUi.getState().toast({ title: t('tools.qrcode.templates.save_error'), tone: 'danger' })
    }
  }

  const handleRename = async (tpl: QrCodeTemplate) => {
    const name = await prompt({
      title: t('tools.qrcode.templates.prompt_rename'),
      defaultValue: tpl.name,
    })
    if (!name?.trim() || name.trim() === tpl.name) return
    try {
      const updated = await updateQrTemplate(tpl.id, { name: name.trim() })
      setCustomTemplates((prev) => prev.map((item) => (item.id === tpl.id ? updated : item)))
      useUi.getState().toast({ title: t('tools.qrcode.templates.rename_success'), tone: 'success' })
    } catch {
      useUi.getState().toast({ title: t('tools.qrcode.templates.rename_error'), tone: 'danger' })
    }
  }

  const handleExportTemplates = () => {
    if (customTemplates.length === 0) return
    const exported = {
      version: 1,
      templates: customTemplates.map((tpl) => ({
        name: tpl.name,
        category: tpl.category,
        optionsJson: tpl.optionsJson,
      })),
    }
    saveBlobAsFile(
      new Blob([JSON.stringify(exported, null, 2)], { type: 'application/json;charset=utf-8' }),
      `inkstone-qr-templates-${Date.now()}.json`,
    )
  }

  const handleImportFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    try {
      const parsed = JSON.parse(await file.text()) as {
        templates?: Array<{ name?: string; category?: string; optionsJson?: string; options?: unknown }>
      }
      const entries = Array.isArray(parsed.templates) ? parsed.templates.slice(0, 50) : []
      const imported: QrCodeTemplate[] = []
      for (const entry of entries) {
        if (!entry || typeof entry.name !== 'string' || !entry.name.trim()) continue
        const rawOptions = entry.options ?? (entry.optionsJson ? JSON.parse(entry.optionsJson) : null)
        const validated = parseQrStylingOptions(rawOptions)
        if (!validated) continue
        const mergedOptions: QrStylingOptions = { ...currentOptions, ...validated }
        const created = await saveQrTemplate({
          name: entry.name.trim().slice(0, 80),
          category: 'custom',
          previewSvg: await buildPreviewSvg(mergedOptions),
          options: mergedOptions,
        })
        imported.push(created)
      }
      if (imported.length === 0) throw new Error('no valid templates')
      setCustomTemplates((prev) => [...imported, ...prev])
      useUi.getState().toast({
        title: t('tools.qrcode.templates.import_success', { count: imported.length }),
        tone: 'success',
      })
    } catch {
      useUi.getState().toast({ title: t('tools.qrcode.templates.import_error'), tone: 'danger' })
    } finally {
      event.target.value = ''
    }
  }

  const handleDelete = async (tpl: QrCodeTemplate) => {
    const confirmed = await confirm({
      title: t('tools.qrcode.templates.delete_confirm_title'),
      description: t('tools.qrcode.templates.delete_confirm_desc'),
      confirmLabel: t('tools.qrcode.templates.delete_confirm_button'),
      tone: 'danger',
    })
    if (!confirmed) return

    try {
      await deleteQrTemplate(tpl.id)
      setCustomTemplates((prev) => prev.filter((t) => t.id !== tpl.id))
      useUi.getState().toast({ title: t('tools.qrcode.templates.delete_success'), tone: 'success' })
    } catch {
      useUi.getState().toast({ title: t('tools.qrcode.templates.delete_error'), tone: 'danger' })
    }
  }

  const parseCustomOptions = (json: string): QrStylingOptions => {
    try {
      const validated = parseQrStylingOptions(JSON.parse(json))
      return validated ? { ...currentOptions, ...validated } : currentOptions
    } catch {
      return currentOptions
    }
  }

  const showCustom = selectedCategory === 'all' || selectedCategory === 'custom'
  const showBuiltin = selectedCategory !== 'custom'
  const filteredPresets = selectedCategory === 'all'
    ? QR_PRESETS
    : QR_PRESETS.filter((p) => p.category === selectedCategory)

  return (
    <div className="flex h-full flex-col p-4 md:p-6 overflow-y-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5 border-b border-[var(--border-subtle)] pb-4">
        <div>
          <h2 className="text-[length:var(--text-18)] font-bold text-[var(--text-primary)]">
            {t('tools.qrcode.templates.library_title')}
          </h2>
          <p className="text-[length:var(--text-13)] text-[var(--text-secondary)] mt-0.5">
            {t('tools.qrcode.templates.library_subtitle')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto shrink-0">
          <input
            ref={importInputRef}
            type="file"
            accept="application/json,.json"
            className="sr-only"
            onChange={handleImportFile}
          />
          <Button
            variant="secondary"
            size="sm"
            onClick={handleExportTemplates}
            disabled={customTemplates.length === 0}
            icon={<Download size={14} />}
          >
            {t('tools.qrcode.templates.export_json')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => importInputRef.current?.click()}
            icon={<Upload size={14} />}
          >
            {t('tools.qrcode.templates.import_json')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={loadTemplates}
            loading={loading}
            icon={<RefreshCw size={14} />}
          >
            {t('tools.qrcode.templates.refresh')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={handleSaveCurrentAsTemplate}
            icon={<Plus size={14} />}
          >
            {t('tools.qrcode.templates.save_current')}
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5 mb-5">
        {CATEGORIES.map((cat) => (
          <Button
            key={cat.id}
            variant={selectedCategory === cat.id ? 'primary' : 'secondary'}
            size="sm"
            aria-pressed={selectedCategory === cat.id}
            onClick={() => setSelectedCategory(cat.id)}
          >
            {t(cat.labelKey)}
          </Button>
        ))}
      </div>

      <div className="flex flex-col gap-8 pb-8">
        {showCustom && customTemplates.length > 0 && (
          <div>
            <div className="flex items-center gap-2 mb-3">
              <h3 className="text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
                {t('tools.qrcode.templates.custom_section')}
              </h3>
              <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.2 text-[length:var(--text-10)] font-semibold text-[var(--accent-on-soft)]">
                {customTemplates.length}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3.5">
              {customTemplates.map((tpl) => {
                const opts = parseCustomOptions(tpl.optionsJson)
                return (
                  <div
                    key={tpl.id}
                    className="group flex flex-col rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3 shadow-xs hover:border-[var(--accent)] transition-all"
                  >
                    <div className="flex h-36 w-full items-center justify-center overflow-hidden rounded-[var(--r-md)] bg-white p-2 shadow-xs mb-3">
                      <TemplateThumbnail options={opts} previewSvg={tpl.previewSvg} />
                    </div>

                    <div className="flex items-center justify-between mb-1">
                      <span className="truncate text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">
                        {tpl.name}
                      </span>
                      <div className="flex items-center gap-0.5">
                        <IconButton
                          size="sm"
                          label={t('tools.qrcode.templates.rename')}
                          onClick={() => handleRename(tpl)}
                        >
                          <Pencil size={13} className="text-[var(--text-secondary)]" />
                        </IconButton>
                        <IconButton
                          size="sm"
                          label={t('tools.qrcode.templates.delete')}
                          onClick={() => handleDelete(tpl)}
                        >
                          <Trash2 size={13} className="text-[var(--danger)]" />
                        </IconButton>
                      </div>
                    </div>

                    <div className="mt-auto pt-2">
                      <Button
                        variant="subtle"
                        size="sm"
                        block
                        onClick={() => handleApplyCustom(tpl)}
                        icon={<Undo2 size={13} />}
                      >
                        {t('tools.qrcode.templates.apply')}
                      </Button>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {showBuiltin && (
          <div>
            <div className="flex items-center gap-2 mb-3">
              <h3 className="text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
                {t('tools.qrcode.templates.builtin_section')}
              </h3>
              <span className="rounded-full bg-[var(--bg-sunken)] px-2 py-0.2 text-[length:var(--text-10)] font-semibold text-[var(--text-tertiary)]">
                {filteredPresets.length}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3.5">
              {filteredPresets.map((preset) => (
                <div
                  key={preset.id}
                  className="group flex flex-col rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3 shadow-xs hover:border-[var(--accent)] transition-all"
                >
                  <div className="flex h-36 w-full items-center justify-center overflow-hidden rounded-[var(--r-md)] bg-white p-2 shadow-xs mb-3">
                    <TemplateThumbnail options={preset.options} />
                  </div>

                  <div className="flex items-center justify-between gap-1 mb-1">
                    <span className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)] truncate">
                      {t(preset.nameKey)}
                    </span>
                    <span className="shrink-0 rounded bg-[var(--bg-sunken)] px-1.5 py-0.5 text-[length:var(--text-10)] text-[var(--text-tertiary)]">
                      {preset.category === 'minimal' && t('tools.qrcode.templates.cat_minimal')}
                      {preset.category === 'frame' && t('tools.qrcode.templates.cat_frame')}
                      {preset.category === 'artistic' && t('tools.qrcode.templates.cat_artistic')}
                      {preset.category === 'scenario' && t('tools.qrcode.templates.cat_scenario')}
                    </span>
                  </div>

                  <p className="text-[length:var(--text-11)] text-[var(--text-secondary)] line-clamp-2 mb-3 min-h-[30px]">
                    {t(preset.descriptionKey)}
                  </p>

                  <div className="mt-auto">
                    <Button
                      variant="secondary"
                      size="sm"
                      block
                      onClick={() => handleApplyPreset(preset)}
                    >
                      {t('tools.qrcode.templates.apply')}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
