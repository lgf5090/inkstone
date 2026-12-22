import { convertYAMLStringToArray } from './yaml-format'

import type { Position } from 'unist';
import { escapeDollarSigns, multipleBlankLinesRegex, yamlRegex } from './regex';

import { parse, parseDocument, Document, CST, YAMLMap, isMap, visit, Scalar } from 'yaml'

import type { YamlNode } from './yaml-types';

export * from './yaml-format'

export const OBSIDIAN_TAG_KEY_SINGULAR = 'tag';

export const OBSIDIAN_TAG_KEY_PLURAL = 'tags';

export const OBSIDIAN_TAG_KEYS = [OBSIDIAN_TAG_KEY_SINGULAR, OBSIDIAN_TAG_KEY_PLURAL];

export const OBSIDIAN_ALIAS_KEY_SINGULAR = 'alias';

export const OBSIDIAN_ALIAS_KEY_PLURAL = 'aliases';

export const OBSIDIAN_ALIASES_KEYS = [OBSIDIAN_ALIAS_KEY_SINGULAR, OBSIDIAN_ALIAS_KEY_PLURAL];

export const DEFAULT_LINTER_ALIASES_HELPER_KEY = 'linter-yaml-title-alias';

export const DISABLED_RULES_KEY = 'disabled rules';

export function initYAML(text: string): string {
  if (text.match(yamlRegex) === null) {
    text = '---\n---\n' + text;
  }
  return text;
}

export function getYAMLText(text: string): string | null {
  const yaml = text.match(yamlRegex);
  if (!yaml) {
    return null;
  }

  return yaml[1];
}

export function formatYAML(text: string, func: (text: string) => string): string {
  const oldYamlMatch = text.match(yamlRegex);
  if (!oldYamlMatch) {
    return text;
  }

  const oldYaml = oldYamlMatch[0];
  const newYaml = func(oldYaml);
  text = text.replace(oldYaml, escapeDollarSigns(newYaml));

  return text;
}

type YamlSourceNode = {
  value?: unknown;
  range?: [number, number, number];
  srcToken?: {
    start?: number;
    end?: number;
  };
};

type YamlPair = {
  key?: YamlSourceNode;
  value?: YamlSourceNode;
};

function parseYamlForSectionLookup(yaml: string): Document {
  /*
   * CST offsets are relative to the exact string passed to parseDocument().
   * Do not normalize tabs or otherwise modify the string here.
   */
  return parseDocument(yaml, {
    keepSourceTokens: true,
  });
}

function getYamlNodeStart(node: unknown): number | null {
  if (!node || typeof node !== 'object') {
    return null;
  }

  const yamlNode = node as YamlSourceNode;

  if (yamlNode.range && typeof yamlNode.range[0] === 'number') {
    return yamlNode.range[0];
  }

  if (yamlNode.srcToken && typeof yamlNode.srcToken.start === 'number') {
    return yamlNode.srcToken.start;
  }

  return null;
}

function getYamlNodeEnd(node: unknown): number | null {
  if (!node || typeof node !== 'object') {
    return null;
  }

  const yamlNode = node as YamlSourceNode;

  /*
   * A YAML node range is [start, end, valueEnd].
   */
  if (yamlNode.range && typeof yamlNode.range[1] === 'number') {
    return yamlNode.range[1];
  }

  if (yamlNode.srcToken && typeof yamlNode.srcToken.end === 'number') {
    return yamlNode.srcToken.end;
  }

  return null;
}

function getComparableYamlKey(rawKey: unknown): string | null {
  if (typeof rawKey !== 'string') {
    return null;
  }

  const key = rawKey.trim();

  if (key.length >= 2 &&
    ((key.startsWith('"') && key.endsWith('"')) ||
      (key.startsWith('\'') && key.endsWith('\'')))
  ) {
    return key.substring(1, key.length - 1);
  }

  return key;
}

