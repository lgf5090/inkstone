import { t } from '../../lib/i18n';
import { escapeHtml } from '../../lib/markdown/renderer';
import type { JsonDocument, JsonNode, JsonPath } from '../../lib/markdown/json-view';
import { displayValue, formatJsonPath, JSON_VIEW_MAX_MAP_NODES, layoutJsonMap, mapLinkPath, pathKey, writeJsonNode, type MapLayout, type MapRow, type MapSlot } from '../../lib/markdown/json-view'
import { showJsonMapMenu, moveMapMenuFocus, zoomJsonMap, fitJsonMap, scheduleFit, walkTo } from './json-map-view-actions'
export * from './json-map-view-actions'

export interface JsonMapCamera {
    x: number
    y: number
    scale: number
}

export interface JsonMapView {
    camera: JsonMapCamera
    fitted: boolean
}

export const MIN_SCALE = 0.25;

export const MAX_SCALE = 3;

export const VALUE_LIMIT = 60;

export const HANDLE_WIDTH = 22;

export const CHIP_WIDTH = 19;

export const CARD_BORDER = 2;

export const DEFAULT_FONT_SIZE = 11.5;

export const INLINE_MAX_HEIGHT = 720;

export const SVG_TOKENS = {
    page: '--bg-base',
    card: '--bg-surface',
    edge: '--border-strong',
    text: '--text-primary',
    key: '--syntax-property',
    string: '--syntax-string',
    number: '--syntax-number',
    constant: '--syntax-constant',
    faint: '--text-quaternary',
    label: '--text-secondary',
} as const;

export const FALLBACK_COLOUR: Record<keyof typeof SVG_TOKENS, string> = {
    page: '#fafafa',
    card: '#ffffff',
    edge: '#d0d0d0',
    text: '#222222',
    key: '#8d4500',
    string: '#032f62',
    number: '#005cc5',
    constant: '#6f42c1',
    faint: '#999999',
    label: '#57606a',
};

export let measureContext: CanvasRenderingContext2D | null = null;

export function context(): CanvasRenderingContext2D | null {
    if (!measureContext) {
        const canvas = document.createElement('canvas');
        canvas.width = 1;
        canvas.height = 1;
        measureContext = canvas.getContext('2d', { willReadFrequently: true });
    }
    return measureContext;
}

export interface Measurer {
    width: (text: string) => number
    /** The size the rows paint at, which the export has to repeat for its advances to line up. */
    fontSize: number
    /** `token` as a literal colour an exported SVG may carry, or `fallback` if it cannot be resolved. */
    colour: (token: string, fallback: string) => string
}

export function createMeasurer(host: HTMLElement): Measurer {
    const style = getComputedStyle(host);
    const painter = context();
    if (painter)
        painter.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    return {
        width: text => (painter ? painter.measureText(text).width : text.length * 7),
        fontSize: Number.parseFloat(style.fontSize) || DEFAULT_FONT_SIZE,
        colour: (token, fallback) => resolveColour(style.getPropertyValue(token), fallback, painter),
    };
}

export const COLOUR_SENTINEL = '#010203';

export function resolveColour(raw: string, fallback: string, painter: CanvasRenderingContext2D | null): string {
    const value = raw.trim();
    if (!value)
        return fallback;
    if (!painter)
        return /^#[\da-f]{6}$/i.test(value) ? value : fallback;
    painter.fillStyle = COLOUR_SENTINEL;
    painter.fillStyle = value;
    if (painter.fillStyle === COLOUR_SENTINEL)
        return fallback;
    painter.clearRect(0, 0, 1, 1);
    painter.fillRect(0, 0, 1, 1);
    const [red, green, blue, alpha] = painter.getImageData(0, 0, 1, 1).data;
    if (alpha === 255)
        return `#${[red, green, blue].map(channel => channel.toString(16).padStart(2, '0')).join('')}`;
    return `rgba(${red}, ${green}, ${blue}, ${(alpha / 255).toFixed(2)})`;
}

export const HEX_COLOUR = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

export function isColourText(node: JsonNode): boolean {
    return node.kind === 'string' && typeof node.value === 'string' && HEX_COLOUR.test(node.value);
}

export function jsonMapValue(node: JsonNode, hidden: number): string {
    const extra = hidden > 0 ? ` +${hidden}` : '';
    if (node.kind === 'array') {
        const count = node.children?.length ?? 0;
        return `[${t(count === 1 ? 'preview.json_map_item_one' : 'preview.json_map_item_other', { count })}]${extra}`;
    }
    if (node.kind === 'object') {
        const count = node.children?.length ?? 0;
        return `{${t(count === 1 ? 'preview.json_map_key_one' : 'preview.json_map_key_other', { count })}}${extra}`;
    }
    return displayValue(node, VALUE_LIMIT);
}

