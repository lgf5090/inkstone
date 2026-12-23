import { Suspense, lazy, useEffect, useRef } from 'react'
import { LoadingBlock } from '../../../components/feedback'
import { useLocaleRepaint } from '../../../lib/i18n'
import { useSearch } from '../../../lib/app-history'
import { useToolsStore, calculatorViewFromSearch } from '../store'
import { useCalculatorStore } from './store'
import { useCalculatorKeyboard } from './lib/keyboard'
import { calcT } from './lib/calc-i18n'
import { StandardView } from './views/StandardView'
import { ScientificView } from './views/ScientificView'
import { ProgrammerView } from './views/ProgrammerView'

const DateView = lazy(() => import('./views/DateView').then((module) => ({ default: module.DateView })))
const UnitView = lazy(() => import('./views/UnitView').then((module) => ({ default: module.UnitView })))
const CurrencyView = lazy(() => import('./views/CurrencyView').then((module) => ({ default: module.CurrencyView })))
const GraphView = lazy(() => import('./views/GraphView').then((module) => ({ default: module.GraphView })))
const KinshipView = lazy(() => import('./views/KinshipView').then((module) => ({ default: module.KinshipView })))
const TextCalcView = lazy(() => import('./textcalc/TextCalcView').then((module) => ({ default: module.TextCalcView })))
const SettingsView = lazy(() => import('./views/SettingsView').then((module) => ({ default: module.SettingsView })))

function ViewRouter() {
  const view = useToolsStore((state) => state.activeCalculatorView)
  const setView = useCalculatorStore((state) => state.setView)

  useEffect(() => {
    setView(view)
  }, [view, setView])

  switch (view) {
    case 'scientific':
      return <ScientificView />
    case 'programmer':
      return <ProgrammerView />
    case 'date':
      return <DateView />
    case 'unit':
      return <UnitView />
    case 'currency':
      return <CurrencyView />
    case 'graph':
      return <GraphView />
    case 'kinship':
      return <KinshipView />
    case 'textcalc':
      return <TextCalcView />
    case 'settings':
      return <SettingsView />
    default:
      return <StandardView />
  }
}

export function CalculatorApp() {
  useLocaleRepaint()
  const ready = useCalculatorStore((state) => state.ready)
  const boot = useCalculatorStore((state) => state.boot)
  const flush = useCalculatorStore((state) => state.flush)
  const syncing = useCalculatorStore((state) => state.syncing)
  const syncError = useCalculatorStore((state) => state.syncError)
  const retrySync = useCalculatorStore((state) => state.retrySync)
  const booted = useRef(false)
  const initialView = useRef(useToolsStore.getState().activeCalculatorView)
  const view = useToolsStore((state) => state.activeCalculatorView)
  const search = useSearch()
  useCalculatorKeyboard(view)

  useEffect(() => {
    const fromSearch = calculatorViewFromSearch(search)
    if (fromSearch && fromSearch !== useToolsStore.getState().activeCalculatorView) {
      useToolsStore.getState().setActiveCalculatorView(fromSearch)
    }
  }, [search])

  useEffect(() => {
    if (booted.current) return
    booted.current = true
    void boot().then(() => {
      const settings = useCalculatorStore.getState().settings
      if (settings.defaultView && settings.defaultView !== 'settings' && !useToolsStore.getState().calculatorViewChosen && useToolsStore.getState().activeCalculatorView === initialView.current) {
        useToolsStore.getState().setActiveCalculatorView(settings.defaultView)
      }
    })
  }, [boot])

  useEffect(() => {
    const onHide = () => flush()
    window.addEventListener('pagehide', onHide)
    return () => {
      window.removeEventListener('pagehide', onHide)
      flush()
    }
  }, [flush])

  return (
    <div
      data-testid="calculator-app-root"
      className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-base)]"
    >
      {syncError && (
        <div role="alert" className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--danger-soft)] px-3 py-2 text-[length:var(--text-12)] text-[var(--danger)]">
          <span>{syncError}</span>
          <button
            type="button"
            onClick={() => { void retrySync() }}
            className="min-h-11 shrink-0 rounded-[var(--r-sm)] px-3 font-medium underline-offset-2 hover:underline"
          >
            {calcT('tools.calculator.common.retry')}
          </button>
        </div>
      )}
      {syncing && (
        <div role="status" className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-1.5 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
          {calcT('tools.calculator.common.loading')}
        </div>
      )}
      {ready ? (
        <Suspense fallback={<LoadingBlock />}>
          <ViewRouter />
        </Suspense>
      ) : (
        <LoadingBlock />
      )}
    </div>
  )
}
