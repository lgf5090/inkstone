import type { RefObject } from 'react'
import { Plus, Pencil, Trash2, Upload, Download } from 'lucide-react'
import type { EmailInboxSettings, EmailSignature } from '@shared/email/model'
import { EMAIL_INBOX_DEFAULTS, EMAIL_SIGNATURE_NAME_MAX_CHARS, EMAIL_SIGNATURE_TEXT_MAX_CHARS, EMAIL_SIGNATURES_MAX, EMAIL_TRASH_RETENTION_MAX_DAYS, EMAIL_TRASH_RETENTION_MIN_DAYS, EMAIL_UNDO_SECONDS_MAX, EMAIL_VACATION_BODY_MAX_CHARS, EMAIL_VACATION_SUBJECT_MAX_CHARS } from '@shared/email/model'
import { Button, IconButton } from '../../components/primitives'
import { Field, Input, Segmented, SettingRow, Switch, Textarea, useRovingRadio } from '../../components/form'
import { SelectMenu } from '../../components/select-menu'
import { t } from '../../lib/i18n'
import { cn } from '../../lib/cn'

export function EmailInboxSection({ hidden, inbox, onChange }: {
  hidden: boolean
  inbox: EmailInboxSettings
  onChange: (updater: (current: EmailInboxSettings) => EmailInboxSettings) => void
}) {
  return (
          <section hidden={hidden} aria-label={t('email.settings.inbox')} className="mt-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4">
            <SettingRow title={t('email.settings.thread_view')} description={t('email.settings.thread_view_hint')}>
              <Switch
                checked={inbox.threadView}
                onChange={(threadView) => onChange((current) => ({ ...current, threadView }))}
                label={t('email.settings.thread_view')}
              />
            </SettingRow>
            <SettingRow title={t('email.settings.read_on_open')} description={t('email.settings.read_on_open_hint')}>
              <Segmented
                size="sm"
                value={inbox.readOnOpen}
                onChange={(readOnOpen) => onChange((current) => ({ ...current, readOnOpen }))}
                label={t('email.settings.read_on_open')}
                options={[
                  { value: 'never', label: t('email.settings.read_on_open_never') },
                  { value: 'message', label: t('email.settings.read_on_open_message') },
                  { value: 'thread', label: t('email.settings.read_on_open_thread') },
                ]}
              />
            </SettingRow>
            <SettingRow title={t('email.settings.undo_seconds')} description={t('email.settings.undo_seconds_hint')}>
              <Input
                type="number"
                min={0}
                max={EMAIL_UNDO_SECONDS_MAX}
                step={1}
                value={String(inbox.undoSeconds)}
                aria-label={t('email.settings.undo_seconds')}
                className="w-20"
                onChange={(event) => {
                  const next = Number.parseInt(event.target.value, 10)
                  onChange((current) => ({ ...current, undoSeconds: Number.isFinite(next) ? next : 0 }))
                }}
              />
            </SettingRow>
            <SettingRow title={t('email.settings.trash_retention')} description={t('email.settings.trash_retention_hint')}>
              <Input
                type="number"
                min={EMAIL_TRASH_RETENTION_MIN_DAYS}
                max={EMAIL_TRASH_RETENTION_MAX_DAYS}
                step={1}
                value={String(inbox.trashRetentionDays)}
                aria-label={t('email.settings.trash_retention')}
                className="w-20"
                onChange={(event) => {
                  const next = Number.parseInt(event.target.value, 10)
                  onChange((current) => ({ ...current, trashRetentionDays: Number.isFinite(next) ? next : EMAIL_INBOX_DEFAULTS.trashRetentionDays }))
                }}
              />
            </SettingRow>
            <SettingRow title={t('email.settings.shortcuts')} description={t('email.settings.shortcuts_hint')}>
              <Switch
                checked={inbox.shortcuts}
                onChange={(shortcuts) => onChange((current) => ({ ...current, shortcuts }))}
                label={t('email.settings.shortcuts')}
              />
            </SettingRow>
          </section>


  )
}

