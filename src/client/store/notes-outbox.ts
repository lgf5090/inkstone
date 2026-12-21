import { LIMITS } from '@shared/constants';
import { utf8ByteLength } from '@shared/text-utils';
import { ApiError, CLIENT_ID } from '../lib/api';
import { localDb, publishBroadcast, type BroadcastPayload, type OutboxItem } from '../lib/db';
import { randomLocalId } from '../lib/random-id';
import { t } from '../lib/i18n';
import { useUi } from './ui';

/**
 * One note body waiting in the queue, as the store keeps it in memory.
 *
 * The durable copy lives in IndexedDB; this row is the version the editor is allowed to look at, so
 * it carries the write identifier the store uses to fence a late answer off a newer edit.
 */
export interface DirtyNoteWrite {
    title?: string;
    content: string;
    contentDirty: boolean;
    rev: number;
    writeId: string;
    queueId: string;
    dependsOnWriteId?: string;
    updatedAt: number;
    persisted: Promise<boolean>;
    baselineTags?: readonly string[];
}

export type OutboxResult = Extract<BroadcastPayload, { type: 'outbox-result' }>;

export type RecoveryResult = Pick<
    OutboxResult,
    'outcome' | 'recoveryReason' | 'rev' | 'updatedAt' | 'copyId'
>;

export function outboxId(noteId: string): string {
    return `patch:${CLIENT_ID}:${noteId}`;
}

/** The summary fields a metadata patch may change without touching the note body. */
export interface NoteMetaPatch {
    isPinned?: boolean;
    isStarred?: boolean;
    isArchived?: boolean;
    folderId?: string | null;
}

export function noteMetaOutboxId(noteId: string): string {
    return `meta:${CLIENT_ID}:${noteId}`;
}

export function isNoteMetaOutboxItem(item: OutboxItem): boolean {
    return item.entity === 'note' && item.payload.meta !== undefined;
}

export function compactNoteMetaPatch(patch: NoteMetaPatch): NoteMetaPatch {
    const compact: NoteMetaPatch = {};
    if (typeof patch.isPinned === 'boolean') compact.isPinned = patch.isPinned;
    if (typeof patch.isStarred === 'boolean') compact.isStarred = patch.isStarred;
    if (typeof patch.isArchived === 'boolean') compact.isArchived = patch.isArchived;
    if (typeof patch.folderId === 'string' || patch.folderId === null) compact.folderId = patch.folderId;
    return compact;
}

/** Validate a queued metadata payload before it is replayed. */
export function parseNoteMetaPatch(value: unknown): NoteMetaPatch | null {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return null;
    const source = value as Record<string, unknown>;
    const patch = compactNoteMetaPatch({
        isPinned: source.isPinned as boolean | undefined,
        isStarred: source.isStarred as boolean | undefined,
        isArchived: source.isArchived as boolean | undefined,
        folderId: source.folderId as string | null | undefined,
    });
    for (const key of ['isPinned', 'isStarred', 'isArchived'] as const) {
        if (key in source && typeof source[key] !== 'boolean')
            return null;
    }
    if ('folderId' in source && typeof source.folderId !== 'string' && source.folderId !== null)
        return null;
    return Object.keys(patch).length ? patch : null;
}

export function noteMetaOutboxItem(noteId: string, meta: NoteMetaPatch, rev: number, writeId: string, createdAt: number): OutboxItem {
    return {
        id: noteMetaOutboxId(noteId),
        clientId: CLIENT_ID,
        writeId,
        entity: 'note',
        entityId: noteId,
        payload: { meta, rev },
        attempts: 0,
        createdAt,
    };
}

export function newLocalWriteId(): string {
    return randomLocalId();
}

const NOTE_ID_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';

export function newLocalEntityId(): string {
    let timestamp = '';
    let value = Date.now();
    for (let index = 0; index < 10; index++) {
        timestamp = NOTE_ID_ALPHABET[value % 32] + timestamp;
        value = Math.floor(value / 32);
    }
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    let random = '';
    for (const byte of bytes)
        random += NOTE_ID_ALPHABET[byte & 31];
    return timestamp + random;
}

export function newRecoveryNoteId(): string {
    return newLocalEntityId();
}

export function outboxAttemptKey(item: OutboxItem): string {
    return `${item.id}\u0000${item.writeId}`;
}

