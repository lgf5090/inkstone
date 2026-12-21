/** Block-level Markdown rendering with per-block sanitized HTML and heading extraction. */
import { assignFenceIdentity, type FenceBodies } from './fence-bodies';
import { sanitizeDocument } from './sanitizer';
import { md } from './renderer-config';
import {
    emptyEnvironment,
    materializeTrustedTasks,
    stripObsidianComments,
    type Heading,
    type PropertyRenderOptions,
    type RenderResult,
} from './renderer-environment';
export interface MarkdownBlock {
    startLine: number;
    endLine: number;
    html: string;
}

/** Parse once with the full document environment so reference links retain their targets. */
export function renderMarkdownBlocks(source: string, options?: { emojiShortcodes?: boolean, hideFrontMatter?: boolean, properties?: PropertyRenderOptions }): { blocks: MarkdownBlock[]; headings: Heading[]; fences: FenceBodies } {
    const env = emptyEnvironment();
    env.emojiShortcodes = options?.emojiShortcodes ?? true;
    env.hideFrontMatter = options?.hideFrontMatter === true;
    env.properties = options?.properties;
    const tokens = md.parse(stripObsidianComments(source), env);
    const groups: Array<{ startLine: number; endLine: number; raw: string }> = [];
    let tail = '';
    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i]!;
        if (token.level !== 0 || token.nesting === -1) continue;
        let end = i + 1;
        if (token.nesting === 1) {
            let depth = 1;
            while (end < tokens.length && depth > 0) depth += tokens[end++]!.nesting;
        }
        const raw = md.renderer.render(tokens.slice(i, end), md.options, env);
        if (token.map)
            groups.push({ startLine: token.map[0], endLine: token.map[1], raw });
        else
            tail += raw;
        i = end - 1;
    }
    if (tail && groups.length)
        groups[groups.length - 1]!.raw += tail;
    const blocks: MarkdownBlock[] = [];
    if (!groups.length)
        return { blocks, headings: env.headings, fences: assignFenceIdentity(env.fences) };
    const marker = `${env.taskNonce}:`;
    const frame = document.createElement('template');
    frame.innerHTML = materializeTrustedTasks(sanitizeDocument(groups.map((group, index) => `<div data-render-group="${marker}${index}">${group.raw}</div>`).join('')), env.taskNonce);
    for (const child of Array.from(frame.content.children)) {
        const key = (child as HTMLElement).dataset?.renderGroup;
        if (typeof key !== 'string' || !key.startsWith(marker))
            continue;
        const group = groups[Number(key.slice(marker.length))];
        const html = child.innerHTML;
        if (group && html.trim())
            blocks.push({ startLine: group.startLine, endLine: group.endLine, html });
    }
    return { blocks, headings: env.headings, fences: assignFenceIdentity(env.fences) };
}

export function renderMarkdown(source: string, options?: { hideFrontMatter?: boolean, emojiShortcodes?: boolean, properties?: PropertyRenderOptions }): RenderResult {
    const env = emptyEnvironment();
    env.hideFrontMatter = options?.hideFrontMatter === true;
    env.properties = options?.properties;
    env.emojiShortcodes = options?.emojiShortcodes ?? true;
    const raw = md.render(stripObsidianComments(source), env);
    const sanitized = sanitizeDocument(raw);
    const html = materializeTrustedTasks(sanitized, env.taskNonce);
    return {
        html,
        headings: env.headings,
        hasMath: env.hasMath,
        hasMermaid: env.hasMermaid,
        hasEmbeds: env.hasEmbeds,
        frontMatter: env.frontMatter,
        frontMatterErrors: env.frontMatterErrors,
        fences: env.fences,
    };
}
