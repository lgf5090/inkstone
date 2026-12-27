

import type Token from 'markdown-it/lib/token.mjs'

import taskLists from 'markdown-it-task-lists'

import footnote from 'markdown-it-footnote'

import anchor from 'markdown-it-anchor'

import mark from 'markdown-it-mark'

import { emptyEnvironment, renderEnv, stripObsidianComments } from './renderer-environment'

import { renderTabsContainer, renderTimelineContainer, stripBracketTitle } from './renderer-containers'

import { parseFrontMatter, slugifyHeading } from '@shared/markdown-utils'
import { parseNoteButtonSpec, type NoteButtonSpec } from '@shared/note-button'

import { t } from '../i18n'

import { splitAltSize } from './attachments'

import { blockLine, findColonFenceEnd } from './colon-fence'

import { effectiveTabsPosition, isVerticalTabsPosition, matchPanelHeader } from './panel-options'

import type { TabsOptions } from './panel-options'

import { renderAlignContainer, renderColsContainer } from './panels'

import { crossrefAnchor, crossrefLabel, nameCrossrefBlocks } from './crossref'

import type { CrossrefTokenMeta } from './crossref'

import { renderMediaContainer } from './media-block'

import { encodeDataValue, escapeAttr, escapeHtml } from './data-attr'

import { parseFenceInfo } from './fence-info'

import { readCodeOptions } from './code-options'

import { takeFenceIndex } from './fence-bodies'

import { detectKanbanMode, KANBAN_LANGUAGES } from './kanban/body'

import { isJsonViewLanguage } from './json-view/languages'

import { EXAMPLE_SPLIT_DEFAULTS, exampleRatioLabel, parseExampleSplit, type ExampleFamily } from './example-split'

import { readFenceStyle } from './chart/style'

import { CHART_LANGUAGES } from './chart/body'

import { detectMindmapMode, MINDMAP_LANGUAGES } from './mindmap/body'

import { EXCALIDRAW_LANGUAGES } from './excalidraw/body'

import { dataviewHostMarkup, dataviewModeOf } from '../dataview/body'
import { viewEmbedHostMarkup } from './view-embed-host'

import { MINDMAP_THEME_ATTR, readFenceAnnotation } from './mindmap/theme'

import { INTERRUPTS_CONTAINER_CHAIN, registerRendererExtensions } from './renderer-extensions'
import { prettyFrontMatter } from './renderer-properties'
export { prettyValueCell, prettyRow, prettyFrontMatter, renderInlineProperty } from './renderer-properties'
import { appendTokenClass, calloutDefaultTitle, expandBlockReferences, findOpeningToken, localizeFrontMatterError, matchingClose, normalizeCalloutType, plainInline, renderFrontMatterValue, reparseInline, setTokenAttribute } from './renderer-helpers'

export { PURIFY_CONFIG, sanitizeRenderedHtml } from './sanitizer';
import { md } from './renderer-instance';
export { md } from './renderer-instance';

md.use(taskLists, { enabled: true, label: false })
    .use(footnote)
    .use(mark)
    .use(anchor, {
    slugify: slugifyHeading,

    permalink: anchor.permalink.linkInsideHeader({
        symbol: '',
        placement: 'before',
        class: 'heading-anchor',
        ariaHidden: true,
    }),
});

md.block.ruler.before('hr', 'front_matter', (state, startLine, _endLine, silent) => {
    if (startLine !== 0)
        return false;
    const parsed = parseFrontMatter(state.src);
    if (!parsed.lineOffset)
        return false;
    if (silent)
        return true;
    const token = state.push('front_matter', 'section', 0);
    token.block = true;
    token.map = [0, parsed.lineOffset];
    token.meta = { data: parsed.data, errors: parsed.errors };
    const env = renderEnv(state.env);
    env.frontMatter = parsed.data;
    env.frontMatterErrors = parsed.errors;
    state.line = parsed.lineOffset;
    return true;
});

md.renderer.rules.front_matter = (tokens, index, _options, env) => {
    const meta = tokens[index]!.meta as {
        data: Record<string, unknown>;
        errors: string[];
    };
    if (meta.errors.length) {
        const details = meta.errors.map((error) => `<li>${escapeHtml(localizeFrontMatterError(error))}</li>`).join('');
        return `<aside class="frontmatter-error" data-line="0"><strong>${escapeHtml(t("markdown.invalid_front_matter"))}</strong><ul>${details}</ul></aside>`;
    }
    const entries = Object.entries(meta.data);
    const properties = renderEnv(env).properties;
    if (!entries.length || renderEnv(env).hideFrontMatter)
        return '';
    if (properties?.style.enabled)
        return prettyFrontMatter(meta.data, properties);
    const rows = entries
        .map(([key, value]) => `<div class="frontmatter-row"><dt>${escapeHtml(key)}</dt><dd>${renderFrontMatterValue(value)}</dd></div>`)
        .join('');
    return `<details class="frontmatter-properties" data-line="0"><summary>${escapeHtml(t("markdown.properties"))}</summary><dl>${rows}</dl></details>`;
};

