import { OPTIONAL_RENDERER_LOAD_TIMEOUT_MS, shortHash, withTimeout } from './renderer-utils'


import { decodeDataValue } from './data-attr';

import { t, type MessageKey } from "../i18n";

import {
    ChartBodyTooLargeError,
    ChartConfigError,
    ChartTableError,
    CHART_SLICE_KINDS,
    CHART_TABLE_MESSAGES,
    chartPalette,
    chartPaletteKey,
    parseStyleValue,
    readChartBody,
    styleSignature,
    type ChartConfigReason,
    type StyleRead,
} from './chart';

export interface ChartInstance {
    destroy: () => void
    resize: (width: number, height: number) => void
}

export interface ChartHolder extends HTMLElement {
    __chartInstance?: ChartInstance
    __chartObserver?: ResizeObserver
}

export const CHARTJS_TEXT_COLORS = { dark: '#94a3b8', light: '#64748b' } as const;

export const CHART_UNMEASURED = { width: 640, height: 360 };

export const CHART_CONFIG_MESSAGES: Record<ChartConfigReason, MessageKey> = {
    'unknown-kind': 'markdown.chart_kind_unknown',
    'empty-table': 'markdown.chart_table_empty',
    'too-narrow': 'markdown.chart_table_narrow',
    'bad-mapping': 'markdown.chart_mapping_column',
};

let chartJsPromise: Promise<typeof import('chart.js/auto')> | null = null;

async function getChartJs(): Promise<typeof import('chart.js/auto')> {
    if (!chartJsPromise) {
        const loading = withTimeout(import('chart.js/auto'), OPTIONAL_RENDERER_LOAD_TIMEOUT_MS, t("markdown.diagram_rendering_timed_out_while_loading"));
        chartJsPromise = loading;
        void loading.catch((err) => {
            // A failed chunk load must not be cached: one offline moment would leave every chart in
            // every note drawing an error for the rest of the session.
            if (chartJsPromise === loading)
                chartJsPromise = null;
            console.warn(t("markdown.chart_rendering_failed"), err);
        });
    }
    return chartJsPromise;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export const liveCharts = new Set<ChartHolder>();

export function destroyChartInstance(node: HTMLElement): void {
    const holder = node as ChartHolder;
    liveCharts.delete(holder);
    holder.__chartObserver?.disconnect();
    delete holder.__chartObserver;
    const existing = holder.__chartInstance;
    if (existing) {
        existing.destroy();
        delete holder.__chartInstance;
    }
}

export function pruneDetachedCharts(): void {
    for (const node of [...liveCharts]) {
        if (!node.isConnected)
            destroyChartInstance(node);
    }
}

export function destroyChartInstances(root: HTMLElement | null): void {
    root?.querySelectorAll<HTMLElement>('[data-chart]').forEach((node) => {
        destroyChartInstance(node);
    });
}

export function chartErrorMessage(err: unknown): string {
    if (err instanceof ChartBodyTooLargeError)
        return t("markdown.chart_body_too_large", { limit: err.limitKb });
    if (err instanceof ChartConfigError)
        return t(CHART_CONFIG_MESSAGES[err.reason]);
    if (err instanceof ChartTableError)
        return t(CHART_TABLE_MESSAGES[err.reason]);
    // The only thing in this path that parses JSON is the config reader, so a SyntaxError here is the
    // body not being readable — and the engine's own sentence about it is one the note's language has.
    if (err instanceof SyntaxError)
        return t("markdown.chart_convert_invalid_json");
    return err instanceof Error ? err.message : String(err);
}

export function markChartError(node: HTMLElement, message: string, raw: string, signature: string): void {
    destroyChartInstance(node);
    node.classList.remove('loading');
    node.classList.add('has-error');
    node.removeAttribute('aria-busy');
    const wrap = document.createElement('div');
    wrap.className = 'chart-error';
    const banner = document.createElement('span');
    banner.className = 'chart-error-message';
    banner.textContent = `${t("markdown.chart_rendering_failed")}: ${message}`;
    const code = document.createElement('code');
    code.textContent = raw;
    wrap.append(banner, code);
    node.replaceChildren(wrap);
    node.dataset.rendered = signature;
}

export function themedScales(userScales: Record<string, unknown>, textColor: string, gridColor: string): Record<string, unknown> {
    const scales: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(userScales)) {
        if (val && typeof val === 'object' && !Array.isArray(val)) {
            const scaleObj = val as Record<string, unknown>;
            scales[key] = {
                ...scaleObj,
                ticks: { color: textColor, ...(scaleObj.ticks as object || {}) },
                grid: { color: gridColor, ...(scaleObj.grid as object || {}) },
            };
        }
    }
    return scales;
}

