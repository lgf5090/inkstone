import { EditorSelection, type ChangeSpec, type EditorState, type StateCommand, type TransactionSpec } from '@codemirror/state'
import type { Command, EditorView } from '@codemirror/view';
import { tickTaskLines } from './task-tick';
import { t } from "../lib/i18n";
import { markdownToMindmapOutline } from '../lib/markdown/mindmap/outline';
import { interpolateNewNoteTemplate } from '@shared/note-template-render';
import { enclosingFence } from '../lib/markdown/fence-edit';
import { parseFenceInfo } from '../lib/markdown/fence-info';
import { CODE_FORMAT_FAILURE_MESSAGES, formatCodeResult } from '../lib/markdown/code-formatter';
import { MEDIA_BLOCK_DEFAULTS } from '../lib/markdown/media-layout';
import type { MediaBlockOptions } from '../lib/markdown/media-layout';
import { editUnwrapBlock, editWrapLines, findMediaBlockAt, mediaBlockSkeleton } from '../lib/markdown/media-layout-source';
import type { MediaEdit } from '../lib/markdown/media-layout-source';
import { useSession } from '../store/session';
import { useNotes } from '../store/notes';
import { useUi } from '../store/ui';
import { insertPrefix, longestCharacterRun, selectedLineBounds } from './commands-core'
export * from './commands-core'

export const insertTag = insertPrefix('#', { suggest: true });

export const insertBlockId: StateCommand = ({ state, dispatch }) => {
    const range = state.selection.main;
    const position = range.to;
    const prefix = position > 0 && !/\s/.test(state.sliceDoc(position - 1, position)) ? ' ' : '';
    const insert = `${prefix}^`;
    dispatch(state.update({
        changes: { from: position, insert },
        selection: EditorSelection.cursor(position + insert.length),
        scrollIntoView: true,
        userEvent: 'input.insert',
    }));
    return true;
};

export const insertFootnote: StateCommand = ({ state, dispatch }) => {
    const source = state.doc.toString();
    let number = 1;
    while (source.includes(`[^${number}]`))
        number++;
    const reference = `[^${number}]`;
    const separator = source.length === 0 ? '\n\n' : source.endsWith('\n\n') ? '' : source.endsWith('\n') ? '\n' : '\n\n';
    const definition = `${separator}[^${number}]: `;
    const position = state.selection.main.to;
    const changes: ChangeSpec[] = [
        { from: position, insert: reference },
        { from: state.doc.length, insert: definition },
    ];
    const definitionStart = state.doc.length + definition.length + (position === state.doc.length ? reference.length : 0);
    dispatch(state.update({
        changes,
        selection: EditorSelection.cursor(definitionStart),
        scrollIntoView: true,
        userEvent: 'input.insert',
    }));
    return true;
};

export function insertDiagramCode(opening: string, body: string): StateCommand {
    return insertWrappedBlock(opening, '```', body);
}

export const insertMindmapFromOutline: StateCommand = ({ state, dispatch }) => {
    const range = state.selection.main;
    const source = range.empty ? state.doc.toString() : state.sliceDoc(range.from, range.to);
    const outline = markdownToMindmapOutline(source);
    if (outline === null)
        return false;
    const insert = `\`\`\`mindmap\n${outline}\n\`\`\`\n`;
    dispatch(state.update({
        changes: { from: range.from, to: range.to, insert },
        selection: EditorSelection.cursor(range.from + insert.length),
        scrollIntoView: true,
        userEvent: 'input.insert',
    }));
    return true;
};

export function generateMindmapFromOutline(view: EditorView): boolean {
    if (insertMindmapFromOutline(view))
        return true;
    useUi.getState().toast({ title: t('workspace.mindmap_from_outline_empty'), tone: 'warning' });
    return false;
}

