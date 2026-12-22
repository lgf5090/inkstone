/** Markdown format rules: emphasis, line breaks, blank lines, lists, quotes, and math blocks. */
import { t } from '../../i18n'
import { ProtectedRanges } from './protected-ranges'
import { makeSureContentHasEmptyLinesAddedBeforeAndAfter, replaceTextBetweenStartAndEndWithNewValue, textReplacement, getStartOfLineIndex, getStartOfLineWhitespaceOrBlockquoteLevel } from './strings'
import { genericLinkRegex, footnoteDefinitionIndicatorAtStartOfLine, emptyLineMathBlockquoteRegex, startsWithBlockquote, startsWithListMarkerRegex, calloutTypeRegex } from './regex'
import { countInstances } from './strings'
import { DocumentProjection } from './document-projection'
import { TextRange } from './ignore-types'
import { applyNonOverlappingReplacements, getEditsBetween } from './text-edits'
import { getPositions } from './mdast-parse'
import { LineBreakIndicators, MDAstTypes, OrderListItemEndOfIndicatorStyles, OrderListItemStyles, UnorderedListItemStyles } from './mdast-types'
import type { Position } from './mdast-types'
/**
 * Makes sure that the style of either strong or emphasis is consistent.
 * @param {string} text The text to style either the strong or emphasis in a consistent manner
 * @param {string} style The style to use for the emphasis indicator (i.e. underscore, asterisk, or consistent)
 * @param {MDAstTypes} type The type of element to make consistent and the value should be either strong or emphasis
 * @param {ProtectedRanges} protectedRanges The regions whose overlapping delimiters must be skipped
 * @return {string} The text with either strong or emphasis styles made consistent
 */
export function makeEmphasisOrBoldConsistent(text: string, style: string, type: MDAstTypes, protectedRanges: ProtectedRanges): string {
  const delimiterLength = type === MDAstTypes.Bold ? 2 : 1;
  // Only delimiters change: enclosing a protected link is allowed, being enclosed by one is not.
  // Filter before choosing the first indicator so protected delimiters cannot determine the style.
  const positions: Position[] = getPositions(type, text).filter((position) => {
    return !protectedRanges.isProtected(position.start.offset, position.start.offset + delimiterLength) &&
      !protectedRanges.isProtected(position.end.offset - delimiterLength, position.end.offset);
  });
  if (positions.length === 0) {
    return text;
  }

  let indicator: string;
  if (style === 'underscore') {
    indicator = '_';
  } else if (style === 'asterisk') {
    indicator = '*';
  } else {
    const firstPosition = positions[positions.length - 1];
    indicator = text.substring(firstPosition.start.offset, firstPosition.start.offset + 1);
  }

  // make the size two for the indicator when the type is strong
  if (type === MDAstTypes.Bold) {
    indicator += indicator;
  }

  // Nested nodes overlap, but their delimiter runs are disjoint. Leave their interiors untouched.
  const replacements: textReplacement[] = [];
  for (const position of positions) {
    replacements.push({ startIndex: position.start.offset, endIndex: position.start.offset + indicator.length, value: indicator });
    replacements.push({ startIndex: position.end.offset - indicator.length, endIndex: position.end.offset, value: indicator });
  }

  return applyNonOverlappingReplacements(text, replacements);
}

/**
   * Makes sure that blockquotes, paragraphs, and list items have two spaces at the end of them if the following line continues its content.
   * @param {string} text The text to make sure that the two spaces are added to if there are consecutive lines of content
   * @param {LineBreakIndicators} indicator The indicator to use for the lines that do not already use a blank line indicator
   * @param {ProtectedRanges} protectedRanges The regions to hide from line-ending decisions
   * @return {string} The text with two spaces at the end of lines of paragraphs, list items, and blockquotes where there were consecutive lines of content.
   */