const COLON_CONTAINER_OPEN = /^(:{3,})[ \t]*(details|tabs|t|timeline)\b(?:[ \t]+(.*))?$/;

const COLON_DIRECTIVE_TABS = /^(:{3,})[ \t]*\{(tab-set)\}[ \t]*(.*)$/;

md.block.ruler.before('fence', 'modern_container', (state, startLine, endLine, silent) => {
    const source = blockLine(state, startLine);
    const legacyMatch = COLON_CONTAINER_OPEN.exec(source);
    const directiveMatch = COLON_DIRECTIVE_TABS.exec(source);
    // The panel header is tested last: `::: tabs` is a tab set, not a layout block, and the two
    // vocabularies must never disagree about which one a line opens.
    const panel = legacyMatch || directiveMatch ? null : matchPanelHeader(source);
    if (!legacyMatch && !directiveMatch && !panel)
        return false;
    const markerLength = legacyMatch?.[1].length ?? directiveMatch?.[1].length ?? panel!.markerLength;
    const fenceEnd = findColonFenceEnd(state, startLine + 1, endLine, markerLength);
    // Like an unclosed ``` fence, an unclosed container claims the rest of its own context
    // instead of throwing the author's text away.
    const end = fenceEnd < 0 ? endLine : fenceEnd;
    const nextLine = fenceEnd < 0 ? endLine : fenceEnd + 1;
    if (silent)
        return true;
    const kind = legacyMatch?.[2] ?? directiveMatch?.[2];
    if (panel) {
        if (panel.kind === 'align')
            renderAlignContainer(state, startLine, end, nextLine, panel.align);
        else if (panel.kind === 'media')
            renderMediaContainer(state, startLine, end, nextLine, panel.media, renderEnv(state.env).crossrefs);
        else
            renderColsContainer(state, startLine, end, nextLine, panel.cols);
    }
    else if (kind === 'timeline') {
        renderTimelineContainer(state, startLine, end, nextLine, legacyMatch?.[3] ?? '');
    }
    else if (kind === 'details') {
        const rawInfo = (legacyMatch?.[3] ?? directiveMatch?.[3] ?? '').trim();
        const fold = /^(open|[+-])(?:[ \t]|$)/.exec(rawInfo);
        const open = fold?.[1] === 'open' || fold?.[1] === '+';
        const title = stripBracketTitle(rawInfo.slice(fold ? fold[0].length : 0)) || t("markdown.details");
        const openToken = state.push('details_open', 'details', 1);
        openToken.block = true;
        openToken.map = [startLine, nextLine];
        openToken.meta = { open };
        const summary = state.push('details_summary', 'summary', 0);
        summary.content = title;
        state.md.block.tokenize(state, startLine + 1, end);
        state.push('details_close', 'details', -1).block = true;
    }
    else {
        const rawInfo = (legacyMatch?.[3] ?? directiveMatch?.[3] ?? '').trim();
        renderTabsContainer(state, startLine, end, nextLine, rawInfo);
    }
    state.line = nextLine;
    return true;
}, INTERRUPTS_CONTAINER_CHAIN);

md.renderer.rules.details_open = (tokens, index) => {
    const sourceLine = tokens[index]!.map?.[0];
    const open = Boolean((tokens[index]!.meta as {
        open?: boolean;
    })?.open);
    return `<details class="markdown-details"${sourceLine === undefined ? '' : ` data-line="${sourceLine}"`}${open ? ' open' : ''}>`;
};

md.renderer.rules.details_summary = (tokens, index, _options, env) => `<summary>${md.renderInline(tokens[index]!.content, env)}</summary>`;

md.renderer.rules.details_close = () => '</details>';

