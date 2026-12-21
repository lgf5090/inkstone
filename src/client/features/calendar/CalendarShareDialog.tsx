/** Calendar share dialog. */
import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Check, Copy, Link2, UserPlus, Trash2 } from 'lucide-react'
import type { CalendarDto, CalendarMemberDto, CalendarShareDto } from '@shared/calendar/model'
import { t } from '../../lib/i18n'
import { copyText } from '../../lib/clipboard'
import { fullTime } from '../../lib/time'
import { COPY_RESET_MS } from '../../lib/motion'
import { useUi } from '../../store/ui'
import { Button, IconButton } from '../../components/primitives'
import { Modal, confirm } from '../../components/overlay'
import { Input, Select } from '../../components/form'
import * as api from './api'
import { errorMessage, DialogError } from './calendar-dialog-common'


interface ShareDialogProps {
  open: boolean
  calendar: CalendarDto
  onClose: () => void
}

/**
 * The address a third-party calendar subscribes to.
 *
 * Rebuilt from `window.location.origin`, not printed from the server: behind a reverse proxy the origin
 * the worker saw can differ from the one a reader's calendar app can reach, and a copied address that
 * only works inside the deployment is worse than no copy button.
 */
export function shareUrl(slug: string): string {
  return `${window.location.origin}/feeds/calendar/${slug}.ics`
}

