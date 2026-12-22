import { Options } from '../rules'

import {parse} from 'yaml';

import { NormalArrayFormats, OBSIDIAN_ALIAS_KEY_PLURAL, OBSIDIAN_ALIASES_KEYS, OBSIDIAN_TAG_KEY_PLURAL, OBSIDIAN_TAG_KEYS, QuoteCharacter, SpecialArrayFormats, TagSpecificArrayFormats } from '../engine/yaml'

export type FullLineFieldOperations = 'Leave in place' | 'Move and keep in text' | 'Move and remove';

export type BracketedFieldOperations = 'Leave in place' | 'Move and keep in text' | 'Move and keep value in text' | 'Move and remove';

export type ExistingKeyOperations = 'Skip' | 'Merge into list' | 'Overwrite';

export class MoveInlineFieldsToYamlOptions implements Options {
  howToHandleFullLineFields: FullLineFieldOperations = 'Move and remove';
  howToHandleBracketedFields: BracketedFieldOperations = 'Leave in place';
  howToHandleExistingKeys: ExistingKeyOperations = 'Skip';
  inlineKeysToIgnore: string[] = [];
  defaultEscapeCharacter: QuoteCharacter = '"';
  tagArrayStyle: TagSpecificArrayFormats | NormalArrayFormats | SpecialArrayFormats = NormalArrayFormats.SingleLine;
  aliasArrayStyle: NormalArrayFormats | SpecialArrayFormats = NormalArrayFormats.SingleLine;
  defaultArrayStyle: NormalArrayFormats = NormalArrayFormats.SingleLine;
  removeUnnecessaryEscapeCharsForMultiLineArrays: boolean = false;
}

export type ObsidianListKey = typeof OBSIDIAN_TAG_KEY_PLURAL | typeof OBSIDIAN_ALIAS_KEY_PLURAL;

export type InlineField = {
  key: string,
  value: string,
  // the start and end of the field in the file, which is the whole line for a full-line field
  startIndex: number,
  endIndex: number,
  lineStartIndex: number,
  lineEndIndex: number,
  isBracketed: boolean,
};

export type LineRelativeField = {key: string, value: string, start: number, end: number};

export const inlineFieldWrappers: Record<string, string> = {'[': ']', '(': ')'};

export const fullLineKeyRegex = /^[^0-9\w\p{Letter}]*((?:\p{Extended_Pictographic}|\u{200D}|\u{FE0F}|[0-9\p{Letter}\w\s/-])*)[_*~`]*$/u;

export function getObsidianListKey(key: string): ObsidianListKey | null {
  if (OBSIDIAN_TAG_KEYS.includes(key)) {
    return OBSIDIAN_TAG_KEY_PLURAL;
  } else if (OBSIDIAN_ALIASES_KEYS.includes(key)) {
    return OBSIDIAN_ALIAS_KEY_PLURAL;
  }

  return null;
}

export function getArrayFormat(value: string): NormalArrayFormats | null {
  const trimmedValue = value.trim();
  if (trimmedValue.startsWith('[')) {
    return NormalArrayFormats.SingleLine;
  } else if (trimmedValue.startsWith('-') && value.startsWith('\n')) {
    return NormalArrayFormats.MultiLine;
  }

  return null;
}

export function parseYamlScalar(value: string): unknown {
  try {
    return parse(value, {logLevel: 'error'}) as unknown;
  } catch {
    return undefined;
  }
}

export function getScalarText(value: string): string {
  const parsedValue = parseYamlScalar(value);
  if (typeof parsedValue === 'string' || typeof parsedValue === 'number' || typeof parsedValue === 'boolean') {
    return String(parsedValue);
  }

  return value;
}

export function getDataviewStringContents(value: string): string | null {
  if (value.length < 2 || !value.startsWith('"') || !value.endsWith('"')) {
    return null;
  }

  let contents = '';
  for (let index = 1; index < value.length - 1; index++) {
    const char = value.charAt(index);
    if (char === '"') {
      return null;
    } else if (char === '\\') {
      index++;
      if (index >= value.length - 1) {
        return null;
      }

      const escapedChar = value.charAt(index);
      contents += escapedChar === '"' || escapedChar === '\\' ? escapedChar : '\\' + escapedChar;
    } else {
      contents += char;
    }
  }

  return contents;
}

export function isSpaceOrTab(char: string): boolean {
  return char === ' ' || char === '\t';
}

export function findClosing(line: string, start: number, open: string, close: string): {value: string, endIndex: number} | undefined {
  let nesting = 0;
  let escaped = false;
  for (let index = start; index < line.length; index++) {
    const char = line.charAt(index);
    if (char === '\\') {
      escaped = !escaped;
      continue;
    }

    if (escaped) {
      escaped = false;
      continue;
    }

    if (char === open) {
      nesting++;
    } else if (char === close) {
      nesting--;
    }

    if (nesting < 0) {
      return {value: line.substring(start, index).trim(), endIndex: index + 1};
    }
  }

  return undefined;
}

export function extractBracketedField(line: string, start: number): LineRelativeField | undefined {
  const open = line.charAt(start);
  const separatorIndex = line.indexOf('::', start + 1);
  if (separatorIndex === -1) {
    return undefined;
  }

  const key = line.substring(start + 1, separatorIndex).trim();
  for (const wrapper of [...Object.keys(inlineFieldWrappers), ...Object.values(inlineFieldWrappers)]) {
    if (key.includes(wrapper)) {
      return undefined;
    }
  }

  const value = findClosing(line, separatorIndex + 2, open, inlineFieldWrappers[open]);
  if (value === undefined) {
    return undefined;
  }

  return {key, value: value.value, start, end: value.endIndex};
}

export function extractBracketedFields(line: string): LineRelativeField[] {
  const fields: LineRelativeField[] = [];
  for (const wrapper of Object.keys(inlineFieldWrappers)) {
    let foundIndex = line.indexOf(wrapper);
    while (foundIndex >= 0) {
      const field = extractBracketedField(line, foundIndex);
      if (!field) {
        foundIndex = line.indexOf(wrapper, foundIndex + 1);
        continue;
      }

      fields.push(field);
      foundIndex = line.indexOf(wrapper, field.end);
    }
  }

  // a field found with one wrapper can overlap one found with the other, in which case the first one wins
  fields.sort((a, b) => a.start - b.start);
  const filteredFields: LineRelativeField[] = [];
  for (const field of fields) {
    if (filteredFields.length === 0 || filteredFields[filteredFields.length - 1].end < field.start) {
      filteredFields.push(field);
    }
  }

  return filteredFields;
}

export function extractFullLineField(line: string): {key: string, value: string} | undefined {
  const separatorIndex = line.indexOf('::');
  if (separatorIndex === -1) {
    return undefined;
  }

  const keyMatch = line.substring(0, separatorIndex).trim().match(fullLineKeyRegex);
  if (keyMatch == null) {
    return undefined;
  }

  return {key: keyMatch[1].trim(), value: line.substring(separatorIndex + 2).trim()};
}