export function addTwoSpacesAtEndOfLinesFollowedByAnotherLineOfTextContent(text: string, indicator: LineBreakIndicators, protectedRanges: ProtectedRanges): string {
  const projection = protectedRanges.projection();
  const positions = getProjectedNodeRanges(MDAstTypes.Paragraph, projection);
  if (positions.length === 0) {
    return text;
  }

  text = projection.text;
  for (const position of positions) {
    const paragraphLines = text.substring(position.startIndex, position.endIndex).split('\n');
    const lastLineIndex = paragraphLines.length - 1;
    // only update paragraph if there is more than 1 line present
    if (lastLineIndex < 1) {
      continue;
    }

    let startIndex = 0;
    // if we are dealing with a blockquote and the first line is a callout indicator, skip the callout
    if (calloutTypeRegex.test(paragraphLines[0]) && paragraphLines[1].startsWith('>')) {
      startIndex = 1;

      if (lastLineIndex < 2) {
        continue;
      }
    }

    for (let i = startIndex; i < lastLineIndex; i++) {
      const paragraphLine = paragraphLines[i];

      if (lineEndsInLineBreak(paragraphLine, indicator)) {
        continue;
      }

      paragraphLines[i] = addOrReplaceLineEnding(paragraphLine, indicator);
    }

    text = replaceTextBetweenStartAndEndWithNewValue(text, position.startIndex, position.endIndex, paragraphLines.join('\n'));
  }

  return applyProjectedChanges(projection, text);
}

export function lineEndsInLineBreak(paragraphLine: string, indicator: LineBreakIndicators): boolean {
  if (paragraphLine.endsWith('<br>') && indicator == LineBreakIndicators.LineBreakHtmlNotXml) {
    return true;
  }

  if (paragraphLine.endsWith('<br/>') && indicator == LineBreakIndicators.LineBreakHtml) {
    return true;
  }

  if (paragraphLine.endsWith('  ') && indicator == LineBreakIndicators.TwoSpaces) {
    return true;
  }

  if (!paragraphLine.endsWith('\\\\') && paragraphLine.endsWith('\\') && indicator == LineBreakIndicators.Backslash) {
    return true;
  }

  return false;
}

export function addOrReplaceLineEnding(paragraphLine: string, indicator: LineBreakIndicators): string {
  paragraphLine = paragraphLine.trimEnd();
  let numCharsToRemove = 0;
  if (paragraphLine.endsWith('<br>')) {
    numCharsToRemove = 4;
  }

  if (paragraphLine.endsWith('<br/>')) {
    numCharsToRemove = 5;
  }

  if (!paragraphLine.endsWith('\\\\') && paragraphLine.endsWith('\\')) {
    numCharsToRemove = 1;
  }

  if (numCharsToRemove) {
    paragraphLine = paragraphLine.substring(0, paragraphLine.length - numCharsToRemove);
  }

  return paragraphLine.trimEnd() + indicator;
}

/**
 * Makes sure that paragraphs have a single new line before and after them.
 * @param {string} text The text to make sure that paragraphs have only 1 new line before and after them
 * @param {ProtectedRanges} protectedRanges The regions to hide when determining paragraph boundaries
 * @return {string} The text with paragraphs with a single new line before and after them.
 */
