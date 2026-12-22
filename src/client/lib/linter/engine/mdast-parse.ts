/** Markdown AST parsing, node positions, and footnote handling helpers. */
import { t } from '../../i18n'
import { ProtectedRanges } from './protected-ranges'
import { replaceTextRanges, textReplacement } from './strings'
import { genericLinkRegex } from './regex'
import { gfmFootnote } from 'micromark-extension-gfm-footnote'
import { frontmatter } from 'micromark-extension-frontmatter'
import { frontmatterFromMarkdown } from 'mdast-util-frontmatter'
import { combineExtensions } from 'micromark-util-combine-extensions'
import { math } from 'micromark-extension-math'
import { mathFromMarkdown } from 'mdast-util-math'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFootnoteFromMarkdown } from 'mdast-util-gfm-footnote'
import { gfmAutolinkLiteral } from 'micromark-extension-gfm-autolink-literal'
import { gfmAutolinkLiteralFromMarkdown } from 'mdast-util-gfm-autolink-literal'
import { LRU, MDAstTypes, nodeStringFields, visit } from './mdast-types'
import type { Node, ParsedText, Point, Position, PositionPlusEmptyIndicator, PositionPlusText, Root } from './mdast-types'
export function parseText(text: string): ParsedText {
  // Keyed on the document itself rather than a hash of it. Hashing read all 866KB of a large
  // document every time it was looked up, and the engine already keeps a string's hash on the
  // string once it has been used as a key. It also removes the exact comparison a hash needed to
  // guard against a collision handing back another document's tree.
  const cached = LRU.get(text);
  if (cached) {
    return cached;
  }

  const ast = fromMarkdown(text, {
    extensions: [combineExtensions([gfmFootnote(), gfmAutolinkLiteral(), frontmatter(['yaml'])]), math()],
    mdastExtensions: [[
      gfmFootnoteFromMarkdown(),
      gfmAutolinkLiteralFromMarkdown(),
      frontmatterFromMarkdown(['yaml']),
    ],
    mathFromMarkdown(),
    ],
  }) as unknown as Root;

  const parsedText = { text, ast, positionsByType: new Map<string, Position[]>(), treeBytes: 0 };
  // Oversized entries are not stored; the caller still gets this parse, and the next
  // lookup simply parses again. No AST or Position objects are changed by eviction.
  LRU.set(text, parsedText);

  return parsedText;
}

export function parseTextToAST(text: string): Root {
  return parseText(text).ast;
}

/**
 * Gets the positions of the given element type in the given text.
 * @param {string} type - The element type to get positions for
 * @param {string} text - The markdown text
 * @return {Position[]} The positions of the given element type in the given text
 */
export function getPositions(type: MDAstTypes, text: string): Position[] {
  const parsedText = parseText(text);
  collectEveryTypesPositions(parsedText);

  let positions = parsedText.positionsByType.get(type);
  if (positions === undefined) {
    // a type left out of the walk above, which is only worth doing for one nothing asks for
    const collected: Position[] = [];
    visit(parsedText.ast, type as string, (node) => {
      if (node.position) {
        collected.push(node.position);
      }
    });
    positions = collected;

    positions.sort((a, b) => b.start.offset - a.start.offset);
    parsedText.positionsByType.set(type, positions);
  }

  // callers are free to mutate the returned array, so the cached one is never handed out directly
  return positions.slice();
}

export function getDefinitionUrlPositions(text: string): Position[] {
  const parsedText = parseText(text);
  collectEveryTypesPositions(parsedText);

  const type = 'definition';

  let positions = parsedText.positionsByType.get(type);
  if (positions === undefined) {
    // a type left out of the walk above, which is only worth doing for one nothing asks for
    const collected: Position[] = [];
    positions = collected;
    visit(parsedText.ast, type as string, (node) => {
      if (node.position && node.url && !(node.url as string).match(genericLinkRegex)) {
        // build the new url index here
        const url = node.url as string;
        const startIndex = text.substring(node.position.start.offset, node.position.end.offset).indexOf(url);
        // the line and column may not be exactly right if definitions can be multiline, but I am not really worried about that, since all that needs to be right for my purposes here are the offests
        const startPoint = {
          line: node.position.start.line,
          column: node.position.start.column + startIndex,
          offset: node.position.start.offset + startIndex,
        };
        collected.push({
          start: startPoint,
          end: {
            line: startPoint.line,
            column: startPoint.column + url.length,
            offset: startPoint.offset + url.length,
          }
        });
      }
    });

    positions.sort((a, b) => b.start.offset - a.start.offset);
    parsedText.positionsByType.set(type, positions);
  }

  // callers are free to mutate the returned array, so the cached one is never handed out directly
  return positions.slice();
}

