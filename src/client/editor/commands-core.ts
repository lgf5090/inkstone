import { EditorSelection, type ChangeSpec, type EditorState, type SelectionRange, type StateCommand } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'

export let activeEditorView: EditorView | null = null;

export function setActiveEditorView(view: EditorView | null): void {
    activeEditorView = view;
}

export function getActiveEditorView(): EditorView | null {
    return activeEditorView;
}

export function toggleWrap(open: string, close = open, options: { suggestWhenOpeningEmpty?: boolean } = {}): StateCommand {
    return (target) => {
        const { state, dispatch } = target;
        const view = (target as { view?: EditorView }).view;
        let openedEmpty = false;
        const changes = state.changeByRange((range) => {
            const surrounding = surroundingMarkers(state, range, open, close);

            if (surrounding) {
                return {
                    changes: [
                        { from: range.from - surrounding.open, to: range.from },
                        { from: range.to, to: range.to + surrounding.close },
                    ],
                    range: EditorSelection.range(range.from - surrounding.open, range.to - surrounding.open),
                };
            }

            let { from, to } = expandToWord(state, range);
            const text = state.sliceDoc(from, to);

            const contained = containedMarkers(text, open, close);
            if (contained) {
                return {
                    changes: { from, to, insert: text.slice(contained.open, text.length - contained.close) },
                    range: EditorSelection.range(from, to - contained.open - contained.close),
                };
            }
            if (!text)
                openedEmpty = true;
            return {
                changes: { from, to, insert: `${open}${text}${close}` },
                range: text
                    ? EditorSelection.range(from + open.length, to + open.length)
                    : EditorSelection.cursor(from + open.length),
            };
        });
        // autocompletion only activates for a transaction tagged `input.type` (see getUpdateType
        // in @codemirror/autocomplete), so the empty-pair insert that wants the note list has to
        // carry that tag: `input.format` inserts the text and leaves no popup behind.
        const suggest = options.suggestWhenOpeningEmpty && openedEmpty;
        dispatch(state.update(changes, { scrollIntoView: true, userEvent: suggest ? 'input.type' : 'input.format' }));
        if (suggest && view)
            view.focus();
        return true;
    };
}

export function toggleLinePrefix(
    prefix: string | ((index: number) => string),
    pattern: RegExp,
    replacementPattern?: RegExp,
): StateCommand {
    return ({ state, dispatch }) => {
        const changes: ChangeSpec[] = [];
        const seen = new Set<number>();
        let index = 0;
        for (const range of state.selection.ranges) {
            const { startLine, endLine } = selectedLineBounds(state, range);
            let allPrefixed = true;
            for (let n = startLine; n <= endLine; n++) {
                if (!linePrefixMatch(state.doc.line(n).text, pattern)) {
                    allPrefixed = false;
                    break;
                }
            }
            for (let n = startLine; n <= endLine; n++) {
                if (seen.has(n))
                    continue;
                seen.add(n);
                const line = state.doc.line(n);
                const indent = lineIndent(line.text);
                const match = linePrefixMatch(line.text, pattern);
                const replacement = replacementPattern
                    ? linePrefixMatch(line.text, replacementPattern)
                    : null;
                if (allPrefixed && match) {
                    changes.push({
                        from: line.from + indent.length,
                        to: line.from + indent.length + match[0].length,
                    });
                }
                else if (!match) {
                    const value = typeof prefix === 'function' ? prefix(index) : prefix;
                    changes.push({
                        from: line.from + indent.length,
                        to: replacement
                            ? line.from + indent.length + replacement[0].length
                            : line.from + indent.length,
                        insert: value,
                    });
                }
                index++;
            }
        }
        if (!changes.length)
            return false;
        const changeSet = state.changes(changes);
        dispatch(state.update({
            changes: changeSet,
            selection: state.selection.map(changeSet, 1),
            scrollIntoView: true,
            userEvent: 'input.format',
        }));
        return true;
    };
}

export const toggleBold = toggleWrap('**');

export const toggleItalic = toggleWrap('*');

export const toggleInlineCode: StateCommand = ({ state, dispatch }) => {
    const changes = state.changeByRange((range) => {
        const { from, to } = expandToWord(state, range);
        const selected = state.sliceDoc(from, to);
        const contained = codeSpanMarkers(selected);
        if (contained) {
            let content = selected.slice(contained, selected.length - contained);
            if (content.startsWith(' ') && content.endsWith(' ') && /\S/.test(content))
                content = content.slice(1, -1);
            return {
                changes: { from, to, insert: content },
                range: EditorSelection.range(from, from + content.length),
            };
        }
        const before = countRunBefore(state, from, '`');
        const after = countRunAfter(state, to, '`');
        if (before > 0 && before === after) {
            return {
                changes: [
                    { from: from - before, to: from },
                    { from: to, to: to + after },
                ],
                range: EditorSelection.range(from - before, to - before),
            };
        }
        const fence = '`'.repeat(Math.max(1, longestCharacterRun(selected, '`') + 1));
        const pad = selected && /^(?:\s|`)|(?:\s|`)$/.test(selected) ? ' ' : '';
        const insert = `${fence}${pad}${selected}${pad}${fence}`;
        const selectionFrom = from + fence.length + pad.length;
        return {
            changes: { from, to, insert },
            range: selected
                ? EditorSelection.range(selectionFrom, selectionFrom + selected.length)
                : EditorSelection.cursor(from + fence.length),
        };
    });
    dispatch(state.update(changes, { scrollIntoView: true, userEvent: 'input.format' }));
    return true;
};

