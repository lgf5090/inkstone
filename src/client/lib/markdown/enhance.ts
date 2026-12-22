import DOMPurify from 'dompurify';
import { sanitizeSvg } from '../sanitize-svg';
import { decodeDataValue } from './data-attr';
import { exampleSplitTracks, isVerticalExampleLayout, parseExampleRatio } from './example-split';
import { renderStaticKanbans, type KanbanSnapshotShape } from './kanban/static';
import { showKanbanSourceAll } from './kanban/view';
import { MAX_PANEL_COLUMNS, isTrackValue } from './panel-options';
import { applyMediaLayouts } from './media-layout-view';
export { applyMediaLayouts };
import { t } from "../i18n"
import { getLocale } from "../i18n";
import { renderStaticMindmaps } from './mindmap/static';
import { showMindmapSourceAll } from './mindmap/view';
import { showExcalidrawSourceAll } from './excalidraw/view';
import { showDataviewSource } from '../dataview/body';
import { highlightWithPrism } from './prism';

import { insertSanitizedHtml } from '../sanitized-dom'
import { showChartSource } from './enhance-charts'
export * from './enhance-charts'
export const OPTIONAL_RENDERER_LOAD_TIMEOUT_MS = 15000;

function directElementChild(parent: HTMLElement, tagName: string): HTMLElement | null {
    for (let node = parent.firstElementChild; node; node = node.nextElementSibling) {
        if (node.tagName === tagName)
            return node as HTMLElement;
    }
    return null;
}

const GEOMETRY_MAX = 4000;

function geometryPx(raw: string | undefined, fallback: number): number {
    const parsed = Number((raw ?? '').trim());
    if (!Number.isFinite(parsed) || parsed <= 0)
        return fallback;
    return Math.min(GEOMETRY_MAX, Math.round(parsed));
}

function geometryPercent(raw: string | undefined): number {
    const parsed = Number((raw ?? '').trim().replace('%', ''));
    if (!Number.isFinite(parsed))
        return 0;
    return Math.min(100, Math.max(0, Math.round(parsed)));
}

export function applyPropertyGeometry(root: HTMLElement): void {
    root.querySelectorAll<HTMLElement>('[data-pp-cover-width]').forEach((node) => {
        node.style.setProperty('--pp-cover-width', `${geometryPx(node.dataset.ppCoverWidth, 200)}px`);
    });
    root.querySelectorAll<HTMLElement>('[data-pp-banner-height]').forEach((node) => {
        node.style.height = `${geometryPx(node.dataset.ppBannerHeight, 150)}px`;
        const position = node.dataset.ppBannerPosition;
        const image = node.querySelector<HTMLElement>('.pp-banner-image');
        if (position !== undefined && image)
            image.style.objectPosition = `center ${geometryPercent(position)}%`;
    });
    root.querySelectorAll<HTMLElement>('[data-pp-icon-size]').forEach((node) => {
        node.style.setProperty('--pp-icon-size', `${geometryPx(node.dataset.ppIconSize, 64)}px`);
    });
    root.querySelectorAll<HTMLElement>('[data-pp-percent]').forEach((node) => {
        node.style.setProperty('--pp-percent', `${geometryPercent(node.dataset.ppPercent)}%`);
    });
}

