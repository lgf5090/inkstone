import { md } from './renderer-instance'
import { emptyEnvironment, stripObsidianComments } from './renderer-environment'
import { sanitizeDocument } from './sanitizer'


import { t } from '../i18n'

import { escapeAttr, escapeHtml } from './data-attr'

import { PP_COLUMN, PP_COUNT, PP_HEADER, PP_HEADER_BUTTON, PP_ICON_ROW, PP_KEY, PP_KEY_CELL, PP_KIND, PP_LAYOUT, PP_MARKDOWN, PP_NOTE, PP_OBJECT, PP_PILLS, PP_ROW, PP_ROW_HIDDEN, PP_ROWS, PP_SCALAR, PP_SHELL, PP_SHELL_QUIET, PP_TITLE, PP_VALUE, PP_VALUE_INNER, propertyKindGlyph, propertyRowCount } from '../property-markup'
import { resolveProperties, type PropertyResolveContext, type ResolvedProperty } from '@shared/property-style'
import { coverWidthFor, readNoteDecorations } from '@shared/property-decorations'
import type { PropertyRenderOptions } from './renderer-environment'
import { prettyImageMarkup, prettyPaint, prettyPill, prettyProgress, prettySwitch } from './renderer-helpers'

export function prettyValueCell(row: ResolvedProperty): string {
    if (row.kind === 'boolean')
        return prettySwitch(row);
    if (row.kind === 'tags' || row.kind === 'array')
        return `<span class="${PP_PILLS}">${row.items.map(item => prettyPill(item, row)).join('')}</span>`;
    if (row.kind === 'object')
        return `<span class="${PP_OBJECT}">${escapeHtml(row.display)}</span>`;
    const item = row.items[0];
    const value = item?.raw ?? '';
    const formatted = !!item && item.display !== item.raw;
    const stamp = ` data-property-value="${escapeAttr(value)}"${formatted ? ` data-property-format="template" title="${escapeAttr(value)}"` : ''}`;
    if (row.markdown)
        return `<div class="${PP_VALUE_INNER}"><span class="${PP_MARKDOWN}"${stamp} title="${escapeAttr(value)}">${renderInlineProperty(value)}</span></div>`;
    const background = prettyPaint('background-color', item?.pillSlot === 'color' ? item.pill : null);
    const colour = prettyPaint('color', item?.textSlot === 'color' ? item.textColor : null);
    const label = escapeHtml(item?.display || t('properties.empty_value'));
    const text = colour.style || colour.extraClass
        ? `<span class="${colour.extraClass.trim()}"${colour.style}>${label}</span>`
        : label;
    return `<div class="${PP_VALUE_INNER}">${prettyProgress(row)}<span class="${PP_SCALAR}${background.extraClass}"${background.style}${background.extraAttr}${stamp}>${text}</span></div>`;
}

export function prettyRow(row: ResolvedProperty): string {
    const cls = `${PP_ROW}${row.hidden ? ` ${PP_ROW_HIDDEN}` : ''}`;
    const hidden = row.hidden ? ' data-property-hidden="true"' : '';
    return `<div class="${cls}"${hidden} data-property-key="${escapeAttr(row.key)}"><div class="${PP_KEY_CELL}"><span aria-hidden="true" class="${PP_KIND}">${propertyKindGlyph(row)}</span><span class="${PP_KEY}">${escapeHtml(row.key)}</span></div><div class="${PP_VALUE}">${prettyValueCell(row)}</div></div>`;
}

export function prettyFrontMatter(data: Record<string, unknown>, options: PropertyRenderOptions): string {
    const context: PropertyResolveContext = {
        locale: options.locale,
        now: options.now ?? Date.now(),
        tagColorOf: options.tagColorOf,
    };
    const rows = resolveProperties(data, options.style, context);
    const shown = options.revealHidden ? rows : rows.filter(row => !row.hidden);
    const decorations = readNoteDecorations(data, options.names, options.defaults);
    const icon = decorations.icon
        ? `<span class="pp-icon ${options.iconInline ? 'is-inline' : 'is-block'}" data-pp-icon-size="${options.iconSize}">${decorations.icon.icon.kind === 'glyph' ? escapeHtml(decorations.icon.icon.text) : prettyImageMarkup(decorations.icon.icon.image, 'pp-icon-image')}</span>`
        : '';
    const header = options.hideHeader ? '' : `<summary class="${PP_HEADER}"><span class="${PP_HEADER_BUTTON}">${options.iconInline ? icon : ''}<span class="pp-chevron" aria-hidden="true"></span><span class="${PP_TITLE}">${escapeHtml(t('markdown.properties'))}</span><span class="${PP_COUNT}">${propertyRowCount(shown)}</span></span></summary>`;
    const note = shown.length
        ? shown.map(prettyRow).join('')
        : `<div class="${PP_NOTE}">${escapeHtml(t(rows.length ? 'properties.all_hidden' : 'properties.empty'))}</div>`;
    const iconRow = options.iconInline || !icon ? '' : `<div class="${PP_ICON_ROW}">${icon}</div>`;
    const column = `<details class="frontmatter-properties pp ${PP_COLUMN}" open>${iconRow}${header}<div class="${PP_ROWS}">${note}</div></details>`;
    const cover = decorations.cover
        ? `<div class="pp-cover is-${decorations.cover.position} is-${decorations.cover.shape}" data-pp-cover-width="${coverWidthFor(options.coverWidths, decorations.cover.shape)}">${prettyImageMarkup(decorations.cover.image, 'pp-cover-image')}</div>`
        : '';
    const banner = decorations.banner && decorations.banner.image.source.kind === 'url'
        ? `<div class="pp-banner" data-pp-banner-height="${options.bannerHeight}" data-pp-banner-position="${decorations.banner.positionPercent}"><img class="pp-banner-image" src="${escapeAttr(decorations.banner.image.source.url)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">${options.bannerFade ? '<span class="pp-banner-fade" aria-hidden="true"></span>' : ''}</div>`
        : '';
    const quiet = options.hideWholeBlockWhenEmpty && !shown.length;
    const layout = `<div class="${PP_LAYOUT}" data-cover-position="${decorations.cover?.position ?? options.defaults.coverPosition}">${cover}${column}</div>`;
    return `<section class="${PP_SHELL}${quiet ? ` ${PP_SHELL_QUIET}` : ''}" data-note-properties data-line="0">${banner}${quiet ? '' : layout}</section>`;
}

export function renderInlineProperty(source: string, emojiShortcodes = true): string {
    const env = emptyEnvironment();
    env.emojiShortcodes = emojiShortcodes;
    return sanitizeDocument(md.renderInline(stripObsidianComments(source), env));
}