export function makeSureThereIsOnlyOneBlankLineBeforeAndAfterParagraphs(text: string, protectedRanges: ProtectedRanges): string {
  const projection = protectedRanges.projection();
  text = projection.text;
  const hasTrailingLineBreak = text.endsWith('\n');
  // Regex-protected comments and tables change paragraph boundaries, not just their offsets.
  // Read those boundaries from the projection through the shared parse and position cache.
  const positions: Position[] = getPositions(MDAstTypes.Paragraph, text);
  if (positions.length === 0) {
    return projection.source;
  }

  const replacements: textReplacement[] = [];
  const boundaryReplacements = new Map<string, textReplacement>();
  const addBoundaryReplacement = (startIndex: number, endIndex: number, value: string): void => {
    const key = `${startIndex}:${endIndex}`;
    const existing = boundaryReplacements.get(key);
    if (existing) {
      if (existing.value != value) {
        throw new Error(t('linter.logs.paragraph_gap_conflict_error'));
      }
      return;
    }

    const replacement = { startIndex, endIndex, value };
    boundaryReplacements.set(key, replacement);
    replacements.push(replacement);
  };

  for (const position of positions) {
    // get index of previous new line character to get actual paragraph contents rather than just a snippet
    let startIndex = position.start.offset;
    if (startIndex > 0) {
      startIndex--;
    }

    while (startIndex >= 0 && text.charAt(startIndex) != '\n') {
      startIndex--;
    }
    startIndex++;

    const paragraphLines = text.substring(startIndex, position.end.offset).split('\n');

    // exclude list items, footnote definitions, and blockquotes
    const firstLine = paragraphLines[0].trimStart();
    if (firstLine.startsWith('>') || firstLine.match(startsWithListMarkerRegex) || firstLine.match(footnoteDefinitionIndicatorAtStartOfLine)) {
      continue;
    }

    let newlineIndex = startIndex;
    for (let i = 0; i < paragraphLines.length - 1; i++) {
      const paragraphLine = paragraphLines[i];
      newlineIndex += paragraphLine.length;

      // make sure that lines that end in \, <br>, <br/>, or two or more spaces are in the same paragraph
      const nextLineIsSameParagraph = paragraphLine.endsWith(LineBreakIndicators.LineBreakHtmlNotXml) || paragraphLine.endsWith(LineBreakIndicators.LineBreakHtml) || paragraphLine.endsWith(LineBreakIndicators.TwoSpaces) || (!paragraphLine.endsWith('\\\\') && paragraphLine.endsWith(LineBreakIndicators.Backslash));
      replacements.push({ startIndex: newlineIndex, endIndex: newlineIndex + 1, value: nextLineIsSameParagraph ? '\n' : '\n\n' });
      newlineIndex++;
    }

    // Adjacent paragraphs claim the same newline run. Deduplicate the gap itself,
    // rather than expanding paragraph replacements into overlapping ranges.
    const lineStartIndex = startIndex;
    while (startIndex > 0 && text.charAt(startIndex - 1) == '\n') {
      startIndex--;
    }
    addBoundaryReplacement(startIndex, lineStartIndex, startIndex == 0 ? '' : '\n\n');

    const textLength = text.length;
    let endIndex = position.end.offset;
    // Preserve the legacy expansion: consume one character (including CR), then LFs.
    if (endIndex < textLength) {
      endIndex++;
    }
    while (endIndex < textLength && text.charAt(endIndex) == '\n') {
      endIndex++;
    }

    let endNewLines = '\n\n';
    if (endIndex == textLength) {
      endNewLines = hasTrailingLineBreak ? '\n' : '';
    }
    addBoundaryReplacement(position.end.offset, endIndex, endNewLines);
  }

  return applyProjectedChanges(projection, applyNonOverlappingReplacements(text, replacements));
}

/**
 * Removes spaces before and after markdown link text
 * @param {string} text The text to make that there are no spaces around the link text of
 * @return {string} The text with spaces around link text removed
 */
export function removeSpacesInLinkText(text: string, protectedRanges: ProtectedRanges): string {
  const positions: Position[] = getPositions(MDAstTypes.Link, text);
  const replacements: textReplacement[] = [];

  for (const position of positions) {
    if (position == null) {
      continue;
    }

    // the whole link is guarded rather than just the whitespace being trimmed, because masking had
    // to leave the link itself alone for there to be a link to trim: a region it replaced is one
    // string, not a link with text inside it
    if (protectedRanges.isProtected(position.start.offset, position.end.offset)) {
      continue;
    }

    const regularLink = text.substring(position.start.offset, position.end.offset);
    // skip links that are not are not in markdown format
    if (!regularLink.match(genericLinkRegex)) {
      continue;
    }

    const endLinkTextPosition = regularLink.indexOf(']');
    const newLink = regularLink.substring(0, 1) + regularLink.substring(1, endLinkTextPosition).trim() + regularLink.substring(endLinkTextPosition);
    replacements.push({ startIndex: position.start.offset, endIndex: position.end.offset, value: newLink });
  }

  return applyNonOverlappingReplacements(text, replacements);
}

export function updateItalicsText(text: string, func: (text: string, offset: number, protectedRanges: ProtectedRanges) => textReplacement[], protectedRanges: ProtectedRanges): textReplacement[] {
  const positions: Position[] = getPositions(MDAstTypes.Italics, text);
  const replacements: textReplacement[] = [];

  for (const position of positions) {
    if (protectedRanges.isProtected(position.start.offset, position.start.offset + 1) || protectedRanges.isProtected(position.end.offset - 1, position.end.offset)) {
      continue;
    }
    replacements.push(...func(text.substring(position.start.offset + 1, position.end.offset - 1), position.start.offset + 1, protectedRanges));
  }

  return replacements;
}