export function decorateCodeBlock(block: HTMLElement): void {
    const pre = block.querySelector<HTMLElement>('pre');
    const code = pre?.querySelector<HTMLElement>('code');
    if (!pre || !code)
        return;
    let lines = [...code.querySelectorAll<HTMLElement>(':scope > .line')];
    if (!lines.length) {
        const values = splitNodesAtNewlines([...code.childNodes]);
        if ((code.textContent ?? '').endsWith('\n'))
            values.pop();
        code.replaceChildren();
        values.forEach((value, index) => {
            const line = document.createElement('span');
            line.className = 'line';
            line.append(...value);
            if (!line.textContent)
                line.textContent = ' ';
            code.append(line);
            if (index < values.length - 1)
                code.append('\n');
        });
        lines = [...code.querySelectorAll<HTMLElement>(':scope > .line')];
    }
    const start = Math.max(1, Number(block.dataset.codeStart) || 1);
    const highlighted = new Set((block.dataset.highlightLines ?? '')
        .split(',')
        .map(Number)
        .filter((value) => Number.isInteger(value) && value > 0));
    const numbered = block.dataset.lineNumbers === 'true';
    block.classList.toggle('has-line-numbers', numbered);
    decoratedLineCounts.set(block, lines.length);
    lines.forEach((line, index) => {
        line.dataset.lineNumber = String(start + index);
        line.classList.toggle('highlighted', highlighted.has(index + 1));
    });
}

function splitNodesAtNewlines(nodes: Node[]): Node[][] {
    const lines: Node[][] = [[]];
    for (const node of nodes) {
        const parts = splitNodeAtNewlines(node);
        lines[lines.length - 1]!.push(...parts[0]!);
        for (let index = 1; index < parts.length; index++)
            lines.push(parts[index]!);
    }
    return lines;
}

function splitNodeAtNewlines(node: Node): Node[][] {
    if (node.nodeType === Node.TEXT_NODE)
        return (node.textContent ?? '').split('\n').map((text) => [document.createTextNode(text)]);
    if (!(node instanceof HTMLElement))
        return [[node.cloneNode(true)]];
    return splitNodesAtNewlines([...node.childNodes]).map((children) => {
        const clone = node.cloneNode(false) as HTMLElement;
        clone.append(...children);
        return [clone];
    });
}

const codeHighlightCache = new Map<string, { html: string; language: string } | null>();

const decoratedLineCounts = new WeakMap<HTMLElement, number>();

export function applyExampleSplits(root: HTMLElement): void {
    root.querySelectorAll<HTMLElement>('.markdown-example-grid[data-example-layout]').forEach((grid) => {
        const ratio = parseExampleRatio(grid.dataset.exampleRatio ?? '');
        if (!ratio)
            return;
        grid.style.removeProperty('--ex-cols');
        grid.style.removeProperty('--ex-rows');
        grid.style.removeProperty('--ex-a');
        grid.style.removeProperty('--ex-b');
        if (isVerticalExampleLayout(grid.dataset.exampleLayout ?? '')) {
            grid.style.setProperty('--ex-a', String(ratio[0]));
            grid.style.setProperty('--ex-b', String(ratio[1]));
        }
        else {
            // `rl` moves the first panel to the right with `order`, and grid auto-placement follows
            // that order, so the track list has to be reversed to keep the ratio naming the two
            // panels of the pair rather than the left and right halves of the block.
            const reversed = grid.dataset.exampleLayout === 'rl';
            grid.style.setProperty('--ex-cols', exampleSplitTracks(reversed ? [ratio[1], ratio[0]] : ratio));
        }
    });
}

export function applyPanelColumnTracks(root: HTMLElement): void {
    root.querySelectorAll<HTMLElement>('.markdown-cols[data-cols-tracks]').forEach((grid) => {
        const tracks = (grid.dataset.colsTracks ?? '').trim().split(/\s+/);
        // Re-checked rather than trusted from the renderer: one track describes no grid, and a list
        // longer than the stylesheet draws tracks for would leave columns without one.
        if (tracks.length < 2 || tracks.length > MAX_PANEL_COLUMNS)
            return;
        if (!tracks.every((track) => isTrackValue(track)))
            return;
        grid.style.setProperty('--panel-cols-tracks', tracks.join(' '));
    });
}

