import { useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { LoadingBlock } from '../../../components/feedback'
import { Button } from '../../../components/primitives'
import { confirm } from '../../../components/overlay'
import { t } from '../../../lib/i18n'
import { useUiStore } from '../../../lib/ui-store'
import type { TimelineRange } from '@shared/tools/shortlinks/types'
import { useShortlinksStore } from './store'
import { shortlinksApi } from './api'
import { copyShortlinkText } from './copy'
import { LinkDetailHeader } from './detail/LinkDetailHeader'
import { LinkSlugManager } from './detail/LinkSlugManager'
import { LinkAnalyticsSection } from './detail/LinkAnalyticsSection'

export function LinkDetailView() {
  const link = useShortlinksStore((s) => s.activeLink)
  const stats = useShortlinksStore((s) => s.activeLinkStats)
  const timeline = useShortlinksStore((s) => s.activeLinkTimeline)
  const heatmap = useShortlinksStore((s) => s.activeLinkHeatmap)
  const range = useShortlinksStore((s) => s.activeTimelineRange)
  const customRange = useShortlinksStore((s) => s.customRange)
  const loading = useShortlinksStore((s) => s.loadingDetail)
  const selectLink = useShortlinksStore((s) => s.selectLink)
  const setTimelineRange = useShortlinksStore((s) => s.setTimelineRange)
  const setCustomRange = useShortlinksStore((s) => s.setCustomRange)
  const fetchLinks = useShortlinksStore((s) => s.fetchLinks)
  const openEditModal = useShortlinksStore((s) => s.openEditModal)
  const openQrModal = useShortlinksStore((s) => s.openQrModal)
  const [customFrom, setCustomFrom] = useState('')
  const [customTo, setCustomTo] = useState('')

  if (!link) {
    return (
      <div className="flex-1 overflow-y-auto px-4 py-6 md:px-8 max-w-6xl mx-auto w-full">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => selectLink(null)}
          className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] -ml-2 mb-4"
        >
          <ArrowLeft size={16} className="mr-1.5" />
          {t('tools.shortlinks.detail.back')}
        </Button>
        {loading ? (
          <LoadingBlock />
        ) : (
          <div className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] py-16 text-center text-[var(--text-tertiary)] text-[length:var(--text-13)]">
            {t('tools.shortlinks.links.empty')}
          </div>
        )}
      </div>
    )
  }

  const primarySlugObj = link.slugs.find((item) => item.is_primary) || link.slugs[0]
  const primarySlug = primarySlugObj?.slug || ''
  const origin = typeof window !== 'undefined' ? window.location.origin : ''
  const shortUrl = `${origin}/l/${primarySlug}`

  const applyCustomRange = () => {
    if (!customFrom || !customTo) {
      useUiStore.getState().toast(t('tools.shortlinks.detail.custom_range_incomplete'), 'error')
      return
    }
    // A date input names a local calendar day; the inclusive end becomes the following midnight.
    const start = new Date(`${customFrom}T00:00:00`).getTime() / 1000
    const end = new Date(`${customTo}T00:00:00`).getTime() / 1000 + 86400
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      useUiStore.getState().toast(t('tools.shortlinks.detail.custom_range_invalid'), 'error')
      return
    }
    void setCustomRange({ from: Math.floor(start), to: Math.floor(end) })
  }

  const handleDeleteLink = async () => {
    const hasClicks = link.total_clicks > 0
    const ok = await confirm({
      title: hasClicks ? t('tools.shortlinks.links.archive') : t('tools.shortlinks.links.delete'),
      description: hasClicks
        ? t('tools.shortlinks.links.archive_non_zero_warn')
        : t('tools.shortlinks.links.delete_confirm'),
      tone: 'danger',
      confirmLabel: hasClicks ? t('tools.shortlinks.links.archive') : t('tools.shortlinks.links.delete'),
      cancelLabel: t('common.cancel'),
    })
    if (!ok) return
    try {
      if (hasClicks) await shortlinksApi.setLinkLifecycle(link.id, 'archived')
      else await shortlinksApi.deleteLink(link.id)
      useUiStore.getState().toast(
        hasClicks ? t('tools.shortlinks.links.archived') : t('tools.shortlinks.links.deleted'),
        'success',
      )
      void selectLink(null)
      void fetchLinks()
    } catch (err) {
      useUiStore.getState().toast((err as Error).message, 'error')
    }
  }

  return (
    <div className="flex-1 overflow-y-auto px-4 py-6 md:px-8 space-y-6 max-w-6xl mx-auto w-full">
      <LinkDetailHeader
        link={link}
        stats={stats}
        primarySlug={primarySlug}
        shortUrl={shortUrl}
        range={range}
        customRange={customRange}
        customFrom={customFrom}
        customTo={customTo}
        onCustomFromChange={setCustomFrom}
        onCustomToChange={setCustomTo}
        onApplyCustomRange={applyCustomRange}
        onRangeChange={(next: TimelineRange) => void setTimelineRange(next)}
        onBack={() => void selectLink(null)}
        onCopy={() => void copyShortlinkText(shortUrl)}
        onQr={() => openQrModal(link)}
        onEdit={() => openEditModal(link)}
        onDelete={() => void handleDeleteLink()}
      />

      <LinkAnalyticsSection stats={stats} timeline={timeline} heatmap={heatmap} loading={loading} />

      <LinkSlugManager link={link} origin={origin} />
    </div>
  )
}