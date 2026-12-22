import MarkdownIt from 'markdown-it'

import { parseWikiTarget, renderEnv } from './renderer-environment'
import { sourceLineAttribute } from './renderer-containers'

import { isSubscriptionMention, subscriptionMentionName } from '@shared/subscriptions/mention'
import { t, type MessageKey } from '../i18n'
import { parseEmbedSize } from './attachments'
import { blockLine } from './colon-fence'

import { crossrefAnchor, crossrefLabel, lookupCrossref, readCrossrefName, splitCrossrefTail } from './crossref'
import type { CrossrefKind, CrossrefTokenMeta } from './crossref'
import { mediaBlockAttributes, mediaCellAttributes, mediaCellCaption, mediaRowAttributes } from './media-block'
import type { MediaCellToken, MediaRowToken } from './media-block'
import type { MediaBlockOptions } from './media-layout'
import { encodeDataValue, escapeAttr, escapeHtml } from './data-attr'

import { isTimelineDateTime } from './timeline-options'
import type { TimelineItem, TimelineOptions, TimelineStatus } from './timeline-options'

import { emojiCharForCode, emojiUnicodeIsLoaded, requestEmojiUnicode } from '../emoji-unicode'

interface CrossrefRefToken {
    kind: CrossrefKind;
    name: string;
}
export const INTERRUPTS_CONTAINER_CHAIN = { alt: ['paragraph', 'reference', 'blockquote', 'list'] };