async function highlightCodeBlocks(root: HTMLElement): Promise<void> {
    await Promise.all([...root.querySelectorAll<HTMLElement>('.code-block')].map(async (block) => {
        const pre = directElementChild(block, 'PRE');
        const code = pre ? directElementChild(pre, 'CODE') : null;
        if (!code)
            return;
        const source = (code.textContent ?? '').replace(/\n$/, '');
        const lang = block.dataset.lang ?? '';
        const key = `${lang}\u0000${source}`;
        let highlighted = codeHighlightCache.get(key);
        if (highlighted === undefined) {
            try {
                highlighted = await highlightWithPrism(source, lang);
                if (codeHighlightCache.size >= 250) {
                    const first = codeHighlightCache.keys().next().value;
                    if (first) codeHighlightCache.delete(first);
                }
                codeHighlightCache.set(key, highlighted);
            }
            catch (err) {
                code.textContent = source;
                console.warn(t("markdown.inkstone_code_highlighting_failed_showing_plain_text"), err);
                decorateCodeBlock(block);
                return;
            }
        }
        if (highlighted) {
            code.innerHTML = highlighted.html;
            code.classList.add(`language-${highlighted.language}`);
        }
        else {
            code.textContent = source;
        }
        decorateCodeBlock(block);
    }));
}

let generatedCodeBlockId = 0;

function blockCollapseThreshold(block: HTMLElement, fallback: number): number {
    const own = block.dataset.codeCollapseAt;
    if (own === undefined || own === '')
        return fallback;
    const value = Number(own);
    return Number.isInteger(value) && value >= 0 ? value : fallback;
}

export function configureCodeBlockCollapsing(root: HTMLElement, collapseLines: number): void {
    const fallback = Number.isInteger(collapseLines) && collapseLines >= 8 ? collapseLines : 0;
    root.querySelectorAll<HTMLElement>('.code-block:not(.markdown-example-code)').forEach((block) => {
        const threshold = blockCollapseThreshold(block, fallback);
        const button = block.querySelector<HTMLButtonElement>('[data-code-collapse]');
        const pre = directElementChild(block, 'PRE');
        const known = decoratedLineCounts.get(block);
        const lineCount = known === undefined ? block.querySelectorAll<HTMLElement>(':scope pre code > .line').length : known;
        const wasExpanded = block.classList.contains('is-code-expanded');
        block.classList.remove('is-code-collapsed', 'is-code-expanded');
        delete block.dataset.codeCollapseLines;
        delete block.dataset.codeLineCount;
        delete block.dataset.codeCollapseMaxHeight;
        if (pre)
            pre.style.maxHeight = '';
        button?.remove();
        if (!threshold || lineCount <= threshold)
            return;
        const head = block.querySelector<HTMLElement>(':scope > .code-block-head');
        if (!head)
            return;
        block.dataset.codeCollapseLines = String(threshold);
        block.dataset.codeLineCount = String(lineCount);
        block.classList.add(wasExpanded ? 'is-code-expanded' : 'is-code-collapsed');
        const maxHeight = `${threshold * 1.56 + 1.5}em`;
        block.dataset.codeCollapseMaxHeight = maxHeight;
        if (pre)
            pre.style.maxHeight = wasExpanded ? '' : maxHeight;
        const codeId = pre?.id || `ink-code-${++generatedCodeBlockId}`;
        if (pre)
            pre.id = codeId;
        const toggle = document.createElement('button');
        toggle.className = 'code-collapse';
        toggle.type = 'button';
        toggle.dataset.codeCollapse = '1';
        toggle.setAttribute('aria-controls', codeId);
        toggle.setAttribute('aria-expanded', String(wasExpanded));
        toggle.textContent = wasExpanded
            ? t('markdown.collapse_code')
            : t('markdown.show_more_code', { count: lineCount - threshold });
        head.insertBefore(toggle, head.querySelector('[data-copy]'));
    });
}

