import { useMemo, useState } from 'react'
import { Award, Plus, Star, Trash2 } from 'lucide-react'
import { BUILTIN_ID_PHOTO_SPECS } from '@shared/tools/id-photo/specs'
import type { IdPhotoSpec } from '@shared/tools/id-photo/types'
import { cn } from '../../../../lib/cn'
import { t } from '../../../../lib/i18n'
import { usePinyinVersion } from '../../../../lib/pinyin'
import { Input } from '../../../../components/form'
import { Button, IconButton } from '../../../../components/primitives'
import { confirm } from '../../../../components/overlay'
import { useUi } from '../../../../store/ui'
import { navigateToAddress } from '../../../../lib/app-history'
import { toolsPathForSubmodule, useToolsStore } from '../../store'
import { useIdPhotoStore } from '../store'
import { specLabel } from '../spec-label'
import { describeSizeLimit } from './size-limit'
import { filterSpecs, SPEC_CATEGORIES, type SpecCategoryFilter } from './filter-specs'

export function IdPhotoSpecsView() {
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState<SpecCategoryFilter>('all')
  const pinyinVersion = usePinyinVersion()

  const selectedSpecId = useIdPhotoStore((s) => s.selectedSpecId)
  const setSelectedSpecId = useIdPhotoStore((s) => s.setSelectedSpecId)
  const customSpecs = useIdPhotoStore((s) => s.customSpecs)
  const toggleCustomSpecFavorite = useIdPhotoStore((s) => s.toggleCustomSpecFavorite)
  const deleteCustomSpec = useIdPhotoStore((s) => s.deleteCustomSpec)
  const setCustomSpecModalOpen = useIdPhotoStore((s) => s.setCustomSpecModalOpen)
  const setActiveIdPhotoView = useToolsStore((s) => s.setActiveIdPhotoView)

  const allSpecs = useMemo(() => {
    return [...customSpecs, ...BUILTIN_ID_PHOTO_SPECS]
  }, [customSpecs])

  const filteredSpecs = useMemo(
    () => filterSpecs(allSpecs, search, category, specLabel),
    [allSpecs, category, search, pinyinVersion],
  )

  const toggleFavorite = async (e: React.MouseEvent, spec: IdPhotoSpec) => {
    e.stopPropagation()
    try {
      await toggleCustomSpecFavorite(spec.id)
    } catch (error) {
      useUi.getState().toast({
        title: t('tools.id_photo.specs.favorite_failed'),
        ...(error instanceof Error && error.message ? { description: error.message } : {}),
        tone: 'danger',
      })
    }
  }

  const handleDeleteSpec = async (e: React.MouseEvent, spec: IdPhotoSpec) => {
    e.stopPropagation()
    const confirmed = await confirm({
      title: t('tools.id_photo.specs.delete_title'),
      description: t('tools.id_photo.specs.delete_desc', { name: specLabel(spec) }),
      confirmLabel: t('tools.id_photo.common.delete'),
      cancelLabel: t('tools.id_photo.common.cancel'),
      tone: 'danger',
    })
    if (!confirmed) return
    try {
      const outcome = await deleteCustomSpec(spec.id)
      if (outcome.defaultUpdateFailed) {
        useUi.getState().toast({ title: t('tools.id_photo.specs.delete_default_failed'), tone: 'warning' })
        return
      }
      const fellBack = outcome.resetSelected || outcome.resetDefault
      useUi.getState().toast({
        title: t('tools.id_photo.specs.delete_success'),
        ...(fellBack ? { description: t('tools.id_photo.specs.delete_fallback') } : {}),
        tone: 'default',
      })
    } catch (error) {
      useUi.getState().toast({
        title: t('tools.id_photo.specs.delete_failed'),
        ...(error instanceof Error && error.message ? { description: error.message } : {}),
        tone: 'danger',
      })
    }
  }

  const selectSpec = (specId: string) => {
    setSelectedSpecId(specId)
    setActiveIdPhotoView('studio')
    navigateToAddress(toolsPathForSubmodule('id_photo'), 'view=studio')
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-y-auto p-4 sm:p-6 max-w-5xl mx-auto gap-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[var(--border-subtle)]">
        <div className="flex items-center gap-2.5">
          <div className="flex h-10 w-10 items-center justify-center rounded-[var(--r-md)] bg-[var(--accent-soft)] text-[var(--accent-on-soft)]">
            <Award size={22} aria-hidden />
          </div>
          <div>
            <h2 className="text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">
              {t('tools.id_photo.nav.specs')}
            </h2>
            <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
              {allSpecs.length} {t('tools.id_photo.common.available_specs')}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="primary"
            onClick={() => setCustomSpecModalOpen(true)}
          >
            <Plus size={14} aria-hidden className="mr-1" />
            <span>{t('tools.id_photo.spec.add_custom')}</span>
          </Button>
        </div>
      </div>

      {/* Filter and Search */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
        <div className="relative flex-1">
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('tools.id_photo.spec.search_placeholder')}
            aria-label={t('tools.id_photo.spec.search_placeholder')}
          />
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto pb-1" role="group" aria-label={t('tools.id_photo.spec.category_group')}>
          {SPEC_CATEGORIES.map((c) => {
            const active = category === c.id
            return (
              <button
                key={c.id}
                type="button"
                aria-pressed={active}
                onClick={() => setCategory(c.id)}
                className={cn(
                  'rounded-full px-3 py-1 text-[length:var(--text-12)] font-medium shrink-0',
                  active
                    ? 'bg-[var(--accent)] text-[var(--accent-contrast)]'
                    : 'bg-[var(--bg-sunken)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]',
                )}
              >
                {t(c.labelKey)}
              </button>
            )
          })}
        </div>
      </div>

      {/* Specifications Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {filteredSpecs.map((spec) => {
          const isSelected = selectedSpecId === spec.id
          return (
            <div
              key={spec.id}
              className={cn(
                'relative flex w-full min-w-0 flex-col justify-between gap-3 rounded-[var(--r-md)] border p-4 text-left cursor-pointer select-none',
                'transition-[border-color,background-color,box-shadow] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
                isSelected
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] shadow-sm'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-sunken)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]',
              )}
            >
              <button
                type="button"
                aria-label={t('tools.id_photo.specs.use_spec', { name: specLabel(spec) })}
                aria-pressed={isSelected}
                onClick={() => selectSpec(spec.id)}
                className="absolute inset-0 z-[var(--z-sticky)] rounded-[var(--r-md)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
              />
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  {spec.flagEmoji && (
                    <span className="text-xl leading-none" title={spec.countryCode} aria-hidden>
                      {spec.flagEmoji}
                    </span>
                  )}
                  <h4 className="break-words text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
                    {specLabel(spec)}
                  </h4>
                </div>
                {!spec.isBuiltin && (
                  <div className="flex items-center gap-1">
                    <IconButton
                      size="sm"
                      active={Boolean(spec.isFavorite)}
                      className="relative z-[var(--z-menu)]"
                      label={t(spec.isFavorite ? 'tools.id_photo.specs.unfavorite' : 'tools.id_photo.specs.favorite')}
                      onClick={(e) => {
                        void toggleFavorite(e, spec)
                      }}
                    >
                      <Star size={13} aria-hidden />
                    </IconButton>
                    <IconButton
                      size="sm"
                      variant="danger"
                      className="relative z-[var(--z-menu)]"
                      label={t('tools.id_photo.common.delete')}
                      onClick={(e) => handleDeleteSpec(e, spec)}
                    >
                      <Trash2 size={13} aria-hidden />
                    </IconButton>
                  </div>
                )}
              </div>

              {spec.descriptionKey && (
                <p className="text-[length:var(--text-12)] text-[var(--text-secondary)] line-clamp-2">
                  {t(spec.descriptionKey)}
                </p>
              )}

              <div className="flex flex-col gap-1.5 border-t border-[var(--border-subtle)] pt-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                <div className="flex items-center justify-between">
                  <span>{t('tools.id_photo.spec.physical_size')}:</span>
                  <span className="font-mono text-[var(--text-primary)] font-medium">
                    {spec.widthMm} × {spec.heightMm} {t('tools.id_photo.unit.mm')}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span>{t('tools.id_photo.spec.pixel_size')}:</span>
                  <span className="font-mono text-[var(--text-secondary)]">
                    {spec.widthPx} × {spec.heightPx} {t('tools.id_photo.unit.px')}
                    {spec.pixelAuthoritative
                      ? ` · ${t('tools.id_photo.spec.pixel_authoritative')}`
                      : ` @ ${spec.dpi} ${t('tools.id_photo.unit.dpi')}`}
                  </span>
                </div>
                <div className="flex items-center justify-between pt-0.5">
                  <span>{t('tools.id_photo.spec.size_limit')}:</span>
                  <span
                    data-spec-size-limit={spec.id}
                    className={
                      describeSizeLimit(spec)
                        ? 'font-mono text-[var(--text-secondary)]'
                        : 'text-[var(--text-tertiary)]'
                    }
                  >
                    {describeSizeLimit(spec) ?? t('tools.id_photo.spec.size_unpublished')}
                  </span>
                </div>
                {spec.recommendedBgColors.length > 0 && (
                  <div className="flex items-center justify-between pt-0.5">
                    <span>{t('tools.id_photo.spec.recommended_bg')}:</span>
                    <div className="flex items-center gap-1.5">
                      {spec.recommendedBgColors.map((color) => (
                        <span
                          key={color}
                          style={{ backgroundColor: color }}
                          className="h-3.5 w-3.5 rounded-full border border-[var(--border-strong)]"
                        />
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
