import { useMemo } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  CircleHelp,
  ShieldCheck,
  XCircle,
} from 'lucide-react'
import { cn } from '../../../../lib/cn'
import { t } from '../../../../lib/i18n'
import { useIdPhotoStore } from '../store'
import { specLabel } from '../spec-label'
import { checkIdPhotoCompliance } from '../engine/compliance-engine'
import { exportFingerprint } from '../engine/export-format'

export function IdPhotoComplianceView() {
  const getActiveSpec = useIdPhotoStore((s) => s.getActiveSpec)
  const imageElement = useIdPhotoStore((s) => s.imageElement)
  const sourceSize = useIdPhotoStore((s) => s.sourceSize)
  const workingSize = useIdPhotoStore((s) => s.workingSize)
  const adjustOptions = useIdPhotoStore((s) => s.adjustOptions)
  const exportFormat = useIdPhotoStore((s) => s.exportFormat)
  const targetMaxKb = useIdPhotoStore((s) => s.targetMaxKb)
  const lastExport = useIdPhotoStore((s) => s.lastExport)
  const headBox = useIdPhotoStore((s) => s.headBox)

  const activeSpec = getActiveSpec()
  const hasImage = Boolean(imageElement)
  const currentFingerprint = exportFingerprint(activeSpec, adjustOptions, exportFormat, targetMaxKb)
  const matchingExport = lastExport?.fingerprint === currentFingerprint ? lastExport : null

  const report = useMemo(() => {
    const source = workingSize ?? sourceSize
    const manualCrop =
      adjustOptions.cropX !== undefined &&
      adjustOptions.cropY !== undefined &&
      adjustOptions.cropWidth &&
      adjustOptions.cropHeight
        ? {
            cropX: adjustOptions.cropX,
            cropY: adjustOptions.cropY,
            cropWidth: adjustOptions.cropWidth,
            cropHeight: adjustOptions.cropHeight,
          }
        : undefined
    const outputWidth = matchingExport?.widthPx ?? activeSpec.widthPx
    const outputHeight = matchingExport?.heightPx ?? activeSpec.heightPx

    return checkIdPhotoCompliance({
      spec: activeSpec,
      hasImage,
      actualWidthPx: hasImage ? outputWidth : undefined,
      actualHeightPx: hasImage ? outputHeight : undefined,
      sourceWidthPx: source?.width,
      sourceHeightPx: source?.height,
      manualCrop,
      rotation: adjustOptions.rotation ?? 0,
      fileSizeBytes: matchingExport?.bytes,
      bgColorHex: adjustOptions.bgType === 'gradient' ? undefined : adjustOptions.bgColor,
      bgGradient: adjustOptions.bgType === 'gradient',
      faceBoxEstimated: Boolean(headBox),
      faceBox: headBox
        ? {
            x: headBox.x * outputWidth,
            y: headBox.y * outputHeight,
            width: headBox.width * outputWidth,
            height: headBox.height * outputHeight,
          }
        : undefined,
    })
  }, [activeSpec, hasImage, sourceSize, workingSize, adjustOptions, matchingExport, headBox])

  const verdictTone =
    report.verdict === 'pass'
      ? 'bg-[var(--success-soft)] text-[var(--success)]'
      : report.verdict === 'fail'
        ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
        : 'bg-[var(--warning-soft)] text-[var(--warning)]'

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-y-auto p-4 sm:p-6 max-w-4xl mx-auto gap-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[var(--border-subtle)]">
        <div className="flex items-center gap-2.5">
          <div className="flex h-10 w-10 items-center justify-center rounded-[var(--r-md)] bg-[var(--accent-soft)] text-[var(--accent-on-soft)]">
            <ShieldCheck size={22} aria-hidden />
          </div>
          <div>
            <h2 className="text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">
              {t('tools.id_photo.compliance.title')}
            </h2>
            <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
              {activeSpec.flagEmoji && <span className="mr-1" aria-hidden>{activeSpec.flagEmoji}</span>}
              {specLabel(activeSpec)} ({activeSpec.widthMm}×{activeSpec.heightMm} {t('tools.id_photo.unit.mm')})
            </p>
          </div>
        </div>

        <div
          data-compliance-verdict={report.verdict}
          role="status"
          aria-live="polite"
          className={cn(
            'flex items-center gap-1.5 rounded-full px-3 py-1 font-semibold text-[length:var(--text-13)]',
            verdictTone,
          )}
        >
          {report.verdict === 'pass' ? (
            <CheckCircle2 size={16} aria-hidden />
          ) : report.verdict === 'fail' ? (
            <XCircle size={16} aria-hidden />
          ) : (
            <AlertTriangle size={16} aria-hidden />
          )}
          <span>
            {t('tools.id_photo.compliance.score_label')}: {report.score ?? '—'}
          </span>
        </div>
      </div>

      {!hasImage ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-[var(--r-md)] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-8 text-center">
          <CircleHelp size={28} className="text-[var(--text-tertiary)]" aria-hidden />
          <p className="text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
            {t('tools.id_photo.compliance.empty_title')}
          </p>
          <p className="max-w-[360px] text-[length:var(--text-12)] text-[var(--text-tertiary)]">
            {t('tools.id_photo.compliance.empty_desc')}
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {report.checks.map((check) => {
            const isPass = check.level === 'pass'
            const isWarn = check.level === 'warning'
            const isUnknown = check.level === 'unknown'
            const message = isUnknown
              ? t('tools.id_photo.compliance.unknown')
              : check.message === 'gradient'
                ? t('tools.id_photo.compliance.bg_gradient')
                : check.estimated
                  ? `${check.message} · ${t('tools.id_photo.compliance.estimated')}`
                  : check.message
            return (
              <div
                key={check.id}
                className={cn(
                  'flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-[var(--r-md)] border p-3.5',
                  'transition-[background-color] duration-[var(--dur-fast)]',
                  isPass
                    ? 'border-[var(--border-subtle)] bg-[var(--success-soft)]'
                    : isWarn
                      ? 'border-[var(--border-subtle)] bg-[var(--warning-soft)]'
                      : isUnknown
                        ? 'border-[var(--border-subtle)] bg-[var(--bg-sunken)]'
                        : 'border-[var(--border-subtle)] bg-[var(--danger-soft)]',
                )}
              >
                <div className="flex items-start gap-3">
                  <div className="mt-0.5">
                    {isPass ? (
                      <CheckCircle2 size={18} className="text-[var(--success)]" aria-hidden />
                    ) : isWarn ? (
                      <AlertTriangle size={18} className="text-[var(--warning)]" aria-hidden />
                    ) : isUnknown ? (
                      <CircleHelp size={18} className="text-[var(--text-tertiary)]" aria-hidden />
                    ) : (
                      <XCircle size={18} className="text-[var(--danger)]" aria-hidden />
                    )}
                  </div>
                  <div className="flex flex-col gap-0.5">
                    <h4 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">
                      {t(check.titleKey)}
                    </h4>
                    <p className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
                      {message}
                    </p>
                  </div>
                </div>

                {(check.currentValue || check.expectedValue) && (
                  <div className="flex sm:flex-col items-end gap-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                    {check.expectedValue && (
                      <span>{t('tools.id_photo.common.standard')}: {check.expectedValue}</span>
                    )}
                    {check.currentValue && (
                      <span className="font-mono text-[var(--text-secondary)]">
                        {t('tools.id_photo.common.current')}: {check.currentValue}
                      </span>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {headBox && (
        <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          {t('tools.id_photo.compliance.head_estimate')}
        </p>
      )}

      {!matchingExport && (
        <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
          {t('tools.id_photo.compliance.export_hint')}
        </p>
      )}

      <div className="flex flex-col gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-4">
        <h4 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">
          {t('tools.id_photo.compliance.tip_title')}
        </h4>
        <ul className="list-disc list-inside space-y-1 text-[length:var(--text-12)] text-[var(--text-secondary)]">
          <li>{t('tools.id_photo.compliance.tip_1')}</li>
          <li>{t('tools.id_photo.compliance.tip_2')}</li>
          <li>{t('tools.id_photo.compliance.tip_3')}</li>
        </ul>
      </div>
    </div>
  )
}