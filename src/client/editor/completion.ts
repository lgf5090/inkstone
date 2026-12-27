import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete';
import type { EditorView } from '@codemirror/view';
import { normalizeLinkKey } from '@shared/markdown-utils';
import { formatNoteLink, type NoteLinkNote } from '@shared/note-link-format';
import { truncateText } from '@shared/text-utils';
import { fuzzyMatch } from '../lib/fuzzy';
import { LAYOUT_CONTAINER_WORDS } from '../lib/markdown/panel-options';
import { emojiUnicodeIsLoaded, emojiWithTone, loadEmojiUnicode, requestEmojiUnicode, searchEmojiUnicode } from '../lib/emoji-unicode';
import { pushRecentEmoji } from '../lib/emoji-prefs';
import { useSession } from '../store/session';
import { t } from "../lib/i18n";
export interface CompletionSources {
    notes: () => {
        id: string;
        title: string;
        excerpt: string;
        path?: string | null;
    }[];
    tags: () => {
        name: string;
        count: number;
    }[];
    current?: () => NoteLinkNote | null;
}

/**
 * Replaces the whole `[[query]]` span (including an auto-closed pair when present) with the text
 * the reader's link-format preference asks for.
 */
function applyNoteLink(view: EditorView, from: number, to: number, insert: string, consumeClosing: boolean): void {
    const end = consumeClosing && view.state.sliceDoc(to, to + 2) === ']]' ? to + 2 : to;
    view.dispatch({
        changes: { from, to: end, insert },
        selection: { anchor: from + insert.length },
        scrollIntoView: true,
    });
}

