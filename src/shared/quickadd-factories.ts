/** Default settings and constructors for QuickAdd choices. */
import { PERIODS, DEFAULT_PERIODIC } from './quickadd-schema'
import type { QuickAddPeriod, QuickAddChoiceBase, QuickAddTemplateChoice, QuickAddCaptureChoice, QuickAddMacroChoice, QuickAddGroupChoice, QuickAddPeriodicSettings, QuickAddSettings } from './quickadd-schema'

export function defaultQuickAddSettings(): QuickAddSettings {
  return {
    enabled: true,
    notifications: true,
    cancelNotice: false,
    selectionAsValue: true,
    searchNestedChoices: true,
    onePage: 'auto',
    drafts: true,
    startupScope: 'day',
    defaultFolder: '',
    dateFormat: 'YYYY-MM-DD',
    timeFormat: 'HH:mm',
    globalVars: [],
    periodic: Object.fromEntries(
      PERIODS.map((period) => [period, { ...DEFAULT_PERIODIC[period] }]),
    ) as Record<QuickAddPeriod, QuickAddPeriodicSettings>,
    recent: [],
  }
}

export function baseChoice(over: Partial<QuickAddChoiceBase>): QuickAddChoiceBase {
  return {
    id: over.id ?? '',
    name: over.name ?? '',
    parentId: over.parentId ?? null,
    position: over.position ?? 0,
    icon: over.icon ?? null,
    color: over.color ?? null,
    enabled: over.enabled ?? true,
    asCommand: over.asCommand ?? false,
    hotkey: over.hotkey ?? null,
    dateOrigin: over.dateOrigin ?? 'run',
    pickDayCommand: over.pickDayCommand,
    onePage: over.onePage,
    copyText: over.copyText,
  }
}

export function newTemplateChoice(id: string, name: string, position: number): QuickAddTemplateChoice {
  return {
    ...baseChoice({ id, name, position }),
    type: 'template',
    templateId: null,
    templatePick: 'fixed',
    templatePickCategory: null,
    mode: 'new-note',
    folderMode: 'default',
    folderPath: '',
    nameFormat: { enabled: false, format: '{{DATE:YYYY-MM-DD}}' },
    existing: 'ask',
    openAfter: true,
    linkToSource: false,
    copyLink: false,
    tags: [],
  }
}

export function newCaptureChoice(id: string, name: string, position: number): QuickAddCaptureChoice {
  return {
    ...baseChoice({ id, name, position }),
    type: 'capture',
    targetMode: 'note',
    targetTitle: 'Inbox',
    createIfMissing: true,
    createTemplateId: null,
    writePosition: 'bottom',
    after: '',
    before: '',
    atSectionEnd: false,
    considerSubsections: false,
    createLineIfMissing: true,
    createAt: 'bottom',
    inline: false,
    replaceExisting: false,
    promptHeading: false,
    blankLine: 'auto',
    orderBy: { by: 'lexical', direction: 'desc', dateFormat: 'YYYY-MM-DD', unparseable: 'bottom' },
    format: { enabled: false, format: '{{VALUE}}' },
    task: false,
    eachLine: false,
    useSelectionAsValue: null,
    openAfter: false,
    linkToSource: false,
    copyLink: false,
    property: {
      enabled: false,
      prompted: false,
      name: '',
      action: 'set',
      createIfMissing: true,
      format: { enabled: false, format: '{{VALUE}}' },
    },
  }
}

export function newMacroChoice(id: string, name: string, position: number): QuickAddMacroChoice {
  return { ...baseChoice({ id, name, position }), type: 'macro', steps: [], runOnStartup: false }
}

export function newGroupChoice(id: string, name: string, position: number): QuickAddGroupChoice {
  return { ...baseChoice({ id, name, position }), type: 'group', collapsed: false }
}

