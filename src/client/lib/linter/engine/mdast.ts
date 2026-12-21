export * from './mdast-types'
export * from './mdast-parse'
export * from './mdast-format'
import { ProtectedRanges } from './protected-ranges'
import { replaceTextBetweenStartAndEndWithNewValue, getStartOfLineIndex } from './strings'
import { genericLinkRegex, tableRow, tableSeparator, tableStartingPipe, customIgnoreAllStartIndicator, customIgnoreAllEndIndicator, hanCharacterOrCommonChinesePunctuationRegex } from './regex'
import { getDefinitionUrlPositions, getPositions } from './mdast-parse'
import { MDAstTypes } from './mdast-types'
import type { Position } from './mdast-types'
/**
 * Gets a list of all tables in the provided text and returns a list of starting and ending positions from the
 * last to first found based on index.
 * @param {string} text - The text to get the list of table locations from.
 * @return {{startIndex: number, endIndex: number}[]} An array of start and end indexes of each table found from last to earliest.
 */
export function getAllTablesInText(text: string): { startIndex: number, endIndex: number }[] {
  const regexMatches = [...text.matchAll(tableSeparator)];
  const positions: { startIndex: number, endIndex: number }[] = [];
  for (const match of regexMatches) {
    const startOfCurrentLine = getStartOfLineIndex(text, match.index);
    if (startOfCurrentLine === 0) {
      continue;
    }

    const startOfPreviousLine = getStartOfLineIndex(text, startOfCurrentLine - 1);

    const separatorRowMatch = match[0];
    const tableRowSeparator = text.substring(startOfCurrentLine, match.index + separatorRowMatch.length);
    if (isInvalidTableSeparatorRow(tableRowSeparator, separatorRowMatch)) {
      continue;
    }

    let start = startOfPreviousLine;
    let firstLine = text.substring(startOfPreviousLine, startOfCurrentLine - 1);
    // a table must have a pipe in either the header or the separator row
    if (!separatorRowMatch.includes('|') && !firstLine.includes('|')) {
      continue;
    }

    firstLine = firstLine.replace(tableStartingPipe, (match: string) => {
      start += match.length - 1;

      return '';
    });
    let delimiterLine = separatorRowMatch.replace(tableStartingPipe, '');
    if (firstLine.endsWith('|')) {
      firstLine = firstLine.slice(0, -1);
    }

    if (delimiterLine.endsWith('|')) {
      delimiterLine = delimiterLine.slice(0, -1);
    }

    // if the delimiter row and the first row do not have the same amount of cells,
    // we are not dealing with a table
    if (countTableDelimiters(firstLine) !== countTableDelimiters(delimiterLine)) {
      continue;
    }

    // need to check that two lines before the separator line does not start and end with a pipe
    if (startOfPreviousLine !== 0) {
      const startOfTwoLinesPrior = getStartOfLineIndex(text, startOfPreviousLine - 1);
      const twoLinesPrior = text.substring(startOfTwoLinesPrior, startOfPreviousLine - 1);
      if (twoLinesPrior.startsWith('|') || twoLinesPrior.endsWith('|')) {
        // the match is at best a row in a table
        continue;
      }
    }


    let end = match.index + match[0].length;

    if (end >= text.length - 1) {
      positions.push({
        startIndex: start,
        endIndex: text.length,
      });

      continue;
    }

    const remainingLines = text.substring(end + 1).split('\n');
    let index = 0;
    // grab rows as part of the table until empty line or it no longer matches row content
    while (index < remainingLines.length && tableRow.test(remainingLines[index])) {
      end += remainingLines[index].length + 1;
      index++;
    }

    positions.push({
      startIndex: start,
      endIndex: end,
    });
  }

  return positions.reverse();
}

function isInvalidTableSeparatorRow(fullRow: string, separatorMatch: string): boolean {
  if (fullRow.trim() === '') {
    return true;
  }

  // The regex for the separator allows for two back to back pipes in the middle of the row, so we need to filter those results out
  // since they are not valid
  if (separatorMatch.includes('||')) {
    return true;
  }

  // handle a scenario where the regex fails to work as intended and matches the ending of an invalid table separator
  // it could contain text or an invalid table cell for the separator
  const nonSeparatorContent = fullRow.replace(separatorMatch, '');
  return /[^\s>]/.test(nonSeparatorContent);
}

function countTableDelimiters(line: string): number {
  let previousCharIsEscapeChar = false;
  let numEscapeCharsInARow = 0;
  let numDelimiters = 0;
  let currentChar: string;
  for (let i = 0; i < line.length; i++) {
    currentChar = line[i];
    if (currentChar === '\\') {
      numEscapeCharsInARow++;
      previousCharIsEscapeChar = numEscapeCharsInARow % 2 == 1;
    } else {
      numEscapeCharsInARow = 0;
      if (currentChar === '|' && !previousCharIsEscapeChar) {
        numDelimiters++;
      }

      previousCharIsEscapeChar = false;
    }
  }

  return numDelimiters;
}