export const toggleStrikethrough = toggleWrap('~~');

export const toggleHighlight = toggleWrap('==');

export const toggleComment = toggleWrap('%%');

export const toggleInlineMath = toggleWrap('$');

export const toggleWikiLink = toggleWrap('[[', ']]', { suggestWhenOpeningEmpty: true });

export const toggleNoteEmbed = toggleWrap('![[', ']]', { suggestWhenOpeningEmpty: true });

export const toggleBlockReference = toggleWrap('[[#^', ']]');

export const toggleQuote = toggleLinePrefix('> ', /^>\s?/);

export const ANY_LIST_PREFIX = /^(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/;

export const toggleBulletList = toggleLinePrefix(
    '- ',
    /^[-*+][ \t]+(?!\[[ xX]\][ \t]+)/,
    ANY_LIST_PREFIX,
);

export const toggleTaskList = toggleLinePrefix(
    '- [ ] ',
    /^(?:[-*+]|\d+[.)])[ \t]+\[[ xX]\][ \t]+/,
    ANY_LIST_PREFIX,
);

export const toggleOrderedList = toggleLinePrefix(
    (i) => `${i + 1}. `,
    /^\d+[.)][ \t]+(?!\[[ xX]\][ \t]+)/,
    ANY_LIST_PREFIX,
);

