import { ArrowDown, ArrowUp, Copy, Heart, Pencil, Pipette, Trash2 } from 'lucide-react'
import { IconButton } from '../../../../../components/primitives'
import { Tooltip, confirm } from '../../../../../components/overlay'
import { t } from '../../../../../lib/i18n'
import { useColorStudioStore } from '../../store'
import { SwatchOverlay } from '../SwatchOverlay'
import { LoadFailed } from './LoadFailed'

/** The saved single colors tab: swatches with edit, reorder, copy, delete and "use as seed". */
export function FavoritesColorsTab() {
  const favorites = useColorStudioStore((s) => s.favorites)
  const isLoading = useColorStudioStore((s) => s.isLoadingFavorites)
  const loadFailed = useColorStudioStore((s) => s.favoritesLoadFailed)
  const fetchFavorites = useColorStudioStore((s) => s.fetchFavorites)
  const removeFavorite = useColorStudioStore((s) => s.removeFavorite)
  const setCurrentHex = useColorStudioStore((s) => s.setCurrentHex)
  const copyColor = useColorStudioStore((s) => s.copyColor)
  const openEditFavorite = useColorStudioStore((s) => s.openEditFavorite)
  const moveFavorite = useColorStudioStore((s) => s.moveFavorite)

  const handleRemove = async (id: string) => {
    // A favorite is the only copy: there is no trash and no export, so deletion asks first.
    if (
      !(await confirm({
        title: t('tools.color.favorites.confirm_delete_favorite_title'),
        description: t('tools.color.favorites.confirm_delete_favorite'),
        tone: 'danger',
        confirmLabel: t('tools.color.common.delete'),
      }))
    ) {
      return
    }
    await removeFavorite(id)
  }

  return (
    <div className="space-y-4">
      {isLoading ? (
        <p className="py-16 text-center text-[length:var(--text-14)] text-[var(--text-tertiary)]">
          {t('tools.color.favorites.loading')}
        </p>
      ) : loadFailed ? (
        <LoadFailed onRetry={fetchFavorites} />
      ) : favorites.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 text-center text-[var(--text-tertiary)]">
          <Heart size={32} className="mb-2 opacity-50" />
          <p className="text-[length:var(--text-14)]">{t('tools.color.favorites.empty')}</p>
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3">
          {favorites.map((fav, index) => (
            <div
              key={fav.id}
              className="group flex flex-col overflow-hidden rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xs transition-all hover:border-[var(--accent)]"
            >
              <button
                type="button"
                aria-label={t('tools.color.swatch.use', { hex: fav.hex })}
                className="h-20 w-full cursor-pointer relative focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                style={{ backgroundColor: fav.hex }}
                onClick={() => setCurrentHex(fav.hex, 'favorites')}
              >
                <SwatchOverlay>
                  <Pipette size={16} className="text-[var(--on-scrim)] drop-shadow-sm" />
                </SwatchOverlay>
              </button>
              <div className="p-2.5">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[length:var(--text-12)] font-bold text-[var(--text-primary)] uppercase">
                    {fav.hex}
                  </span>
                  <div className="flex flex-wrap items-center justify-end gap-0.5">
                    <Tooltip label={t('tools.color.edit.action')}>
                      <IconButton
                        size="xs"
                        label={t('tools.color.edit.action')}
                        onClick={() => openEditFavorite(fav.id)}
                      >
                        <Pencil size={12} />
                      </IconButton>
                    </Tooltip>
                    <Tooltip label={t('tools.color.edit.move_up')}>
                      <IconButton
                        size="xs"
                        label={t('tools.color.edit.move_up')}
                        disabled={index === 0}
                        onClick={() => moveFavorite(fav.id, -1)}
                      >
                        <ArrowUp size={12} />
                      </IconButton>
                    </Tooltip>
                    <Tooltip label={t('tools.color.edit.move_down')}>
                      <IconButton
                        size="xs"
                        label={t('tools.color.edit.move_down')}
                        disabled={index === favorites.length - 1}
                        onClick={() => moveFavorite(fav.id, 1)}
                      >
                        <ArrowDown size={12} />
                      </IconButton>
                    </Tooltip>
                    <Tooltip label={t('tools.color.studio.copy')}>
                      <IconButton
                        size="xs"
                        label={t('tools.color.studio.copy')}
                        onClick={() => copyColor(fav.hex, fav.name || t('tools.color.favorites.title'))}
                      >
                        <Copy size={12} />
                      </IconButton>
                    </Tooltip>
                    <Tooltip label={t('tools.color.common.delete')}>
                      <IconButton
                        size="xs"
                        label={t('tools.color.common.delete')}
                        onClick={() => handleRemove(fav.id)}
                      >
                        <Trash2 size={12} />
                      </IconButton>
                    </Tooltip>
                  </div>
                </div>
                {fav.name && (
                  <p className="truncate text-[length:var(--text-11)] text-[var(--text-secondary)] mt-0.5">
                    {fav.name}
                  </p>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}