export function toggleCodeBlockCollapse(button: HTMLButtonElement): void {
    const block = button.closest<HTMLElement>('.code-block');
    if (!block)
        return;
    const expanded = block.classList.toggle('is-code-expanded');
    block.classList.toggle('is-code-collapsed', !expanded);
    const pre = block.querySelector<HTMLElement>(':scope > pre');
    if (pre)
        pre.style.maxHeight = expanded ? '' : block.dataset.codeCollapseMaxHeight ?? '';
    button.setAttribute('aria-expanded', String(expanded));
    button.textContent = expanded
        ? t('markdown.collapse_code')
        : t('markdown.show_more_code', {
            count: Math.max(0, Number(block.dataset.codeLineCount) - Number(block.dataset.codeCollapseLines)),
        });
}

interface KatexLike {
    renderToString: (tex: string, options?: Record<string, unknown>) => string;
}

let katexPromise: Promise<KatexLike> | null = null;

const mathCache = new Map<string, string>();

async function getKatex(): Promise<KatexLike | null> {
    if (!katexPromise) {
        const loading = withTimeout((async () => {
            const mod = await import('../katex-loader')
            const katex = (mod.default ?? mod) as unknown as KatexLike
            return katex
        })(), OPTIONAL_RENDERER_LOAD_TIMEOUT_MS, t("markdown.math_rendering_timed_out_while_loading"));
        katexPromise = loading;
        void loading.catch((err) => {
            if (katexPromise === loading)
                katexPromise = null;
            console.warn(t("markdown.inkstone_math_rendering_failed_to_load"), err);
        });
    }
    try {
        return await katexPromise;
    }
    catch {
        return null;
    }
}

export async function renderMath(root: HTMLElement | Document): Promise<void> {
    const pending = [...root.querySelectorAll<HTMLElement>('[data-math]')]
        .filter((node) => !node.dataset.rendered)
        .map((node) => {
        const source = decodeDataValue(node.dataset.math);
        const display = node.classList.contains('math-block');
        return { node, source, display, key: `${display ? 'block' : 'inline'}\u0000${source}` };
    });
    for (let index = pending.length - 1; index >= 0; index--) {
        const item = pending[index]!;
        const cached = mathCache.get(item.key);
        if (!cached)
            continue;
        item.node.innerHTML = cached;
        item.node.classList.remove('math-source');
        item.node.dataset.rendered = '1';
        pending.splice(index, 1);
    }
    if (!pending.length)
        return;
    const katex = await getKatex();
    if (!katex) {
        pending.forEach(({ node, source, display }) => showMathSource(node, source, display));
        return;
    }
    for (const { node, source, display, key } of pending) {
        try {
            const html = DOMPurify.sanitize(katex.renderToString(source, {
                displayMode: display,
                throwOnError: false,
                errorColor: 'var(--danger)',
                strict: false,
                trust: false,
                output: 'html',
            }));
            remember(mathCache, key, html, 160);
            insertSanitizedHtml(node, html);
            node.classList.remove('math-source');
            node.dataset.rendered = '1';
        }
        catch (err) {
            node.innerHTML = `<code class="math-error">${escapeHtml(source)}</code>`;
            node.dataset.rendered = '1';
            void err;
        }
    }
}

function showMathSource(root: HTMLElement): void;

function showMathSource(node: HTMLElement, source: string, display: boolean): void;

function showMathSource(target: HTMLElement, source?: string, display?: boolean): void {
    if (source === undefined) {
        target.querySelectorAll<HTMLElement>('[data-math]').forEach((node) => {
            showMathSource(node, decodeDataValue(node.dataset.math), node.classList.contains('math-block'));
        });
        return;
    }
    delete target.dataset.rendered;
    target.classList.add('math-source');
    target.textContent = display ? `$$\n${source}\n$$` : `$${source}$`;
}

type PeleEngine = typeof import('pele/lazy');

const PELE_LOAD_TIMEOUT_MS = 15000;

const PELE_CACHE_ENTRIES = 60;

let pelePromise: Promise<PeleEngine> | null = null;