/**
 * Walks the tree once, collecting the positions of every element type the rules can ask for.
 *
 * Walking it for one type at a time was the single largest cost of linting a large document: the
 * ignore types a rule declares were collected together, but the types the helpers ask for
 * directly, paragraphs, list items and footnote definitions among them, were not, so each of those
 * walked the whole tree again. A walk costs about the same regardless of what is collected during it, so
 * everything is collected on the first one and every later request is a lookup.
 * @param {ParsedText} parsedText The parsed document to collect the positions of
 */
export function collectEveryTypesPositions(parsedText: ParsedText): void {
  if (parsedText.treeBytes !== 0) {
    return;
  }

  // Text is left out deliberately. Nothing asks getPositions for it, and a document has a text node
  // for every run of words in it, so collecting and sorting them costs more than the walk it saves.
  const everyType = Object.values(MDAstTypes).filter((type) => type !== MDAstTypes.Text);
  const positionsByType = new Map<string, Position[]>();
  for (const type of everyType) {
    positionsByType.set(type, []);
  }

  let treeBytes = 2 * parsedText.text.length;
  // Account for every node, including text, without collecting additional position types.
  visit(parsedText.ast, (node, index, parent) => {
    treeBytes += 384;
    for (const field of nodeStringFields) {
      const value = node[field];
      if (typeof value === 'string') {
        treeBytes += 2 * value.length;
      }
    }

    // there seems to be a bug in the fromMarkdown logic somewhere where it is making some links and paragraphs lack position info, so we will try to reconstruct that info for links because otherwise we fail to handle links properly
    node.position = node.position ?? reconstructNodePosition(node, parent, index, parsedText.text)

    if (node.position) {
      positionsByType.get(node.type)?.push(node.position);
    }
  });

  for (const [type, positions] of positionsByType) {
    // descending by start, which is the order every caller of getPositions relies on
    positions.sort((a, b) => b.start.offset - a.start.offset);
    parsedText.positionsByType.set(type, positions);
  }

  parsedText.treeBytes = treeBytes;
  if (LRU.peek(parsedText.text) === parsedText) {
    // set() with the same object does not refresh its recorded size. Reinsert only
    // our own live entry; evicted or initially oversized parses must not be resurrected.
    // If the density-aware charge exceeds maxEntrySize, the caller still gets its positions.
    LRU.delete(parsedText.text);
    LRU.set(parsedText.text, parsedText);
  }
}

export function getNodeText(node: Node): string | undefined {
  if (node.type === 'text') {
    return node.value as string;
  }

  if (node.type === 'link') {
    return (node.children as Node[])
      .map(getNodeText)
      .filter((value): value is string => value !== undefined)
      .join('');
  }

  return undefined;
}

export function reconstructNodePosition(node: Node, parent: Node | undefined, index: number | undefined, text: string): Position | undefined {
  if (!parent?.position || !parent.children || index === undefined) {
    return undefined;
  }

  const nodeText = getNodeText(node);

  if (!nodeText) {
    return undefined;
  }

  // Everything between the parent's boundaries is the search space.
  const parentStart = parent.position.start.offset;
  const parentEnd = parent.position.end.offset;
  const source = text.slice(parentStart, parentEnd);

  // Find the source corresponding to this node by accounting for all
  // preceding siblings, whether or not they have positions.
  let cursor = 0;

  for (let i = 0; i < index; i++) {
    const siblingText = getNodeText(parent.children[i]);

    if (!siblingText) {
      continue;
    }

    const siblingOffset = source.indexOf(siblingText, cursor);

    if (siblingOffset === -1) {
      return undefined;
    }

    cursor = siblingOffset + siblingText.length;
  }

  const nodeOffset = source.indexOf(nodeText, cursor);

  if (nodeOffset === -1) {
    return undefined;
  }

  const startOffset = parentStart + nodeOffset;
  const endOffset = startOffset + nodeText.length;

  return {
    start: offsetToPoint(text, startOffset),
    end: offsetToPoint(text, endOffset),
  };
}