export function updateBoldText(text: string, func: (text: string, offset: number, protectedRanges: ProtectedRanges) => textReplacement[], protectedRanges: ProtectedRanges): textReplacement[] {
  const positions: Position[] = getPositions(MDAstTypes.Bold, text);
  const replacements: textReplacement[] = [];

  for (const position of positions) {
    if (protectedRanges.isProtected(position.start.offset, position.start.offset + 2) || protectedRanges.isProtected(position.end.offset - 2, position.end.offset)) {
      continue;
    }
    replacements.push(...func(text.substring(position.start.offset + 2, position.end.offset - 2), position.start.offset + 2, protectedRanges));
  }

  return replacements;
}

export function getProjectedNodeRanges(type: MDAstTypes, projection: DocumentProjection): TextRange[] {
  const ranges: TextRange[] = [];
  for (const position of getPositions(type, projection.source)) {
    const startIndex = projection.sourceToProjection(position.start.offset);
    const endIndex = projection.sourceToProjection(position.end.offset);
    // A node starting inside a token is skipped whole, losing edits to its visible part if it
    // extends past the token. paragraph-blank-lines instead parses the projection itself.
    if (startIndex !== undefined && endIndex !== undefined && !projection.isToken(startIndex)) {
      ranges.push({ startIndex, endIndex });
    }
  }

  return ranges;
}

export function applyProjectedChanges(projection: DocumentProjection, projectedText: string): string {
  const replacements: textReplacement[] = [];
  for (const edit of getEditsBetween(projection.text, projectedText)) {
    const range = projection.editRangeToSource(edit);
    if (range) {
      replacements.push({ ...range, value: edit.value });
    }
  }

  return applyNonOverlappingReplacements(projection.source, replacements);
}

export function getProjectedInlineMathRangesAfterBlockChanges(projection: DocumentProjection, projectedText: string): TextRange[] {
  // The old second pass reparsed after updating block math. Use the original inline nodes and
  // shift their boundaries past the first pass's edits instead; the decision view is never parsed.
  const edits = getEditsBetween(projection.text, projectedText);
  const shiftOffset = (offset: number): number | undefined => {
    let shift = 0;
    for (const edit of edits) {
      if (edit.startIndex > offset) {
        break;
      }
      if (edit.endIndex > offset) {
        return undefined;
      }
      shift += edit.value.length - (edit.endIndex - edit.startIndex);
    }

    return offset + shift;
  };

  const ranges: TextRange[] = [];
  for (const range of getProjectedNodeRanges(MDAstTypes.InlineMath, projection)) {
    const startIndex = shiftOffset(range.startIndex);
    const endIndex = shiftOffset(range.endIndex);
    if (startIndex !== undefined && endIndex !== undefined) {
      ranges.push({ startIndex, endIndex });
    }
  }

  return ranges;
}

export function ensureEmptyLinesAroundFencedCodeBlocks(_text: string, protectedRanges: ProtectedRanges): string {
  const projection = protectedRanges.projection();
  let projectedText = projection.text;
  const positions = getProjectedNodeRanges(MDAstTypes.Code, projection);

  for (const position of positions) {
    const codeBlock = projectedText.substring(position.startIndex, position.endIndex);
    if (!codeBlock.startsWith('```') && !codeBlock.startsWith(`~~~`)) {
      continue;
    }

    projectedText = makeSureContentHasEmptyLinesAddedBeforeAndAfter(projectedText, position.startIndex, position.endIndex);
  }

  return applyProjectedChanges(projection, projectedText);
}

export function ensureEmptyLinesAroundMathBlock(_text: string, numberOfDollarSignsForMathBlock: number, protectedRanges: ProtectedRanges): string {
  const projection = protectedRanges.projection();
  let projectedText = projection.text;
  let positions = getProjectedNodeRanges(MDAstTypes.Math, projection);
  for (const position of positions) {
    projectedText = makeSureContentHasEmptyLinesAddedBeforeAndAfter(projectedText, position.startIndex, position.endIndex);
  }

  positions = getProjectedInlineMathRangesAfterBlockChanges(projection, projectedText);
  for (const position of positions) {
    if (!projectedText.substring(position.startIndex, position.endIndex).startsWith('$'.repeat(numberOfDollarSignsForMathBlock))) {
      continue;
    }

    projectedText = makeSureContentHasEmptyLinesAddedBeforeAndAfter(projectedText, position.startIndex, position.endIndex);
  }

  return applyProjectedChanges(projection, projectedText);
}

