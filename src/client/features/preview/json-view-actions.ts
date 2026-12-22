import { hostOf, pathOf, documentFor, walkTo, controlFor, rememberFoldExceptions, writeBody } from './json-view-mount'
import type {  } from './json-view-mount'
import { t } from '../../lib/i18n';
import { isImeComposing, isEnterKey } from '../../lib/ime';

import type { JsonDocument, JsonNode, JsonPath } from '../../lib/markdown/json-view'
import { formatJsonPath, pathKey, reindentJsonDocument, writeJsonNode } from '../../lib/markdown/json-view'
import type { JsonViewControl } from './json-tree-view';
import { handleBlockToolbarClick } from './block-actions';
import { applyJsonAction, expandJsonNode, jsonFilterKept, renderJsonTree } from './json-tree-view'
import { closeMapOverlays, fitJsonMap, foldAllJsonMap, resizeJsonMapHost, showJsonDetail, toggleJsonMapNode } from './json-map-view'
import { jsonBlockState, rebuildJsonBlockHead, type JsonBlockState } from './json-block-toolbar'
import type { BlockActionContext } from './block-overlay';

export function detailBody(document: JsonDocument, path: JsonPath): string {
    const node = walkTo(document.root, path);
    return node ? writeJsonNode(document, node) : '';
}

export function writeReformatted(block: HTMLElement, document: JsonDocument, ctx: BlockActionContext, state: JsonBlockState): void {
    const body = reindentJsonDocument(document, document.indent);
    if (writeBody(block, `${body}\n`, ctx))
        state.document = null;
}

export async function copyText(text: string, ctx: BlockActionContext): Promise<void> {
    if (!navigator.clipboard?.writeText) {
        ctx.api.toast({ title: t('preview.could_not_copy'), tone: 'danger' });
        return;
    }
    try {
        await navigator.clipboard.writeText(text);
        ctx.api.toast({ title: t('common.copied'), tone: 'success', duration: 3000 });
    }
    catch {
        ctx.api.toast({ title: t('preview.could_not_copy'), tone: 'danger' });
    }
}

export function download(name: string, blob: Blob): void {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function exportSvg(svg: string, ctx: BlockActionContext): void {
    download('json-mind-map.svg', new Blob([svg], { type: 'image/svg+xml' }));
    ctx.api.toast({ title: t('preview.json_export_svg'), tone: 'success', duration: 3000 });
}

export function exportPng(svg: string, ctx: BlockActionContext): void {
    const image = new Image();
    const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    image.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.min(8192, image.naturalWidth * 2));
        canvas.height = Math.max(1, Math.min(8192, image.naturalHeight * 2));
        const context = canvas.getContext('2d');
        if (!context) {
            ctx.api.toast({ title: t('preview.json_export_failed'), tone: 'danger' });
            return;
        }
        context.scale(2, 2);
        context.drawImage(image, 0, 0);
        canvas.toBlob((blob) => {
            if (blob)
                download('json-mind-map.png', blob);
            else
                ctx.api.toast({ title: t('preview.json_export_failed'), tone: 'danger' });
        }, 'image/png');
    };
    image.onerror = () => ctx.api.toast({ title: t('preview.json_export_failed'), tone: 'danger' });
    image.src = url;
}