export function offsetToPoint(text: string, offset: number): Point {
  let line = 1;
  let column = 1;

  for (let i = 0; i < offset; i++) {
    if (text[i] === '\n') {
      line++;
      column = 1;
    } else {
      column++;
    }
  }

  return { line, column, offset };
}

/**
 * Gets the positions of the list item text in the given text.
 * @param {string} text - The markdown text
 * @param {boolean} includeEmptyNodes - Whether or not empty list items should be
 * returned to be handled by the calling function
 * @return {PositionPlusEmptyIndicator[]} The positions of the list item text in the given text
 * with a status as to whether or not they are empty
 */
export function getListItemTextPositions(text: string, includeEmptyNodes: boolean = false): PositionPlusEmptyIndicator[] {
  const ast = parseTextToAST(text);
  const positions: PositionPlusEmptyIndicator[] = [];
  visit(ast, MDAstTypes.ListItem as string, (node) => {
    if (!node.position) {
      return;
    }

    // @ts-ignore the fact that not all nodes have a children property since I am skipping any that do not
    if (!node.children || (node.children as Node[]).length === 0) {
      if (includeEmptyNodes) {
        positions.push({
          position: node.position,
          isEmpty: true,
        });
      }

      return;
    }

    // @ts-ignore the fact that not all nodes have a children property since I have already exited the function if that is the case
    for (const childNode of (node.children as Node[])) {
      if (childNode.type === (MDAstTypes.Paragraph as string) && childNode.position) {
        positions.push({
          position: childNode.position,
          isEmpty: false,
        });
      }
    }
  });

  // Sort positions by start position in reverse order
  positions.sort((a, b) => b.position.start.offset - a.position.start.offset);
  return positions;
}

export function getHeaderTextPositions(text: string): PositionPlusText[] {
  const ast = parseTextToAST(text);
  const positions: PositionPlusText[] = [];
  visit(ast, MDAstTypes.Heading as string, (node) => {
    // @ts-ignore the fact that not all nodes have a children property since I am skipping any that do not
    if (!node.children || (node.children as Node[]).length === 0) {
      return;
    }

    // @ts-ignore the fact that not all nodes have a children property since I have already exited the function if that is the case
    for (const childNode of (node.children as Node[])) {
      if (childNode.type === (MDAstTypes.Text as string) && childNode.position) {
        positions.push({
          position: childNode.position,
          text: childNode.value ?? '',
        });
      }
    }
  });

  // Sort positions by start position in reverse order
  positions.sort((a, b) => b.position.start.offset - a.position.start.offset);
  return positions;
}

// mdast helper methods

/**
 * Moves footnote declarations to the end of the document.
 * @param {string} text The text to move footnotes in
 * @param {boolean} includeBlankLinesBetweenFootnotes Whether to have a blank line between footnotes
 * @param {ProtectedRanges} protectedRanges The regions hidden from definition and reference discovery
 * @return {string} The text with footnote declarations moved to the end
 */