export function formatCodeBlock(view: EditorView): boolean {
    const state = view.state;
    const cursorLine = state.doc.lineAt(state.selection.main.head);
    const fence = enclosingFence(state.doc.toString(), cursorLine.number - 1, []);
    if (!fence) {
        useUi.getState().toast({ title: t('command.format_code_block_outside'), tone: 'warning' });
        return false;
    }
    const settings = useSession.getState().settings;
    const result = formatCodeResult(fence.body, parseFenceInfo(fence.info).language, {
        tabSize: settings.editor.tabSize,
        sqlKeywordCase: settings.editor.codeFormatKeywordCase,
    });
    if (!result.ok) {
        useUi.getState().toast({ title: t(CODE_FORMAT_FAILURE_MESSAGES[result.reason ?? 'failed']), tone: 'warning' });
        return true;
    }
    // The body was read back without the fence's own run of spaces, so it goes back with them re-added:
    // a block inside a list item has to stay inside it.
    const body = result.text.split('\n').map((text) => (text.length > 0 ? `${fence.indent}${text}` : text)).join('\n');
    const from = state.doc.line(Math.min(fence.line + 2, state.doc.lines)).from;
    const to = fence.closing === -1 ? state.doc.length : state.doc.line(fence.closing + 1).from;
    if (to < from)
        return true;
    // The range runs up to the start of the closing fence, so it ends in a line break the new body has to
    // hand back — otherwise the last line of the block swallows the ``` that closed it.
    const replaced = state.sliceDoc(from, to);
    const insert = body.length > 0 && replaced.endsWith('\n') ? `${body}\n` : body;
    view.dispatch(state.update({
        changes: { from, to, insert },
        selection: EditorSelection.cursor(from),
        scrollIntoView: true,
        userEvent: 'input.format',
    }));
    return true;
}

export const insertMathBlock: StateCommand = ({ state, dispatch }) => {
    const changes = state.changeByRange((range) => {
        const selected = state.sliceDoc(range.from, range.to);
        const before = state.sliceDoc(0, range.from);
        const after = state.sliceDoc(range.to);
        const prefix = before.length === 0 || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
        const suffix = after.length === 0 || after.startsWith('\n') ? '\n' : '\n\n';
        const insert = `${prefix}$$\n${selected}\n$$${suffix}`;
        const contentStart = range.from + prefix.length + 3;
        return {
            changes: { from: range.from, to: range.to, insert },
            range: selected
                ? EditorSelection.range(contentStart, contentStart + selected.length)
                : EditorSelection.cursor(contentStart),
        };
    });
    dispatch(state.update(changes, { scrollIntoView: true, userEvent: 'input.insert' }));
    return true;
};

export const insertCallout: StateCommand = ({ state, dispatch }) => {
    const range = state.selection.main;
    const selected = state.sliceDoc(range.from, range.to);
    const body = selected ? selected.split('\n').map((line) => `> ${line}`).join('\n') : '> ';
    const insert = `> [!NOTE]\n${body}`;
    dispatch(state.update({
        changes: { from: range.from, to: range.to, insert },
        selection: EditorSelection.cursor(range.from + insert.length),
        scrollIntoView: true,
        userEvent: 'input.insert',
    }));
    return true;
};

export const insertDetails: StateCommand = (target) => insertWrappedBlock(
    '::: details []',
    ':::',
    '',
    '::: details ['.length,
)(target);

export const insertTabs: StateCommand = ({ state, dispatch }) => {
    const range = state.selection.main;
    const selected = state.sliceDoc(range.from, range.to);
    const firstContent = selected ? `\n${selected}` : '';
    const insert = `:::: tabs\n::: tab-item ${t("editor.tab_1")}${firstContent}\n\n:::\n::: tab-item ${t("editor.tab_2")}\n\n:::\n::::\n`;
    const cursor = selected
        ? range.from + insert.indexOf(selected) + selected.length
        : range.from + insert.indexOf(t("editor.tab_1"));
    dispatch(state.update({
        changes: { from: range.from, to: range.to, insert },
        selection: selected
            ? EditorSelection.cursor(cursor)
            : EditorSelection.range(cursor, cursor + t("editor.tab_1").length),
        scrollIntoView: true,
        userEvent: 'input.insert',
    }));
    return true;
};

export const insertColumns: StateCommand = ({ state, dispatch }) => {
    const range = state.selection.main;
    const selected = state.sliceDoc(range.from, range.to);
    const first = selected || t("editor.column_1");
    const insert = `::: cols\n${first}\n::\n${t("editor.column_2")}\n:::\n`;
    const cursor = range.from + '::: cols\n'.length;
    dispatch(state.update({
        changes: { from: range.from, to: range.to, insert },
        selection: EditorSelection.range(cursor, cursor + first.length),
        scrollIntoView: true,
        userEvent: 'input.insert',
    }));
    return true;
};