md.renderer.rules.tabs_open = (tokens, index) => {
    const sourceLine = tokens[index]!.map?.[0];
    const { id, titles, selectedIndex, options } = tokens[index]!.meta as {
        id: string;
        titles: string[];
        selectedIndex: number;
        options?: TabsOptions;
    };
    const opt = options ?? { style: 'horizontal' as const, variant: 'default' as const, align: 'start' as const };
    const buttons = titles
        .map((title, tabIndex) => `<button type="button" role="tab" id="${id}-tab-${tabIndex}" aria-controls="${id}-panel-${tabIndex}" aria-selected="${tabIndex === selectedIndex ? 'true' : 'false'}" tabindex="${tabIndex === selectedIndex ? '0' : '-1'}" data-tab-button="${tabIndex}">${escapeHtml(title)}</button>`)
        .join('');
    const position = effectiveTabsPosition(opt);
    const styleAttr = isVerticalTabsPosition(position) ? ' data-tabs-style="vertical"' : '';
    const variantAttr = opt.variant !== 'default' ? ` data-tabs-variant="${escapeAttr(opt.variant)}"` : '';
    const alignAttr = opt.align !== 'start' ? ` data-tabs-align="${escapeAttr(opt.align)}"` : '';
    const positionAttr = opt.position ? ` data-tabs-position="${escapeAttr(opt.position)}"` : '';
    const syncAttr = opt.sync ? ` data-tabs-sync="${escapeAttr(opt.sync)}"` : '';
    // The outer element is the containment context: a container query on the node that establishes its
    // own containment measures the *ancestor*, so the strip has to collapse inside a narrow split pane
    // from one level up.
    return `<div class="markdown-tabs-outer"><div class="markdown-tabs" data-tabs${styleAttr}${variantAttr}${alignAttr}${positionAttr}${syncAttr}${sourceLine === undefined ? '' : ` data-line="${sourceLine}"`}><div class="tab-list" role="tablist" aria-label="${escapeAttr(t("common.tabs"))}">${buttons}</div>`;
};

md.renderer.rules.tabs_close = () => '</div></div>';

md.renderer.rules.tab_panel_open = (tokens, index) => {
    const { id, tabIndex, selected } = tokens[index]!.meta as {
        id: string;
        tabIndex: number;
        selected: boolean;
    };
    return `<section class="tab-panel" role="tabpanel" id="${id}-panel-${tabIndex}" aria-labelledby="${id}-tab-${tabIndex}" data-tab-panel="${tabIndex}"${selected ? '' : ' hidden'}>`;
};

md.renderer.rules.tab_panel_close = () => '</section>';

md.renderer.rules.panel_align_open = (tokens, index) => {
    const sourceLine = tokens[index]!.map?.[0];
    const { align } = tokens[index]!.meta as {
        align: string;
    };
    return `<div class="markdown-align" data-align="${escapeAttr(align)}"${sourceLine === undefined ? '' : ` data-line="${sourceLine}"`}>`;
};

md.renderer.rules.panel_align_close = () => '</div>';

md.renderer.rules.panel_cols_open = (tokens, index) => {
    const sourceLine = tokens[index]!.map?.[0];
    const { options, count, tracks } = tokens[index]!.meta as {
        options: { gap: string; divider: boolean; align: string | null };
        count: number;
        tracks: string | null;
    };
    const attrs = [
        ` data-cols="${count}"`,
        options.gap === 'normal' ? '' : ` data-cols-gap="${escapeAttr(options.gap)}"`,
        options.divider ? ' data-cols-divider="true"' : '',
        options.align ? ` data-cols-align="${escapeAttr(options.align)}"` : '',
        tracks ? ` data-cols-tracks="${escapeAttr(tracks)}"` : '',
    ].join('');
    return `<div class="markdown-cols"${attrs}${sourceLine === undefined ? '' : ` data-line="${sourceLine}"`}>`;
};

md.renderer.rules.panel_cols_close = () => '</div>';

md.renderer.rules.panel_col_open = (tokens, index) => `<div class="markdown-col" data-col="${(tokens[index]!.meta as {
    index: number;
}).index}">`;

md.renderer.rules.panel_col_close = () => '</div>';

registerRendererExtensions(md);

md.core.ruler.before('inline', 'crossref_anchors', (state) => {
    nameCrossrefBlocks(state.tokens, renderEnv(state.env).crossrefs);
    return true;
});

md.core.ruler.before('github-task-lists', 'obsidian_blocks', (state) => {
    const seenBlockIds = new Set<string>();
    for (let index = 0; index < state.tokens.length; index++) {
        const inline = state.tokens[index]!;
        if (inline.type !== 'inline')
            continue;
        expandBlockReferences(inline, state.Token);
        const opening = findOpeningToken(state.tokens, index);
        if (!opening)
            continue;
        let content = inline.content;
        const block = /(?:^|\s)\^([A-Za-z0-9][A-Za-z0-9_-]{0,63})\s*$/.exec(content);
        if (block) {
            let id = block[1]!;
            const original = id;
            let suffix = 2;
            while (seenBlockIds.has(id))
                id = `${original}-${suffix++}`;
            seenBlockIds.add(id);
            setTokenAttribute(opening, 'id', `^${id}`);
            setTokenAttribute(opening, 'data-block-id', id);
            content = content.slice(0, block.index).trimEnd();
        }
        if (content !== inline.content)
            reparseInline(inline, content, state.md, state.env);
    }
    return true;
});

