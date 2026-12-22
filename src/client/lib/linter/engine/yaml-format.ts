import { t } from '../../i18n'

import { isNumeric } from './strings';

import { parse, stringify } from 'yaml'

import { NormalArrayFormats, SpecialArrayFormats, TagSpecificArrayFormats } from '@shared/linter';
export { NormalArrayFormats, SpecialArrayFormats, TagSpecificArrayFormats };

export type QuoteCharacter = '\'' | '"';

export function formatYamlArrayValue(value: string | string[] | null, format: NormalArrayFormats | SpecialArrayFormats | TagSpecificArrayFormats, defaultEscapeCharacter: QuoteCharacter, removeEscapeCharactersIfPossibleWhenGoingToMultiLine: boolean, escapeNumericValues: boolean = false): string {
  if (typeof value === 'string') {
    value = [value];
  }

  // handle default values here
  if (value == null || value.length === 0) {
    return getDefaultYAMLArrayValue(format);
  }

  // handle escaping numeric values and the removal of escape characters where applicable for multiline arrays
  const shouldRemoveEscapeCharactersIfPossible = removeEscapeCharactersIfPossibleWhenGoingToMultiLine && (format == NormalArrayFormats.MultiLine || (format == SpecialArrayFormats.SingleStringToMultiLine && value.length > 1));
  if (escapeNumericValues || shouldRemoveEscapeCharactersIfPossible) {
    for (let i = 0; i < value.length; i++) {
      let currentValue = value[i];
      const valueIsEscaped = isValueEscapedAlready(currentValue);
      if (valueIsEscaped) {
        currentValue = currentValue.substring(1, currentValue.length - 1);
      }

      const shouldRequireEscapeOfCurrentValue = escapeNumericValues && isNumeric(currentValue);
      if (valueIsEscaped && shouldRequireEscapeOfCurrentValue) {
        continue; // when dealing with numbers that we need escaped, we don't want to remove that escaping for multiline arrays
      } else if (shouldRequireEscapeOfCurrentValue || (valueIsEscaped && shouldRemoveEscapeCharactersIfPossible)) {
        value[i] = escapeStringIfNecessaryAndPossible(currentValue, defaultEscapeCharacter, shouldRequireEscapeOfCurrentValue);
      }
    }
  }

  // handle the values that are present based on the format of the array
  const asSingleLine = (): string => {
    // make sure that any values with a comma get properly escaped first
    for (let i = 0; i < value.length; i++) {
      if (value[i].includes(',') && !isValueEscapedAlready(value[i])) {
        value[i] = escapeStringIfNecessaryAndPossible(value[i], defaultEscapeCharacter, true);
      }
    }

    return ' ' + convertStringArrayToSingleLineArray(value);
  };

  const asMultiLine = (): string => convertStringArrayToMultilineArray(value);

  switch (format) {
    case SpecialArrayFormats.SingleStringToSingleLine:
      return value.length === 1 ? ' ' + value[0] : asSingleLine();
    case NormalArrayFormats.SingleLine:
      return asSingleLine();
    case SpecialArrayFormats.SingleStringToMultiLine:
      return value.length === 1 ? ' ' + value[0] : asMultiLine();
    case NormalArrayFormats.MultiLine:
      return asMultiLine();
    case TagSpecificArrayFormats.SingleStringSpaceDelimited:
      return value.length === 1 ? ' ' + value[0] : ' ' + value.join(' ');
    case SpecialArrayFormats.SingleStringCommaDelimited: {
      // make sure that any values with a comma get properly escaped first
      for (let i = 0; i < value.length; i++) {
        if (value[i].includes(',') && !isValueEscapedAlready(value[i])) {
          value[i] = escapeStringIfNecessaryAndPossible(value[i], defaultEscapeCharacter, true);
        }
      }

      return value.length === 1 ? ' ' + value[0] : ' ' + value.join(', ');
    }
    case TagSpecificArrayFormats.SingleLineSpaceDelimited:
      return value.length === 1 ? ' ' + value[0] : ' ' + convertStringArrayToSingleLineArray(value).replaceAll(', ', ' ');
  }

  throw new Error(`Unknown YAML array style: ${String(format)}`)
}

export function getDefaultYAMLArrayValue(format: NormalArrayFormats | SpecialArrayFormats | TagSpecificArrayFormats): string {

  switch (format) {
    case NormalArrayFormats.SingleLine:
    case TagSpecificArrayFormats.SingleLineSpaceDelimited:
    case NormalArrayFormats.MultiLine:
      return ' []';
    case SpecialArrayFormats.SingleStringToSingleLine:
    case SpecialArrayFormats.SingleStringToMultiLine:
    case TagSpecificArrayFormats.SingleStringSpaceDelimited:
    case SpecialArrayFormats.SingleStringCommaDelimited:
      return ' ';
  }

  throw new Error(`Unknown YAML array style: ${String(format)}`)
}

export function convertStringArrayToSingleLineArray(arrayItems: string[]): string {
  if (arrayItems == null || arrayItems.length === 0) {
    return '[]';
  }

  return '[' + arrayItems.join(', ') + ']';
}