function findYamlPair(map: YAMLMap, rawKey: unknown, allowNestedKey: boolean): YamlPair | null {
  const comparableKey = getComparableYamlKey(rawKey);

  if (comparableKey == null) {
    return null;
  }

  for (const item of map.items) {
    const pair = item as YamlPair;

    const parsedKey =
      pair.key &&
        typeof pair.key.value === 'string'
        ? pair.key.value
        : null;

    if (parsedKey === comparableKey) {
      return pair;
    }

    if (allowNestedKey && pair.value && isMap(pair.value)) {
      const nestedPair = findYamlPair(pair.value, rawKey, true);

      if (nestedPair) {
        return nestedPair;
      }
    }
  }

  return null;
}

function getYamlPair(yaml: string, rawKey: unknown, allowNestedKey: boolean): YamlPair | null {
  if (typeof rawKey !== 'string') {
    return null;
  }

  const document = parseYamlForSectionLookup(yaml);

  if (!document.contents || !isMap(document.contents)) {
    return null;
  }

  return findYamlPair(document.contents, rawKey, allowNestedKey);
}

function getLineStart(text: string, offset: number,): number {
  const newline = text.lastIndexOf('\n', offset - 1);

  return newline === -1 ? 0 : newline + 1;
}

function getLineEnd(text: string, offset: number): number {
  const newline = text.indexOf('\n', offset);

  return newline === -1 ? text.length : newline;
}

function findKeyColon(line: string, keyStartInLine: number,): number {
  let quote: '"' | '\'' | null = null;

  for (let index = keyStartInLine; index < line.length; index++) {
    const character = line[index];

    if (quote !== null) {
      if (character === quote) {
        /*
         * YAML escapes double quotes with a backslash. Single-quoted YAML
         * strings escape a quote by doubling it.
         */
        if (quote === '"' && line[index - 1] !== '\\') {
          quote = null;
        } else if (quote === '\'' && line[index + 1] === '\'') {
          index++;
        } else if (quote === '\'') {
          quote = null;
        }
      }

      continue;
    }

    if (character === '"' || character === '\'') {
      quote = character;
      continue;
    }

    if (character === ':') {
      return index;
    }
  }

  return -1;
}

function getYamlKeySourceRange(yaml: string, pair: YamlPair): { start: number; end: number; colon: number } | null {
  const keyStart = getYamlNodeStart(pair.key);

  if (keyStart == null) {
    return null;
  }

  const lineStart = getLineStart(yaml, keyStart);
  const lineEnd = getLineEnd(yaml, keyStart);
  const line = yaml.substring(lineStart, lineEnd);
  const keyStartInLine = keyStart - lineStart;
  const colonInLine = findKeyColon(line, keyStartInLine);

  if (colonInLine === -1) {
    return null;
  }

  const colon = lineStart + colonInLine;

  return {
    start: keyStart,
    end: colon,
    colon,
  };
}

function getYamlValueRange(yaml: string, pair: YamlPair): { start: number; end: number } | null {
  const keyRange = getYamlKeySourceRange(yaml, pair);

  if (!keyRange) {
    return null;
  }

  /*
   * Start immediately after the colon, omitting spaces and tabs on the same
   * line. For a block value, the newline is intentionally preserved.
   */
  let valueStart = keyRange.colon + 1;
  const keyLineEnd = getLineEnd(yaml, keyRange.colon);

  while (valueStart < keyLineEnd && (yaml[valueStart] === ' ' || yaml[valueStart] === '\t')) {
    valueStart++;
  }

  const valueNodeStart = getYamlNodeStart(pair.value);
  const valueNodeEnd = getYamlNodeEnd(pair.value);

  /*
   * Empty values such as `key:` have no value node.
   */
  if (valueNodeStart == null || valueNodeEnd == null) {
    return {
      start: valueStart,
      end: keyLineEnd,
    };
  }

  let valueEnd = valueNodeEnd;

  /*
   * A CST node does not include an inline comment. Keep an inline comment
   * attached to the returned value and to the section being replaced.
   */
  const valueLineEnd = getLineEnd(yaml, valueNodeEnd);
  const textAfterValue = yaml.substring(valueNodeEnd, valueLineEnd);

  if (/^[ \t]*#/.test(textAfterValue)) {
    valueEnd = valueLineEnd;
  }

  /*
   * The start comes from the colon rather than the value node. This retains
   * the newline and indentation before the first item of a block sequence:
   *
   *   key:
   *     - first
   *     - second
   */
  return { start: valueStart, end: valueEnd };
}

