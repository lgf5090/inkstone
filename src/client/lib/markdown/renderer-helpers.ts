/** Markdown rendering helpers for frontmatter, property panels, callouts, and blockquotes. */
import MarkdownIt from 'markdown-it'
import type Token from 'markdown-it/lib/token.mjs'
import type { PropertyImageValue } from '@shared/property-decorations'
import { ACCENT_COLOR_TOKEN, propertyColorCss, propertyPillCss } from '@shared/property-style'
import type { ResolvedProperty, ResolvedPropertyItem } from '@shared/property-style'
import { PP_PILL, PP_PILL_HASH, PP_PILL_TEXT, PP_PILL_THEME, PP_SWITCH, PP_SWITCH_HIT, PP_SWITCH_KNOB, PP_SWITCH_KNOB_OFF, PP_SWITCH_KNOB_ON, PP_SWITCH_OFF, PP_SWITCH_ON } from '../property-markup'
import { getLocale, t } from '../i18n'
import { encodeDataValue, escapeAttr, escapeHtml } from './data-attr'
export const HEX_ONLY = /^#[0-9a-f]{6}$/i;

export interface Paint {
    style: string;
    extraClass: string;
    extraAttr: string;
}

export const NO_PAINT: Paint = { style: '', extraClass: '', extraAttr: '' };

/**
 * How one stored colour travels into the markup.
 *
 * The document pipeline bans `style` outright and exempts exactly one declaration of one plain hex on
 * a text-bearing tag, so a hex goes inline and the accent token goes as a hook the stylesheet paints
 * (`.pp-text-token`, `.pp-pill[data-pp-token]`). Both resolve to the same colour the reading pane's
 * panel sets through the CSSOM, where no sanitizer is involved. Anything else paints nothing here and
 * nothing there either.
 */
export function prettyPaint(role: 'color' | 'background-color', stored: string | null | undefined): Paint {
    if (!stored)
        return NO_PAINT;
    if (stored === ACCENT_COLOR_TOKEN)
        return role === 'color'
            ? { style: '', extraClass: ' pp-text-token', extraAttr: '' }
            : { style: '', extraClass: '', extraAttr: ' data-pp-token="accent"' };
    if (!HEX_ONLY.test(stored))
        return NO_PAINT;
    const css = role === 'color' ? propertyColorCss(stored) : propertyPillCss(stored);
    return { style: ` style="${escapeAttr(`${role}:${css}`)}"`, extraClass: '', extraAttr: '' };
}

export function prettySwitch(row: ResolvedProperty): string {
    const on = Boolean(row.value);
    return `<span class="${PP_SWITCH_HIT}"><span aria-hidden="true" class="${PP_SWITCH} ${on ? PP_SWITCH_ON : PP_SWITCH_OFF}"><span class="${PP_SWITCH_KNOB} ${on ? PP_SWITCH_KNOB_ON : PP_SWITCH_KNOB_OFF}"></span></span></span>`;
}

export function prettyProgress(row: ResolvedProperty): string {
    const progress = row.progress;
    if (!progress)
        return '';
    const label = escapeAttr(`${row.items[0]?.raw ?? ''} / ${progress.max} · ${progress.percent}%`);
    if (progress.variant === 'circle')
        return `<span class="pp-progress-circle" role="img" data-pp-percent="${progress.percent}%" aria-label="${label}"></span>`;
    return `<progress class="pp-progress" max="${escapeAttr(String(progress.max))}" value="${escapeAttr(String(progress.value))}" aria-label="${label}" title="${progress.percent}%"></progress>`;
}

export function prettyPill(item: ResolvedPropertyItem, row: ResolvedProperty): string {
    const background = prettyPaint('background-color', item.pillSlot === 'color' ? item.pill : null);
    const colour = prettyPaint('color', item.textSlot === 'color' ? item.textColor : null);
    const themed = item.pillSlot === 'theme' ? ` ${PP_PILL_THEME}` : '';
    const wrapper = ` class="${PP_PILL}${background.extraClass}${item.pillSlot === 'transparent' ? ' pp-pill-transparent' : ''}"${background.style}${background.extraAttr}`;
    const label = row.kind === 'tags' ? item.raw : item.display;
    const inner = row.kind === 'tags'
        ? `<span${wrapper}><span class="${PP_PILL_TEXT}${themed}" data-property-pill-value="${escapeAttr(item.raw)}"><span class="${PP_PILL_HASH}">#</span><span${colour.extraClass ? ` class="${colour.extraClass.trim()}"` : ''}${colour.style}>${escapeHtml(label)}</span></span></span>`
        : `<span${wrapper}><span class="${PP_PILL_TEXT}${themed}${colour.extraClass}"${colour.style}>${escapeHtml(label)}</span></span>`;
    return inner;
}

export function prettyImageMarkup(image: PropertyImageValue, className: string): string {
    const alt = escapeAttr(image.alt);
    if (image.source.kind === 'url')
        return `<img class="${className}" src="${escapeAttr(image.source.url)}" alt="${alt}" loading="lazy" decoding="async" referrerpolicy="no-referrer">`;
    return `<div class="note-embed loading" data-embed-target="${escapeAttr(encodeDataValue(image.source.name))}"><span class="note-embed-head">${escapeHtml(image.source.name)}</span><div class="note-embed-body" aria-busy="true">${escapeHtml(t('common.loading'))}</div></div>`;
}