export function routeJsonViewPress(target: HTMLElement, block: HTMLElement, ctx: BlockActionContext): void {
    const host = hostOf(block);
    if (!host)
        return;
    const state = jsonBlockState(block, { view: 'source', fold: 2 }, ctx.sourceNoteId ?? null);
    const { document } = documentFor(block, state);
    if (!document)
        return;
    const control = controlFor(block, ctx, state, host);
    const path = pathOf(target);

    const kept = jsonFilterKept(document.root, state.filter);

    const fold = target.closest<HTMLElement>('[data-jm="fold"]');
    if (fold) {
        toggleJsonMapNode(document, host, state.map, path, kept);
        rememberFoldExceptions(state);
        return;
    }
    const press = target.closest<HTMLElement>('[data-jt]');
    if (!press) {
        markSelected(host, target);
        // A press on a card's body or on one of its rows asks the same question a reader asks out loud
        // when a map gets big: what exactly is this member? The detail card answers it with the member's
        // own text and the path that names it, both of which survive being pasted elsewhere.
        const member = target.closest<HTMLElement>('[data-jm-path]');
        if (member && !target.closest('.jm-detail, .jm-map-menu'))
            showJsonDetail(host, document, path, member);
        return;
    }
    if (target.closest('.jm-map-menu'))
        closeMapOverlays(host);
    const action = press.dataset.jt!;
    if (action === 'close-detail') {
        closeMapOverlays(host);
        // The × is a control the reader was inside; leaving them with focus on the canvas behind it is
        // what the app's other closers do, and what keeps the next Tab in the right place.
        host.focus();
        return;
    }
    if (action === 'copy-value' || action === 'copy-path') {
        void copyText(action === 'copy-path' ? formatJsonPath(path) : detailBody(document, path), ctx);
        return;
    }
    // The map's own menu. Each item is a `[data-jt]` button carrying the path it acts on, so it reaches the
    // same operation the tree's buttons and the detail card use rather than a second copy of it.
    if (action === 'fold-branch' || action === 'expand-branch') {
        toggleJsonMapNode(document, host, state.map, path, kept);
        rememberFoldExceptions(state);
        return;
    }
    if (action === 'fold-all-map' || action === 'expand-all-map') {
        foldAllJsonMap(document, host, state.map, action === 'fold-all-map', kept);
        rememberFoldExceptions(state);
        return;
    }
    if (action === 'open-in-tree') {
        host.dispatchEvent(new CustomEvent('jsonmapopen', { bubbles: true, composed: true, detail: { path, edit: false } }));
        return;
    }
    if (action === 'edit-key' || action === 'edit-value') {
        startInlineEdit(press, action === 'edit-key' ? 'key' : 'value', document, path, control, host, state);
        return;
    }
    const result = applyJsonAction(action, document, path, control);
    if (result === 'declined')
        return;
    if (result === 'noop') {
        // A fold changes nothing about the note, so it is applied to the DOM the reader is looking at
        // rather than round-tripping through a re-render that would lose their scroll position.
        if (action === 'fold' || action === 'fold-all') {
            const node = walkTo(document.root, path);
            if (node?.collapsed)
                host.querySelector<HTMLElement>(`[data-jt-node="${cssEscape(pathKey(path))}"]`)?.classList.add('is-collapsed');
            else
                expandJsonNode(host, path);
            rememberFoldExceptions(state);
        }
        return;
    }
    rememberFoldExceptions(state);
    state.document = null;
}