md.core.ruler.after('github-task-lists', 'obsidian_callouts', (state) => {
    for (let index = 0; index < state.tokens.length; index++) {
        const open = state.tokens[index]!;
        if (open.type !== 'blockquote_open')
            continue;
        const paragraphOpen = state.tokens[index + 1];
        const inline = state.tokens[index + 2];
        if (paragraphOpen?.type !== 'paragraph_open' || inline?.type !== 'inline')
            continue;
        const firstBreak = inline.content.indexOf('\n');
        const firstLine = firstBreak >= 0 ? inline.content.slice(0, firstBreak) : inline.content;
        const marker = /^\[!([A-Za-z][A-Za-z0-9_-]{0,31})\]([+-])?(?:[ \t]+(.+?))?[ \t]*$/.exec(firstLine);
        if (!marker)
            continue;
        const closeIndex = matchingClose(state.tokens, index, 'blockquote_open', 'blockquote_close');
        if (closeIndex < 0)
            continue;
        const type = normalizeCalloutType(marker[1]!);
        const fold = marker[2] ?? '';
        const title = marker[3]?.trim() || calloutDefaultTitle(type);
        open.type = 'callout_open';
        open.tag = fold ? 'details' : 'aside';
        open.meta = { type, title, fold };
        const close = state.tokens[closeIndex]!;
        close.type = 'callout_close';
        close.tag = open.tag;
        close.meta = { fold };
        const remaining = firstBreak >= 0 ? inline.content.slice(firstBreak + 1) : '';
        if (remaining.trim()) {
            reparseInline(inline, remaining, state.md, state.env);
        }
        else {
            const paragraphClose = state.tokens[index + 3];
            if (paragraphClose?.type === 'paragraph_close')
                state.tokens.splice(index + 1, 3);
        }
    }
    return true;
});

md.renderer.rules.callout_open = (tokens, index, _options, env) => {
    const sourceLine = tokens[index]!.map?.[0];
    const line = sourceLine === undefined ? '' : ` data-line="${sourceLine}"`;
    const { type, title, fold } = tokens[index]!.meta as {
        type: string;
        title: string;
        fold: string;
    };
    const heading = md.renderInline(title, env);
    if (fold) {
        return `<details class="callout callout-${escapeAttr(type)}" data-callout="${escapeAttr(type)}"${line}${fold === '+' ? ' open' : ''}><summary class="callout-title">${heading}</summary><div class="callout-content">`;
    }
    return `<aside class="callout callout-${escapeAttr(type)}" data-callout="${escapeAttr(type)}"${line}><div class="callout-title">${heading}</div><div class="callout-content">`;
};

md.renderer.rules.callout_close = (tokens, index) => `</div>${(tokens[index]!.meta as {
    fold: string;
}).fold ? '</details>' : '</aside>'}`;

md.core.ruler.after('github-task-lists', 'trusted_task_placeholders', (state) => {
    const env = renderEnv(state.env);
    for (let index = 2; index < state.tokens.length; index++) {
        const inline = state.tokens[index]!;
        const paragraph = state.tokens[index - 1]!;
        const item = state.tokens[index - 2]!;
        if (inline.type !== 'inline' ||
            paragraph.type !== 'paragraph_open' ||
            item.type !== 'list_item_open' ||
            !inline.children?.length) {
            continue;
        }
        const checkboxIndex = inline.children.findIndex((child) => child.type === 'html_inline' && /task-list-item-checkbox/.test(child.content));
        const sourceLine = item.map?.[0];
        if (sourceLine == null)
            continue;
        // `checked` is what the box shows; `struck` is the finished styling. They are the same thing for
        // the two characters markdown-it knows, and different for the rest of a reader's cycle.
        let checked: boolean;
        let struck: boolean;
        if (checkboxIndex >= 0) {
            checked = /\schecked(?:=|\s|>)/.test(inline.children[checkboxIndex]!.content);
            struck = checked;
        }
        else {
            // markdown-it's own rule only recognises `[ ]`, `[x]` and `[X]`, so every other status
            // character — `[/]`, `[-]`, `[>]` — arrived as plain text and lost its box: a task the
            // reading preview lets you tick had nothing to tick in the editor.
            const first = inline.children[0]!;
            const marker = first.type === 'text' ? /^\[(.)\] ?/u.exec(first.content) : null;
            if (marker === null)
                continue;
            checked = marker[1] !== ' ';
            struck = marker[1] === 'x' || marker[1] === 'X';
            first.content = first.content.slice(marker[0].length);
            if (!first.content)
                inline.children.shift();
        }
        const placeholder = `<span class="task-checkbox-placeholder" data-task-placeholder="${env.taskNonce}" data-task-line="${sourceLine}" data-task-checked="${checked ? '1' : '0'}"></span>`;
        let boxAt = checkboxIndex;
        if (checkboxIndex >= 0) {
            inline.children[checkboxIndex]!.content = placeholder;
        }
        else {
            const box = new state.Token('html_inline', '', 0);
            box.content = placeholder;
            inline.children.unshift(box);
            boxAt = 0;
        }
        const labelOpen = new state.Token('html_inline', '', 0);
        labelOpen.content = '<span class="task-label">';
        const labelClose = new state.Token('html_inline', '', 0);
        labelClose.content = '</span>';
        inline.children.splice(boxAt + 1, 0, labelOpen);
        inline.children.push(labelClose);
        setTokenAttribute(item, 'data-task-line', String(sourceLine));
        if (struck)
            appendTokenClass(item, 'done');
    }
    return true;
});