export function setHeading(level: number): StateCommand {
    return ({ state, dispatch }) => {
        const changes: ChangeSpec[] = [];
        const seen = new Set<number>();
        for (const range of state.selection.ranges) {
            const { startLine, endLine } = selectedLineBounds(state, range);
            for (let n = startLine; n <= endLine; n++) {
                if (seen.has(n))
                    continue;
                seen.add(n);
                const line = state.doc.line(n);
                const match = /^(#{1,6})\s+/.exec(line.text);
                const marker = '#'.repeat(level);
                if (level === 0) {
                    if (match)
                        changes.push({ from: line.from, to: line.from + match[0].length });
                }
                else if (match && match[1]!.length === level) {
                    changes.push({ from: line.from, to: line.from + match[0].length });
                }
                else if (match) {
                    changes.push({ from: line.from, to: line.from + match[0].length, insert: `${marker} ` });
                }
                else {
                    changes.push({ from: line.from, insert: `${marker} ` });
                }
            }
        }
        if (!changes.length)
            return false;
        const changeSet = state.changes(changes);
        dispatch(state.update({
            changes: changeSet,
            selection: state.selection.map(changeSet, 1),
            scrollIntoView: true,
            userEvent: 'input.format',
        }));
        return true;
    };
}

export function insertLink(url = ''): StateCommand {
    return ({ state, dispatch }) => {
        const changes = state.changeByRange((range) => {
            const text = state.sliceDoc(range.from, range.to);
            const label = text.replace(/\\/g, '\\\\').replace(/[\[\]]/g, '\\$&');
            const destination = url
                ? `<${url.replace(/[\u0000-\u0020<>]/g, (value) => encodeURIComponent(value))}>`
                : '';
            const insert = `[${label}](${destination})`;
            const cursor = text
                ? range.from + insert.length - 1
                : range.from + 1;
            return {
                changes: { from: range.from, to: range.to, insert },
                range: EditorSelection.cursor(cursor),
            };
        });
        dispatch(state.update(changes, { scrollIntoView: true, userEvent: 'input.format' }));
        return true;
    };
}

export function insertImage(url = ''): StateCommand {
    return ({ state, dispatch }) => {
        const changes = state.changeByRange((range) => {
            const alt = state.sliceDoc(range.from, range.to).replace(/\\/g, '\\\\').replace(/[\[\]]/g, '\\$&');
            const destination = url
                ? `<${url.replace(/[\u0000-\u0020<>]/g, (value) => encodeURIComponent(value))}>`
                : '';
            const insert = `![${alt}](${destination})`;
            return {
                changes: { from: range.from, to: range.to, insert },
                range: EditorSelection.cursor(alt ? range.from + insert.length - 1 : range.from + 2),
            };
        });
        dispatch(state.update(changes, { scrollIntoView: true, userEvent: 'input.format' }));
        return true;
    };
}

export function insertText(text: string, cursorOffset?: number): StateCommand {
    return ({ state, dispatch }) => {
        const changes = state.changeByRange((range) => ({
            changes: { from: range.from, to: range.to, insert: text },
            range: EditorSelection.cursor(range.from + (cursorOffset ?? text.length)),
        }));
        dispatch(state.update(changes, { scrollIntoView: true, userEvent: 'input.insert' }));
        return true;
    };
}

export function insertPrefix(prefix: string, options: { suggest?: boolean } = {}): StateCommand {
    return (target) => {
        const { state, dispatch } = target;
        const view = (target as { view?: EditorView }).view;
        const changes = state.changeByRange((range) => ({
            changes: { from: range.from, insert: prefix },
            range: range.empty
                ? EditorSelection.cursor(range.from + prefix.length)
                : EditorSelection.range(range.from + prefix.length, range.to + prefix.length),
        }));
        dispatch(state.update(changes, {
            scrollIntoView: true,
            userEvent: options.suggest ? 'input.type' : 'input.insert',
        }));
        if (options.suggest && view)
            view.focus();
        return true;
    };
}

export function expandToWord(state: EditorState, range: SelectionRange): { from: number; to: number } {
    let { from, to } = range;
    if (from !== to)
        return { from, to };
    const line = state.doc.lineAt(from);
    const offset = from - line.from;
    const wordStart = /[\p{L}\p{N}_]+$/u.exec(line.text.slice(0, offset));
    const wordEnd = /^[\p{L}\p{N}_]+/u.exec(line.text.slice(offset));
    if (!wordStart && !wordEnd)
        return { from, to };
    return { from: from - (wordStart?.[0].length ?? 0), to: to + (wordEnd?.[0].length ?? 0) };
}

export function lineIndent(line: string): string {
    return /^[ \t]*/.exec(line)?.[0] ?? '';
}

export function linePrefixMatch(line: string, pattern: RegExp): RegExpExecArray | null {
    pattern.lastIndex = 0;
    return pattern.exec(line.slice(lineIndent(line).length));
}

export function surroundingMarkers(
    state: EditorState,
    range: SelectionRange,
    open: string,
    close: string,
): { open: number; close: number } | null {
    if (open === '*' && close === '*') {
        const before = countRunBefore(state, range.from, '*');
        const after = countRunAfter(state, range.to, '*');
        return before % 2 === 1 && after % 2 === 1 ? { open: 1, close: 1 } : null;
    }
    return state.sliceDoc(Math.max(0, range.from - open.length), range.from) === open &&
        state.sliceDoc(range.to, Math.min(state.doc.length, range.to + close.length)) === close
        ? { open: open.length, close: close.length }
        : null;
}

export function containedMarkers(text: string, open: string, close: string): { open: number; close: number } | null {
    if (open === '*' && close === '*') {
        const before = countStringRun(text, 0, 1, '*');
        const after = countStringRun(text, text.length - 1, -1, '*');
        return before % 2 === 1 && after % 2 === 1 && text.length > 2
            ? { open: 1, close: 1 }
            : null;
    }
    return text.startsWith(open) && text.endsWith(close) && text.length > open.length + close.length
        ? { open: open.length, close: close.length }
        : null;
}

export function codeSpanMarkers(text: string): number {
    const before = countStringRun(text, 0, 1, '`');
    const after = countStringRun(text, text.length - 1, -1, '`');
    return before > 0 && before === after && text.length > before * 2 ? before : 0;
}

export function countRunBefore(state: EditorState, position: number, character: string): number {
    let count = 0;
    while (position - count - 1 >= 0 && state.sliceDoc(position - count - 1, position - count) === character)
        count++;
    return count;
}

export function countRunAfter(state: EditorState, position: number, character: string): number {
    let count = 0;
    while (position + count < state.doc.length && state.sliceDoc(position + count, position + count + 1) === character)
        count++;
    return count;
}

export function countStringRun(value: string, start: number, step: 1 | -1, character: string): number {
    let count = 0;
    for (let index = start; index >= 0 && index < value.length && value[index] === character; index += step)
        count++;
    return count;
}

export function longestCharacterRun(value: string, character: string): number {
    let longest = 0;
    let current = 0;
    for (const valueCharacter of value) {
        current = valueCharacter === character ? current + 1 : 0;
        longest = Math.max(longest, current);
    }
    return longest;
}

export function selectedLineBounds(state: EditorState, range: SelectionRange): {
    startLine: number;
    endLine: number;
} {
    const startLine = state.doc.lineAt(range.from).number;
    let endLine = state.doc.lineAt(range.to).number;
    if (!range.empty && range.to === state.doc.line(endLine).from)
        endLine--;
    return { startLine, endLine };
}

