/** Shared render environment types and document-level helpers for the Markdown pipeline. */
import type { CrossrefRegistry } from './crossref';
import { emptyCrossrefRegistry } from './crossref';
import { createFenceBodies, type FenceBodies } from './fence-bodies';
import type { DecorationDefaults, NotePropertyNames } from '@shared/property-decorations';
import type { PropertyStyleSettings } from '@shared/property-style';
import { t } from '../i18n';
export interface Heading {
    level: number;
    text: string;
    slug: string;
    line: number;
}
export interface RenderResult {
    html: string;
    headings: Heading[];
    hasMath: boolean;
    hasMermaid: boolean;
    hasEmbeds: boolean;
    frontMatter: Record<string, unknown>;
    frontMatterErrors: string[];
    /**
     * The fence bodies this markup was built from, one per rich block in document order. A board's
     * body is far too large to ride in a `data-*` attribute — every sanitizer pass and every
     * `innerHTML` write would re-walk it — so the host registers these on the element instead and the
     * block's `data-kanban-index` is the key back.
     */
    fences: FenceBodies;
}
export interface RenderEnvironment {
    headings: Heading[];
    hasMath: boolean;
    hasMermaid: boolean;
    hasEmbeds: boolean;
    frontMatter: Record<string, unknown>;
    frontMatterErrors: string[];
    taskNonce: string;
    tabSequence: number;
    exampleSequence: number;
    /** Counts the mind map blocks in this document, so each one can name itself. */
    mindmapSequence: number;
    /** What `@fig:`, `@eq:` and `@tbl:` names resolve to, numbered in the order the document was written. */
    crossrefs: CrossrefRegistry;
    docId: string;
    hideFrontMatter?: boolean;
    properties?: PropertyRenderOptions;
    emojiShortcodes: boolean;
    fences: FenceBodies;
}
export interface PropertyRenderOptions {
    style: PropertyStyleSettings;
    names: NotePropertyNames;
    defaults: DecorationDefaults;
    revealHidden: boolean;
    hideHeader: boolean;
    hideWholeBlockWhenEmpty: boolean;
    iconInline: boolean;
    iconSize: number;
    bannerHeight: number;
    bannerFade: boolean;
    coverWidths: { width1: number, width2: number, width3: number };
    locale: string;
    now?: number;
    tagColorOf?: (name: string) => string | null;
}

export interface WikiTarget {
    raw: string;
    noteTitle: string;
    heading: string | null;
    blockId: string | null;
    alias: string | null;
}

export function stripObsidianComments(source: string): string {
    const lines = source.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g)?.filter(Boolean) ?? [];
    let inComment = false;
    let fenceChar = '';
    let fenceLength = 0;
    return lines.map((line) => {
        const ending = /\r\n$|[\r\n]$/.exec(line)?.[0] ?? '';
        const body = ending ? line.slice(0, -ending.length) : line;
        const fence = !inComment ? /^ {0,3}(`{3,}|~{3,})/.exec(body) : null;
        if (fence) {
            const marker = fence[1]!;
            if (!fenceChar) {
                fenceChar = marker[0]!;
                fenceLength = marker.length;
            }
            else if (marker[0] === fenceChar && marker.length >= fenceLength) {
                fenceChar = '';
                fenceLength = 0;
            }
            return line;
        }
        if (fenceChar)
            return line;
        // A line with neither marker cannot change state, so rebuild-by-character is pure
        // overhead. The inComment test must stay: inside an open %% block the loop below
        // blanks the line instead of copying it.
        if (!inComment && !body.includes('%') && !body.includes('`'))
            return line;
        let output = '';
        let inlineTicks = 0;
        for (let index = 0; index < body.length;) {
            if (body[index] === '`' && !inComment) {
                let end = index + 1;
                while (body[end] === '`')
                    end++;
                const ticks = end - index;
                if (!inlineTicks || inlineTicks === ticks)
                    inlineTicks = inlineTicks ? 0 : ticks;
                output += body.slice(index, end);
                index = end;
                continue;
            }
            const marker = body.startsWith('%%', index) && body[index - 1] !== '\\';
            if (marker && !inlineTicks) {
                inComment = !inComment;
                output += '  ';
                index += 2;
                continue;
            }
            output += inComment ? ' ' : body[index]!;
            index++;
        }
        return output + ending;
    }).join('');
}
export function parseWikiTarget(source: string): WikiTarget {
    const pipe = source.indexOf('|');
    const rawTarget = (pipe >= 0 ? source.slice(0, pipe) : source).trim();
    const alias = pipe >= 0 ? source.slice(pipe + 1).trim() || null : null;
    let noteTitle = rawTarget;
    let heading: string | null = null;
    let blockId: string | null = null;
    if (rawTarget.startsWith('^')) {
        noteTitle = '';
        blockId = rawTarget.slice(1);
    }
    else {
        const hash = rawTarget.indexOf('#');
        if (hash >= 0) {
            noteTitle = rawTarget.slice(0, hash).trim();
            const fragment = rawTarget.slice(hash + 1).trim();
            if (fragment.startsWith('^'))
                blockId = fragment.slice(1);
            else
                heading = fragment || null;
        }
    }
    return { raw: rawTarget, noteTitle, heading, blockId, alias };
}
export function emptyEnvironment(): RenderEnvironment {
    const nonce = createNonce();
    return {
        headings: [],
        hasMath: false,
        hasMermaid: false,
        hasEmbeds: false,
        frontMatter: {},
        frontMatterErrors: [],
        taskNonce: nonce,
        tabSequence: 0,
        exampleSequence: 0,
        mindmapSequence: 0,
        crossrefs: emptyCrossrefRegistry(),
        docId: `ink-${nonce}`,
        emojiShortcodes: true,
        fences: createFenceBodies(),
    };
}
export function renderEnv(value: unknown): RenderEnvironment {
    return value as RenderEnvironment;
}
export function createNonce(): string {
    const secureCrypto = globalThis.crypto;
    if (secureCrypto && typeof secureCrypto.randomUUID === 'function')
        return secureCrypto.randomUUID();
    if (secureCrypto && typeof secureCrypto.getRandomValues === 'function') {
        const bytes = new Uint8Array(16);
        secureCrypto.getRandomValues(bytes);
        return [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('');
    }
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}
export function materializeTrustedTasks(html: string, nonce: string): string {
    if (!html.includes('data-task-placeholder'))
        return html;
    const template = document.createElement('template');
    template.innerHTML = html;
    template.content.querySelectorAll<HTMLElement>('[data-task-placeholder]').forEach((placeholder) => {
        if (placeholder.dataset.taskPlaceholder !== nonce)
            return;
        const line = placeholder.dataset.taskLine;
        if (!line || !/^\d+$/.test(line))
            return;
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.className = 'task-list-item-checkbox';
        input.checked = placeholder.dataset.taskChecked === '1';
        if (input.checked)
            input.setAttribute('checked', '');
        if (placeholder.closest('.markdown-example-preview')) {
            input.disabled = true;
            input.setAttribute('aria-label', t("markdown.the_tasks_in_the_example_are_read_only"));
        }
        else {
            input.dataset.taskLine = line;
            input.setAttribute('aria-label', input.checked ? t("markdown.mark_incomplete") : t("markdown.mark_complete"));
        }
        placeholder.replaceWith(input);
    });
    return template.innerHTML;
}
