import { lazy, Suspense, useId, useMemo, useState } from 'react'
import { Check, ChevronDown, ChevronUp, Copy, MailX, Send } from 'lucide-react'
import type { EmailMessage } from '@shared/email/model'
import { normalizeEmailRemoteImages, type EmailRemoteImageSettings } from '@shared/email/model'
import { emailAuthenticationStatus, emailSenderRisk } from '@shared/email/authentication'
import { emailUnsubscribeAction } from '@shared/email/unsubscribe'
import { Badge, Button } from '../../components/primitives'
import { t } from '../../lib/i18n'
import { copyText } from '../../lib/clipboard'
import { useUi } from '../../store/ui'
import { AttachmentList } from './AttachmentList'
import { EmailAuthenticationBadge } from './EmailAuthenticationBadge'
import { EmailFrame } from './EmailFrame'
import { emailMarkdownSource } from './markdown-reading'
import { senderLabel, messageFullDate, messageSnippet, emailAddresses } from './format'

const EmailMarkdownBody = lazy(() => import('./EmailMarkdownBody').then((module) => ({ default: module.EmailMarkdownBody })))

export function ThreadMessage({ message, expanded, onToggle, busy = false, markdown = false, accountId, remoteImages, onTrustRemoteImages, onSendDraft, onEditDraft, onDiscardDraft, onUnsubscribe }: {
  message: EmailMessage
  expanded: boolean
  onToggle: () => void
  busy?: boolean
  markdown?: boolean
  accountId?: string
  remoteImages?: EmailRemoteImageSettings
  onTrustRemoteImages?: (address: string) => void
  onSendDraft?: (message: EmailMessage) => void
  onEditDraft?: (message: EmailMessage) => void
  onDiscardDraft?: (message: EmailMessage) => void
  onUnsubscribe?: (message: EmailMessage, url: string) => Promise<boolean>
}) {
  const bodyId = useId()
  const metaId = useId()
  const [oneClickState, setOneClickState] = useState<'idle' | 'busy' | 'done' | 'failed'>('idle')
  const [detailsOpen, setDetailsOpen] = useState(false)
  const markdownSource = useMemo(() => markdown ? emailMarkdownSource(message.body) : null, [markdown, message.body])
  const unsubscribe = useMemo(() => emailUnsubscribeAction(message.rawHeaders), [message.rawHeaders])
  const risk = useMemo(
    () => emailSenderRisk(emailAuthenticationStatus(message.rawHeaders), message.sender),
    [message.rawHeaders, message.sender],
  )
  const unsubscribeHref = unsubscribe ? unsubscribe.url ?? (unsubscribe.email ? `mailto:${unsubscribe.email}?subject=unsubscribe` : '') : ''
  const unsubscribeHost = useMemo(() => {
    if (!unsubscribeHref) return ''
    if (unsubscribe?.url) {
      try {
        return new URL(unsubscribe.url).hostname
      } catch {
        return ''
      }
    }
    return unsubscribe?.email?.split('@')[1] ?? ''
  }, [unsubscribe, unsubscribeHref])
  const oneClickReady = Boolean(onUnsubscribe && unsubscribe?.oneClick && unsubscribe.url)
  const runOneClick = async (): Promise<void> => {
    if (!onUnsubscribe || !unsubscribe?.url || oneClickState === 'busy' || oneClickState === 'done') return
    setOneClickState('busy')
    setOneClickState(await onUnsubscribe(message, unsubscribe.url) ? 'done' : 'failed')
  }
  const copyRecipients = async (): Promise<void> => {
    const addresses = [...new Set(
      [message.recipient, message.cc, message.bcc].flatMap((value) => emailAddresses(value)),
    )]
    const copied = addresses.length > 0 && await copyText(addresses.join(', '))
    useUi.getState().toast({
      title: t(copied ? 'email.detail.copied' : 'email.detail.copy_failed'),
      tone: copied ? 'success' : 'danger',
    })
  }
  const senderAddress = emailAddresses(message.sender)[0] ?? ''
  const trustedSender = senderAddress !== ''
    && normalizeEmailRemoteImages({ remoteImages }).senders.includes(senderAddress.toLowerCase())
  return (
    <article className="border-b border-[var(--border-subtle)] last:border-b-0">
      <h3 className="m-0 flex items-start gap-2 px-4 py-3">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          aria-controls={bodyId}
          className="flex min-w-0 flex-1 items-start gap-2 text-left hover:bg-[var(--bg-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)] focus-visible:ring-inset"
        >
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span className="min-w-0 truncate text-[length:var(--text-12-5)] font-semibold text-[var(--text-primary)]">
                {senderLabel(message.sender)}
              </span>
              {message.folderId === 'draft' && <Badge tone="accent">{t('email.list.draft')}</Badge>}
              {message.deliveryStatus === 'failed' && <Badge tone="danger">{t('email.list.send_failed')}</Badge>}
              <EmailAuthenticationBadge headers={message.rawHeaders} />
              {risk && (
                <Badge tone="warning">
                  {t(risk === 'display-name' ? 'email.auth.careful_display_name' : 'email.auth.careful_authentication')}
                </Badge>
              )}
              <span className="ml-auto shrink-0 text-[length:var(--text-10-5)] tabular-nums text-[var(--text-quaternary)]">
                {messageFullDate(message.date)}
              </span>
            </span>
            {!expanded && (
              <span className="mt-0.5 block truncate text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
                {messageSnippet(message)}
              </span>
            )}
          </span>
          <span className="flex size-6 shrink-0 items-center justify-center text-[var(--text-tertiary)]">
            {expanded ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
          </span>
        </button>
        {unsubscribe && (
          <span className="mt-0.5 flex min-w-0 shrink-0 items-center gap-1">
            {oneClickReady && oneClickState !== 'failed'
              ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 px-1.5 text-[length:var(--text-11)]"
                    icon={oneClickState === 'done' ? <Check size={12} aria-hidden /> : <MailX size={12} aria-hidden />}
                    loading={oneClickState === 'busy'}
                    disabled={busy || oneClickState === 'done'}
                    onClick={() => { void runOneClick() }}
                  >
                    {t(oneClickState === 'done' ? 'email.detail.unsubscribed' : 'email.detail.unsubscribe_one_click')}
                  </Button>
                )
              : (
                  <a
                    href={unsubscribeHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[length:var(--text-11)] text-[var(--accent)] underline"
                  >
                    <MailX size={12} aria-hidden />
                    {t('email.detail.unsubscribe')}
                  </a>
                )}
            {unsubscribeHost && (
              <span className="max-w-32 truncate text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">
                {unsubscribeHost}
              </span>
            )}
          </span>
        )}
      </h3>
      <div id={bodyId} hidden={!expanded} className="px-4 pb-4">
        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          <span className="min-w-0 truncate">{t('email.detail.to')} {message.recipient || '—'}</span>
          <Button
            size="sm"
            variant="ghost"
            className="h-6 px-1.5 text-[length:var(--text-11)]"
            aria-expanded={detailsOpen}
            aria-controls={metaId}
            onClick={() => setDetailsOpen((open) => !open)}
          >
            {t(detailsOpen ? 'email.detail.hide_details' : 'email.detail.show_details')}
          </Button>
        </div>
        <div
          id={metaId}
          hidden={!detailsOpen}
          className="mt-1.5 rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-2.5 py-2"
        >
          <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            <dt className="font-medium text-[var(--text-quaternary)]">{t('email.detail.to')}</dt>
            <dd className="m-0 break-words">{message.recipient || '—'}</dd>
            {message.cc && (
              <>
                <dt className="font-medium text-[var(--text-quaternary)]">{t('email.detail.cc')}</dt>
                <dd className="m-0 break-words">{message.cc}</dd>
              </>
            )}
            {message.bcc && (
              <>
                <dt className="font-medium text-[var(--text-quaternary)]">{t('email.detail.bcc')}</dt>
                <dd className="m-0 break-words">{message.bcc}</dd>
              </>
            )}
          </dl>
          <div className="mt-2 flex justify-end">
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-1.5 text-[length:var(--text-11)]"
              icon={<Copy size={12} aria-hidden />}
              onClick={() => { void copyRecipients() }}
            >
              {t('email.detail.copy_recipients')}
            </Button>
          </div>
        </div>
        {message.deliveryError && (
          <div role="alert" className="mt-2 rounded-[var(--r-sm)] bg-[var(--danger-soft)] px-2.5 py-1.5 text-[length:var(--text-11)] text-[var(--danger)]">
            {message.deliveryError}
          </div>
        )}
        {message.attachmentsSkipped && (
          <p role="status" className="mt-2 text-[length:var(--text-11)] text-[var(--warning)]">{t('email.detail.attachments_skipped')}</p>
        )}
        <div className="mt-2 overflow-hidden rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
          {markdownSource
            ? (
                <div className="px-5 py-4">
                  <Suspense fallback={<p className="m-0 text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{t('common.loading')}</p>}>
                    <EmailMarkdownBody source={markdownSource} />
                  </Suspense>
                </div>
              )
            : (
                <EmailFrame
                  body={message.body}
                  attachments={message.attachments}
                  subject={message.subject}
                  trustRemoteImages={trustedSender}
                  onTrustSender={onTrustRemoteImages && senderAddress
                    ? () => onTrustRemoteImages(senderAddress)
                    : undefined}
                />
              )}
        </div>
        <AttachmentList
          attachments={message.attachments}
          label={t('email.detail.attachments', { subject: message.subject })}
          accountId={accountId}
          messageId={message.id}
          archiveName={message.subject || 'attachments'}
        />
        {message.folderId === 'draft' && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="primary"
              icon={<Send size={13} />}
              disabled={busy}
              onClick={() => onSendDraft?.(message)}
            >
              {t('email.compose.send')}
            </Button>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => onEditDraft?.(message)}>
              {t('email.detail.edit_draft')}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => onDiscardDraft?.(message)}>
              {t('email.detail.discard_draft')}
            </Button>
          </div>
        )}
      </div>
    </article>
  )
}
