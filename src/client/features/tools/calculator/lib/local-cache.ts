import { useSession } from '../../../../store/session'

const SNAPSHOT_PREFIX = 'inkstone.calculator.snapshot.'
const TEXT_CALC_PREFIX = 'inkstone.tools.textcalc.'
const LEGACY_SNAPSHOT_KEY = 'inkstone.calculator.snapshot'

function currentScope(): string {
  return useSession.getState().user?.id ?? 'guest'
}

export function calculatorSnapshotStorageKey(): string {
  return `${SNAPSHOT_PREFIX}${currentScope()}`
}

export function textCalcStorageKey(name: 'document' | 'settings' | 'history'): string {
  return `${TEXT_CALC_PREFIX}${currentScope()}.${name}`
}

export function removeLegacyCalculatorSnapshot(): void {
  try {
    localStorage.removeItem(LEGACY_SNAPSHOT_KEY)
  } catch { /* Removing the legacy snapshot is best-effort; a blocked storage must not block calculator startup. */ }
}

export function clearCalculatorLocalCaches(): void {
  try {
    const keys: string[] = []
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index)
      if (key && (key.startsWith(SNAPSHOT_PREFIX) || key.startsWith(TEXT_CALC_PREFIX))) keys.push(key)
    }
    for (const key of keys) localStorage.removeItem(key)
  } catch { /* Clearing calculator keys is best-effort; blocked or partial storage must not break sign-out. */ }
}