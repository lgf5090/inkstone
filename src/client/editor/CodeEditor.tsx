import { useEffect, useRef, useState } from 'react';
import { Annotation, Compartment, EditorSelection, EditorState, Prec, type Extension } from '@codemirror/state';
import { EditorView, drawSelection, dropCursor, keymap, placeholder as placeholderExt, rectangularSelection, } from '@codemirror/view';
import { foldGutter, indentOnInput, indentUnit, } from '@codemirror/language';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { search, searchKeymap } from '@codemirror/search';
import { acceptCompletion, autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, } from '@codemirror/autocomplete';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import type { EditorSettings } from '@shared/types';
import { cn } from '../lib/cn';
import { useThemeDark } from '../lib/hooks';
import { editorTheme } from './theme';
import { leaveEditor } from './exit';
import { focusModePlugin, markdownDecorations, setFocusMode, typewriterPlugin } from './decorations';
import { codeFenceSource, emojiSource, containerDirectiveSource, slashCommandSource, tagSource, wikiLinkSource, type CompletionSources } from './completion';
import { taskFieldSource } from './task-completion';
import { pasteExtension, type PasteHandlers } from './paste';
import { completeCodeFenceOnEnter, completeColonFenceOnEnter, getActiveEditorView, setActiveEditorView, smartEnter, tableTab } from './commands';
import { outlinerChrome, outlinerEnter, outlinerFoldSupport, outlinerNoteLine, outlinerOptionsChanged, outlinerOptionsFrom, outlinerShiftTab, outlinerTab } from './outliner';
import { createDraggerHost, draggerExtensions, draggerOptionsChanged, draggerPaintKey, DraggerBlockMenuAt, DRAGGER_HANDLE_CLASS, isTouchPointer, type DraggerBlockMenuRequest } from './dragger';
import { editorKeymap } from './shortcuts';
import { liveBlockContextMenu, liveLinkGesture, livePreview } from './live-preview';
// Aliased: the prop that carries the reader's switch is named for what it turns on.
import { templaterHighlight as templaterHighlightExt } from './templater';
import { templaterCompletion, type TemplaterScriptSource } from './templater-completion';
import { tabCompletionExtension, type TabCompletionOptions } from './tab-completion';
import { DEFAULT_SETTINGS } from '@shared/constants';
import { linkHoverExtension, linkHoverFacet } from './link-hover-plugin';
import { runRenderedLinkGesture, runSourceLinkGesture } from '../features/links/use-link-editor';
import { registerLinkEditorNote } from '../features/links/store';
import type { EditorContext } from '../features/workspace/context-menu/types';
import { detectEditorContext } from '../features/workspace/context-menu/detect-editor';
import { takePendingEditorCursor } from '../store/new-note';
import { useUi } from '../store/ui';
import { WikiLinkHoverCard } from '../features/preview/wiki-link-hover-card';
import { useLinkHoverHost } from '../features/preview/link-hover-host';
import { TagContextMenuAt, tagMenuRequestFrom, type TagMenuRequest } from '../features/tags/TagContextMenuAt';
import { useLongPress } from '../features/workspace/context-menu/use-long-press';
import { quotedHighlight } from './quoted-highlight';
import { wrapAwareLineNumbers } from './wrap-line-numbers';
import type { Heading } from '../lib/markdown/renderer';
import { t } from "../lib/i18n";

