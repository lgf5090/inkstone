import { useCallback, useMemo, useRef, useState } from 'react'
import { DEFAULT_NEW_NOTE_TEMPLATE, LIMITS, NEW_NOTE_TEMPLATE_MAX_LENGTH } from '@shared/constants'
import { NOTES_TRASH_RETENTION_DAYS_MAX, NOTES_TRASH_RETENTION_DAYS_MIN, NOTE_LOCAL_SNAPSHOT_INTERVAL_MINUTES_MAX, NOTE_LOCAL_SNAPSHOT_INTERVAL_MINUTES_MIN, NOTE_LOCAL_SNAPSHOT_RETENTION_DAYS_MAX, NOTE_LOCAL_SNAPSHOT_RETENTION_DAYS_MIN } from '@shared/constants-notes'
import { NEW_NOTE_PLACEHOLDERS } from '@shared/note-template-render'
import { renderNewNoteTemplate } from '@shared/note-template-render'
import { Input, Select, SETTING_CONTROL_WIDTH, SettingRow, Switch, Textarea } from '../../components/form'
import { Button } from '../../components/primitives'
import { confirm } from '../../components/overlay'
import { useSession } from '../../store/session'
import { t, useLocale } from '../../lib/i18n'
import { splitTagInput } from "@/features/templates/gallery-persist"