export const insertTimeline: StateCommand = ({ state, dispatch }) => {
    const range = state.selection.main;
    const selected = state.sliceDoc(range.from, range.to);
    const placeholder = t('editor.timeline_node');
    const bodies = selected.trim() ? selected.split('\n').map((line) => line.trim()).filter(Boolean) : [];
    const nodes = (bodies.length ? bodies : [placeholder, placeholder])
        .map((line, index) => `${index === 0 ? ':: [done] ' : ':: '}${line}`);
    const insert = `::: timeline\n${nodes.join('\n')}\n:::\n`;
    const start = range.from + '::: timeline\n:: [done] '.length;
    dispatch(state.update({
        changes: { from: range.from, to: range.to, insert },
        selection: EditorSelection.range(start, start + (bodies[0] ?? placeholder).length),
        scrollIntoView: true,
        userEvent: 'input.insert',
    }));
    return true;
};

function dispatchMediaEdit(state: EditorState, dispatch: (spec: TransactionSpec) => void, edit: MediaEdit): void {
    const startLine = state.doc.line(Math.min(edit.start + 1, state.doc.lines));
    if (edit.end < edit.start) {
        dispatch({
            changes: { from: startLine.from, insert: `${edit.lines.join('\n')}\n` },
            scrollIntoView: true,
            userEvent: 'input.layout',
        });
        return;
    }
    const endLine = state.doc.line(Math.min(edit.end + 1, state.doc.lines));
    dispatch({
        changes: { from: startLine.from, to: endLine.to, insert: edit.lines.join('\n') },
        selection: { anchor: startLine.from + (edit.lines[0]?.length ?? 0) },
        scrollIntoView: true,
        userEvent: 'input.layout',
    });
}

const MEDIA_LAYOUT_DEFAULTS: MediaBlockOptions = { ...MEDIA_BLOCK_DEFAULTS };

export const wrapLinesAsMediaLayout: StateCommand = ({ state, dispatch }) => {
    const range = state.selection.main;
    const startLine = state.doc.lineAt(range.from).number - 1;
    const endLine = state.doc.lineAt(range.to).number - 1;
    const edit = editWrapLines(state.doc.toString(), startLine, endLine, MEDIA_LAYOUT_DEFAULTS);
    if (edit === null) {
        useUi.getState().toast({ title: t('command.media_layout_wrap_needs_embeds'), tone: 'warning' });
        return true;
    }
    dispatchMediaEdit(state, (spec) => dispatch(state.update(spec)), edit);
    return true;
};

export const insertMediaLayout: StateCommand = ({ state, dispatch }) => {
    const range = state.selection.main;
    const line = state.doc.lineAt(range.head);
    const needsBreak = line.text.trim().length > 0;
    const body = mediaBlockSkeleton(MEDIA_LAYOUT_DEFAULTS).join('\n');
    const insert = `${needsBreak ? '\n\n' : ''}${body}\n`;
    // The caret lands on the row line, one past whatever the header the defaults actually spell says.
    const caret = (needsBreak ? line.to : range.from) + (needsBreak ? 2 : 0) + (body.split('\n')[0]?.length ?? 0) + 1;
    dispatch(state.update({
        changes: { from: needsBreak ? line.to : range.from, to: range.to, insert },
        selection: EditorSelection.cursor(caret),
        scrollIntoView: true,
        userEvent: 'input.insert',
    }));
    return true;
};

export const unwrapMediaLayoutHere: StateCommand = ({ state, dispatch }) => {
    const line = state.doc.lineAt(state.selection.main.head).number - 1;
    const source = state.doc.toString();
    const block = findMediaBlockAt(source, line);
    if (!block) {
        useUi.getState().toast({ title: t('command.media_layout_unwrap_none'), tone: 'warning' });
        return true;
    }
    const edit = editUnwrapBlock(source, block.headerLine);
    if (edit === null) {
        useUi.getState().toast({ title: t('preview.media_edit_unavailable'), tone: 'warning' });
        return true;
    }
    dispatchMediaEdit(state, (spec) => dispatch(state.update(spec)), edit);
    useUi.getState().toast({ title: t('command.media_layout_unwrap_done'), tone: 'success' });
    return true;
};

export function insertAlign(align: 'left' | 'center' | 'right' | 'justify'): StateCommand {
    return insertWrappedBlock(`::: ${align}`, ':::', '', `::: ${align}`.length + 1);
}

export const insertFrontMatter: StateCommand = ({ state, dispatch }) => {
    const source = state.doc.toString();
    if (/^---[ \t]*\r?\n/.test(source)) {
        const firstLineEnd = source.indexOf('\n') + 1;
        dispatch(state.update({
            selection: EditorSelection.cursor(firstLineEnd),
            scrollIntoView: true,
        }));
        return true;
    }
    const insert = '---\ntitle: \ntags: []\n---\n\n';
    dispatch(state.update({
        changes: { from: 0, insert },
        selection: EditorSelection.cursor('---\ntitle: '.length),
        scrollIntoView: true,
        userEvent: 'input.insert',
    }));
    return true;
};

