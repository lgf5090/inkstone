import { useEffect, useMemo, useRef, useState } from 'react';
import { Copy, HardDrive, ChevronDown, GitCompare, History, RotateCcw, Trash2 } from 'lucide-react';
import type { NoteVersionMeta } from '@shared/types';
import { noteData } from '@/features/notes/note-data';
import { cn } from '../../lib/cn';
import { formatBytes, fullTime } from '../../lib/time';
import { useRelativeTime } from '../../lib/hooks';
import { Button, IconButton } from '../../components/primitives';
import { Menu, Modal, Tooltip, confirm, type MenuItem } from '../../components/overlay';
import { Empty, LoadingBlock } from '../../components/feedback';
import { useUi } from '../../store/ui';
import { useNotes } from '../../store/notes';
import { useActiveNote } from '../../store/notes-selectors';
import { useSession } from '../../store/session';
import { captureLocalSnapshot, listLocalSnapshots, type LocalNoteSnapshot } from '../../lib/local-snapshots';
import { t } from "../../lib/i18n";
export function VersionsPanel({ onClose }: {
    onClose: () => void;
}) {
    const { note, content } = useActiveNote();
    const toast = useUi((s) => s.toast);
    const restoreVersion = useNotes((s) => s.restoreVersion);
    const createNote = useNotes((s) => s.createNote);
    const editContent = useNotes((s) => s.editContent);
    const snapshotRetentionDays = useSession((s) => s.settings.notes.snapshotRetentionDays);
    const [tab, setTab] = useState<'server' | 'local'>('server');
    const [localSnapshots, setLocalSnapshots] = useState<LocalNoteSnapshot[] | null>(null);
    const [selectedLocal, setSelectedLocal] = useState<number | null>(null);
    const [versions, setVersions] = useState<NoteVersionMeta[] | null>(null);
    const [versionsError, setVersionsError] = useState<string | null>(null);
    const [versionsReload, setVersionsReload] = useState(0);
    const [selected, setSelected] = useState<{ noteId: string; versionId: string } | null>(null);
    const [preview, setPreview] = useState<string | null>(null);
    const [previewError, setPreviewError] = useState<string | null>(null);
    const [previewReload, setPreviewReload] = useState(0);
    const [busy, setBusy] = useState(false);
    const [baselineId, setBaselineId] = useState<string | null>(null);
    const [baselineContent, setBaselineContent] = useState<string | null>(null);
    const [baselineError, setBaselineError] = useState<string | null>(null);
    const [baselineReload, setBaselineReload] = useState(0);
    const [compareOpen, setCompareOpen] = useState(false);
    const [deleting, setDeleting] = useState(false);
    const compareButtonRef = useRef<HTMLButtonElement>(null);
    const busyRef = useRef(false);
    const noteIdRef = useRef(note?.id);
    const restoreEpoch = useRef(0);
    noteIdRef.current = note?.id;
    const selectedId = selected && selected.noteId === note?.id ? selected.versionId : null;
    useEffect(() => {
        setTab('server');
        setLocalSnapshots(null);
        setSelectedLocal(null);
    }, [note?.id]);
    useEffect(() => {
        if (tab !== 'local' || !note)
            return;
        let cancelled = false;
        setLocalSnapshots(null);
        void listLocalSnapshots(note.id, snapshotRetentionDays).then((list) => {
            if (cancelled)
                return;
            setLocalSnapshots(list);
            setSelectedLocal(list[0]?.timestamp ?? null);
        });
        return () => {
            cancelled = true;
        };
    }, [tab, note?.id, snapshotRetentionDays]);
    useEffect(() => {
        restoreEpoch.current += 1;
        busyRef.current = false;
        setBusy(false);
        setVersions(null);
        setVersionsError(null);
        setSelected(null);
        setPreview(null);
        setPreviewError(null);
        setBaselineId(null);
        setBaselineContent(null);
        setBaselineError(null);
        if (!note)
            return;
        const controller = new AbortController();
        let cancelled = false;
        noteData
            .versions(note.id, controller.signal)
            .then((res) => {
            if (cancelled)
                return;
            setVersions(res.versions);
            setSelected(res.versions[0] ? { noteId: note.id, versionId: res.versions[0].id } : null);
        })
            .catch((error) => {
            if (!cancelled)
                setVersionsError(error instanceof Error ? error.message : String(error));
        });
        return () => {
            cancelled = true;
            controller.abort();
        };
    }, [note?.id, versionsReload]);
    useEffect(() => () => {
        restoreEpoch.current += 1;
        busyRef.current = false;
    }, []);
    useEffect(() => {
        setPreview(null);
        setPreviewError(null);
        if (!note || !selectedId)
            return;
        const controller = new AbortController();
        let cancelled = false;
        noteData
            .version(note.id, selectedId, controller.signal)
            .then((v) => {
            if (!cancelled)
                setPreview(v.content);
        })
            .catch((error) => {
            if (!cancelled)
                setPreviewError(error instanceof Error ? error.message : String(error));
        });
        return () => {
            cancelled = true;
            controller.abort();
        };
    }, [note?.id, selectedId, previewReload]);
    useEffect(() => {
        setBaselineContent(null);
        setBaselineError(null);
        if (!note || !baselineId)
            return;
        const controller = new AbortController();
        let cancelled = false;
        noteData
            .version(note.id, baselineId, controller.signal)
            .then((v) => {
            if (!cancelled)
                setBaselineContent(v.content);
        })
            .catch((error) => {
            if (!cancelled)
                setBaselineError(error instanceof Error ? error.message : String(error));
        });
        return () => {
            cancelled = true;
            controller.abort();
        };
    }, [note?.id, baselineId, baselineReload]);
    // Without a chosen baseline the selected snapshot is compared with the text in the editor, which
    // is the default question. Picking a second snapshot answers the other one: how did these two
    // revisions of the note differ, without the current draft standing in between.
    const localSnapshot = tab === 'local' ? localSnapshots?.find((snapshot) => snapshot.timestamp === selectedLocal) ?? null : null;
    const previewText = tab === 'local' ? localSnapshot?.content ?? null : preview;
    const compareAgainst = tab === 'local' ? content : baselineId ? baselineContent : content;
    const diff = useMemo(() => previewText === null || compareAgainst === null ? null : computeLineDiff(previewText, compareAgainst), [previewText, compareAgainst]);
    const baselineLabel = baselineId ? versions?.find((version) => version.id === baselineId) ?? null : null;
    const compareItems: MenuItem[] = [
        {
            id: 'current',
            label: t("workspace.current_content"),
            checked: baselineId === null,
            onSelect: () => setBaselineId(null),
        },
        ...(versions ?? [])
            .filter((version) => version.id !== selectedId)
            .map((version, index) => ({
            id: version.id,
            label: fullTime(version.createdAt),
            checked: baselineId === version.id,
            separatorBefore: index === 0,
            onSelect: () => setBaselineId(version.id),
        })),
    ];
    const restore = async () => {
        if (!note || busyRef.current)
            return;
        const noteId = note.id;
        if (tab === 'local') {
            if (!localSnapshot)
                return;
            const prefix = useSession.getState().settings.notes;
            const epoch = ++restoreEpoch.current;
            busyRef.current = true;
            setBusy(true);
            try {
                const ok = await confirm({
                    title: t("workspace.restore_local_snapshot"),
                    description: t("workspace.restore_local_snapshot_desc"),
                    confirmLabel: t("common.restore"),
                });
                if (!ok || restoreEpoch.current !== epoch || noteIdRef.current !== noteId)
                    return;
                await captureLocalSnapshot({
                    noteId,
                    title: note.title,
                    content: content ?? '',
                    encrypted: Boolean(note.isEncrypted),
                    intervalMinutes: prefix.snapshotIntervalMinutes,
                    retentionDays: prefix.snapshotRetentionDays,
                    force: true,
                });
                editContent(noteId, localSnapshot.content);
                onClose();
            }
            catch (err) {
                if (restoreEpoch.current === epoch && noteIdRef.current === noteId)
                    toast({ title: t("common.restore_failed"), description: err instanceof Error ? err.message : String(err), tone: 'danger' });
            }
            finally {
                if (restoreEpoch.current === epoch && noteIdRef.current === noteId) {
                    busyRef.current = false;
                    setBusy(false);
                }
            }
            return;
        }
        if (!selectedId || preview === null || previewError)
            return;
        const versionId = selectedId;
        const epoch = ++restoreEpoch.current;
        busyRef.current = true;
        setBusy(true);
        try {
            const ok = await confirm({
                title: t("workspace.restore_this_version"),
                description: t("workspace.the_current_content_will_be_automatically_saved_as_a_new_version_first_a"),
                confirmLabel: t("common.restore"),
            });
            if (!ok || restoreEpoch.current !== epoch || noteIdRef.current !== noteId)
                return;
            const versionTitle = versions?.find((version) => version.id === versionId)?.title;
            const restored = await restoreVersion(noteId, versionId, preview, versionTitle);
            if (!restored) throw new Error(t('common.restore_failed'));
            onClose();
        }
        catch (err) {
            if (restoreEpoch.current === epoch && noteIdRef.current === noteId)
                toast({ title: t("common.restore_failed"), description: err instanceof Error ? err.message : String(err), tone: 'danger' });
        }
        finally {
            if (restoreEpoch.current === epoch && noteIdRef.current === noteId) {
                busyRef.current = false;
                setBusy(false);
            }
        }
    };
    const copySnapshot = async () => {
        if (!note || !localSnapshot || busyRef.current)
            return;
        const noteId = note.id;
        const epoch = ++restoreEpoch.current;
        busyRef.current = true;
        setBusy(true);
        try {
            const createdId = await createNote({
                title: localSnapshot.title || note.title,
                content: localSnapshot.content,
                open: true,
            });
            if (!createdId || restoreEpoch.current !== epoch)
                return;
            toast({ title: t("workspace.snapshot_copied"), tone: 'success' });
            onClose();
        }
        catch (err) {
            toast({ title: t("workspace.snapshot_copy_failed"), description: err instanceof Error ? err.message : String(err), tone: 'danger' });
        }
        finally {
            if (restoreEpoch.current === epoch && noteIdRef.current === noteId) {
                busyRef.current = false;
                setBusy(false);
            }
        }
    };
    const removeVersion = async () => {
        if (!note || !selectedId || deleting)
            return;
        const noteId = note.id;
        const versionId = selectedId;
        const ok = await confirm({
            title: t("workspace.delete_version"),
            description: t("workspace.delete_version_warning"),
            confirmLabel: t("common.delete"),
            tone: 'danger',
        });
        if (!ok || noteIdRef.current !== noteId)
            return;
        setDeleting(true);
        try {
            await noteData.deleteVersion(noteId, versionId);
            const remaining = (versions ?? []).filter((version) => version.id !== versionId);
            setVersions(remaining);
            setSelected(remaining[0] ? { noteId, versionId: remaining[0].id } : null);
            if (baselineId === versionId)
                setBaselineId(null);
            toast({ title: t("workspace.version_deleted"), tone: 'success' });
        }
        catch (error) {
            toast({
                title: t("workspace.delete_version_failed"),
                description: error instanceof Error ? error.message : String(error),
                tone: 'danger',
            });
        }
        finally {
            setDeleting(false);
        }
    };
    const canRestore = tab === 'local'
        ? Boolean(localSnapshot)
        : Boolean(selectedId && preview !== null && !previewError);
    return (<Modal open onClose={onClose} title={t("common.version_history")} description={note ? t("workspace.autosave_for_value0", { value0: note.title }) : undefined} width={880} footer={<>
          <Button variant="ghost" onClick={onClose}>{t("common.close")}</Button>
          {tab === 'local' && <Button variant="secondary" icon={<Copy size={13}/>} disabled={!localSnapshot || busy} onClick={() => void copySnapshot()}>{t("workspace.copy_snapshot_to_new_note")}</Button>}
          <Button variant="primary" icon={<RotateCcw size={13}/>} disabled={!canRestore || busy} loading={busy} onClick={() => void restore()}>{tab === 'local' ? t("workspace.restore_local_snapshot") : t("workspace.restore_this_version_da5169")}</Button>
        </>}>
      <div className="flex min-h-0 flex-col gap-3">
        <div role="tablist" aria-label={t("common.version_history")} className="flex shrink-0 gap-1 border-b border-[var(--border-subtle)]">
          <button type="button" role="tab" aria-selected={tab === 'server'} onClick={() => setTab('server')} className={cn('border-b-2 px-3 py-2 text-[length:var(--text-12)] transition-colors', tab === 'server' ? 'border-[var(--accent)] text-[var(--text-primary)]' : 'border-transparent text-[var(--text-tertiary)] hover:text-[var(--text-primary)]')}>
            {t("workspace.server_history_tab")}
          </button>
          <button type="button" role="tab" aria-selected={tab === 'local'} onClick={() => setTab('local')} className={cn('inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-[length:var(--text-12)] transition-colors', tab === 'local' ? 'border-[var(--accent)] text-[var(--text-primary)]' : 'border-transparent text-[var(--text-tertiary)] hover:text-[var(--text-primary)]')}>
            <HardDrive size={11}/>{t("workspace.local_snapshots_tab")}
          </button>
        </div>
        {tab === 'local' ? (
          !note ? null : localSnapshots === null ? (<LoadingBlock />) : localSnapshots.length === 0 ? (
            <Empty
              art="notes"
              compact
              title={note.isEncrypted ? t("workspace.local_snapshots_encrypted") : t("workspace.no_local_snapshots")}
              description={note.isEncrypted ? t("workspace.local_snapshots_encrypted_desc") : t("workspace.local_snapshots_hint")}
            />
          ) : (<div className="flex h-[min(68dvh,560px)] min-h-0 flex-col gap-3 md:h-[440px] md:flex-row">
            <ul className="flex w-full shrink-0 gap-1 overflow-x-auto border-b border-[var(--border-subtle)] pb-2 md:block md:w-[210px] md:space-y-px md:overflow-y-auto md:border-r md:border-b-0 md:pr-2 md:pb-0">
              {localSnapshots.map((snapshot, index) => (<li key={snapshot.timestamp} className="w-[188px] shrink-0 md:w-auto">
                <button type="button" aria-pressed={selectedLocal === snapshot.timestamp} onClick={() => setSelectedLocal(snapshot.timestamp)} className={cn('w-full rounded-[var(--r-md)] px-2 py-2 text-left transition-colors', selectedLocal === snapshot.timestamp
                    ? 'bg-[var(--accent-soft)]'
                    : 'hover:bg-[var(--bg-hover)]')}>
                  <div className="flex items-center gap-1.5 text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">
                    <HardDrive size={11} className="shrink-0 text-[var(--text-quaternary)]"/>
                    {index === 0 ? t("workspace.latest") : <VersionAge timestamp={snapshot.timestamp}/>}
                  </div>
                  <div className="mt-0.5 pl-4 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">
                    {fullTime(snapshot.timestamp)} · {formatBytes(new TextEncoder().encode(snapshot.content).length)}
                  </div>
                </button>
              </li>))}
            </ul>
            <div className="min-w-0 flex-1 overflow-y-auto rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)]">
              {!diff ? (<LoadingBlock />) : (<>
                <div className="sticky top-0 flex items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-inset)] px-3 py-1.5 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">
                  <span className="shrink-0">{t("workspace.differences_from_current_content")}</span>
                  <span className="flex-1"/>
                  <span className="shrink-0 text-[var(--success)]">+{diff.added}</span>
                  <span className="shrink-0 text-[var(--danger)]">-{diff.removed}</span>
                </div>
                <pre className="p-3 font-mono text-[length:var(--text-11-5)] leading-[1.65] whitespace-pre-wrap">
                  {diff.lines.map((line, i) => (<div key={i} className={cn('px-1', line.kind === 'add' && 'bg-[color-mix(in_oklab,var(--success)_14%,transparent)]', line.kind === 'remove' && 'bg-[color-mix(in_oklab,var(--danger)_14%,transparent)]', line.kind === 'same' && 'text-[var(--text-tertiary)]')}>
                      <span className="mr-2 inline-block w-2 text-[var(--text-quaternary)]">
                        {line.kind === 'add' ? '+' : line.kind === 'remove' ? '-' : ' '}
                      </span>
                      {line.text || ' '}
                    </div>))}
                </pre></>)}
            </div>
          </div>)
        ) : versionsError ? (<Empty art="notes" compact title={t("workspace.could_not_load_version_history")} description={versionsError} action={<Button size="sm" variant="secondary" onClick={() => setVersionsReload((value) => value + 1)}>{t("common.retry")}</Button>}/>) : versions === null ? (<LoadingBlock />) : versions.length === 0 ? (<Empty art="notes" compact title={t("workspace.no_version_history_yet")} description={t("workspace.a_snapshot_is_saved_every_few_minutes_or_after_larger_edits")}/>) : (<div className="flex h-[min(68dvh,560px)] min-h-0 flex-col gap-3 md:h-[440px] md:flex-row">
          <ul className="flex w-full shrink-0 gap-1 overflow-x-auto border-b border-[var(--border-subtle)] pb-2 md:block md:w-[210px] md:space-y-px md:overflow-y-auto md:border-r md:border-b-0 md:pr-2 md:pb-0">
            {versions.map((version, index) => (<li key={version.id} className="w-[188px] shrink-0 md:w-auto">
                <button type="button" aria-pressed={selectedId === version.id} onClick={() => setSelected({ noteId: note!.id, versionId: version.id })} className={cn('w-full rounded-[var(--r-md)] px-2 py-2 text-left transition-colors', selectedId === version.id
                    ? 'bg-[var(--accent-soft)]'
                    : 'hover:bg-[var(--bg-hover)]')}>
                  <div className="flex items-center gap-1.5 text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">
                    <History size={11} className="shrink-0 text-[var(--text-quaternary)]"/>
                    {index === 0 ? t("workspace.latest") : <VersionAge timestamp={version.createdAt}/>}
                  </div>
                  <div className="mt-0.5 pl-4 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">
                    {fullTime(version.createdAt)} · {formatBytes(version.size)}
                  </div>
                </button>
              </li>))}
          </ul>

          <div className="min-w-0 flex-1 overflow-y-auto rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)]">
            {previewError || baselineError ? (<Empty art="notes" compact title={t("workspace.could_not_load_version")} description={previewError ?? baselineError ?? ''} action={<Button size="sm" variant="secondary" onClick={() => {
                    setPreviewReload((value) => value + 1);
                    setBaselineReload((value) => value + 1);
                }}>{t("common.retry")}</Button>}/>) : preview === null || !diff ? (<LoadingBlock />) : (<><div className="sticky top-0 flex items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-inset)] px-3 py-1.5 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">
              <span className="shrink-0">{baselineId ? t("workspace.differences_from_the_compared_version") : t("workspace.differences_from_current_content")}</span>
              <button ref={compareButtonRef} type="button" aria-haspopup="menu" aria-expanded={compareOpen} aria-label={baselineLabel ? t("workspace.differences_from_the_compared_version") : t("workspace.differences_from_current_content")} onClick={() => setCompareOpen((value) => !value)} className="inline-flex min-w-0 items-center gap-1 rounded px-1.5 py-0.5 text-[var(--text-tertiary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]">
                <GitCompare size={11} className="shrink-0"/>
                <span className="max-w-44 truncate">{baselineLabel ? <VersionAge timestamp={baselineLabel.createdAt}/> : t("workspace.current_content")}</span>
                <ChevronDown size={11} className="shrink-0"/>
              </button>
              <span className="flex-1"/>
              <span className="shrink-0 text-[var(--success)]">+{diff.added}</span>
              <span className="shrink-0 text-[var(--danger)]">-{diff.removed}</span>
              {diff.simplified && <span className="shrink-0">{t("workspace.large_content_using_a_faster_comparison")}</span>}
              <Tooltip label={t("workspace.delete_version")} side="top">
                <IconButton label={t("workspace.delete_version")} size="xs" className="text-[var(--danger)]" disabled={deleting} onClick={() => void removeVersion()}>
                  <Trash2 size={11}/>
                </IconButton>
              </Tooltip>
            </div>
            <pre className="p-3 font-mono text-[length:var(--text-11-5)] leading-[1.65] whitespace-pre-wrap">
              {diff.lines.map((line, i) => (<div key={i} className={cn('px-1', line.kind === 'add' && 'bg-[color-mix(in_oklab,var(--success)_14%,transparent)]', line.kind === 'remove' && 'bg-[color-mix(in_oklab,var(--danger)_14%,transparent)]', line.kind === 'same' && 'text-[var(--text-tertiary)]')}>
                  <span className="mr-2 inline-block w-2 text-[var(--text-quaternary)]">
                    {line.kind === 'add' ? '+' : line.kind === 'remove' ? '-' : ' '}
                  </span>
                  {line.text || ' '}
                </div>))}
            </pre></>)}
          </div>
        </div>)}
      </div>
      <Menu anchor={compareButtonRef} open={compareOpen} onClose={() => setCompareOpen(false)} items={compareItems} align="end" width={240}/>
    </Modal>);
}
function VersionAge({ timestamp }: {
    timestamp: number;
}) {
    return useRelativeTime(timestamp);
}
interface DiffLine {
    kind: 'same' | 'add' | 'remove';
    text: string;
}
export interface DiffResult {
    lines: DiffLine[];
    added: number;
    removed: number;
    simplified: boolean;
}
const MAX_LCS_CELLS = 600000;
export const MAX_RENDERED_DIFF_LINES = 4000;