export function themedDatasets(datasets: unknown, palette: string[], type: string): unknown {
    if (!Array.isArray(datasets))
        return datasets;
    const sliced = CHART_SLICE_KINDS.includes(type);
    return datasets.map((raw, index) => {
        if (!isRecord(raw))
            return raw;
        const next: Record<string, unknown> = { ...raw };
        if (sliced) {
            if (next.backgroundColor === undefined)
                next.backgroundColor = Array.from({ length: Math.max(Array.isArray(raw.data) ? raw.data.length : 1, 1) },
                    (_, point) => palette[point % palette.length]);
            return next;
        }
        const colour = palette[index % palette.length];
        if (next.backgroundColor === undefined)
            next.backgroundColor = colour;
        if (next.borderColor === undefined)
            next.borderColor = colour;
        return next;
    });
}

export function chartThemeColors(dark: boolean): { text: string, grid: string } {
    return {
        text: CHARTJS_TEXT_COLORS[dark ? 'dark' : 'light'],
        grid: dark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(0, 0, 0, 0.08)',
    };
}

export function buildChartConfig(config: Record<string, unknown>, dark: boolean, instant: boolean): Record<string, unknown> {
    const { text, grid } = chartThemeColors(dark);
    const palette = chartPalette(dark);
    const data = isRecord(config.data) ? config.data : null;
    const userOptions = isRecord(config.options) ? config.options : {};
    const userScales = isRecord(userOptions.scales) ? userOptions.scales : {};
    const userPlugins = isRecord(userOptions.plugins) ? userOptions.plugins : {};
    const scales = themedScales(userScales, text, grid);
    const options: Record<string, unknown> = {
        maintainAspectRatio: false,
        color: text,
        ...userOptions,
        ...(Object.keys(scales).length > 0 ? { scales } : {}),
        plugins: {
            legend: { labels: { color: text } },
            ...userPlugins,
        },
        // The size is handed in below, so the library must not measure the box again — and it has to
        // lose the note's own `responsive`, because a responsive chart re-measures a transform-scaled or
        // un-laid-out container and draws at the wrong size.
        responsive: false,
        devicePixelRatio: window.devicePixelRatio,
    };
    // A surface that reads the canvas instead of a pair of eyes — the exported note — draws with no
    // entrance animation: chart.js animates towards its data, so a canvas sampled while an animation runs
    // is blank or partial.
    if (instant)
        options.animation = false;
    const next: Record<string, unknown> = { ...config, options };
    if (data)
        next.data = { ...data, datasets: themedDatasets(data.datasets, palette, String(config.type ?? '')) };
    return next;
}

export function chartSize(container: HTMLElement): { width: number, height: number } {
    const width = Math.round(container.clientWidth);
    const height = Math.round(container.clientHeight);
    return width > 0 && height > 0 ? { width, height } : CHART_UNMEASURED;
}

export function watchChartSize(node: HTMLElement, container: HTMLElement, instance: ChartInstance): void {
    if (typeof ResizeObserver === 'undefined')
        return;
    const observer = new ResizeObserver(() => {
        const size = chartSize(container);
        instance.resize(size.width, size.height);
    });
    observer.observe(container);
    (node as ChartHolder).__chartObserver = observer;
}

export function chartIsCurrent(node: HTMLElement, signature: string): boolean {
    const holder = node as ChartHolder;
    return node.dataset.rendered === signature &&
        (Boolean(holder.__chartInstance) || node.classList.contains('has-error'));
}