export function moveFootnotesToEnd(text: string, includeBlankLinesBetweenFootnotes: boolean, protectedRanges: ProtectedRanges): string {
  // A definition may contain protected content; only its marker must be visible to discover it.
  const positions: Position[] = getPositions(MDAstTypes.Footnote, text).filter((position) => {
    return !protectedRanges.isProtected(position.start.offset, text.indexOf(']', position.start.offset) + 2);
  });
  let footnotes: string[] = [];

  type footnoteKeyInfo = {
    key: string,
    referencePositions: number[], // last instance to first instance in file
    footnotesReferencingKey: string[], // last instance to first instance in file
  };

  const footnoteKeyToFootnoteKeyInfo = new Map<string, footnoteKeyInfo>();
  const mapOfFootnoteToFootnoteReferenceIndex = new Map<string, number>();

  const getAllReferencePositionsForFootnote = function (text: string, footnote: string, startOfFootnoteReferenceSearch: number): void {
    const footnoteReference = footnote.match(/\[\^.*?\]/)?.[0];
    if (!footnoteReference) {
      return;
    }

    const knownKeyInfo = footnoteKeyToFootnoteKeyInfo.get(footnoteReference);
    if (knownKeyInfo) {
      knownKeyInfo.footnotesReferencingKey.push(footnote);

      footnoteKeyToFootnoteKeyInfo.set(footnoteReference, knownKeyInfo);

      return;
    }

    let footnoteReferenceLocation: number;
    const footnoteReferenceLocations: number[] = [];
    do {
      if (startOfFootnoteReferenceSearch < 0) {
        break;
      }
      footnoteReferenceLocation = text.lastIndexOf(footnoteReference, startOfFootnoteReferenceSearch);
      if (footnoteReferenceLocation === -1) {
        continue;
      }

      if (!protectedRanges.isProtected(footnoteReferenceLocation, footnoteReferenceLocation + footnoteReference.length)) {
        footnoteReferenceLocations.push(footnoteReferenceLocation);
      }

      startOfFootnoteReferenceSearch = footnoteReferenceLocation - 1;
    } while (footnoteReferenceLocation > 0);

    const keyInfo: footnoteKeyInfo = {
      key: footnoteReference,
      referencePositions: footnoteReferenceLocations,
      footnotesReferencingKey: [footnote],
    };

    footnoteKeyToFootnoteKeyInfo.set(footnoteReference, keyInfo);
  };

  // Finish discovery before removing anything: protected ranges describe the original document.
  for (const position of positions) {
    const footnote = text.substring(position.start.offset, position.end.offset);
    footnotes.push(footnote);
    getAllReferencePositionsForFootnote(text, footnote, position.start.offset - 1);
  }

  for (const position of positions) {
    // Remove the newline after the footnote if it exists
    if (position.end.offset < text.length && text[position.end.offset] === '\n') {
      text = text.substring(0, position.end.offset) + text.substring(position.end.offset + 1);
    }
    // Remove the newline after the footnote if it exists
    if (position.end.offset < text.length && text[position.end.offset] === '\n') {
      text = text.substring(0, position.end.offset) + text.substring(position.end.offset + 1);
    }
    text = text.substring(0, position.start.offset) + text.substring(position.end.offset);
  }

  for (const footnoteData of footnoteKeyToFootnoteKeyInfo) {
    const keyInfo = footnoteData[1];
    // we need to offset the index to pull from for the footnote based on the difference in the amount of keys present, but make sure it is >= 0
    let offset = keyInfo.referencePositions.length - keyInfo.footnotesReferencingKey.length;
    offset = offset >= 0 ? offset : 0; // this allows us to properly hit not found error messages
    let index = 0;
    for (const footnote of keyInfo.footnotesReferencingKey) {
      if (index + offset >= keyInfo.referencePositions.length) {
        throw new Error(t('linter.logs.missing_footnote_error_message').replace('{FOOTNOTE}', footnote));
      }

      mapOfFootnoteToFootnoteReferenceIndex.set(footnote, keyInfo.referencePositions[offset + index++]);
    }
  }

  // Sort the footnotes into the order of their references in the text
  footnotes = footnotes.sort((f1: string, f2: string) => {
    return (mapOfFootnoteToFootnoteReferenceIndex.get(f1) ?? 0) - (mapOfFootnoteToFootnoteReferenceIndex.get(f2) ?? 0);
  });

  // Add the footnotes to the end of the document
  if (footnotes.length > 0) {
    text = text.trimEnd();
  }
  let whitespaceBetweenFootnotes = '\n';
  if (includeBlankLinesBetweenFootnotes) {
    whitespaceBetweenFootnotes = '\n\n';
  } else if (footnotes.length > 0) {
    text += '\n';
  }

  for (const footnote of footnotes) {
    text += whitespaceBetweenFootnotes + footnote;
  }

  return text;
}

/**
 * Re-indexes the footnotes in the document making sure that they increase in number from 1 on up.
 * @param {string} text - The text to re-index the footnotes in.
 * @param {ProtectedRanges} protectedRanges The regions hidden from definition and reference discovery
 * @return {string} The text with footnotes re-indexed.
 */