const externalValueUpdate = Annotation.define<boolean>();
const LARGE_DOC_EMIT_CHARS = 64_000;
const LARGE_DOC_EMIT_DELAY_MS = 80;
export interface EditorSelectionInfo {
    from: number;
    to: number;
    text: string;
    /** The selection's box in viewport coordinates, for a toolbar that has to sit above it. */
    rect: { top: number; left: number; width: number; height: number };
}
export interface CodeEditorProps {
    value: string;
    live?: boolean;
    noteId?: string;
    noteTitle?: string;
    onHeadings?: (headings: Heading[]) => void;
    onChange: (value: string) => void;
    settings: EditorSettings;
    sources: CompletionSources;
    handlers: PasteHandlers;
    onReady?: (view: EditorView | null) => void;
    onScroll?: (view: EditorView) => void;
    onCursorLine?: (line: number) => void;
    /**
     * The current selection, or null when it collapsed, the document changed, or the view lost the
     * pointer. The host uses it to float an action bar over the words it can act on.
     */
    onSelectionChange?: (selection: EditorSelectionInfo | null) => void;
    /** Ask the host to open the note's context menu at a pointer position. */
    onRequestContextMenu?: (request: { x: number; y: number; editor: EditorContext }) => void;
    /** The reader typed the Quick Ask trigger at the start of an empty line. */
    quickAskTrigger?: string;
    onQuickAskTrigger?: (payload: { from: number; to: number; whole: string; rect: { top: number, left: number } }) => void;
    /**
     * Mark Templater tags — `<% … %>` — as template code rather than prose.
     *
     * The caller decides, because the answer is a reader's setting and this component has no view of the
     * settings store: the note editor passes the desktop or mobile switch, and a surface that is not editing
     * a note's body (the canvas) leaves it off.
     */
    templaterHighlight?: boolean;
    /**
     * How much the template completions may say about themselves — the reader's `intellisenseRender` level.
     *
     * A string rather than the setting object because this component owns no view of the settings store.
     */
    templaterIntellisenseRender?: string;
    /** The reader's own scripts, for the `tp.user` chain. Absent means that chain completes nothing. */
    templaterUserScripts?: TemplaterScriptSource;
    /** Inline Tab completion, when the reader has switched it on. */
    tabCompletion?: TabCompletionOptions;
    placeholder?: string;
    /** Previewing a note that cannot be edited, such as one sitting in the trash. */
    readOnly?: boolean;
    className?: string;
}
export function DeferredCodeEditor({ visible, ...props }: CodeEditorProps & { visible: boolean }) {
    const [initialized, setInitialized] = useState(visible);
    useEffect(() => {
        if (visible) setInitialized(true);
    }, [visible]);
    // Preserve undo history across mode changes once editing has started.
    return visible || initialized ? <CodeEditor {...props}/> : null;
}
export function CodeEditor({ value, live = false, noteId, noteTitle = '', onHeadings, onChange, settings, sources, handlers, onReady, onScroll, onCursorLine, onSelectionChange, onRequestContextMenu, quickAskTrigger, onQuickAskTrigger, templaterHighlight = false, templaterIntellisenseRender = DEFAULT_SETTINGS.templater.intellisenseRender, templaterUserScripts, tabCompletion, placeholder = t("editor.start_writing"), readOnly = false, className, }: CodeEditorProps) {
    const hostRef = useRef<HTMLDivElement>(null);
    const [tagMenu, setTagMenu] = useState<TagMenuRequest | null>(null);
    const [blockMenu, setBlockMenu] = useState<DraggerBlockMenuRequest | null>(null);
    const tagMenuRef = useRef<(request: TagMenuRequest | null) => void>(() => {});
    tagMenuRef.current = setTagMenu;
    const viewRef = useRef<EditorView | null>(null);
    const emittedRef = useRef<string | null>(null);
    const pendingEmitRef = useRef<{ view: EditorView; timer: number } | null>(null);

    const cbRef = useRef({ onChange, onScroll, onCursorLine, onSelectionChange, sources, handlers, onHeadings, noteTitle, onRequestContextMenu, quickAskTrigger, onQuickAskTrigger, templaterHighlight, templaterIntellisenseRender, templaterUserScripts });
    cbRef.current = { onChange, onScroll, onCursorLine, onSelectionChange, sources, handlers, onHeadings, noteTitle, onRequestContextMenu, quickAskTrigger, onQuickAskTrigger, templaterHighlight, templaterIntellisenseRender, templaterUserScripts };
    const { hover, handlePin } = useLinkHoverHost(noteId ?? null);
    const longPress = useLongPress((point, target) => {
        // A long press on a handle is the phone's version of right-clicking it: the block's own menu,
        // not the note's.
        const handle = target.closest<HTMLElement>(`.${DRAGGER_HANDLE_CLASS}`);
        if (handle) {
            const startLine = Number(handle.getAttribute('data-block-start'));
            const view = viewRef.current;
            if (view && Number.isInteger(startLine) && startLine > 0) setBlockMenu({ view, line: startLine, ...point });
            return;
        }
        const tag = tagMenuRequestFrom(target, point.x, point.y);
        if (tag) {
            tagMenuRef.current(tag);
            return;
        }
        const view = viewRef.current;
        const ask = cbRef.current.onRequestContextMenu;
        if (!view || !ask) return;
        const pos = view.posAtCoords(point) ?? view.state.selection.main.head;
        ask({ x: point.x, y: point.y, editor: detectEditorContext(view.state, pos) });
    }, {
        // While drag mode holds the finger, the dragger answers the press and the note's menu keeps
        // out of the way.
        enabled: () => !(isTouchPointer() && useUi.getState().draggerDragMode),
    });
    const dark = useThemeDark();
    const hoverRef = useRef({ propose: hover.propose, card: hover.card, hideNow: hover.hideNow });
    hoverRef.current = { propose: hover.propose, card: hover.card, hideNow: hover.hideNow };

    const longPressRef = useRef(longPress);
    longPressRef.current = longPress;
    // One menu for both places a right-click can land: the editor's own DOM answers through
    // `domEventHandlers`, and a rendered block — which swallows event forwarding and whose pixels are
    // not characters — asks us directly with the source line it was rendered from.
    const contextMenuRef = useRef<(event: MouseEvent, view: EditorView, lineStart?: number) => boolean>(() => false);
    contextMenuRef.current = (event, view, lineStart) => {
        // A tag keeps its own menu: it is the one span the source editor decorates with a datum, and
        // the menu that reads that datum is already wired on both panes.
        const request = tagMenuRequestFrom(event.target, event.clientX, event.clientY);
        if (request) {
            event.preventDefault();
            tagMenuRef.current(request);
            return true;
        }
        const ask = cbRef.current.onRequestContextMenu;
        if (!ask) return false;
        if (longPressRef.current.justLongPressed()) return false;
        event.preventDefault();
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? lineStart ?? view.state.selection.main.head;
        ask({ x: event.clientX, y: event.clientY, editor: detectEditorContext(view.state, pos) });
        return true;
    };
    const liveCompartment = useRef(new Compartment());
    const linkRef = useRef({ settings, noteId });
    linkRef.current = { settings, noteId };
    const linkGestureRef = useRef<(event: MouseEvent, view: EditorView, target: HTMLElement, kind: 'click' | 'dblclick') => boolean>(() => false);
    linkGestureRef.current = (event, view, target, kind) => {
        const current = linkRef.current;
        if (!current.noteId) return false;
        return runRenderedLinkGesture(event, view, target, kind, current.settings, current.noteId);
    };
    const lineNumbersCompartment = useRef(new Compartment());
    const readOnlyCompartment = useRef(new Compartment());
    const blockMenuRef = useRef<(request: DraggerBlockMenuRequest | null) => void>(() => {});
    blockMenuRef.current = setBlockMenu;
    const draggerHost = useRef(createDraggerHost((view, line, point) => blockMenuRef.current({ view, line, ...point })));
    const appliedDraggerPaint = useRef(draggerPaintKey(settings));
    const tabSizeCompartment = useRef(new Compartment());
    const tabCompletionCompartment = useRef(new Compartment());
    const tabCompletionRef = useRef(tabCompletion);
    tabCompletionRef.current = tabCompletion;
    const placeholderCompartment = useRef(new Compartment());
    const outlinerFoldCompartment = useRef(new Compartment());
    const templaterCompartment = useRef(new Compartment());
    const outlinerRef = useRef(settings);
    outlinerRef.current = settings;
    const configuredDisplay = useRef({ live, lineNumbers: settings.lineNumbers });
    const triggerPrefix = useRef('');

    useEffect(() => {
        const host = hostRef.current;
        if (!host)
            return;
        const emitDocument = (target: EditorView) => {
            const next = target.state.doc.toString();
            emittedRef.current = next;
            cbRef.current.onChange(next);
        };
        const flushPendingEmit = (target?: EditorView) => {
            const pending = pendingEmitRef.current;
            if (!pending) return;
            window.clearTimeout(pending.timer);
            pendingEmitRef.current = null;
            emitDocument(target ?? pending.view);
        };
        const scheduleDocumentEmit = (target: EditorView) => {
            if (target.state.doc.length <= LARGE_DOC_EMIT_CHARS) {
                const pending = pendingEmitRef.current;
                if (pending) {
                    window.clearTimeout(pending.timer);
                    pendingEmitRef.current = null;
                }
                emitDocument(target);
                return;
            }
            const pending = pendingEmitRef.current;
            if (pending) {
                pending.view = target;
                return;
            }
            const timer = window.setTimeout(() => {
                const current = pendingEmitRef.current;
                pendingEmitRef.current = null;
                if (current) emitDocument(current.view);
            }, LARGE_DOC_EMIT_DELAY_MS);
            pendingEmitRef.current = { view: target, timer };
        };
        const extensions: Extension[] = [
            history(),
            drawSelection(),
            dropCursor(),
            rectangularSelection(),
            closeBrackets(),
            indentOnInput(),
            tabSizeCompartment.current.of(indentUnit.of(' '.repeat(settings.tabSize))),
            EditorState.allowMultipleSelections.of(true),
            EditorView.lineWrapping,
            placeholderCompartment.current.of([
                placeholderExt(placeholder),
                EditorView.contentAttributes.of({ 'aria-label': t("editor.content_label") }),
            ]),
            search({ top: true }),
            autocompletion({
                override: [

                    slashCommandSource,
                    wikiLinkSource(() => cbRef.current.sources),
                    tagSource(() => cbRef.current.sources),
                    codeFenceSource,
                    containerDirectiveSource,
                    emojiSource,
                    taskFieldSource,
                    templaterCompletion({ intellisenseRender: () => cbRef.current.templaterIntellisenseRender, userScripts: cbRef.current.templaterUserScripts ?? undefined }),
                ],
                activateOnTyping: true,
                closeOnBlur: true,
                maxRenderedOptions: 24,
                icons: false,
            }),
            markdown({
                base: markdownLanguage,
                addKeymap: false,
            }),
            readOnlyCompartment.current.of([
                EditorState.readOnly.of(readOnly),
                EditorView.editable.of(!readOnly),
            ]),
            editorTheme(),
            markdownDecorations,
            quotedHighlight,
            templaterCompartment.current.of(templaterHighlightExt({ enabled: () => cbRef.current.templaterHighlight })),
            tabCompletionCompartment.current.of(tabCompletionRef.current?.enabled ? tabCompletionExtension(tabCompletionRef.current) : []),
            liveCompartment.current.of(live ? livePreview((headings) => cbRef.current.onHeadings?.(headings), () => cbRef.current.noteTitle) : []),
            focusModePlugin,
            typewriterPlugin,
            // Ahead of the markdown language on purpose: `@codemirror/lang-markdown` installs its own
            // paste handler that wraps a selected run with a pasted address, and the first handler that
            // claims the event wins. Without this the editor's paste rules would never see a selection.
            Prec.high(pasteExtension(cbRef.current.handlers)),
            keymap.of([
                { key: 'Enter', run: (view) => completeCodeFenceOnEnter(view) || completeColonFenceOnEnter(view) || (outlinerRef.current.outliner && outlinerEnter(view)) || smartEnter(view) },
                { key: 'Shift-Enter', run: (view) => outlinerRef.current.outliner && outlinerNoteLine(view) },
                { key: 'Tab', run: (view) => acceptCompletion(view) || tableTab(view) || (outlinerRef.current.outliner && outlinerTab(view)) },
                { key: 'Shift-Tab', run: (view) => outlinerRef.current.outliner && outlinerShiftTab(view) },
                ...editorKeymap,
            ]),
            keymap.of([...closeBracketsKeymap, ...completionKeymap, ...searchKeymap, ...historyKeymap]),
            keymap.of([{ key: 'Escape', run: leaveEditor }]),
            keymap.of(defaultKeymap),
            keymap.of([indentWithTab]),
            lineNumbersCompartment.current.of(
                settings.lineNumbers && !live
                    ? [wrapAwareLineNumbers(), foldGutter()]
                    : [],
            ),
            EditorView.updateListener.of((update) => {
                const external = update.transactions.some((transaction) => transaction.annotation(externalValueUpdate));
                if (update.docChanged && !external) {
                    // The old range no longer describes the same words. Hiding the bar is more honest than
                    // moving it over text the reader did not select.
                    cbRef.current.onSelectionChange?.(null);
                    const trigger = cbRef.current.quickAskTrigger;
                    const ask = cbRef.current.onQuickAskTrigger;
                    if (trigger && ask && update.transactions.some((transaction) => transaction.isUserEvent('input.type'))) {
                        const head = update.state.selection.main.head;
                        const line = update.state.doc.lineAt(head);
                        const before = update.state.sliceDoc(line.from, head);
                        if (before === trigger) {
                            const coords = update.view.coordsAtPos(head);
                            const whole = update.state.doc.toString();
                            update.view.dispatch({ changes: { from: line.from, to: head, insert: '' } });
                            ask({
                                from: line.from,
                                to: line.from,
                                whole: whole.replace(trigger, ''),
                                rect: { top: coords?.top ?? 0, left: coords?.left ?? 0 },
                            });
                        }
                    }
                    scheduleDocumentEmit(update.view);
                }
                if (update.selectionSet) {
                    if (cbRef.current.onCursorLine) {
                        const line = update.state.doc.lineAt(update.state.selection.main.head).number;
                        cbRef.current.onCursorLine(line);
                    }
                    const report = cbRef.current.onSelectionChange;
                    if (report) {
                        const range = update.state.selection.main;
                        if (range.empty) {
                            report(null);
                        } else {
                            const head = update.view.coordsAtPos(range.from);
                            const tail = update.view.coordsAtPos(range.to);
                            report(head && tail
                                ? {
                                    from: range.from,
                                    to: range.to,
                                    text: update.state.doc.sliceString(range.from, range.to),
                                    rect: {
                                        top: Math.min(head.top, tail.top),
                                        left: Math.min(head.left, tail.left),
                                        width: Math.max(head.right, tail.right) - Math.min(head.left, tail.left),
                                        height: Math.max(head.bottom, tail.bottom) - Math.min(head.top, tail.top),
                                    },
                                }
                                : null);
                        }
                    }
                }
            }),
            EditorView.domEventHandlers({
                scroll(_event, view) {
                    // A bar pinned to a selection scrolls away from it; the reader selects again when they
                    // stop moving.
                    cbRef.current.onSelectionChange?.(null);
                    cbRef.current.onScroll?.(view);
                },
                blur(_event, view) {
                    flushPendingEmit(view);
                    cbRef.current.onSelectionChange?.(null);
                },
                contextmenu(event, view) {
                    return contextMenuRef.current(event, view);
                },
                click(event, view) {
                    const current = linkRef.current;
                    if (current.noteId) runSourceLinkGesture(event, view, 'click', current.settings, current.noteId);
                    return false;
                },
                dblclick(event, view) {
                    const current = linkRef.current;
                    if (current.noteId) runSourceLinkGesture(event, view, 'dblclick', current.settings, current.noteId);
                    return false;
                },
            }),
            liveBlockContextMenu.of((event, view, lineStart) => {
                contextMenuRef.current(event, view, lineStart);
            }),
            liveLinkGesture.of((event, view, target, kind) => linkGestureRef.current(event, view, target, kind)),
            linkHoverExtension(),
            outlinerFoldCompartment.current.of(outlinerFoldSupport),
            ...outlinerChrome(() => outlinerOptionsFrom(outlinerRef.current)),
            draggerExtensions(draggerHost.current),
            linkHoverFacet.of({
                propose: (link, options) => hoverRef.current.propose(link, options),
                hide: () => {
                    if (!hoverRef.current.card)
                        return false;
                    hoverRef.current.hideNow();
                    return true;
                },
            }),
        ];
        const view = new EditorView({
            state: EditorState.create({ doc: value, extensions }),
            parent: host,
        });
        view.contentDOM.spellcheck = settings.spellcheck;
        /**
         * The trigger never becomes text.
         *
         * Removing it after the fact raced the host's `value` prop: the editor removed the sigil, React
         * re-applied the content it still held, and the reader saw the trigger sitting under the panel they
         * had just opened. A capturing listener runs before CodeMirror's own input handling, so the
         * character is refused before the document — or the host's copy of it — ever contains it.
         */
        const onTriggerInput = (event: Event): void => {
            const input = event as InputEvent
            if (input.inputType !== 'insertText' || input.isComposing) return
            const trigger = cbRef.current.quickAskTrigger
            const ask = cbRef.current.onQuickAskTrigger
            if (!trigger || !ask) return
            const selection = view.state.selection.main
            if (!selection.empty) return
            const before = view.state.sliceDoc(view.state.doc.lineAt(selection.head).from, selection.head)
            if (before !== '') return
            const typed = `${triggerPrefix.current}${input.data ?? ''}`
            if (!trigger.startsWith(typed)) {
                triggerPrefix.current = ''
                return
            }
            event.preventDefault()
            event.stopImmediatePropagation()
            if (typed !== trigger) {
                triggerPrefix.current = typed
                return
            }
            triggerPrefix.current = ''
            const coords = view.coordsAtPos(selection.head)
            ask({
                from: selection.head,
                to: selection.head,
                whole: view.state.doc.toString(),
                rect: { top: coords?.top ?? 0, left: coords?.left ?? 0 },
            })
        }
        view.contentDOM.addEventListener('beforeinput', onTriggerInput, true)
        const clearTriggerPrefix = (): void => { triggerPrefix.current = '' }
        view.contentDOM.addEventListener('blur', clearTriggerPrefix)
        viewRef.current = view;
        setActiveEditorView(view);
        if (noteId)
            registerLinkEditorNote(view, noteId);
        const pendingCursor = noteId ? takePendingEditorCursor(noteId) : null;
        if (pendingCursor !== null) {
            view.dispatch({
                selection: EditorSelection.cursor(Math.min(pendingCursor, view.state.doc.length)),
                scrollIntoView: true,
            });
        }
        onReady?.(view);
        const flushOnPageHide = () => { flushPendingEmit(view); };
        window.addEventListener('pagehide', flushOnPageHide);
        return () => {
            window.removeEventListener('pagehide', flushOnPageHide);
            flushPendingEmit(view);
            view.contentDOM.removeEventListener('beforeinput', onTriggerInput, true)
            view.contentDOM.removeEventListener('blur', clearTriggerPrefix)
            onReady?.(null);
            // Only the view that registered may unregister itself: a second editor mounted over this
            // one (a pinned window, a mode switch) owns the cursor now, and clearing it here would
            // leave the show's start key with no view to read.
            if (getActiveEditorView() === view)
                setActiveEditorView(null);
            view.destroy();
            viewRef.current = null;
        };
    }, []);

    useEffect(() => {
        const view = viewRef.current;
        if (!view) return;
        if (configuredDisplay.current.live === live && configuredDisplay.current.lineNumbers === settings.lineNumbers)
            return;
        configuredDisplay.current = { live, lineNumbers: settings.lineNumbers };
        view.dispatch({
            effects: lineNumbersCompartment.current.reconfigure(
                settings.lineNumbers && !live
                    ? [wrapAwareLineNumbers(), foldGutter()]
                    : [],
            ),
        });
        view.dispatch({ effects: liveCompartment.current.reconfigure(live ? livePreview((headings) => cbRef.current.onHeadings?.(headings), () => cbRef.current.noteTitle) : []) });
    }, [settings.lineNumbers, live]);

    useEffect(() => {
        const view = viewRef.current;
        if (!view) return;
        view.dispatch({
            effects: readOnlyCompartment.current.reconfigure([
                EditorState.readOnly.of(readOnly),
                EditorView.editable.of(!readOnly),
            ]),
        });
    }, [readOnly]);

    useEffect(() => {
        const view = viewRef.current;
        if (!view) return;
        view.dispatch({
            effects: tabSizeCompartment.current.reconfigure(
                indentUnit.of(' '.repeat(settings.tabSize)),
            ),
        });
    }, [settings.tabSize]);


    const outlinerFoldOn = useRef(settings.outliner);
    useEffect(() => {
        const view = viewRef.current;
        if (!view || outlinerFoldOn.current === settings.outliner) return;
        outlinerFoldOn.current = settings.outliner;
        view.dispatch({ effects: outlinerFoldCompartment.current.reconfigure(settings.outliner ? outlinerFoldSupport : []) });
    }, [settings.outliner]);

    const templaterOn = useRef(templaterHighlight);
    useEffect(() => {
        const view = viewRef.current;
        // Reconfigure rather than wait for a keystroke: the reader who turns this switch over in the
        // settings panel is looking at a note they are not typing in, and marks that appear only once they
        // press a key are marks the switch looks like it ignored.
        if (!view || templaterOn.current === templaterHighlight) return;
        templaterOn.current = templaterHighlight;
        view.dispatch({ effects: templaterCompartment.current.reconfigure(templaterHighlightExt({ enabled: () => cbRef.current.templaterHighlight })) });
    }, [templaterHighlight]);

    const tabCompletionKey = tabCompletion ? `${tabCompletion.enabled}|${tabCompletion.modelId ?? ''}|${tabCompletion.constraint ?? ''}` : 'off';
    const tabCompletionKeyRef = useRef(tabCompletionKey);
    useEffect(() => {
        const view = viewRef.current;
        if (!view || tabCompletionKeyRef.current === tabCompletionKey) return;
        tabCompletionKeyRef.current = tabCompletionKey;
        view.dispatch({
            effects: tabCompletionCompartment.current.reconfigure(
                tabCompletion?.enabled ? tabCompletionExtension(tabCompletion) : [],
            ),
        });
    }, [tabCompletion, tabCompletionKey]);

    const outlinerPaint = useRef(JSON.stringify(outlinerOptionsFrom(settings)));
    useEffect(() => {
        const view = viewRef.current;
        if (!view) return;
        const next = JSON.stringify(outlinerOptionsFrom(settings));
        if (outlinerPaint.current === next) return;
        outlinerPaint.current = next;
        view.dispatch({ effects: outlinerOptionsChanged.of(null) });
    }, [settings]);

    // The grip box is painted from these settings, and no document change announces them.
    useEffect(() => {
        const view = viewRef.current;
        const next = draggerPaintKey(settings);
        if (!view || next === appliedDraggerPaint.current) return;
        appliedDraggerPaint.current = next;
        view.dispatch({ effects: draggerOptionsChanged.of(null) });
    }, [settings]);

    useEffect(() => {
        const view = viewRef.current;
        if (!view) return;
        view.dispatch({
            effects: placeholderCompartment.current.reconfigure([
                placeholderExt(placeholder),
                EditorView.contentAttributes.of({ 'aria-label': t("editor.content_label") }),
            ]),
        });
    }, [placeholder]);

    useEffect(() => {
        const view = viewRef.current;
        if (!view)
            return;
        // The store echoes back the text this editor just emitted; reading the whole document to
        // discover that would copy it once more on every keystroke.
        if (value === emittedRef.current)
            return;
        const current = view.state.doc.toString();
        if (current === value)
            return;
        view.dispatch({
            changes: { from: 0, to: current.length, insert: value },
            selection: { anchor: Math.min(view.state.selection.main.anchor, value.length) },
            annotations: externalValueUpdate.of(true),
        });
        emittedRef.current = value;
    }, [value]);

    useEffect(() => {
        const content = viewRef.current?.contentDOM;
        if (content)
            content.spellcheck = settings.spellcheck;
    }, [settings.spellcheck]);

    useEffect(() => {
        viewRef.current?.dispatch({ effects: setFocusMode.of(settings.focusMode) });
    }, [settings.focusMode]);
    return (<>
      <div ref={hostRef} {...longPress.handlers} className={cn('ink-editor', className)} data-live={live} data-readonly={readOnly ? 'true' : undefined} data-family={settings.fontFamily} data-focus-mode={settings.focusMode} data-typewriter={settings.typewriter}/>
      <TagContextMenuAt request={tagMenu} onClose={() => setTagMenu(null)}/>
      <DraggerBlockMenuAt request={blockMenu} settings={settings} onClose={() => setBlockMenu(null)}/>
      {hover.card && (<WikiLinkHoverCard card={hover.card} path={hover.card.noteId ? [hover.card.noteId] : []} depth={1} dark={dark} onClose={hover.hideNow} onEnter={hover.clearPendingHide} onLeave={hover.armHide} onPin={handlePin}/>)}
    </>);
}