export function renderFrontMatterValue(value: unknown): string {
    if (value == null)
        return '<span class="frontmatter-empty">—</span>';
    if (Array.isArray(value)) {
        return value.map((item) => `<span class="frontmatter-chip">${escapeHtml(formatScalar(item))}</span>`).join('');
    }
    if (typeof value === 'object')
        return `<code>${escapeHtml(JSON.stringify(value))}</code>`;
    return escapeHtml(formatScalar(value));
}

export function formatScalar(value: unknown): string {
    if (value instanceof Date)
        return value.toISOString();
    return String(value);
}

export function matchingClose(tokens: Token[], start: number, openType: string, closeType: string): number {
    let depth = 0;
    for (let index = start; index < tokens.length; index++) {
        if (tokens[index]!.type === openType)
            depth++;
        else if (tokens[index]!.type === closeType && --depth === 0)
            return index;
    }
    return -1;
}

export function normalizeCalloutType(value: string): string {
    const type = value.toLowerCase();
    const aliases: Record<string, string> = {
        summary: 'abstract',
        tldr: 'abstract',
        hint: 'tip',
        important: 'tip',
        check: 'success',
        done: 'success',
        help: 'question',
        faq: 'question',
        caution: 'warning',
        attention: 'warning',
        fail: 'failure',
        missing: 'failure',
        error: 'danger',
        bug: 'danger',
        cite: 'quote',
    };
    return (aliases[type] ?? type.replace(/[^a-z0-9_-]/g, '')) || 'note';
}

export function calloutDefaultTitle(type: string): string {
    const names: Record<string, string> = {
        note: t("markdown.note"),
        abstract: t("markdown.abstract"),
        info: t("markdown.info"),
        todo: t("markdown.todo"),
        tip: t("markdown.tip"),
        success: t("markdown.success"),
        question: t("markdown.question"),
        warning: t("markdown.warning"),
        failure: t("markdown.failure"),
        danger: t("markdown.danger"),
        example: t("markdown.example"),
        quote: t("common.quote"),
    };
    return names[type] ?? type;
}

export function findOpeningToken(tokens: Token[], inlineIndex: number): Token | null {
    const previous = tokens[inlineIndex - 1];
    if (previous && ['paragraph_open', 'heading_open'].includes(previous.type))
        return previous;
    return null;
}

export function expandBlockReferences(inline: Token, TokenConstructor: new (type: string, tag: string, nesting: -1 | 0 | 1) => Token): void {
    if (!inline.children)
        return;
    const expanded: Token[] = [];
    for (const child of inline.children) {
        if (child.type !== 'text' || !child.content.includes('((')) {
            expanded.push(child);
            continue;
        }
        let cursor = 0;
        const pattern = /\(\(([A-Za-z0-9][A-Za-z0-9_-]{0,63})\)\)/g;
        for (const match of child.content.matchAll(pattern)) {
            if (match.index! > cursor) {
                const textToken = new TokenConstructor('text', '', 0);
                textToken.content = child.content.slice(cursor, match.index);
                expanded.push(textToken);
            }
            const reference = new TokenConstructor('block_reference', 'a', 0);
            reference.content = match[1]!;
            expanded.push(reference);
            cursor = match.index! + match[0].length;
        }
        if (cursor < child.content.length) {
            const textToken = new TokenConstructor('text', '', 0);
            textToken.content = child.content.slice(cursor);
            expanded.push(textToken);
        }
    }
    inline.children = expanded;
}

export function reparseInline(token: Token, content: string, markdown: MarkdownIt, env: unknown): void {
    const children: Token[] = [];
    markdown.inline.parse(content, markdown, env, children);
    token.content = content;
    token.children = children;
}

export function setTokenAttribute(token: Token, name: string, value: string): void {
    if (name === 'class') {
        value.split(/\s+/).filter(Boolean).forEach((className) => appendTokenClass(token, className));
    }
    else {
        token.attrSet(name, value);
    }
}

export function appendTokenClass(token: Token, className: string): void {
    const current = token.attrGet('class')?.split(/\s+/).filter(Boolean) ?? [];
    if (!current.includes(className))
        current.push(className);
    token.attrSet('class', current.join(' '));
}

export function localizeFrontMatterError(error: string): string {
    if (error === 'Front Matter exceeds the 64 KiB safety limit')
        return t("markdown.front_matter_exceeds_the_64_kib_safety_limit");
    if (error === 'Front Matter root must be a YAML mapping')
        return t("markdown.the_front_matter_root_must_be_a_yaml_mapping");
    return getLocale() === 'zh-CN' ? t("markdown.invalid_yaml_check_indentation_quotes_and_duplicate_keys") : error;
}

export function plainInline(token: Token): string {
    if (token.type !== 'inline' || !token.children)
        return token.content;
    return token.children
        .filter((child) => ['text', 'code_inline', 'inline_tag', 'wikilink', 'block_reference'].includes(child.type))
        .map((child) => child.content)
        .join('')
        .trim();
}
