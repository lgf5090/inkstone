/**
 * One place for privacy-scoped data erasure with explicit scopes and honest result feedback.
 *
 * Every action states what it removes and what it leaves alone; partial server failures are reported
 * as partial completions rather than claimed as full success.
 */
import { useState, type ReactElement } from 'react'
import { MUSIC_ACCOUNT_PROVIDERS } from '@shared/music/model'
import { MAX_LYRIC_OFFSETS } from '@shared/music/constants'
import { Button } from '../../../components/primitives'
import { confirm } from '../../../components/overlay'
import { musicApi } from '../api'
import { logger } from '../logger'
import { clearAllOfflineTracks } from '../offline/store'
import { clearSavedLyricOffsets } from '../lyrics/offset'
import { clearBlocklist } from '../blocklist'
import { useMusicLibrary } from '../store/library'
import { useMusicSettings } from '../store/settings'
import { useMusicUi } from '../store/ui'
import { musicText } from './labels'

function PrivacyRow({ label, desc, notice, busy, onRun }: {
  label: string
  desc: string
  notice?: string
  busy: boolean
  onRun: () => Promise<string>
}): ReactElement {
  const [running, setRunning] = useState(false)
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 py-2.5">
      <div className="min-w-0 flex-1">
        <p className="text-[length:var(--text-12-5)] font-medium text-[var(--text-primary)]">{label}</p>
        <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{desc}</p>
        {notice && <p role="status" className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{notice}</p>}
      </div>
      <Button
        size="sm"
        variant="secondary"
        disabled={busy || running}
        loading={running}
        onClick={() => {
          setRunning(true)
          void onRun().finally(() => setRunning(false))
        }}
      >
        {label}
      </Button>
    </div>
  )
}

export function PrivacyPanel(): ReactElement {
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const lyricOffsetCount = useMusicSettings((state) => Object.keys(state.server.lyricOffsets ?? {}).length)

  const wrap = (task: () => Promise<string | null>): (() => Promise<string>) => async () => {
    if (busy) return ''
    setBusy(true)
    try {
      const detail = await task()
      if (detail !== null) setStatus(musicText('music.privacy.done', { detail }))
      return detail ?? ''
    } catch (error) {
      logger.warn('music/privacy', '[inkstone] Privacy action failed:', error)
      setStatus(musicText('music.privacy.failed'))
      return ''
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col py-2">
      <PrivacyRow
        label={musicText('music.privacy.search_btn')}
        desc={musicText('music.privacy.search_desc')}
        busy={busy}
        onRun={wrap(async () => {
          useMusicUi.getState().clearSearchHistory()
          localStorage.removeItem('inkstone.music.searchHistory')
          localStorage.removeItem('inkstone.demo.music.searchHistory')
          return musicText('music.privacy.search_cleared')
        })}
      />
      <PrivacyRow
        label={musicText('music.privacy.history_btn')}
        desc={musicText('music.privacy.history_desc')}
        busy={busy}
        onRun={wrap(async () => {
          const answer = await musicApi.clearHistory()
          useMusicLibrary.getState().bumpTrackRevision()
          return musicText('music.privacy.count_removed', { count: answer.removed })
        })}
      />
      <PrivacyRow
        label={musicText('music.privacy.offset_btn')}
        desc={musicText('music.privacy.offset_desc')}
        notice={lyricOffsetCount >= MAX_LYRIC_OFFSETS
          ? musicText('music.privacy.offset_full', { count: lyricOffsetCount, limit: MAX_LYRIC_OFFSETS })
          : undefined}
        busy={busy}
        onRun={wrap(async () => {
          const confirmed = await confirm({
            title: musicText('music.privacy.offset_confirm_title'),
            description: musicText('music.privacy.offset_confirm_desc'),
            confirmLabel: musicText('music.privacy.offset_btn'),
            tone: 'danger',
          })
          if (!confirmed) return null
          const removed = clearSavedLyricOffsets()
          return musicText('music.privacy.count_removed', { count: removed })
        })}
      />
      <PrivacyRow
        label={musicText('music.privacy.offline_btn')}
        desc={musicText('music.privacy.offline_desc')}
        busy={busy}
        onRun={wrap(async () => musicText('music.privacy.count_removed', { count: await clearAllOfflineTracks() }))}
      />
      <PrivacyRow
        label={musicText('music.privacy.blocklist_btn')}
        desc={musicText('music.privacy.blocklist_desc')}
        busy={busy}
        onRun={wrap(async () => {
          clearBlocklist()
          let serverOk = true
          await musicApi.clearServerBlocklist().catch((error: unknown) => {
            // Report partial completion instead of claiming server-side rows were removed.
            logger.warn('music/privacy', '[inkstone] Server blocklist clear failed:', error)
            serverOk = false
          })
          if (!serverOk) return musicText('music.privacy.server_sync_failed')
          return musicText('music.blocklist.cleared')
        })}
      />
      <PrivacyRow
        label={musicText('music.privacy.cookie_btn')}
        desc={musicText('music.privacy.cookie_desc')}
        busy={busy}
        onRun={wrap(async () => {
          const results = await Promise.allSettled(MUSIC_ACCOUNT_PROVIDERS.map((provider) => musicApi.logoutProvider(provider)))
          const rejected = results.filter((r) => r.status === 'rejected').length
          if (rejected > 0) return musicText('music.privacy.cookies_partial', { count: rejected })
          return musicText('music.privacy.cookies_unbound')
        })}
      />
      {status && <p role="status" className="py-2 text-[length:var(--text-12)] text-[var(--text-secondary)]">{status}</p>}
    </div>
  )
}