export function computeLineDiff(before: string, after: string): DiffResult {
    const a = before.split('\n');
    const b = after.split('\n');
    let prefix = 0;
    while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix])
        prefix++;
    let suffix = 0;
    while (suffix < a.length - prefix &&
        suffix < b.length - prefix &&
        a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) {
        suffix++;
    }
    const beforeMiddle = a.slice(prefix, a.length - suffix);
    const afterMiddle = b.slice(prefix, b.length - suffix);
    const cells = beforeMiddle.length * afterMiddle.length;
    const simplified = cells > MAX_LCS_CELLS;
    // The middle is only materialized when the LCS actually needs it; the unchanged head and
    // tail used to cost one object per line of the whole file (60k) before being truncated.
    const middle = simplified ? null : computeMiddleLcs(beforeMiddle, afterMiddle);
    let added = 0;
    let removed = 0;
    if (middle) {
        for (const line of middle) {
            if (line.kind === 'add')
                added++;
            else if (line.kind === 'remove')
                removed++;
        }
    }
    else {
        removed = beforeMiddle.length;
        added = afterMiddle.length;
    }
    const middleLength = middle ? middle.length : beforeMiddle.length + afterMiddle.length;
    const total = prefix + middleLength + suffix;
    const lineAt = (index: number): DiffLine => {
        if (index < prefix)
            return { kind: 'same', text: a[index]! };
        const rest = index - prefix;
        if (rest < middleLength) {
            if (middle) return middle[rest]!;
            return rest < beforeMiddle.length
                ? { kind: 'remove', text: beforeMiddle[rest]! }
                : { kind: 'add', text: afterMiddle[rest - beforeMiddle.length]! };
        }
        return { kind: 'same', text: a[a.length - suffix + (rest - middleLength)]! };
    };
    if (total <= MAX_RENDERED_DIFF_LINES) {
        const lines: DiffLine[] = [];
        for (let index = 0; index < total; index++) lines.push(lineAt(index));
        return { lines, added, removed, simplified };
    }
    const headKeep = Math.floor((MAX_RENDERED_DIFF_LINES - 1) / 2);
    const tailKeep = MAX_RENDERED_DIFF_LINES - headKeep - 1;
    const lines: DiffLine[] = [];
    for (let index = 0; index < headKeep; index++) lines.push(lineAt(index));
    lines.push({
        kind: 'same',
        text: t("workspace.value0_unchanged_lines_hidden", { value0: total - headKeep - tailKeep }),
    });
    for (let index = total - tailKeep; index < total; index++) lines.push(lineAt(index));
    return { lines, added, removed, simplified };
}
function computeMiddleLcs(a: string[], b: string[]): DiffLine[] {
    const width = b.length + 1;
    const table = new Uint16Array((a.length + 1) * width);
    for (let i = a.length - 1; i >= 0; i--) {
        const row = i * width;
        const nextRow = (i + 1) * width;
        for (let j = b.length - 1; j >= 0; j--) {
            table[row + j] =
                a[i] === b[j]
                    ? table[nextRow + j + 1]! + 1
                    : Math.max(table[nextRow + j]!, table[row + j + 1]!);
        }
    }
    const lines: DiffLine[] = [];
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
        if (a[i] === b[j]) {
            lines.push({ kind: 'same', text: a[i]! });
            i++;
            j++;
        }
        else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) {
            lines.push({ kind: 'remove', text: a[i]! });
            i++;
        }
        else {
            lines.push({ kind: 'add', text: b[j]! });
            j++;
        }
    }
    while (i < a.length) {
        lines.push({ kind: 'remove', text: a[i++]! });
    }
    while (j < b.length) {
        lines.push({ kind: 'add', text: b[j++]! });
    }
    return lines;
}