export function NotesSettings() {
  const notes = useSession((s) => s.settings.notes);
  const update = useSession((s) => s.updateSettings);
  const setTemplate = useCallback((newNoteTemplate: string) => void update({ notes: { newNoteTemplate } }), [update]);
  const restoreDefault = useCallback(() => {
    void (async () => {
      const ok = await confirm({
        title: t('settings.restore_default_template'),
        description: t('settings.restore_default_template_confirm'),
        confirmLabel: t('settings.restore_default_template'),
      })
      if (ok) await update({ notes: { newNoteTemplate: DEFAULT_NEW_NOTE_TEMPLATE } })
    })()
  }, [update]);
  const setSyncTitleToFrontMatter = useCallback((syncTitleToFrontMatter: boolean) => void update({ notes: { syncTitleToFrontMatter } }), [update]);
  const setSyncFrontMatterTitle = useCallback((syncFrontMatterTitle: boolean) => void update({ notes: { syncFrontMatterTitle } }), [update]);
  const setLockTimeout = useCallback((lockTimeoutMinutes: number) => void update({ notes: { lockTimeoutMinutes } }), [update]);
  const setVersionRetention = useCallback((versionRetentionCount: number) => void update({ notes: { versionRetentionCount } }), [update]);
  const setTrashRetention = useCallback((trashRetentionDays: number) => void update({ notes: { trashRetentionDays } }), [update]);
  const setSnapshotInterval = useCallback((snapshotIntervalMinutes: number) => void update({ notes: { snapshotIntervalMinutes } }), [update]);
  const setSnapshotRetention = useCallback((snapshotRetentionDays: number) => void update({ notes: { snapshotRetentionDays } }), [update]);
  const isDefault = notes.newNoteTemplate === DEFAULT_NEW_NOTE_TEMPLATE;
  const retentionOptions = [...new Set([notes.versionRetentionCount, 10, 25, LIMITS.versionsPerNote, 100, LIMITS.versionsPerNoteMax])]
    .sort((left, right) => left - right);
  const trashRetentionOptions = [...new Set([notes.trashRetentionDays, 7, 14, 30, 60, 90, 180, 365, 0])]
    .filter((days) => days === 0 || (days >= NOTES_TRASH_RETENTION_DAYS_MIN && days <= NOTES_TRASH_RETENTION_DAYS_MAX))
    .sort((left, right) => (left === 0 ? 1 : right === 0 ? -1 : left - right));
  const snapshotIntervalOptions = [...new Set([notes.snapshotIntervalMinutes, 1, 5, 15, 30, 60, 120])]
    .filter((minutes) => minutes >= NOTE_LOCAL_SNAPSHOT_INTERVAL_MINUTES_MIN && minutes <= NOTE_LOCAL_SNAPSHOT_INTERVAL_MINUTES_MAX)
    .sort((left, right) => left - right);
  const snapshotRetentionOptions = [...new Set([notes.snapshotRetentionDays, 1, 3, 7, 14, 30, 60, 90])]
    .filter((days) => days >= NOTE_LOCAL_SNAPSHOT_RETENTION_DAYS_MIN && days <= NOTE_LOCAL_SNAPSHOT_RETENTION_DAYS_MAX)
    .sort((left, right) => left - right);
  const templateRef = useRef<HTMLTextAreaElement>(null);
  const insertPlaceholder = useCallback((placeholder: string) => {
    const field = templateRef.current;
    const token = `{{${placeholder}}}`;
    const value = notes.newNoteTemplate;
    const at = field ? field.selectionStart : value.length;
    const end = field ? field.selectionEnd : value.length;
    const room = NEW_NOTE_TEMPLATE_MAX_LENGTH - value.length + (end - at);
    if (room <= 0) return;
    const text = token.slice(0, room);
    setTemplate(value.slice(0, at) + text + value.slice(end));
    requestAnimationFrame(() => {
      if (!field) return;
      field.focus();
      field.setSelectionRange(at + text.length, at + text.length);
    });
  }, [notes.newNoteTemplate, setTemplate]);
  return (<div className="space-y-6">
    <section>
      <SettingRow title={t("settings.new_note_template")} description={t("settings.new_note_template_description")}>
        <div className="flex w-[340px] max-w-full flex-col items-end gap-2">
          <Textarea
            ref={templateRef}
            aria-label={t("settings.new_note_template")}
            value={notes.newNoteTemplate}
            onChange={(event) => setTemplate(event.target.value)}
            maxLength={NEW_NOTE_TEMPLATE_MAX_LENGTH}
            rows={10}
            spellCheck={false}
            className="w-full font-mono text-[length:var(--text-12-5)]"/>
          <div className="flex w-full flex-wrap justify-end gap-1">
            {NEW_NOTE_PLACEHOLDERS.map((placeholder) => (<button
              key={placeholder}
              type="button"
              onClick={() => insertPlaceholder(placeholder)}
              className="rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] px-1.5 py-px font-mono text-[length:var(--text-10-5)] text-[var(--text-tertiary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]">
              {`{{${placeholder}}}`}
            </button>))}
          </div>
          <p className="w-full text-right text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{t("templates.placeholders_hint")}</p>
          <div className="flex w-full items-center justify-between gap-2">
            <span className="text-[length:var(--text-10-5)] tabular text-[var(--text-quaternary)]">
              {t("settings.new_note_template_characters", {
                value0: notes.newNoteTemplate.length,
                value1: NEW_NOTE_TEMPLATE_MAX_LENGTH,
              })}
            </span>
            <Button size="sm" variant="ghost" onClick={restoreDefault} disabled={isDefault}>
              {t("settings.restore_default_template")}
            </Button>
          </div>
        </div>
      </SettingRow>
      <p className="pt-3 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-quaternary)]">
        {t("settings.new_note_template_hint")}
      </p>
      <TemplatePreview template={notes.newNoteTemplate}/>
    </section>

    <section>
      <h3 data-setting-title={t("settings.title_sync")} className="mb-1 text-[length:var(--text-11)] font-semibold tracking-[0.06em] text-[var(--text-quaternary)]">
        {t("settings.title_sync")}
      </h3>
      <SettingRow title={t("settings.sync_title_to_frontmatter")} description={t("settings.sync_title_to_frontmatter_desc")}>
        <Switch checked={notes.syncTitleToFrontMatter} onChange={setSyncTitleToFrontMatter} label={t("settings.sync_title_to_frontmatter")}/>
      </SettingRow>
      <SettingRow title={t("settings.sync_frontmatter_title")} description={t("settings.sync_frontmatter_title_desc")}>
        <Switch checked={notes.syncFrontMatterTitle} onChange={setSyncFrontMatterTitle} label={t("settings.sync_frontmatter_title")}/>
      </SettingRow>
    </section>

    <section>
      <h3 data-setting-title={t("settings.version_history")} className="mb-1 text-[length:var(--text-11)] font-semibold tracking-[0.06em] text-[var(--text-quaternary)]">
        {t("settings.version_history")}
      </h3>
      <SettingRow title={t("settings.version_retention")} description={t("settings.version_retention_desc")}>
        <Select
          aria-label={t("settings.version_retention")}
          value={notes.versionRetentionCount}
          onChange={(event) => setVersionRetention(Number(event.target.value))}
          className={SETTING_CONTROL_WIDTH.sm}>
          {retentionOptions.map((count) => (
            <option key={count} value={count}>{t("settings.version_retention_value0", { value0: count })}</option>
          ))}
        </Select>
      </SettingRow>
      <SettingRow title={t("settings.trash_retention")} description={t("settings.trash_retention_desc")}>
        <Select
          aria-label={t("settings.trash_retention")}
          value={notes.trashRetentionDays}
          onChange={(event) => setTrashRetention(Number(event.target.value))}
          className="w-[168px]">
          {trashRetentionOptions.map((days) => (
            <option key={days} value={days}>
              {days === 0 ? t("settings.trash_retention_never") : t("settings.trash_retention_days_value0", { value0: days })}
            </option>
          ))}
        </Select>
      </SettingRow>
      <SettingRow title={t("settings.local_snapshot_interval")} description={t("settings.local_snapshot_interval_desc")}>
        <Select
          aria-label={t("settings.local_snapshot_interval")}
          value={notes.snapshotIntervalMinutes}
          onChange={(event) => setSnapshotInterval(Number(event.target.value))}
          className="w-[168px]">
          {snapshotIntervalOptions.map((minutes) => (
            <option key={minutes} value={minutes}>{t("settings.local_snapshot_minutes_value0", { value0: minutes })}</option>
          ))}
        </Select>
      </SettingRow>
      <SettingRow title={t("settings.local_snapshot_retention")} description={t("settings.local_snapshot_retention_desc")}>
        <Select
          aria-label={t("settings.local_snapshot_retention")}
          value={notes.snapshotRetentionDays}
          onChange={(event) => setSnapshotRetention(Number(event.target.value))}
          className="w-[168px]">
          {snapshotRetentionOptions.map((days) => (
            <option key={days} value={days}>{t("settings.local_snapshot_days_value0", { value0: days })}</option>
          ))}
        </Select>
      </SettingRow>
    </section>

    <section>
      <h3 data-setting-title={t("notelock.settings_title")} className="mb-1 text-[length:var(--text-11)] font-semibold tracking-[0.06em] text-[var(--text-quaternary)]">
        {t("notelock.settings_title")}
      </h3>
      <SettingRow title={t("notelock.settings_title")} description={t("notelock.settings_desc")}>
        <Select
          aria-label={t("notelock.settings_title")}
          value={notes.lockTimeoutMinutes}
          onChange={(event) => setLockTimeout(Number(event.target.value))}
          className="w-[132px]">
          {[1, 5, 15, 30, 60, 120].map((minutes) => (
            <option key={minutes} value={minutes}>{t("notelock.minutes_value0", { value0: minutes })}</option>
          ))}
        </Select>
      </SettingRow>
      <p className="pt-2 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-quaternary)]">
        {t("notelock.real_e2e_hint")}
      </p>
    </section>
  </div>);
}

