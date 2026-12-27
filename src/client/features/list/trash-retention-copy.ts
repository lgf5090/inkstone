import type { MessageKey } from '../../lib/i18n';
import { NOTES_TRASH_RETENTION_DAYS_DEFAULT } from '@shared/constants-notes';

export type TrashRetentionCopyKind = 'confirm' | 'empty';

export interface TrashRetentionCopy {
    key: MessageKey;
    params?: { days: number };
}

/**
 * Picks the confirmation or empty-state copy that matches the account's trash retention setting.
 * A zero window promises indefinite retention; any positive window names its own day count instead
 * of hard-coding the default 30.
 */
export function trashRetentionCopy(kind: TrashRetentionCopyKind, days: number): TrashRetentionCopy {
    if (days === 0) {
        return {
            key: kind === 'confirm'
                ? 'notes.restore_it_from_trash_until_cleared'
                : 'notes.deleted_notes_remain_until_you_clear_them',
        };
    }
    const safeDays = Number.isInteger(days) && days > 0 ? days : NOTES_TRASH_RETENTION_DAYS_DEFAULT;
    return {
        key: kind === 'confirm'
            ? 'notes.restore_it_from_trash_at_any_time'
            : 'notes.deleted_notes_remain_until_you_restore_or_clear_them',
        params: { days: safeDays },
    };
}