export const insertTable: StateCommand = (target) => {
    const template = [t("editor.column_1_column_2_column_3"), '| --- | --- | --- |', '|  |  |  |', ''].join('\n');
    return insertPrefixedBlock(template, 2)(target);
};

export function insertRenderedTemplate(content: string, cursor: number | number[] | null): StateCommand {
    return ({ state, dispatch }) => {
        // A list is a caret group; anything else — including an empty one — is the older single caret.
        const group = Array.isArray(cursor) && cursor.length > 0 ? cursor : null;
        const single = group === null && typeof cursor === 'number' ? cursor : null;
        if (!content) {
            if (!group)
                return false;
            dispatch(state.update({
                selection: caretGroup(group, state.doc.length),
                scrollIntoView: true,
            }));
            return true;
        }
        if (!group) {
            const caret = single ?? content.length;
            const changes = state.changeByRange((range) => ({
                changes: { from: range.from, to: range.to, insert: content },
                range: EditorSelection.cursor(range.from + caret),
            }));
            dispatch(state.update(changes, { scrollIntoView: true, userEvent: 'input.insert' }));
            return true;
        }
        // The insert and the whole caret group in one transaction, with the offsets read against the
        // document this call produces — which is the coordinate space `planWrite` reports them in.
        const changes = state.changes(state.selection.ranges.map((range) => ({ from: range.from, to: range.to, insert: content })));
        dispatch(state.update({
            changes,
            selection: caretGroup(group, changes.newLength),
            scrollIntoView: true,
            userEvent: 'input.insert',
        }));
        return true;
    };
}

function caretGroup(offsets: readonly number[], length: number): EditorSelection {
    return EditorSelection.create(offsets.map((offset) => EditorSelection.cursor(Math.max(0, Math.min(offset, length)))));
}

export const insertNoteTemplate: StateCommand = (target) => {
    const template = useSession.getState().settings.notes?.newNoteTemplate ?? '';
    if (!template.trim())
        return false;
    const notes = useNotes.getState();
    const summary = useUi.getState().activeNoteId ? notes.notes[useUi.getState().activeNoteId!] : null;
    const folder = summary?.folderId ? notes.folders.find((item) => item.id === summary.folderId) : null;
    const rendered = interpolateNewNoteTemplate(template, {
        title: summary?.title || t('common.new_note'),
        folder: folder?.name ?? '',
        tags: (summary?.tags ?? []).join(', '),
    });
    return insertRenderedTemplate(rendered.content, rendered.cursor)(target);
};

export const insertCodeBlock: StateCommand = ({ state, dispatch }) => {
    const changes = state.changeByRange((range) => {
        const selected = state.sliceDoc(range.from, range.to);
        const fence = '`'.repeat(Math.max(3, longestCharacterRun(selected, '`') + 1));
        const insert = `${fence}\n${selected}\n${fence}\n`;
        return {
            changes: { from: range.from, to: range.to, insert },
            range: EditorSelection.cursor(range.from + fence.length),
        };
    });
    dispatch(state.update(changes, { scrollIntoView: true, userEvent: 'input.insert' }));
    return true;
};

export const insertAdvancedCodeBlock: StateCommand = ({ state, dispatch }) => {
    const changes = state.changeByRange((range) => {
        const selected = state.sliceDoc(range.from, range.to);
        const fence = '`'.repeat(Math.max(3, longestCharacterRun(selected, '`') + 1));
        const info = 'text title="" line-numbers {1}';
        const insert = `${fence}${info}\n${selected}\n${fence}\n`;
        return {
            changes: { from: range.from, to: range.to, insert },
            range: selected
                ? EditorSelection.range(range.from + fence.length + info.length + 1, range.from + fence.length + info.length + 1 + selected.length)
                : EditorSelection.cursor(range.from + fence.length),
        };
    });
    dispatch(state.update(changes, { scrollIntoView: true, userEvent: 'input.insert' }));
    return true;
};