md.core.ruler.after('trusted_task_placeholders', 'block_note_embeds', (state) => {
    for (let index = 1; index < state.tokens.length - 1; index++) {
        const inline = state.tokens[index]!;
        const open = state.tokens[index - 1]!;
        const close = state.tokens[index + 1]!;
        if (inline.type !== 'inline' || open.type !== 'paragraph_open' || close.type !== 'paragraph_close' ||
            !inline.children?.some((child) => child.type === 'note_embed')) {
            continue;
        }
        open.type = 'note_embed_paragraph_open';
        open.tag = 'div';
        open.attrJoin('class', 'note-embed-paragraph');
        close.type = 'note_embed_paragraph_close';
        close.tag = 'div';
    }
    return true;
});

function exampleSplitAttrs(family: ExampleFamily, info: string): string {
    const split = parseExampleSplit(info, EXAMPLE_SPLIT_DEFAULTS[family]);
    return ` data-example-layout="${escapeAttr(split.layout)}" data-example-ratio="${escapeAttr(exampleRatioLabel(split.ratio))}"`;
}

function renderJavaScriptExample(title: string, line: string, info: string, body: string): string {
    return [
        `<section class="markdown-example js-example-block" data-example-family="js"${line}>`,
        `<div class="markdown-example-head js-example-head">`,
        `<span class="markdown-example-title js-example-title">`,
        `<span class="js-example-badge">JS</span>`,
        `<span>${escapeHtml(title)}</span>`,
        `</span>`,
        `</div>`,
        `<div class="markdown-example-grid js-example-grid"${exampleSplitAttrs('js', info)}>`,
        `<section class="markdown-example-source js-example-source" aria-label="JavaScript">`,
        `<div class="code-block markdown-example-code has-line-numbers" data-lang="javascript" data-code-start="1" data-line-numbers="true">`,
        `<button class="code-copy markdown-example-copy" data-copy type="button" aria-label="${escapeAttr(t("markdown.copy_code"))}">${escapeHtml(t("common.copy"))}</button>`,
        `<pre><code class="language-javascript">${escapeHtml(body)}</code></pre>`,
        `</div>`,
        `</section>`,
        `<section class="markdown-example-preview js-example-output" aria-label="${escapeAttr(t("workspace.execution_result"))}">`,
        `<div class="js-example-output-head">`,
        `<span class="js-example-output-title">${escapeHtml(t("workspace.execution_result"))}</span>`,
        `<span class="js-example-output-status"></span>`,
        `</div>`,
        `<div class="js-example-output-body" data-js-example-output></div>`,
        `</section>`,
        `</div>`,
        `</section>`,
    ].join('');
}

