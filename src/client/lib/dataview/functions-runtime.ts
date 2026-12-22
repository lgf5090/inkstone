import { type BinaryOp } from './ast'
import { Values, type DataObject, type Literal, type LiteralTypeName } from './value'
import { parseInlineValue } from './expression'

export interface QueryRuntimeSettings {
    renderNullAs: string
    dateFormat: string
    datetimeFormat: string
    durationFormat: string
    locale: string
    /** Header for a table's id column when the rows are notes. */
    tableIdColumnName: string
    /** Header for a grouped table's key column when the query named the group nothing. */
    tableGroupColumnName: string
    /** How deep a value's own arrays and objects go before the renderer prints `…`. */
    maxRecursiveRenderDepth: number
    /** A block says how many rows it matched. */
    showResultCount: boolean
    /** A block that matched nothing says so. */
    warnOnEmptyResult: boolean
    /** `dv.markdownTable` may put HTML in a cell. */
    allowHtmlInExports: boolean
}

export const DEFAULT_QUERY_SETTINGS: QueryRuntimeSettings = {
    renderNullAs: '',
    dateFormat: 'yyyy-MM-dd',
    datetimeFormat: 'yyyy-MM-dd HH:mm',
    durationFormat: 'long',
    locale: 'en-US',
    tableIdColumnName: 'File',
    tableGroupColumnName: 'Group',
    maxRecursiveRenderDepth: 4,
    showResultCount: false,
    warnOnEmptyResult: true,
    allowHtmlInExports: false,
}

export interface FunctionContext {
    settings: QueryRuntimeSettings
    normalizeLink(path: string): string
    linkExists(path: string): boolean
    resolveLink(path: string): DataObject | null
    /** Evaluate a sub-expression, which is how `contains` and `extract` reuse `=` and indexing. */
    evaluate(field: unknown, data?: Record<string, Literal>): Literal
}

export type FunctionImpl = (context: FunctionContext, ...args: Literal[]) => Literal

export type TypeOrAll = LiteralTypeName | '*'

export interface Variant {
    args: TypeOrAll[]
    varargs?: boolean
    impl: FunctionImpl
}

export class Builder {
    private variants: Variant[] = []
    private vectorised = new Map<number, number[]>()

    constructor(readonly name: string) {}

    add(...types: (TypeOrAll | FunctionImpl)[]): this {
        const impl = types[types.length - 1] as FunctionImpl
        return this.variant({ args: types.slice(0, -1) as TypeOrAll[], impl })
    }

    /** A variant taking any number of arguments; declared last, it is the catch-all for this name. */
    variadic(impl: FunctionImpl): this {
        return this.variant({ args: [], varargs: true, impl })
    }

    vectorize(arity: number, positions: number[]): this {
        this.vectorised.set(arity, positions)
        return this
    }

    /**
     * Register null-eats-null for the given arities, appended last so a `null` argument is answered by
     * these rather than by a `*` variant of the same arity declared earlier.
     */
    nullish(...arities: number[]): this {
        for (const arity of arities) {
            for (let position = 0; position < arity; position++) {
                const args: TypeOrAll[] = Array.from({ length: arity }, (_, index) => (index === position ? 'null' : '*'))
                this.variant({ args, impl: () => null })
            }
        }
        return this
    }

    private variant(entry: Variant): this {
        this.variants.push(entry)
        return this
    }

    build(): FunctionImpl {
        const self: FunctionImpl = (context, ...args) => {
            const types: LiteralTypeName[] = []
            for (const arg of args) {
                const type = Values.typeOf(arg)
                if (!type) throw new Error(`Unrecognized value '${String(arg)}' passed to '${this.name}()'`)
                types.push(type)
            }

            const positions = (this.vectorised.get(types.length) ?? []).filter((position) => types[position] === 'array')
            if (positions.length > 0) {
                const shortest = Math.min(...positions.map((position) => (args[position] as Literal[]).length))
                const result: Literal[] = []
                for (let index = 0; index < shortest; index++) {
                    const sliced = args.map((arg, position) => (positions.includes(position) ? (arg as Literal[])[index] : arg))
                    result.push(self(context, ...(sliced.map((value) => value ?? null) as Literal[])))
                }
                return result
            }

            for (const variant of this.variants) {
                if (variant.varargs) return variant.impl(context, ...args)
                if (variant.args.length !== types.length) continue
                if (variant.args.every((type, index) => type === '*' || type === types[index])) return variant.impl(context, ...args)
            }

            throw new Error(`No implementation of '${this.name}' found for arguments: ${types.join(', ')}`)
        }
        return self
    }
}

