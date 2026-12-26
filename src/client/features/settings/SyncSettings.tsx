import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, CloudOff, RefreshCw } from 'lucide-react';
import { useRelativeTime } from '../../lib/hooks';
import { Button } from '../../components/primitives';
import { SETTING_CONTROL_WIDTH, Select, SettingRow, Slider, Switch } from '../../components/form';
import { clearOfflineAttachments, loadOfflineAttachmentIndex, offlineAttachmentStats, OFFLINE_ATTACHMENT_QUOTA_MAX_MB, OFFLINE_ATTACHMENT_QUOTA_MIN_MB, useOfflineAttachments } from '../../lib/offline-attachments';
import { confirm } from '../../components/overlay';
import { useSession } from '../../store/session';
import { useNotes } from '../../store/notes';
import { useUi } from '../../store/ui';
import { t } from "../../lib/i18n";
export function SyncSettings() {
    const sync = useSession((s) => s.settings.sync);
    const site = useSession((s) => s.site);
    const update = useSession((s) => s.updateSettings);
    const online = useNotes((s) => s.online);
    const lastSavedAt = useNotes((s) => s.lastSavedAt);
    const pending = useNotes((s) => s.pendingCount);
    const pull = useNotes((s) => s.pull);
    const replayPending = useNotes((s) => s.replayPending);
    const toast = useUi((s) => s.toast);
    const syncingRef = useRef(false);
    const mountedRef = useRef(true);
    const [syncing, setSyncing] = useState(false);
    const notesSettings = useSession((s) => s.settings.notes);
    const offlineAttachmentIndex = useOfflineAttachments((s) => s.index);
    const offlineStats = offlineAttachmentStats(offlineAttachmentIndex);
    const realtimeAvailable = site?.realtimeEnabled ?? false;
    const savedAgo = useRelativeTime(lastSavedAt, online);
    useEffect(() => {
        void loadOfflineAttachmentIndex();
    }, []);
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            syncingRef.current = false;
        };
    }, []);
    const syncNow = async () => {
        if (syncingRef.current)
            return;
        syncingRef.current = true;
        setSyncing(true);
        try {
            let failure: unknown = null;
            try {
                await pull({ force: true });
            }
            catch (error) {
                failure = error;
            }
            try {
                await replayPending();
            }
            catch (error) {
                failure ??= error;
            }
            if (!useNotes.getState().online) {
                toast({ title: t("settings.offline"), tone: 'warning' });
                return;
            }
            if (failure)
                throw failure;
            toast({ title: t("settings.reloaded_all_data"), tone: 'success' });
        }
        catch (error) {
            toast({
                title: t("common.action_failed"),
                description: error instanceof Error ? error.message : String(error),
                tone: 'danger',
            });
        }
        finally {
            syncingRef.current = false;
            if (mountedRef.current)
                setSyncing(false);
        }
    };
    return (<div className="space-y-6">
      <section className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-4">
        <div className="flex items-center gap-2.5">
          <span className={online
            ? 'text-[var(--success)]'
            : 'text-[var(--warning)]'}>
            {online ? <CheckCircle2 size={16}/> : <CloudOff size={16}/>}
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">
              {online ? t("settings.connected") : t("settings.offline")}
            </div>
            <div className="mt-0.5 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
              {online
            ? lastSavedAt
                ? t("settings.last_saved_value0", { value0: savedAgo }) : t("settings.no_saves_yet")
            : pending
                ? t("settings.value0_changes_will_upload_automatically_after_reconnecting", { value0: pending }) : t("settings.changes_are_saved_locally_and_sync_automatically_after_reconnecting")}
            </div>
          </div>
          <Button size="sm" variant="secondary" icon={<RefreshCw size={12}/>} loading={syncing} disabled={syncing} onClick={() => void syncNow()}>{t("settings.sync_now")}</Button>
        </div>

      </section>

      <section>
        {realtimeAvailable && (<SettingRow title={t("settings.realtime_sync")} description={t("settings.receive_changes_from_other_devices_quickly")}>
          <Switch checked={sync.realtime} onChange={(realtime) => void update({ sync: { realtime } })} label={t("settings.realtime_sync")}/>
        </SettingRow>)}

        <SettingRow title={t("settings.polling_interval")}>
          <Slider label={t("settings.polling_interval")} className={SETTING_CONTROL_WIDTH.lg} value={Math.round(sync.pollIntervalMs / 1000)} min={5} max={120} step={5} onChange={(seconds) => void update({ sync: { pollIntervalMs: seconds * 1000 } })} suffix={t("settings.sec")}/>
        </SettingRow>
      </section>

      <section className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-4">
        <div className="mb-2 text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">{t('settings.offline_cache_title')}</div>
        <div className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
          {t('settings.offline_cache_stats', { value0: String((notesSettings.offlineNoteIds ?? []).length), value1: String(offlineStats.count), value2: formatCacheBytes(offlineStats.totalBytes) })}
        </div>
        <SettingRow title={t('settings.offline_attachment_quota')} description={t('settings.offline_attachment_quota_desc')}>
          <Select aria-label={t('settings.offline_attachment_quota')} value={String(notesSettings.offlineAttachmentQuotaMb ?? 200)} onChange={(event) => void update({ notes: { offlineAttachmentQuotaMb: Number(event.target.value) } })} className="h-8 w-32">
            {[...new Set([50, 100, 200, 500, 1024, OFFLINE_ATTACHMENT_QUOTA_MIN_MB, OFFLINE_ATTACHMENT_QUOTA_MAX_MB, notesSettings.offlineAttachmentQuotaMb ?? 200])].sort((a, b) => a - b).map((mb) => <option key={mb} value={mb}>{t('settings.offline_attachment_quota_value', { value0: String(mb) })}</option>)}
          </Select>
        </SettingRow>
        <Button size="sm" variant="secondary" onClick={() => { void (async () => { const ok = await confirm({ title: t('settings.offline_cache_clear_confirm'), confirmLabel: t('settings.offline_cache_clear'), tone: 'danger' }); if (!ok) return; await clearOfflineAttachments(); toast({ title: t('settings.offline_cache_cleared'), tone: 'success' }); })() }}>{t('settings.offline_cache_clear')}</Button>
      </section>
    </div>);
}

function formatCacheBytes(bytes: number): string {
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${bytes} B`;
}
