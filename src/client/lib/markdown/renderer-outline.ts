/** Inline rendering for outline heading labels. */
import DOMPurify from 'dompurify';
import { md } from './renderer-config';
import { emptyEnvironment, stripObsidianComments } from './renderer-environment';
const OUTLINE_LABEL_CONFIG = {
    ALLOWED_TAGS: ['strong', 'b', 'em', 'i', 's', 'del', 'code', 'kbd', 'samp', 'mark', 'sub', 'sup', 'u', 'span'],
    ALLOWED_ATTR: [] as string[],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
};

/**
 * Renders one heading's inline markdown for the outline.
 *
 * The label sits inside a `<button>`, so links, images and every attribute are dropped rather than
 * nested: DOMPurify unwrites a forbidden tag and keeps its text, which is the reading the row wants.
 */
export function renderOutlineLabel(source: string): string {
    const env = emptyEnvironment();
    return DOMPurify.sanitize(md.renderInline(stripObsidianComments(source), env), OUTLINE_LABEL_CONFIG);
}
