import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { CornerDownRight, FileText, FolderOpen, ImageIcon, MessageSquare, ScanSearch, Wallet, X } from 'lucide-react';
import type { ParsedOmnisearchQuery } from '@shared/omnisearch-query';
import type { AssistantConversation } from '@shared/assistant';
import type { SubscriptionItem } from '@shared/subscriptions/model';
import { daysState, daysStateKey, formatAmount } from '@shared/subscriptions/format';
import { DEBOUNCE } from '@shared/constants';
import { cn } from '../../lib/cn';
import { t } from '../../lib/i18n';
import { useBreakpoint, useDebounced } from '../../lib/hooks';
import { Button, IconButton, Kbd } from '../../components/primitives';
import { useFilterInput } from '../../components/FilterInput';
import { Tooltip, useDialogFocus, useEscape, useLockScroll } from '../../components/overlay';
import { createContextualNote, useNotes } from '../../store/notes';
import { useUi } from '../../store/ui';
import { useSession } from '../../store/session';
import { useLongPress } from "@/features/workspace/context-menu/use-long-press";
import { omnisearchIndexer, type IndexerStatus } from './indexer';
import { closeOmnisearch, type OmnisearchMode } from './store';
import { useConversationSearch } from './conversation-results';
import { useSubscriptionSearch } from './subscription-results';
import { docIdForNote, fileIdOfDoc, noteIdOfDoc } from './engine';
import { buildExcerpt, findMatches, groupOffsets } from './excerpt';
import { insertAtActiveCursor, revealInNote } from './reveal';
import { initialQueryOf, loadHistory, pushHistory } from './history';
import type { Excerpt, OmnisearchResult } from './types';
const ROW_CLASS = 'flex w-full items-start gap-2.5 rounded-[var(--r-md)] px-2.5 py-2 text-left';
const ROW_ACTIVE_CLASS = `${ROW_CLASS} bg-[var(--accent-soft)]`;
// The same heading the in-file scope already draws over its rows, so a category reads as a category.
const SECTION_CLASS = 'px-2.5 py-1 text-[length:var(--text-10-5)] font-semibold tracking-[0.06em] text-[var(--text-quaternary)]';
const IMAGE_EXT = /^(png|jpe?g|gif|webp|avif|svg)$/;
function useIndexerStatus(): IndexerStatus {
    return useSyncExternalStore(omnisearchIndexer.subscribe, omnisearchIndexer.getStatus, omnisearchIndexer.getStatus);
}
function rangesOf(text: string, terms: readonly string[], ignoreDiacritics: boolean): [number, number][] {
    return findMatches(text, terms, {
        ignoreDiacritics,
        limit: 64,
    }).map((match) => [match.offset, match.offset + match.term.length]);
}
function Highlighted({ text, terms, ignoreDiacritics }: {
    text: string;
    terms: readonly string[];
    ignoreDiacritics: boolean;
}) {
    const ranges = useMemo(() => rangesOf(text, terms, ignoreDiacritics), [text, terms, ignoreDiacritics]);
    if (!ranges.length) return <>{text}</>;
    const parts: React.ReactNode[] = [];
    let cursor = 0;
    ranges.forEach(([start, end], index) => {
        if (start < cursor) return;
        if (start > cursor) parts.push(<span key={`p${index}`}>{text.slice(cursor, start)}</span>);
        parts.push(<mark className="ink-hit" key={`h${index}`}>{text.slice(start, end)}</mark>);
        cursor = end;
    });
    if (cursor < text.length) parts.push(<span key="tail">{text.slice(cursor)}</span>);
    return <>{parts}</>;
}
function ExcerptBody({ excerpt, terms, ignoreDiacritics }: {
    excerpt: Excerpt;
    terms: readonly string[];
    ignoreDiacritics: boolean;
}) {
    if (!excerpt.lines.length) return null;
    return (<div className="mt-0.5 space-y-px text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-quaternary)]">
        {excerpt.leading && <span aria-hidden="true">…</span>}
        {excerpt.lines.slice(0, 4).map((line, index) => (<div key={index} className="overflow-hidden text-ellipsis whitespace-nowrap">
            <Highlighted text={line.text} terms={terms} ignoreDiacritics={ignoreDiacritics}/>
          </div>))}
        {excerpt.trailing && <span aria-hidden="true">…</span>}
      </div>);
}
interface Cursor {
    index: number;
    fromPointer: boolean;
}
const ResultRow = memo(function ResultRow({ result, active, index, listId, terms, ignoreDiacritics, showExcerpt, onHover, onInvoke, onHold, }: {
    result: OmnisearchResult;
    active: boolean;
    index: number;
    listId: string;
    terms: readonly string[];
    ignoreDiacritics: boolean;
    showExcerpt: boolean;
    onHover: (index: number) => void;
    onInvoke: (result: OmnisearchResult, meta: {
        pane: boolean;
    }) => void;
    onHold: (result: OmnisearchResult) => void;
}) {
    const longPress = useLongPress(() => onHold(result));
    const { doc } = result;
    const isFile = doc.kind === 'file';
    const title = doc.displayTitle || doc.title;
    return (<button id={`${listId}-option-${index}`} type="button" role="option" aria-selected={active} tabIndex={-1} data-index={index} {...longPress.handlers} onMouseEnter={() => onHover(index)} onClick={(event) => onInvoke(result, {
        pane: event.metaKey || event.ctrlKey,
    })} className={active ? ROW_ACTIVE_CLASS : ROW_CLASS}>
        <span className={cn('mt-0.5 shrink-0', active ? 'text-[var(--accent)]' : 'text-[var(--text-quaternary)]')}>
          {isFile ? <ImageIcon size={14}/> : <FileText size={14}/>}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5">
            {result.isEmbed && (<Tooltip label={t('omnisearch.embedded_in')}>
                <CornerDownRight size={12} className="shrink-0 text-[var(--text-quaternary)]"/>
              </Tooltip>)}
            <span className="min-w-0 truncate text-[length:var(--text-13)] text-[var(--text-primary)]">
              <Highlighted text={title} terms={terms} ignoreDiacritics={ignoreDiacritics}/>
              {!doc.displayTitle && !isFile && (<span className="text-[var(--text-quaternary)]">.{doc.ext}</span>)}
            </span>
            {result.matchCount > 1 && (<span className="shrink-0 text-[length:var(--text-10-5)] tabular text-[var(--text-quaternary)]">
                {t('omnisearch.match_count', {
                    value0: result.matchCount,
                })}
              </span>)}
          </span>
          {doc.folder && !isFile && (<span className="mt-0.5 flex min-w-0 items-center gap-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
              <FolderOpen size={11} className="shrink-0"/>
              <span className="min-w-0 truncate">
                <Highlighted text={doc.folder} terms={terms} ignoreDiacritics={ignoreDiacritics}/>
              </span>
            </span>)}
          {showExcerpt && !result.isEmbed && (<ExcerptBody excerpt={result.excerpt} terms={terms} ignoreDiacritics={ignoreDiacritics}/>)}
        </span>
      </button>);
});
interface FileRow {
    offset: number;
    length: number;
    excerpt: Excerpt;
}
/**
 * One row of the vault search. The index's notes come first, then the server's conversations, then the
 * subscriptions the money app keeps, and the cursor counts all three together — so an arrow key walks into
 * a thread or a plan the same way it walks into a note, and `Enter` only has to ask which it landed on.
 */
