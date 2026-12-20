/** Debounced local cache writer that batches queued notes content and outbox entries. */
import { localDb, type CachedNoteContent, type OutboxItem } from '../lib/db';

export interface PendingOutboxEntry {
    item: OutboxItem;
    resolvers: Array<(value: boolean) => void>;
}
export const pendingOutboxWrites = new Map<string, PendingOutboxEntry>();
export const pendingContentWrites = new Map<string, CachedNoteContent>();
let localDbWriteTimer: number | null = null;
const LOCAL_DB_WRITE_DELAY_MS = 300;

export function scheduleLocalDbFlush(): void {
    if (localDbWriteTimer !== null)
        return;
    localDbWriteTimer = window.setTimeout(() => {
        localDbWriteTimer = null;
        void flushLocalDbWrites();
    }, LOCAL_DB_WRITE_DELAY_MS);
}

export async function flushLocalDbWrites(): Promise<void> {
    if (localDbWriteTimer !== null) {
        window.clearTimeout(localDbWriteTimer);
        localDbWriteTimer = null;
    }
    if (pendingOutboxWrites.size === 0 && pendingContentWrites.size === 0)
        return;
    const currentOutbox = Array.from(pendingOutboxWrites.entries());
    const currentContent = Array.from(pendingContentWrites.entries());
    pendingOutboxWrites.clear();
    pendingContentWrites.clear();

    // One transaction for the whole flush: enqueueOutbox() rewrites the entire queue, so
    // doing it per item cost K reads and K clones of an array that itself grows with K.
    try {
        await localDb.enqueueOutboxBatch(currentOutbox.map(([, entry]) => entry.item));
        for (const [, entry] of currentOutbox) {
            for (const r of entry.resolvers)
                r(true);
        }
    } catch {
        for (const [, entry] of currentOutbox) {
            for (const r of entry.resolvers)
                r(false);
        }
    }
    // Best effort, and reported here rather than left to the caller: every reader of these keys falls back
    // to the server when the entry is missing, and all three call sites below run this as a fire-and-forget
    // `void` — a debounced timer, a blur, and an exit handler. A store that cannot be opened at all (no
    // IndexedDB in this document) throws while the batch promise is still being built, so the `.catch` on
    // `setContentBatch` never gets attached, and the rejection that escapes a `void` is an unhandled one: it
    // poisons whichever test the run happens to be inside, and in a browser it would be a console error
    // with no context about what it cost. The outbox above is guarded for the same reason.
    try {
        await localDb.setContentBatch(currentContent);
    } catch (error) {
        console.warn('[inkstone] the local note cache could not be written', error);
    }
}