let peleSeq = 0;

let peleFontsSettled: Promise<void> | null = null;

const peleCache = new Map<string, string>();

async function getPele(): Promise<PeleEngine> {
    if (!pelePromise) {
        const loading = withTimeout(import('pele/lazy'), PELE_LOAD_TIMEOUT_MS, t("markdown.diagram_rendering_timed_out_while_loading"));
        pelePromise = loading;
        void loading.catch((err) => {
            if (pelePromise === loading)
                pelePromise = null;
            console.warn(t("markdown.inkstone_diagram_rendering_failed_to_load"), err);
        });
    }
    return pelePromise;
}

function fontsSettled(): Promise<void> {
    if (!peleFontsSettled) {
        peleFontsSettled = document.fonts
            ? document.fonts.ready.then(() => undefined)
            : Promise.resolve();
    }
    return peleFontsSettled;
}

interface DiagramGeometry {
    room: number | undefined;
    font: string | undefined;
    mono: string | undefined;
}

function diagramGeometry(node: HTMLElement): DiagramGeometry {
    const view = node.ownerDocument?.defaultView;
    if (!view)
        return { room: undefined, font: undefined, mono: undefined };
    const style = view.getComputedStyle(node);
    const room = node.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
    return {
        room: room > 0 ? room : undefined,
        font: style.fontFamily.trim() || undefined,
        mono: style.getPropertyValue('--font-mono').trim() || undefined,
    };
}

function mermaidKey(source: string, geometry: DiagramGeometry): string {
    return `${geometry.room ?? 'auto'}\u0000${geometry.font ?? ''}\u0000${geometry.mono ?? ''}\u0000${source}`;
}

function hydrateCachedMermaid(root: HTMLElement): void {
    root.querySelectorAll<HTMLElement>('[data-mermaid]').forEach((node) => {
        if (node.dataset.rendered === currentSignature(node))
            return;
        const cached = peleCache.get(mermaidKey(mermaidSource(node), diagramGeometry(node)));
        if (cached)
            applyMermaidSvg(node, cached);
    });
}

function showMermaidSource(root: HTMLElement): void {
    root.querySelectorAll<HTMLElement>('[data-mermaid]').forEach((node) => {
        node.classList.remove('loading');
        node.classList.add('mermaid-source');
        node.removeAttribute('aria-busy');
        const code = document.createElement('code');
        code.textContent = mermaidSource(node);
        node.replaceChildren(code);
    });
}

export interface MermaidRenderHooks<T = unknown> {
    isCurrent?: () => boolean;
    beforeUpdate?: () => T;
    afterUpdate?: (snapshot: T) => void;
}

export async function renderPendingMermaid<T = unknown>(root: HTMLElement | Document, hooks: MermaidRenderHooks<T> = {}): Promise<void> {
    const isCurrent = () => hooks.isCurrent?.() !== false;
    const pending = [...root.querySelectorAll<HTMLElement>('[data-mermaid]')]
        .filter((node) => node.dataset.rendered !== currentSignature(node))
        .map((node) => {
        const source = mermaidSource(node);
        return { node, source };
    });
    for (const { node, source } of pending) {
        if (!isCurrent())
            return;
        try {
            const svg = await drawMermaid(source, node);
            if (!isCurrent() ||
                !root.contains(node) ||
                mermaidSource(node) !== source ||
                node.dataset.rendered === currentSignature(node)) {
                continue;
            }
            updateMermaidNode(hooks, () => applyMermaidSvg(node, svg));
        }
        catch (err) {
            if (!isCurrent() || !root.contains(node))
                return;
            if (mermaidSource(node) !== source)
                continue;
            updateMermaidNode(hooks, () => showMermaidError(node, err, source));
        }
    }
}

