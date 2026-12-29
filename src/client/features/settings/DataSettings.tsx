import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { MarkdownBackupManifest } from '@shared/backup-format';
import { AlertCircle, Download, FileJson, FileUp, FolderOpen, Link2, RefreshCw, Sparkles, Trash2 } from 'lucide-react';
import { dataService } from './data-service';
import { formatBytes, formatNumber } from '../../lib/time';
import { Button } from '../../components/primitives';
import { SettingsLoading as LoadingBlock } from './SettingsLoading';
import { Checkbox, Input, SettingRow } from '../../components/form';
import { confirm } from '../../components/overlay';
import { useUi } from '../../store/ui';
import { useNotes } from '../../store/notes';
import { useNoteTemplates } from '../../store/note-templates';
import { useSession } from '../../store/session';
import { t } from "../../lib/i18n";
import { restoreMarkdownBackupFolder } from '../../lib/backup-import';
import { BACKUP_SHARD_INDEX_NAME, restoreShardedBackupFiles, saveBackupShardsToDirectory } from '../../lib/backup-shards';
import { useSettingsResource } from './resource';
import { statsResource } from './resources';
import { htmlToMarkdown } from "@/features/rss/markdown";
import { prepareNoteImport } from './note-importers';
export function DataSettings() {
    const clipInputId = useId();
    const [clipUrlValue, setClipUrlValue] = useState('');
    const [stats] = useSettingsResource(statsResource);
    const [statsError, setStatsError] = useState<string | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [restoreMusicSettings, setRestoreMusicSettings] = useState(true);
    const fileRef = useRef<HTMLInputElement>(null);
    const backupFolderRef = useRef<HTMLInputElement>(null);
    const busyRef = useRef<string | null>(null);
    const statsEpoch = useRef(0);
    const mountedRef = useRef(true);
    const toast = useUi((s) => s.toast);
    const emptyTrash = useNotes((s) => s.emptyTrash);
    const pull = useNotes((s) => s.pull);
    const loadStats = useCallback(async (force = true) => {
        if (!mountedRef.current)
            return;
        const epoch = ++statsEpoch.current;
        setStatsError(null);
        try {
            await statsResource.load(force);
            if (mountedRef.current && epoch === statsEpoch.current) {
                setStatsError(null);
            }
        }
        catch (error) {
            if (mountedRef.current && epoch === statsEpoch.current) {
                setStatsError(error instanceof Error ? error.message : t("settings.could_not_load_data_overview"));
            }
        }
    }, []);
    const run = async (key: string, task: () => Promise<void>) => {
        if (busyRef.current)
            return;
        busyRef.current = key;
        setBusy(key);
        try {
            await task();
        }
        finally {
            if (busyRef.current === key) {
                busyRef.current = null;
                setBusy(null);
            }
        }
    };
    const exportData = async (format: 'zip' | 'json') => {
        await run(`export-${format}`, async () => {
            try {
                await dataService.saveTransfer(format);
            }
            catch (error) {
                toast({
                    title: t("common.export_failed"),
                    description: error instanceof Error ? error.message : String(error),
                    tone: 'danger',
                });
            }
        });
    };
    const exportSharded = async () => {
        await run('export-shards', async () => {
            try {
                const picker = (window as Window & {
                    showDirectoryPicker?: (options: { mode: 'readwrite' }) => Promise<FileSystemDirectoryHandle>
                }).showDirectoryPicker;
                if (!picker) throw new Error(t('settings.sharded_backup_requires_directory_picker'));
                const index = await saveBackupShardsToDirectory(
                    (afterId, snapshot) => dataService.shardTransfer(afterId, snapshot),
                    () => picker.call(window, { mode: 'readwrite' }),
                );
                toast({ title: t('settings.sharded_backup_success', { value0: index.shards.length }), tone: 'success' });
            }
            catch (error) {
                if ((error as Error)?.name === 'AbortError') return;
                toast({ title: t('common.export_failed'), description: error instanceof Error ? error.message : String(error), tone: 'danger' });
            }
        });
    };
    const clipPage = async () => {
        const requested = clipUrlValue.trim();
        await run('clip-url', async () => {
            let noteTitle = '';
            try {
                if (!requested) throw new Error(t("settings.url_clip_required"));
                const clipped = await dataService.clipUrl(requested);
                const content = htmlToMarkdown(clipped.html, href => {
                    try {
                        const resolved = new URL(href, clipped.url);
                        return ['http:', 'https:', 'mailto:'].includes(resolved.protocol) ? resolved.href : href;
                    }
                    catch {
                        return href;
                    }
                });
                if (!content.trim()) throw new Error(t("settings.url_clip_empty"));
                const note = await dataService.createNote({ title: clipped.title, content });
                noteTitle = note.title;
                setClipUrlValue('');
            }
            catch (error) {
                toast({
                    title: t("settings.url_clip_failed"),
                    description: error instanceof Error ? error.message : String(error),
                    tone: 'danger',
                });
                return;
            }
            try {
                await pull({ force: true });
                toast({ title: t("settings.url_clip_success"), description: noteTitle, tone: 'success' });
            }
            catch {
                toast({
                    title: t("settings.url_clip_success"),
                    description: t("settings.operation_completed_but_refresh_failed"),
                    tone: 'warning',
                });
            }
        });
    };
    const reportImport = async (result: Awaited<ReturnType<typeof dataService.importTransfer>>) => {
        const refreshed = await pull({ force: true }).then(() => true, () => false);
        const owner = useSession.getState().user?.id ?? '';
        // An import rewrites the template library too, and that reload is reported exactly like the note
        // refresh beside it: the toast already owns a sentence for "the action happened, the screen may not
        // show it", and swallowing here would leave the reader told the import is done while the templates
        // it just wrote are not on screen.
        const templatesRefreshed = await useNoteTemplates.getState().reloadFromAccount(owner).then(() => true, () => false);
        void loadStats();
        const summary = t("settings.created_value0_updated_value1_skipped_value2_restored_value3_attachments", { value0: result.createdNotes, value1: result.updatedNotes, value2: result.skippedNotes, value3: result.createdAttachments, value4: result.skippedAttachments });
        const details = [summary];
        if (result.subscriptionItems !== undefined) {
            details.push(t("settings.subscriptions_restore_summary", {
                items: result.subscriptionItems,
                payments: result.subscriptionPayments ?? 0,
                rules: result.subscriptionRules ?? 0,
                labels: result.subscriptionLabels ?? 0,
            }));
        }
        if (result.musicTracks !== undefined || result.musicPlaylists !== undefined) {
            details.push(t("settings.music_backup_restore_summary", {
                tracks: result.musicTracks ?? 0,
                playlists: result.musicPlaylists ?? 0,
            }));
        }
        if (result.warnings.length)
            details.push(result.warnings[0]);
        if (!refreshed || !templatesRefreshed)
            details.push(t("settings.operation_completed_but_refresh_failed"));
        toast({
            title: t("settings.import_completed"),
            description: details.join('\uFF1B'),
            tone: result.warnings.length || !refreshed || !templatesRefreshed ? 'warning' : 'success',
            duration: 7000,
        });
        if (result.warnings.length)
            console.warn(t("settings.inkstone_import_reminder"), result.warnings);
    };
    useEffect(() => {
        mountedRef.current = true;
        void loadStats(false);
        return () => {
            mountedRef.current = false;
            statsEpoch.current++;
            busyRef.current = null;
        };
    }, [loadStats]);
    return (<div className="space-y-6">
      <section>
        <h3 data-setting-title={t("settings.overview")} className="mb-2 text-[length:var(--text-11)] font-semibold tracking-[0.06em] text-[var(--text-quaternary)]">{t("settings.overview")}</h3>
        {stats === null ? (statsError ? (<div role="alert" className="flex items-start gap-2 rounded-[var(--r-md)] border border-[color-mix(in_oklab,var(--danger)_25%,var(--border-subtle))] bg-[var(--bg-base)] px-3 py-3">
            <AlertCircle size={14} className="mt-0.5 shrink-0 text-[var(--danger)]"/>
            <div className="min-w-0 flex-1">
              <div className="text-[length:var(--text-12-5)] font-medium text-[var(--text-primary)]">{t("settings.could_not_load_data_overview")}</div>
              <p className="mt-0.5 break-words text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{statsError}</p>
            </div>
            <Button size="sm" variant="secondary" onClick={() => void loadStats()}>{t("common.retry")}</Button>
          </div>) : (<LoadingBlock label={t("common.loading")}/>)) : (<>
          {statsError && (<div role="alert" className="mb-2 flex items-start gap-2 rounded-[var(--r-md)] border border-[color-mix(in_oklab,var(--danger)_25%,var(--border-subtle))] bg-[var(--bg-base)] px-3 py-2 text-[length:var(--text-11-5)] text-[var(--danger)]">
              <AlertCircle size={13} className="mt-0.5 shrink-0"/>
              <span className="min-w-0 flex-1 break-words">{statsError}</span>
              <button type="button" className="shrink-0 font-medium underline underline-offset-2" onClick={() => void loadStats()}>{t("common.retry")}</button>
            </div>)}
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          {[
            { label: t("common.note"), value: stats.notes ?? 0 },
            { label: t("navigation.folder"), value: stats.folders ?? 0 },
            { label: t("navigation.tag"), value: stats.tags ?? 0 },
            { label: t("common.wiki_links"), value: stats.links ?? 0 },
            { label: t("settings.total_words"), value: stats.words ?? 0 },
            { label: t("settings.version_history"), value: stats.versions ?? 0 },
            { label: t("settings.attachments"), value: stats.attachments ?? 0 },
            { label: t("navigation.trash"), value: stats.trashed ?? 0 },
        ].map((item) => (<div key={item.label} className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2.5">
              <div className="text-[length:var(--text-17)] font-semibold tabular tracking-[-0.02em] text-[var(--text-primary)]">
                {formatNumber(item.value)}
              </div>
              <div className="mt-0.5 text-[length:var(--text-11)] text-[var(--text-quaternary)]">{item.label}</div>
            </div>))}
          </div>
          {stats.attachmentBytes ? (<p className="mt-2 text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{t("settings.attachment_storage")}{formatBytes(stats.attachmentBytes)}
            </p>) : null}
        </>)}
      </section>

      <section>
        <h3 data-setting-title={t("settings.url_clip")} className="mb-1 text-[length:var(--text-11)] font-semibold tracking-[0.06em] text-[var(--text-quaternary)]">{t("settings.url_clip")}</h3>
        <SettingRow title={t("settings.url_clip")} description={t("settings.url_clip_description")} controlId={clipInputId}>
          <form className="flex flex-wrap items-center gap-2" onSubmit={event => {
            event.preventDefault();
            void clipPage();
          }}>
            <Input
              id={clipInputId}
              type="url"
              inputMode="url"
              autoCapitalize="none"
              spellCheck={false}
              required
              maxLength={2048}
              value={clipUrlValue}
              disabled={busy !== null}
              placeholder={t("settings.url_clip_placeholder")}
              onChange={event => setClipUrlValue(event.target.value)}
              className="w-64 md:w-80"
            />
            <Button type="submit" size="sm" icon={<Link2 size={13}/>} loading={busy === 'clip-url'} disabled={busy !== null}>{t("settings.url_clip_button")}</Button>
          </form>
        </SettingRow>
      </section>

      <section>
        <h3 className="mb-1 text-[length:var(--text-11)] font-semibold tracking-[0.06em] text-[var(--text-quaternary)]">{t("settings.export")}</h3>

        <SettingRow title={t("settings.export_to_zip")} description={t("settings.includes_every_note_folder_tag_and_attachment_for_a_complete_restore_plu")}>
          <Button size="sm" icon={<Download size={13}/>} loading={busy === 'export-zip'} disabled={busy !== null} onClick={() => void exportData('zip')}>{t("settings.download_zip")}</Button>
        </SettingRow>

        <SettingRow title={t("settings.download_sharded_backup")} description={t("settings.sharded_backup_description")}>
          <Button size="sm" variant="secondary" icon={<Download size={13}/>} loading={busy === 'export-shards'} disabled={busy !== null} onClick={() => void exportSharded()}>{t("settings.download_sharded_backup")}</Button>
        </SettingRow>

        <SettingRow title={t("settings.export_to_json")} description={t("settings.structured_note_data_without_attachment_binaries_download_zip_for_a_comp")}>
          <Button size="sm" variant="ghost" icon={<FileJson size={13}/>} loading={busy === 'export-json'} disabled={busy !== null} onClick={() => void exportData('json')}>{t("settings.download_json")}</Button>
        </SettingRow>
      </section>

      <section>
        <h3 className="mb-1 text-[length:var(--text-11)] font-semibold tracking-[0.06em] text-[var(--text-quaternary)]">{t("settings.import")}</h3>

        <SettingRow title={t("settings.restore_backup_folder")} description={t("settings.restore_backup_folder_description")}>
          <Button size="sm" icon={<FolderOpen size={13}/>} loading={busy === 'restore-backup'} disabled={busy !== null} onClick={() => backupFolderRef.current?.click()}>{t("settings.select_backup_folder")}</Button>
        </SettingRow>

        <input ref={backupFolderRef} type="file" hidden multiple {...({ webkitdirectory: '', directory: '' } as Record<string, string>)} onChange={async (event) => {
            const files = [...(event.target.files ?? [])];
            event.target.value = '';
            if (!files.length)
                return;
            await run('restore-backup', async () => {
                try {
                    const send = (batch: File[], manifest: MarkdownBackupManifest, paths: string[], options?: { dryRun?: boolean; restoreMusicSettings?: boolean }) => dataService.importTransfer(batch, 'newer', { manifest, paths }, { restoreMusicSettings, ...options });
                    const sharded = files.some((file) => file.name === BACKUP_SHARD_INDEX_NAME);
                    if (!sharded) {
                        const preflight = await restoreMarkdownBackupFolder(files, send, { dryRun: true, restoreMusicSettings });
                        const preview = preflight.musicPreview;
                        if (preview) {
                            const approved = await confirm({
                                title: t('settings.music_backup_preview_title'),
                                description: t('settings.music_backup_preview_body', {
                                    tracksNew: preview.tracksNew,
                                    tracksExisting: preview.tracksExisting,
                                    playlists: preview.playlists,
                                    missingObjects: preview.missingObjects,
                                    settings: t(preview.settingsWillChange ? 'settings.music_backup_preview_settings_yes' : 'settings.music_backup_preview_settings_no'),
                                }),
                                confirmLabel: t('common.continue'),
                            });
                            if (!approved) return;
                        }
                    }
                    const result = sharded
                        ? await restoreShardedBackupFiles(files, send)
                        : await restoreMarkdownBackupFolder(files, send, { restoreMusicSettings });
                    await reportImport(result);
                }
                catch (err) {
                    toast({ title: t("settings.import_failed"), description: err instanceof Error ? err.message : String(err), tone: 'danger' });
                }
            });
        }}/>

        <SettingRow title={t("settings.music_backup_restore_settings")} description={t("settings.restore_backup_folder_description")}>
          <Checkbox checked={restoreMusicSettings} onChange={setRestoreMusicSettings} label={t("settings.music_backup_restore_settings")} />
        </SettingRow>

        <SettingRow title={t("settings.import_file")} description={t("settings.supports_md_txt_zip_and_inkstone_json_exports_for_matching_ids_the_newer")}>
          <Button size="sm" icon={<FileUp size={13}/>} loading={busy === 'import'} disabled={busy !== null} onClick={() => fileRef.current?.click()}>{t("settings.select_file")}</Button>
        </SettingRow>

        <input ref={fileRef} type="file" hidden multiple accept=".md,.markdown,.txt,.json,.zip,.html,.htm,.enex,.jex" onChange={async (event) => {
            const files = [...(event.target.files ?? [])];
            event.target.value = '';
            if (!files.length)
                return;
            await run('import', async () => {
                try {
                    const prepared = await prepareNoteImport(files);
                    const result = await dataService.importTransfer(prepared.files);
                    result.warnings.unshift(...prepared.warnings.map((warning) => t(warning)));
                    await reportImport(result);
                }
                catch (err) {
                    toast({ title: t("settings.import_failed"), description: err instanceof Error ? err.message : String(err), tone: 'danger' });
                }
            });
        }}/>
      </section>

      <section>
        <h3 data-setting-title={t("settings.maintenance")} className="mb-1 text-[length:var(--text-11)] font-semibold tracking-[0.06em] text-[var(--text-quaternary)]">{t("settings.maintenance")}</h3>

        <SettingRow title={t("settings.rebuild_search_index")} description={t("settings.try_this_when_your_search_results_don_t_look_right")}>
          <Button size="sm" variant="secondary" icon={<RefreshCw size={13}/>} loading={busy === 'reindex'} disabled={busy !== null} onClick={() => run('reindex', async () => {
            try {
                const res = await dataService.reindexSearch();
                toast({ title: t("settings.mcp_ai_search_reindexed", { count: res.queued }), tone: 'success' });
            }
            catch (err) {
                toast({ title: t("settings.rebuild_failed"), description: err instanceof Error ? err.message : String(err), tone: 'danger' });
            }
        })}>{t("settings.rebuild_index")}</Button>
        </SettingRow>

        <SettingRow title={t("settings.rebuild_summaries")} description={t("settings.rebuild_summaries_desc")}>
          <Button size="sm" variant="secondary" icon={<RefreshCw size={13}/>} loading={busy === 'summaries'} disabled={busy !== null} onClick={() => run('summaries', async () => {
            try {
                let total = 0;
                let cursor: string | null = null;
                let pages = 0;
                for (;;) {
                    const res = await dataService.rebuildDerived(cursor);
                    total += res.updated;
                    cursor = res.nextCursor;
                    if (!cursor || ++pages >= 400)
                        break;
                }
                void loadStats();
                toast({
                    title: t(cursor ? "settings.rebuild_summaries_partial" : "settings.rebuild_summaries_done", { count: total }),
                    tone: 'success',
                });
            }
            catch (err) {
                toast({ title: t("settings.rebuild_failed"), description: err instanceof Error ? err.message : String(err), tone: 'danger' });
            }
        })}>{t("settings.rebuild_summaries")}</Button>
        </SettingRow>

        <SettingRow title={t("settings.clean_unreferenced_attachments")} description={t("settings.delete_pictures_and_files_that_no_longer_appear_in_any_notes")}>
          <Button size="sm" variant="secondary" icon={<Sparkles size={13}/>} loading={busy === 'prune'} disabled={busy !== null} onClick={() => run('prune', async () => {
            const ok = await confirm({
                title: t("settings.clean_unreferenced_attachments_a17dbd"),
                description: t("settings.only_files_that_do_not_appear_in_the_body_of_any_note_will_be_deleted_an"),
                confirmLabel: t("settings.clean_up"),
                tone: 'danger',
            });
            if (!ok)
                return;
            try {
                const res = await dataService.pruneFiles();
                void loadStats();
                toast({
                    title: res.removed ? t("settings.cleaned_value0_attachments", { value0: res.removed }) : t("settings.there_are_no_attachments_to_clean"),
                    description: res.removed ? t("settings.freed_value0", { value0: formatBytes(res.freedBytes) }) : undefined,
                    tone: 'success',
                });
            }
            catch (err) {
                toast({ title: t("settings.cleanup_failed"), description: err instanceof Error ? err.message : String(err), tone: 'danger' });
            }
        })}>{t("settings.clean_up")}</Button>
        </SettingRow>

        <SettingRow title={t("settings.empty_trash")} description={t("settings.permanently_delete_every_note_in_trash")}>
          <Button size="sm" variant="ghost" icon={<Trash2 size={13}/>} className="text-[var(--danger)]" loading={busy === 'trash'} disabled={busy !== null} onClick={() => run('trash', async () => {
            const ok = await confirm({
                title: t("common.empty_trash"),
                description: t("settings.cannot_be_undone"),
                confirmLabel: t("common.clear"),
                tone: 'danger',
            });
            if (!ok)
                return;
            try {
                const purged = await emptyTrash();
                if (purged === null)
                    return;
                void loadStats();
                toast({
                    title: t("common.permanently_deleted_value0_notes", { value0: purged }),
                    tone: 'success',
                });
            }
            catch (err) {
                toast({
                    title: t("common.delete_failed"),
                    description: err instanceof Error ? err.message : String(err),
                    tone: 'danger',
                });
            }
        })}>{t("common.clear")}</Button>
        </SettingRow>
      </section>
    </div>);
}
