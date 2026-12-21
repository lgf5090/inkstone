/** Colon container parsing and rendering helpers for tabs and timelines. */
import type StateBlock from 'markdown-it/lib/rules_block/state_block.mjs';
import type Token from 'markdown-it/lib/token.mjs';
import { t } from '../i18n';
import { blockLine, colonFenceMark, findColonFenceEnd, scanRenderBody, type ColonLineSource } from './colon-fence';
import { parseTabsOptions } from './panel-options';
import { findColonTabSegments } from './panels';
import type { TabSegment } from './panels';
import { parseTimelineItem, splitTimelineInfo } from './timeline-options';
import { renderEnv } from './renderer-environment';
const TAB_ITEM_OPEN = /^(:{3,})(?:\{tab-item\}|[ \t]*tab-item)(?:[ \t]+(.*?))?[ \t]*$/;
const AT_TAB = /^@tab(?:(?::active|\+))?[ \t]+(.+?)[ \t]*$/;
const TIMELINE_NODE_MARK = /^::(?!:)[ \t]*(.*)$/;
export function renderTabsContainer(state: StateBlock, startLine: number, end: number, nextLine: number, rawInfo: string): void {
    const tabs = findTabSegments(state, startLine + 1, end);
    if (!tabs.length) {
        // A tab set without any tab-item still holds the author's content, so render
        // the body as ordinary blocks instead of consuming it.
        state.md.block.tokenize(state, startLine + 1, end);
        state.line = nextLine;
        return;
    }
    const env = renderEnv(state.env);
    const id = `${env.docId}-tabs-${++env.tabSequence}`;
    const selectedIndex = Math.max(0, tabs.findIndex((tab) => tab.selected));
    const openToken = state.push('tabs_open', 'div', 1);
    openToken.block = true;
    openToken.map = [startLine, nextLine];
    openToken.meta = { id, titles: tabs.map((tab) => tab.title), selectedIndex, options: parseTabsOptions(rawInfo) };
    tabs.forEach((tab, tabIndex) => {
        const panelOpen = state.push('tab_panel_open', 'section', 1);
        panelOpen.block = true;
        panelOpen.meta = { id, tabIndex, selected: tabIndex === selectedIndex };
        state.md.block.tokenize(state, tab.start, tab.end);
        const panelClose = state.push('tab_panel_close', 'section', -1);
        panelClose.block = true;
        panelClose.meta = { id, tabIndex };
    });
    state.push('tabs_close', 'div', -1).block = true;
}
function findTabSegments(state: ColonLineSource, start: number, end: number): TabSegment[] {
    const directiveTabs = findDirectiveTabSegments(state, start, end);
    if (directiveTabs.length)
        return directiveTabs;
    const markers: Array<{
        line: number;
        title: string;
        selected: boolean;
    }> = [];
    for (const entry of scanRenderBody(state, start, end)) {
        if (entry.depth > 0 || entry.fence)
            continue;
        const tab = AT_TAB.exec(entry.text);
        if (tab)
            markers.push({ line: entry.line, title: stripBracketTitle(tab[1]!) || t("common.tabs"), selected: /^@tab(?::active|\+)(?:[ \t]|$)/.test(entry.text) });
    }
    if (markers.length) {
        return markers.map((marker, index) => ({
            title: marker.title,
            start: marker.line + 1,
            end: markers[index + 1]?.line ?? end,
            selected: marker.selected,
        }));
    }
    // The `::` spelling is the last reader, so a note that mixes it with `@tab` keeps the markers
    // the author wrote rather than gaining a panel for every line that merely begins with two colons.
    return findColonTabSegments(state, start, end).map((tab) => ({ ...tab, title: stripBracketTitle(tab.title) || t("common.tabs") }));
}
function findDirectiveTabSegments(state: {
    src: string;
    bMarks: number[];
    tShift: number[];
    eMarks: number[];
}, start: number, end: number): Array<{
    title: string;
    start: number;
    end: number;
    selected: boolean;
}> {
    const tabs: Array<{ title: string; start: number; end: number; selected: boolean }> = [];
    for (let line = start; line < end;) {
        const match = TAB_ITEM_OPEN.exec(blockLine(state, line));
        if (!match) {
            line++;
            continue;
        }
        const fenceEnd = findColonFenceEnd(state, line + 1, end, match[1]!.length);
        // An item that never closes runs to the end of its own set, so the typed text stays
        // readable instead of discarding the whole group.
        const close = fenceEnd < 0 ? end : fenceEnd;
        let contentStart = line + 1;
        let selected = false;
        while (contentStart < close) {
            const option = /^:selected:?(?:[ \t]+[^\r\n]*)?$/i.exec(blockLine(state, contentStart));
            if (!option)
                break;
            selected = true;
            contentStart++;
        }
        if (contentStart < close && !blockLine(state, contentStart).trim())
            contentStart++;
        tabs.push({
            title: stripBracketTitle(match[2] ?? '') || t("common.tabs"),
            start: contentStart,
            end: close,
            selected,
        });
        line = close + 1;
    }
    return tabs;
}
export function stripBracketTitle(value: string): string {
    const trimmed = value.trim();
    return /^\[[^\][\n]*\]$/.test(trimmed) ? trimmed.slice(1, -1).trim() : trimmed;
}
export function sourceLineAttribute(sourceLine: number | undefined): string {
    return sourceLine === undefined ? '' : ` data-line="${sourceLine}"`;
}
/**
 * The `::` lines that open a node, ignoring the ones inside a code fence or a nested `:::` block.
 * `colonFenceMark` decides what counts as a container line here too, so this scan and the one that
 * found the block's own end can never disagree about where a `:::` starts a level.
 */