export function EmailSignaturesSection({
  hidden, signatures, defaultSignatureId, onDefaultChange, editingSignatureId, onEditingChange,
  roving, onToggle, onRemove, onUpdate, onAdd,
}: {
  hidden: boolean
  signatures: EmailSignature[]
  defaultSignatureId: string | null
  onDefaultChange: (id: string | null) => void
  editingSignatureId: string | null
  onEditingChange: (id: string | null) => void
  roving: ReturnType<typeof useRovingRadio>
  onToggle: (id: string, enabled: boolean) => void
  onRemove: (signature: EmailSignature) => Promise<void>
  onUpdate: (id: string, patch: Partial<EmailSignature>) => void
  onAdd: () => void
}) {
  return (
          <section hidden={hidden} aria-label={t('email.settings.signatures')} className="mt-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3">
            <h2 className="m-0 text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('email.settings.signatures')}</h2>
            <p className="mt-1 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">{t('email.settings.signature_hint')}</p>
            {signatures.length > 0 ? (
              <div role="radiogroup" aria-label={t('email.settings.signatures_default')} className="mt-3 space-y-2">
                {signatures.map((signature, index) => {
                  const name = signature.name.trim() || t('email.signatures.untitled')
                  const active = signature.id === defaultSignatureId
                  const editing = signature.id === editingSignatureId
                  return (
                    <div
                      key={signature.id}
                      className={cn(
                        'rounded-[var(--r-md)] border px-3 py-2.5 transition-colors duration-[var(--dur-fast)]',
                        active ? 'border-[var(--accent)] bg-[var(--accent-softer)]' : 'border-[var(--border-subtle)]',
                      )}
                    >
                      <div className="flex items-start gap-2.5">
                        <button
                          ref={roving.setItemRef(index)}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          aria-label={t('email.settings.signatures_make_default', { name })}
                          tabIndex={roving.tabIndexFor(index)}
                          onKeyDown={roving.keyHandlerFor(index)}
                          onClick={() => onDefaultChange(signature.id)}
                          className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full border border-[var(--border-strong)]"
                        >
                          {active && <span aria-hidden="true" className="size-2.5 rounded-full bg-[var(--accent)]" />}
                        </button>
                        <div className="min-w-0 flex-1">
                          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="min-w-0 break-words text-[length:var(--text-12-5)] font-medium text-[var(--text-primary)]">{name}</span>
                            {active && (
                              <span className="rounded-full bg-[var(--accent)] px-1.5 py-0.5 text-[length:var(--text-10)] font-medium text-[var(--accent-contrast)]">
                                {t('email.settings.signatures_default_badge')}
                              </span>
                            )}
                            <div className="ml-auto flex items-center gap-1">
                              <Switch
                                checked={signature.enabled !== false}
                                onChange={(next) => onToggle(signature.id, next)}
                                label={t('email.settings.signatures_toggle', { name })}
                              />
                              <IconButton
                                label={t('email.settings.signatures_edit', { name })}
                                size="sm"
                                onClick={() => onEditingChange(editing ? null : signature.id)}
                              >
                                <Pencil size={13} />
                              </IconButton>
                              <IconButton
                                label={t('email.settings.signatures_delete', { name })}
                                size="sm"
                                onClick={() => { void onRemove(signature) }}
                              >
                                <Trash2 size={13} />
                              </IconButton>
                            </div>
                          </div>
                          {editing ? (
                            <div className="mt-2 space-y-2">
                              <Field label={t('email.settings.signature_name')}>
                                <Input
                                  value={signature.name}
                                  maxLength={EMAIL_SIGNATURE_NAME_MAX_CHARS}
                                  autoComplete="off"
                                  onChange={(event) => onUpdate(signature.id, { name: event.target.value })}
                                />
                              </Field>
                              <Field label={t('email.settings.signature_text')}>
                                <Textarea
                                  value={signature.text}
                                  maxLength={EMAIL_SIGNATURE_TEXT_MAX_CHARS}
                                  rows={4}
                                  placeholder={t('email.settings.signature_placeholder')}
                                  onChange={(event) => onUpdate(signature.id, { text: event.target.value })}
                                />
                              </Field>
                              <div className="flex justify-end">
                                <Button size="sm" variant="ghost" onClick={() => onEditingChange(null)}>
                                  {t('email.settings.signatures_done')}
                                </Button>
                              </div>
                            </div>
                          ) : (
                            <p className="mt-1 line-clamp-2 whitespace-pre-line break-words text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">
                              {signature.text.trim() || t('email.settings.signatures_no_text')}
                            </p>
                          )}
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : (
              <p className="mt-2 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('email.settings.signatures_empty')}</p>
            )}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
              <span className="text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">
                {t('email.settings.signatures_count', { count: signatures.length, max: EMAIL_SIGNATURES_MAX })}
              </span>
              <Button
                size="sm"
                variant="secondary"
                icon={<Plus size={14} />}
                disabled={signatures.length >= EMAIL_SIGNATURES_MAX}
                onClick={onAdd}
              >
                {t('email.settings.signatures_add')}
              </Button>
            </div>
          </section>


  )
}

export function EmailVacationSection({
  hidden, enabled, onEnabledChange, start, onStartChange, end, onEndChange, subject, onSubjectChange,
  body, onBodyChange,
}: {
  hidden: boolean
  enabled: boolean
  onEnabledChange: (value: boolean) => void
  start: string
  onStartChange: (value: string) => void
  end: string
  onEndChange: (value: string) => void
  subject: string
  onSubjectChange: (value: string) => void
  body: string
  onBodyChange: (value: string) => void
}) {
  return (
          <section hidden={hidden} aria-label={t('email.settings.vacation')} className="mt-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4">
            <SettingRow title={t('email.settings.vacation')} description={t('email.settings.vacation_hint')}>
              <Switch
                checked={enabled}
                onChange={onEnabledChange}
                label={t('email.settings.vacation')}
              />
            </SettingRow>
            <div className="space-y-3 pb-4">
              <div className="grid gap-3 md:grid-cols-2">
                <Field label={t('email.settings.vacation_start')} hint={t('email.settings.vacation_time_hint')}>
                  <Input
                    value={start}
                    maxLength={16}
                    autoComplete="off"
                    placeholder={t('email.settings.vacation_time_placeholder')}
                    onChange={(event) => onStartChange(event.target.value)}
                  />
                </Field>
                <Field label={t('email.settings.vacation_end')} hint={t('email.settings.vacation_time_hint')}>
                  <Input
                    value={end}
                    maxLength={16}
                    autoComplete="off"
                    placeholder={t('email.settings.vacation_time_placeholder')}
                    onChange={(event) => onEndChange(event.target.value)}
                  />
                </Field>
              </div>
              <Field label={t('email.settings.vacation_subject')} hint={t('email.settings.vacation_subject_hint')}>
                <Input
                  value={subject}
                  maxLength={EMAIL_VACATION_SUBJECT_MAX_CHARS}
                  autoComplete="off"
                  placeholder={t('email.settings.vacation_subject_placeholder')}
                  onChange={(event) => onSubjectChange(event.target.value)}
                />
              </Field>
              <Field label={t('email.settings.vacation_body')}>
                <Textarea
                  value={body}
                  maxLength={EMAIL_VACATION_BODY_MAX_CHARS}
                  rows={4}
                  placeholder={t('email.settings.vacation_body_placeholder')}
                  onChange={(event) => onBodyChange(event.target.value)}
                />
              </Field>
            </div>
          </section>


  )
}

export function EmailExportSection({
  hidden, folders, exportScope, onExportScopeChange, exportYear, onExportYearChange, exporting, onExport,
  importFolder, onImportFolderChange, importing, importInput, onImportFile,
}: {
  hidden: boolean
  folders: { id: string; name: string }[]
  exportScope: 'all' | 'year'
  onExportScopeChange: (value: 'all' | 'year') => void
  exportYear: string
  onExportYearChange: (value: string) => void
  exporting: boolean
  onExport: () => void
  importFolder: string
  onImportFolderChange: (value: string) => void
  importing: boolean
  importInput: RefObject<HTMLInputElement | null>
  onImportFile: (file: File | null | undefined) => void
}) {
  return (
          <section hidden={hidden} aria-label={t('email.settings.export_title')} className="mt-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
            <h2 className="m-0 text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('email.settings.export_title')}</h2>
            <p className="mt-1 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">{t('email.settings.export_hint')}</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Segmented
                size="sm"
                value={exportScope}
                onChange={onExportScopeChange}
                label={t('email.settings.export_scope')}
                options={[
                  { value: 'all', label: t('email.settings.export_scope_all') },
                  { value: 'year', label: t('email.settings.export_scope_year') },
                ]}
              />
              {exportScope === 'year' && (
                <Input
                  type="number"
                  min={1970}
                  max={2100}
                  step={1}
                  value={exportYear}
                  aria-label={t('email.settings.export_year')}
                  className="w-24"
                  onChange={(event) => onExportYearChange(event.target.value)}
                />
              )}
              <Button
                size="sm"
                variant="secondary"
                icon={<Download size={14} />}
                loading={exporting}
                onClick={() => { void onExport() }}
              >
                {t('email.settings.export_button')}
              </Button>
            </div>
            <p className="mt-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('email.settings.export_volume_hint')}</p>
            <div className="mt-3 border-t border-[var(--border-subtle)] pt-3">
              <h3 className="m-0 text-[length:var(--text-12-5)] font-semibold text-[var(--text-primary)]">{t('email.settings.import_title')}</h3>
              <p className="mt-1 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">{t('email.settings.import_hint')}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <input
                  ref={importInput}
                  type="file"
                  accept=".eml,message/rfc822"
                  className="hidden"
                  aria-label={t('email.settings.import_button')}
                  onChange={(event) => {
                    const file = event.target.files?.[0]
                    event.target.value = ''
                    void onImportFile(file)
                  }}
                />
                <SelectMenu
                  label={t('email.settings.import_folder')}
                  value={importFolder}
                  width={220}
                  options={folders.map((folder) => ({ value: folder.id, label: folder.name }))}
                  onChange={onImportFolderChange}
                />
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Upload size={14} />}
                  loading={importing}
                  onClick={() => importInput.current?.click()}
                >
                  {t('email.settings.import_button')}
                </Button>
              </div>
            </div>
          </section>


  )
}