function getYamlSectionRange(yaml: string, pair: YamlPair): { start: number; end: number } | null {
  const keyStart = getYamlNodeStart(pair.key);
  const valueRange = getYamlValueRange(yaml, pair);

  if (keyStart == null || valueRange == null) {
    return null;
  }

  const start = getLineStart(yaml, keyStart);
  let end = valueRange.end;

  /*
   * Match the previous regex behavior by consuming the newline terminating
   * the key's value.
   */
  if (yaml[end] === '\n') {
    end++;
  }

  return { start, end };
}

export function requireYamlSectionValue(yaml: string, rawKey: string, allowNestedKey: boolean = true): string {
  return getYamlSectionValue(yaml, rawKey, allowNestedKey) ?? '';
}

export function splitRequiredYamlSection(yaml: string, rawKey: string): string | string[] | null {
  return splitValueIfSingleOrMultilineArray(requireYamlSectionValue(yaml, rawKey));
}

export function getYamlSectionValue(yaml: string, rawKey: string, allowNestedKey: boolean = true): string | null {
  const pair = getYamlPair(yaml, rawKey, allowNestedKey);

  if (!pair) {
    return null;
  }

  const valueRange = getYamlValueRange(yaml, pair);

  if (!valueRange) {
    return null;
  }

  return yaml.substring(valueRange.start, valueRange.end);
}

export function setYamlSection(yaml: string, rawKey: string, rawValue: string, allowNestedKey: boolean = true): string {
  const pair = getYamlPair(yaml, rawKey, allowNestedKey);

  if (!pair) {
    return `${yaml}${rawKey}:${rawValue}\n`;
  }

  const sectionRange = getYamlSectionRange(yaml, pair);
  const keyRange = getYamlKeySourceRange(yaml, pair);

  if (!sectionRange || !keyRange) {
    return yaml;
  }

  const lineStart = getLineStart(yaml, keyRange.start);
  const indentation = yaml.substring(lineStart, keyRange.start);

  /*
   * Use the original key source, not rawKey. This preserves:
   *
   *   "key1":
   *   'key2':
   */
  const originalKey = yaml.substring(keyRange.start, keyRange.end).trimEnd();

  const replacement = `${indentation}${originalKey}:${rawValue}\n`;

  return yaml.substring(0, sectionRange.start) + replacement + yaml.substring(sectionRange.end);
}

export function removeYamlSection(yaml: string, rawKey: string, allowNestedKey: boolean = true): string {
  const pair = getYamlPair(yaml, rawKey, allowNestedKey);

  if (!pair) {
    return yaml;
  }

  const sectionRange = getYamlSectionRange(yaml, pair);

  if (!sectionRange) {
    return yaml;
  }

  return yaml.substring(0, sectionRange.start) + yaml.substring(sectionRange.end);
}

function getBlockScalarPositions(yamlText: string): Position[] {
  const doc = parseDocument(yamlText, {
    keepSourceTokens: true,
  });

  const blockScalarPositions: Position[] = [];

  visit(doc, (_key, node) => {
    if (!(node instanceof Scalar)) {
      return;
    }

    if (node.type !== 'BLOCK_LITERAL' && node.type !== 'BLOCK_FOLDED') {
      return;
    }

    if (node.range == null || node.range.length < 3) {
      return;
    }

    blockScalarPositions.push({
      start: {
        line: 0,
        column: 0,
        offset: node.range[0],
      },
      end: {
        line: 0,
        column: 0,
        offset: node.range[2],
      },
    });
  });

  return blockScalarPositions;
}

function overlaps(start: number, end: number, position: Position): boolean {
  const positionStart = position.start.offset ?? 0;
  const positionEnd = position.end.offset ?? 0;

  return start < positionEnd && end > positionStart;
}