export function ensureEmptyLinesAroundBlockquotes(_text: string, protectedRanges: ProtectedRanges): string {
  const projection = protectedRanges.projection();
  let projectedText = projection.text;
  const positions = getProjectedNodeRanges(MDAstTypes.Blockquote, projection);
  for (const position of positions) {
    // make sure to shift end to the next new line character just in case blockquotes are nested which can cause changes to move content out of the original position expected
    let endIndex = position.endIndex;
    while (endIndex < projectedText.length - 1 && projectedText.charAt(endIndex) !== '\n') {
      endIndex++;
    }

    projectedText = makeSureContentHasEmptyLinesAddedBeforeAndAfter(projectedText, position.startIndex, endIndex, true);
  }

  return applyProjectedChanges(projection, projectedText);
}

export function ensureEmptyLinesAroundHorizontalRule(_text: string, protectedRanges: ProtectedRanges): string {
  const projection = protectedRanges.projection();
  let projectedText = projection.text;
  const positions = getProjectedNodeRanges(MDAstTypes.HorizontalRule, projection);
  for (const position of positions) {
    projectedText = makeSureContentHasEmptyLinesAddedBeforeAndAfter(projectedText, position.startIndex, position.endIndex);
  }
  return applyProjectedChanges(projection, projectedText);
}

export function updateOrderedListItemIndicators(text: string, orderedListStyle: OrderListItemStyles, orderedListEndStyle: OrderListItemEndOfIndicatorStyles, preserveStart: boolean | undefined, protectedRanges: ProtectedRanges): string {
  // Keep the real tree's list boundaries; ignored blocks do not join otherwise separate lists.
  const positions: Position[] = getPositions(MDAstTypes.List, text);
  if (!positions) {
    return text;
  }

  const listItemRegex = /^(( |\t|> )*)((\d+(\.|\)))|[-*+])([^\n]*)$/gm;
  const protectedIndicatorLines = new Set<number>();
  let sourceLine = 0;
  let previousMatchOffset = 0;
  // Nested lists are rewritten before their parents and can change indicator widths. Record
  // eligibility against the original text by line, since renumbering never changes newlines.
  for (const match of text.matchAll(listItemRegex)) {
    sourceLine += countInstances(text.substring(previousMatchOffset, match.index), '\n');
    previousMatchOffset = match.index;
    const indicatorStart = match.index + match[1].length;
    if (protectedRanges.isProtected(indicatorStart, indicatorStart + match[3].length)) {
      protectedIndicatorLines.add(sourceLine);
    }
  }

  for (const position of positions) {
    let start = position.start.offset;
    while (start > 0 && text.charAt(start - 1) !== '\n') {
      start--;
    }
    let listText = text.substring(start, position.end.offset);

    const getListItemLevel = function (preListItemIndicatorContent: string): number {
      const lastBlockQuoteIndicator = preListItemIndicatorContent.lastIndexOf('> ');
      if (lastBlockQuoteIndicator !== -1) {
        preListItemIndicatorContent = preListItemIndicatorContent.substring(lastBlockQuoteIndicator + 2);
      }

      preListItemIndicatorContent = preListItemIndicatorContent.replaceAll('\t', '  ');

      return Math.floor((preListItemIndicatorContent.split(' ').length - 1) / 2) + 1;
    };

    const preListIndicatorLevelsToIndicatorNumber = new Map<number, number>();
    const removeListItemsItemIndicatorInfo = function (start: number, end: number) {
      let i = end;
      while (i > start) {
        preListIndicatorLevelsToIndicatorNumber.delete(i--);
      }
    };

    let lastItemListIndicatorLevel = -1;
    let currentLine = countInstances(text.substring(0, start), '\n');
    let previousListMatchOffset = 0;
    listText = listText.replace(listItemRegex, (listItem: string, $1: string = '', _$2: string, $3: string, _$4: string, _$5: string, $6: string, offset: number) => {
      currentLine += countInstances(listText.substring(previousListMatchOffset, offset), '\n');
      previousListMatchOffset = offset;
      // Masked indicators neither changed nor participated in level/counter tracking.
      if (protectedIndicatorLines.has(currentLine)) {
        return listItem;
      }

      // _$4 is the indicator with its terminator attached (`1.` or `1)`), so it has to be
      // parsed rather than coerced: Number('1.') is 1, but Number('1)') is NaN.
      let listItemIndicatorNumber = (orderedListStyle === OrderListItemStyles.Preserve || preserveStart) ? parseInt(_$4, 10) : 1;
      const listItemIndicatorLevel = getListItemLevel($1);
      // when dealing with a value that is not an int reset all values greater than or equal to the current list level
      if (!/^\d/.test($3)) {
        const highestCurrentValue = listItemIndicatorLevel > lastItemListIndicatorLevel ? listItemIndicatorLevel : lastItemListIndicatorLevel;
        removeListItemsItemIndicatorInfo(listItemIndicatorLevel, highestCurrentValue);

        return listItem; // skip to the next item if the current item is not an ordered list item
      }

      if (preListIndicatorLevelsToIndicatorNumber.has(listItemIndicatorLevel)) {
        if (orderedListStyle === OrderListItemStyles.Ascending) {
          listItemIndicatorNumber = (preListIndicatorLevelsToIndicatorNumber.get(listItemIndicatorLevel) ?? listItemIndicatorNumber) + 1;
          preListIndicatorLevelsToIndicatorNumber.set(listItemIndicatorLevel, listItemIndicatorNumber);
        } else if (preserveStart) {
          listItemIndicatorNumber = preListIndicatorLevelsToIndicatorNumber.get(listItemIndicatorLevel) ?? listItemIndicatorNumber;
        }
      } else {
        preListIndicatorLevelsToIndicatorNumber.set(listItemIndicatorLevel, listItemIndicatorNumber);
      }

      // if we have removed an indentation level then go ahead and remove the last set of sublist info for any levels between those two levels
      if (lastItemListIndicatorLevel > listItemIndicatorLevel) {
        removeListItemsItemIndicatorInfo(listItemIndicatorLevel, lastItemListIndicatorLevel);
      }

      lastItemListIndicatorLevel = listItemIndicatorLevel;

      return `${$1}${listItemIndicatorNumber}${orderedListEndStyle}${$6}`;
    });

    text = replaceTextBetweenStartAndEndWithNewValue(text, start, position.end.offset, listText);
  }

  return text;
}

