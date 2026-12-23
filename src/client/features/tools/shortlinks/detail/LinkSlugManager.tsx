import { Copy, Eye, EyeOff, Plus, Star, Trash2 } from 'lucide-react'
import { Button, IconButton } from '../../../../components/primitives'
import { confirm } from '../../../../components/overlay'
import { t } from '../../../../lib/i18n'
import { useUiStore } from '../../../../lib/ui-store'
import type { ShortLink } from '@shared/tools/shortlinks/types'
import { shortlinksApi } from '../api'
import { copyShortlinkText } from '../copy'
import { useShortlinksStore } from '../store'

interface LinkSlugManagerProps {
  link: ShortLink
  origin: string
}

export function LinkSlugManager({ link, origin }: LinkSlugManagerProps) {
  const refreshActiveLink = useShortlinksStore((s) => s.refreshActiveLink)
  const fetchLinks = useShortlinksStore((s) => s.fetchLinks)
  const openAddSlugModal = useShortlinksStore((s) => s.openAddSlugModal)

  const handleSetPrimary = async (slug: string) => {
    try {
      await shortlinksApi.setPrimarySlug(link.id, slug)
      useUiStore.getState().toast(t('tools.shortlinks.links.primary_updated'), 'success')
      void refreshActiveLink()
      void fetchLinks()
    } catch (err) {
      useUiStore.getState().toast((err as Error).message, 'error')
    }
  }

  const handleToggleStatus = async (slug: string, currentActive: boolean) => {
    try {
      await shortlinksApi.setSlugStatus(link.id, slug, !currentActive)
      useUiStore.getState().toast(t('tools.shortlinks.links.slug_status_updated'), 'success')
      void refreshActiveLink()
      void fetchLinks()
    } catch (err) {
      useUiStore.getState().toast((err as Error).message, 'error')
    }
  }

  const handleDeleteSlug = async (slug: string) => {
    if (link.slugs.length <= 1) {
      useUiStore.getState().toast(t('tools.shortlinks.detail.last_slug'), 'error')
      return
    }
    const ok = await confirm({
      title: t('tools.shortlinks.links.delete'),
      description: t('tools.shortlinks.detail.delete_slug_confirm', { slug }),
      tone: 'danger',
      confirmLabel: t('tools.shortlinks.links.delete'),
      cancelLabel: t('common.cancel'),
    })
    if (!ok) return
    try {
      await shortlinksApi.deleteSlug(link.id, slug)
      useUiStore.getState().toast(t('tools.shortlinks.links.slug_deleted'), 'success')
      void refreshActiveLink()
      void fetchLinks()
    } catch (err) {
      useUiStore.getState().toast((err as Error).message, 'error')
    }
  }

  return (
    <div className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-5 space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
            {t('tools.shortlinks.detail.slug_manager')}
          </h3>
          <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
            {link.slugs.length} {t('tools.shortlinks.links.aliases')}
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => openAddSlugModal(link.id)}>
          <Plus size={14} className="mr-1" />
          {t('tools.shortlinks.links.add_alias')}
        </Button>
      </div>

      <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-[var(--r-md)] overflow-hidden">
        {link.slugs.map((slugRow) => {
          const isSlugActive = slugRow.disabled_at === null
          return (
            <div
              key={slugRow.slug}
              className="flex flex-wrap items-center justify-between gap-2 p-3 bg-[var(--bg-base)] text-[length:var(--text-13)]"
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="font-mono font-semibold text-[var(--text-primary)]">/{slugRow.slug}</span>
                <span className="font-mono text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  {(slugRow.click_count ?? 0).toLocaleString()} {t('tools.shortlinks.links.clicks')}
                </span>
                {slugRow.is_primary ? (
                  <span className="inline-flex items-center gap-1 rounded bg-[var(--accent-soft)] px-2 py-0.5 text-[length:var(--text-11)] font-medium text-[var(--accent-on-soft)]">
                    <Star size={11} className="fill-current" />
                    {t('tools.shortlinks.links.primary_slug')}
                  </span>
                ) : null}
                {!isSlugActive ? (
                  <span className="rounded bg-[var(--bg-sunken)] px-1.5 py-0.5 text-[length:var(--text-10)] text-[var(--text-tertiary)]">
                    {t('tools.shortlinks.links.filter_disabled')}
                  </span>
                ) : null}
              </div>

              <div className="flex items-center gap-1">
                <IconButton
                  label={t('tools.shortlinks.links.copy_shortlink')}
                  size="sm"
                  onClick={() => void copyShortlinkText(`${origin}/l/${slugRow.slug}`)}
                >
                  <Copy size={13} />
                </IconButton>
                {!slugRow.is_primary && isSlugActive && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void handleSetPrimary(slugRow.slug)}
                    className="text-[length:var(--text-11)] h-7 px-2"
                  >
                    {t('tools.shortlinks.detail.set_primary')}
                  </Button>
                )}
                <IconButton
                  label={isSlugActive ? t('tools.shortlinks.links.disable') : t('tools.shortlinks.links.enable')}
                  size="sm"
                  onClick={() => void handleToggleStatus(slugRow.slug, isSlugActive)}
                >
                  {isSlugActive ? <EyeOff size={13} /> : <Eye size={13} />}
                </IconButton>
                {link.slugs.length > 1 && !slugRow.is_primary && (
                  <IconButton
                    label={t('tools.shortlinks.links.delete')}
                    size="sm"
                    onClick={() => void handleDeleteSlug(slugRow.slug)}
                  >
                    <Trash2 size={13} className="text-[var(--danger)]" />
                  </IconButton>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}