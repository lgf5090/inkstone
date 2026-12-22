import { t } from '../../lib/i18n';

import { applyFencePatchAtSource, fenceAt } from '../../lib/markdown/fence-edit';

import type { JsonDocument, JsonFailure, JsonNode, JsonPath } from '../../lib/markdown/json-view';

import { collapseToDepth, formatJsonPath, parseJsonDocument, pathKey, validateJsonDocument } from '../../lib/markdown/json-view'

import type { JsonViewControl } from './json-tree-view';

import { foldAllJsonTree, jsonFilterKept, renderJsonTree, revealJsonPath } from './json-tree-view'

import { centerJsonMap, fitJsonMap, foldAllJsonMap, jsonMapSvg, renderJsonMap, zoomJsonMap } from './json-map-view'

import { jsonBlockBody, jsonBlockState, pruneJsonBlockStates, rebuildJsonBlockHead, type JsonBlockState } from './json-block-toolbar';

import type { BlockActionContext } from './block-overlay';

import { writeReformatted, copyText, exportSvg, exportPng, markSelected, enterJsonFullscreen, leaveJsonFullscreen, reapJsonFullscreen } from './json-view-actions'

export * from './json-view-actions'

export const JSON_LANGUAGES = ['json', 'jsonc', 'json5'];

export function hostOf(block: HTMLElement): HTMLElement | null {
    return block.querySelector<HTMLElement>(':scope > [data-json-host]');
}

export function pathOf(target: Element): JsonPath {
    const row = target.closest<HTMLElement>('[data-path], [data-jm-path], [data-jt-node]');
    if (!row)
        return [];
    try {
        const parsed: unknown = JSON.parse(row.dataset.path ?? row.dataset.jmPath ?? row.dataset.jtNode ?? '[]');
        return Array.isArray(parsed) ? parsed as JsonPath : [];
    }
    catch {
        return [];
    }
}

export function foldDepthFor(state: JsonBlockState): number {
    if (state.mode !== 'map')
        return state.fold;
    return Number.isFinite(state.fold) ? state.fold + 1 : state.fold;
}

export function applyFold(document: JsonDocument, state: JsonBlockState, depth: number): void {
    collapseToDepth(document.root, depth);
    for (const [key, collapsed] of state.collapsed) {
        const node = walkTo(document.root, parseKey(key));
        if (node)
            node.collapsed = collapsed;
    }
    state.foldApplied = depth;
}

export function documentFor(block: HTMLElement, state: JsonBlockState): { document: JsonDocument | null, failure: JsonFailure | null } {
    const body = jsonBlockBody(block);
    const cached = state.document as JsonDocument | null;
    const depth = foldDepthFor(state);
    if (cached && state.body === body) {
        // Switching face changes the depth without changing the text, and the fold lives on the model the
        // two faces share — so the model has to be re-prepared here rather than being trusted from the last
        // draw. The reader's own folds are replayed on top, which is what keeps a hand-folded card folded on
        // both faces while the arrival depth differs.
        if (state.foldApplied !== depth)
            applyFold(cached, state, depth);
        return { document: cached, failure: null };
    }
    const parsed = parseJsonDocument(body, { tolerant: state.tolerant });
    if (!parsed.ok || !parsed.document)
        return { document: null, failure: parsed.failure };
    const document = parsed.document;
    applyFold(document, state, depth);
    state.document = document;
    state.body = body;
    return { document, failure: null };
}

export function parseKey(key: string): JsonPath {
    try {
        const parsed: unknown = JSON.parse(key);
        return Array.isArray(parsed) ? parsed as JsonPath : [];
    }
    catch {
        return [];
    }
}

export function walkTo(root: JsonNode, path: JsonPath): JsonNode | null {
    let node = root;
    for (const segment of path) {
        const children = node.children;
        if (!children)
            return null;
        const next = typeof segment === 'number'
            ? children[segment]
            : children.find(child => child.key === segment);
        if (!next)
            return null;
        node = next;
    }
    return node;
}

export function controlFor(block: HTMLElement, ctx: BlockActionContext, state: JsonBlockState, host: HTMLElement): JsonViewControl {
    return {
        // Three ways a block can be read-only: the fence said so, the surface has no note to write
        // to, and the account turned the whole feature off.
        editable: block.dataset.jsonReadonly === undefined
            && Boolean(ctx.sourceNoteId)
            && ctx.jsonEditable !== false,
        commit: (body) => {
            const wrote = writeBody(block, body, ctx);
            if (!wrote)
                return false;
            rememberFoldExceptions(state);
            // The draw signature cannot see this: the body the block still shows is the text from
            // before the write, so the guard would skip the one redraw that matters and the reader
            // would watch the view they just edited go empty until the next commit came around.
            state.rendered = '';
            // Draw the result here rather than waiting for the commit to come back around: the note write
            // lands on the next React pass, and without this the reader watches the view they just edited
            // go empty for a frame first. Measured as `0 1202 1202 …` in the row timeline.
            draw(block, host, state, ctx);
            ctx.api.toast({ title: t('preview.json_written'), tone: 'success', duration: 4000 });
            return true;
        },
        notify: (title, tone = 'warning') => ctx.api.toast({ title, tone, duration: 6000 }),
    };
}

