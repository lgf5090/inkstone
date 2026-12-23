import type { CalculatorMessageKey } from '@shared/tools/calculator/types'
import { t } from '../../../../lib/i18n'

export type { CalculatorMessageKey }

export function calcT(
  key: CalculatorMessageKey,
  params?: Record<string, string | number | boolean | null | undefined>,
): string {
  return t(key, params)
}