export function removeBlankLinesOutsideBlockScalars(text: string): string {
  const blockScalarPositions = getBlockScalarPositions(text);

  // The match includes:
  //   - the newline before the blank line
  //   - spaces/tabs on the blank line
  //
  // The following newline is retained.
  return text.replace(multipleBlankLinesRegex, (match, offset: number) => {
    const start = offset;
    const end = offset + match.length;

    const isInsideBlockScalar = blockScalarPositions.some((position) => {
      return overlaps(start, end, position);
    });

    return isInsideBlockScalar ? match : '\n';
  });
}

export function loadYAML(yaml_text: string): null | object {
  if (yaml_text == null) {
    return null;
  }

  // replacing tabs at the beginning of new lines with 2 spaces fixes loading YAML that has tabs at the start of a line
  // https://github.com/platers/obsidian-linter/issues/157
  const parsed_yaml = parse(yaml_text.replace(/\n(\t)+/g, '\n  ')) as unknown;
  if (parsed_yaml == null) {
    return {};
  }

  return parsed_yaml;
}

export function parseYAML(yaml_text: string): null | Document {
  if (yaml_text == null) {
    return null;
  }

  // replacing tabs at the beginning of new lines with 2 spaces fixes loading YAML that has tabs at the start of a line
  // https://github.com/platers/obsidian-linter/issues/157
  const parsed_yaml = parseDocument(yaml_text.replace(/\n(\t)+/g, '\n  '), { keepSourceTokens: true });
  if (parsed_yaml == null) {
    return null;
  }

  return parsed_yaml;
}

export function getEmptyDocument(doc: Document): Document {
  const newDocument = new Document(doc.options);
  newDocument.contents = new YAMLMap();

  const originalToken = doc.contents?.srcToken as CST.FlowCollection;
  newDocument.contents.srcToken = {
    offset: originalToken.offset,
    type: originalToken.type,
    indent: originalToken.indent,
    start: originalToken.start,
    end: originalToken.end,
    items: [] as CST.CollectionItem[],
  };

  return newDocument;
}

export function astToString(ast: Document): string {
  if (!ast || !ast.contents || !ast.contents.srcToken) {
    return '';
  }

  const items = (ast.contents as YamlNode).items as YamlNode[];
  if (!items || items.length == 0) {
    return '';
  }

  return CST.stringify(ast.contents.srcToken);
}


export function splitValueIfSingleOrMultilineArray(value: string): null | string | string[] {
  if (value == null || value.length === 0) {
    return null;
  }

  value = value.trimEnd();
  if (value.startsWith('[')) {
    value = value.substring(1);

    if (value.endsWith(']')) {
      value = value.substring(0, value.length - 1);
    }

    // accounts for an empty single line array which can then be converted as needed later on
    if (value.length === 0) {
      return null;
    }

    const arrayItems = convertYAMLStringToArray(value, ',') ?? [];

    return arrayItems.filter((el: string) => {
      return el != '';
    });
  }

  if (value.includes('\n')) {
    let arrayItems = value.split(/[ \t]*\n[ \t]*-[ \t]*/);
    arrayItems.splice(0, 1);

    arrayItems = arrayItems.filter((el: string) => {
      return el != '';
    });

    if (arrayItems == null || arrayItems.length === 0) {
      return null;
    }

    return arrayItems;
  }

  return value;
}

export function getExactDisabledRuleValue(yaml_text: string): string[] {
  const disabledRulesValue = getYamlSectionValue(yaml_text, DISABLED_RULES_KEY);
  if (disabledRulesValue == null) {
    return [];
  }

  let disabledRulesKeyAndValue = disabledRulesValue.includes('\n') ? `${DISABLED_RULES_KEY}:\n` : `${DISABLED_RULES_KEY}: `;
  disabledRulesKeyAndValue += disabledRulesValue;

  const parsed_yaml = loadYAML(disabledRulesKeyAndValue);
  let disabled_rules = (parsed_yaml as { 'disabled rules': string[] | string })[
    'disabled rules'
  ];
  if (!disabled_rules) {
    return [];
  }

  if (typeof disabled_rules === 'string') {
    disabled_rules = [disabled_rules];
  }

  return disabled_rules;
}
