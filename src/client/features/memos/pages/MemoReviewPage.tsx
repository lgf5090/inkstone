import { useMemo, useState, type ReactElement } from 'react'
import { RefreshCw } from 'lucide-react'
import { MEMOS_APP_PATH } from '@shared/memos/constants'
import { Button } from '../../../components/primitives'
import { Empty, LoadingBlock } from '../../../components/feedback'
import { t } from '../../../lib/i18n'
import { memosApi } from '../api'
import { useRevision } from '../events'
import { loadMemoDisplayPrefs } from '../state'
import { useMemoPreferences } from '../use-memo-preferences'
import { useMemoResource } from '../use-resource'
import { buildMemoSearch, navigateMemoUrl } from '../url-state'
import { MemoCard } from '../components/MemoCard'

export function MemoReviewPage({ relatedId }: { relatedId: string | null }): ReactElement {
  const [mode, setMode] = useState<'daily' | 'random'>('daily')
  const revision = useRevision('list')
  const preferences = useMemoPreferences()
  const display = useMemo(() => loadMemoDisplayPrefs(), [])
  const resource = useMemoResource(
    (signal) => relatedId ? memosApi.review.related(relatedId, signal) : memosApi.review.get(mode, signal),
    [relatedId, mode, revision],
  )
  const items = resource.data?.items ?? []
  const todayCount = resource.data && 'todayCount' in resource.data && typeof resource.data.todayCount === 'number'
    ? resource.data.todayCount
    : 0
  const open = (id: string): void => navigateMemoUrl(`${MEMOS_APP_PATH}/m/${encodeURIComponent(id)}`, '')
  const openTag = (tag: string): void => navigateMemoUrl(MEMOS_APP_PATH, buildMemoSearch({ tag }))

  return (
    <div className="h-full min-h-0 overflow-y-auto" data-memos-review="">
      <div className="mx-auto w-full max-w-[var(--memo-page-width)] px-3 py-3 md:px-5 md:py-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[length:var(--text-15)] font-semibold text-[var(--text-primary)]">
            {t(relatedId ? 'memos.review.related_title' : 'memos.review.title')}
          </h2>
          <Button size="sm" variant="ghost" icon={<RefreshCw size={13} />} loading={resource.status === 'loading'} onClick={resource.reload}>
            {t('memos.review.refresh')}
          </Button>
        </div>
        <p className="mt-0.5 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">
          {t(relatedId ? 'memos.review.related_description' : 'memos.review.description')}
        </p>
        {!relatedId ? (
          <div className="mt-2 flex gap-1.5" role="group" aria-label={t('memos.review.mode_label')}>
            <Button size="sm" variant={mode === 'daily' ? 'primary' : 'secondary'} onClick={() => setMode('daily')}>
              {t('memos.review.daily')}
            </Button>
            <Button size="sm" variant={mode === 'random' ? 'primary' : 'secondary'} onClick={() => setMode('random')}>
              {t('memos.review.random')}
            </Button>
          </div>
        ) : null}
        {todayCount > 0 ? (
          <p className="mt-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {t('memos.review.today_count', { count: todayCount })}
          </p>
        ) : null}
        {resource.status === 'loading' && !resource.data ? <LoadingBlock label={t('memos.common.loading')} /> : null}
        {resource.status === 'error' && !resource.data ? (
          <Empty
            art="notes"
            title={t('memos.review.error')}
            description={resource.error ?? t('memos.feed.error_description')}
            action={<Button size="sm" onClick={resource.reload}>{t('memos.common.retry')}</Button>}
          />
        ) : null}
        {resource.status === 'ready' && items.length === 0 ? (
          <Empty art="archive" title={t('memos.review.empty_title')} description={t('memos.review.empty_description')} />
        ) : null}
        {items.length > 0 ? (
          <div className="mt-3 space-y-2">
            {items.map((memo) => (
              <MemoCard
                key={memo.id}
                memo={memo}
                spaceName={null}
                isNew={false}
                compact={display.compact}
                timeBasis="created"
                editing={false}
                tagRules={preferences.preferences.tagRules}
                reactionOptions={preferences.preferences.reactions}
                enableLinkPreview={preferences.preferences.enableLinkPreview}
                defaultVisibility={preferences.preferences.defaultVisibility}
                maskAutoLockMinutes={preferences.preferences.maskAutoLockMinutes}
                onOpen={open}
                onStartEdit={() => open(memo.id)}
                onEndEdit={() => undefined}
                onTagPress={openTag}
              />
            ))}
          </div>
        ) : null}
      </div>
    </div>
  )
}
