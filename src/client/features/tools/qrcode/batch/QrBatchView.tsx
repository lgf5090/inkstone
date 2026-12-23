import React, { useRef, useState } from 'react'
import {
  Archive,
  CheckCircle2,
  Dices,
  Layers,
  ListPlus,
} from 'lucide-react'
import { t } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { saveBlobAsFile } from '../engine/export-pipeline'
import { Button } from '../../../../components/primitives'
import { Segmented, Slider, Switch } from '../../../../components/form'
import { useQrCodeStore } from '../store'
import type { QrExportFormat } from '../../../../../shared/tools/qrcode/types'
import {
  MAX_BATCH_ITEMS,
  MAX_BATCH_SIZE,
  generateRandomString,
  runBatchGeneration,
  sanitizeFilenamePart,
  type BatchItemConfig,
} from './batch-engine'

export const QrBatchView: React.FC = () => {
  const [inputMode, setInputMode] = useState<'text' | 'random'>('text')
  const [linesText, setLinesText] = useState<string>(
    'https://inkstone.app/doc1\nhttps://inkstone.app/doc2\nhttps://inkstone.app/doc3'
  )
  const [randomCount, setRandomCount] = useState<number>(10)
  const [randomLength, setRandomLength] = useState<number>(12)
  const [filenamePrefix, setFilenamePrefix] = useState<string>('batch-qr-')

  const [format, setFormat] = useState<QrExportFormat>('png')
  const [size, setSize] = useState<number>(600)
  const [randomizeStyle, setRandomizeStyle] = useState<boolean>(false)

  const [isGenerating, setIsGenerating] = useState<boolean>(false)
  const [progress, setProgress] = useState<{ current: number; total: number } | null>(null)
  const [downloadReady, setDownloadReady] = useState<boolean>(false)
  const cancelRef = useRef<boolean>(false)

  const options = useQrCodeStore((s) => s.options)

  const handleStartBatch = async () => {
    let items: BatchItemConfig[] = []

    if (inputMode === 'text') {
      const lines = linesText
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
      if (lines.length === 0) return

      items = lines.map((text, idx) => ({
        text,
        filename: `${filenamePrefix}${idx + 1}-${text.slice(0, 16).replace(/[^\w-]/g, '_')}`,
      }))
    } else {
      for (let i = 0; i < randomCount; i++) {
        const text = generateRandomString(randomLength)
        items.push({
          text,
          filename: `${filenamePrefix}${i + 1}-${text}`,
        })
      }
    }

    if (items.length > MAX_BATCH_ITEMS) {
      useUi.getState().toast({ title: t('tools.qrcode.batch.limit', { max: MAX_BATCH_ITEMS }), tone: 'danger' })
      return
    }

    cancelRef.current = false
    setIsGenerating(true)
    setProgress({ current: 0, total: items.length })
    setDownloadReady(false)

    try {
      const zipBlob = await runBatchGeneration({
        items,
        size,
        format,
        randomizeStyle,
        baseOptions: options,
        onProgress: (current, total) => setProgress({ current, total }),
        isCancelled: () => cancelRef.current,
      })

      saveBlobAsFile(zipBlob, `${sanitizeFilenamePart(filenamePrefix)}bundle-${Date.now()}.zip`)
      setDownloadReady(true)
    } catch (err) {
      const message = String((err as Error)?.message ?? '')
      const cancelled = cancelRef.current || message.includes('BATCH_CANCELLED')
      const tooLarge = message.includes('BATCH_TOO_LARGE')
      useUi.getState().toast({
        title: cancelled
          ? t('tools.qrcode.batch.cancelled')
          : tooLarge
            ? t('tools.qrcode.batch.too_large')
            : t('tools.qrcode.batch.error'),
        tone: cancelled ? 'warning' : 'danger',
      })
    } finally {
      setIsGenerating(false)
    }
  }

  return (
    <div className="flex h-full flex-col overflow-y-auto p-4 sm:p-6 lg:p-8">
      <div className="mx-auto w-full max-w-4xl space-y-6">
        {/* Header */}
        <div className="border-b border-[var(--border-subtle)] pb-4">
          <div className="flex items-center gap-2">
            <Layers size={22} className="text-[var(--accent)]" />
            <h2 className="text-xl font-bold text-[var(--text-primary)]">
              {t('tools.qrcode.batch.title')}
            </h2>
          </div>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            {t('tools.qrcode.batch.subtitle')}
          </p>
        </div>

        {/* Input Mode Selector */}
        <div
          role="tablist"
          aria-label={t('tools.qrcode.batch.mode_label')}
          className="flex items-center gap-2 border-b border-[var(--border-subtle)] pb-3"
        >
          <Button
            variant={inputMode === 'text' ? 'primary' : 'secondary'}
            size="sm"
            role="tab"
            aria-selected={inputMode === 'text'}
            onClick={() => setInputMode('text')}
            icon={<ListPlus size={14} />}
          >
            {t('tools.qrcode.batch.mode_lines')}
          </Button>
          <Button
            variant={inputMode === 'random' ? 'primary' : 'secondary'}
            size="sm"
            role="tab"
            aria-selected={inputMode === 'random'}
            onClick={() => setInputMode('random')}
            icon={<Dices size={14} />}
          >
            {t('tools.qrcode.batch.mode_random')}
          </Button>
        </div>

        {/* Main Configuration Card */}
        <div className="grid grid-cols-1 gap-6 md:grid-cols-12">
          {/* Data Source Column */}
          <div className="space-y-4 md:col-span-7">
            {inputMode === 'text' ? (
              <div className="space-y-2">
                <label className="text-xs font-semibold text-[var(--text-primary)]">
                  {t('tools.qrcode.batch.lines_label')}
                </label>
                <textarea
                  rows={8}
                  value={linesText}
                  onChange={(e) => setLinesText(e.target.value)}
                  placeholder={t('tools.qrcode.batch.lines_placeholder')}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3.5 font-mono text-xs text-[var(--text-primary)] placeholder-[var(--text-tertiary)] focus:border-[var(--accent)] focus:outline-hidden"
                />
                <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  {t('tools.qrcode.batch.lines_count', {
                    count: linesText.split('\n').filter((l) => l.trim()).length,
                  })}
                </span>
              </div>
            ) : (
              <div className="space-y-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-4">
                <Slider
                  label={t('tools.qrcode.batch.random_amount')}
                  min={2}
                  max={100}
                  step={1}
                  value={randomCount}
                  onChange={setRandomCount}
                />

                <Slider
                  label={t('tools.qrcode.batch.random_length')}
                  min={4}
                  max={40}
                  step={1}
                  value={randomLength}
                  onChange={setRandomLength}
                  suffix=" chars"
                />
              </div>
            )}
          </div>

          {/* Export Settings Column */}
          <div className="space-y-4 md:col-span-5">
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-4 space-y-4">
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--text-secondary)]">
                  {t('tools.qrcode.batch.filename_prefix')}
                </label>
                <input
                  type="text"
                  value={filenamePrefix}
                  onChange={(e) => setFilenamePrefix(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-3 py-1.5 text-xs text-[var(--text-primary)] font-mono"
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--text-secondary)]">
                  {t('tools.qrcode.export.format_label')}
                </label>
                <Segmented<QrExportFormat>
                  label={t('tools.qrcode.export.format_label')}
                  value={format}
                  size="sm"
                  onChange={setFormat}
                  options={[
                    { value: 'png', label: 'PNG' },
                    { value: 'jpg', label: 'JPG' },
                    { value: 'svg', label: 'SVG' },
                    { value: 'webp', label: 'WEBP' },
                  ]}
                />
              </div>

              {isGenerating && (
                <Button variant="secondary" size="sm" block onClick={() => { cancelRef.current = true }}>
                  {t('tools.qrcode.batch.cancel')}
                </Button>
              )}

              <Slider
                label={t('tools.qrcode.export.size_label')}
                min={300}
                max={MAX_BATCH_SIZE}
                step={50}
                value={Math.min(size, MAX_BATCH_SIZE)}
                onChange={setSize}
                suffix="px"
              />

              <div className="border-t border-[var(--border-subtle)] pt-3">
                <div className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                  <Switch
                    checked={randomizeStyle}
                    onChange={setRandomizeStyle}
                    label={t('tools.qrcode.batch.randomize_styles')}
                  />
                  <span>{t('tools.qrcode.batch.randomize_styles')}</span>
                </div>
              </div>
            </div>

            {/* Action Card */}
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-4 space-y-3">
              <Button
                variant="primary"
                block
                disabled={isGenerating}
                loading={isGenerating}
                aria-label={t('tools.qrcode.batch.generate_zip')}
                onClick={handleStartBatch}
                icon={isGenerating ? undefined : <Archive size={15} />}
              >
                {isGenerating
                  ? t('tools.qrcode.batch.generating_progress', {
                      current: progress?.current ?? 0,
                      total: progress?.total ?? 0,
                    })
                  : t('tools.qrcode.batch.generate_zip')}
              </Button>

              {downloadReady && (
                <div className="flex items-center gap-1.5 text-[length:var(--text-12)] text-success">
                  <CheckCircle2 size={14} />
                  <span>{t('tools.qrcode.batch.download_finished')}</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