async function drawMermaid(source: string, node: HTMLElement): Promise<string> {
    const geometry = diagramGeometry(node);
    const key = mermaidKey(source, geometry);
    const cached = peleCache.get(key);
    if (cached)
        return cached;
    const pele = await getPele();
    await fontsSettled();
    // `links: false, images: false` is the boundary the previous engine was configured with under
    // its strict security level: a fence in a note is text the reader types, not a thing the page
    // follows a link in or fetches a picture for. The shared SVG pass still runs over the result.
    const { svg } = await pele.renderAsync(source, {
        idPrefix: `ink-pele-${++peleSeq}`,
        fontFamily: geometry.font,
        fontFamilyMono: geometry.mono,
        maxWidth: geometry.room,
        links: false,
        images: false,
    });
    const sanitized = sanitizeSvg(svg);
    remember(peleCache, key, sanitized, PELE_CACHE_ENTRIES);
    return sanitized;
}

function applyMermaidSvg(node: HTMLElement, svg: string): void {
    node.innerHTML = svg;
    node.classList.remove('loading', 'mermaid-source', 'has-error');
    node.setAttribute('aria-busy', 'false');
    node.dataset.rendered = currentSignature(node);
}

function showMermaidError(node: HTMLElement, err: unknown, source: string): void {
    const wrap = document.createElement('div');
    wrap.className = 'mermaid-error';
    const message = document.createElement('span');
    message.className = 'mermaid-error-message';
    const detail = err instanceof Error ? err.message : String(err);
    message.textContent = detail.slice(0, 500);
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'mermaid-retry';
    retry.dataset.mermaidRetry = '1';
    retry.textContent = t("common.retry");
    const code = document.createElement('code');
    code.textContent = source;
    wrap.append(message, retry, code);
    node.replaceChildren(wrap);
    node.classList.remove('loading', 'mermaid-source');
    node.classList.add('has-error');
    node.setAttribute('aria-busy', 'false');
    delete node.dataset.rendered;
}

export function resetMermaidNode(node: HTMLElement): void {
    delete node.dataset.rendered;
    node.classList.remove('has-error', 'mermaid-source');
    node.classList.add('loading');
    node.setAttribute('aria-busy', 'true');
    node.textContent = t("markdown.redrawing_chart");
}

function updateMermaidNode<T>(hooks: MermaidRenderHooks<T>, update: () => void): void {
    if (!hooks.beforeUpdate) {
        update();
        return;
    }
    const snapshot = hooks.beforeUpdate();
    update();
    hooks.afterUpdate?.(snapshot);
}

function currentSignature(node: HTMLElement): string {
    const source = mermaidSource(node);
    return `${source.length}:${shortHash(source)}`;
}

function mermaidSource(node: HTMLElement): string {
    return decodeDataValue(node.dataset.mermaid);
}

export interface EnhanceOptions {
    math: boolean;
    mermaid: boolean;
    chart: boolean;
    /**
     * How this surface treats ```kanban blocks. A board is a React root that needs a host to live in,
     * so 'live' means "someone else mounts it" and enhance touches nothing; 'snapshot' draws the still
     * that a serialized or printed surface can carry; 'source' leaves the fence's own text, which is
     * what a surface that can do neither must show rather than a placeholder that never resolves.
     */
    kanban: 'live' | 'snapshot' | 'source';
    /**
     * Which still `snapshot` draws. The list is what a card and a share page can carry in the room they
     * have; a surface that is read from across a room — a projector — owes the reader which column a
     * card sits in, because that is part of what the card says. Only read when `kanban` is 'snapshot',
     * so the channel answer stays the one `tests/kanban-render-channel.test.ts` checks.
     */
    kanbanShape?: KanbanSnapshotShape;
    /**
     * How this surface treats ```mindmap blocks. `live` means the caller mounts a writable map itself
     * from the committed markup, so this pass must leave the placeholder alone; `snapshot` draws a
     * picture in its place, for a surface that cannot host an instance; `source` shows the fence body,
     * for a surface that has no room for either. Required rather than optional because a caller that
     * forgets it would silently leave a block sitting in its loading state forever.
     */
    mindmap: 'live' | 'snapshot' | 'source';
    /**
     * How this surface treats a `dataview` query block. `live` means the caller mounts the answer itself
     * with `renderDataviewBlocks`, because it has the note store and can wait for bodies; `source` shows
     * the query text, which is what a surface that must not read other notes — a share page, a printed
     * sheet — or one with no room for a table — a note card — owes the reader instead of a placeholder
     * that never resolves.
     */
    dataview: 'live' | 'source';
    /**
     * How this surface treats ```excalidraw blocks. 'live' means the caller mounts a writable canvas
     * itself from the committed markup, so this pass must leave the placeholder alone; 'source' shows
     * the scene text. Required rather than optional for the reason the mind map channel gives: a
     * surface that forgets it leaves every block saying "Loading drawing..." forever, and nothing else
     * on that surface will ever touch it.
     */
    excalidraw: 'live' | 'source';
    dark: boolean;
    codeBlockCollapseLines?: number;
}

