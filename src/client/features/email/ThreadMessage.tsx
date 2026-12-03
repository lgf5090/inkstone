import { lazy, Suspense, useId, useMemo } from 'react'
import { ChevronDown, ChevronUp, MailX, Send } from 'lucide-react'
import type { EmailMessage } from '@shared/email/model'
import { normalizeEmailRemoteImages, type EmailRemoteImageSettings } from '@shared/email/model'
import { emailUnsubscribeAction } from '@shared/email/unsubscribe'
import { Badge, Button } from '../../components/primitives'
import { t } from '../../lib/i18n'
import { AttachmentList } from './AttachmentList'
import { EmailAuthenticationBadge } from './EmailAuthenticationBadge'
import { EmailFrame } from './EmailFrame'
import { emailMarkdownSource } from './markdown-reading'
import { senderLabel, messageFullDate, messageSnippet, emailAddresses } from './format'

const EmailMarkdownBody = lazy(() => import('./EmailMarkdownBody').then((module) => ({ default: module.EmailMarkdownBody })))

export function ThreadMessage({ message, expanded, onToggle, busy = false, markdown = false, remoteImages, onTrustRemoteImages, onSendDraft, onEditDraft, onDiscardDraft }: {
  message: EmailMessage
  expanded: boolean
  onToggle: () => void
  busy?: boolean
  markdown?: boolean
  remoteImages?: EmailRemoteImageSettings
  onTrustRemoteImages?: (address: string) => void
  onSendDraft?: (message: EmailMessage) => void
  onEditDraft?: (message: EmailMessage) => void
  onDiscardDraft?: (message: EmailMessage) => void
}) {
  const bodyId = useId()
  const markdownSource = useMemo(() => markdown ? emailMarkdownSource(message.body) : null, [markdown, message.body])
  const unsubscribe = useMemo(() => emailUnsubscribeAction(message.rawHeaders), [message.rawHeaders])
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
          <a
            href={unsubscribe.url ?? `mailto:${unsubscribe.email}?subject=unsubscribe`}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-0.5 inline-flex shrink-0 items-center gap-1 text-[length:var(--text-11)] text-[var(--accent)] underline"
          >
            <MailX size={12} aria-hidden />
            {t('email.detail.unsubscribe')}
          </a>
        )}
      </h3>
      <div id={bodyId} hidden={!expanded} className="px-4 pb-4">
        <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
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
        <AttachmentList attachments={message.attachments} label={t('email.detail.attachments', { subject: message.subject })} />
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
