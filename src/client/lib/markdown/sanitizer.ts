/** DOMPurify configuration, attribute allow-lists and hooks for the Markdown rendering pipeline. */
import DOMPurify from 'dompurify';

const DATA_ATTRIBUTE_PREFIXES = [
  'data-button-', 'data-chart-', 'data-code-', 'data-cols-', 'data-example-', 'data-excalidraw-', 'data-json-',
  'data-jt-', 'data-jv-', 'data-kanban-', 'data-media-', 'data-mindmap-', 'data-note-view-', 'data-outline-',
  'data-panel-', 'data-pp-', 'data-property-', 'data-tabs-', 'data-timeline-', 'data-tree-',
] as const
const DATA_ATTRIBUTE_NAMES = new Set([
  'data-accent', 'data-align', 'data-attr', 'data-background',
  'data-button-spec', 'data-col', 'data-cols', 'data-completed', 'data-cover-position', 'data-crossref', 'data-datetime',
  'data-day', 'data-font', 'data-heading-level', 'data-hl',
  'data-item-id', 'data-jm', 'data-kind', 'data-mdlink', 'data-media', 'data-note-button',
  'data-note-properties', 'data-path',
  'data-render-group', 'data-slug', 'data-status', 'data-theme',
  'data-view-type',
])
/**
 * Attributes that name a UI contract rather than content. A note may write its own HTML, so these
 * used to let a paragraph claim to be the preview scroller or to own the Escape key; nothing the
 * renderer emits carries them, so dropping them costs no feature and closes the spoof.
 */
const HOST_ONLY_DATA_ATTRIBUTES = new Set([
  'data-active', 'data-blog-publish-row', 'data-chat-anchor', 'data-dragging', 'data-drop-hint',
  'data-hover-card', 'data-owns-escape', 'data-preview-content', 'data-preview-scroller',
  'data-table-bubble',
])
const DATA_ATTRIBUTE_VALUE_MAX = 512
const NUMERIC_DATA_ATTRIBUTE = /(?:^data-(?:col|cols|heading-level|item-id)$)|(?:-(?:index|line|start|at|level|checked)$)/
function allowedDataAttribute(name: string): boolean {
  return DATA_ATTRIBUTE_NAMES.has(name) || DATA_ATTRIBUTE_PREFIXES.some((prefix) => name.startsWith(prefix))
}

export const PURIFY_CONFIG = {
    ADD_ATTR: [
        'data-line',
        'data-button-spec',
        'data-note-button',
        'data-math',
        'data-mermaid',
        'data-chart',
        'data-chart-style',
        'data-kanban',
        'data-kanban-index',
        'data-wikilink',
        'data-embed-target',
        'data-block-ref',
        'data-block-id',
        'data-tag',
        'data-lang',
        'data-copy',
        'data-task-placeholder',
        'data-task-line',
        'data-task-checked',
        'data-tabs',
        'data-tab-button',
        'data-tab-panel',
        'data-callout',
        'data-code-start',
        'data-code-title',
        'data-code-wrap',
        'data-code-collapse-at',
        'data-code-theme',
        'data-line-numbers',
        'data-highlight-lines',
        'data-example-family',
        'data-example-layout',
        'data-example-ratio',
        'data-js-example-output',
        'data-markdown-example',
        'data-markdown-example-id',
        'data-mindmap',
        'data-mindmap-mode',
        'data-mindmap-index',
        'data-mindmap-theme',
        'data-mindmap-placeholder',
        'data-excalidraw',
        'data-excalidraw-index',
        'data-excalidraw-placeholder',
        'data-dataview',
        'data-dataview-mode',
        'data-dataview-body',
        'target',
        'loading',
        'decoding',
        'referrerpolicy',
        'align',
        'colspan',
        'open',
        'hidden',
        'role',
        'aria-busy',
        'aria-label',
        'aria-selected',
        'aria-controls',
        'aria-labelledby',
        'tabindex',
        'width',
        'height',
        'lang',
        'dir',
    ],
    ADD_TAGS: ['figure', 'figcaption', 'details', 'summary'],
    FORBID_TAGS: ['style', 'script', 'iframe', 'object', 'embed', 'form', 'input', 'link', 'base'],
    FORBID_ATTR: [
        'style',
        'onerror',
        'onload',
        'onclick',
        'onchange',
        'oninput',
        'onfocus',
        'srcdoc',
        'formaction',
        'action',
    ],
    ALLOW_DATA_ATTR: false,
};

