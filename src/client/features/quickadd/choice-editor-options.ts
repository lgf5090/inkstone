

import { type QuickAddBlankLineMode, type QuickAddChoice, type QuickAddConditionOperator, type QuickAddCreateAt, type QuickAddDirection, type QuickAddOpenLayout, type QuickAddOpenPane, type QuickAddEditorAction, type QuickAddLinkPlacement, type QuickAddOrderKey, type QuickAddPosition, type QuickAddStep } from '@shared/quickadd'
import type { MessageKey } from '@shared/locales/en-US'

import { t } from '../../lib/i18n'

import { appCommands } from "@/features/command/registry"

export const STEP_KINDS: QuickAddStep['kind'][] = ['ask', 'set', 'insert', 'capture', 'create', 'copy', 'editor', 'open', 'command', 'notify', 'wait', 'script', 'if', 'choice']
export const OPERATORS: QuickAddConditionOperator[] = ['eq', 'ne', 'has', 'empty', 'gt', 'lt']
export const ORDER_KEYS: QuickAddOrderKey[] = ['lexical', 'date', 'numeric', 'semver', 'insertion']
export const POSITIONS: QuickAddPosition[] = ['bottom', 'top', 'insertAfter', 'insertBefore', 'cursor', 'lineAbove', 'lineBelow']
export const CREATE_AT: QuickAddCreateAt[] = ['top', 'bottom', 'cursor', 'ordered']
export const BLANK_MODES: QuickAddBlankLineMode[] = ['auto', 'skip', 'none']
export const DIRECTIONS: QuickAddDirection[] = ['asc', 'desc']

export const TYPE_KEYS = {
  template: 'quickadd.type_template',
  capture: 'quickadd.type_capture',
  macro: 'quickadd.type_macro',
  group: 'quickadd.type_group',
} as const satisfies Record<QuickAddChoice['type'], MessageKey>

export const POSITION_KEYS: Record<QuickAddPosition, MessageKey> = {
  bottom: 'quickadd.position_bottom',
  top: 'quickadd.position_top',
  insertAfter: 'quickadd.position_insert_after',
  insertBefore: 'quickadd.position_insert_before',
  lineAbove: 'quickadd.position_line_above',
  lineBelow: 'quickadd.position_line_below',
  cursor: 'quickadd.position_cursor',
}

export const CREATE_AT_KEYS: Record<QuickAddCreateAt, MessageKey> = {
  top: 'quickadd.create_at_top',
  bottom: 'quickadd.create_at_bottom',
  cursor: 'quickadd.create_at_cursor',
  ordered: 'quickadd.create_at_ordered',
}

export const BLANK_KEYS: Record<QuickAddBlankLineMode, MessageKey> = {
  auto: 'quickadd.blank_auto',
  skip: 'quickadd.blank_skip',
  none: 'quickadd.blank_none',
}

export const ORDER_KEYS_LABELS: Record<QuickAddOrderKey, MessageKey> = {
  lexical: 'quickadd.order_lexical',
  date: 'quickadd.order_date',
  numeric: 'quickadd.order_numeric',
  semver: 'quickadd.order_semver',
  insertion: 'quickadd.order_insertion',
}

export const DIRECTION_KEYS: Record<QuickAddDirection, MessageKey> = {
  asc: 'quickadd.direction_asc',
  desc: 'quickadd.direction_desc',
}

export const STEP_KEYS: Record<QuickAddStep['kind'], MessageKey> = {
  ask: 'quickadd.step_ask',
  set: 'quickadd.step_set',
  insert: 'quickadd.step_insert',
  capture: 'quickadd.step_capture',
  create: 'quickadd.step_create',
  copy: 'quickadd.step_copy',
  editor: 'quickadd.step_editor',
  open: 'quickadd.step_open',
  command: 'quickadd.step_command',
  notify: 'quickadd.step_notify',
  wait: 'quickadd.step_wait',
  script: 'quickadd.step_script',
  if: 'quickadd.step_if',
  choice: 'quickadd.step_choice_step',
}

/** What each editor action does, in the reader's words rather than in code names. */
export const EDITOR_ACTION_KEYS: Record<QuickAddEditorAction, MessageKey> = {
  cut: 'quickadd.editor_cut',
  copy: 'quickadd.editor_copy',
  paste: 'quickadd.editor_paste',
  selectLine: 'quickadd.editor_select_line',
  selectLink: 'quickadd.editor_select_link',
  lineStart: 'quickadd.editor_line_start',
  lineEnd: 'quickadd.editor_line_end',
  fileStart: 'quickadd.editor_file_start',
  fileEnd: 'quickadd.editor_file_end',
}

export const OPERATOR_KEYS: Record<QuickAddConditionOperator, MessageKey> = {
  eq: 'quickadd.operator_eq',
  ne: 'quickadd.operator_ne',
  has: 'quickadd.operator_has',
  empty: 'quickadd.operator_empty',
  gt: 'quickadd.operator_gt',
  lt: 'quickadd.operator_lt',
}

/** One line about what a choice does, for the list and the launcher's future hint text. */
export function choiceSummary(choice: QuickAddChoice, siblings: readonly QuickAddChoice[]): string {
  switch (choice.type) {
    case 'template':
      return choice.mode === 'insert-here'
        ? t('quickadd.summary_insert_here')
        : t('quickadd.summary_new_note', { value0: choice.templateId ? templateName(siblings, choice.templateId) : t('quickadd.no_template') })
    case 'capture':
      return choice.targetMode === 'active'
        ? t('quickadd.summary_into_active')
        : t('quickadd.summary_into', { value0: choice.targetTitle })
    case 'macro':
      return t('quickadd.summary_steps', { value0: String(choice.steps.length) })
    default:
      return t('quickadd.summary_children', { value0: String(siblings.filter((entry) => entry.parentId === choice.id).length) })
  }
}

export function templateName(choices: readonly QuickAddChoice[], id: string): string {
  return choices.find((entry) => entry.id === id)?.name ?? id
}
export type BacklinkPatch = {
  linkPlacement?: QuickAddLinkPlacement
  linkProperty?: string
  linkEmbed?: boolean
}

/** The three fields the opening rows write back; the switch that reveals them stays the choice’s own. */
export type OpeningPatch = {
  openPane?: QuickAddOpenPane
  openLayout?: QuickAddOpenLayout
  openFocus?: boolean
}
export function newStep(kind: QuickAddStep['kind']): QuickAddStep {
  switch (kind) {
    case 'ask': return { kind, variable: 'answer', label: '', options: '' }
    case 'set': return { kind, variable: 'value', value: '' }
    case 'insert': return { kind, text: '{{VALUE}}' }
    case 'capture': return { kind, title: 'Inbox', text: '{{VALUE}}', position: 'bottom' }
    case 'create': return { kind, title: '{{DATE}}', templateId: null, folderPath: '', openAfter: false }
    case 'copy': return { kind, text: '{{VALUE}}' }
    case 'editor': return { kind, action: 'selectLine' }
    case 'open': return { kind, title: '' }
    case 'command': return { kind, commandId: appCommands()[0]?.id ?? '' }
    case 'notify': return { kind, text: '' }
    case 'wait': return { kind, ms: 200 }
    case 'script': return { kind, name: 'step', code: 'return quickadd.title' }
    case 'if': return { kind, variable: 'answer', operator: 'eq', value: '', then: [], else: [] }
    default: return { kind: 'choice', choiceId: '' }
  }
}