export const insertRunnableJsBlock: StateCommand = ({ state, dispatch }) => {
    const changes = state.changeByRange((range) => {
        const selected = state.sliceDoc(range.from, range.to);
        const fence = '~'.repeat(Math.max(4, longestCharacterRun(selected, '~') + 1));
        const defaultCode = 'console.log("Hello, Inkstone!");';
        const code = selected || defaultCode;
        const info = `javascript-example title="${t('workspace.runnable_javascript_code')}"`;
        const insert = `${fence}${info}\n${code}\n${fence}\n`;
        return {
            changes: { from: range.from, to: range.to, insert },
            range: selected
                ? EditorSelection.range(range.from + fence.length + info.length + 1, range.from + fence.length + info.length + 1 + selected.length)
                : EditorSelection.range(range.from + fence.length + info.length + 1, range.from + fence.length + info.length + 1 + defaultCode.length),
        };
    });
    dispatch(state.update(changes, { scrollIntoView: true, userEvent: 'input.insert' }));
    return true;
};

export const insertHorizontalRule: StateCommand = (target) => insertPrefixedBlock('---\n\n', 5)(target);

function insertWrappedBlock(open: string, close: string, fallback: string, emptyCursorOffset?: number): StateCommand {
    return ({ state, dispatch }) => {
        const range = state.selection.main;
        const selected = state.sliceDoc(range.from, range.to);
        const content = selected || fallback;
        const insert = `${open}\n${content}\n${close}\n`;
        const cursor = selected
            ? range.from + open.length + 1 + selected.length
            : range.from + (emptyCursorOffset ?? open.length + 1);
        dispatch(state.update({
            changes: { from: range.from, to: range.to, insert },
            selection: EditorSelection.cursor(cursor),
            scrollIntoView: true,
            userEvent: 'input.insert',
        }));
        return true;
    };
}

function insertPrefixedBlock(text: string, cursorOffset: number): StateCommand {
    return ({ state, dispatch }) => {
        const range = state.selection.main;
        const line = state.doc.lineAt(range.head);
        const needsBreak = line.text.trim().length > 0;
        const insert = (needsBreak ? '\n' : '') + text;
        dispatch(state.update({
            changes: { from: line.to, insert },
            selection: EditorSelection.cursor(line.to + (needsBreak ? 1 : 0) + cursorOffset),
            scrollIntoView: true,
            userEvent: 'input.insert',
        }));
        return true;
    };
}

const LIST_RE = /^(\s*)([-*+]|\d+[.)])(\s+)(\[[^\]]\]\s+)?(.*)$/;

const FENCE_RE = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/;

export const completeCodeFenceOnEnter: StateCommand = ({ state, dispatch }) => {
    const range = state.selection.main;
    if (!range.empty)
        return false;
    const line = state.doc.lineAt(range.head);
    const match = FENCE_RE.exec(line.text);
    if (!match)
        return false;
    // openFenceBeforeLine walks every earlier line, so it only runs for lines that are
    // themselves fence markers.
    if (range.head !== line.to || openFenceBeforeLine(state, line.number))
        return false;
    const fence = match[1]!;
    const insert = `\n\n${fence}`;
    dispatch(state.update({
        changes: { from: range.head, insert },
        selection: EditorSelection.cursor(range.head + 1),
        scrollIntoView: true,
        userEvent: 'input.complete',
    }));
    return true;
};

const COLON_FENCE_RE = /^[ \t]{0,3}(:{3,})[ \t]*\{?(details|tabs|tab-item|tab-set|timeline|cols|media|left|center|right|justify)\}?(?![\w-])[ \t]*(.*)$/;

const COLON_CLOSER_RE = /^[ \t]{0,3}(:{3,})[ \t]*$/;

export const completeColonFenceOnEnter: StateCommand = ({ state, dispatch }) => {
    const range = state.selection.main;
    if (!range.empty)
        return false;
    const line = state.doc.lineAt(range.head);
    const match = COLON_FENCE_RE.exec(line.text);
    if (!match)
        return false;
    // A tab item lives inside an open set by definition, so only the set-level openers
    // have to check whether an earlier container is still waiting for its closer.
    if (range.head !== line.to || openFenceBeforeLine(state, line.number))
        return false;
    if (match[2] !== 'tab-item' && openContainerBeforeLine(state, line.number))
        return false;
    const marker = match[1]!;
    dispatch(state.update({
        changes: { from: range.head, insert: `\n\n${marker}` },
        selection: EditorSelection.cursor(range.head + 1),
        scrollIntoView: true,
        userEvent: 'input.complete',
    }));
    return true;
};