export async function enhancePreview(root: HTMLElement, options: EnhanceOptions): Promise<void> {
    applyPropertyGeometry(root);
    if (options.kanban === 'snapshot')
        renderStaticKanbans(root, options.kanbanShape ?? 'list');
    else if (options.kanban === 'source')
        showKanbanSourceAll(root);
    if (options.mermaid) {
        hydrateCachedMermaid(root);
        const hasPendingDiagram = [...root.querySelectorAll<HTMLElement>('[data-mermaid]')].some((node) => node.dataset.rendered !== currentSignature(node));
        if (hasPendingDiagram)
            void getPele().catch(() => { });
    }
    else {
        showMermaidSource(root);
    }
    // The chart library is only ever reached from the draw pass, so declining here means the chunk is
    // never fetched — which is the whole point of the switch, and why it is decided before anything asks
    // for a picture.
    if (!options.chart)
        showChartSource(root);
    // A block that is neither mounted live nor drawn here would keep saying "Rendering mind map…"
    // forever, because nothing else on this surface ever touches it.
    if (options.mindmap === 'source')
        showMindmapSourceAll(root);
    if (options.excalidraw === 'source')
        showExcalidrawSourceAll(root);
    if (options.dataview === 'source')
        showDataviewSource(root);
    if (!options.math)
        showMathSource(root);
    await Promise.allSettled([
        highlightCodeBlocks(root),
        options.math ? renderMath(root) : Promise.resolve(),
        // The snapshot is drawn from an offscreen instance and exported, so it is the one mind map
        // path that reaches the library from this pass. A surface that serializes the markup
        // afterwards (an export) has to wait for it.
        options.mindmap === 'snapshot'
            ? renderStaticMindmaps(root, { dark: options.dark, locale: getLocale() })
            : Promise.resolve(),
    ]);
    configureCodeBlockCollapsing(root, options.codeBlockCollapseLines ?? 24);
    applyExampleSplits(root);
    applyPanelColumnTracks(root);
    applyMediaLayouts(root);
}

function escapeHtml(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function remember<K, V>(cache: Map<K, V>, key: K, value: V, limit: number): void {
    if (cache.has(key))
        cache.delete(key);
    cache.set(key, value);
    while (cache.size > limit) {
        const oldest = cache.keys().next().value as K | undefined;
        if (oldest === undefined)
            break;
        cache.delete(oldest);
    }
}

export function shortHash(value: string): string {
    let hash = 2166136261;
    for (let index = 0; index < value.length; index++) {
        hash ^= value.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
}

export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = window.setTimeout(() => reject(new Error(message)), timeoutMs);
        promise.then((value) => {
            window.clearTimeout(timer);
            resolve(value);
        }, (err) => {
            window.clearTimeout(timer);
            reject(err);
        });
    });
}