export function replayAttemptKey(item: OutboxItem): string {
    return `${outboxAttemptKey(item)}\u0000${String(item.payload.rev)}`;
}

export function dirtyOutboxItem(noteId: string, pending: DirtyNoteWrite): OutboxItem {
    return {
        id: pending.queueId,
        clientId: CLIENT_ID,
        writeId: pending.writeId,
        dependsOnWriteId: pending.dependsOnWriteId,
        entity: 'note',
        entityId: noteId,
        payload: {
            content: pending.content,
            contentDirty: pending.contentDirty,
            rev: pending.rev,
            ...(pending.title !== undefined ? { title: pending.title } : {}),
        },
        attempts: 0,
        createdAt: pending.updatedAt,
    };
}

/**
 * The queue in the order it may be replayed.
 *
 * A write that named the write it depends on has to land after it, and the row order in IndexedDB is
 * creation order rather than dependency order, so the list is walked depth-first instead of sorted
 * by time alone: a create that was retried keeps its patch behind it.
 */
export function sortOutboxForReplay(items: OutboxItem[]): OutboxItem[] {
    const stable = items.toSorted((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id));
    const byWriteId = new Map(stable.map((item) => [item.writeId, item]));
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const result: OutboxItem[] = [];
    const visit = (item: OutboxItem): void => {
        if (visited.has(item.writeId))
            return;
        if (visiting.has(item.writeId)) {
            return;
        }
        visiting.add(item.writeId);
        const dependency = item.dependsOnWriteId ? byWriteId.get(item.dependsOnWriteId) : undefined;
        if (dependency)
            visit(dependency);
        visiting.delete(item.writeId);
        if (!visited.has(item.writeId)) {
            visited.add(item.writeId);
            result.push(item);
        }
    };
    for (const item of stable)
        visit(item);
    return result;
}

/**
 * The rows a replay pass may attempt now.
 *
 * A row whose write has been superseded in memory is skipped rather than sent: the editor already
 * holds a newer body for that note, and the newest write is the one that speaks for it. Rows with a
 * future retry stamp wait for the retry timer instead of being tried on every edit.
 */
export async function loadReplayOutbox(dirty: Map<string, DirtyNoteWrite>): Promise<OutboxItem[]> {
    for (let round = 0; round < 4; round++) {
        const snapshot = [...dirty.entries()];
        const durable = await Promise.all(snapshot.map(([, pending]) => pending.persisted));
        let retried = false;
        snapshot.forEach(([noteId, pending], index) => {
            if (durable[index] || dirty.get(noteId)?.writeId !== pending.writeId)
                return;
            const persisted = localDb.enqueueOutbox(dirtyOutboxItem(noteId, pending)).then(() => true, () => false);
            dirty.set(noteId, { ...pending, persisted });
            retried = true;
        });
        if (!retried)
            break;
    }
    const outbox = await localDb.getOutbox();
    const latestSlots = new Map([...dirty.values()].map((pending) => [pending.queueId, pending.writeId]));
    return sortOutboxForReplay(outbox.filter((item) => {
        if (item.failed || (item.nextAttemptAt !== undefined && item.nextAttemptAt > Date.now())) return false
        const latestWriteId = latestSlots.get(item.id);
        return !latestWriteId || latestWriteId === item.writeId;
    }));
}

export async function completeOutboxQuietly(id: string, writeId: string): Promise<boolean> {
    try {
        await localDb.completeOutboxItem(id, writeId);
        return true;
    }
    catch {
        useUi.getState().toast({
            title: t("notes.could_not_update_the_offline_queue_state"),
            description: t("notes.the_server_received_your_content_but_the_browser_could_not_update_its_lo"),
            tone: 'warning',
            duration: 12_000,
        });
        return false;
    }
}

export async function completeOutboxBatchQuietly(items: readonly Pick<OutboxItem, 'id' | 'writeId'>[]): Promise<boolean> {
    if (!items.length) return true;
    try {
        await localDb.completeOutboxBatch(items);
        return true;
    }
    catch {
        useUi.getState().toast({
            title: t("notes.could_not_update_the_offline_queue_state"),
            description: t("notes.the_server_received_your_content_but_the_browser_could_not_update_its_lo"),
            tone: 'warning',
            duration: 12_000,
        });
        return false;
    }
}

const recoveredOutboxWrites = new Map<string, RecoveryResult>();