function TemplatePreview({ template }: { template: string }) {
  const locale = useLocale();
  const [demoTitle, setDemoTitle] = useState('');
  const [demoFolder, setDemoFolder] = useState('');
  const [demoTag, setDemoTag] = useState('');
  const preview = useMemo(() => {
    const tags = splitTagInput(demoTag);
    return renderNewNoteTemplate(
      template,
      {
        title: demoTitle.trim() || t('common.new_note'),
        folder: demoFolder.trim(),
        tags: tags.join(', '),
      },
      tags,
    );
  }, [template, demoTitle, demoFolder, demoTag, locale]);
  const hasContextualPlaceholders = template.includes('{{folder}}') || template.includes('{{tags}}');
  return (
    <div className="mt-4">
      <h3 data-setting-title={t("settings.new_note_template_preview")} className="mb-1.5 text-[length:var(--text-11)] font-semibold tracking-[0.06em] text-[var(--text-quaternary)]">
        {t("settings.new_note_template_preview")}
      </h3>
      <div className="mb-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
        <Input aria-label={t("settings.template_preview_title")} placeholder={t("settings.template_preview_title")} value={demoTitle} onChange={(event) => setDemoTitle(event.target.value)}/>
        <Input aria-label={t("settings.template_preview_folder")} placeholder={t("settings.template_preview_folder")} value={demoFolder} onChange={(event) => setDemoFolder(event.target.value)}/>
        <Input aria-label={t("settings.template_preview_tag")} placeholder={t("settings.template_preview_tag")} value={demoTag} onChange={(event) => setDemoTag(event.target.value)}/>
      </div>
      <pre className="max-h-[208px] overflow-auto whitespace-pre rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-3 font-mono text-[length:var(--text-12)] leading-relaxed text-[var(--text-secondary)]">{preview.cursor === null ? preview.content : (<>
        {preview.content.slice(0, preview.cursor)}
        <span aria-hidden="true" className="mx-px inline-block h-3.5 w-0.5 animate-pulse rounded-full bg-[var(--accent)] align-middle"/>
        {preview.content.slice(preview.cursor)}
      </>)}</pre>
      {hasContextualPlaceholders && (<p className="mt-1.5 text-[length:var(--text-11)] leading-relaxed text-[var(--text-quaternary)]">
        {t("settings.template_preview_context")}
      </p>)}
    </div>
  );
}