export function convertStringArrayToMultilineArray(arrayItems: string[]): string {
  if (arrayItems == null || arrayItems.length === 0) {
    return '[]';
  }

  return '\n  - ' + arrayItems.join('\n  - ');
}

export function convertTagValueToStringOrStringArray(value: string | string[] | null): string[] {
  if (value == null) {
    return [];
  }

  const tags: string[] = [];
  let originalTagValues: string[];
  if (Array.isArray(value)) {
    originalTagValues = value;
  } else if (value.includes(',')) {
    originalTagValues = convertYAMLStringToArray(value, ',') ?? [];
  } else {
    originalTagValues = convertYAMLStringToArray(value, ' ') ?? [];
  }

  for (const tagValue of originalTagValues) {
    tags.push(tagValue.trim());
  }

  return tags;
}

export function convertAliasValueToStringOrStringArray(value: string | string[] | null): string[] {
  if (value == null) {
    return [];
  }

  if (typeof value === 'string') {
    return convertYAMLStringToArray(value, ',') ?? [];
  }

  return value;
}

export function convertYAMLStringToArray(value: string | null, delimiter: string = ','): null | string[] {
  if (value == '' || value == null) {
    return null;
  }

  if (delimiter.length > 1) {
    throw new Error(t('linter.logs.invalid_delimiter_error_message'));
  }

  const arrayItems: string[] = [];
  let currentItem = '';
  let index = 0;
  while (index < value.length) {
    const currentChar = value.charAt(index);

    if (currentChar === delimiter) {
      // case where you find a delimiter
      arrayItems.push(currentItem.trim());
      currentItem = '';
    } else if (currentChar === '"' || currentChar === '\'') {
      // if there is an escape character check to see if there is a closing escape character and if so, skip to it as the next part of the value
      const endOfEscapedValue = value.indexOf(currentChar, index + 1);
      if (endOfEscapedValue != -1) {
        currentItem += value.substring(index, endOfEscapedValue + 1);
        index = endOfEscapedValue;
      } else {
        currentItem += currentChar;
      }
    } else {
      currentItem += currentChar;
    }

    index++;
  }

  if (currentItem.trim() != '') {
    arrayItems.push(currentItem.trim());
  }

  return arrayItems;
}

export function isValueEscapedAlready(value: string): boolean {
  return value.length > 1 && ((value.startsWith('\'') && value.endsWith('\'')) ||
    (value.startsWith('"') && value.endsWith('"')));
}

export function escapeStringIfNecessaryAndPossible(value: string, defaultEscapeCharacter: QuoteCharacter, forceEscape: boolean = false, skipValidation: boolean = false): string {
  const basicEscape = basicEscapeString(value, defaultEscapeCharacter, forceEscape);
  if (skipValidation) {
    return basicEscape;
  }

  try {
    const unescaped = parse(basicEscape, { logLevel: 'error' }) as string;
    if (unescaped === value) {
      return basicEscape;
    }
  } catch {
    // invalid YAML
  }

  const escapeWithDefaultCharacter = quoteWithStringifier(value, defaultEscapeCharacter, forceEscape);

  const escapeWithOtherCharacter = quoteWithStringifier(value, defaultEscapeCharacter == '"' ? '\'' : '"', forceEscape);

  if (escapeWithOtherCharacter === value || escapeWithOtherCharacter.length < escapeWithDefaultCharacter.length) {
    return escapeWithOtherCharacter;
  }

  return escapeWithDefaultCharacter;
}

export function quoteWithStringifier(value: string, quotingType: QuoteCharacter, forceQuotes: boolean): string {
  const style: 'QUOTE_DOUBLE' | 'QUOTE_SINGLE' | 'PLAIN' = forceQuotes
    ? (quotingType === '"' ? 'QUOTE_DOUBLE' : 'QUOTE_SINGLE')
    : 'PLAIN';

  return stringify(value, { lineWidth: -1, defaultStringType: style, defaultKeyType: style }).slice(0, -1);
}

export function basicEscapeString(value: string, defaultEscapeCharacter: QuoteCharacter, forceEscape: boolean = false): string {
  if (isValueEscapedAlready(value)) {
    return value;
  }

  // if there is no single quote, double quote, or colon to escape, skip this substring
  const substringHasSingleQuote = value.includes('\'');
  const substringHasDoubleQuote = value.includes('"');
  const substringHasColonWithSpaceAfterIt = value.includes(': ');
  if (!substringHasSingleQuote && !substringHasDoubleQuote && !substringHasColonWithSpaceAfterIt && !forceEscape) {
    return value;
  }

  // if the substring already has a single quote and a double quote, there is nothing that can be done to escape the substring
  if (substringHasSingleQuote && substringHasDoubleQuote) {
    return value;
  }

  if (substringHasSingleQuote) {
    return `"${value}"`;
  } else if (substringHasDoubleQuote) {
    return `'${value}'`;
  }

  // the line must have a colon with a space
  return `${defaultEscapeCharacter}${value}${defaultEscapeCharacter}`;
}
