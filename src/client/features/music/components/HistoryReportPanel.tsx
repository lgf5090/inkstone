import { useId, useMemo, useState, type ReactElement } from 'react'
import { Download } from 'lucide-react'
import { BarChart3 } from 'lucide-react'
import { formatDuration } from '@shared/music/format'
import { Button } from '../../../components/primitives'
import { useUi } from '../../../store/ui'
import { Segmented } from '../../../components/form'
import { Empty, Skeleton } from '../../../components/feedback'
import { musicApi } from '../api'
import { useMusicQuery } from '../query'
import { buildMusicHistoryReport, type MusicHistoryReportRange } from '../history-report'
import { downloadHistoryReportPoster, renderHistoryReportPoster } from '../history-poster'
import type { MusicHistoryItem } from '../store/library'
import { musicText } from '../components/labels'
import { SongList } from '../components/SongList'
import { playTracks } from '../pages/parts/playback'
import { QueryError } from '../pages/parts/P2QueryState'

const REPORT_PAGE_SIZE = 100
const REPORT_MAX_PAGES = 50

async function loadReportHistory(): Promise<MusicHistoryItem[]> {
  const items: MusicHistoryItem[] = []
  const seen = new Set<string>()
  for (let page = 1; page <= REPORT_MAX_PAGES; page += 1) {
    const answer = await musicApi.history(REPORT_PAGE_SIZE, '', page)
    for (const entry of answer.items) {
      if (seen.has(entry.id)) continue
      seen.add(entry.id)
      items.push(entry)
    }
    if (!answer.hasMore || answer.items.length === 0) break
  }
  return items
}

export function HistoryReportPanel(): ReactElement {
  const [open, setOpen] = useState(false)
  const [range, setRange] = useState<MusicHistoryReportRange>('week')
  const [posterBusy, setPosterBusy] = useState(false)
  const headingId = useId()
  const query = useMusicQuery(loadReportHistory, [range], { enabled: open })
  const report = useMemo(
    () => query.data ? buildMusicHistoryReport(query.data, range) : null,
    [query.data, range],
  )
  const tracks = report?.topTracks.map((entry) => entry.track) ?? []

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-[var(--sp-3)] rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-[var(--sp-3)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-[var(--sp-2)]">
        <div>
          <h2 id={headingId} className="text-[length:var(--text-13)] font-medium text-[var(--text-secondary)]">
            {musicText('music.history.report_title')}
          </h2>
          <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {musicText('music.history.report_description')}
          </p>
        </div>
        <Button
          size="sm"
          variant="secondary"
          icon={<BarChart3 size={14} />}
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {musicText(open ? 'music.history.report_hide' : 'music.history.report_show')}
        </Button>
      </div>

      {open && (
        <div className="flex flex-col gap-[var(--sp-3)]" aria-busy={query.status === 'loading'}>
          <Segmented
            value={range}
            options={[
              { value: 'week', label: musicText('music.history.report_week') },
              { value: 'month', label: musicText('music.history.report_month') },
              { value: 'year', label: musicText('music.history.report_year') },
              { value: 'all', label: musicText('music.history.report_all') },
            ]}
            onChange={setRange}
            label={musicText('music.history.report_range')}
          />
          {query.status === 'error' && !query.data && (
            <QueryError title={musicText('music.history.report_failed')} detail={query.error} onRetry={query.reload} />
          )}
          {query.status === 'loading' && !query.data && (
            <div className="flex flex-col gap-2" role="status" aria-label={musicText('common.loading')}>
              <Skeleton className="h-20 w-full rounded-[var(--r-md)]" />
              <Skeleton className="h-40 w-full rounded-[var(--r-md)]" />
            </div>
          )}
          {report && report.plays === 0 && (
            <Empty art="notes" compact title={musicText('music.history.report_empty')} />
          )}
          {report && report.plays > 0 && (
            <>
              <dl className="grid grid-cols-3 gap-[var(--sp-2)] text-[length:var(--text-12)]">
                <div className="rounded-[var(--r-sm)] bg-[var(--bg-hover)] p-[var(--sp-2)]">
                  <dt className="text-[var(--text-tertiary)]">{musicText('music.history.report_plays')}</dt>
                  <dd className="mt-1 font-semibold tabular-nums text-[var(--text-primary)]">{report.plays}</dd>
                </div>
                <div className="rounded-[var(--r-sm)] bg-[var(--bg-hover)] p-[var(--sp-2)]">
                  <dt className="text-[var(--text-tertiary)]">{musicText('music.history.report_duration')}</dt>
                  <dd className="mt-1 font-semibold tabular-nums text-[var(--text-primary)]">{formatDuration(report.durationMs)}</dd>
                </div>
                <div className="rounded-[var(--r-sm)] bg-[var(--bg-hover)] p-[var(--sp-2)]">
                  <dt className="text-[var(--text-tertiary)]">{musicText('music.history.report_tracks')}</dt>
                  <dd className="mt-1 font-semibold tabular-nums text-[var(--text-primary)]">{report.uniqueTracks}</dd>
                </div>
              </dl>
              {report.topArtists.length > 0 && (
                <p className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
                  {musicText('music.history.report_top_artists')}: {report.topArtists.slice(0, 5).map((artist) => artist.name + ' (' + artist.count + ')').join(' · ')}
                </p>
              )}
              {report.hourly.some((count) => count > 0) && (
                <div role="img" aria-label={musicText('music.history.report_hourly')} className="flex flex-col gap-1">
                  <span className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{musicText('music.history.report_hourly')}</span>
                  <div className="flex h-12 items-end gap-[2px]" aria-hidden="true">
                    {report.hourly.map((count, hour) => {
                      const peak = Math.max(1, ...report.hourly)
                      const heightPx = count === 0 ? 2 : Math.max(6, Math.round((count / peak) * 44))
                      return <div key={hour} title={hour + ':00 (' + count + ')'} className="flex-1 rounded-[var(--r-xs)] bg-[var(--accent)]" style={{ height: heightPx + 'px', opacity: count === 0 ? 0.2 : 0.85 }} />
                    })}
                  </div>
                </div>
              )}
              <SongList tracks={tracks} onPlay={(track, queue) => playTracks(queue, track)} />
              <div>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Download size={14} />}
                  loading={posterBusy}
                  onClick={() => {
                    setPosterBusy(true)
                    const label = range === 'week' ? musicText('music.history.report_week')
                      : range === 'month' ? musicText('music.history.report_month')
                        : range === 'year' ? musicText('music.history.report_year') : musicText('music.history.report_all')
                    void renderHistoryReportPoster(report, label)
                      .then((blob) => downloadHistoryReportPoster(blob))
                      .catch(() => {
                        useUi.getState().toast({ title: musicText('music.history.report_poster_failed'), tone: 'warning' })
                      })
                      .finally(() => setPosterBusy(false))
                  }}
                >
                  {musicText('music.history.report_poster')}
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  )
}