export function draw(block: HTMLElement, host: HTMLElement, state: JsonBlockState, ctx: BlockActionContext): void {
    const { document, failure } = documentFor(block, state);
    if (!document) {
        host.innerHTML = invalidHtml(failure);
        state.rendered = '';
        return;
    }
    // A commit draws once from the control that made it and again from the mount pass that follows the
    // note write, and the preview re-runs the mount pass on renders that have nothing to do with this
    // block. Rebuilding 1200 rows is ~860ms measured, so the second and third pass have to be cheap:
    // the signature says what the host is already showing.
    const signature = `${state.mode}|${state.body}|${state.filter}`;
    if (signature === state.rendered && host.childElementCount > 0)
        return;
    state.rendered = signature;
    const control = controlFor(block, ctx, state, host);
    if (state.mode === 'tree') {
        // The map makes its host a focusable group for the arrow-key pan; the tree is a list of real
        // controls and would announce itself as a second mind map to a screen reader.
        host.removeAttribute('tabindex');
        host.removeAttribute('role');
        host.removeAttribute('aria-label');
        renderJsonTree(host, document, control, jsonFilterKept(document.root, state.filter));
        return;
    }
    renderJsonMap(host, document, state.map, jsonFilterKept(document.root, state.filter));
}

export function rememberFoldExceptions(state: JsonBlockState): void {
    const document = state.document as JsonDocument | null;
    if (!document)
        return;
    const exceptions = new Map<string, boolean>();
    const walk = (node: JsonNode, path: JsonPath, level: number): void => {
        if (!node.children?.length)
            return;
        // Compared against the depth the model was actually prepared at, which on the map is one more than
        // the setting: comparing against `state.fold` here would record every card the arrival depth had
        // opened as an exception the reader never made, and replay them onto the structure face.
        if (node.collapsed !== (level >= state.foldApplied))
            exceptions.set(pathKey(path), node.collapsed);
        node.children.forEach((child, index) => {
            walk(child, [...path, node.kind === 'array' ? index : (child.key ?? '')], level + 1);
        });
    };
    walk(document.root, [], 0);
    state.collapsed = exceptions;
}

export function writeBody(block: HTMLElement, body: string, ctx: BlockActionContext): boolean {
    const line = Number(block.dataset.line);
    const editable = ctx.sourceNoteId;
    if (!editable || !Number.isInteger(line) || line < 0) {
        ctx.api.toast({ title: t('preview.json_edit_unavailable'), tone: 'warning' });
        return false;
    }
    if (ctx.content !== ctx.committedSourceRef.current) {
        ctx.api.toast({ title: t('preview.the_preview_is_updating_try_again_in_a_moment'), tone: 'warning' });
        return false;
    }
    const fence = fenceAt(ctx.committedSourceRef.current, line, JSON_LANGUAGES);
    if (fence === null) {
        ctx.api.toast({ title: t('preview.json_source_moved'), tone: 'warning' });
        return false;
    }
    const next = applyFencePatchAtSource(ctx.committedSourceRef.current, { line, body: fence.body }, { body }, JSON_LANGUAGES);
    if (next === null) {
        ctx.api.toast({ title: t('preview.json_source_moved'), tone: 'warning' });
        return false;
    }
    ctx.api.editContent(editable, next);
    return true;
}

export function mountJsonBlocks(blocks: HTMLElement[], ctx: BlockActionContext): void {
    const noteId = ctx.sourceNoteId ?? null;
    // The note may have been replaced while a block was on the window; the stage is not the block's
    // element any more, so nothing but this pass can notice that it is orphaned.
    reapJsonFullscreen();
    for (const block of blocks) {
        const host = hostOf(block);
        if (!host)
            continue;
        const state = jsonBlockState(block, { view: 'source', fold: 2 }, noteId);
        wireMapOpenInTree(block, host, ctx);
        draw(block, host, state, ctx);
    }
    // Whatever this note no longer has a block for is forgotten, so the map cannot grow across a session.
    pruneJsonBlockStates(noteId, blocks.map(block => block.dataset.line ?? ''));
}

