import { Plug, Trash2 } from 'lucide-react'
import { EMAIL_DISPLAY_NAME_MAX_CHARS } from '@shared/email/format'
import { Button } from '../../components/primitives'
import { Field, Input, SettingRow, Switch, Textarea } from '../../components/form'
import { t } from '../../lib/i18n'
import { useUi } from '../../store/ui'
import { DeploymentSettingsPanel } from './DeploymentSettings'

export function AccountSettingsGeneralSections({
  section,
  accountAddress,
  displayName,
  onDisplayNameChange,
  replyTo,
  onReplyToChange,
  trustedImageSenderCount,
  onClearTrustedImageSenders,
  agentPrompt,
  onAgentPromptChange,
  autoDraftAvailable,
  autoDraft,
  onAutoDraftChange,
  autoDraftStatusText,
  focusedInbox,
  onFocusedInboxChange,
  endpoint,
  onDelete,
}: {
  section: string
  accountAddress: string
  displayName: string
  onDisplayNameChange: (value: string) => void
  replyTo: string
  onReplyToChange: (value: string) => void
  trustedImageSenderCount: number
  onClearTrustedImageSenders: () => void
  agentPrompt: string
  onAgentPromptChange: (value: string) => void
  autoDraftAvailable: boolean
  autoDraft: boolean
  onAutoDraftChange: (value: boolean) => void
  autoDraftStatusText: string
  focusedInbox: boolean
  onFocusedInboxChange: (value: boolean) => void
  endpoint: string
  onDelete: () => void
}) {
  return (
    <>
      <section hidden={section !== 'account'} aria-label={t('email.settings.account')} className="space-y-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <h2 className="m-0 text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('email.settings.account')}</h2>
        <div className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{accountAddress}</div>
        <Field label={t('email.settings.display_name')} hint={t('email.settings.display_name_hint')}>
          <Input value={displayName} onChange={(event) => onDisplayNameChange(event.target.value)} autoComplete="off" maxLength={EMAIL_DISPLAY_NAME_MAX_CHARS} />
        </Field>
        <Field label={t('email.settings.reply_to')} hint={t('email.settings.reply_to_hint')}>
          <Input value={replyTo} onChange={(event) => onReplyToChange(event.target.value)} autoComplete="off" placeholder={accountAddress} />
        </Field>
        <SettingRow title={t('email.settings.remote_images')} description={t('email.settings.remote_images_hint')}>
          <div className="flex items-center gap-2">
            <span className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
              {t('email.settings.remote_images_count', { count: trustedImageSenderCount })}
            </span>
            <Button
              size="sm"
              variant="ghost"
              disabled={trustedImageSenderCount === 0}
              onClick={onClearTrustedImageSenders}
            >
              {t('common.clear')}
            </Button>
          </div>
        </SettingRow>
      </section>

      <section hidden={section !== 'assistant'} aria-label={t('email.settings.agent')} className="mt-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="m-0 text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('email.settings.agent')}</h2>
          <Button size="sm" variant="ghost" onClick={() => onAgentPromptChange('')}>{t('email.settings.agent_reset')}</Button>
        </div>
        <Field label={t('email.settings.agent')} hint={t('email.settings.agent_hint')}>
          <Textarea
            value={agentPrompt}
            onChange={(event) => onAgentPromptChange(event.target.value)}
            rows={5}
            placeholder={t('email.settings.agent_placeholder')}
          />
        </Field>
      </section>

      <section hidden={section !== 'autoDraft'} aria-label={t('email.settings.auto_draft')} className="mt-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4">
        <SettingRow
          title={t('email.settings.auto_draft')}
          description={autoDraftAvailable ? t('email.settings.auto_draft_hint') : t('email.settings.auto_draft_unavailable')}
        >
          <Switch
            checked={autoDraft}
            onChange={onAutoDraftChange}
            disabled={!autoDraftAvailable}
            label={t('email.settings.auto_draft')}
          />
        </SettingRow>
        <p role="status" className="pb-3 text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">
          {t('email.settings.auto_draft_status')} {autoDraftStatusText}
        </p>
      </section>

      <section hidden={section !== 'focused'} aria-label={t('email.settings.focused_inbox')} className="mt-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4">
        <SettingRow title={t('email.settings.focused_inbox')} description={t('email.settings.focused_inbox_hint')}>
          <Switch
            checked={focusedInbox}
            onChange={onFocusedInboxChange}
            label={t('email.settings.focused_inbox')}
          />
        </SettingRow>
      </section>

      <section hidden={section !== 'delivery'} aria-label={t('email.settings.delivery')} className="mt-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <DeploymentSettingsPanel />
      </section>

      <section hidden={section !== 'mcp'} aria-label={t('email.settings.mcp')} className="mt-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <div className="flex items-center gap-2">
          <Plug size={14} aria-hidden="true" className="text-[var(--text-tertiary)]" />
          <h2 className="m-0 text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('email.settings.mcp')}</h2>
        </div>
        <p className="mt-1 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">{t('email.settings.mcp_hint')}</p>
        <div className="mt-2 rounded-[var(--r-sm)] bg-[var(--bg-inset)] px-2.5 py-1.5">
          <div className="text-[length:var(--text-10-5)] font-medium uppercase tracking-[var(--tracking-label)] text-[var(--text-quaternary)]">
            {t('email.settings.mcp_endpoint')}
          </div>
          <code className="break-all text-[length:var(--text-11-5)] text-[var(--text-secondary)]">{endpoint}</code>
        </div>
        <Button
          size="sm"
          variant="secondary"
          className="mt-2"
          onClick={() => useUi.getState().openPanel('settings')}
        >
          {t('email.settings.mcp_open')}
        </Button>
      </section>

      <section hidden={section !== 'danger'} aria-label={t('email.settings.danger')} className="mt-3 rounded-[var(--r-lg)] border border-[var(--danger-soft)] bg-[var(--bg-surface)] p-4">
        <h2 className="m-0 text-[length:var(--text-13)] font-semibold text-[var(--danger)]">{t('email.settings.danger')}</h2>
        <p className="mt-1 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">{t('email.settings.delete_hint')}</p>
        <Button size="sm" variant="danger" className="mt-2" icon={<Trash2 size={14} />} onClick={onDelete}>
          {t('email.settings.delete_account')}
        </Button>
      </section>
    </>
  )
}