function openContainerBeforeLine(state: EditorState, lineNumber: number): boolean {
    const open: number[] = [];
    let codeFence: { char: string; length: number } | null = null;
    for (let number = 1; number < lineNumber; number++) {
        const text = state.doc.line(number).text;
        const code = FENCE_RE.exec(text);
        if (code) {
            const marker = code[1]!;
            if (!codeFence)
                codeFence = { char: marker[0]!, length: marker.length };
            else if (marker[0] === codeFence.char && marker.length >= codeFence.length && /^[ \t]*$/.test(code[2]!))
                codeFence = null;
            continue;
        }
        if (codeFence)
            continue;
        const opening = COLON_FENCE_RE.exec(text);
        if (opening) {
            open.push(opening[1]!.length);
            continue;
        }
        const closer = COLON_CLOSER_RE.exec(text);
        if (!closer)
            continue;
        for (let depth = open.length - 1; depth >= 0; depth--) {
            if (open[depth]! <= closer[1]!.length) {
                open.length = depth;
                break;
            }
        }
    }
    return open.length > 0;
}

function openFenceBeforeLine(state: EditorState, lineNumber: number): boolean {
    let opening: { char: string; length: number } | null = null;
    for (let number = 1; number < lineNumber; number++) {
        const match = FENCE_RE.exec(state.doc.line(number).text);
        if (!match)
            continue;
        const marker = match[1]!;
        if (!opening) {
            opening = { char: marker[0]!, length: marker.length };
            continue;
        }
        if (marker[0] === opening.char && marker.length >= opening.length && /^[ \t]*$/.test(match[2]!))
            opening = null;
    }
    return opening !== null;
}

export const smartEnter: StateCommand = ({ state, dispatch }) => {
    const range = state.selection.main;
    if (!range.empty)
        return false;
    const line = state.doc.lineAt(range.head);
    const match = LIST_RE.exec(line.text);
    if (!match)
        return false;
    const [, indent, marker, space, task, content] = match;
    const markerEnd = line.from + (indent?.length ?? 0) + (marker?.length ?? 0) + (space?.length ?? 0) + (task?.length ?? 0);
    if (range.head < markerEnd)
        return false;
    if (!content?.trim()) {
        dispatch(state.update({
            changes: { from: line.from, to: line.to, insert: '' },
            selection: EditorSelection.cursor(line.from),
            userEvent: 'input',
        }));
        return true;
    }
    const nextMarker = /^\d+[.)]$/.test(marker ?? '')
        ? `${parseInt(marker!, 10) + 1}${marker!.slice(-1)}`
        : marker;
    const nextTask = task ? '[ ] ' : '';
    const insert = `\n${indent}${nextMarker}${space}${nextTask}`;
    dispatch(state.update({
        changes: { from: range.head, insert },
        selection: EditorSelection.cursor(range.head + insert.length),
        scrollIntoView: true,
        userEvent: 'input',
    }));
    return true;
};

export const tableTab: StateCommand = ({ state, dispatch }) => {
    const range = state.selection.main;
    const line = state.doc.lineAt(range.head);
    if (!/^\s*\|/.test(line.text))
        return false;
    const rest = line.text.slice(range.head - line.from);
    const next = rest.indexOf('|');
    if (next < 0)
        return false;
    const target = range.head + next + 1;
    const after = /^\s*/.exec(state.doc.sliceString(target, Math.min(target + 4, state.doc.length)));
    dispatch(state.update({
        selection: EditorSelection.cursor(target + (after?.[0].length ?? 0)),
        scrollIntoView: true,
    }));
    return true;
};

export const toggleTaskDone: Command = (view) => {
    const lines: number[] = [];
    const seen = new Set<number>();
    for (const range of view.state.selection.ranges) {
        const { startLine, endLine } = selectedLineBounds(view.state, range);
        for (let n = startLine; n <= endLine; n++) {
            if (seen.has(n))
                continue;
            seen.add(n);
            if (taskMarker(view.state.doc.line(n).text) !== null)
                lines.push(n);
        }
    }
    if (lines.length === 0)
        return false;
    // Every box in the selection moves one step along the reader's own status cycle, through the same
    // primitive a click uses: `[/]` advances rather than being forced to `x`, a recurring task produces
    // its next instance, and a sub-tree follows its parent when the reader asked for that.
    void tickTaskLines(view, lines, 'input.format');
    return true;
};

function taskMarker(line: string): RegExpExecArray | null {
    return /^((?:[ \t]*>[ \t]?)*[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[)([^\]])(\])/.exec(line);
}