export function getAllCustomIgnoreSectionsInText(text: string): { startIndex: number, endIndex: number }[] {
  let iteratorIndex = 0;

  const positions: { startIndex: number, endIndex: number }[] = [];
  const startMatches = [...text.matchAll(customIgnoreAllStartIndicator)];
  if (!startMatches || startMatches.length === 0) {
    return positions;
  }

  const endMatches = [...text.matchAll(customIgnoreAllEndIndicator)];

  startMatches.forEach((startMatch) => {
    iteratorIndex = startMatch.index;

    let foundEndingIndicator = false;
    let endingPosition = text.length - 1;

    while (endMatches && endMatches.length !== 0 && !foundEndingIndicator) {
      if (endMatches[0].index <= iteratorIndex) {
        endMatches.shift();
      } else {
        foundEndingIndicator = true;

        const endingIndicator = endMatches[0];
        endingPosition = endingIndicator.index + endingIndicator[0].length;
      }
    }

    positions.push({
      startIndex: iteratorIndex,
      endIndex: endingPosition,
    });

    if (!endMatches || endMatches.length === 0) {
      return;
    }
  });

  return positions.reverse();
}

export function ensureFencedCodeBlocksHasLanguage(text: string, defaultLanguage: string, protectedRanges: ProtectedRanges): string {
  const positions: Position[] = getPositions(MDAstTypes.Code, text);

  for (const position of positions) {
    const codeBlock = text.substring(position.start.offset, position.end.offset);
    if (!codeBlock.startsWith('```')) {
      continue;
    }

    const language = codeBlock.substring(3, codeBlock.indexOf('\n')).trim();
    if (language !== '') {
      continue;
    }

    // nothing is replaced, the language is put in after the fence, so the only place that has to
    // be writable is the point it goes in at
    const insertionPoint = position.start.offset + 3;
    if (protectedRanges.isProtected(insertionPoint, insertionPoint)) {
      continue;
    }

    text = replaceTextBetweenStartAndEndWithNewValue(text, insertionPoint, insertionPoint, defaultLanguage);
  }

  return text;
}

export function getUrlPositions(text: string): Position[] {
  const allLinks = getPositions(MDAstTypes.Link, text);

  const urls: Position[] = [];
  for (let position of allLinks) {
    if (text.substring(position.start.offset, position.end.offset).match(genericLinkRegex)) {
      continue;
    }

    // mailto: seems to get left off when dealing with links even though the url text includes it. So to properly escape it we need to walk back the start of the position
    // mailto: is also special in that it is a URI, but gfm gives it first class citizenship in its autolink setup
    position = includeMailtoPrefix(text, position);

    // we can hit false positives, so check whether or not we come after a URI
    if (isPrecededByUri(text, position)) {
      continue;
    }

    // there seems to be an incongruency between what the markdown parser counts as a link and what the Linter has which is Chinese characters
    // if a link has Chinese characters then we need to cut it short at that point and update the url info accordingly
    urls.push(trimTrailingHanCharacters(text, position));
  }

  urls.push(...getDefinitionUrlPositions(text))
  urls.sort((a, b) => b.start.offset - a.start.offset);

  return urls;
}

function trimTrailingHanCharacters(text: string, position: Position): Position {
  let end = position.end.offset;

  while (end > position.start.offset) {
    const char = text[end - 1];

    if (!hanCharacterOrCommonChinesePunctuationRegex.test(char)) {
      break;
    }

    end--;
  }

  if (end === position.end.offset) {
    return position;
  }

  return {
    ...position,
    end: {
      ...position.end,
      offset: end,
    },
  };
}

function includeMailtoPrefix(text: string, position: Position): Position {
  const prefix = 'mailto:';
  const start = position.start.offset;

  if (start < prefix.length || text.substring(start - prefix.length, start) !== prefix) {
    return position;
  }

  const newStartOffset = start - prefix.length;

  return {
    start: {
      ...position.start,
      offset: newStartOffset,
      column: position.start.column - prefix.length,
    },
    end: position.end,
  };
}

// this function may not be entirely accurate, but it is my best approximation of what this looks like at this time. We can refine this as needed.
function isPrecededByUri(text: string, position: Position): boolean {
  for (let index = position.start.offset - 1; index >= 0; index--) {
    const character = text[index];

    if (character === undefined || character.charCodeAt(0) > 127 || /\s/.test(character)) {
      return false;
    }

    if (character === ':' && index > 0) {
      const previousCharacter = text[index - 1];

      return previousCharacter !== ':';
    }
  }

  return false;
}

