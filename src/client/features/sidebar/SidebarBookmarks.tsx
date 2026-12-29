import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import {
    Bookmark, Box, ChevronDown, ChevronRight, FileText, Folder, FolderInput, GripVertical,
    Hash, MoreHorizontal, Pencil, Search, Trash2, Waypoints,
} from 'lucide-react';
import type { NoteBookmark } from '@shared/types';
import { parseBookmarkRef } from '@shared/bookmarks';
import { BOOKMARKS_CHANGED_EVENT, notesApi } from '../../lib/api-notes';
import { cn } from '../../lib/cn';
import { useCanHover } from '../../lib/hooks';
import { t } from '../../lib/i18n';
import { Menu, Modal, useContextMenu, type MenuItem } from '../../components/overlay';
import { Button, IconButton } from '../../components/primitives';
import { Field, Input } from '../../components/form';
import { useNotes } from '../../store/notes';
import { useUi } from '../../store/ui';
import { openOmnisearch } from "@/features/omnisearch/store";
import { useOfflineGate } from "@/features/notes/offline-notes";

const CACHE_KEY = 'inkstone.bookmarks.cache.v1';
const COLLAPSE_KEY = 'inkstone.bookmarks.collapsed.v1';

function readCache(): NoteBookmark[] | null {
    try {
        const raw = localStorage.getItem(CACHE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as unknown;
        return Array.isArray(parsed) ? parsed as NoteBookmark[] : null;
    } catch (error) {
        console.warn('[inkstone] Could not read cached bookmarks:', error);
        return null;
    }
}

function writeCache(bookmarks: NoteBookmark[]): void {
    try {
        localStorage.setItem(CACHE_KEY, JSON.stringify(bookmarks));
    } catch (error) {
        console.warn('[inkstone] Could not cache bookmarks:', error);
    }
}

function readCollapsed(): Set<string> {
    try {
        const raw = localStorage.getItem(COLLAPSE_KEY);
        const parsed = raw ? JSON.parse(raw) as unknown : [];
        return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []);
    } catch (error) {
        console.warn('[inkstone] Could not read collapsed bookmark groups:', error);
        return new Set();
    }
}

function persistCollapsed(groups: Set<string>): void {
    try {
        localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...groups]));
    } catch (error) {
        console.warn('[inkstone] Could not persist collapsed bookmark groups:', error);
    }
}

function kindIcon(kind: NoteBookmark['kind']) {
    switch (kind) {
        case 'folder': return <Folder size={12} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--accent)]"/>;
        case 'heading': return <Hash size={12} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--accent)]"/>;
        case 'block': return <Box size={12} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--accent)]"/>;
        case 'search': return <Search size={12} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--accent)]"/>;
        case 'graph': return <Waypoints size={12} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--accent)]"/>;
        default: return <FileText size={12} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--accent)]"/>;
    }
}

function kindLabel(kind: NoteBookmark['kind']): string {
    return t(`bookmarks.kind_${kind}` as Parameters<typeof t>[0]);
}

function revealAnchor(candidates: string[], blockId?: string): void {
    let attempts = 0;
    const reveal = () => {
        const element = candidates.map((id) => document.getElementById(id)).find(Boolean)
            ?? (blockId
                ? [...document.querySelectorAll<HTMLElement>('[data-block-id]')].find((node) => node.dataset.blockId === blockId)
                : undefined);
        if (element) {
            element.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } else if (attempts++ < 20) {
            window.setTimeout(reveal, 50);
        }
    };
    window.setTimeout(reveal, 0);
}