export function updateUnorderedListItemIndicators(text: string, unorderedListStyle: UnorderedListItemStyles, protectedRanges: ProtectedRanges): string {
  // Only the bullet changes; protected content inside an otherwise editable item is irrelevant.
  // Filter before consistent-style selection so ignored bullets cannot choose the style.
  const positions: Position[] = getPositions(MDAstTypes.ListItem, text).filter((position) => !protectedRanges.isProtected(position.start.offset, position.start.offset + 1));
  if (!positions) {
    return text;
  }

  const orderedListAndCheckboxIndicatorRegex = /^((\d+[.)])|(- \[[ x]\]))/m;

  let unorderedStyle: string = unorderedListStyle;
  if (unorderedListStyle == UnorderedListItemStyles.Consistent) {
    let i = positions.length - 1;
    while (i >= 0) {
      const listText = text.substring(positions[i].start.offset, positions[i].end.offset);
      i--;
      if (listText.match(orderedListAndCheckboxIndicatorRegex)) {
        continue;
      }

      unorderedStyle = listText.charAt(0);
      break;
    }

    if (i == -1) {
      return text;
    }
  }

  const replacements: textReplacement[] = [];
  for (const position of positions) {
    const listText = text.substring(position.start.offset, position.end.offset);

    if (listText.match(orderedListAndCheckboxIndicatorRegex)) {
      continue;
    }

    // List item spans nest, but their bullets do not. Replacing only the bullet preserves inner
    // edits; nested bullets are not at the start of a line and cannot change the regex above.
    replacements.push({ startIndex: position.start.offset, endIndex: position.start.offset + 1, value: unorderedStyle });
  }

  return applyNonOverlappingReplacements(text, replacements);
}