md.renderer.rules.fence = (tokens, index, _options, rendererEnv) => {
    const token = tokens[index]!;
    const info = parseFenceInfo(token.info);
    const line = token.map ? ` data-line="${token.map[0]}"` : '';
    if (info.language === 'md-example' || info.language === 'markdown-example') {
        const parentEnv = renderEnv(rendererEnv);
        const exampleId = ++parentEnv.exampleSequence;
        const childEnv = emptyEnvironment();
        childEnv.taskNonce = parentEnv.taskNonce;
        childEnv.tabSequence = parentEnv.tabSequence;
        childEnv.exampleSequence = parentEnv.exampleSequence;
        childEnv.mindmapSequence = parentEnv.mindmapSequence;
        childEnv.docId = `${parentEnv.docId}-example-${exampleId}`;
        // One set for the whole document: a markup string carries no per-subtree registration once it
        // is re-parsed, so a board inside an example answers to the outer numbering.
        childEnv.fences = parentEnv.fences;
        const preview = md.render(stripObsidianComments(token.content), childEnv).replace(/ data-line="\d+"/g, '');
        parentEnv.hasMath ||= childEnv.hasMath;
        parentEnv.hasMermaid ||= childEnv.hasMermaid;
        parentEnv.hasEmbeds ||= childEnv.hasEmbeds;
        parentEnv.tabSequence = childEnv.tabSequence;
        parentEnv.exampleSequence = Math.max(parentEnv.exampleSequence, childEnv.exampleSequence);
        parentEnv.mindmapSequence = Math.max(parentEnv.mindmapSequence, childEnv.mindmapSequence);
        const title = info.title || t("markdown.markdown_example");
        const titleId = `${parentEnv.docId}-markdown-example-${exampleId}`;
        return [
            `<section class="markdown-example" data-example-family="md"${line} aria-labelledby="${titleId}">`,
            `<div class="markdown-example-head"><span class="markdown-example-title" id="${titleId}">${escapeHtml(title)}</span></div>`,
            `<div class="markdown-example-grid"${exampleSplitAttrs('md', token.info)}>`,
            `<section class="markdown-example-preview" aria-label="${escapeAttr(t("common.preview"))}" data-markdown-example-id="${exampleId}" data-markdown-example="${escapeAttr(encodeDataValue(token.content))}">`,
            `<div class="markdown-example-preview-body">${preview}</div>`,
            `</section>`,
            `<section class="markdown-example-source" aria-label="Markdown">`,
            `<div class="code-block markdown-example-code" data-lang="markdown" data-code-start="1">`,
            `<button class="code-copy markdown-example-copy" data-copy type="button" aria-label="${escapeAttr(t("markdown.copy_code"))}">${escapeHtml(t("common.copy"))}</button>`,
            `<pre><code>${escapeHtml(token.content)}</code></pre>`,
            `</div>`,
            `</section>`,
            `</div>`,
            `</section>`,
        ].join('');
    }
    if (info.language === 'javascript-example' || info.language === 'js-example')
        return renderJavaScriptExample(info.title || t("workspace.runnable_javascript_code"), line, token.info, token.content);
    if (info.language === 'mermaid') {
        renderEnv(rendererEnv).hasMermaid = true;
        return `<div class="mermaid-block loading"${line} data-mermaid="${escapeAttr(encodeDataValue(token.content))}" aria-busy="true">${escapeHtml(t("markdown.rendering_diagram"))}</div>`;
    }
    if ((CHART_LANGUAGES as readonly string[]).includes(info.language)) {
        // The body rides along encoded because a chart table's own pipes and braces would otherwise be
        // read back out of markup the sanitizer has already rewritten. `data-line` is how the block finds
        // the fence again when the toolbar writes the note.
        const style = readFenceStyle(token.info);
        return `<div class="chart-block loading"${line}${style === null ? '' : ` data-chart-style="${escapeAttr(style)}"`} data-chart="${escapeAttr(encodeDataValue(token.content))}" aria-busy="true">${escapeHtml(t("markdown.rendering_chart"))}</div>`;
    }
    if (info.language === 'view') {
        return viewEmbedHostMarkup(line, token.info, token.content);
    }
    if (info.language === 'button') {
        const spec = parseNoteButtonSpec(token.content);
        if (spec) return renderNoteButtonBlock(spec, line);
    }
    if (dataviewModeOf(info.language)) {
        // A query block answers from other notes, which are behind a store and a throttled endpoint, so
        // the fence emits an empty host and `renderDataviewBlocks` fills it in after the render.
        return dataviewHostMarkup(dataviewModeOf(info.language)!, line, token.content);
    }
    if ((KANBAN_LANGUAGES as readonly string[]).includes(info.language)) {
        // The body goes to the render's fence set rather than into an attribute: a two-hundred-card
        // board is ~17 KB of encoded text that every sanitizer pass and every innerHTML write would
        // walk again on each keystroke. `data-kanban-index` is the key back, and the host that
        // inserts this markup registers the set on the element holding it.
        const env = renderEnv(rendererEnv);
        const index = takeFenceIndex(env.fences, 'kanban', token.content);
        const mode = detectKanbanMode(token.content);
        const fullscreenLabel = escapeAttr(t("preview.kanban_fullscreen"));
        return [
            `<div class="kanban-block loading"${line} data-kanban="" data-kanban-index="${index}" aria-busy="true">`,
            // No board name here: it lives in the fence body, which this markup would have to parse a
            // second time to read. The registry, which has the parsed body, names the head instead.
            `<div class="kanban-block-head">`,
            `<span class="kanban-block-mode">${escapeHtml(mode)}</span>`,
            `<span class="kanban-block-actions">`,
            `<button type="button" class="kanban-block-btn" data-kanban-fullscreen aria-label="${fullscreenLabel}" title="${fullscreenLabel}"></button>`,
            `</span>`,
            `</div>`,
            `<div class="kanban-block-placeholder" data-kanban-placeholder>${escapeHtml(t("preview.kanban_loading"))}</div>`,
            `</div>`,
        ].join('');
    }
    if ((MINDMAP_LANGUAGES as readonly string[]).includes(info.language))
        return renderMindmapBlock(token, line, rendererEnv);
    if ((EXCALIDRAW_LANGUAGES as readonly string[]).includes(info.language))
        return renderExcalidrawBlock(token, line, rendererEnv);
    const title = info.title || info.language || t("markdown.code");
    const code = readCodeOptions(token.info);
    const jsonView = isJsonViewLanguage(info.language);
    const optionAttrs = [
        info.lineNumbers ? ' data-line-numbers="true"' : '',
        info.highlightedLines.length ? ` data-highlight-lines="${info.highlightedLines.join(',')}"` : '',
        code.title ? ` data-code-title="${escapeAttr(code.title)}"` : '',
        code.wrap ? ' data-code-wrap="true"' : '',
        code.collapse === null ? '' : ` data-code-collapse-at="${code.collapse}"`,
        code.theme === 'auto' ? '' : ` data-code-theme="${code.theme}"`,
        jsonView ? ' data-json-block=""' : '',
        jsonView && code.jsonView ? ` data-json-view="${code.jsonView}"` : '',
        jsonView && code.jsonFold !== null ? ` data-json-fold="${code.jsonFold}"` : '',
        jsonView && code.jsonReadonly ? ' data-json-readonly=""' : '',
    ].join('');
    return [
        `<div class="code-block${info.lineNumbers ? ' has-line-numbers' : ''}${jsonView ? ' json-code-block' : ''}"${line} data-lang="${escapeAttr(info.language)}" data-code-start="${info.startLine}"${optionAttrs}>`,
        `<div class="code-block-head">`,
        `<span class="code-title">${escapeHtml(title)}</span>`,
        info.title && info.language ? `<span class="code-lang">${escapeHtml(info.language)}</span>` : '',
        `<button class="code-copy" data-copy type="button" aria-label="${escapeAttr(t("markdown.copy_code"))}">${escapeHtml(t("common.copy"))}</button>`,
        `</div>`,
        `<pre><code>${escapeHtml(token.content)}</code></pre>`,
        // The host the structure and mind-map faces are drawn into, empty until a reader asks for one.
        // Which face a block opens with is the preview's answer, not this markup's: a share page and an
        // exported document draw the same block with no controls at all, and neither has a setting to read.
        jsonView ? '<div class="json-view" data-json-host hidden></div>' : '',
        `</div>`,
    ].join('');
};