function rememberRecoveredOutbox(id: string, writeId: string, result: RecoveryResult): void {
    const key = `${id}\u0000${writeId}`;
    recoveredOutboxWrites.set(key, result);
    if (recoveredOutboxWrites.size > 200) {
        const oldest = recoveredOutboxWrites.keys().next().value as string | undefined;
        if (oldest)
            recoveredOutboxWrites.delete(oldest);
    }
}

/** Clear the queue row whose result the other tab already settled, and keep that result visible. */
export async function settleRecoveredOutbox(id: string, writeId: string, result: RecoveryResult): Promise<boolean> {
    rememberRecoveredOutbox(id, writeId, result);
    const completed = await completeOutboxQuietly(id, writeId);
    if (completed)
        recoveredOutboxWrites.delete(`${id}\u0000${writeId}`);
    return completed;
}

/**
 * Answer a queued write whose outcome another tab already knew.
 *
 * The result was remembered because this tab could not reach the queue row; retrying it here means
 * the same choice is not offered twice, and the queue row is cleared so the next pass sees it gone.
 */
export async function retryRecoveredOutbox(item: OutboxItem): Promise<boolean> {
    const key = outboxAttemptKey(item);
    const result = recoveredOutboxWrites.get(key);
    if (!result)
        return false;
    try {
        await localDb.completeOutboxItem(item.id, item.writeId);
        recoveredOutboxWrites.delete(key);
        publishOutboxResult(item, result);
    }
    catch (error) {
        // The recovered result is already in memory and the caller retries the same write; a failed
        // bookkeeping cleanup must not turn that recovery into a visible failure.
        console.warn('[notes] recovered outbox entry could not be cleared', error);
    }
    return true;
}

export function publishOutboxResult(item: OutboxItem, result: Pick<OutboxResult, 'outcome' | 'recoveryReason' | 'rev' | 'updatedAt' | 'savedTitle' | 'savedNote' | 'copyId'>): void {
    if (!item.clientId || item.clientId === CLIENT_ID)
        return;
    publishBroadcast({
        type: 'outbox-result',
        clientId: CLIENT_ID,
        targetClientId: item.clientId,
        noteId: item.entityId,
        writeId: item.writeId,
        ...result,
    });
}

/** How many notes the badge counts: queued rows plus bodies still only in memory. */
export function pendingNoteCount(outbox: OutboxItem[], dirty: ReadonlyMap<string, DirtyNoteWrite>): number {
    const ids = new Set(outbox.filter((item) => item.entity === 'note').map((item) => item.entityId));
    for (const id of dirty.keys())
        ids.add(id);
    return ids.size;
}

/** Whether a refusal should be retried: a client error other than a conflict or a throttle is final. */
export function outboxFailureOptions(error: unknown): { permanent: boolean } {
    if (!(error instanceof ApiError)) return { permanent: false }
    if (error.status === 413) return { permanent: true }
    if (error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 409 && error.status !== 425 && error.status !== 429)
        return { permanent: true }
    return { permanent: false }
}

export function noteContentTooLarge(content: string): boolean {
    // A byte count can never exceed a character count, so an ordinary body is refused by this cheap
    // comparison alone; only a body already past the ceiling pays for the exact UTF-8 count.
    if (content.length <= LIMITS.contentMaxBytes)
        return false;
    return utf8ByteLength(content) > LIMITS.contentMaxBytes;
}

/**
 * Notes whose oversized body has already been announced.
 *
 * The replay pass runs on every edit, blur and poll, and each attempt re-sends the same rejected
 * body. One toast per note (cleared by the next successful save) tells the reader the write is
 * kept locally and not lost, without turning the failure into a message every few seconds.
 */
const oversizedContentWarned = new Set<string>();

export function warnOversizedContent(noteId: string, description?: string): void {
    if (oversizedContentWarned.has(noteId))
        return;
    oversizedContentWarned.add(noteId);
    useUi.getState().toast({
        title: t("notes.content_too_large"),
        ...(description ? { description } : {}),
        tone: 'danger',
        // A refusal that leaves the text on one device is not a transient notice; keep it long enough
        // to be read (and hovered, which pauses it) rather than for the usual error flash.
        duration: 15000,
    });
}

export function clearOversizedWarning(noteId: string): void {
    oversizedContentWarned.delete(noteId);
}
