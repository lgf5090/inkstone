/**
 * The editor for one QuickAdd choice.
 *
 * A draft copy is edited and only written back on Save: a capture format is built over minutes, and
 * autosaving every keystroke would push a half-typed `{{DATE` to the account. The live preview is what
 * makes the form trustworthy — `inertFormat` is the same pass a run uses, so the preview shows what the
 * note will get, a prompt-shaped token is marked rather than guessed, and nothing here can ask a
 * question or touch a note.
 */
import { useCallback, useMemo, useState } from 'react'
import { CircleSlash } from 'lucide-react'
import { QUICKADD_LIMITS, normalizeQuickAddChoice, type QuickAddChoice, type QuickAddDateOrigin, type QuickAddOnePageMode } from '@shared/quickadd'

import { ORGANIZER_COLORS, organizerColorLabel } from '@shared/organizer-colors'
import { Button } from '../../components/primitives'
import { Swatch } from '../../components/color-swatch'
import { Field, Input, Select, SettingRow, Switch } from '../../components/form'
import { Modal } from '../../components/overlay'
import { t, useLocale } from '../../lib/i18n'
import { inertFormat } from '../../lib/quickadd/format'
import { previewRuntime } from '../../lib/quickadd/preview'

import { useQuickAdd } from '../../store/quickadd'

import { QuickAddTokenHelp } from './token-help'

import { TYPE_KEYS } from './choice-editor-options'
import { GroupParentSelect, TemplateFields, CaptureFields, MacroFields } from './choice-editor-fields'
export { choiceSummary } from './choice-editor-options'

