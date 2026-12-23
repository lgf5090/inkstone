/** Calculator history, memory, and snapshot persistence methods. */
import { HISTORY_LIMIT, MEMORY_LIMIT, isReplayableCommand } from '../contract'
import type { AngleMode, CalculatorMode } from '../contract'
import type { EngineSnapshot, HistoryEntry, MemoryEntry } from '../types'
import { Rational } from './rational'
import { CalculatorEngineProgrammer } from './calc-engine-programmer'
export abstract class CalculatorEngineSession extends CalculatorEngineProgrammer {

  recordHistory(result: Rational, expressionOverride?: string): void {
    if (this.mode === 'programmer' || this.suppressHistory) return
    const expression = expressionOverride ?? this.standardExpression(result)
    if (!expression) return
    const entry: HistoryEntry = {
      id: `local_${Date.now()}_${this.history.length}`,
      mode: this.mode,
      expression,
      result: this.formatValue(result),
      tokens: this.expressionTokens(),
      commands: this.commandLog.filter((command) => isReplayableCommand(command)),
      radix: this.radix,
      createdAt: Date.now(),
    }
    this.history = [entry, ...this.history].slice(0, HISTORY_LIMIT)
  }

  getHistory(): HistoryEntry[] {
    return this.history.slice()
  }

  clearHistory(mode?: CalculatorMode): void {
    if (!mode) {
      this.history = []
      return
    }
    this.history = this.history.filter((entry) => entry.mode !== mode)
  }

  recallHistory(index: number): void {
    const entry = this.history[index]
    if (!entry) return
    if (entry.commands.length === 0) {
      this.resetAll()
      this.setMode(entry.mode)
      try {
        this.value = Rational.fromDecimalString(entry.result.replace(/,/g, ''))
        this.input = ''
        this.justEvaluated = true
      } catch {
        this.errorKey = 'invalid_input'
      }
      return
    }
    this.suppressHistory = true
    try {
      this.resetAll()
      this.setMode(entry.mode)
      for (const command of entry.commands) {
        if (isReplayableCommand(command)) this.send(command)
      }
    } finally {
      this.suppressHistory = false
    }
    if (this.errorKey) this.errorKey = null
  }

  removeHistoryEntry(id: string): void {
    this.history = this.history.filter((entry) => entry.id !== id)
  }

  replaceHistory(entries: HistoryEntry[]): void {
    this.history = entries.slice(0, HISTORY_LIMIT)
  }

  rememberMemory(): void {
    const value = this.currentMemoryValue()
    if (!value) return
    const entry: MemoryEntry = {
      id: `mem_${Date.now()}_${this.memory.length}`,
      value: value.toRationalValue(),
      sort: 0,
      createdAt: Date.now(),
    }
    this.memory = [entry, ...this.memory].slice(0, MEMORY_LIMIT)
  }

  recallMemory(index = 0): void {
    const entry = this.memory[index]
    if (!entry) return
    this.value = Rational.fromRationalValue(entry.value)
    this.input = ''
    this.justEvaluated = true
  }

  addMemory(index = 0): void {
    const entry = this.memory[index]
    if (!entry) return
    const value = Rational.fromRationalValue(entry.value).add(this.currentMemoryValue() ?? Rational.zero())
    this.memory[index] = { ...entry, value: value.toRationalValue() }
  }

  subtractMemory(index = 0): void {
    const entry = this.memory[index]
    if (!entry) return
    const value = Rational.fromRationalValue(entry.value).subtract(this.currentMemoryValue() ?? Rational.zero())
    this.memory[index] = { ...entry, value: value.toRationalValue() }
  }

  clearMemory(index?: number): void {
    if (index === undefined) this.memory = []
    else this.memory.splice(index, 1)
  }

  currentMemoryValue(): Rational | null {
    if (this.input) {
      try {
        return Rational.fromDecimalString(this.input)
      } catch {
        return null
      }
    }
    return this.value
  }

  setAngleMode(mode: AngleMode): void {
    this.angleMode = mode
  }

  snapshot(): EngineSnapshot {
    return {
      version: 1,
      mode: this.mode,
      history: this.history.slice(),
      memory: this.memory.slice(),
      displayCommands: this.commandLog.filter((command) => isReplayableCommand(command)),
      radix: this.radix,
      wordSize: this.wordSize,
      angleMode: this.angleMode,
    }
  }

  restore(snapshot: EngineSnapshot): void {
    this.history = snapshot.history.slice()
    this.memory = snapshot.memory.slice()
    this.angleMode = snapshot.angleMode
    this.radix = snapshot.radix
    this.wordSize = snapshot.wordSize
    this.resetAll()
    this.suppressHistory = true
    try {
      this.setMode(snapshot.mode)
      for (const command of snapshot.displayCommands) {
        if (!isReplayableCommand(command)) continue
        this.send(command)
      }
    } finally {
      this.suppressHistory = false
    }
  }
}
