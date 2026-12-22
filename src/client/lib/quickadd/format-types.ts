import { type ParsedFieldToken, type ParsedFileToken, type ParsedValueToken } from './token-grammar'

import type { QuickAddPeriod } from '@shared/quickadd'

export type PromptKind =
  | 'text' | 'multiline' | 'number' | 'slider' | 'checkbox' | 'date' | 'suggester' | 'confirm' | 'math'

export type PromptAnswer = string | string[] | null

export interface PromptRequest {
  kind: PromptKind
  /** The variable the answer is stored under, so a second occurrence reuses it. */
  key: string
  label: string
  defaultValue: string
  options: string[]
  displayOptions: string[] | null
  allowCustom: boolean
  multiSelect: boolean
  multiFormat: ParsedValueToken['multiFormat']
  optional: boolean
  trim: boolean
  caseStyle: string | null
  numeric: ParsedValueToken['numeric']
  /** Only for kind `date`: the pattern the answer is rendered with. */
  dateFormat: string | null
  /** Only for kind `date`: the answer may carry a time of day. */
  withTime: boolean
  /**
   * What the empty field says about itself. A token writes its default into the field *and* shows it
   * while the field is blank, which is the behaviour every caller here has always had; a caller with
   * hint text of its own — a template's `placeholder` argument — names it here instead.
   */
  placeholder?: string
  /** Only for kind `suggester`: how many rows the list shows. Absent shows every row. */
  limit?: number
  /** Only for a multi-select: the options already ticked when the dialog opens. */
  defaultPicks?: string[]
  /**
   * Only for a typed answer: the default is selected when the field takes focus, so the first keystroke
   * replaces it instead of appending to it.
   */
  selectDefaultValue?: boolean
}

export interface FormatRuntime {
  variables: Map<string, PromptAnswer>
  globalVars: ReadonlyMap<string, string>
  locale: string
  /** `now` is the clock; `date` is the calendar day every date token is measured from. */
  clock: { now: Date; date: Date }
  defaults: { dateFormat: string; timeFormat: string }
  title: string | null
  folderPath: string | null
  activeTitle: string | null
  activeFolderPath: string | null
  selection: string
  clipboard: () => Promise<string>
  linkToActive: (subpath: string | null) => string | null
  cursorHeadingPath: () => string | null
  prompt: (request: PromptRequest) => Promise<PromptAnswer>
  templateBody: (name: string) => Promise<string | null>
  runMacroByName: (name: string, label: string | null) => Promise<string>
  fieldValues: (token: ParsedFieldToken) => Promise<string[]>
  pickFile: (token: ParsedFileToken) => Promise<PromptAnswer>
  periodicPath: (period: QuickAddPeriod, offset: number, link: boolean) => string
  /** A message the surface can show without aborting the run: a misspelled snap unit, say. */
  warn: (message: string) => void
}