export const lastLayout = new WeakMap<HTMLElement, { document: JsonDocument, layout: MapLayout, measurer: Measurer }>();

export function layoutFrom(measurer: Measurer, document: JsonDocument, keep?: (node: JsonNode, path: JsonPath) => boolean): MapLayout {
    return layoutJsonMap(document.root, {
        maxNodes: JSON_VIEW_MAX_MAP_NODES,
        keep,
        valueFor: (node, hidden) => jsonMapValue(node, hidden),
        // Every row pays the handle column, folded or not: a leaf's key starts on the same vertical line
        // as a branch's, which is only true if the layout sized the card for the spacer it paints.
        measure: row => Math.ceil(measurer.width(row.label))
          + HANDLE_WIDTH
          + (isColourText(row.node) ? CHIP_WIDTH : 0)
          + CARD_BORDER,
    });
}

export function applyCamera(host: HTMLElement, camera: JsonMapCamera): void {
    const canvas = host.querySelector<HTMLElement>('[data-json-map-canvas]');
    if (canvas)
        canvas.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale})`;
    // Both overlays name a place on the canvas, so a camera change retires them rather than drifting.
    host.querySelector('[data-json-detail]')?.remove();
    host.querySelector('[data-json-map-menu]')?.remove();
    releaseOutsideCloser();
}

export function sizeHost(host: HTMLElement, layout: MapLayout): void {
    if (host.closest('[data-json-fullscreen-stage]')) {
        host.style.height = '';
        return;
    }
    const cap = Math.max(240, Math.min(INLINE_MAX_HEIGHT, Math.round(window.innerHeight * 0.72)));
    const needed = Math.ceil(layout.height) + 16;
    host.style.height = `${Math.max(200, Math.min(cap, needed))}px`;
}

export function resizeJsonMapHost(host: HTMLElement): void {
    const cached = lastLayout.get(host);
    if (cached)
        sizeHost(host, cached.layout);
}

export function renderJsonMap(
    host: HTMLElement,
    document: JsonDocument,
    view: JsonMapView,
    kept?: Set<string> | null,
): void {
    const measurer = createMeasurer(host);
    const keep = kept ? (_node: JsonNode, path: JsonPath) => kept.has(pathKey(path)) : undefined;
    const layout = layoutFrom(measurer, document, keep);
    lastLayout.set(host, { document, layout, measurer });
    const links = layout.links
        .map(link => `<path class="jm-link" d="${mapLinkPath(link)}"/>`)
        .join('');
    const labels = layout.links
        .filter(link => link.label)
        .map(link => `<text class="jm-edge-label" x="${link.x}" y="${link.y}">${escapeHtml(link.label)}</text>`)
        .join('');
    const cards = layout.slots.map(slot => cardHtml(slot, layout)).join('');
    // A filter that matches nothing has to say so: the alternative is a picture of one empty card, which
    // reads as "this document is empty" rather than "nothing in it matched what you typed". The card still
    // counts what the filter hid, so the test is on what it *kept*, not on there being any line at all.
    const nothingKept = Boolean(keep) && layout.slots.every(slot => slot.rows.every(row => row.more));
    host.innerHTML = [
        layout.truncated ? `<p class="json-view-note">${escapeHtml(t('preview.json_map_limit', { max: JSON_VIEW_MAX_MAP_NODES }))}</p>` : '',
        nothingKept ? `<p class="json-view-note">${escapeHtml(t('preview.json_no_matches'))}</p>` : '',
        '<div class="jm-canvas" data-json-map-canvas>',
        `<svg class="jm-links" width="${layout.width}" height="${layout.height}" aria-hidden="true">${links}${labels}</svg>`,
        cards,
        '</div>',
    ].join('');
    // The keyboard pan listens on the host, so the host has to be reachable by Tab. Without this the
    // arrow-key handler was dead code, which is how a "works with the keyboard" claim dies in review.
    host.tabIndex = 0;
    host.setAttribute('role', 'group');
    host.setAttribute('aria-label', t('preview.json_view_map'));
    sizeHost(host, layout);
    if (!view.fitted) {
        if (fitJsonMap(host, view))
            view.fitted = true;
        else
            scheduleFit(host, view);
    }
    applyCamera(host, view.camera);
    installMapGestures(host, view);
}

export function emptyRowHtml(layout: MapLayout): string {
    return `<div class="jm-row jm-row--empty" style="top:${layout.cardPadding}px; height:${layout.rowHeight}px; left:${layout.cardPadding}px; right:${layout.cardPadding}px">`
      + `<span class="jm-empty">${escapeHtml(t('preview.json_empty_container'))}</span></div>`;
}

export function cardHtml(slot: MapSlot, layout: MapLayout): string {
    const rows = slot.rows.length > 0
        ? slot.rows.map((row, index) => rowHtml(row, slot, layout, index)).join('')
        : emptyRowHtml(layout);
    return `<div class="jm-card jm-card--${slot.node.kind}${slot.rows.some(row => row.cards.length > 1) ? ' jm-card--fan' : ''}"`
      + ` tabindex="0" role="group" aria-label="${escapeHtml(slot.edgeLabel || t('preview.json_view_map'))}"`
      + ` data-jm-path="${escapeHtml(pathKey(slot.path))}"`
      + ` style="left:${slot.x}px; top:${slot.y - slot.h / 2}px; width:${slot.w}px; height:${slot.h}px">`
      + rows
      + '</div>';
}

export function rowHtml(row: MapRow, slot: MapSlot, layout: MapLayout, index: number): string {
    const top = row.y - (slot.y - slot.h / 2) - layout.rowHeight / 2;
    const style = ` style="top:${top}px; height:${layout.rowHeight}px; left:${layout.cardPadding}px; right:${layout.cardPadding}px"`;
    const path = escapeHtml(pathKey(row.path));
    if (row.more) {
        // The card is narrower than the document, and says by how much rather than letting the reader
        // count what is on screen and conclude that is all there is.
        return `<div class="jm-row jm-row--more" data-jm-path="${path}"${style}>`
          + `<span class="jm-more">${escapeHtml(row.value)}</span></div>`;
    }
    const node = row.node;
    const chip = isColourText(node)
        ? `<span class="jm-chip" style="background:${escapeHtml(String(node.value))}"></span>`
        : '';
    const fold = row.branch
        ? `<button type="button" class="jm-fold" data-jm="fold" data-jm-path="${path}"`
          + ` aria-label="${escapeHtml(t(node.collapsed ? 'preview.json_expand' : 'preview.json_fold'))}"`
          + ` aria-expanded="${String(!node.collapsed)}">${node.collapsed ? '+' : '−'}</button>`
        : `<span class="jm-fold jm-fold--none" aria-hidden="true"></span>`;
    const name = row.key ? `<span class="jm-key">${escapeHtml(`${row.key}: `)}</span>` : '';
    return `<div class="jm-row${row.branch ? ' jm-row--branch' : ''}${index > 0 ? ' jm-row--rule' : ''}" data-jm-path="${path}"${style}>`
      + fold
      + name
      + `<span class="jm-value jm-value--${node.kind}">${chip}${escapeHtml(row.value)}</span>`
      + '</div>';
}

export const gestures = new WeakMap<HTMLElement, { view: JsonMapView, off: () => void }>();

export function installMapGestures(host: HTMLElement, view: JsonMapView): void {
    if (!host.querySelector('[data-json-map-canvas]'))
        return;
    // A fold or a filter redraws into the *same* host, and `addEventListener` does not replace what is
    // already there: two draws meant two context-menu handlers, and the second one deleted the menu the
    // first had just opened and focused — so the card menu opened and vanished with focus on `<body>`.
    if (gestures.get(host)?.view === view)
        return;
    gestures.get(host)?.off();
    const camera = view.camera;
    let drag: { pointerId: number, x: number, y: number, left: number, top: number } | null = null;

    host.onpointerdown = (event: PointerEvent) => {
        // Text inside an open overlay is there to be selected, not to start a pan; and a press on a card is
        // a press on a member, which the block's own click route answers.
        if ((event.target as Element).closest('.jm-detail, .jm-map-menu, .jm-card'))
            return;
        drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: camera.x, top: camera.y };
        host.setPointerCapture(event.pointerId);
        host.classList.add('is-dragging');
    };
    host.onpointermove = (event: PointerEvent) => {
        if (!drag || drag.pointerId !== event.pointerId)
            return;
        const dx = event.clientX - drag.x;
        const dy = event.clientY - drag.y;
        // Under a threshold the pointer is a hand that trembled, not a pan, and moving the camera would
        // also close whatever overlay the reader was reading.
        if (Math.abs(dx) + Math.abs(dy) <= 3)
            return;
        camera.x = drag.left + dx;
        camera.y = drag.top + dy;
        applyCamera(host, camera);
    };
    const release = (event: PointerEvent) => {
        if (!drag || drag.pointerId !== event.pointerId)
            return;
        drag = null;
        host.classList.remove('is-dragging');
        if (host.hasPointerCapture(event.pointerId))
            host.releasePointerCapture(event.pointerId);
    };
    host.onpointerup = release;
    host.onpointercancel = release;

    const wheel = (event: WheelEvent): void => {
        if (!event.ctrlKey && !event.metaKey)
            return;
        event.preventDefault();
        zoomJsonMap(host, view, event.deltaY < 0 ? 1.12 : 1 / 1.12, event.clientX, event.clientY);
    };

    const dblclick = (event: MouseEvent): void => {
        const row = (event.target as Element).closest<HTMLElement>('[data-jm-path]');
        const path = row ? parsePath(row.dataset.jmPath) : null;
        if (!path || path.length === 0)
            return;
        event.preventDefault();
        host.dispatchEvent(new CustomEvent('jsonmapopen', { bubbles: true, composed: true, detail: { path, edit: true } }));
    };

    const contextmenu = (event: MouseEvent): void => {
        const anchor = (event.target as Element).closest<HTMLElement>('[data-jm-path]');
        const path = anchor ? parsePath(anchor.dataset.jmPath) : null;
        if (!anchor || !path)
            return;
        event.preventDefault();
        // The press named one member, so the member's menu answers and the block's menu does not: the live
        // preview asks for the note menu from an ancestor of this host, and without stopping here a reader
        // right-clicking a card got *both* — the block menu painted over the card menu, and its search box
        // took the focus the card menu had just asked for. The block menu stays one right-click away on the
        // canvas around the cards, where nothing here claims the gesture.
        event.stopPropagation();
        const cached = lastLayout.get(host);
        if (cached)
            showJsonMapMenu(host, cached.document, path, event.clientX, event.clientY);
    };

    // A right-click's `mousedown` has a default action of its own — moving the caret — and it runs *after*
    // the `contextmenu` handler has finished. Without this, the menu opens, focuses its first item, and the
    // browser then puts the caret back in the editor behind it: a menu that cannot be driven by keyboard.
    // Measured in a real browser, where the block sits inside a `contenteditable` live preview.
    const mousedown = (event: MouseEvent): void => {
        if (event.button === 2 && (event.target as Element).closest('[data-jm-path]'))
            event.preventDefault();
    };

    const keydown = (event: KeyboardEvent): void => {
        if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
            const card = (event.target as Element).closest<HTMLElement>('.jm-card[data-jm-path]');
            if (!card)
                return;
            const path = parsePath(card.dataset.jmPath);
            if (!path)
                return;
            event.preventDefault();
            const cached = lastLayout.get(host);
            if (cached)
                showJsonDetail(host, cached.document, path, card);
            return;
        }
        const menu = host.querySelector<HTMLElement>('[data-json-map-menu]');
        if (menu?.contains(event.target as Node) && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault();
            moveMapMenuFocus(menu, event.key === 'ArrowDown');
            return;
        }
        if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
            const anchor = (event.target as Element).closest<HTMLElement>('.jm-card[data-jm-path]');
            const cached = lastLayout.get(host);
            if (!anchor || !cached)
                return;
            const path = parsePath(anchor.dataset.jmPath) ?? [];
            event.preventDefault();
            const box = anchor.getBoundingClientRect();
            const own = host.getBoundingClientRect();
            showJsonMapMenu(host, cached.document, path, box.left - own.left, box.bottom - own.top + 2);
            return;
        }
        if (event.key === 'Escape') {
            if (!host.querySelector('[data-json-detail], [data-json-map-menu]'))
                return;
            event.preventDefault();
            closeMapOverlays(host);
            host.focus();
            return;
        }
        if (event.target !== host && !(event.target as Element).closest?.('.jm-card'))
            return;
        const step = event.shiftKey ? 80 : 24;
        if (event.key === 'ArrowLeft')
            camera.x += step;
        else if (event.key === 'ArrowRight')
            camera.x -= step;
        else if (event.key === 'ArrowUp')
            camera.y += step;
        else if (event.key === 'ArrowDown')
            camera.y -= step;
        else
            return;
        event.preventDefault();
        applyCamera(host, camera);
    };

    host.addEventListener('wheel', wheel, { passive: false });
    host.addEventListener('dblclick', dblclick);
    host.addEventListener('mousedown', mousedown);
    host.addEventListener('contextmenu', contextmenu);
    host.addEventListener('keydown', keydown);
    gestures.set(host, {
        view,
        off: () => {
            host.removeEventListener('wheel', wheel);
            host.removeEventListener('dblclick', dblclick);
            host.removeEventListener('mousedown', mousedown);
            host.removeEventListener('contextmenu', contextmenu);
            host.removeEventListener('keydown', keydown);
            host.onpointerdown = null;
            host.onpointermove = null;
            host.onpointerup = null;
            host.onpointercancel = null;
        },
    });
}

export function parsePath(raw: string | undefined): JsonPath | null {
    try {
        const parsed: unknown = JSON.parse(raw ?? 'null');
        return Array.isArray(parsed) ? parsed as JsonPath : null;
    }
    catch {
        return null;
    }
}

export let outsideCloser: ((event: PointerEvent) => void) | null = null;

export function releaseOutsideCloser(): void {
    if (!outsideCloser)
        return;
    document.removeEventListener('pointerdown', outsideCloser, true);
    outsideCloser = null;
}

export function armOutsideCloser(host: HTMLElement, keep: Selectors): void {
    releaseOutsideCloser();
    outsideCloser = (event: PointerEvent) => {
        const target = event.target as Element;
        if (keep.some(selector => target.closest(selector)))
            return;
        closeMapOverlays(host);
    };
    document.addEventListener('pointerdown', outsideCloser, true);
}

export type Selectors = string[];

export function closeMapOverlays(host: HTMLElement): void {
    host.querySelector('[data-json-detail]')?.remove();
    host.querySelector('[data-json-map-menu]')?.remove();
    releaseOutsideCloser();
}

export function placeOverlay(card: HTMLElement, host: HTMLElement, left: number, top: number): void {
    const own = host.getBoundingClientRect();
    card.style.left = '0px';
    card.style.top = '0px';
    const size = card.getBoundingClientRect();
    const maxLeft = Math.max(8, own.width - size.width - 8);
    const maxTop = Math.max(8, own.height - size.height - 8);
    card.style.left = `${Math.round(Math.min(Math.max(8, left), maxLeft))}px`;
    card.style.top = `${Math.round(Math.min(Math.max(8, top), maxTop))}px`;
}

export function showJsonDetail(host: HTMLElement, document: JsonDocument, path: JsonPath, anchor: HTMLElement): void {
    host.querySelector('[data-json-detail]')?.remove();
    const node = walkTo(document.root, path);
    if (!node)
        return;
    const body = writeJsonNode(document, node);
    const card = host.ownerDocument.createElement('div');
    card.className = 'jm-detail';
    card.dataset.jsonDetail = '';
    card.dataset.jmPath = pathKey(path);
    card.tabIndex = -1;
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', t('preview.json_detail_title'));
    const id = `jm-detail-path-${pathKey(path).replace(/[^\w-]/g, '')}`;
    card.innerHTML = [
        '<div class="jm-detail-head">',
        `<span class="jm-detail-title">${escapeHtml(t('preview.json_detail_title'))}</span>`,
        `<span class="jm-detail-kind">${escapeHtml(node.kind)}</span>`,
        `<button type="button" class="jm-detail-close" data-jt="close-detail" aria-label="${escapeHtml(t('common.close'))}">×</button>`,
        '</div>',
        `<pre class="jm-detail-body">${escapeHtml(body)}</pre>`,
        `<label class="jm-detail-label" for="${escapeHtml(id)}">${escapeHtml(t('preview.json_path'))}</label>`,
        `<input id="${escapeHtml(id)}" class="jm-detail-path" readonly value="${escapeHtml(formatJsonPath(path))}">`,
        '<div class="jm-detail-actions">',
        `<button type="button" class="jm-detail-copy" data-jt="copy-value">${escapeHtml(t('preview.json_detail_copy_value'))}</button>`,
        `<button type="button" class="jm-detail-copy" data-jt="copy-path">${escapeHtml(t('preview.json_copy_path'))}</button>`,
        '</div>',
    ].join('');
    host.appendChild(card);
    const box = anchor.getBoundingClientRect();
    const own = host.getBoundingClientRect();
    placeOverlay(card, host, box.right - own.left + 10, box.top - own.top);
    card.focus();
    armOutsideCloser(host, ['.jm-detail', '.jm-card', '.jm-map-menu']);
}