export function cssEscape(value: string): string {
    return value.replace(/[\\"]/g, match => `\\${match}`);
}

export function markSelected(host: HTMLElement, target: HTMLElement): void {
    const row = target.closest<HTMLElement>('[data-path], [data-jm-path]');
    host.querySelectorAll('.is-selected').forEach(node => node.classList.remove('is-selected'));
    row?.classList.add('is-selected');
}

export function startInlineEdit(
    span: HTMLElement,
    field: 'key' | 'value',
    document: JsonDocument,
    path: JsonPath,
    control: JsonViewControl,
    host: HTMLElement,
    state: JsonBlockState,
): void {
    if (span.querySelector('input'))
        return;
    const node = walkTo(document.root, path);
    if (!node)
        return;
    const before = field === 'key' ? (node.key ?? '') : displayFor(node);
    const input = span.ownerDocument.createElement('input');
    input.className = 'jt-input';
    input.value = before;
    input.setAttribute('aria-label', t(field === 'key' ? 'preview.json_edit_key' : 'preview.json_edit_value'));
    const width = Math.min(480, Math.max(80, before.length * 8 + 24));
    input.style.width = `${width}px`;
    span.replaceChildren(input);
    input.focus();
    input.select();
    let settled = false;
    const finish = (commit: boolean): void => {
        if (settled)
            return;
        settled = true;
        const text = input.value;
        // Put the editor away before anything asks for a redraw. The guard in `renderJsonTree` exists so a
        // keystroke in the other pane cannot pull the caret out mid-word, and while this input still
        // holds focus it correctly refuses every rebuild — including the one that would show the edit
        // the reader just committed, which is what left the view blank for a frame.
        input.blur();
        input.remove();
        if (!commit || text === before) {
            // Nothing changed, so the only thing to undo is the editor itself. Re-rendering from the
            // model puts the span back exactly as it was, including the truncation a long value shows.
            renderJsonTree(host, document, control, null);
            return;
        }
        const result = applyJsonAction(field === 'key' ? 'rename' : 'value', document, path, control, text);
        if (result !== 'declined') {
            state.document = null;
            rememberFoldExceptions(state);
        }
    };
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('keydown', (event: KeyboardEvent) => {
        if (isImeComposing(event)) return;
        if (isEnterKey(event)) {
            event.preventDefault();
            event.stopPropagation();
            finish(true);
        }
        else if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            finish(false);
        }
    });
}

export function displayFor(node: JsonNode): string {
    if (node.children)
        return '';
    if (node.kind === 'string')
        return typeof node.value === 'string' ? node.value : '';
    return node.literal ?? String(node.value ?? '');
}

export function enterJsonFullscreen(block: HTMLElement, host: HTMLElement, ctx: BlockActionContext): void {
    if (block.classList.contains('is-json-fullscreen'))
        return;
    const state = jsonBlockState(block, { view: 'map', fold: 2 }, ctx.sourceNoteId ?? null);
    const slot = block.ownerDocument.createComment('json-fullscreen-slot');
    block.parentNode?.insertBefore(slot, block);
    (block as HTMLElement & { jsonSlot?: Comment }).jsonSlot = slot;
    const stage = block.ownerDocument.createElement('div');
    stage.className = 'ink-prose json-fs-stage';
    stage.dataset.jsonFullscreenStage = '';
    block.ownerDocument.body.appendChild(stage);
    stage.appendChild(block);
    // Both preview surfaces delegate their block-toolbar clicks from their own container, and this block
    // has just left it: moved onto `<body>`, a press on the head or on a fold handle bubbles to nothing,
    // and every tool in the full-screen view is dead while looking entirely wired. The stage carries the
    // same route for exactly as long as it holds the block.
    const press = (event: MouseEvent): void => {
        handleBlockToolbarClick(event, event.target as HTMLElement, ctx);
    };
    stage.addEventListener('click', press);
    const esc = (event: KeyboardEvent): void => {
        if (event.key !== 'Escape')
            return;
        // This listener is on `document` in the capture phase, so it sees the press before the map does.
        // Escape with an overlay open means "put the card away", not "throw me out of the full-screen view",
        // and the map's own handler is the one that closes it — so stand aside while one is on screen.
        if (host.querySelector('[data-json-detail], [data-json-map-menu]'))
            return;
        event.stopPropagation();
        leaveJsonFullscreen(block, ctx);
    };
    block.ownerDocument.addEventListener('keydown', esc, true);
    openStage = {
        block,
        stage,
        dispose: () => stage.removeEventListener('click', press),
        closeEsc: () => block.ownerDocument.removeEventListener('keydown', esc, true),
    };
    block.classList.add('is-json-fullscreen');
    // The head is the overlay's only tool surface, so it takes over the whole tool list — including the
    // press that leaves again. Rebuilding goes through the toolbar module, which is where that list lives.
    state.fullscreen = true;
    rebuildJsonBlockHead(block, ctx);
    // The inline box grew to fit the picture it was drawn into; the stage is the window now, and that
    // leftover pixel height would stay as a band of empty field under the map.
    host.style.height = '';
    // A write from inside the overlay replaces the block in the note, which would leave this copy
    // orphaned and every later edit landing on a different element. Leaving first is the honest answer.
    const original = ctx.api.editContent;
    ctx.api.editContent = (noteId: string, next: string) => {
        leaveJsonFullscreen(block, ctx);
        original(noteId, next);
    };
    // The overlay draws at the size of the window, so the fit the inline block settled on is no longer
    // the right one; `fitted` is reset so the first frame of the big view is fitted to the big box.
    state.map.fitted = false;
    fitJsonMap(host, state.map);
}

export function leaveJsonFullscreen(block: HTMLElement, ctx: BlockActionContext): void {
    if (!block.classList.contains('is-json-fullscreen'))
        return;
    const state = jsonBlockState(block, { view: 'map', fold: 2 }, ctx.sourceNoteId ?? null);
    block.classList.remove('is-json-fullscreen');
    state.fullscreen = false;
    closeMapOverlays(block);
    // Read the stage while the block is still inside it: once the block is put back, `closest` from the
    // block can no longer reach the wrapper and the empty stage would stay on the page covering the app.
    const stage = block.closest<HTMLElement>('[data-json-fullscreen-stage]');
    const slot = (block as HTMLElement & { jsonSlot?: Comment }).jsonSlot;
    slot?.parentNode?.insertBefore(block, slot);
    slot?.remove();
    stage?.remove();
    delete (block as HTMLElement & { jsonSlot?: Comment }).jsonSlot;
    rebuildJsonBlockHead(block, ctx);
    // Back in the column, the box is the column's again: the height the inline draw asked for has to come
    // back, and the fit the window decided on has to be redone or the reader returns to a map zoomed to a
    // fragment of itself.
    const host = hostOf(block);
    if (host) {
        resizeJsonMapHost(host);
        state.map.fitted = false;
        fitJsonMap(host, state.map);
    }
    if (openStage?.block === block) {
        openStage.closeEsc();
        openStage.dispose();
        openStage = null;
    }
}

let openStage: { block: HTMLElement, stage: HTMLElement, dispose: () => void, closeEsc: () => void } | null = null;

export function reapJsonFullscreen(): boolean {
    if (!openStage || openStage.block.isConnected)
        return false;
    // The Escape handler lives on `document`, not on the stage, so taking the stage down without it leaves
    // a capture-phase listener that stops every later Escape press in the app — the command palette, a
    // dialog, an inline editor — for the rest of the session.
    openStage.closeEsc();
    openStage.dispose();
    openStage.stage.remove();
    openStage = null;
    return true;
}