type VaultRow = {
    kind: 'note';
    result: OmnisearchResult;
} | {
    kind: 'conversation';
    conversation: AssistantConversation;
} | {
    kind: 'subscription';
    item: SubscriptionItem;
};
/**
 * A conversation the reader already had, as a row.
 *
 * It carries the category on itself as well as under its heading, because landing in a different app is
 * the surprise worth spending eight characters on; a row with no title is the state the chat's own list
 * calls a new conversation, and it says so rather than drawing an empty line.
 */
const ConversationRow = memo(function ConversationRow({ conversation, active, index, listId, terms, ignoreDiacritics, onHover, onInvoke, }: {
    conversation: AssistantConversation;
    active: boolean;
    index: number;
    listId: string;
    terms: readonly string[];
    ignoreDiacritics: boolean;
    onHover: (index: number) => void;
    onInvoke: () => void;
}) {
    const snippet = conversation.match?.snippet ?? '';
    return (<button id={`${listId}-option-${index}`} type="button" role="option" aria-selected={active} tabIndex={-1} data-index={index} onMouseEnter={() => onHover(index)} onClick={onInvoke} className={active ? ROW_ACTIVE_CLASS : ROW_CLASS}>
        <span className={cn('mt-0.5 shrink-0', active ? 'text-[var(--accent)]' : 'text-[var(--text-quaternary)]')}>
          <MessageSquare size={14}/>
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 truncate text-[length:var(--text-13)] text-[var(--text-primary)]">
              <Highlighted text={conversation.title || t('assistant.chat.untitled')} terms={terms} ignoreDiacritics={ignoreDiacritics}/>
            </span>
            <span className="shrink-0 rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-1.5 text-[length:var(--text-10)] text-[var(--text-tertiary)]">
              {t('assistant.view.chat')}
            </span>
          </span>
          {snippet && (<span className="mt-0.5 block truncate text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">
              <Highlighted text={snippet} terms={terms} ignoreDiacritics={ignoreDiacritics}/>
            </span>)}
        </span>
      </button>);
});
/**
 * A subscription the reader pays for, as a row.
 *
 * The countdown and the price are the two facts that tell the reader whether this is the plan they meant,
 * and both are said in the words the money app already uses — a search that invented its own phrasing for
 * "3 days left" would be a second vocabulary for one state.
 */