export function wikiLinkSource(getSources: () => CompletionSources) {
    return (context: CompletionContext): CompletionResult | null => {
        const before = context.matchBefore(/\[\[([^[\]\n]*)$/);
        if (!before)
            return null;
        if (before.from === before.to && !context.explicit)
            return null;
        const query = before.text.slice(2);
        const options: Completion[] = [];
        const seenTitles = new Set<string>();
        const prefs = useSession.getState().settings.editor;
        const current = getSources().current?.() ?? null;
        const linkFor = (note: NoteLinkNote) => formatNoteLink(
            note,
            current,
            { pathFormat: prefs.noteLinkPathFormat, shape: prefs.noteLinkShape },
        );
        for (const note of getSources().notes()) {
            if (!note.title)
                continue;
            const titleKey = normalizeLinkKey(note.title);
            if (seenTitles.has(titleKey))
                continue;
            seenTitles.add(titleKey);
            const match = query ? fuzzyMatch(note.title, query) : { score: 0, ranges: [] };
            if (!match)
                continue;
            const linkText = linkFor({ title: note.title, path: note.path ?? null });
            options.push({
                label: note.title,
                detail: note.excerpt ? truncateText(note.excerpt, 34) : undefined,
                boost: match.score / 10,
                apply: (view, _completion, from, to) => applyNoteLink(view, from, to, linkText, true),
            });
        }
        if (query.trim() && !options.some((o) => o.label === query.trim())) {
            const title = query.trim();
            const linkText = linkFor({ title, path: null });
            options.push({
                label: title,
                detail: t("editor.create_new_note"),
                boost: -20,
                apply: (view, _completion, from, to) => applyNoteLink(view, from, to, linkText, true),
            });
        }
        return {
            from: before.from,
            options: options.slice(0, 24),
            filter: false,
            validFor: /^\[\[[^[\]\n]*$/,
        };
    };
}
export function tagSource(getSources: () => CompletionSources) {
    return (context: CompletionContext): CompletionResult | null => {
        const before = context.matchBefore(/(?:^|[\s(\uff08[\u3010>\u300c\u300e\uff0c,\u3001;\uff1b])#([\p{L}\p{N}_\-/·]{0,60})$/u);
        if (!before)
            return null;
        const hashIndex = before.text.lastIndexOf('#');
        const from = before.from + hashIndex + 1;
        const query = before.text.slice(hashIndex + 1);
        const line = context.state.doc.lineAt(context.pos);
        if (from - 1 === line.from && /^#{1,6}\s/.test(line.text))
            return null;
        const options: Completion[] = [];
        for (const tag of getSources().tags()) {
            const match = query ? fuzzyMatch(tag.name, query) : { score: tag.count, ranges: [] };
            if (!match)
                continue;
            options.push({
                label: tag.name,
                detail: t("common.value0_notes", { value0: tag.count }),
                boost: match.score / 10 + Math.min(tag.count, 20) / 10,
                type: 'keyword',
            });
        }
        if (!options.length)
            return null;
        return { from, options: options.slice(0, 20), filter: false, validFor: /^[\p{L}\p{N}_\-/·]{0,60}$/u };
    };
}
const LANGUAGES = [
    'javascript', 'typescript', 'tsx', 'jsx', 'python', 'go', 'rust', 'java', 'kotlin', 'swift',
    'c', 'cpp', 'csharp', 'php', 'ruby', 'sql', 'bash', 'shell', 'powershell', 'json', 'yaml',
    'toml', 'xml', 'html', 'css', 'scss', 'markdown', 'diff', 'dockerfile', 'nginx', 'mermaid',
];
const CONTAINER_DIRECTIVES = ['details', 'tabs', 'tab-item', 'timeline', '{tab-set}', '{tab-item}', ...LAYOUT_CONTAINER_WORDS];
const CONTAINER_LINE_RE = /^(:{3,})[ \t]*([a-zA-Z{}_-]*)$/;

export function containerDirectiveSource(context: CompletionContext): CompletionResult | null {
    const before = context.matchBefore(CONTAINER_LINE_RE);
    if (!before)
        return null;
    const marker = /^(:{3,})/.exec(before.text)![1]!;
    return {
        from: before.from + marker.length,
        options: CONTAINER_DIRECTIVES.map((directive) => ({
            label: directive,
            type: 'keyword',
            apply: `${directive} `,
        })),
        validFor: /^[a-zA-Z{}_-]*$/,
    };
}

export function codeFenceSource(context: CompletionContext): CompletionResult | null {
    const before = context.matchBefore(/^```([a-zA-Z0-9+#-]*)$/);
    if (!before)
        return null;
    return {
        from: before.from + 3,
        options: LANGUAGES.map((lang) => ({ label: lang, type: 'type' })),
        validFor: /^[a-zA-Z0-9+#-]*$/,
    };
}

const EMOJI_TRIGGER_RE = /:[A-Za-z0-9+-][A-Za-z0-9_+-]{1,29}$/;
const EMOJI_COMPLETION_LIMIT = 12;

interface SlashCommand {
  label: string
  detail?: string
  detailKey?: Parameters<typeof t>[0]
  insert: string
  cursor?: number
}

const SLASH_COMMANDS: SlashCommand[] = [
  ...Array.from({ length: 6 }, (_, index) => ({
    label: `/heading${index + 1}`,
    detail: `${'#'.repeat(index + 1)}`,
    insert: `${'#'.repeat(index + 1)} `,
    cursor: index + 2,
  })),
  { label: '/bold', detailKey: 'common.bold', insert: '**text**', cursor: 2 },
  { label: '/italic', detailKey: 'common.italic', insert: '*text*', cursor: 1 },
  { label: '/strike', detailKey: 'common.strikethrough', insert: '~~text~~', cursor: 2 },
  { label: '/inline-code', detailKey: 'common.inline_code', insert: '`code`', cursor: 1 },
  { label: '/quote', detailKey: 'common.quote', insert: '> ', cursor: 2 },
  { label: '/bullet', detailKey: 'common.unordered_list', insert: '- ', cursor: 2 },
  { label: '/ordered', detailKey: 'common.ordered_list', insert: '1. ', cursor: 3 },
  { label: '/task', detailKey: 'common.task_list', insert: '- [ ] ', cursor: 6 },
  { label: '/code-block', detailKey: 'command.code_block_language_autocomplete', insert: '```\n\n```', cursor: 4 },
  { label: '/link', detailKey: 'command.edit_or_insert_link', insert: '[label](https://)', cursor: 1 },
  { label: '/image', insert: '![alt](https://)', cursor: 2 },
  { label: '/table', insert: '| Column | Column |\n| --- | --- |\n| Value | Value |', cursor: 2 },
  { label: '/divider', insert: '---', cursor: 3 },
]

export function slashCommandSource(context: CompletionContext): CompletionResult | null {
  const line = context.state.doc.lineAt(context.pos)
  const before = context.matchBefore(/\/([a-z0-9-]*)$/)
  if (!before || before.from !== line.from) return null
  const query = before.text.slice(1)
  const options = SLASH_COMMANDS
    .map((command) => ({ command, match: query ? fuzzyMatch(command.label.slice(1), query) : { score: 0, ranges: [] } }))
    .filter((entry) => entry.match)
    .sort((left, right) => (right.match?.score ?? 0) - (left.match?.score ?? 0))
    .map(({ command }): Completion => ({
      label: command.label,
      detail: command.detailKey ? t(command.detailKey) : command.detail,
      type: 'keyword',
      boost: 1,
      apply: (view: EditorView, _completion, from: number, to: number) => {
        view.dispatch({
          changes: { from, to, insert: command.insert },
          selection: { anchor: from + (command.cursor ?? command.insert.length) },
          scrollIntoView: true,
          userEvent: 'input.complete',
        })
      },
    }))
  if (!options.length) return null
  return { from: before.from, options, filter: false, validFor: /^[a-z0-9-]*$/ }
}

/**
 * `:smi` → the emoji it names. The colon has to be the start of a word, so `https:` and `data:`
 * and the `:::` a container opens with stay out of the way, and the set is a lazy chunk, so the
 * first keystroke that wants it gets the list a moment later rather than nothing.
 */
export function emojiSource(context: CompletionContext): CompletionResult | Promise<CompletionResult | null> | null {
    const before = context.matchBefore(EMOJI_TRIGGER_RE);
    if (!before)
        return null;
    const previous = before.from > 0 ? context.state.sliceDoc(before.from - 1, before.from) : '';
    if (/[\w:]/.test(previous))
        return null;
    const query = before.text.slice(1);
    const build = (): CompletionResult | null => {
        const hits = searchEmojiUnicode(query, EMOJI_COMPLETION_LIMIT);
        if (!hits.length)
            return null;
        const { emojiInsertFormat, emojiSkinTone } = useSession.getState().settings.editor;
        return {
            from: before.from,
            options: hits.map((hit) => ({
                label: emojiWithTone(hit.entry, emojiSkinTone),
                detail: `:${hit.entry.code}:`,
                info: hit.entry.name,
                boost: hit.score / 10,
                apply: (view: EditorView, _completion, from: number, to: number) => {
                    const glyph = emojiWithTone(hit.entry, emojiSkinTone);
                    pushRecentEmoji(glyph);
                    const text = emojiInsertFormat === 'shortcode' ? `:${hit.entry.code}:` : glyph;
                    view.dispatch({
                        changes: { from, to, insert: text },
                        selection: { anchor: from + text.length },
                        scrollIntoView: true,
                        userEvent: 'input.complete',
                    });
                },
            })),
            filter: false,
            validFor: /^:[A-Za-z0-9_+-]*$/,
        };
    };
    if (emojiUnicodeIsLoaded())
        return build();
    requestEmojiUnicode();
    return loadEmojiUnicode().then(() => (context.aborted ? null : build()));
}
