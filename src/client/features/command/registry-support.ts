/** Command palette command structure and list execution helpers. */
import type { ComponentType } from 'react'
import { t } from '../../lib/i18n'
import type { Command } from '@codemirror/view'
import { getActiveEditorView } from '../../editor/commands'
import { useUi } from '../../store/ui'
export interface AppCommand {
  id: string
  kind: 'command'
  label: string
  detail?: string
  group: string
  icon: ComponentType<{ size?: number }>
  combo?: string
  /**
   * The line a caller handed the command, if it reads one. The palette and a macro step call with
   * nothing; the one entry that uses it is the new-task command, so a caller can open the panel on
   * a parsed draft rather than on an empty form.
   */
  run: (input?: string) => void
}

export function runOnList(command: Command): () => void {
  return () => {
    const view = getActiveEditorView()
    if (!view || !command(view)) useUi.getState().toast({ title: t('command.no_list_to_edit'), tone: 'warning' })
  }
}
