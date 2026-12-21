export const SOFT_SOURCE_LINES: number
export const HARD_SOURCE_LINES: number

export interface SourceSizeEntry {
  path: string
  lines: number
}

export interface SourceSizeScan {
  checkedCount: number
  violations: SourceSizeEntry[]
  aboveSoftBudget: SourceSizeEntry[]
}

export declare function countSourceLines(text: string): number
export declare function isCheckedSource(relativePath: string): boolean
export declare function scanSourceSizes(root: string, limit?: number): SourceSizeScan