export function QuickAddChoiceEditor({ choice, onClose }: {
  choice: QuickAddChoice
  onClose: () => void
}) {
  const update = useQuickAdd((state) => state.updateChoice)
  const settings = useQuickAdd((state) => state.settings)
  const choices = useQuickAdd((state) => state.choices)
  const locale = useLocale()
  const [draft, setDraft] = useState<QuickAddChoice>(choice)
  const [showHelp, setShowHelp] = useState(false)

  const patch = useCallback((next: Partial<QuickAddChoice>) => {
    setDraft((current) => ({ ...current, ...next }) as QuickAddChoice)
  }, [])

  const preview = useMemo(() => previewRuntime({
    settings,
    choices,
    title: t('quickadd.preview_note'),
    locale,
  }), [choices, locale, settings])

  const renderFormat = useCallback((text: string): string => {
    if (text.trim() === '') return ''
    return inertFormat(text, preview)
  }, [preview])

  const save = useCallback(() => {
    const normalized = normalizeQuickAddChoice(draft)
    if (!normalized) return
    // The whole draft is the patch: the store re-normalizes it and refuses a record it cannot read.
    update(normalized.id, normalized as unknown as Record<string, unknown>)
    onClose()
  }, [draft, onClose, update])

  return (
    <Modal
      open
      onClose={onClose}
      title={t('quickadd.edit_choice', { value0: draft.name })}
      description={t(TYPE_KEYS[draft.type])}
      width={680}
      footer={(<>
        <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
        <Button variant="primary" onClick={save} disabled={draft.name.trim() === ''}>{t('common.save')}</Button>
      </>)}
    >
      <div className="space-y-3 px-4 pb-4 md:px-5">
        <Field label={t('quickadd.field_name')}>
          <Input value={draft.name} maxLength={QUICKADD_LIMITS.maxNameLength} onChange={(event) => patch({ name: event.target.value })}/>
        </Field>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label={t('quickadd.field_icon')} hint={t('quickadd.field_icon_hint')}>
            <Input
              value={draft.icon ?? ''}
              maxLength={8}
              aria-label={t('quickadd.field_icon')}
              onChange={(event) => {
                const glyph = event.target.value.trim()
                patch({ icon: glyph === '' ? null : glyph })
              }}/>
          </Field>
          <Field label={t('quickadd.field_color')}>
            <div className="grid grid-cols-8 gap-1.5" role="group" aria-label={t('quickadd.field_color')}>
              <Swatch color={null} label={t('quickadd.color_none')} active={draft.color === null} noColorBackground={draft.color !== null} onPick={() => patch({ color: null })} icon={<CircleSlash size={13}/>}/>
              {ORGANIZER_COLORS.map((color) => (
                <Swatch key={color} color={color} label={organizerColorLabel(color, t)} active={draft.color === color} background={color} onPick={() => patch({ color })}/>
              ))}
            </div>
          </Field>
        </div>
        <div className="grid gap-1 md:grid-cols-2">
          <SettingRow title={t('quickadd.field_enabled')}>
            <Switch label={t('quickadd.field_enabled')} checked={draft.enabled} onChange={(enabled) => patch({ enabled })}/>
          </SettingRow>
          <SettingRow title={t('quickadd.field_as_command')} description={t('quickadd.field_as_command_desc')}>
            <Switch label={t('quickadd.field_as_command')} checked={draft.asCommand} onChange={(asCommand) => patch({ asCommand })}/>
          </SettingRow>
        </div>
        {/* A choice that already asks for its day every time has no second behaviour to offer, so the
            row appears only where the switch would change what the palette lists. */}
        {draft.asCommand && draft.dateOrigin !== 'ask' && (
          <SettingRow title={t('quickadd.field_pick_day_command')} description={t('quickadd.field_pick_day_command_desc')}>
            <Switch
              label={t('quickadd.field_pick_day_command')}
              checked={draft.pickDayCommand === true}
              onChange={(pickDayCommand) => patch({ pickDayCommand })}/>
          </SettingRow>
        )}
        <Field label={t('quickadd.field_hotkey')} hint={t('quickadd.field_hotkey_hint')}>
          <Input
            aria-label={t('quickadd.field_hotkey')}
            value={draft.hotkey ?? ''}
            placeholder={t('quickadd.hotkey_placeholder')}
            onChange={(event) => {
              const combo = event.target.value.trim()
              patch({ hotkey: combo === '' ? null : combo.toLowerCase() })
            }}/>
        </Field>
        <SettingRow title={t('quickadd.field_one_page')} description={t('quickadd.field_one_page_desc')}>
          <Select aria-label={t('quickadd.field_one_page')} value={draft.onePage ?? 'auto'} onChange={(event) => patch({ onePage: event.target.value as QuickAddOnePageMode })}>
            <option value="auto">{t('quickadd.one_page_auto')}</option>
            <option value="always">{t('quickadd.one_page_always')}</option>
            <option value="never">{t('quickadd.one_page_never')}</option>
          </Select>
        </SettingRow>
        <SettingRow title={t('quickadd.field_date_origin')} description={t('quickadd.field_date_origin_desc')}>
          <Select aria-label={t('quickadd.field_date_origin')} value={draft.dateOrigin} onChange={(event) => patch({ dateOrigin: event.target.value as QuickAddDateOrigin })}>
            <option value="run">{t('quickadd.date_origin_run')}</option>
            <option value="note">{t('quickadd.date_origin_note')}</option>
            <option value="ask">{t('quickadd.date_origin_ask')}</option>
          </Select>
        </SettingRow>

        {draft.type === 'template' && <TemplateFields draft={draft} patch={patch} renderFormat={renderFormat}/>}
        {draft.type === 'capture' && <CaptureFields draft={draft} patch={patch} renderFormat={renderFormat}/>}
        {draft.type === 'macro' && <MacroFields draft={draft} patch={patch}/>}

        <Field label={t('quickadd.field_parent')} hint={t('quickadd.field_parent_hint')}>
          <GroupParentSelect value={draft.parentId} selfId={draft.id} choices={choices} onChange={(parentId) => patch({ parentId })}/>
        </Field>

        <div>
          <button
            type="button"
            onClick={() => setShowHelp((current) => !current)}
            aria-expanded={showHelp}
            className="text-[length:var(--text-12)] font-medium text-[var(--accent)] hover:underline"
          >
            {showHelp ? t('quickadd.hide_token_help') : t('quickadd.show_token_help')}
          </button>
          {showHelp && <QuickAddTokenHelp/>}
        </div>
      </div>
    </Modal>
  )
}