/**
* Updates all blockquotes in the provided text based on the function provided.
* @param {string} text - The text to update the blockquotes in.
* @param {function} prepareUpdate - Prepares each blockquote's line decisions before any text is rewritten.
* @return {string} The text with the blockquotes updated based on the provided function.
*/
export function updateBlockquotes(text: string, prepareUpdate: (text: string, offset: number) => (text: string) => string): string {
  const positions: Position[] = getPositions(MDAstTypes.Blockquote, text);
  const updates = new Map<Position, (text: string) => string>();
  for (const position of positions) {
    let endIndex = position.end.offset;
    while (endIndex < text.length - 1 && text.charAt(endIndex) !== '\n') {
      endIndex++;
    }
    updates.set(position, prepareUpdate(text.substring(position.start.offset, endIndex), position.start.offset));
  }

  // Keep the descending, per-level rewrites: nested blockquotes must see the inner level's result.
  // Only marker spacing changes, so prepared decisions follow line order rather than stale offsets.
  for (const position of positions) {
    const func = updates.get(position);
    if (!func) {
      continue;
    }
    // make sure to shift end to the next new line character just in case blockquotes are nested which can cause changes to move content out of the original position expected
    let endIndex = position.end.offset;
    while (endIndex < text.length - 1 && text.charAt(endIndex) !== '\n') {
      endIndex++;
    }

    let blockquoteContents = text.substring(position.start.offset, endIndex);
    blockquoteContents = func(blockquoteContents);

    text = replaceTextBetweenStartAndEndWithNewValue(text, position.start.offset, endIndex, blockquoteContents);
  }

  return text;
}

export function makeSureMathBlockIndicatorsAreOnTheirOwnLines(_text: string, numberOfDollarSignsForMathBlock: number, protectedRanges: ProtectedRanges): string {
  const projection = protectedRanges.projection();
  let projectedText = projection.text;
  let positions = getProjectedNodeRanges(MDAstTypes.Math, projection);
  const mathOpeningIndicatorRegex = new RegExp('^(\\${' + numberOfDollarSignsForMathBlock + ',})(\\n*)');
  const mathEndingIndicatorRegex = new RegExp('(\\n*)(\\${' + numberOfDollarSignsForMathBlock + ',})([^\\$]*)$');
  for (const position of positions) {
    const mathBlock = projectedText.substring(position.startIndex, position.endIndex);
    const mathBlockIndexes = breakMathBlockIntoMultipleBlocksIfNeedBe(mathBlock, numberOfDollarSignsForMathBlock, position.startIndex);

    // These ranges can overlap (notably with three indicators). Preserve the sequential rewrites
    // on the decision view; collecting independent replacements here duplicates math delimiters.
    for (const blockIndexes of mathBlockIndexes) {
      projectedText = addBlankLinesAroundStartAndStopMathIndicators(projectedText, blockIndexes.startIndex, blockIndexes.endIndex, mathOpeningIndicatorRegex, mathEndingIndicatorRegex);
    }
  }

  positions = getProjectedInlineMathRangesAfterBlockChanges(projection, projectedText);
  for (const position of positions) {
    if (!projectedText.substring(position.startIndex, position.endIndex).startsWith('$'.repeat(numberOfDollarSignsForMathBlock))) {
      continue;
    }

    projectedText = addBlankLinesAroundStartAndStopMathIndicators(projectedText, position.startIndex, position.endIndex, mathOpeningIndicatorRegex, mathEndingIndicatorRegex);
  }

  return applyProjectedChanges(projection, projectedText);
}