export function wireMapOpenInTree(block: HTMLElement, host: HTMLElement, ctx: BlockActionContext): void {
    if (host.dataset.jsonOpenWired === '1')
        return;
    host.dataset.jsonOpenWired = '1';
    host.addEventListener('jsonmapopen', (event) => {
        const detail = (event as CustomEvent).detail as { path: JsonPath, edit: boolean };
        const state = jsonBlockState(block, { view: 'source', fold: 2 }, ctx.sourceNoteId ?? null);
        if (state.mode !== 'tree') {
            state.mode = 'tree';
            state.rendered = '';
            rebuildJsonBlockHead(block, ctx);
        }
        draw(block, host, state, ctx);
        const row = revealJsonPath(host, detail.path);
        // A double-click means "let me change this one", so it opens the editor. The card menu's item means
        // "show me where this is", and starting an edit for that would put a caret in a reader's document
        // that they never asked for — so it marks the row instead.
        if (detail.edit)
            row?.querySelector<HTMLElement>('[data-jt="edit-value"], [data-jt="edit-key"]')?.click();
        else if (row)
            markSelected(host, row);
    });
}

export function invalidHtml(failure: JsonFailure | null): string {
    const reason = failure?.detail ? `${failure.reason} (${failure.detail})` : failure?.reason ?? 'preview.json_error_unknown';
    const where = failure && failure.line > 0 ? ` · ${failure.line}:${failure.column}` : '';
    const message = `${t('preview.json_invalid', { reason: t(reason as never) })}${where}`;
    return `<p class="json-view-note is-invalid" data-json-invalid>${escapeText(message)}</p>`
      + `<button type="button" class="json-tool is-inline" data-jv="show-source">${escapeText(t('preview.json_show_source'))}</button>`;
}

export function escapeText(value: string): string {
    return value.replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char] ?? char);
}

export function writeJsonBlock(block: HTMLElement, body: string, ctx: BlockActionContext): void {
    writeBody(block, body, ctx);
}

export function runJsonBlockTool(action: string, block: HTMLElement, ctx: BlockActionContext, override?: HTMLElement): void {
    const state = jsonBlockState(block, { view: 'source', fold: 2 }, ctx.sourceNoteId ?? null);
    const host = override ?? hostOf(block);
    if (!host)
        return;
    const { document } = documentFor(block, state);
    if (action === 'show-source') {
        state.mode = 'source';
        block.dataset.jsonMode = 'source';
        host.hidden = true;
        const pre = block.querySelector<HTMLElement>(':scope > pre');
        if (pre)
            pre.hidden = false;
        return;
    }
    if (action === 'copy') {
        void copyText(jsonBlockBody(block), ctx);
        return;
    }
    if (action === 'reformat') {
        if (document)
            writeReformatted(block, document, ctx, state);
        return;
    }
    if (!document)
        return;
    if (action === 'fold-all') {
        foldAllJsonTree(host, document, !allCollapsed(document));
        rememberFoldExceptions(state);
        return;
    }
    if (action === 'expand-all') {
        foldAllJsonTree(host, document, false);
        rememberFoldExceptions(state);
        return;
    }
    if (action === 'validate') {
        const issues = validateJsonDocument(document.root);
        ctx.api.toast({
            title: issues.length ? t('preview.json_issues', { count: issues.length }) : t('preview.json_copied'),
            tone: issues.length ? 'warning' : 'success',
            duration: 6000,
        });
        return;
    }
    if (action === 'copy-path') {
        void copyText(formatJsonPath(selectedPath(host)), ctx);
        return;
    }
    if (action === 'export-svg') {
        exportSvg(jsonMapSvg(document, host, jsonFilterKept(document.root, state.filter)), ctx);
        return;
    }
    if (action === 'export-png') {
        exportPng(jsonMapSvg(document, host, jsonFilterKept(document.root, state.filter)), ctx);
        return;
    }
    if (action === 'fit') {
        fitJsonMap(host, state.map);
        return;
    }
    if (action === 'fold-all-map') {
        // One button for both directions, the way the tree's collapse-all works: which way it goes is
        // decided from the document in front of the reader, not from a label that cannot know.
        foldAllJsonMap(document, host, state.map, !allCollapsed(document), jsonFilterKept(document.root, state.filter));
        rememberFoldExceptions(state);
        return;
    }
    if (action === 'center') {
        centerJsonMap(host, state.map);
        return;
    }
    if (action === 'zoom-in' || action === 'zoom-out') {
        zoomJsonMap(host, state.map, action === 'zoom-in' ? 1.2 : 1 / 1.2);
        return;
    }
    if (action === 'fullscreen')
        enterJsonFullscreen(block, host, ctx);
    if (action === 'exit-fullscreen')
        leaveJsonFullscreen(block, ctx);
    if (action === 'copy-json')
        void copyText(jsonBlockBody(block), ctx);
}

export function allCollapsed(document: JsonDocument): boolean {
    let containers = 0;
    let folded = 0;
    const walk = (node: JsonNode): void => {
        if (!node.children?.length)
            return;
        containers++;
        if (node.collapsed)
            folded++;
        node.children.forEach(walk);
    };
    walk(document.root);
    return containers > 1 && folded === containers - 1;
}

export function selectedPath(host: HTMLElement): JsonPath {
    const row = host.querySelector<HTMLElement>('.jt-row.is-selected, .jm-card.is-selected, .jm-row.is-selected');
    return row ? pathOf(row) : [];
}