const COLOR_ONLY_STYLE = /^(?:color|background(?:-color)?):\s*#[0-9a-fA-F]{3,8}$/i;
const COLOR_STYLE_TAGS = new Set(['FONT', 'MARK', 'SPAN', 'U', 'SUP', 'SUB']);

/**
 * The document pipeline, on its own purify instance so the one exemption below cannot reach the
 * outline label or the Mermaid SVG through the shared hooks.
 *
 * A colour the toolbar wrote is the only inline style a note may carry: one declaration, one plain
 * hex, on a tag that holds text. Everything else — a `url()`, a second declaration, a `position` —
 * is still dropped, so the blanket ban on `style` in {@link PURIFY_CONFIG} keeps its teeth.
 */
const colorStylePurify = typeof window === 'undefined' ? DOMPurify : DOMPurify(window);
colorStylePurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.nodeName === 'A' && node.getAttribute('target')?.toLowerCase() === '_blank') {
        node.setAttribute('rel', 'noopener noreferrer');
    }
});
colorStylePurify.addHook('uponSanitizeAttribute', (node, data) => {
    if (data.attrName === 'data-line') {
        if (!/^\d+$/.test(data.attrValue)) data.keepAttr = false;
        return;
    }
    if (data.attrName.startsWith('data-') && allowedDataAttribute(data.attrName)) {
        if (HOST_ONLY_DATA_ATTRIBUTES.has(data.attrName)) {
            data.keepAttr = false;
            return;
        }
        const max = data.attrName === 'data-button-spec' ? 4096 : DATA_ATTRIBUTE_VALUE_MAX;
        if (data.attrValue.length > max || /[\u0000-\u001f]/.test(data.attrValue)) {
            data.keepAttr = false;
            return;
        }
        if (NUMERIC_DATA_ATTRIBUTE.test(data.attrName) && !/^\d+$/.test(data.attrValue)) {
            data.keepAttr = false;
            return;
        }
        data.forceKeepAttr = true;
    }
    if (data.attrName === 'style' && COLOR_STYLE_TAGS.has(node.nodeName) && COLOR_ONLY_STYLE.test(data.attrValue))
        data.forceKeepAttr = true;
});

export function sanitizeDocument(html: string): string {
    return colorStylePurify.sanitize(html, PURIFY_CONFIG);
}
/**
 * The boxes the renderer materializes are the one `input` a document may carry.
 *
 * They are not authored: a task placeholder is turned into a checkbox after the first sanitize pass,
 * so a rewrite that is sanitized again has to keep them or every to-do list in a redacted share and a
 * drafted reply loses its controls. Anything else shaped like an input is dropped here, which keeps
 * the blanket ban on `input` in {@link PURIFY_CONFIG} doing its job for note-authored markup.
 */
const REWRITE_PURIFY_CONFIG = {
    ...PURIFY_CONFIG,
    ADD_TAGS: [...PURIFY_CONFIG.ADD_TAGS, 'input'],
    // `input` is forbidden first and allowed only by the hook below; a tag on both lists would still
    // be dropped, because the forbid list is consulted before the allow list.
    FORBID_TAGS: PURIFY_CONFIG.FORBID_TAGS.filter((tag) => tag !== 'input'),
};
colorStylePurify.addHook('uponSanitizeElement', (node, data) => {
    if (data.tagName !== 'input')
        return;
    const element = node as Element;
    const taskBox = element.getAttribute('type') === 'checkbox'
        && element.classList.contains('task-list-item-checkbox')
        && (/^\d+$/.test(element.getAttribute('data-task-line') ?? '') || element.hasAttribute('disabled'));
    if (!taskBox)
        element.parentNode?.removeChild(element);
});
/**
 * A document that has been rewritten after rendering — a share page stamping access, a thread
 * redacting handles — is no longer the string this module sanitized. Whatever produced it is free to
 * have appended markup, so the rewrite has to come back through the same gate before it is inserted.
 */
export function sanitizeRenderedHtml(html: string): string {
    return colorStylePurify.sanitize(html, REWRITE_PURIFY_CONFIG);
}
