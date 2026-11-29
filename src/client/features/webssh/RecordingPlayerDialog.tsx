import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { Link2, RefreshCw, Save, Share2, Trash2 } from 'lucide-react'
import type { WebsshRecordingView, WebsshShareView } from '@shared/webssh/types'
import { Button, IconButton, Spinner } from '../../components/primitives'
import { Field, Input } from '../../components/form'
import { Modal, Tooltip, confirm } from '../../components/overlay'
import { ApiError } from '../../lib/api'
import { copyText } from '../../lib/clipboard'
import { t } from '../../lib/i18n'
import { useUi } from '../../store/ui'
import { websshApi } from './api'

const LazyCastPlayer = lazy(() => import('./CastPlayer').then((module) => ({ default: module.CastPlayer })))
const DAY_MS = 24 * 60 * 60 * 1000

function expiryDays(expiresAt: number): string {
  return String(Math.max(0, Math.ceil((expiresAt - Date.now()) / DAY_MS)))
}

function errorText(caught: unknown): string {
  return caught instanceof ApiError ? caught.message : t('webssh.error.generic')
}

export function RecordingPlayerDialog({ open, sessionId, initialSeekMs = null, onClose }: {
  open: boolean
  sessionId: string | null
  /** Where an AI search result asked the replay to start; null opens at the beginning. */
  initialSeekMs?: number | null
  onClose: () => void
}) {
  const [recording, setRecording] = useState<WebsshRecordingView | null>(null)
  const [share, setShare] = useState<WebsshShareView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [shareTitle, setShareTitle] = useState('')
  const [sharePassword, setSharePassword] = useState('')
  const [shareExpiryDays, setShareExpiryDays] = useState('0')
  const [shareMaxViews, setShareMaxViews] = useState('0')

  useEffect(() => {
    if (!open || !sessionId) return
    let cancelled = false
    setLoading(true)
    setError(null)
    setRecording(null)
    setShare(null)
    setShareTitle('')
    setSharePassword('')
    setShareExpiryDays('0')
    setShareMaxViews('0')
    Promise.all([
      websshApi.recording(sessionId),
      websshApi.getShare(sessionId).catch((caught: unknown) => {
        // Replay remains usable when the optional share read fails; the share form reports its own
        // write failure and starts from safe defaults instead of pretending a link exists.
        console.warn('[inkstone] WebSSH share read failed:', caught)
        return null
      }),
    ])
      .then(([nextRecording, nextShare]) => {
        if (cancelled) return
        setRecording(nextRecording)
        setShare(nextShare)
        setShareTitle(nextShare?.title ?? '')
        setShareExpiryDays(nextShare ? expiryDays(nextShare.expiresAt) : '0')
        setShareMaxViews(String(nextShare?.maxViews ?? 0))
      })
      .catch((caught: unknown) => {
        if (!cancelled) setError(errorText(caught))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, sessionId])

  const loadSlice = useCallback(async (offset: number, limit: number) => {
    if (!sessionId) throw new Error(t('webssh.replay.not_ready'))
    const slice = await websshApi.recordingFrames(sessionId, offset, limit)
    return { nextOffset: slice.nextOffset, complete: slice.complete, frames: slice.frames, header: slice.header }
  }, [sessionId])

  const saveShare = async (rotate = false) => {
    if (!sessionId) return
    const days = Number(shareExpiryDays)
    const maxViews = Number(shareMaxViews)
    if (!Number.isSafeInteger(days) || days < 0 || days > 3650 || !Number.isSafeInteger(maxViews) || maxViews < 0 || maxViews > 100000) {
      useUi.getState().toast({ title: t('webssh.error.generic'), tone: 'danger' })
      return
    }
    setSharing(true)
    try {
      const created = await websshApi.createShare(sessionId, {
        title: shareTitle.trim(),
        ...(sharePassword ? { password: sharePassword } : {}),
        expiresIn: days * DAY_MS,
        maxViews,
        rotate,
      })
      setShare(created)
      setShareTitle(created.title)
      setShareExpiryDays(expiryDays(created.expiresAt))
      setShareMaxViews(String(created.maxViews))
      setSharePassword('')
      useUi.getState().toast({ title: t('webssh.share.created'), tone: 'success' })
    } catch (caught) {
      useUi.getState().toast({ title: errorText(caught), tone: 'danger' })
    } finally {
      setSharing(false)
    }
  }

  const rotateShare = async () => {
    const approved = await confirm({
      title: t('webssh.share.rotate'),
      description: t('webssh.share.revoke_description'),
      confirmLabel: t('webssh.share.rotate'),
    })
    if (approved) await saveShare(true)
  }

  const revokeShare = async () => {
    if (!sessionId) return
    const approved = await confirm({
      title: t('webssh.share.revoke_title'),
      description: t('webssh.share.revoke_description'),
      tone: 'danger',
      confirmLabel: t('webssh.share.revoke'),
    })
    if (!approved) return
    setSharing(true)
    try {
      await websshApi.deleteShare(sessionId)
      setShare(null)
      useUi.getState().toast({ title: t('webssh.share.revoked'), tone: 'success' })
    } catch (caught) {
      useUi.getState().toast({ title: errorText(caught), tone: 'danger' })
    } finally {
      setSharing(false)
    }
  }

  const copyShare = async () => {
    if (!share) return
    const ok = await copyText(share.url)
    useUi.getState().toast({
      title: ok ? t('webssh.toast.copied') : t('webssh.toast.copy_failed'),
      tone: ok ? 'success' : 'danger',
    })
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('webssh.replay.title')}
      description={recording ? t('webssh.replay.description') : undefined}
      width={900}
      footer={<Button onClick={onClose}>{t('webssh.actions.close')}</Button>}
    >
      {loading ? (
        <p className="text-[length:var(--text-12-5)] text-[var(--text-tertiary)]">{t('webssh.replay.loading')}</p>
      ) : error ? (
        <p className="text-[length:var(--text-12-5)] text-[var(--danger)]">{error}</p>
      ) : recording ? (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
            <span>{t('webssh.replay.size', { size: recording.sizeBytes })}</span>
            <span>{t('webssh.replay.duration', { seconds: Math.round(recording.durationMs / 1000) })}</span>
            <span>{t('webssh.replay.dimensions', { cols: recording.cols, rows: recording.rows })}</span>
            <span>{t('webssh.replay.expires', { date: new Date(recording.expiresAt).toLocaleDateString() })}</span>
          </div>

          <Suspense fallback={<div className="flex items-center justify-center gap-2 py-16"><Spinner size={16} /><span className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('webssh.replay.loading')}</span></div>}>
            <LazyCastPlayer
              loadSlice={loadSlice}
              durationMs={recording.durationMs}
              initialSeekMs={initialSeekMs}
              autoPlay={initialSeekMs === null}
            />
          </Suspense>

          <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
            <div className="flex flex-wrap items-center gap-2">
              <Share2 size={14} aria-hidden="true" className="text-[var(--text-secondary)]" />
              <h3 className="min-w-0 flex-1 text-[length:var(--text-12-5)] font-medium text-[var(--text-primary)]">
                {t('webssh.share.title')}
              </h3>
              {share && (
                <Tooltip label={t('webssh.share.copy')}>
                  <IconButton label={t('webssh.share.copy')} size="sm" onClick={() => void copyShare()}>
                    <Link2 size={14} aria-hidden="true" />
                  </IconButton>
                </Tooltip>
              )}
              {share && (
                <Button size="sm" variant="ghost" icon={<RefreshCw size={13} aria-hidden="true" />} loading={sharing} onClick={() => void rotateShare()}>
                  {t('webssh.share.rotate')}
                </Button>
              )}
              {share && (
                <Button size="sm" variant="ghost" icon={<Trash2 size={13} aria-hidden="true" />} loading={sharing} onClick={() => void revokeShare()}>
                  {t('webssh.share.revoke')}
                </Button>
              )}
            </div>
            {share ? (
              <div className="mt-2 space-y-1">
                <p className="break-all font-mono text-[length:var(--text-11-5)] text-[var(--text-primary)]">{share.url}</p>
                <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  {t('webssh.share.stats', {
                    views: share.views,
                    max: share.maxViews === 0 ? t('webssh.share.unlimited') : String(share.maxViews),
                    expires: new Date(share.expiresAt).toLocaleString(),
                  })}
                </p>
              </div>
            ) : (
              <p className="mt-1 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('webssh.share.hint')}</p>
            )}
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Field label={t('webssh.share.title')}>
                <Input value={shareTitle} maxLength={120} onChange={(event) => setShareTitle(event.target.value)} />
              </Field>
              <Field label={t('clouddrive.share.password_label')}>
                <Input
                  type="password"
                  value={sharePassword}
                  maxLength={128}
                  autoComplete="new-password"
                  placeholder={share?.hasPassword ? '********' : undefined}
                  onChange={(event) => setSharePassword(event.target.value)}
                />
              </Field>
              <Field label={t('clouddrive.share.expires_days')}>
                <Input type="number" min={0} max={3650} value={shareExpiryDays} onChange={(event) => setShareExpiryDays(event.target.value)} />
              </Field>
              <Field label={t('clouddrive.share.max_views')}>
                <Input type="number" min={0} max={100000} value={shareMaxViews} onChange={(event) => setShareMaxViews(event.target.value)} />
              </Field>
            </div>
            <div className="mt-3 flex justify-end">
              <Button
                size="sm"
                variant={share ? 'secondary' : 'primary'}
                icon={<Save size={13} aria-hidden="true" />}
                loading={sharing}
                onClick={() => void saveShare()}
              >
                {t(share ? 'webssh.actions.save' : 'webssh.share.create')}
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <p className="text-[length:var(--text-12-5)] text-[var(--text-tertiary)]">{t('webssh.replay.missing')}</p>
      )}
    </Modal>
  )
}
