import MarkdownIt from 'markdown-it'

/** Shared MarkdownIt instance configured by renderer-config. */
export const md = new MarkdownIt({
    html: true,
    linkify: true,
    breaks: false,
    typographer: false,
    langPrefix: 'language-',
});