function renderNoteButtonBlock(spec: NoteButtonSpec, line: string): string {
    const styleClass = spec.style === 'default' ? '' : ` note-button-${spec.style}`;
    const icon = spec.icon
        ? `<span class="note-button-icon" aria-hidden="true">${escapeHtml(spec.icon)}</span>`
        : '';
    const serialized = encodeDataValue(JSON.stringify(spec));
    return [
        `<div class="note-button-block"${line}>`,
        `<button type="button" class="note-button${styleClass}" data-note-button="" data-button-spec="${escapeAttr(serialized)}">`,
        icon,
        `<span class="note-button-label">${escapeHtml(spec.label)}</span>`,
        `</button>`,
        `</div>`,
    ].join('');
}

function renderMindmapBlock(token: Token, line: string, rendererEnv: unknown): string {
    const env = renderEnv(rendererEnv);
    const index = env.mindmapSequence++;
    const annotation = readFenceAnnotation(token.info);
    return [
        `<div class="mindmap-block loading"${line} data-mindmap="${escapeAttr(encodeDataValue(token.content))}" data-mindmap-mode="${detectMindmapMode(token.content)}" data-mindmap-index="${index}"${annotation === null ? '' : ` ${MINDMAP_THEME_ATTR}="${escapeAttr(annotation)}"`} aria-busy="true">`,
        `<div class="mindmap-block-placeholder" data-mindmap-placeholder>${escapeHtml(t("preview.mindmap_loading"))}</div>`,
        `</div>`,
    ].join('');
}

function renderExcalidrawBlock(token: Token, line: string, rendererEnv: unknown): string {
    const env = renderEnv(rendererEnv);
    // The scene travels in the render's fence set, not in an attribute: a busy drawing is hundreds of
    // kilobytes of JSON, and an attribute would re-encode it, re-parse it and walk it through the
    // sanitizer on every keystroke of the note beside it.
    const index = takeFenceIndex(env.fences, 'excalidraw', token.content);
    return [
        `<div class="excalidraw-block loading"${line} data-excalidraw="" data-excalidraw-index="${index}" aria-busy="true">`,
        `<div class="excalidraw-block-placeholder" data-excalidraw-placeholder>${escapeHtml(t("preview.excalidraw_loading") || "Loading drawing...")}</div>`,
        `</div>`,
    ].join('');
}