export function reIndexFootnotes(text: string, protectedRanges: ProtectedRanges): string {
  const positions: Position[] = getPositions(MDAstTypes.Footnote, text).filter((position) => {
    return !protectedRanges.isProtected(position.start.offset, text.indexOf(']', position.start.offset) + 2);
  });
  const footnotes: string[] = [];

  type keyInfo = {
    key: string,
    position: number,
  }

  const footnoteToFootnoteKey = new Map<string, string>();
  const oldKeyToNewKey = new Map<string, string>();
  const footnoteReferenceLocationInfo: keyInfo[] = [];
  const footnoteKeys = new Set<string>();

  const getAllFootnoteReferences = function (text: string, footnote: string, startOfFootnoteReferenceSearch: number): void {
    const footnoteReference = footnote.match(/\[\^.*?\]/)?.[0];
    if (!footnoteReference) {
      return;
    }

    footnoteToFootnoteKey.set(footnote, footnoteReference);

    const footnoteKeyAlreadyUsed = footnoteKeys.has(footnoteReference);
    if (footnoteKeyAlreadyUsed && footnotes.includes(footnote)) {
      return;
    } else if (footnoteKeyAlreadyUsed) {
      throw new Error(t('linter.logs.too_many_footnotes_error_message').replace('{FOOTNOTE_KEY}', footnoteReference));
    }

    let footnoteReferenceLocation: number;
    do {
      footnoteReferenceLocation = text.lastIndexOf(footnoteReference, startOfFootnoteReferenceSearch);
      if (footnoteReferenceLocation === -1) {
        continue;
      }

      if (!protectedRanges.isProtected(footnoteReferenceLocation, footnoteReferenceLocation + footnoteReference.length) &&
        (footnoteReferenceLocation + footnote.length > text.length || text.substring(footnoteReferenceLocation, footnoteReferenceLocation + footnote.length) !== footnote)) {
        footnoteReferenceLocationInfo.push({ key: footnoteReference, position: footnoteReferenceLocation });
      }

      startOfFootnoteReferenceSearch = footnoteReferenceLocation - 1;
    } while (footnoteReferenceLocation > 0);

    footnoteKeys.add(footnoteReference);
  };

  for (const position of positions) {
    const footnote = text.substring(position.start.offset, position.end.offset);
    footnotes.unshift(footnote);

    getAllFootnoteReferences(text, footnote, position.start.offset);
  }

  let footnoteIndex = 1;
  const footnotesAdded = new Set<string>();
  for (const footnote of footnotes) {
    if (footnotesAdded.has(footnote)) {
      continue;
    }

    footnotesAdded.add(footnote);
    const footnoteKey = footnoteToFootnoteKey.get(footnote);
    if (!footnoteKey) {
      continue;
    }

    const newFootnoteKey = `[^${footnoteIndex++}]`;
    oldKeyToNewKey.set(footnoteKey, newFootnoteKey);
  }

  footnoteReferenceLocationInfo.sort((pos1: keyInfo, pos2: keyInfo) => {
    return pos2.position - pos1.position;
  });

  // Keep all edits in original coordinates, including definition keys and duplicate removals.
  const replacements: textReplacement[] = [];
  const deletions: textReplacement[] = [];
  for (const footnoteReference of footnoteReferenceLocationInfo) {
    const newFootnoteKey = oldKeyToNewKey.get(footnoteReference.key);
    if (!newFootnoteKey) {
      continue;
    }

    replacements.push({ startIndex: footnoteReference.position, endIndex: footnoteReference.position + footnoteReference.key.length, value: newFootnoteKey });
  }

  footnotesAdded.clear();
  for (const position of positions.toReversed()) {
    const footnote = text.substring(position.start.offset, position.end.offset);
    if (footnotesAdded.has(footnote)) {
      let start = position.start.offset;
      if (text[start - 1] === '\n' && text[position.end.offset] === '\n') {
        start--;
      }
      deletions.push({ startIndex: start, endIndex: position.end.offset, value: '' });
      continue;
    }

    footnotesAdded.add(footnote);
    const footnoteKey = footnoteToFootnoteKey.get(footnote);
    const newFootnoteKey = footnoteKey === undefined ? undefined : oldKeyToNewKey.get(footnoteKey);
    if (!footnoteKey || !newFootnoteKey) {
      continue;
    }

    // A differently worded definition with the same key may already be in the reference edits.
    if (!replacements.some((replacement) => replacement.startIndex === position.start.offset)) {
      replacements.push({ startIndex: position.start.offset, endIndex: position.start.offset + footnoteKey.length, value: newFootnoteKey });
    }
  }

  // Duplicate definitions can contain references scheduled for renumbering. Deleting the whole
  // definition takes precedence: union deletions and discard the edits inside them before applying.
  const deletionRanges = new ProtectedRanges(deletions);
  const nonOverlappingReplacements = replacements.filter((replacement) => {
    return !deletionRanges.isProtected(replacement.startIndex, replacement.endIndex);
  });
  nonOverlappingReplacements.push(...deletionRanges.ranges.map((range) => ({ ...range, value: '' })));
  return replaceTextRanges(text, nonOverlappingReplacements.sort((a, b) => a.startIndex - b.startIndex));
}