export function CalendarShareDialog({ open, calendar, onClose }: ShareDialogProps) {
  // `undefined` is "still reading" and `null` is "this calendar has no link"; a failed read is neither,
  // because a reader who cannot load their own sharing state must not conclude they never published.
  const [share, setShare] = useState<CalendarShareDto | null | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [members, setMembers] = useState<CalendarMemberDto[]>([])
  const [memberName, setMemberName] = useState('')
  const [memberRole, setMemberRole] = useState<'reader' | 'writer'>('reader')
  const [memberBusy, setMemberBusy] = useState(false)
  const [membersLoading, setMembersLoading] = useState(false)
  const [memberError, setMemberError] = useState<string | null>(null)
  const copiedTimer = useRef(0)

  useEffect(() => {
    if (!open) return
    let settled = false
    setShare(undefined)
    setError(null)
    setBusy(false)
    setCopied(false)
    setMembers([])
    setMembersLoading(true)
    setMemberError(null)
    let remaining = 1
    const done = (): void => {
      remaining -= 1
      if (remaining === 0 && !settled) setMembersLoading(false)
    }
    void api.getCalendarShare(calendar.id).then(
      (answer) => { if (!settled) setShare(answer) },
      (cause: unknown) => { if (!settled) setError(errorMessage(cause, 'calendar.share.load_failed')) },
    )
    void api.getCalendarMembers(calendar.id).then(
      (answer) => { if (!settled) setMembers(answer); done() },
      (cause: unknown) => { if (!settled) setMemberError(errorMessage(cause, 'calendar.share.load_failed')); done() },
    )
    return () => {
      settled = true
      window.clearTimeout(copiedTimer.current)
    }
  }, [open, calendar.id, attempt])

  // Revoking deletes the link, so a share is either on screen or it is not.
  const hasLink = share !== null && share !== undefined

  const setLink = async (action: 'publish' | 'revoke'): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      if (action === 'publish') setShare(await api.shareCalendar(calendar.id))
      else {
        await api.unshareCalendar(calendar.id)
        // The server answers 204, so the dialog describes what the write just did: the address is gone,
        // and a fresh publish will hand out a different one.
        setShare(null)
      }
    } catch (cause) {
      setError(errorMessage(cause, 'calendar.share.failed'))
    } finally {
      setBusy(false)
    }
  }

  const revoke = async (): Promise<void> => {
    const confirmed = await confirm({
      title: t('calendar.share.stop_confirm_title'),
      description: t('calendar.share.stop_confirm_body'),
      confirmLabel: t('calendar.share.stop'),
      tone: 'danger',
    })
    if (confirmed) await setLink('revoke')
  }

  const invite = async (): Promise<void> => {
    const username = memberName.trim()
    if (!username) return
    setMemberBusy(true)
    setMemberError(null)
    try {
      const answer = await api.addCalendarMember(calendar.id, { username, role: memberRole })
      setMembers(current => [...current.filter(member => member.memberId !== answer.member.memberId), answer.member])
      setMemberName('')
    } catch (cause) {
      setMemberError(cause instanceof Error ? cause.message : t('calendar.share.member_invite_failed'))
    } finally {
      setMemberBusy(false)
    }
  }

  const removeMember = async (member: CalendarMemberDto): Promise<void> => {
    if (!await confirm({
      title: t('calendar.share.member_remove', { name: member.name || member.username }),
      description: t('calendar.share.member_remove_confirm', { name: member.name || member.username }),
      confirmLabel: t('calendar.share.member_remove', { name: member.name || member.username }),
      tone: 'danger',
    })) return
    setMemberBusy(true)
    setMemberError(null)
    try {
      await api.removeCalendarMember(calendar.id, member.memberId)
      setMembers(current => current.filter(item => item.memberId !== member.memberId))
    } catch (cause) {
      setMemberError(cause instanceof Error ? cause.message : t('calendar.share.member_remove_failed'))
    } finally {
      setMemberBusy(false)
    }
  }

  const copy = async (): Promise<void> => {
    if (!hasLink || !share) return
    if (!(await copyText(shareUrl(share.slug)))) {
      useUi.getState().toast({ title: t('preview.could_not_copy'), tone: 'danger' })
      return
    }
    setCopied(true)
    window.clearTimeout(copiedTimer.current)
    copiedTimer.current = window.setTimeout(() => setCopied(false), COPY_RESET_MS)
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('calendar.share.title', { name: calendar.name })}
      description={t('calendar.share.description')}
      width={520}
      dismissible={!busy}
      footer={(
        <>
          {hasLink && (
            <Button variant="danger" loading={busy} disabled={busy} onClick={() => void revoke()}>
              {busy ? t('calendar.share.stopping') : t('calendar.share.stop')}
            </Button>
          )}
          <Button variant="ghost" onClick={onClose} disabled={busy}>{t('common.close')}</Button>
          {!hasLink && (
            <Button variant="primary" loading={busy} disabled={share === undefined} onClick={() => void setLink('publish')}>
              {busy ? t('calendar.share.creating') : t('calendar.share.create')}
            </Button>
          )}
        </>
      )}
    >
      <div className="space-y-3 pt-1">
        {share === undefined && !error && (
          <p role="status" className="py-3 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">
            {t('common.loading')}
          </p>
        )}
        {share !== undefined && !hasLink && (
          <p className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-3 text-[length:var(--text-12)] leading-relaxed text-[var(--text-secondary)]">
            {t('calendar.share.not_shared')}
          </p>
        )}
        {hasLink && share && (
          <>
            <div className="flex items-center gap-1.5">
              <Link2 size={13} className="shrink-0 text-[var(--text-tertiary)]" aria-hidden="true" />
              <Input
                readOnly
                value={shareUrl(share.slug)}
                aria-label={t('calendar.share.url')}
                onFocus={(event) => event.currentTarget.select()}
                className="h-8 min-w-0 flex-1 truncate rounded-[var(--r-sm)] px-2 text-[length:var(--text-11)] text-[var(--text-secondary)]"
              />
              <Button
                size="sm"
                variant="secondary"
                icon={copied ? <Check size={12} /> : <Copy size={12} />}
                onClick={() => void copy()}
              >
                {copied ? t('common.copied') : t('common.copy')}
              </Button>
            </div>
            <p className="text-[length:var(--text-11)] leading-relaxed text-[var(--text-tertiary)]">
              {t('calendar.share.url_hint')}
            </p>
            <a
              href={`${window.location.origin}/calendar-share/${share.slug}`}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-block text-[length:var(--text-11)] text-[var(--accent)] underline-offset-2 hover:underline"
            >
              {t('calendar.share.open_page')}
            </a>
            <p className="flex flex-wrap gap-x-3 gap-y-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
              <span>{t('calendar.share.views', { count: share.views })}</span>
              <span>{t('calendar.share.created_at', { time: fullTime(share.createdAt) })}</span>
              {share.lastViewedAt !== null && (
                <span>{t('calendar.share.last_viewed', { time: fullTime(share.lastViewedAt) })}</span>
              )}
            </p>
          </>
        )}
        <div className="border-t border-[var(--border-subtle)] pt-3">
          <h3 className="text-[length:var(--text-12-5)] font-medium text-[var(--text-primary)]">
            {t('calendar.share.members_title')}
          </h3>
          <p className="mt-0.5 text-[length:var(--text-11)] leading-relaxed text-[var(--text-tertiary)]">
            {t('calendar.share.members_hint')}
          </p>
          <form
            className="mt-2 flex items-center gap-1.5"
            onSubmit={(event) => {
              event.preventDefault()
              void invite()
            }}
          >
            <Input
              value={memberName}
              onChange={(event) => setMemberName(event.target.value)}
              placeholder={t('calendar.share.member_username_placeholder')}
              aria-label={t('calendar.share.member_username')}
              autoComplete="off"
              spellCheck={false}
              className="min-w-0 flex-1"
              disabled={memberBusy}
            />
            <Select
              value={memberRole}
              onChange={(event) => setMemberRole(event.target.value === 'writer' ? 'writer' : 'reader')}
              aria-label={t('calendar.share.member_role')}
              className="w-24 shrink-0"
            >
              <option value="reader">{t('calendar.share.member_reader')}</option>
              <option value="writer">{t('calendar.share.member_writer')}</option>
            </Select>
            <Button
              type="submit"
              size="sm"
              variant="secondary"
              icon={<UserPlus size={12} />}
              loading={memberBusy}
              disabled={memberBusy || memberName.trim().length === 0}
            >
              {memberBusy ? t('calendar.share.member_inviting') : t('calendar.share.member_invite')}
            </Button>
          </form>
          {memberError && <DialogError>{memberError}</DialogError>}
          {membersLoading && <p role="status" className="mt-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('common.loading')}</p>}
          {!membersLoading && !memberError && members.length === 0
            ? (
                <p className="mt-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  {t('calendar.share.member_empty')}
                </p>
              )
            : (
                <ul className="mt-2 space-y-1">
                  {members.map(member => (
                    <li
                      key={member.memberId}
                      className="flex items-center gap-2 rounded-[var(--r-sm)] border border-[var(--border-subtle)] px-2 py-1.5"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[length:var(--text-12)] text-[var(--text-primary)]">
                          {member.name || member.username}
                        </span>
                        <span className="block truncate text-[length:var(--text-10)] text-[var(--text-quaternary)]">
                          @{member.username} · {t(member.role === 'writer' ? 'calendar.share.member_writer' : 'calendar.share.member_reader')}
                        </span>
                      </span>
                      <span className={
                        member.status === 'accepted'
                          ? 'shrink-0 text-[length:var(--text-10)] text-[var(--success)]'
                          : member.status === 'declined'
                            ? 'shrink-0 text-[length:var(--text-10)] text-[var(--text-quaternary)]'
                            : 'shrink-0 text-[length:var(--text-10)] text-[var(--warning)]'
                      }>
                        {t(member.status === 'accepted'
                          ? 'calendar.share.member_accepted'
                          : member.status === 'declined'
                            ? 'calendar.share.member_declined'
                            : 'calendar.share.member_pending')}
                      </span>
                      <IconButton
                        size="xs"
                        label={t('calendar.share.member_remove', { name: member.name || member.username })}
                        disabled={memberBusy}
                        onClick={() => void removeMember(member)}
                      >
                        <Trash2 size={12} />
                      </IconButton>
                    </li>
                  ))}
                </ul>
              )}
        </div>
        <p className="flex items-start gap-1.5 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-2 text-[length:var(--text-11)] leading-relaxed text-[var(--text-secondary)]">
          <AlertTriangle size={13} className="mt-[var(--sp-0-5)] shrink-0 text-[var(--warning)]" aria-hidden="true" />
          <span>{t('calendar.share.warning')}</span>
        </p>
        {error && <DialogError>{error}</DialogError>}
        {error && share === undefined && (
          <Button size="sm" variant="secondary" onClick={() => setAttempt((current) => current + 1)}>
            {t('common.retry')}
          </Button>
        )}
      </div>
    </Modal>
  )
}
