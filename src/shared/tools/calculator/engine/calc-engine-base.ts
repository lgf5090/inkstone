
import type { AngleMode, CalculatorCommand, CalculatorMode, Radix, WordSize } from '../contract'
import type { CalculatorDisplayState, EngineSnapshot, ExpressionToken, HistoryEntry, MemoryEntry } from '../types'
import { Rational } from './rational'
import type { AstNode, EngineErrorKey, SciToken } from './calc-engine-support'
export abstract class CalculatorEngineBase {

  protected mode: CalculatorMode = 'standard'

  protected input = ''

  protected value = Rational.zero()

  protected errorKey: EngineErrorKey | null = null

  protected tokens: SciToken[] = []

  protected lastDisplayTokens: ExpressionToken[] = []

  protected displayEquals = false

  protected pendingOperator: string | null = null

  protected accumulator = Rational.zero()

  protected hasAccumulator = false

  protected lastOperator: string | null = null

  protected lastOperand: Rational | null = null

  protected justEvaluated = false

  protected angleMode: AngleMode = 'deg'

  protected radix: Radix = 10

  protected wordSize: WordSize = 64

  protected bitFlip = false

  protected carryBit = 0

  protected binaryDigits: boolean[] = new Array(64).fill(false)

  protected fToE = false

  protected shift = false

  protected hyp = false

  protected parenCount = 0

  protected history: HistoryEntry[] = []

  protected memory: MemoryEntry[] = []

  protected commandLog: number[] = []

  protected suppressHistory = false

  protected randomSeed = 0

  constructor() {
    this.emitInitialHistory()
  }
  abstract emitInitialHistory(): void;
  abstract setMode(mode: CalculatorMode): void;
  abstract getMode(): CalculatorMode;
  abstract getState(): CalculatorDisplayState;
  abstract primaryText(): string;
  abstract formatInput(input: string): string;
  abstract formatValue(value: Rational): string;
  abstract formatMemory(value: Rational): string;
  abstract expressionTokens(): ExpressionToken[];
  abstract expressionNumberText(value: Rational): string;
  abstract functionLabel(name: string): string;
  abstract renderExpressionTokens(tokens: SciToken[], withEquals: boolean): ExpressionToken[];
  abstract expressionText(tokens: SciToken[], withEquals: boolean): string;
  abstract programmerPrimary(): string;
  abstract programmerDisplays(): { hex: string; dec: string; oct: string; bin: string };
  abstract programmerValue(): bigint;
  abstract parseProgrammerInput(input: string): bigint;
  abstract maskValue(value: bigint): bigint;
  abstract signedProgrammerValue(masked: bigint): bigint;
  abstract updateBinaryDigits(): void;
  abstract send(command: CalculatorCommand): void;
  abstract sendStandard(command: CalculatorCommand): void;
  abstract sendScientific(command: CalculatorCommand): void;
  abstract sendProgrammer(command: CalculatorCommand): void;
  abstract typeDigits(digit: string): void;
  abstract maxProgrammerDigits(): number;
  abstract typeDecimal(): void;
  abstract toggleSign(): void;
  abstract toggleProgrammerSign(): void;
  abstract backspace(): void;
  abstract resetExpression(): void;
  abstract resetAll(): void;
  abstract setImmediateValue(value: Rational): void;
  abstract applyStandardBinary(command: number): void;
  abstract currentStandardOperand(): Rational | null;
  abstract standardEquals(): void;
  abstract applyStandardPercent(): void;
  abstract pushScientificOperator(command: number): void;
  abstract pushPercent(): void;
  abstract lastNumberValue(): Rational | null;
  abstract commitInputToken(): void;
  abstract scientificEquals(): void;
  abstract applyUnary(command: number, scientific: boolean): void;
  abstract applyScientificUnary(fn: string, command: number): void;
  abstract lastOperandStart(): number;
  abstract evaluateTokenGroup(group: SciToken[]): Rational | null;
  abstract applyStandardUnary(fn: string, command: number): void;
  abstract recordStandardHistory(result: Rational): void;
  abstract unaryName(command: number): string | null;
  abstract evaluateUnary(value: Rational, name: string): Rational;
  abstract guardResult(value: Rational): Rational;
  abstract evaluateUnaryValue(value: Rational, name: string): Rational;
  abstract evaluateBinary(left: Rational, right: Rational, op: string): Rational | null;
  abstract evaluateBinaryValue(left: Rational, right: Rational, op: string): Rational;
  abstract failFromError(error: unknown): void;
  abstract recordHistory(result: Rational, expressionOverride?: string): void;
  abstract standardExpression(result: Rational): string;
  abstract insertConstant(value: Rational): void;
  abstract randomValue(): Rational;
  abstract parseTokens(tokens: SciToken[]): AstNode | null;
  abstract evaluateAst(node: AstNode): Rational;
  abstract evaluateBinaryUnchecked(left: Rational, right: Rational, op: string): Rational;
  abstract evaluateBinaryUncheckedValue(left: Rational, right: Rational, op: string): Rational;
  abstract applyProgrammerBinary(command: number): void;
  abstract programmerEquals(): void;
  abstract programmerTokenText(value: bigint): string;
  abstract applyProgrammerNot(): void;
  abstract evaluateProgrammerBinary(left: bigint, right: bigint, op: string): bigint;
  abstract rotateProgrammer(direction: 1 | -1, carry: boolean): void;
  abstract setRadix(radix: Radix): void;
  abstract setWordSize(wordSize: WordSize): void;
  abstract toggleBit(bit: number): void;
  abstract getHistory(): HistoryEntry[];
  abstract clearHistory(mode?: CalculatorMode): void;
  abstract recallHistory(index: number): void;
  abstract removeHistoryEntry(id: string): void;
  abstract rememberMemory(): void;
  abstract recallMemory(index?: number): void;
  abstract addMemory(index?: number): void;
  abstract subtractMemory(index?: number): void;
  abstract clearMemory(index?: number): void;
  abstract currentMemoryValue(): Rational | null;
  abstract setAngleMode(mode: AngleMode): void;
  abstract snapshot(): EngineSnapshot;
  abstract restore(snapshot: EngineSnapshot): void;
}
