export type GenKind = 'skip' | 'sequence' | 'integer' | 'real' | 'text' | 'uuid' | 'email' | 'ip' | 'date' | 'bool' | 'enum'

export interface GenConfig {
  kind: GenKind
  start?: number
  step?: number
  min?: number
  max?: number
  decimals?: number
  length?: number
  values?: string[]
}

export interface ColumnGen {
  name: string
  config: GenConfig
}

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

const MAX_REAL_DECIMALS = 6
const MAX_TEXT_LENGTH = 64

function finiteNumber(value: number | undefined, fallback: number, field: string): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${field} must be a finite number.`)
  return value
}

function safeInteger(value: number | undefined, fallback: number, field: string): number {
  const number = finiteNumber(value, fallback, field)
  if (!Number.isSafeInteger(number)) throw new Error(`${field} must be a safe integer.`)
  return number
}

function validateConfig(config: GenConfig): void {
  switch (config.kind) {
    case 'sequence': {
      safeInteger(config.start, 1, 'sequence start')
      const step = safeInteger(config.step, 1, 'sequence step')
      if (step === 0) throw new Error('sequence step cannot be zero.')
      return
    }
    case 'integer': {
      const min = safeInteger(config.min, 0, 'integer min')
      const max = safeInteger(config.max, 1000, 'integer max')
      if (min > max) throw new Error('integer min cannot be greater than max.')
      if (!Number.isSafeInteger(max - min + 1)) throw new Error('The integer range must be a safe integer.')
      return
    }
    case 'real': {
      const min = finiteNumber(config.min, 0, 'real min')
      const max = finiteNumber(config.max, 1000, 'real max')
      if (min > max) throw new Error('real min cannot be greater than max.')
      if (!Number.isFinite(max - min)) throw new Error('The real range must be finite.')
      const decimals = safeInteger(config.decimals, 2, 'real decimals')
      if (decimals < 0 || decimals > MAX_REAL_DECIMALS) {
        throw new Error(`real decimals must be an integer between 0 and ${MAX_REAL_DECIMALS}.`)
      }
      return
    }
    case 'text': {
      const length = safeInteger(config.length, 8, 'text length')
      if (length < 1 || length > MAX_TEXT_LENGTH) {
        throw new Error(`text length must be an integer between 1 and ${MAX_TEXT_LENGTH}.`)
      }
      return
    }
    case 'enum': {
      const values = config.values
      if (!Array.isArray(values) || values.length === 0 || values.some((value) => typeof value !== 'string' || value.trim().length === 0)) {
        throw new Error('enum requires at least one non-empty string value.')
      }
      return
    }
    default:
      return
  }
}

function randomUnit(rng: () => number): number {
  const value = rng()
  if (!Number.isFinite(value) || value < 0 || value >= 1) {
    throw new Error('The random generator returned a non-finite or out-of-range value.')
  }
  return value
}

function pick(rng: () => number, min: number, max: number): number {
  return min + Math.floor(randomUnit(rng) * (max - min + 1))
}

function randomText(rng: () => number, length: number): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz'
  let out = ''
  for (let index = 0; index < length; index++) out += alphabet[pick(rng, 0, alphabet.length - 1)]
  return out
}

function randomHex(rng: () => number, length: number): string {
  const alphabet = '0123456789abcdef'
  let out = ''
  for (let index = 0; index < length; index++) out += alphabet[pick(rng, 0, 15)]
  return out
}

function generateValidatedValue(config: GenConfig, rowIndex: number, rng: () => number): unknown {
  let value: unknown
  switch (config.kind) {
    case 'skip':
      value = null
      break
    case 'sequence': {
      value = (config.start ?? 1) + rowIndex * (config.step ?? 1)
      if (!Number.isSafeInteger(value)) throw new Error('The sequence generator produced a non-finite or unsafe integer.')
      break
    }
    case 'integer':
      value = pick(rng, config.min ?? 0, config.max ?? 1000)
      break
    case 'real': {
      const min = config.min ?? 0
      const max = config.max ?? 1000
      value = Number((min + randomUnit(rng) * (max - min)).toFixed(config.decimals ?? 2))
      break
    }
    case 'text':
      value = randomText(rng, config.length ?? 8)
      break
    case 'uuid': {
      const hex = randomHex(rng, 32).split('')
      hex[12] = '4'
      hex[16] = '89ab'[pick(rng, 0, 3)]!
      const text = hex.join('')
      value = `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(16, 20)}-${text.slice(20)}`
      break
    }
    case 'email':
      value = `${randomText(rng, 6)}.${randomHex(rng, 3)}@example.com`
      break
    case 'ip':
      value = `${pick(rng, 1, 223)}.${pick(rng, 0, 255)}.${pick(rng, 0, 255)}.${pick(rng, 1, 254)}`
      break
    case 'date': {
      const start = Date.UTC(2020, 0, 1)
      const end = Date.UTC(2025, 11, 31)
      const stamp = start + Math.floor(randomUnit(rng) * (end - start))
      value = new Date(stamp).toISOString().slice(0, 10)
      break
    }
    case 'bool':
      value = randomUnit(rng) > 0.5 ? 1 : 0
      break
    case 'enum': {
      const values = config.values!.filter((entry) => entry.trim().length > 0)
      value = values[pick(rng, 0, values.length - 1)]!
      break
    }
    default:
      throw new Error(`Unsupported generator kind "${String(config.kind)}".`)
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new Error(`The ${config.kind} generator produced a non-finite value.`)
  }
  return value
}

export function generateValue(config: GenConfig, rowIndex: number, rng: () => number): unknown {
  validateConfig(config)
  if (!Number.isSafeInteger(rowIndex) || rowIndex < 0) throw new Error('rowIndex must be a non-negative safe integer.')
  return generateValidatedValue(config, rowIndex, rng)
}

export function generateRows(columns: ColumnGen[], count: number, seed = 42): unknown[][] {
  if (!Number.isSafeInteger(count) || count < 0) throw new Error('count must be a non-negative safe integer.')
  if (!Number.isFinite(seed) || !Number.isInteger(seed)) throw new Error('seed must be a finite integer.')
  const active = columns.filter((column) => column.config.kind !== 'skip')
  for (const column of active) validateConfig(column.config)
  const rng = mulberry32(seed)
  const rows: unknown[][] = []
  for (let index = 0; index < count; index++) {
    rows.push(active.map((column) => generateValidatedValue(column.config, index, rng)))
  }
  return rows
}