md.renderer.rules.table_open = (tokens, index) => {
    const token = tokens[index]!;
    const line = token.map ? ` data-line="${token.map[0]}"` : '';
    const entry = (token.meta as CrossrefTokenMeta | null)?.crossref;
    if (entry === undefined)
        return `<div class="table-wrap"${line}><table>`;
    // A named table is captioned with the number its references quote; the caption is the table's own, so
    // a screen reader and a printed page both carry it without anybody having to write a paragraph.
    const anchor = crossrefAnchor('tbl', entry.name);
    return `<div class="table-wrap"${line} id="${escapeAttr(`^${anchor}`)}" data-block-id="${escapeAttr(anchor)}" data-crossref="${escapeAttr(entry.kind)}"><table><caption class="markdown-table-caption">${escapeHtml(crossrefLabel(entry))}</caption>`;
};

md.renderer.rules.table_close = () => '</table></div>';

const CELL_ALIGNMENTS = new Set(['left', 'center', 'right']);

for (const rule of ['th_open', 'td_open'] as const) {
    const fallback = md.renderer.rules[rule];
    md.renderer.rules[rule] = (tokens, index, options, env, self) => {
        const token = tokens[index]!;
        const declared = /^text-align:(\w+)$/.exec(token.attrGet('style') ?? '')?.[1] ?? '';
        if (!CELL_ALIGNMENTS.has(declared))
            return fallback ? fallback(tokens, index, options, env, self) : self.renderToken(tokens, index, options);
        const declaredAttrs = token.attrs!;
        token.attrs = declaredAttrs.filter(([name]) => name !== 'style');
        token.attrJoin('class', `markdown-cell-${declared}`);
        const html = self.renderToken(tokens, index, options);
        token.attrs = declaredAttrs;
        return html;
    };
}

const defaultImage = md.renderer.rules.image;

md.renderer.rules.image = (tokens, index, options, env, self) => {
    const token = tokens[index]!;
    token.attrSet('loading', 'lazy');
    token.attrSet('decoding', 'async');
    token.attrSet('referrerpolicy', 'no-referrer');
    // markdown-it fills alt from the label children at render time, so the size suffix has to
    // come off `token.content` and be removed from the last text child, not from the alt attr.
    const sized = splitAltSize(token.content ?? '');
    if (sized.size) {
        const label = [...(token.children ?? [])].reverse().find((child) => child.type === 'text');
        if (label)
            label.content = label.content.replace(/\|[ \t]*\d{1,5}(?:[xX][ \t]*\d{1,5})?[ \t]*$/, '');
        token.attrSet('alt', sized.alt);
        if (sized.size.width)
            token.attrSet('width', String(sized.size.width));
        if (sized.size.height)
            token.attrSet('height', String(sized.size.height));
    }
    const title = token.attrGet('title');
    const rendered = defaultImage
        ? defaultImage(tokens, index, options, env, self)
        : self.renderToken(tokens, index, options);
    return title ? `<figure>${rendered}<figcaption>${escapeHtml(title)}</figcaption></figure>` : rendered;
};

const defaultLink = md.renderer.rules.link_open;

md.renderer.rules.link_open = (tokens, index, options, env, self) => {
    const href = tokens[index]!.attrGet('href') ?? '';
    if (/^https?:/i.test(href)) {
        tokens[index]!.attrSet('target', '_blank');
        tokens[index]!.attrSet('rel', 'noopener noreferrer');
    }
    return defaultLink
        ? defaultLink(tokens, index, options, env, self)
        : self.renderToken(tokens, index, options);
};

md.core.ruler.push('source_lines', (state) => {
    for (const token of state.tokens) {
        if (token.map && token.type.endsWith('_open') && token.level === 0) {
            token.attrSet('data-line', String(token.map[0]));
        }
    }
    return true;
});

md.core.ruler.push('collect_headings', (state) => {
    const env = renderEnv(state.env);
    // `md.renderInline` runs the core chain too (a callout title, a tab label). That pass has no
    // block tokens, and with a footnote anywhere in the environment `footnote_tail` gives it some —
    // so without this guard it would reset the headings the document pass had just collected.
    if (state.inlineMode || state.tokens.length <= 1) return true;
    env.headings = [];
    for (let index = 0; index < state.tokens.length; index++) {
        const token = state.tokens[index]!;
        if (token.type !== 'heading_open')
            continue;
        const inline = state.tokens[index + 1];
        const text = inline ? plainInline(inline) : '';
        env.headings.push({
            level: Number(token.tag.slice(1)),
            text,
            slug: token.attrGet('id') ?? slugifyHeading(text),
            line: token.map?.[0] ?? 0,
        });
    }
    return true;
});

export { escapeAttr, escapeHtml };
