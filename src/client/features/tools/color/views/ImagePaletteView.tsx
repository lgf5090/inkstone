import {
  Copy,
  Download,
  Heart,
  Image as ImageIcon,
  Loader2,
  Palette,
  Pipette,
  Sparkles,
  Upload,
} from 'lucide-react'
import { COLOR_EXTRACT_MAX, COLOR_EXTRACT_MIN } from '@shared/tools/color/contract'
import { Button, IconButton } from '../../../../components/primitives'
import { Slider } from '../../../../components/form'
import { Tooltip } from '../../../../components/overlay'
import { t } from '../../../../lib/i18n'
import { useColorStudioStore } from '../store'
import { AiPosterModal } from '../components/AiPosterModal'
import { SwatchOverlay } from '../components/SwatchOverlay'
import { useImagePalette } from '../lib/use-image-palette'

export { imageFileRejection, type ImageFileRejection } from '../lib/use-image-palette'

export function ImagePaletteView() {
  const {
    imageSrc,
    maxColors,
    setMaxColors,
    dominantColor,
    extractedPalette,
    isExtracting,
    isInterpreting,
    interpretations,
    isPosterModalOpen,
    setIsPosterModalOpen,
    isDragging,
    fileInputRef,
    canvasRef,
    handleFileChange,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    handleRequestInterpretations,
    handleSavePalette,
  } = useImagePalette()

  const setCurrentHex = useColorStudioStore((s) => s.setCurrentHex)
  const copyColor = useColorStudioStore((s) => s.copyColor)
  const addFavorite = useColorStudioStore((s) => s.addFavorite)
  const openExportPaletteModal = useColorStudioStore((s) => s.openExportPaletteModal)

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto p-4 sm:p-6 space-y-6 bg-[var(--bg-base)]">
      {/* Hidden processing canvas */}
      <canvas ref={canvasRef} className="hidden" aria-hidden="true" />

      {/* Header */}
      <div>
        <h2 className="text-[length:var(--text-18)] font-bold text-[var(--text-primary)]">
          {t('tools.color.image.title')}
        </h2>
        <p className="mt-1 text-[length:var(--text-13)] text-[var(--text-secondary)]">
          {t('tools.color.image.subtitle')}
        </p>
      </div>

      {/* Upload & Preview Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Image preview & drop zone */}
        <div className="lg:col-span-5 flex flex-col space-y-4">
          <div
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            className={`relative flex flex-col items-center justify-center min-h-[260px] max-h-[360px] overflow-hidden rounded-[var(--r-lg)] border-2 border-dashed transition-colors ${
              isDragging
                ? 'border-[var(--accent)] bg-[var(--bg-raised)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]'
            }`}
          >
            {imageSrc ? (
              <div className="relative group flex h-full w-full items-center justify-center p-2">
                <img
                  src={imageSrc}
                  alt={t('tools.color.image.preview_alt')}
                  className="max-h-[320px] max-w-full rounded-[var(--r-md)] object-contain shadow-xs"
                />
                <div className="absolute top-4 right-4 flex items-center gap-1.5 opacity-90 transition-opacity">
                  <Tooltip label={t('tools.color.image.change_image')}>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => fileInputRef.current?.click()}
                      className="shadow-sm"
                    >
                      <Upload size={14} className="mr-1" />
                      {t('tools.color.image.upload_prompt')}
                    </Button>
                  </Tooltip>
                </div>
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center p-6 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--bg-sunken)] text-[var(--text-tertiary)] mb-3">
                  <ImageIcon size={24} />
                </div>
                <p className="text-[length:var(--text-14)] font-medium text-[var(--text-primary)]">
                  {t('tools.color.image.upload_prompt')}
                </p>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => fileInputRef.current?.click()}
                  className="mt-4"
                >
                  <Upload size={14} className="mr-1.5" />
                  {t('tools.color.image.upload_button')}
                </Button>
              </div>
            )}

            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              onChange={handleFileChange}
              // Not `hidden`: a `display:none` input cannot open a picker in every engine, and the drop zone
              // above is the control the reader actually uses, so this stays out of the tab order and the tree.
              className="sr-only"
              aria-hidden="true"
              tabIndex={-1}
            />
          </div>

          {/* Color count slider */}
          <div className="flex items-center justify-between rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3">
            <span className="text-[length:var(--text-13)] font-medium text-[var(--text-secondary)]">
              {t('tools.color.image.extract_count')}: {maxColors}
            </span>
            <div className="flex items-center gap-3">
              <Slider
                value={maxColors}
                min={COLOR_EXTRACT_MIN}
                max={COLOR_EXTRACT_MAX}
                onChange={setMaxColors}
                label={t('tools.color.image.extract_count')}
                className="w-28"
              />
            </div>
          </div>
        </div>

        {/* Right: Extracted colors & actions */}
        <div className="lg:col-span-7 flex flex-col space-y-6">
          {/* Dominant color hero card */}
          <div className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[var(--border-subtle)]">
              <span className="text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
                {t('tools.color.image.dominant')}
              </span>
              <div className="flex items-center gap-1.5">
                <Tooltip label={t('tools.color.studio.seed_color')}>
                  <IconButton
                    size="sm"
                    label={t('tools.color.studio.seed_color')}
                    onClick={() => setCurrentHex(dominantColor, 'image')}
                  >
                    <Pipette size={14} />
                  </IconButton>
                </Tooltip>
                <Tooltip label={t('tools.color.studio.copy')}>
                  <IconButton
                    size="sm"
                    label={t('tools.color.studio.copy')}
                    onClick={() => copyColor(dominantColor, t('tools.color.image.dominant_name'))}
                  >
                    <Copy size={14} />
                  </IconButton>
                </Tooltip>
                <Tooltip label={t('tools.color.favorites.title')}>
                  <IconButton
                    size="sm"
                    label={t('tools.color.favorites.title')}
                    onClick={() => addFavorite(dominantColor, t('tools.color.image.dominant_favorite'))}
                  >
                    <Heart size={14} />
                  </IconButton>
                </Tooltip>
              </div>
            </div>

            <div className="mt-4 flex items-center gap-4">
              <div
                className="h-16 w-24 shrink-0 rounded-[var(--r-md)] border border-black/10 shadow-inner"
                style={{ backgroundColor: dominantColor }}
              />
              <div className="min-w-0 flex-1">
                <p className="font-mono text-[length:var(--text-18)] font-bold text-[var(--text-primary)] uppercase">
                  {dominantColor}
                </p>
                <p className="text-[length:var(--text-12)] text-[var(--text-secondary)] mt-0.5">
                  {t('tools.color.image.centroid_desc')}
                </p>
              </div>
            </div>
          </div>

          {/* Palette grid */}
          <div className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[var(--border-subtle)]">
              <span className="text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
                {t('tools.color.image.palette')} ({extractedPalette.length})
              </span>
              {/* Four labelled buttons: measured 494px inside a 372px card at 420px, so they wrap. */}
              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={isInterpreting}
                  onClick={handleRequestInterpretations}
                >
                  {isInterpreting ? (
                    <Loader2 size={14} className="mr-1.5 animate-spin" />
                  ) : (
                    <Sparkles size={14} className="mr-1.5 text-[var(--accent)]" />
                  )}
                  {t('tools.color.image.ai_namer')}
                </Button>
                <Button size="sm" variant="secondary" onClick={handleSavePalette}>
                  <Palette size={14} className="mr-1.5" />
                  {t('tools.color.create_palette.save')}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={extractedPalette.length === 0}
                  onClick={() =>
                    openExportPaletteModal({
                      title: t('tools.color.image.export_title'),
                      colors: extractedPalette,
                    })
                  }
                >
                  <Download size={14} className="mr-1.5" />
                  {t('tools.color.export.title')}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => setIsPosterModalOpen(true)}
                >
                  <ImageIcon size={14} className="mr-1.5" />
                  {t('tools.color.image.generate_poster')}
                </Button>
              </div>
            </div>

            {isExtracting ? (
              <div className="flex items-center justify-center py-12">
                <Loader2 size={24} className="animate-spin text-[var(--accent)]" />
              </div>
            ) : (
              <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3">
                {extractedPalette.map((hex, index) => {
                  const interp = interpretations.find(
                    (item) => item.hex.toLowerCase() === hex.toLowerCase(),
                  )
                  return (
                    <div
                      key={`${hex}-${index}`}
                      className="group flex flex-col overflow-hidden rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] transition-all hover:border-[var(--accent)]"
                    >
                      <button
                        type="button"
                        aria-label={t('tools.color.swatch.use', { hex })}
                        className="h-16 w-full cursor-pointer relative focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        style={{ backgroundColor: hex }}
                        onClick={() => setCurrentHex(hex, 'image')}
                      >
                        <SwatchOverlay>
                          <Pipette size={16} className="text-[var(--on-scrim)] drop-shadow-sm" />
                        </SwatchOverlay>
                      </button>
                      <div className="p-2.5">
                        <div className="flex items-center justify-between">
                          <span className="font-mono text-[length:var(--text-12)] font-semibold text-[var(--text-primary)] uppercase">
                            {hex}
                          </span>
                          <Tooltip label={t('tools.color.studio.copy')}>
                            <IconButton
                              size="xs"
                              label={t('tools.color.studio.copy')}
                              onClick={() => copyColor(hex)}
                            >
                              <Copy size={12} />
                            </IconButton>
                          </Tooltip>
                        </div>
                        {interp && (
                          <div className="mt-1">
                            <span className="text-[length:var(--text-12)] font-medium text-[var(--accent)]">
                              {interp.name}
                            </span>
                            {interp.story && (
                              <p className="truncate text-[length:var(--text-11)] text-[var(--text-tertiary)] mt-0.5">
                                {interp.story}
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Wallpaper Poster Modal */}
      <AiPosterModal
        open={isPosterModalOpen}
        onClose={() => setIsPosterModalOpen(false)}
        imageSrc={imageSrc}
        colors={[dominantColor, ...extractedPalette]}
        interpretations={interpretations}
        themeTitle={t('tools.color.image.poster_theme')}
      />
    </div>
  )
}