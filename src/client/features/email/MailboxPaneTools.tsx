import { Bot, Clock, Paperclip, PanelLeft, PanelLeftClose, Settings } from 'lucide-react'
import { t } from '../../lib/i18n'
import { IconButton } from '../../components/primitives'
import { Tooltip } from '../../components/overlay'
import { useUi } from '../../store/ui'
import { emailSettingsPath } from './email-address'
import { navigateToPath } from '../../lib/app-history'

export function MailboxPaneTools({
  accountId,
  desktop,
  listCollapsed,
  assistantDockOpen,
  onToggleList,
  onOpenScheduled,
}: {
  accountId: string
  desktop: boolean
  listCollapsed: boolean
  assistantDockOpen: boolean
  onToggleList: () => void
  onOpenScheduled: () => void
}) {
  return (
    <>
      {desktop && (
        <Tooltip label={t(listCollapsed ? 'email.list.show' : 'email.list.hide')} side="bottom">
          <IconButton
            label={t(listCollapsed ? 'email.list.show' : 'email.list.hide')}
            size="sm"
            className="size-11 md:size-7"
            onClick={onToggleList}
          >
            {listCollapsed ? <PanelLeft size={15} /> : <PanelLeftClose size={15} />}
          </IconButton>
        </Tooltip>
      )}
      <Tooltip label={t('attachments.manage')} side="bottom">
        <IconButton
          label={t('attachments.manage')}
          size="sm"
          className="size-11 md:size-7"
          onClick={() => useUi.getState().setAttachmentHub('email')}
        >
          <Paperclip size={15} />
        </IconButton>
      </Tooltip>
      <Tooltip label={t('email.header.ai')} side="bottom">
        <IconButton
          label={t('email.header.ai')}
          size="sm"
          className="size-11 md:size-7"
          active={assistantDockOpen}
          onClick={() => useUi.getState().setAssistantDock(!assistantDockOpen)}
        >
          <Bot size={15} />
        </IconButton>
      </Tooltip>
      <Tooltip label={t('email.compose.schedule_send')} side="bottom">
        <IconButton
          label={t('email.compose.schedule_send')}
          size="sm"
          className="size-11 md:size-7"
          onClick={onOpenScheduled}
        >
          <Clock size={15} />
        </IconButton>
      </Tooltip>
      <Tooltip label={t('email.header.settings')} side="bottom">
        <IconButton
          label={t('email.header.settings')}
          size="sm"
          className="size-11 md:size-7"
          onClick={() => navigateToPath(emailSettingsPath(accountId))}
        >
          <Settings size={15} />
        </IconButton>
      </Tooltip>
    </>
  )
}