function findTimelineNodeMarks(state: StateBlock, start: number, end: number): Array<{ line: number, head: string }> {
    const marks: Array<{ line: number, head: string }> = [];
    let fence: { char: string, length: number } | null = null;
    let nested = 0;
    for (let line = start; line < end; line++) {
        const text = blockLine(state, line);
        const codeFence = /^(`{3,}|~{3,})/.exec(text);
        if (codeFence) {
            const marker = codeFence[1]!;
            if (!fence)
                fence = { char: marker[0]!, length: marker.length };
            else if (marker[0] === fence.char && marker.length >= fence.length)
                fence = null;
            continue;
        }
        if (fence)
            continue;
        const container = colonFenceMark(text);
        if (container) {
            if (container.opens)
                nested++;
            else if (nested > 0)
                nested--;
            continue;
        }
        if (nested > 0)
            continue;
        const mark = TIMELINE_NODE_MARK.exec(text);
        if (mark)
            marks.push({ line, head: mark[1]!.trim() });
    }
    return marks;
}
export function renderTimelineContainer(state: StateBlock, startLine: number, end: number, nextLine: number, info: string): void {
    const { title, options } = splitTimelineInfo(info);
    const marks = findTimelineNodeMarks(state, startLine + 1, end);
    const open = state.push('timeline_open', 'div', 1);
    open.block = true;
    open.map = [startLine, nextLine];
    open.meta = { title, options };
    const bodyStart = startLine + 1;
    const firstNode = marks[0]?.line ?? end;
    if (marks.length && hasTextBetween(state, bodyStart, firstNode)) {
        const intro = state.push('timeline_intro_open', 'div', 1);
        intro.block = true;
        intro.attrSet('class', 'markdown-timeline-intro');
        state.md.block.tokenize(state, bodyStart, firstNode);
        state.push('timeline_intro_close', 'div', -1).block = true;
    }
    if (marks.length) {
        const list = state.push('timeline_list_open', 'ol', 1);
        list.block = true;
        list.attrSet('class', 'markdown-timeline');
        list.attrSet('role', 'list');
        marks.forEach((mark, index) => {
            const item = state.push('timeline_item_open', 'li', 1);
            item.block = true;
            item.meta = { item: parseTimelineItem(mark.head), sourceLine: mark.line };
            const bodyFrom = state.tokens.length;
            state.md.block.tokenize(state, mark.line + 1, marks[index + 1]?.line ?? end);
            hardBreakOwnParagraphs(state.tokens, bodyFrom, state.tokens.length);
            state.push('timeline_item_close', 'li', -1).block = true;
        });
        state.push('timeline_list_close', 'ol', -1).block = true;
    }
    else {
        state.md.block.tokenize(state, bodyStart, end);
    }
    state.push('timeline_close', 'div', -1).block = true;
}
function hasTextBetween(state: StateBlock, start: number, end: number): boolean {
    for (let line = start; line < end; line++) {
        if (blockLine(state, line).trim())
            return true;
    }
    return false;
}
/**
 * A node is written as a stack of short lines that each mean something on their own, so the soft
 * breaks of its own paragraphs are raised to hard breaks. Only the paragraphs sitting directly in
 * the node are touched: a list, quote or table the author put there keeps the app-wide line rules.
 */
function hardBreakOwnParagraphs(tokens: Token[], from: number, to: number): void {
    let depth = 0;
    for (let index = from; index < to; index++) {
        const token = tokens[index]!;
        if (token.nesting === 1)
            depth++;
        if (depth === 1 && token.type === 'inline' && token.content.includes('\n'))
            token.content = raiseSoftBreaks(token.content);
        if (token.nesting === -1)
            depth--;
    }
}
function raiseSoftBreaks(content: string): string {
    return content.split('\n')
        .map((segment, index, all) =>
            index === all.length - 1 || endsWithHardBreak(segment) ? segment : `${segment}\\`)
        .join('\n');
}
function endsWithHardBreak(segment: string): boolean {
    if (/ {2,}$/.test(segment))
        return true;
    const trailingBackslash = /\\+$/.exec(segment)?.[0].length ?? 0;
    return trailingBackslash % 2 === 1;
}
