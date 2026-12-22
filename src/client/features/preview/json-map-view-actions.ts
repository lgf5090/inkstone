import { MIN_SCALE, MAX_SCALE, HANDLE_WIDTH, CHIP_WIDTH, SVG_TOKENS, FALLBACK_COLOUR, createMeasurer, isColourText, lastLayout, layoutFrom, applyCamera, renderJsonMap, armOutsideCloser, placeOverlay } from './json-map-view'
import type { JsonMapView } from './json-map-view'
import { t } from '../../lib/i18n';
import { escapeHtml } from '../../lib/markdown/renderer';
import type { JsonDocument, JsonNode, JsonPath } from '../../lib/markdown/json-view';
import { isContainerNode, mapLinkPath, pathKey, setCollapsed } from '../../lib/markdown/json-view'

export function showJsonMapMenu(
    host: HTMLElement,
    document: JsonDocument,
    path: JsonPath,
    clientX: number,
    clientY: number,
): void {
    host.querySelector('[data-json-map-menu]')?.remove();
    const node = walkTo(document.root, path);
    if (!node)
        return;
    const own = host.getBoundingClientRect();
    const menu = host.ownerDocument.createElement('div');
    menu.className = 'jm-map-menu';
    menu.dataset.jsonMapMenu = '';
    menu.dataset.jmPath = pathKey(path);
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', t('preview.json_map_menu'));
    const foldable = isContainerNode(node);
    const items: Array<[string, string, boolean]> = [
        [foldable && node.collapsed ? 'expand-branch' : 'fold-branch', t(foldable ? (node.collapsed ? 'preview.json_expand' : 'preview.json_fold') : 'preview.json_fold_branch'), foldable],
        ['expand-all-map', t('preview.json_expand_all'), true],
        ['fold-all-map', t('preview.json_fold_all'), true],
        ['copy-value', t('preview.json_detail_copy_value'), true],
        ['copy-path', t('preview.json_copy_path'), true],
        ['open-in-tree', t('preview.json_map_reveal'), path.length > 0],
    ];
    menu.innerHTML = items
        .filter(([, , enabled]) => enabled)
        .map(([action, label]) => `<button type="button" role="menuitem" class="jm-map-menu-item" data-jt="${action}" data-jm-path="${escapeHtml(pathKey(path))}">${escapeHtml(label)}</button>`)
        .join('');
    host.appendChild(menu);
    placeOverlay(menu, host, clientX - own.left, clientY - own.top);
    const first = menu.querySelector<HTMLElement>('.jm-map-menu-item');
    first?.focus();
    armOutsideCloser(host, ['.jm-detail', '.jm-card', '.jm-map-menu']);
}

export function moveMapMenuFocus(menu: HTMLElement, forward: boolean): void {
    const items = [...menu.querySelectorAll<HTMLElement>('.jm-map-menu-item')];
    const at = items.findIndex(item => item === document.activeElement);
    const next = items[(at + (forward ? 1 : -1) + items.length) % items.length];
    next?.focus();
}

export function zoomJsonMap(host: HTMLElement, view: JsonMapView, factor: number, clientX?: number, clientY?: number): void {
    const camera = view.camera;
    const next = clampScale(camera.scale * factor);
    const box = host.getBoundingClientRect();
    const px = (clientX ?? box.left + box.width / 2) - box.left;
    const py = (clientY ?? box.top + box.height / 2) - box.top;
    const ratio = next / camera.scale;
    camera.x = px - (px - camera.x) * ratio;
    camera.y = py - (py - camera.y) * ratio;
    camera.scale = next;
    applyCamera(host, camera);
}

export function clampScale(value: number): number {
    return Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));
}

export function fitJsonMap(host: HTMLElement, view: JsonMapView): boolean {
    const box = host.getBoundingClientRect();
    const layout = lastLayout.get(host)?.layout;
    if (!layout || !box.width || !box.height)
        return false;
    const scale = clampScale(Math.min(1, (box.width - 24) / layout.width, (box.height - 24) / layout.height));
    // Written into the caller's object rather than replaced by a new one: the pan closures hold this
    // reference, and a fresh object here means the next drag moves the camera the fit just retired — the
    // picture jumps back to where it stood before the fit. Measured in a browser, where fitting on the way
    // into full screen and then dragging did exactly that.
    const camera = view.camera;
    camera.scale = scale;
    camera.x = (box.width - layout.width * scale) / 2;
    camera.y = (box.height - layout.height * scale) / 2;
    applyCamera(host, camera);
    return true;
}

export function scheduleFit(host: HTMLElement, view: JsonMapView): void {
    let tries = 0;
    const attempt = (): void => {
        if (view.fitted || !host.isConnected)
            return;
        if (fitJsonMap(host, view) || ++tries > 30)
            view.fitted = true;
        else
            requestAnimationFrame(attempt);
    };
    requestAnimationFrame(attempt);
}

export function centerJsonMap(host: HTMLElement, view: JsonMapView): void {
    const layout = lastLayout.get(host)?.layout;
    const box = host.getBoundingClientRect();
    if (!layout || !box.width)
        return;
    view.camera.x = (box.width - layout.width * view.camera.scale) / 2;
    view.camera.y = (box.height - layout.height * view.camera.scale) / 2;
    applyCamera(host, view.camera);
}

