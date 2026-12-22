/** Markdown AST types, enums, and traversal helpers. */
import { LRUCache } from './lru'
/**
 * The shape the parser hands back, restated for this fork.
 *
 * `unist`/`mdast` type every position and every field as optional, which under `strict` turns each
 * `position.start.offset` into a guard the reading code has no use for. The offsets are only
 * missing when `fromMarkdown` drops a node's position, which is the case `reconstructNodePosition`
 * below already handles, so a node that still has no position after that is dropped from the
 * collected set instead of reaching a rule as an undefined offset.
 */
export type Point = { line: number, column: number, offset: number }

export type Position = { start: Point, end: Point }

export type Node = {
  type: string,
  position?: Position,
  children?: Node[],
  value?: string,
  lang?: string | null,
  meta?: string | null,
  url?: string,
  title?: string | null,
  alt?: string | null,
  identifier?: string,
  label?: string,
  depth?: number,
  ordered?: boolean,
  spread?: boolean,
  checked?: boolean | null,
}

export type Parent = Node & { children: Node[] }

export type Root = Parent & { type: 'root' }

export type AstVisitor = (node: Node, index: number, parent: Node | undefined) => void

/** Depth-first walk of the tree, optionally limited to one node type, as `unist-util-visit` does. */
export function visit(tree: Node, typeOrVisitor: string | AstVisitor, visitor?: AstVisitor): void {
  const wanted = typeof typeOrVisitor === 'string' ? typeOrVisitor : null
  const handle = visitor ?? (typeOrVisitor as AstVisitor)

  walk(tree, 0, undefined)

  function walk(node: Node, index: number, parent: Node | undefined): void {
    if (!wanted || node.type === wanted) {
      handle(node, index, parent)
    }

    for (const [childIndex, child] of (node.children ?? []).entries()) {
      walk(child, childIndex, node)
    }
  }
}

export type ParsedText = {
  text: string,
  ast: Root,  positionsByType: Map<string, Position[]>,
  // Zero means positions have not been collected; even an empty tree has a root node.
  treeBytes: number,
}

// Node 24 --expose-gc, five GCs per sample: 1KiB/50KiB/859,811-character fixture
// retained 20.9KB/564KB/11.03MB per parse, including the lazily collected positions.
// Releasing all 15 fixture parses freed 188.56MB (12.57MB/entry, including source
// strings). Round that ~14.6 bytes/character up to 16, with 8KiB of fixed overhead.
// Source length alone misses dense markdown: 50KiB of '*a* ' retained 11.05MB for
// 38,402 nodes (~288 bytes/node). Reserve 384 bytes/node plus UTF-16 string storage
// when that is larger. Accumulate it during the existing position-collection walk,
// not during set(): AST-only callers keep the provisional source-length estimate.
// These are conservative heap estimates, not engine-independent object sizes.
export const LRU = new LRUCache<string, ParsedText>({
  maxSize: 64 * 1024 * 1024,
  maxEntrySize: 16 * 1024 * 1024,
  sizeCalculation: (parsedText) => 8192 + Math.max(16 * parsedText.text.length, parsedText.treeBytes),
});

export const nodeStringFields = ['value', 'lang', 'meta', 'url', 'title', 'alt', 'identifier', 'label'] as const;

export type PositionPlusEmptyIndicator = {
  position: Position,
  isEmpty: boolean,
}

export type PositionPlusText = {
  position: Position,
  text: string,
}

export enum MDAstTypes {
  Link = 'link',
  Footnote = 'footnoteDefinition',
  Paragraph = 'paragraph',
  Italics = 'emphasis',
  Bold = 'strong',
  ListItem = 'listItem',
  Code = 'code',
  InlineCode = 'inlineCode',
  Image = 'image',
  List = 'list',
  Blockquote = 'blockquote',
  HorizontalRule = 'thematicBreak',
  Html = 'html',
  Heading = 'heading',
  Text = 'text',
  // math types
  Math = 'math',
  InlineMath = 'inlineMath',
}

export enum OrderListItemStyles {
  Ascending = 'ascending',
  Lazy = 'lazy',
  Preserve = 'preserve',
}

export enum OrderListItemEndOfIndicatorStyles {
  Period = '.',
  Parenthesis = ')',
}

export enum UnorderedListItemStyles {
  Plus = '+',
  Dash = '-',
  Asterisk = '*',
  Consistent = 'consistent',
}

export enum LineBreakIndicators {
  TwoSpaces = '  ',
  LineBreakHtmlNotXml = '<br>',
  LineBreakHtml = '<br/>',
  Backslash = '\\',
}