export function text(value: Literal): string {
    return value as string
}

export function flatten(values: Literal[]): Literal[] {
    const out: Literal[] = []
    for (const value of values) {
        if (Values.isArray(value)) out.push(...flatten(value))
        else if (!Values.isNull(value)) out.push(value)
    }
    return out
}

export function numbers(values: Literal[]): number[] {
    return flatten(values).filter(Values.isNumber) as number[]
}

export function asLambda(value: Literal): (...args: Literal[]) => Literal {
    if (!Values.isFunction(value)) throw new Error('Expected a function argument')
    return value
}

export function arithmetic(left: Literal, op: BinaryOp, right: Literal): Literal {
    if (op === '+' && Values.isString(left)) return left + Values.toString(right)
    if (op === '+' && Values.isString(right)) return Values.toString(left) + right
    if (!Values.isNumber(left) || !Values.isNumber(right)) {
        throw new Error(`Cannot apply '${op}' to '${Values.typeOf(left)}' and '${Values.typeOf(right)}'`)
    }
    switch (op) {
        case '+': return left + right
        case '-': return left - right
        case '*': return left * right
        case '/': return left / right
        case '%': return left % right
        default: throw new Error(`'${op}' is not an arithmetic operator`)
    }
}

export function parseInlineDate(value: string): Date | null {
    const parsed = parseInlineValue(value.trim())
    return Values.isDate(parsed) ? parsed : null
}

export function normalizeMarkdownText(source: string): string {
    return source
        .replace(/\[\[[^\]|]*\|([^\]]*)\]\]/g, '$1')
        .replace(/\[\[([^\]]*)\]\]/g, '$1')
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/[*_~`]+/g, '')
        .trim()
}

export function cyrb53(source: string, seed = 0): number {
    let h1 = 0xdeadbeef ^ seed
    let h2 = 0x41c6ce57 ^ seed
    for (let index = 0, length = source.length; index < length; index++) {
        const ch = source.charCodeAt(index)
        h1 = Math.imul(h1 ^ ch, 2654435761)
        h2 = Math.imul(h2 ^ ch, 1597334677)
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507)
    h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909)
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507)
    h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909)
    return 4294967296 * (2097151 & h2) + (h1 >>> 0)
}

export function parseWithFormat(value: string, format: string): Date {
    const parts: string[] = []
    let cursor = 0
    while (cursor < format.length) {
        if (format[cursor] === "'") {
            const end = format.indexOf("'", cursor + 1)
            if (end < 0) break
            parts.push(format.slice(cursor, end + 1))
            cursor = end + 1
            continue
        }
        const token = /^(yyyy|yy|MM|dd|HH|hh|mm|ss)/.exec(format.slice(cursor))
        if (token) {
            parts.push(token[1]!)
            cursor += token[1]!.length
            continue
        }
        parts.push(format[cursor]!)
        cursor += 1
    }

    const values: Record<string, number> = {}
    let read = 0
    for (const part of parts) {
        if (!/^yyyy$|^yy$|^MM$|^dd$|^HH$|^hh$|^mm$|^ss$/.test(part)) {
            // Anything else in the pattern is a literal separator the text has to carry.
            if (value.slice(read, read + part.length) !== part) throw new Error(`Can't handle format '${format}' on date string '${value}'`)
            read += part.length
            continue
        }
        const digits = /^\d{1,4}/.exec(value.slice(read))
        if (!digits) throw new Error(`Can't handle format '${format}' on date string '${value}'`)
        values[part] = Number.parseInt(digits[0], 10)
        read += digits[0].length
    }

    const year = values.yyyy ?? (values.yy === undefined ? 1970 : 2000 + values.yy)
    const date = new Date(year, (values.MM ?? 1) - 1, values.dd ?? 1, values.HH ?? values.hh ?? 0, values.mm ?? 0, values.ss ?? 0)
    if (Number.isNaN(date.getTime())) throw new Error(`Can't handle format '${format}' on date string '${value}'`)
    return date
}

export function escapeRegex(source: string): string {
    return source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