export function toggleJsonMapNode(document: JsonDocument, host: HTMLElement, view: JsonMapView, path: JsonPath, kept?: Set<string> | null): void {
    const node = walkTo(document.root, path);
    if (!node)
        return;
    setCollapsed(node, !node.collapsed);
    renderJsonMap(host, document, view, kept);
}

export function foldAllJsonMap(document: JsonDocument, host: HTMLElement, view: JsonMapView, collapsed: boolean, kept?: Set<string> | null): void {
    const walk = (node: JsonNode, depth: number): void => {
        if (isContainerNode(node) && depth > 0)
            node.collapsed = collapsed;
        for (const child of node.children ?? [])
            walk(child, depth + 1);
    };
    walk(document.root, 0);
    if (!collapsed)
        document.root.collapsed = false;
    renderJsonMap(host, document, view, kept);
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

export function jsonMapSvg(document: JsonDocument, host: HTMLElement, kept?: Set<string> | null): string {
    const cached = lastLayout.get(host);
    const reuse = cached?.document === document ? cached : null;
    const measurer = reuse?.measurer ?? createMeasurer(host);
    const keep = kept ? (_node: JsonNode, path: JsonPath) => kept.has(pathKey(path)) : undefined;
    const layout = reuse?.layout ?? layoutFrom(measurer, document, keep);
    const colour = {
        page: measurer.colour(SVG_TOKENS.page, FALLBACK_COLOUR.page),
        card: measurer.colour(SVG_TOKENS.card, FALLBACK_COLOUR.card),
        edge: measurer.colour(SVG_TOKENS.edge, FALLBACK_COLOUR.edge),
        text: measurer.colour(SVG_TOKENS.text, FALLBACK_COLOUR.text),
        key: measurer.colour(SVG_TOKENS.key, FALLBACK_COLOUR.key),
        string: measurer.colour(SVG_TOKENS.string, FALLBACK_COLOUR.string),
        number: measurer.colour(SVG_TOKENS.number, FALLBACK_COLOUR.number),
        constant: measurer.colour(SVG_TOKENS.constant, FALLBACK_COLOUR.constant),
        faint: measurer.colour(SVG_TOKENS.faint, FALLBACK_COLOUR.faint),
        label: measurer.colour(SVG_TOKENS.label, FALLBACK_COLOUR.label),
    };
    const valueColour = (kind: string): string => kind === 'string'
        ? colour.string
        : kind === 'number'
            ? colour.number
            : kind === 'boolean'
                ? colour.constant
                : kind === 'null'
                    ? colour.faint
                    : colour.text;
    const font = `font-family="ui-monospace, monospace" font-size="${measurer.fontSize}" dominant-baseline="central"`;
    const links = layout.links.map(link => {
        const path = `<path d="${mapLinkPath(link)}" fill="none" stroke="${colour.edge}" stroke-width="1.4"/>`;
        if (!link.label)
            return path;
        return `${path}<text x="${link.x}" y="${link.y}" font-family="ui-monospace, monospace" font-size="11" text-anchor="middle" dominant-baseline="central" fill="${colour.label}">${escapeXml(link.label)}</text>`;
    }).join('');
    const cards = layout.slots.map((slot) => {
        const rows = slot.rows.map((row) => {
            // The same line the HTML lays out, in the same order and with the same advances, so the
            // exported picture is the picture on screen rather than a reinterpretation of it.
            let x = slot.x + layout.cardPadding + 1;
            let mark = '';
            if (row.more)
                return `<text x="${x}" y="${row.y}" ${font} fill="${colour.label}">${escapeXml(row.value)}</text>`;
            if (row.branch)
                mark += `<text x="${x}" y="${row.y}" font-family="ui-monospace, monospace" font-size="${measurer.fontSize}" fill="${colour.label}">${row.node.collapsed ? '+' : '−'}</text>`;
            x += HANDLE_WIDTH;
            if (row.key) {
                const named = `${row.key}: `;
                mark += `<text x="${x}" y="${row.y}" ${font}><tspan fill="${colour.key}">${escapeXml(named)}</tspan></text>`;
                x += measurer.width(named);
            }
            if (isColourText(row.node)) {
                mark += `<rect x="${x}" y="${row.y - 7}" width="14" height="14" rx="3" fill="${measurer.colour(String(row.node.value), '#000000')}"/>`;
                x += CHIP_WIDTH;
            }
            return `${mark}<text x="${x}" y="${row.y}" ${font} fill="${valueColour(row.node.kind)}">${escapeXml(row.value)}</text>`;
        }).join('');
        const frame = slot.rows.length > 0
            ? rows
            : `<text x="${slot.x + layout.cardPadding + 1}" y="${slot.y}" ${font} fill="${colour.label}">${escapeXml(t('preview.json_empty_container'))}</text>`;
        return `<rect x="${slot.x}" y="${slot.y - slot.h / 2}" width="${slot.w}" height="${slot.h}" rx="10" fill="${colour.card}" stroke="${colour.edge}" stroke-width="1"/>${frame}`;
    }).join('');
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${layout.width}" height="${layout.height}" viewBox="0 0 ${layout.width} ${layout.height}"><rect width="${layout.width}" height="${layout.height}" fill="${colour.page}"/>${links}${cards}</svg>`;
}

export const XML_ILLEGAL = /[\x00-\x08\x0b\x0c\x0e-\x1f]/g;

export function escapeXml(value: string): string {
    return value
        .replace(XML_ILLEGAL, '\uFFFD')
        .replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char] ?? char);
}