export function breakMathBlockIntoMultipleBlocksIfNeedBe(mathBlock: string, numberOfDollarSignsForMathBlock: number, startIndexOfMathBlock: number): { startIndex: number, endIndex: number }[] {
  let mathBlockIndicator = '$'.repeat(numberOfDollarSignsForMathBlock);
  let endOfOpeningIndicator = numberOfDollarSignsForMathBlock;
  while (mathBlock.charAt(endOfOpeningIndicator) === '$') {
    mathBlockIndicator += '$';
    endOfOpeningIndicator++;
  }

  const mathBlockIndexes = [] as { startIndex: number, endIndex: number }[];

  let matchCount = countInstances(mathBlock, mathBlockIndicator);
  if (matchCount <= 1) {
    return [];
  } else if (matchCount === 2) {
    mathBlockIndexes.unshift({
      startIndex: startIndexOfMathBlock,
      endIndex: startIndexOfMathBlock + mathBlock.length,
    });

    return mathBlockIndexes;
  } else if (matchCount === 3) {
    mathBlockIndexes.unshift({
      startIndex: startIndexOfMathBlock,
      endIndex: startIndexOfMathBlock + mathBlock.indexOf(mathBlockIndicator, mathBlockIndicator.length) + mathBlockIndicator.length,
    });
  }

  // if there is an odd amount of matches, remove one from the list so it is even
  if (matchCount % 2 === 1) {
    matchCount--;
  }

  // pair the earliest matches together until there are no more pairs
  let startIndex = startIndexOfMathBlock;
  let startSearch = mathBlockIndicator.length;
  while (matchCount > 2) {
    const endOfIndex = mathBlock.indexOf(mathBlockIndicator, startSearch) + mathBlockIndicator.length;
    mathBlockIndexes.unshift({
      startIndex: startIndex,
      endIndex: startIndexOfMathBlock + endOfIndex,
    });

    startIndex = startIndexOfMathBlock + endOfIndex + 1;
    startSearch = endOfIndex + 1;
    matchCount -= 2;
  }

  mathBlockIndexes.unshift({
    startIndex: startIndexOfMathBlock + mathBlock.indexOf(mathBlockIndicator, startSearch),
    endIndex: startIndexOfMathBlock + mathBlock.length,
  });

  return mathBlockIndexes;
}

export function addBlankLinesAroundStartAndStopMathIndicators(text: string, mathBlockStartIndex: number, mathBlockEndIndex: number, mathOpeningIndicatorRegex: RegExp, mathEndingIndicatorRegex: RegExp): string {
  const startOfLine = text.substring(getStartOfLineIndex(text, mathBlockStartIndex), mathBlockStartIndex) ?? '';
  const [lineStart] = getStartOfLineWhitespaceOrBlockquoteLevel(startOfLine, startOfLine.length);
  const startOfEndingLine = text.substring(getStartOfLineIndex(text, mathBlockEndIndex), mathBlockEndIndex) ?? '';
  let mathBlock = text.substring(mathBlockStartIndex, mathBlockEndIndex);
  const isBlockquote = startsWithBlockquote.test(startOfLine.trim());
  let startingNewLineAdded = false;

  mathBlock = mathBlock.replace(mathOpeningIndicatorRegex, (_: string, $1: string, $2: string = '') => {
    let newOpening = '';
    if (!isBlockquote && startOfLine.trim() != '') {
      newOpening += '\n';
      startingNewLineAdded = true;
    } else if (isBlockquote && !emptyLineMathBlockquoteRegex.test(startOfLine)) {
      newOpening += '\n' + lineStart;
      startingNewLineAdded = true;
    }

    newOpening += $1 + '\n';

    // a new line is being added
    if ($2 === '' && isBlockquote) {
      newOpening += lineStart;
    }

    return newOpening;
  });
  mathBlock = mathBlock.replace(mathEndingIndicatorRegex, (match: string, $1: string = '', $2: string, $3: string) => {
    const groupOneIsEmpty = $1 === '';

    // make sure that a blank blockquote line is checked for in order to determine if a change needs to happen just for blockquotes
    if (groupOneIsEmpty && isBlockquote && emptyLineMathBlockquoteRegex.test(startOfEndingLine.trim())) {
      return match;
    } else if (groupOneIsEmpty && isBlockquote) { // a new line is being added
      return '\n' + lineStart + $2 + $3;
    }

    return '\n' + $2 + $3;
  });

  // try to cleanup whitespace that may get left behind by this logic when moving the opening
  // math block indicators to its own line

  while (startingNewLineAdded && mathBlockStartIndex > 0) {
    const previousChar = text[mathBlockStartIndex - 1];
    if (previousChar !== ' ' && previousChar !== '\t') {
      break;
    }

    mathBlockStartIndex--;
  }

  return replaceTextBetweenStartAndEndWithNewValue(text, mathBlockStartIndex, mathBlockEndIndex, mathBlock);
}
