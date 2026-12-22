import { DvDuration, DvLink, Grouping, Values, type DataObject, type Literal } from './value'

import type { Source } from './ast'

import type { QueryRuntimeSettings } from './functions'

import { DvArray, DV_MARKER, warm, type DvNode, type DvSnapshotPage } from './js-api'

export function asNumber(value: unknown): number {
    if (typeof value === 'number') return value
    if (value instanceof DvDuration) return value.toMillis() / 1000
    const numeric = Number(value)
    return Number.isFinite(numeric) ? numeric : 0
}

export function isGroupRecord(value: unknown): boolean {
    return Boolean(value && typeof value === 'object' && 'key' in (value as Record<string, unknown>) && 'rows' in (value as Record<string, unknown>))
}

export function fieldOf(value: unknown, field: string): unknown {
    if (value === null || value === undefined) return null
    if (value instanceof DvArray) return value.array().map((item) => fieldOf(item, field)).filter((item) => item !== null)
    if (value instanceof Grouping) return fieldOf(value.rows, field)
    if (Array.isArray(value)) return value.map((item) => fieldOf(item, field)).filter((item) => item !== null)
    if (value instanceof DvLink) return (value as unknown as Record<string, unknown>)[field]
    return (value as Record<string, unknown>)[field]
}

export function asRawList(value: unknown): unknown[] {
    if (value instanceof DvArray) return value.array()
    if (Array.isArray(value)) return value
    return value === undefined || value === null ? [] : [value]
}

export function nodes(value: unknown): DvNode[] {
    if (value === null || value === undefined) return [{ kind: 'text', text: '' }]
    if (typeof value === 'string') return [{ kind: 'text', text: value }]
    if (typeof value === 'number' || typeof value === 'boolean') return [{ kind: 'text', text: String(value) }]
    // A data array is a proxy, so it has to be read as a list before anything looks at its shape —
    // `Array.isArray` is false for it, and treating it as an object would print its private fields.
    if (value instanceof DvArray) return value.array().flatMap((item) => nodes(item))
    if (Array.isArray(value)) return value.flatMap((item) => nodes(item))
    if (isDescriptor(value)) return [value]
    const literal = warm(value)
    // A link a note read off a page arrives as a cooled marker, and a cell holding one is a link in the
    // reader's own page, not a string that happens to spell the note's name.
    if (literal instanceof DvLink) return [{ kind: 'link', path: literal.path, subpath: literal.subpath, display: literal.display, embed: literal.embed }]
    return [{ kind: 'text', text: Values.toString(literal) }]
}

export const NODE_KINDS = new Set(['text', 'heading', 'paragraph', 'list', 'task', 'table', 'grid', 'element', 'markdown', 'html', 'link', 'section'])

export function isDescriptor(value: unknown): value is DvNode {
    if (!value || typeof value !== 'object') return false
    if (DV_MARKER in (value as Record<string, unknown>)) return false
    return NODE_KINDS.has(String((value as { kind?: unknown }).kind))
}

export const SAFE_TAGS = new Set(['span', 'div', 'p', 'small', 'em', 'strong', 'code', 'pre', 'ul', 'ol', 'li', 'a', 'b', 'i', 'u', 's', 'br', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'blockquote', 'section'])

export function clampLevel(level: number): number {
    const numeric = Math.trunc(Number(level))
    if (!Number.isFinite(numeric)) return 1
    return Math.min(6, Math.max(1, numeric))
}

export function parseDurationText(text: string): DvDuration | null {
    const literal = Values.isString(text) ? text : ''
    const matches = [...literal.matchAll(/(\d+(?:\.\d+)?)\s*(years?|months?|weeks?|days?|hours?|hrs?|minutes?|mins?|seconds?|secs?)/g)]
    if (!matches.length) return null
    const units: Partial<DvDuration> = {}
    for (const match of matches) {
        const amount = Number.parseFloat(match[1]!)
        const word = match[2]!
        if (/^year/.test(word)) units.years = (units.years ?? 0) + amount
        else if (/^month/.test(word)) units.months = (units.months ?? 0) + amount
        else if (/^week/.test(word)) units.weeks = (units.weeks ?? 0) + amount
        else if (/^day/.test(word)) units.days = (units.days ?? 0) + amount
        else if (/^h/.test(word)) units.hours = (units.hours ?? 0) + amount
        else if (/^m/.test(word)) units.minutes = (units.minutes ?? 0) + amount
        else units.seconds = (units.seconds ?? 0) + amount
    }
    return new DvDuration(units)
}

export function escapeMarkdownCells(text: string): string {
    return text.replace(/\|/g, '\\|').replace(/\n/g, ' ')
}

export function exportCell(value: unknown, settings: QueryRuntimeSettings, depth: number): string {
    if (depth > settings.maxRecursiveRenderDepth) return '…'
    const literal = warm(value)
    if (settings.allowHtmlInExports) {
        if (Values.isArray(literal)) return `<ul>${literal.map((item) => `<li>${exportCell(item, settings, depth + 1)}</li>`).join('')}</ul>`
        if (Values.isObject(literal)) {
            return `<ul>${Object.entries(literal).map(([key, item]) => `<li><b>${exportCell(key, settings, depth + 1)}</b>: ${exportCell(item, settings, depth + 1)}</li>`).join('')}</ul>`
        }
    }
    return escapeMarkdownCells(Values.toString(literal, settings, settings.locale))
}

export function escapeMarkdown(text: string): string {
    return text.replace(/([\\`*_[\]{}()#.+!-])/g, '\\$1')
}

export function matchesSource(source: Source, page: DvSnapshotPage, originLink: Literal | undefined): boolean {
    switch (source.type) {
        case 'empty':
            return false
        case 'binaryop':
            return source.op === '&'
                ? matchesSource(source.left, page, originLink) && matchesSource(source.right, page, originLink)
                : matchesSource(source.left, page, originLink) || matchesSource(source.right, page, originLink)
        case 'negate':
            return !matchesSource(source.child, page, originLink)
        case 'folder': {
            const wanted = source.folder.replace(/\.md$/i, '').toLocaleLowerCase()
            const name = page.path.replace(/\.md$/i, '').toLocaleLowerCase()
            if (!wanted) return true
            return name === wanted || name.startsWith(`${wanted}/`)
        }
        case 'tag': {
            const file = (warm(page.data) as DataObject).file as DataObject | undefined
            const tags = [...((file?.etags as string[] | undefined) ?? []), ...((file?.tags as string[] | undefined) ?? [])]
            const wanted = source.tag.toLocaleLowerCase()
            return tags.some((tag) => {
                const key = tag.toLocaleLowerCase()
                return key === wanted || key.startsWith(`${wanted}/`)
            })
        }
        case 'link': {
            const file = (warm(page.data) as DataObject).file as DataObject | undefined
            const wanted = source.file.replace(/\.md$/i, '').toLocaleLowerCase()
            const inScope = (list: unknown): boolean => Array.isArray(list)
                && list.some((item) => warm(item) instanceof DvLink && (item as unknown as { path: string }).path.replace(/\.md$/i, '').toLocaleLowerCase() === wanted)
            if (source.direction === 'incoming') return inScope(file?.inlinks)
            if (Values.isLink(originLink) && (originLink as DvLink).path.replace(/\.md$/i, '').toLocaleLowerCase() === wanted) return true
            return inScope(file?.outlinks)
        }
        case 'csv':
            return page.path.toLocaleLowerCase().endsWith(source.path.toLocaleLowerCase())
        default:
            return false
    }
}