const SubscriptionRow = memo(function SubscriptionRow({ item, active, index, listId, terms, ignoreDiacritics, onHover, onInvoke, }: {
    item: SubscriptionItem;
    active: boolean;
    index: number;
    listId: string;
    terms: readonly string[];
    ignoreDiacritics: boolean;
    onHover: (index: number) => void;
    onInvoke: () => void;
}) {
    const countdown = daysState(item.daysRemaining);
    return (<button id={`${listId}-option-${index}`} type="button" role="option" aria-selected={active} tabIndex={-1} data-index={index} onMouseEnter={() => onHover(index)} onClick={onInvoke} className={active ? ROW_ACTIVE_CLASS : ROW_CLASS}>
        <span className={cn('mt-0.5 shrink-0', active ? 'text-[var(--accent)]' : 'text-[var(--text-quaternary)]')}>
          <Wallet size={14}/>
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 truncate text-[length:var(--text-13)] text-[var(--text-primary)]">
              <Highlighted text={item.name} terms={terms} ignoreDiacritics={ignoreDiacritics}/>
            </span>
            <span className="shrink-0 rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-1.5 text-[length:var(--text-10)] text-[var(--text-tertiary)]">
              {t('app.tabs.subscriptions')}
            </span>
          </span>
          <span className="mt-0.5 block truncate text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">
            {formatAmount(item.amount, item.currency)} · {t(daysStateKey(countdown), { count: countdown.count })}
          </span>
        </span>
      </button>);
});
export function OmnisearchPrompt({ mode, seed, noteId }: {
    mode: OmnisearchMode;
    seed: string;
    noteId: string | null;
}) {
    const breakpoint = useBreakpoint();
    const search = useSession((s) => s.settings.search);
    const updateSettings = useSession((s) => s.updateSettings);
    const status = useIndexerStatus();
    const notes = useNotes((s) => s.notes);
    const activeNoteId = useUi((s) => s.activeNoteId);
    const openNote = useNotes((s) => s.openNote);
    const setLightbox = useUi((s) => s.setLightbox);
    const toast = useUi((s) => s.toast);
    const [scope, setScope] = useState<OmnisearchMode>(mode);
    const [query, setQuery] = useState(seed);
    const [cursor, setCursor] = useState<Cursor>({
        index: 0,
        fromPointer: false,
    });
    const [results, setResults] = useState<OmnisearchResult[]>([]);
    const [fileRows, setFileRows] = useState<FileRow[]>([]);
    const [parsed, setParsed] = useState<ParsedOmnisearchQuery | null>(null);
    const [searching, setSearching] = useState(false);
    const [history, setHistory] = useState<string[]>([]);
    const historyIndex = useRef(0);
    const runId = useRef(0);
    const inputRef = useRef<HTMLInputElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const listId = useId();
    const labelId = useId();
    const fileNoteId = scope === 'file' ? noteId ?? activeNoteId : null;
    // Same job as every other box that queries on a pause: one burst of keystrokes costs one query.
    // This index is local, so it could go faster than the network boxes, but 120 ms sat below the
    // ~170 ms between two keystrokes and so answered continuous typing once per character.
    const debounced = useDebounced(query, DEBOUNCE.search, scope);
    // The threads the note index cannot see, asked of the one endpoint the chat's own list already uses.
    // An in-file search is about one note, so that is the only scope with nothing for it to add.
    const conversations = useConversationSearch(debounced, scope === 'vault');
    // The plans the reader pays for, asked of the money app's own search rather than the note index.
    const subscriptions = useSubscriptionSearch(debounced, scope === 'vault');
    useEscape(true, () => closeOmnisearch());
    useLockScroll(true);
    useDialogFocus(true, panelRef, inputRef);
    useEffect(() => {
        let cancelled = false;
        void loadHistory().then((items) => {
            if (cancelled) return;
            setHistory(items);
            if (seed) return;
            // Prefill only while the field is still empty: the promise can land after the reader has
            // typed, and overwriting the field would eat their keystrokes.
            const prefill = initialQueryOf(items, useSession.getState().settings.search.showPreviousQueryResults);
            setQuery((current) => (current ? current : prefill));
        });
        return () => {
            cancelled = true;
        };
    }, [seed]);
    useEffect(() => {
        if (scope === 'file' && !activeNoteId && !noteId) setScope('vault');
    }, [activeNoteId, noteId, scope]);
    useEffect(() => {
        const text = debounced.trim();
        const run = ++runId.current;
        if (!text && scope === 'vault') {
            setResults([]);
            setParsed(null);
            setSearching(false);
            return;
        }
        setSearching(true);
        void (async () => {
            const outcome = await omnisearchIndexer.query(text, fileNoteId ? {
                singleDocId: docIdForNote(fileNoteId),
            } : {});
            const rows = fileNoteId ? await buildFileRows(outcome.query, fileNoteId, useSession.getState().settings.search.ignoreDiacritics) : [];
            if (run !== runId.current) return;
            setParsed(outcome.query);
            setResults(outcome.results);
            setFileRows(rows);
            setCursor({
                index: 0,
                fromPointer: false,
            });
            setSearching(false);
        })();
    }, [debounced, fileNoteId, scope]);
    const terms = useMemo(() => parsed ? [...parsed.terms, ...parsed.exact, ...parsed.boostedTags] : [], [parsed]);
    // Notes first, then the threads: the two answers arrive on their own clocks and are held apart, so a
    // slow one landing after a fast one adds its rows instead of replacing them.
    const vaultRows = useMemo<VaultRow[]>(() => [
        ...results.map<VaultRow>((result) => ({
            kind: 'note',
            result,
        })),
        ...conversations.items.map<VaultRow>((conversation) => ({
            kind: 'conversation',
            conversation,
        })),
        ...subscriptions.items.map<VaultRow>((item) => ({
            kind: 'subscription',
            item,
        })),
    ], [conversations.items, results, subscriptions.items]);
    const rows = scope === 'file' ? fileRows.length : vaultRows.length;
    const move = useCallback((offset: number) => {
        if (!rows) return;
        setCursor((current) => {
            const index = (current.index + offset + rows) % rows;
            return index === current.index && !current.fromPointer ? current : {
                index,
                fromPointer: false,
            };
        });
    }, [rows]);
    useEffect(() => {
        if (cursor.fromPointer) return;
        listRef.current?.querySelector<HTMLElement>(`[data-index="${cursor.index}"]`)?.scrollIntoView({
            block: 'nearest',
        });
    }, [cursor, rows]);
    const openResult = useCallback((result: OmnisearchResult, options: {
        pane?: boolean;
        background?: boolean;
    } = {}) => {
        void pushHistory(query);
        closeOmnisearch();
        const fileId = fileIdOfDoc(result.id);
        if (fileId) {
            if (IMAGE_EXT.test(result.doc.ext)) setLightbox({
                src: `/api/files/${fileId}`,
                alt: result.doc.title,
            });
            else if (result.doc.noteId) void openNote(result.doc.noteId);
            else toast({
                title: t('omnisearch.file_without_note'),
            });
            return;
        }
        const target = noteIdOfDoc(result.id);
        if (!target) return;
        const activate = !options.background;
        void openNote(target, options.pane ? {
            pane: 'secondary',
            activate,
        } : {
            activate,
        });
        const match = result.matches[0];
        const offset = match?.offset ?? 0;
        void revealInNote(target, offset, offset + (match?.term.length ?? 0), activate);
    }, [openNote, query, setLightbox, toast]);
    const openAtOffset = useCallback((row: FileRow | undefined, pane?: boolean) => {
        if (!row || !fileNoteId) return;
        void pushHistory(query);
        closeOmnisearch();
        void openNote(fileNoteId, pane ? {
            pane: 'secondary',
        } : {});
        void revealInNote(fileNoteId, row.offset, row.offset + row.length, !pane);
    }, [fileNoteId, openNote, query]);
    /**
     * Hand the row to the chat app, at the turn the search found.
     *
     * The module is loaded only when a thread is actually taken: the notebook's search does not carry the
     * assistant's surface around with it for the one in a hundred results that are a conversation.
     */
    const openConversation = useCallback((conversation: AssistantConversation) => {
        void pushHistory(query);
        closeOmnisearch();
        void import("@/features/chat/start-chat").then((module) => module.openConversationInChat(conversation.id, conversation.match?.messageId));
    }, [query]);
    // A plan lives in another app, so the module that knows how to land there is pulled only for the
    // results that need it — the same reason a conversation loads `start-chat` on demand.
    const openSubscription = useCallback((item: SubscriptionItem) => {
        void pushHistory(query);
        closeOmnisearch();
        void import("@/features/subscriptions/open-subscription").then((module) => module.openSubscriptionInApp(item));
    }, [query]);
    const invokeRow = useCallback((row: VaultRow | undefined, options: {
        pane?: boolean;
        background?: boolean;
    } = {}) => {
        if (!row) return;
        if (row.kind === 'conversation') {
            openConversation(row.conversation);
            return;
        }
        if (row.kind === 'subscription') {
            openSubscription(row.item);
            return;
        }
        openResult(row.result, options);
    }, [openConversation, openResult, openSubscription]);
    const create = useCallback(() => {
        const title = query.trim();
        if (!title) return;
        void pushHistory(query);
        closeOmnisearch();
        void createContextualNote({
            title,
        });
    }, [query]);
    const insertLink = useCallback(() => {
        const row = vaultRows[cursor.index];
        if (!row) return;
        // A thread is not a document a note can point into by title; saying that beats writing a link
        // that goes nowhere.
        if (row.kind === 'conversation') {
            toast({
                title: t('omnisearch.conversation_no_link'),
                tone: 'warning',
            });
            return;
        }
        // Same reason here: a subscription is not a document the editor can link into by title, and a
        // `[[sub:…]]` written into a note is a broken note link rather than a reference to the plan.
        if (row.kind === 'subscription') {
            toast({
                title: t('omnisearch.subscription_no_link'),
                tone: 'warning',
            });
            return;
        }
        const result = row.result;
        if (!insertAtActiveCursor(`[[${result.doc.displayTitle || result.doc.title}]]`)) {
            toast({
                title: t('command.no_editor_to_edit'),
                tone: 'warning',
            });
            return;
        }
        void pushHistory(query);
        closeOmnisearch();
    }, [cursor.index, query, toast, vaultRows]);
    const switchScope = useCallback(() => {
        if (scope === 'file') {
            setScope('vault');
            return;
        }
        const row = vaultRows[cursor.index];
        // In-file means inside a note, and a conversation row is neither of those things.
        const result = row?.kind === 'note' ? row.result : null;
        const target = result ? noteIdOfDoc(result.id) : '';
        if (result && !target) return;
        if (!result && row) return;
        setScope('file');
    }, [cursor.index, scope, vaultRows]);
    const cycleHistory = useCallback((offset: number) => {
        const items = history.filter(Boolean);
        if (!items.length) return;
        historyIndex.current = (historyIndex.current + offset + items.length) % items.length;
        setQuery(items[historyIndex.current] ?? '');
    }, [history]);
    const toggleExcerpts = useCallback(() => {
        void updateSettings({
            search: {
                showExcerpt: !useSession.getState().settings.search.showExcerpt,
            },
        });
    }, [updateSettings]);
    // The prompt's own keys: arrows and the vim pair walk the rows, alt+arrows cycle the saved
    // history, Tab switches scope, mod+g and mod+o answer the row, Enter commits. The IME guard is not
    // here any more because {@link useFilterInput} answers nothing while a syllable is being composed,
    // so a candidate's arrows and Enter still belong to the input method.
    const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
        const mod = event.metaKey || event.ctrlKey;
        const vimNavigation = event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
        if (event.altKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault();
            cycleHistory(event.key === 'ArrowDown' ? 1 : -1);
            return;
        }
        if (event.key === 'ArrowDown' || (vimNavigation && (event.key === 'n' || event.key === 'j'))) {
            event.preventDefault();
            move(1);
            return;
        }
        if (event.key === 'ArrowUp' || (vimNavigation && (event.key === 'p' || event.key === 'k'))) {
            event.preventDefault();
            move(-1);
            return;
        }
        if (event.key === 'Tab') {
            event.preventDefault();
            switchScope();
            return;
        }
        if (mod && !event.altKey && !event.shiftKey && (event.key === 'g' || event.key === 'G')) {
            event.preventDefault();
            toggleExcerpts();
            return;
        }
        if (mod && !event.altKey && !event.shiftKey && (event.key === 'o' || event.key === 'O')) {
            event.preventDefault();
            if (scope === 'file') openAtOffset(fileRows[cursor.index] ?? fileRows[0], true);
            else {
                const row = vaultRows[cursor.index];
                // A thread has no second pane to be pushed into: `mod+o` opens it behind as it would a
                // note, and the chat app owns where it lands.
                if (row) invokeRow(row, row.kind === 'note' ? {
                    pane: true,
                    background: true,
                } : {});
            }
            return;
        }
        if (event.key !== 'Enter') return;
        // The commit is the whole gesture; leaving the default would let a keystroke that opened a
        // notice answer it a moment later.
        event.preventDefault();
        if (event.altKey && scope === 'vault') {
            insertLink();
            return;
        }
        if (event.shiftKey) {
            create();
            return;
        }
        if (scope === 'file') {
            openAtOffset(fileRows[cursor.index], mod);
            return;
        }
        invokeRow(vaultRows[cursor.index], {
            pane: mod,
        });
    };
    // The shared keyboard and ARIA contract over the prompt's own chrome, because this row keeps its
    // arrows, its vim pair and its scope switch. Escape is not taken by that contract: `useEscape`
    // above answers it on window in the capture phase, so the panel closes with the text untouched
    // before this field's handler is reached, and nothing in this panel marks itself
    // `data-owns-escape`. `escapeWhenEmpty: 'release'` says the same thing from the field's side, for
    // the keys the capture listener stands down on.
    const { field, clear } = useFilterInput({
        value: query,
        onClear: () => setQuery(''),
        onKeyDown,
        escapeWhenEmpty: 'release',
        inputRef,
    });
    const statusLine = useMemo(() => {
        if (!search.enabled) return t('omnisearch.index_off');
        if (status.phase === 'failed' && status.error) return t('omnisearch.index_failed', {
            value0: status.error,
        });
        if (status.busy || status.phase === 'indexing' || status.phase === 'loading' || status.phase === 'writing') {
            return t('omnisearch.indexing', {
                value0: status.indexed,
                value1: status.available,
            });
        }
        if (status.deferred > 0) return t('omnisearch.index_deferred', {
            value0: status.deferred,
            value1: status.indexed,
        });
        if (status.cacheFailed) return t('omnisearch.cache_failed');
        return '';
    }, [search.enabled, status]);
    const empty = !searching && !conversations.loading && !subscriptions.loading && rows === 0 && !conversations.error && !subscriptions.error;
    // The thread half of a vault search is only asked for once there is something to ask it with.
    const conversationAsked = scope === 'vault' && Boolean(debounced.trim());
    const subscriptionAsked = conversationAsked;
    const placeholder = scope === 'file' ? t('omnisearch.placeholder_file') : t('omnisearch.placeholder_vault');
    const activeRowId = rows ? `${listId}-option-${Math.min(cursor.index, rows - 1)}` : undefined;
    return createPortal(<div className="app-viewport-fixed fixed z-[var(--z-prompt)] flex items-end justify-center md:items-start md:px-4 md:pt-[11vh]">
        <div className="anim-fade absolute inset-0 bg-[var(--scrim)]" onClick={() => closeOmnisearch()} aria-hidden="true"/>

        <div ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={labelId} tabIndex={-1} className="anim-pop relative flex h-[min(84dvh,var(--app-viewport-height,100dvh))] w-full max-w-[720px] flex-col overflow-hidden rounded-t-[var(--r-2xl)] border border-b-0 border-[var(--border-default)] bg-[var(--bg-overlay)] pb-[env(safe-area-inset-bottom)] shadow-[var(--shadow-modal)] outline-none md:h-auto md:max-h-[78vh] md:rounded-[var(--r-2xl)] md:border-b md:pb-0" data-omnisearch-scope={scope}>
          <h2 id={labelId} className="sr-only">{placeholder}</h2>
          <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-3 py-2 md:px-4">
            <ScanSearch size={16} className="shrink-0 text-[var(--text-quaternary)]"/>
            <input {...field} role="combobox" aria-label={placeholder} aria-expanded="true" aria-controls={listId} aria-activedescendant={activeRowId} aria-autocomplete="list" autoComplete="off" spellCheck={false} value={query} onChange={(event) => setQuery(event.target.value)} placeholder={placeholder} className="h-9 min-w-0 flex-1 bg-transparent text-[length:var(--text-14-5)] text-[var(--text-primary)] placeholder:text-[var(--text-quaternary)] focus:outline-none"/>
            {query && (<IconButton label={t('common.clear')} size="sm" onClick={clear}>
                <X size={14}/>
              </IconButton>)}
            <span className="hidden shrink-0 rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-1.5 py-0.5 text-[length:var(--text-10-5)] text-[var(--text-tertiary)] md:inline-flex">
              {scope === 'file' ? t('omnisearch.scope_file') : t('omnisearch.scope_vault')}
            </span>
          </div>

          {statusLine && (<p role="status" className="border-b border-[var(--border-subtle)] bg-[var(--bg-inset)] px-4 py-1.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {statusLine}
            </p>)}

          <div ref={listRef} id={listId} role="listbox" aria-label={placeholder} className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {scope === 'file' && fileNoteId && (<div className={SECTION_CLASS}>
                {notes[fileNoteId]?.title || t('common.untitled_note')}
              </div>)}
            {scope === 'vault' && (<div className={SECTION_CLASS}>{t('omnisearch.category_notes')}</div>)}
            {scope === 'file' ? fileRows.map((row, index) => (<FileRowView key={`${row.offset}-${index}`} row={row} index={index} active={index === cursor.index} listId={listId} terms={terms} ignoreDiacritics={search.ignoreDiacritics} onHover={(next) => setCursor({
                        index: next,
                        fromPointer: true,
                    })} onInvoke={(pane) => openAtOffset(row, pane)}/>)) : results.map((result, index) => (<ResultRow key={`${result.id}-${index}`} result={result} index={index} active={index === cursor.index} listId={listId} terms={terms} ignoreDiacritics={search.ignoreDiacritics} showExcerpt={search.showExcerpt} onHover={(next) => setCursor((current) => current.index === next && current.fromPointer ? current : {
                        index: next,
                        fromPointer: true,
                    })} onInvoke={(item, meta) => openResult(item, {
                        pane: meta.pane,
                    })} onHold={(item) => openResult(item, {
                        pane: true,
                    })}/>))}
            {conversationAsked && (<div className={SECTION_CLASS}>{t('omnisearch.category_conversations')}</div>)}
            {conversationAsked && conversations.items.map((conversation, offset) => (<ConversationRow key={`c-${conversation.id}-${offset}`} conversation={conversation} index={results.length + offset} active={results.length + offset === cursor.index} listId={listId} terms={terms} ignoreDiacritics={search.ignoreDiacritics} onHover={(next) => setCursor((current) => current.index === next && current.fromPointer ? current : {
                        index: next,
                        fromPointer: true,
                    })} onInvoke={() => openConversation(conversation)}/>))}
            {conversationAsked && conversations.loading && (<p role="status" className="px-2.5 py-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                {t('omnisearch.conversations_searching')}
              </p>)}
            {conversationAsked && !conversations.loading && !conversations.error && !conversations.items.length && rows > 0 && (<p className="px-2.5 py-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                {t('omnisearch.conversations_none')}
              </p>)}
            {subscriptionAsked && (<div className={SECTION_CLASS}>{t('app.tabs.subscriptions')}</div>)}
            {subscriptionAsked && subscriptions.items.map((item, offset) => {
                        const index = results.length + conversations.items.length + offset;
                        return (<SubscriptionRow key={`s-${item.id}-${offset}`} item={item} index={index} active={index === cursor.index} listId={listId} terms={terms} ignoreDiacritics={search.ignoreDiacritics} onHover={(next) => setCursor((current) => current.index === next && current.fromPointer ? current : {
                                index: next,
                                fromPointer: true,
                            })} onInvoke={() => openSubscription(item)}/>);
                    })}
            {subscriptionAsked && subscriptions.loading && (<p role="status" className="px-2.5 py-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                {t('omnisearch.subscriptions_searching')}
              </p>)}
            {subscriptionAsked && !subscriptions.loading && !subscriptions.error && !subscriptions.items.length && rows > 0 && (<p className="px-2.5 py-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                {t('omnisearch.subscriptions_none')}
              </p>)}
            {empty && (<div className="px-3 py-10 text-center text-[length:var(--text-12-5)] text-[var(--text-quaternary)]">
                {query.trim() ? t('omnisearch.no_results') : t('omnisearch.type_to_search')}
                {parsed?.trash && (<p className="mt-1 text-[length:var(--text-11-5)]">{t('omnisearch.trash_hint')}</p>)}
              </div>)}
            {searching && rows > 0 && (<div className="px-3 py-2 text-center text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{t('navigation.searching')}</div>)}
          </div>

          {conversationAsked && conversations.error && (<div role="alert" className="flex items-center gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-inset)] px-4 py-1.5 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
              <span className="min-w-0 truncate">{t('omnisearch.conversations_failed')}</span>
              <span className="min-w-0 flex-1 truncate text-[var(--text-quaternary)]">{conversations.error}</span>
              <Button size="sm" variant="secondary" onClick={conversations.retry}>{t('common.retry')}</Button>
            </div>)}

          {subscriptionAsked && subscriptions.error && (<div role="alert" className="flex items-center gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-inset)] px-4 py-1.5 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
              <span className="min-w-0 truncate">{t('omnisearch.subscriptions_failed')}</span>
              <span className="min-w-0 flex-1 truncate text-[var(--text-quaternary)]">{subscriptions.error}</span>
              <Button size="sm" variant="secondary" onClick={subscriptions.retry}>{t('common.retry')}</Button>
            </div>)}

          <div className="flex items-center gap-2 border-t border-[var(--border-subtle)] px-3 py-2 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">
            {breakpoint === 'mobile' ? (<div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                <button type="button" onClick={switchScope} className="rounded-[var(--r-sm)] border border-[var(--border-subtle)] px-2 py-1">
                  {scope === 'file' ? t('omnisearch.scope_vault') : t('omnisearch.scope_file')}
                </button>
                <button type="button" onClick={create} disabled={!query.trim()} className="rounded-[var(--r-sm)] border border-[var(--border-subtle)] px-2 py-1 disabled:opacity-40">
                  {t('omnisearch.create_note')}
                </button>
                <button type="button" onClick={toggleExcerpts} className="rounded-[var(--r-sm)] border border-[var(--border-subtle)] px-2 py-1">
                  {t('omnisearch.toggle_excerpts')}
                </button>
              </div>) : (<div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1">
                <Hint keys={['↑', '↓']} label={t('omnisearch.hint_navigate')}/>
                <Hint keys={['Alt', '↑', '↓']} label={t('omnisearch.hint_history')}/>
                <Hint keys={['↵']} label={t('common.open')}/>
                <Hint keys={['Tab']} label={t('omnisearch.hint_switch')}/>
                <Hint combo="mod+enter" label={t('omnisearch.hint_new_pane')}/>
                <Hint combo="mod+o" label={t('omnisearch.hint_background')}/>
                <Hint keys={['Shift', '↵']} label={t('omnisearch.hint_create')}/>
                {search.showCreateButton && scope === 'vault' && (<span className="min-w-0 truncate">
                    {t('omnisearch.create_note_named', {
                        value0: query.trim(),
                    })}
                  </span>)}
              </div>)}
            <span className="ml-auto hidden shrink-0 md:inline-flex"><Kbd keys={['Esc']}/></span>
          </div>
        </div>
      </div>, document.body);
}
function Hint({ keys, combo, label }: {
    keys?: string[];
    combo?: string;
    label: string;
}) {
    return (<span className="flex shrink-0 items-center gap-1.5">
        <Kbd keys={keys} combo={combo}/>
        <span>{label}</span>
      </span>);
}
function FileRowView({ row, index, active, listId, terms, ignoreDiacritics, onHover, onInvoke }: {
    row: FileRow;
    index: number;
    active: boolean;
    listId: string;
    terms: readonly string[];
    ignoreDiacritics: boolean;
    onHover: (index: number) => void;
    onInvoke: (pane?: boolean) => void;
}) {
    return (<button id={`${listId}-option-${index}`} type="button" role="option" aria-selected={active} tabIndex={-1} data-index={index} onMouseEnter={() => onHover(index)} onClick={(event) => onInvoke(event.metaKey || event.ctrlKey)} className={active ? ROW_ACTIVE_CLASS : ROW_CLASS}>
        <span className="min-w-0 flex-1">
          <span className="block text-[length:var(--text-10-5)] tabular text-[var(--text-quaternary)]">
            {t('omnisearch.at_offset', {
                value0: row.offset,
            })}
          </span>
          <ExcerptBody excerpt={row.excerpt} terms={terms} ignoreDiacritics={ignoreDiacritics}/>
        </span>
      </button>);
}
async function buildFileRows(query: ParsedOmnisearchQuery, noteId: string, ignoreDiacritics: boolean): Promise<FileRow[]> {
    const body = await omnisearchIndexer.resolveBody(docIdForNote(noteId));
    const terms = [...query.terms, ...query.exact];
    if (!body || !terms.length) return [];
    const matches = findMatches(body, terms, {
        ignoreDiacritics,
    });
    return groupOffsets(matches).slice(0, 80).map((offset) => {
        const term = matches.find((match) => match.offset === offset)?.term ?? terms[0]!;
        return {
            offset,
            length: term.length,
            // No before/after override: groupOffsets() swallows every match inside the default window,
            // so the row has to render that same window or a swallowed match becomes unreachable.
            excerpt: buildExcerpt(body, offset, {
                ignoreDiacritics,
                keepLineReturns: true,
                plainText: false,
                terms,
            }),
        };
    });
}
