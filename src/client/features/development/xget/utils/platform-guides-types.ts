import type { MessageKey } from '@shared/locales/en-US'

export interface GuideCommand {
  labelKey?: MessageKey
  cmd: string
}

export interface GuideSection {
  titleKey: MessageKey
  commands: GuideCommand[]
  noteKey?: MessageKey
}

export interface PlatformGuide {
  summaryKey: MessageKey
  format: string
  sections: GuideSection[]
}
