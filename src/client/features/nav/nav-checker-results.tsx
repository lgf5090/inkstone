import { ExternalLink, Pencil, RefreshCw, Trash2 } from 'lucide-react'
import type { NavLink } from '@shared/nav/model'
import { t } from '../../lib/i18n'
import { Checkbox } from '../../components/form'
import { Button, IconButton } from '../../components/primitives'
import { categoryDisplayName } from './api'
import type { CheckRow } from './checker-cache'
import type { CheckFilter, CheckPhase, BatchReport } from './nav-checker-types'
import { LinkGlyph, StatusCell, errorLabel } from './nav-checker-support'

type NavCheckerProps = {
  phase: CheckPhase
  batchReport: BatchReport | null
  batchFailures: { id: string; error: string }[]
  successfulBatchIds: string[]
  rewrittenUrls: Map<string, string>
  visibleLinks: NavLink[]
  renderedLinks: NavLink[]
  hasMoreRows: boolean
  isDesktop: boolean
  filter: CheckFilter
  selected: Set<string>
  results: Record<string, CheckRow>
  checking: Set<string>
  categoryNames: Map<string, string>
  onToggleSelected: (id: string, next: boolean) => void
  onLoadMore: () => void
  onRecheck: (link: NavLink) => void
  onRemove: (link: NavLink) => void
  onEdit: (link: NavLink) => void
}

