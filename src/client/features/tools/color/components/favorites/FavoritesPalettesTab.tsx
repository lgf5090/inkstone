import { ArrowDown, ArrowUp, Download, Heart, Palette, Pencil, Plus, Trash2 } from 'lucide-react'
import { Button, IconButton } from '../../../../../components/primitives'
import { Tooltip, confirm } from '../../../../../components/overlay'
import { t } from '../../../../../lib/i18n'
import { useColorStudioStore } from '../../store'
import { PaletteHealthSummary } from '../PaletteHealthSummary'
import { LoadFailed } from './LoadFailed'

/** The saved palettes tab: swatch strips, favorite toggle, health summary, reorder, export and delete. */
export function FavoritesPalettesTab() {
  const palettes = useColorStudioStore((s) => s.palettes)
  const isLoading = useColorStudioStore((s) => s.isLoadingPalettes)
  const loadFailed = useColorStudioStore((s) => s.palettesLoadFailed)
  const fetchPalettes = useColorStudioStore((s) => s.fetchPalettes)
  const removePalette = useColorStudioStore((s) => s.removePalette)
  const togglePaletteFavorite = useColorStudioStore((s) => s.togglePaletteFavorite)
  const openCreatePaletteModal = useColorStudioStore((s) => s.openCreatePaletteModal)
  const openExportPaletteModal = useColorStudioStore((s) => s.openExportPaletteModal)
  const openEditPalette = useColorStudioStore((s) => s.openEditPalette)
  const movePalette = useColorStudioStore((s) => s.movePalette)
  const setCurrentHex = useColorStudioStore((s) => s.setCurrentHex)

  const handleRemove = async (id: string) => {
    if (
      !(await confirm({
        title: t('tools.color.favorites.confirm_delete_palette_title'),
        description: t('tools.color.favorites.confirm_delete_palette'),
        tone: 'danger',
        confirmLabel: t('tools.color.common.delete'),
      }))
    ) {
      return
    }
    await removePalette(id)
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <span className="text-[length:var(--text-13)] text-[var(--text-secondary)]">
          {t('tools.color.favorites.palettes_desc')}
        </span>
        <Button size="sm" variant="primary" onClick={openCreatePaletteModal}>
          <Plus size={14} className="mr-1.5" />
          {t('tools.color.create_palette.title')}
        </Button>
      </div>

      {isLoading ? (
        <p className="py-16 text-center text-[length:var(--text-14)] text-[var(--text-tertiary)]">
          {t('tools.color.favorites.loading')}
        </p>
      ) : loadFailed ? (
        <LoadFailed onRetry={fetchPalettes} />
      ) : palettes.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 py-16 text-center text-[var(--text-tertiary)]">
          <Palette size={32} className="opacity-50" />
          <p className="text-[length:var(--text-14)]">{t('tools.color.favorites.empty_palettes')}</p>
          <Button size="sm" variant="secondary" onClick={openCreatePaletteModal}>
            <Plus size={14} className="mr-1.5" />
            {t('tools.color.create_palette.title')}
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
          {palettes.map((p, index) => {
            const hexList = p.colors.map((c) => c.hex)
            return (
              <div
                key={p.id}
                className="flex flex-col overflow-hidden rounded-[var(--r-xl)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xs transition-all hover:border-[var(--accent)]"
              >
                {/* Swatch Strip */}
                <div className="flex h-16 w-full overflow-hidden">
                  {p.colors.map((c, i) => (
                    <button
                      key={i}
                      type="button"
                      aria-label={t('tools.color.swatch.use', { hex: c.hex })}
                      className="h-full min-w-4 cursor-pointer transition-opacity hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)]"
                      style={{ backgroundColor: c.hex, flexGrow: c.ratio && c.ratio > 0 ? c.ratio : 1 }}
                      title={c.hex}
                      onClick={() => setCurrentHex(c.hex, 'palette')}
                    />
                  ))}
                </div>

                {/* Palette details */}
                <div className="p-3.5 flex flex-col space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="truncate text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
                      {p.title}
                    </span>
                    <button
                      type="button"
                      aria-label={t('tools.color.favorites.toggle_palette_favorite')}
                      aria-pressed={Boolean(p.isFavorite)}
                      onClick={() => togglePaletteFavorite(p.id)}
                      className={`p-1 rounded-full transition-colors ${
                        p.isFavorite
                          ? 'text-[var(--danger)]'
                          : 'text-[var(--text-tertiary)] hover:text-[var(--danger)]'
                      }`}
                    >
                      <Heart size={14} className={p.isFavorite ? 'fill-current' : ''} />
                    </button>
                  </div>

                  {p.description && (
                    <p className="line-clamp-2 text-[length:var(--text-12)] text-[var(--text-secondary)]">
                      {p.description}
                    </p>
                  )}
                  <PaletteHealthSummary colors={hexList} />

                  <div className="flex items-center justify-between pt-2 border-t border-[var(--border-subtle)]">
                    <span className="text-[length:var(--text-10)] text-[var(--text-tertiary)] uppercase font-mono">
                      {t('tools.color.favorites.palette_meta', {
                        source: p.sourceType,
                        count: p.colors.length,
                      })}
                    </span>
                    <div className="flex flex-wrap items-center justify-end gap-1">
                      <Tooltip label={t('tools.color.edit.action')}>
                        <IconButton
                          size="xs"
                          label={t('tools.color.edit.action')}
                          onClick={() => openEditPalette(p.id)}
                        >
                          <Pencil size={12} />
                        </IconButton>
                      </Tooltip>
                      <Tooltip label={t('tools.color.edit.move_up')}>
                        <IconButton
                          size="xs"
                          label={t('tools.color.edit.move_up')}
                          disabled={index === 0}
                          onClick={() => movePalette(p.id, -1)}
                        >
                          <ArrowUp size={12} />
                        </IconButton>
                      </Tooltip>
                      <Tooltip label={t('tools.color.edit.move_down')}>
                        <IconButton
                          size="xs"
                          label={t('tools.color.edit.move_down')}
                          disabled={index === palettes.length - 1}
                          onClick={() => movePalette(p.id, 1)}
                        >
                          <ArrowDown size={12} />
                        </IconButton>
                      </Tooltip>
                      <Tooltip label={t('tools.color.export.title')}>
                        <IconButton
                          size="xs"
                          label={t('tools.color.export.title')}
                          onClick={() =>
                            openExportPaletteModal({
                              title: p.title,
                              colors: hexList,
                            })
                          }
                        >
                          <Download size={12} />
                        </IconButton>
                      </Tooltip>
                      <Tooltip label={t('tools.color.favorites.delete_palette')}>
                        <IconButton
                          size="xs"
                          label={t('tools.color.favorites.delete_palette')}
                          onClick={() => handleRemove(p.id)}
                        >
                          <Trash2 size={12} />
                        </IconButton>
                      </Tooltip>
                    </div>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}