export async function openNoteBookmark(bookmark: NoteBookmark): Promise<void> {
    if (!bookmark.available) return;
    const parsed = parseBookmarkRef(bookmark.ref);
    if (!parsed) return;
    if (parsed.kind === 'folder' && parsed.folderId) {
        useUi.getState().openView('folder', { folderId: parsed.folderId });
        return;
    }
    if (parsed.kind === 'search' && parsed.query) {
        useUi.getState().setSearchQuery(parsed.query);
        openOmnisearch({ mode: 'vault', seed: parsed.query });
        return;
    }
    if (parsed.kind === 'graph') {
        if (parsed.centerId) await useNotes.getState().openNote(parsed.centerId);
        useUi.getState().openPanel('graph');
        return;
    }
    if (!parsed.noteId) return;
    await useNotes.getState().openNote(parsed.noteId);
    if (parsed.kind === 'heading' && parsed.slug) {
        revealAnchor([parsed.slug, `^${parsed.slug}`]);
    } else if (parsed.kind === 'block' && parsed.blockId) {
        revealAnchor([`^${parsed.blockId}`, parsed.blockId], parsed.blockId);
    }
}

function BookmarkRow({
    bookmark, canMutate, canHover, dragging, onDragStart, onDragEnd, onDragOver, onDrop,
    onOpen, onReorderKey, onRename, onRemove, onGated,
}: {
    bookmark: NoteBookmark;
    canMutate: boolean;
    canHover: boolean;
    dragging: boolean;
    onDragStart: () => void;
    onDragEnd: () => void;
    onDragOver: (event: React.DragEvent<HTMLDivElement>) => void;
    onDrop: (event: React.DragEvent<HTMLDivElement>) => void;
    onOpen: () => void;
    onReorderKey: (direction: -1 | 1) => void;
    onRename: () => void;
    onRemove: () => void;
    onGated: () => boolean;
}) {
    const contextMenu = useContextMenu();
    const anchor = useRef<HTMLDivElement>(null);
    const [menuOpen, setMenuOpen] = useState(false);
    const items: MenuItem[] = [
        { id: 'open', label: t('bookmarks.open'), icon: <Bookmark size={13}/>, disabled: !bookmark.available, onSelect: onOpen },
        { id: 'rename', label: t('bookmarks.rename'), icon: <Pencil size={13}/>, onSelect: () => { if (!onGated()) onRename(); } },
        { id: 'remove', label: t('bookmarks.remove'), icon: <Trash2 size={13}/>, tone: 'danger', separatorBefore: true, onSelect: () => { if (!onGated()) onRemove(); } },
    ];
    return (
        <div
            ref={anchor}
            role="listitem"
            data-bookmark-id={bookmark.id}
            data-bookmark-kind={bookmark.kind}
            draggable={canMutate}
            onContextMenu={(event) => { setMenuOpen(false); contextMenu.onContextMenu(event); }}
            onDragStart={(event) => {
                if (!canMutate) { event.preventDefault(); return; }
                event.dataTransfer?.setData('text/plain', bookmark.id);
                if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
                onDragStart();
            }}
            onDragEnd={onDragEnd}
            onDragOver={onDragOver}
            onDrop={onDrop}
            className={cn('group flex items-start gap-0.5 rounded-[var(--r-md)] px-0.5 py-1 hover:bg-[var(--bg-hover)]', dragging && 'opacity-45', !bookmark.available && 'opacity-55')}
        >
            {canMutate && (
                <button
                    type="button"
                    aria-label={t('bookmarks.reorder_handle')}
                    title={t('bookmarks.reorder_hint')}
                    onKeyDown={(event) => {
                        if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
                        event.preventDefault();
                        if (onGated()) return;
                        onReorderKey(event.key === 'ArrowUp' ? -1 : 1);
                    }}
                    className="flex size-6 shrink-0 cursor-grab items-center justify-center rounded-[var(--r-sm)] text-[var(--text-quaternary)] touch-none"
                >
                    <GripVertical size={11} aria-hidden="true"/>
                </button>
            )}
            <button
                type="button"
                disabled={!bookmark.available}
                onClick={onOpen}
                title={bookmark.available ? t('bookmarks.open') : t('bookmarks.unavailable')}
                className="flex min-w-0 flex-1 items-start gap-2 rounded-[var(--r-sm)] px-1 py-1 text-left disabled:cursor-not-allowed"
            >
                {kindIcon(bookmark.kind)}
                <span className="min-w-0 flex-1">
                    <span className={cn('line-clamp-2 text-[length:var(--text-12)] leading-snug', bookmark.available ? 'text-[var(--text-primary)]' : 'text-[var(--text-quaternary)] line-through')}>
                        {bookmark.title}
                    </span>
                    <span className="mt-0.5 flex items-center gap-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                        <span>{kindLabel(bookmark.kind)}</span>
                        {!bookmark.available && <span className="rounded-[var(--r-xs)] bg-[var(--bg-active)] px-1">{t('bookmarks.unavailable')}</span>}
                    </span>
                </span>
            </button>
            <IconButton
                label={t('common.more_actions')}
                size="sm"
                onClick={() => { contextMenu.close(); setMenuOpen(true); }}
                className={cn('shrink-0 transition-opacity', canHover ? 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100' : 'opacity-100')}
            >
                <MoreHorizontal size={13}/>
            </IconButton>
            <Menu anchor={anchor as RefObject<HTMLElement | null>} open={menuOpen} onClose={() => setMenuOpen(false)} items={items}/>
            {contextMenu.point && <Menu anchor={contextMenu.point} open onClose={contextMenu.close} items={items}/>}
        </div>
    );
}

export function SidebarBookmarks() {
    const toast = useUi((s) => s.toast);
    const canHover = useCanHover();
    const { offline, reason: offlineReason } = useOfflineGate();
    const [bookmarks, setBookmarks] = useState<NoteBookmark[]>([]);
    const [loading, setLoading] = useState(true);
    const [failed, setFailed] = useState(false);
    const [fromCache, setFromCache] = useState(false);
    const [collapsed, setCollapsed] = useState<Set<string>>(readCollapsed);
    const [dragId, setDragId] = useState<string | null>(null);
    const [renameTarget, setRenameTarget] = useState<NoteBookmark | null>(null);
    const [renameTitle, setRenameTitle] = useState('');
    const [renameGroup, setRenameGroup] = useState('');
    const [renameError, setRenameError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);

    const applyBookmarks = useCallback((next: NoteBookmark[]) => {
        setBookmarks(next);
        writeCache(next);
    }, []);

    const load = useCallback(async () => {
        try {
            const result = await notesApi.notes.bookmarks.list();
            applyBookmarks(result.bookmarks);
            setFailed(false);
            setFromCache(false);
        } catch {
            if (offline) {
                const cached = readCache();
                if (cached) {
                    setBookmarks(cached);
                    setFailed(false);
                    setFromCache(true);
                    return;
                }
            }
            setFailed(true);
        } finally {
            setLoading(false);
        }
    }, [applyBookmarks, offline]);

    useEffect(() => {
        void load();
        const refresh = () => void load();
        window.addEventListener(BOOKMARKS_CHANGED_EVENT, refresh);
        return () => window.removeEventListener(BOOKMARKS_CHANGED_EVENT, refresh);
    }, [load]);

    const canMutate = !offline && !fromCache;
    const gate = () => {
        if (canMutate) return false;
        toast({ title: offline ? (offlineReason ?? t('bookmarks.offline')) : t('bookmarks.cached_readonly'), tone: 'warning' });
        return true;
    };

    const groups = useMemo(() => {
        const byGroup = new Map<string, NoteBookmark[]>();
        for (const bookmark of bookmarks) {
            const list = byGroup.get(bookmark.groupName) ?? [];
            list.push(bookmark);
            byGroup.set(bookmark.groupName, list);
        }
        return [...byGroup.entries()].map(([name, items]) => ({ name, items }));
    }, [bookmarks]);

    const toggleGroup = (name: string) => {
        setCollapsed((current) => {
            const next = new Set(current);
            if (next.has(name)) next.delete(name);
            else next.add(name);
            persistCollapsed(next);
            return next;
        });
    };

    const reorderGroup = useCallback(async (groupItems: NoteBookmark[], orderedIds: string[]) => {
        const order = new Map(orderedIds.map((id, index) => [id, index]));
        const groupIds = new Set(groupItems.map((item) => item.id));
        const next = bookmarks.map((item) => groupIds.has(item.id)
            ? { ...item, orderKey: String(((order.get(item.id) ?? 0) + 1) * 1000).padStart(12, '0') }
            : item);
        const previous = bookmarks;
        applyBookmarks(next);
        try {
            await notesApi.notes.bookmarks.reorder(orderedIds);
            window.dispatchEvent(new CustomEvent(BOOKMARKS_CHANGED_EVENT));
        } catch {
            applyBookmarks(previous);
            toast({ title: t('bookmarks.reorder_failed'), tone: 'danger' });
        }
    }, [applyBookmarks, bookmarks, toast]);

    const moveWithinGroup = (item: NoteBookmark, direction: -1 | 1) => {
        const group = groups.find((entry) => entry.name === item.groupName);
        if (!group) return;
        const ids = group.items.map((entry) => entry.id);
        const index = ids.indexOf(item.id);
        const target = index + direction;
        if (index < 0 || target < 0 || target >= ids.length) return;
        [ids[index], ids[target]] = [ids[target]!, ids[index]!];
        void reorderGroup(group.items, ids);
    };

    const dropOn = (item: NoteBookmark, draggedId: string | null) => {
        if (!draggedId || draggedId === item.id) return;
        const dragged = bookmarks.find((entry) => entry.id === draggedId);
        if (!dragged || dragged.groupName !== item.groupName) return;
        const group = groups.find((entry) => entry.name === item.groupName);
        if (!group) return;
        const ids = group.items.map((entry) => entry.id).filter((id) => id !== draggedId);
        const at = ids.indexOf(item.id);
        ids.splice(at < 0 ? ids.length : at, 0, draggedId);
        void reorderGroup(group.items, ids);
    };

    const saveRename = async () => {
        if (!renameTarget) return;
        const title = renameTitle.trim();
        if (!title) {
            setRenameError(t('bookmarks.title_required'));
            return;
        }
        setSaving(true);
        setRenameError(null);
        try {
            const result = await notesApi.notes.bookmarks.update(renameTarget.id, {
                title,
                groupName: renameGroup.trim(),
            });
            applyBookmarks(bookmarks.map((item) => item.id === result.bookmark.id ? result.bookmark : item));
            setRenameTarget(null);
            toast({ title: t('bookmarks.updated'), tone: 'success' });
            window.dispatchEvent(new CustomEvent(BOOKMARKS_CHANGED_EVENT));
        } catch (error) {
            setRenameError(error instanceof Error ? error.message : String(error));
        } finally {
            setSaving(false);
        }
    };

    const removeBookmark = async (bookmark: NoteBookmark) => {
        try {
            await notesApi.notes.bookmarks.remove(bookmark.id);
            applyBookmarks(bookmarks.filter((item) => item.id !== bookmark.id));
            toast({ title: t('bookmarks.removed'), tone: 'success' });
            window.dispatchEvent(new CustomEvent(BOOKMARKS_CHANGED_EVENT));
        } catch {
            toast({ title: t('bookmarks.remove_failed'), tone: 'danger' });
        }
    };

    if (loading) {
        return <p className="px-2 py-3 text-[length:var(--text-12)] text-[var(--text-quaternary)]">{t('common.loading')}</p>;
    }
    if (failed) {
        return <p className="px-2 py-3 text-[length:var(--text-12)] text-[var(--danger)]">{t('bookmarks.load_failed')}</p>;
    }
    return (
        <>
          {fromCache && (
            <p className="mb-2 rounded-[var(--r-md)] bg-[var(--bg-inset)] px-2 py-1.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {t('bookmarks.cached_readonly')}
            </p>
          )}
          {bookmarks.length === 0 ? (
            <p className="px-2 py-3 text-[length:var(--text-12)] leading-relaxed text-[var(--text-quaternary)]">{t('bookmarks.empty')}</p>
          ) : (
            <div role="list" aria-label={t('sidebar.tab_bookmarks')} data-bookmark-list className="space-y-2">
              {groups.map((group) => {
                const key = group.name || '__ungrouped__';
                const isCollapsed = collapsed.has(group.name);
                const label = group.name || t('bookmarks.ungrouped');
                return (
                  <section key={key} data-bookmark-group={group.name}>
                    <button
                      type="button"
                      aria-expanded={!isCollapsed}
                      onClick={() => toggleGroup(group.name)}
                      className="flex w-full items-center gap-1 rounded-[var(--r-sm)] px-1.5 py-1 text-left text-[length:var(--text-11)] font-semibold tracking-[0.04em] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)]"
                    >
                      {isCollapsed ? <ChevronRight size={12} aria-hidden="true"/> : <ChevronDown size={12} aria-hidden="true"/>}
                      <FolderInput size={11} aria-hidden="true"/>
                      <span className="min-w-0 flex-1 truncate">{label}</span>
                      <span className="tabular text-[var(--text-quaternary)]">{group.items.length}</span>
                    </button>
                    {!isCollapsed && (
                      <div role="group" aria-label={label} className="mt-0.5 space-y-0.5">
                        {group.items.map((bookmark) => (
                          <BookmarkRow
                            key={bookmark.id}
                            bookmark={bookmark}
                            canMutate={canMutate}
                            canHover={canHover}
                            dragging={dragId === bookmark.id}
                            onDragStart={() => setDragId(bookmark.id)}
                            onDragEnd={() => setDragId(null)}
                            onDragOver={(event) => {
                                if (!canMutate) return;
                                if (dragId && dragId !== bookmark.id) event.preventDefault();
                            }}
                            onDrop={(event) => {
                                event.preventDefault();
                                if (gate()) return;
                                dropOn(bookmark, dragId ?? event.dataTransfer?.getData('text/plain') ?? null);
                                setDragId(null);
                            }}
                            onOpen={() => { void openNoteBookmark(bookmark); }}
                            onReorderKey={(direction) => moveWithinGroup(bookmark, direction)}
                            onRename={() => {
                                setRenameTarget(bookmark);
                                setRenameTitle(bookmark.title);
                                setRenameGroup(bookmark.groupName);
                                setRenameError(null);
                            }}
                            onRemove={() => { void removeBookmark(bookmark); }}
                            onGated={gate}
                          />
                        ))}
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          )}
          {renameTarget && (
            <Modal
              open
              onClose={() => { if (!saving) setRenameTarget(null); }}
              title={t('bookmarks.rename_title')}
              width={420}
              dismissible={!saving}
              footer={<>
                <Button variant="ghost" size="sm" disabled={saving} onClick={() => setRenameTarget(null)}>{t('common.cancel')}</Button>
                <Button size="sm" disabled={saving} onClick={() => void saveRename()}>{t('common.save')}</Button>
              </>}
            >
              <div className="space-y-3 py-1">
                <Field label={t('bookmarks.field_title')}>
                  <Input value={renameTitle} onChange={(event) => { setRenameTitle(event.target.value); setRenameError(null); }} aria-label={t('bookmarks.field_title')}/>
                </Field>
                <Field label={t('bookmarks.field_group')}>
                  <Input value={renameGroup} placeholder={t('bookmarks.ungrouped')} onChange={(event) => setRenameGroup(event.target.value)} aria-label={t('bookmarks.field_group')}/>
                </Field>
                {renameError && <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{renameError}</p>}
              </div>
            </Modal>
          )}
        </>
    );
}