export function NavCheckerResults({
  phase, batchReport, batchFailures, successfulBatchIds, rewrittenUrls, visibleLinks,
  renderedLinks, hasMoreRows, isDesktop, selected, results, checking, categoryNames,
  onToggleSelected, onLoadMore, onRecheck, onRemove, onEdit,
}: NavCheckerProps) {
  function rowActions(link: NavLink) {
    const scanning = phase === 'scanning'
    return (
      <div className="flex shrink-0 items-center justify-end gap-0.5">
        <IconButton
          label={`${t('nav.retry')} ${link.title}`}
          size="sm"
          disabled={scanning || checking.has(link.id)}
          onClick={() => onRecheck(link)}
        >
          <RefreshCw size={12} />
        </IconButton>
        <IconButton label={`${t('nav.edit')} ${link.title}`} size="sm" onClick={() => onEdit(link)}>
          <Pencil size={12} />
        </IconButton>
        <a
          href={link.url}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`${t('nav.open')} ${link.title}`}
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-[var(--r-md)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <ExternalLink size={12} />
        </a>
        <IconButton
          label={`${t('nav.delete')} ${link.title}`}
          size="sm"
          className="text-[var(--danger)]"
          onClick={() => onRemove(link)}
        >
          <Trash2 size={12} />
        </IconButton>
      </div>
    )
  }

  function rowDetails(link: NavLink) {
    const row = results[link.id]
    return (
      <>
        {row?.errorCode && (
          <p className="text-[length:var(--text-10-5)] text-[var(--danger)]">{errorLabel(row.errorCode)}</p>
        )}
        {row?.finalUrl && row.finalUrl !== link.url && (
          <p className="break-all text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{row.finalUrl}</p>
        )}
      </>
    )
  }

  return (
    <>
          {batchReport && (
            <section aria-live="polite" className="mb-3 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-[length:var(--text-12)]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold text-[var(--text-primary)]">{t('nav.checker.batch_result')}</h3>
                <span className="text-[var(--text-tertiary)]">{t('nav.checker.batch_updated', { count: successfulBatchIds.length })} · {t('nav.checker.batch_failed', { count: batchFailures.length })}</span>
              </div>
              {batchFailures.length > 0 && (
                <ul className="mt-2 space-y-1 text-[var(--danger)]">
                  {batchFailures.map((failure) => (
                    <li key={failure.id}>{batchReport.titles[failure.id]}: {failure.error === 'invalid_url' ? t('nav.checker.error.invalid_url') : t('nav.error.not_found')}</li>
                  ))}
                </ul>
              )}
              {successfulBatchIds.length > 0 && (
                <details className="mt-2 text-[var(--text-secondary)]">
                  <summary className="cursor-pointer">{t('nav.checker.batch_updated', { count: successfulBatchIds.length })}</summary>
                  <ul className="mt-1 space-y-1">
                    {successfulBatchIds.map((id) => (
                      <li key={id} className="min-w-0 truncate">{batchReport.titles[id]}{rewrittenUrls.has(id) ? `: ${rewrittenUrls.get(id)}` : ''}</li>
                    ))}
                  </ul>
                </details>
              )}
            </section>
          )}

          {visibleLinks.length === 0 ? (
            <p className="py-8 text-center text-[length:var(--text-12)] text-[var(--text-quaternary)]">
              {t('nav.empty_search.title')}
            </p>
          ) : (
            <>
              {hasMoreRows && (
                <p className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                  {t('nav.checker.showing', { shown: renderedLinks.length, total: visibleLinks.length })}
                </p>
              )}
              {isDesktop ? (
                <div>
                <table className="w-full table-fixed border-collapse text-left">
                  <caption className="sr-only">{t('nav.checker.title')}</caption>
                  <thead>
                    <tr className="border-b border-[var(--border-subtle)] text-[length:var(--text-10-5)] uppercase tracking-wide text-[var(--text-quaternary)]">
                      <th scope="col" className="w-8 pb-2">
                        <span className="sr-only">{t('nav.checker.select_current')}</span>
                      </th>
                      <th scope="col" className="pb-2">{t('nav.link.title')}</th>
                      <th scope="col" className="w-[var(--nav-checker-title-width)] pb-2">{t('nav.checker.title')}</th>
                      <th scope="col" className="w-[var(--nav-checker-status-width)] pb-2 text-right">
                        <span className="sr-only">{t('nav.more')}</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {renderedLinks.map((link) => (
                      <tr key={link.id} className="border-b border-[var(--border-subtle)] last:border-b-0">
                        <td className="py-2 pr-1 align-top">
                          <Checkbox
                            checked={selected.has(link.id)}
                            onChange={(next) => onToggleSelected(link.id, next)}
                            ariaLabel={`${t('nav.checker.select_current')} ${link.title}`}
                          />
                        </td>
                        <td className="min-w-0 py-2 pr-3 align-top">
                          <div className="flex min-w-0 items-start gap-1.5">
                            <span className="mt-0.5"><LinkGlyph link={link} /></span>
                            <div className="min-w-0 flex-1">
                              <span className="block truncate text-[length:var(--text-12-5)] font-medium text-[var(--text-primary)]">
                                {link.title}
                              </span>
                              <a
                                href={link.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="block break-all text-[length:var(--text-10-5)] text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]"
                              >
                                {link.url}
                              </a>
                              <span className="block truncate text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">
                                {categoryNames.get(link.categoryId) ? categoryDisplayName(categoryNames.get(link.categoryId)!) : t('nav.uncategorized')}
                              </span>
                              {rowDetails(link)}
                            </div>
                          </div>
                        </td>
                        <td className="py-2 pr-2 align-top">
                          <StatusCell row={results[link.id]} checking={checking.has(link.id)} />
                        </td>
                        <td className="py-2 align-top">{rowActions(link)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                </div>
              ) : (
                <ul className="flex flex-col gap-2">
                {renderedLinks.map((link) => (
                  <li
                    key={link.id}
                    className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5"
                  >
                    <div className="flex items-start gap-2">
                      <Checkbox
                        checked={selected.has(link.id)}
                        onChange={(next) => onToggleSelected(link.id, next)}
                        ariaLabel={`${t('nav.checker.select_current')} ${link.title}`}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 items-start gap-1.5">
                          <span className="mt-0.5"><LinkGlyph link={link} /></span>
                          <span className="min-w-0 flex-1 truncate text-[length:var(--text-12-5)] font-medium text-[var(--text-primary)]">
                            {link.title}
                          </span>
                        </div>
                        <a
                          href={link.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mt-0.5 block break-all text-[length:var(--text-10-5)] text-[var(--text-tertiary)]"
                        >
                          {link.url}
                        </a>
                        <div className="mt-1">
                          <StatusCell row={results[link.id]} checking={checking.has(link.id)} />
                        </div>
                        {rowDetails(link)}
                        <div className="mt-1.5 flex justify-end">{rowActions(link)}</div>
                      </div>
                    </div>
                  </li>
                ))}
                </ul>
              )}
              {hasMoreRows && (
                <div className="mt-2 flex justify-center">
                  <Button size="sm" variant="secondary" onClick={() => onLoadMore()}>
                    {t('nav.load_more', { shown: renderedLinks.length, total: visibleLinks.length })}
                  </Button>
                </div>
              )}
            </>
          )}
    </>
  )
}

export function NavCheckerProgress({ phase, progress, percent }: {
  phase: CheckPhase
  progress: { checked: number; total: number }
  percent: number
}) {
  if (!((phase === 'scanning' || phase === 'cancelled') && progress.total > 0)) return null
  return (
    <div>
      <div
        role="progressbar"
        aria-label={t('nav.checker.progress')}
        aria-valuemin={0}
        aria-valuemax={progress.total}
        aria-valuenow={progress.checked}
        aria-valuetext={t('nav.checker.checked', { checked: progress.checked, total: progress.total })}
        className="h-1.5 overflow-hidden rounded-full bg-[var(--bg-inset)]"
      >
        <div
          className="h-full bg-[var(--accent)] transition-[width] duration-[var(--dur-base)]"
          style={{ width: `${percent}%` }}
        />
      </div>
      <p
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="mt-1 text-[length:var(--text-10-5)] tabular text-[var(--text-tertiary)]"
      >
        {t('nav.checker.checked', { checked: progress.checked, total: progress.total })} · {percent}%
        {phase === 'cancelled' && ` · ${t('nav.checker.cancelled', { checked: progress.checked, total: progress.total })}`}
      </p>
    </div>
  )
}