async function renderChartNode(
    root: HTMLElement,
    node: HTMLElement,
    raw: string,
    style: StyleRead,
    signature: string,
    dark: boolean,
    instant: boolean,
): Promise<void> {
    if (style.invalid !== null) {
        markChartError(node, t("markdown.chart_style_unknown"), raw, signature);
        return;
    }
    let config: Record<string, unknown>;
    try {
        config = readChartBody(raw, style.style);
    }
    catch (err: unknown) {
        markChartError(node, chartErrorMessage(err), raw, signature);
        return;
    }
    try {
        const chartModule = await getChartJs();
        const Chart = chartModule.Chart ?? (chartModule as unknown as { default: typeof chartModule.Chart }).default;
        if (!root.contains(node))
            return;
        destroyChartInstance(node);
        node.classList.remove('loading', 'has-error');
        node.removeAttribute('aria-busy');
        const container = document.createElement('div');
        container.className = 'chart-canvas-holder';
        const canvas = document.createElement('canvas');
        canvas.className = 'chart-canvas';
        container.appendChild(canvas);
        node.replaceChildren(container);
        const size = chartSize(container);
        canvas.width = size.width;
        canvas.height = size.height;
        const instance = new Chart(canvas, buildChartConfig(config, dark, instant) as never);
        (node as ChartHolder).__chartInstance = instance;
        liveCharts.add(node as ChartHolder);
        watchChartSize(node, container, instance);
        node.dataset.rendered = signature;
    }
    catch (err: unknown) {
        if (!root.contains(node))
            return;
        markChartError(node, chartErrorMessage(err), raw, signature);
    }
}

export function showChartSource(root: HTMLElement): void {
    root.querySelectorAll<HTMLElement>('[data-chart]').forEach((node) => {
        destroyChartInstance(node);
        node.classList.remove('loading', 'has-error');
        node.classList.add('chart-source');
        node.removeAttribute('aria-busy');
        const code = document.createElement('code');
        code.textContent = decodeDataValue(node.dataset.chart);
        node.replaceChildren(code);
        delete node.dataset.rendered;
    });
}

export async function renderPendingCharts(root: HTMLElement, dark: boolean, { instant = false }: { instant?: boolean } = {}): Promise<void> {
    pruneDetachedCharts();
    // Read off the document once rather than per block: the accent is switchable per account and the
    // palette leans on the light mode, so a key that carried only the light mode would let a chart keep
    // the colours it read before the accent moved — and the blocks in one note all see the same answer.
    const paletteKey = chartPaletteKey(dark);
    for (const node of [...root.querySelectorAll<HTMLElement>('[data-chart]')]) {
        // A block showing its body was told so by the renderer switch, and this pass is not the one that
        // decides that. Carrying the refusal on the node means a caller that forgets to check the setting
        // cannot draw over it.
        if (node.classList.contains('chart-source'))
            continue;
        const raw = decodeDataValue(node.dataset.chart);
        const style = parseStyleValue(node.dataset.chartStyle ?? null);
        // The stated format is in the key for the same reason the accent is: which reader runs is not
        // written anywhere in the body's text.
        const signature = `${paletteKey}:${raw.length}:${shortHash(raw)}:${styleSignature(style)}`;
        if (chartIsCurrent(node, signature))
            continue;
        await renderChartNode(root, node, raw, style, signature, dark, instant);
    }
}

export function bakeChartsToImages(root: HTMLElement): void {
    root.querySelectorAll<HTMLElement>('[data-chart]').forEach((node) => {
        const canvas = node.querySelector('canvas');
        destroyChartInstance(node);
        if (!canvas)
            return;
        let src = '';
        try {
            src = canvas.toDataURL('image/png');
        }
        catch {
            return;
        }
        const image = document.createElement('img');
        image.className = 'chart-export-image';
        image.alt = '';
        image.src = src;
        canvas.replaceWith(image);
        node.classList.remove('loading');
        node.setAttribute('aria-busy', 'false');
    });
}