export function registerRendererExtensions(md: MarkdownIt): void {
function mediaFigureLabel(figure: number): string {
    return `${t("markdown.figure")} ${figure}`;
}

md.renderer.rules.media_open = (tokens, index) => {
    const meta = tokens[index]!.meta as {
        options: MediaBlockOptions;
        numbered: boolean;
        rows: number;
    };
    const line = tokens[index]!.map?.[0];
    return `<div ${mediaBlockAttributes(meta, escapeAttr)}${line === undefined ? '' : ` data-line="${line}"`}>`;
};

md.renderer.rules.media_close = () => '</div>';

md.renderer.rules.media_row_open = (tokens, index) => `<div ${mediaRowAttributes(tokens[index]!.meta as MediaRowToken, escapeAttr)}>`;

md.renderer.rules.media_row_close = () => '</div>';

md.renderer.rules.media_cell_open = (tokens, index) => `<div ${mediaCellAttributes(tokens[index]!.meta as MediaCellToken, escapeAttr)}>`;

md.renderer.rules.media_cell_close = (tokens, index) => {
    const meta = tokens[index]!.meta as MediaCellToken;
    const label = meta.figure === null ? null : mediaFigureLabel(meta.figure);
    return `${mediaCellCaption(meta, label, escapeHtml)}</div>`;
};

md.renderer.rules.crossref_ref = (tokens, index, _options, env) => {
    const { kind, name } = tokens[index]!.meta as CrossrefRefToken;
    const entry = lookupCrossref(renderEnv(env).crossrefs, kind, name);
    // A reference to a name the note never gave says so in the author's own spelling rather than inventing
    // a number, because a wrong number is a claim about somebody else's document.
    if (entry === null)
        return escapeHtml(`@${kind}:${name}`);
    const anchor = crossrefAnchor(kind, name);
    return `<a class="figure-reference" data-block-ref="${escapeAttr(anchor)}" href="#%5E${escapeAttr(anchor)}">${escapeHtml(crossrefLabel(entry))}</a>`;
};

const TIMELINE_STATUS_KEYS: Record<TimelineStatus, MessageKey> = {
    todo: 'markdown.todo',
    doing: 'markdown.timeline_doing',
    done: 'markdown.timeline_done',
    milestone: 'markdown.timeline_milestone',
    error: 'markdown.timeline_error',
};

md.renderer.rules.timeline_open = (tokens, index, _options, env) => {
    const token = tokens[index]!;
    const { title, options } = token.meta as { title: string, options: TimelineOptions };
    const attrs = [
        sourceLineAttribute(token.map?.[0]),
        options.dense ? ' data-timeline-dense="true"' : '',
        options.status ? '' : ' data-timeline-status="off"',
        options.marker === 'number' ? ' data-timeline-marker="number"' : '',
    ].join('');
    const caption = title ? `<div class="markdown-timeline-caption">${md.renderInline(title, env)}</div>` : '';
    return `<div class="markdown-timeline-block"${attrs}>${caption}`;
};

md.renderer.rules.timeline_close = () => '</div>';

md.renderer.rules.timeline_item_open = (tokens, index, _options, env) => {
    const { item, sourceLine } = tokens[index]!.meta as { item: TimelineItem, sourceLine: number };
    const datetime = isTimelineDateTime(item.time) ? ` data-datetime="${escapeAttr(item.time)}"` : '';
    const time = item.time ? `<span class="markdown-timeline-time"${datetime}>${escapeHtml(item.time)}</span>` : '';
    const title = item.title ? `<span class="markdown-timeline-title">${md.renderInline(item.title, env)}</span>` : '';
    const status = `<span class="markdown-timeline-status">${escapeHtml(t(TIMELINE_STATUS_KEYS[item.status]))}</span>`;
    return `<li class="markdown-timeline-item" data-status="${escapeAttr(item.status)}"${sourceLineAttribute(sourceLine)}><span class="markdown-timeline-node" aria-hidden="true"></span><div class="markdown-timeline-body"><div class="markdown-timeline-head">${time}${title}${status}</div>`;
};

md.renderer.rules.timeline_item_close = () => '</div></li>';

const MATH_INLINE = /^\$(?!\s)((?:[^$\\]|\\.)+?)(?<!\s)\$/;

md.inline.ruler.before('escape', 'math_inline', (state, silent) => {
    if (state.src[state.pos] !== '$')
        return false;
    const match = MATH_INLINE.exec(state.src.slice(state.pos));
    if (!match)
        return false;
    if (!silent) {
        const token = state.push('math_inline', 'span', 0);
        token.content = match[1]!;
        token.markup = '$';
        renderEnv(state.env).hasMath = true;
    }
    state.pos += match[0].length;
    return true;
});

md.block.ruler.before('fence', 'math_block', (state, startLine, endLine, silent) => {
    // A name written after the closing `$$` is taken off the line before the fence is looked for, or the
    // block would not be recognised at all and the author would read their own equation as a paragraph.
    const opened = splitCrossrefTail(blockLine(state, startLine));
    if (!/^\$\$/.test(opened.body))
        return false;
    let marker = opened.marker;
    const firstLine = opened.body.slice(2);
    let content = '';
    let next = startLine;
    let found = false;
    if (firstLine.trim().endsWith('$$')) {
        content = firstLine.trim().slice(0, -2);
        found = true;
    }
    else {
        while (!found && ++next < endLine) {
            const closed = splitCrossrefTail(blockLine(state, next));
            const text = closed.body;
            if (text.trim().endsWith('$$')) {
                content += text.slice(0, text.lastIndexOf('$$'));
                if (closed.marker !== null)
                    marker = closed.marker;
                found = true;
            }
            else {
                content += `${text}\n`;
            }
        }
        if (firstLine.trim())
            content = `${firstLine}\n${content}`;
    }
    if (!found)
        return false;
    if (silent)
        return true;
    const token = state.push('math_block', 'div', 0);
    token.content = marker === null ? content.trim() : `${content.trim()} ${marker}`;
    token.map = [startLine, next + 1];
    token.markup = '$$';
    renderEnv(state.env).hasMath = true;
    state.line = next + 1;
    return true;
}, INTERRUPTS_CONTAINER_CHAIN);

md.renderer.rules.math_inline = (tokens, index) => `<span class="math-inline" data-math="${escapeAttr(encodeDataValue(tokens[index]!.content))}"></span>`;

md.renderer.rules.math_block = (tokens, index) => {
    const token = tokens[index]!;
    const line = token.map ? ` data-line="${token.map[0]}"` : '';
    const body = `<div class="math-block"${line} data-math="${escapeAttr(encodeDataValue(token.content))}"></div>`;
    const entry = (token.meta as CrossrefTokenMeta | null)?.crossref;
    if (entry === undefined)
        return body;
    // A named equation is the equation and its number on one line: the number is what every `@eq:` in the
    // note says, so it is shown rather than kept as a target only a jump can find.
    const anchor = crossrefAnchor('eq', entry.name);
    return `<div class="math-equation" id="${escapeAttr(`^${anchor}`)}" data-block-id="${escapeAttr(anchor)}" data-crossref="${escapeAttr(entry.kind)}">${body}<span class="math-equation-number">${escapeHtml(crossrefLabel(entry))}</span></div>`;
};

const WIKI_RE = /^\[\[([^\[\]\n]{1,400})\]\]/;

const EMBED_RE = /^!\[\[([^\[\]\n]{1,400})\]\]/;

const BLOCK_REF_RE = /^\(\(([A-Za-z0-9][A-Za-z0-9_-]{0,63})\)\)/;

const CROSSREF_REF_RE = /^@(fig|eq|tbl):([A-Za-z0-9][A-Za-z0-9_-]{0,63})/;

const TAG_RE = /^#([\p{L}\p{N}_\-/·]{1,60})(?![\p{L}\p{N}_\-/·])/u;

const EMOJI_CODE_RE = /^:([A-Za-z0-9_+-]{2,30}):/;

md.inline.ruler.before('image', 'note_embed', (state, silent) => {
    if (!state.src.startsWith('![[', state.pos))
        return false;
    const match = EMBED_RE.exec(state.src.slice(state.pos));
    // An empty target would render a box that resolves to nothing and shows nothing, so the
    // author's text stays visible instead.
    if (!match || !match[1]!.trim())
        return false;
    if (!silent) {
        const token = state.push('note_embed', 'div', 0);
        token.content = match[1]!.trim();
        renderEnv(state.env).hasEmbeds = true;
    }
    state.pos += match[0].length;
    return true;
});

md.inline.ruler.before('link', 'wikilink', (state, silent) => {
    if (!state.src.startsWith('[[', state.pos))
        return false;
    const match = WIKI_RE.exec(state.src.slice(state.pos));
    if (!match || !match[1]!.trim())
        return false;
    if (!silent) {
        const token = state.push('wikilink', 'a', 0);
        token.content = match[1]!.trim();
    }
    state.pos += match[0].length;
    return true;
});

md.inline.ruler.before('text', 'block_reference', (state, silent) => {
    if (!state.src.startsWith('((', state.pos))
        return false;
    const match = BLOCK_REF_RE.exec(state.src.slice(state.pos));
    if (!match)
        return false;
    if (!silent) {
        const token = state.push('block_reference', 'a', 0);
        token.content = match[1]!;
    }
    state.pos += match[0].length;
    return true;
});

md.inline.ruler.before('text', 'crossref_ref', (state, silent) => {
    if (state.src[state.pos] !== '@')
        return false;
    const previous = state.pos > 0 ? state.src[state.pos - 1]! : ' ';
    if (/[\w@/.-]/.test(previous))
        return false;
    const match = CROSSREF_REF_RE.exec(state.src.slice(state.pos));
    if (!match || !readCrossrefName(match[2]!))
        return false;
    if (!silent) {
        const token = state.push('crossref_ref', 'a', 0);
        token.markup = `@${match[1]!}:`;
        token.meta = { kind: match[1] as CrossrefKind, name: match[2]! } satisfies CrossrefRefToken;
    }
    state.pos += match[0].length;
    return true;
});

md.inline.ruler.before('text', 'inline_tag', (state, silent) => {
    if (state.src[state.pos] !== '#')
        return false;
    const previous = state.pos > 0 ? state.src[state.pos - 1]! : ' ';
    if (!/[\s(\uff08[\u3010>\u300c\u300e\uff0c,\u3001;\uff1b]/.test(previous) && state.pos !== 0)
        return false;
    const match = TAG_RE.exec(state.src.slice(state.pos));
    if (!match)
        return false;
    if (!silent) {
        const token = state.push('inline_tag', 'span', 0);
        token.content = match[1]!;
    }
    state.pos += match[0].length;
    return true;
});

md.inline.ruler.before('text', 'emoji_shortcode', (state, silent) => {
    if (state.src[state.pos] !== ':')
        return false;
    if (!renderEnv(state.env).emojiShortcodes)
        return false;
    const source = state.src;
    // A code is a word, so it starts where a word does: after a space, a bracket, or another code.
    // That is what keeps `12:30:00` and `1:100:1` a clock and a ratio, and a colon inside a `:::`
    // run belongs to the container syntax rather than to anybody's name.
    if (source[state.pos - 1] === ':' && source[state.pos - 2] === ':')
        return false;
    if (/[\p{L}\p{N}_]/u.test(source[state.pos - 1] ?? ''))
        return false;
    const match = EMOJI_CODE_RE.exec(source.slice(state.pos));
    if (!match)
        return false;
    const glyph = emojiCharForCode(match[1]!);
    if (!glyph) {
        // The set is a lazy chunk, so a document that speaks in codes is the request for it. The
        // answer this parse gives is the literal text; the version signal re-renders once it lands.
        if (!emojiUnicodeIsLoaded())
            requestEmojiUnicode();
        return false;
    }
    if (!silent) {
        const token = state.push('text', '', 0);
        token.content = glyph;
    }
    state.pos += match[0].length;
    return true;
});

md.renderer.rules.note_embed = (tokens, index) => {
    const source = tokens[index]!.content.trim();
    // The whole target goes into the attribute, alias included: an attachment embed reads its
    // `|600x400` size back out of it, and stripping it here would lose the size and turn the
    // label into a bare number.
    const parsed = parseWikiTarget(source);
    const label = parsed.alias && parseEmbedSize(parsed.alias) ? parsed.noteTitle || parsed.raw : parsed.alias || parsed.raw;
    return `<div class="note-embed loading" data-embed-target="${escapeAttr(encodeDataValue(source))}"><span class="note-embed-head">${escapeHtml(label)}</span><div class="note-embed-body" aria-busy="true">${escapeHtml(t("common.loading"))}</div></div>`;
};

md.renderer.rules.wikilink = (tokens, index) => {
    const parsed = parseWikiTarget(tokens[index]!.content);
    // `sub:` is syntax, not part of the reader's name for the plan, so it is dropped from the label the
    // same way a bare note id is — the target attribute keeps the prefix, the click needs it.
    const label = parsed.alias || (isSubscriptionMention(parsed.raw) ? subscriptionMentionName(parsed.raw) : parsed.raw);
    return `<a class="wikilink" data-wikilink="${escapeAttr(encodeDataValue(parsed.raw))}" href="#">${escapeHtml(label)}</a>`;
};

md.renderer.rules.block_reference = (tokens, index) => {
    const id = tokens[index]!.content;
    return `<a class="block-reference" data-block-ref="${escapeAttr(id)}" href="#%5E${escapeAttr(id)}">((${escapeHtml(id)}))</a>`;
};

md.renderer.rules.inline_tag = (tokens, index) => `<span class="inline-tag" data-tag="${escapeAttr(encodeDataValue(tokens[index]!.content))}" role="link" tabindex="0" draggable="true">#${escapeHtml(tokens[index]!.content)}</span>`;
}
