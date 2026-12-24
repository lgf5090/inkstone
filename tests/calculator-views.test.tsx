// @vitest-environment jsdom
import { act } from 'react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement } from '../src/client/lib/test-render'
import { CalculatorEngine } from '@shared/tools/calculator/engine/calc-engine'
import { CMD } from '@shared/tools/calculator/contract'
import { CalcDisplay } from '../src/client/features/tools/calculator/components/CalcDisplay'
import { HistoryPanel } from '../src/client/features/tools/calculator/components/HistoryPanel'
import { ScientificPad } from '../src/client/features/tools/calculator/components/ScientificPad'
import { ProgrammerView } from '../src/client/features/tools/calculator/views/ProgrammerView'

const noop = () => {}

function keyByLabel(container: HTMLElement, label: string): HTMLElement {
  const button = [...container.querySelectorAll('button')].find((node) => node.getAttribute('aria-label') === label)
  expect(button, `button labelled ${label}`).toBeTruthy()
  return button as HTMLElement
}

describe('calculator views', () => {
  beforeAll(async () => {
    await initI18n()
    installTestGlobals()
  })

  it('renders expression tokens as plain text and only alerts on errors', () => {
    const engine = new CalculatorEngine()
    const base = engine.getState()
    const display = {
      ...base,
      expressionTokens: [
        { text: '1', commandIndex: 0, type: 'operand' as const, editable: true },
        { text: '+', commandIndex: 1, type: 'operator' as const, editable: true },
      ],
      parenthesisCount: 1,
    }
    const view = renderElement(
      <CalcDisplay
        display={display}
        historyOpen={false}
        memoryOpen={false}
        onToggleMemory={noop}
        onCopy={noop}
        onPaste={noop}
        onMemoryClear={noop}
        onMemoryRecall={noop}
        onMemoryAdd={noop}
        onMemorySubtract={noop}
        onMemoryStore={noop}
      />,
    )
    expect(view.container.innerHTML).not.toContain('disabled=""')
    expect(view.container.querySelectorAll('button').length).toBeGreaterThan(0)
    const section = view.container.querySelector('section')!
    expect(section.querySelector('[role="status"]')).toBeNull()
    expect(section.querySelector('[role="alert"]')).toBeNull()
    view.unmount()

    const errorView = renderElement(
      <CalcDisplay
        display={{ ...base, primary: 'divide_by_zero', isError: true }}
        historyOpen={false}
        memoryOpen={false}
        onToggleMemory={noop}
        onCopy={noop}
        onPaste={noop}
        onMemoryClear={noop}
        onMemoryRecall={noop}
        onMemoryAdd={noop}
        onMemorySubtract={noop}
        onMemoryStore={noop}
      />,
    )
    const alert = errorView.container.querySelector('[role="alert"]')
    expect(alert?.textContent).toBe(t('tools.calculator.error.divide_by_zero'))
    expect(alert?.getAttribute('aria-live')).toBe('assertive')
    errorView.unmount()
  })

  it('keeps history delete controls visible and touch-sized', () => {
    const onDelete = vi.fn()
    const view = renderElement(
      <HistoryPanel
        entries={[{
          id: 'h1',
          mode: 'standard',
          expression: '1 + 1 =',
          result: '2',
          tokens: [],
          commands: [],
          radix: 10,
          createdAt: 1,
        }]}
        onRecall={noop}
        onDelete={onDelete}
        onClear={noop}
      />,
    )
    const button = keyByLabel(view.container, t('tools.calculator.common.delete'))
    expect(button.className).toContain('min-h-11')
    expect(button.className).toContain('min-w-11')
    expect(button.className).not.toContain('opacity-0')
    act(() => { button.click() })
    expect(onDelete).toHaveBeenCalledWith('h1')
    view.unmount()
  })

  it('updates scientific key labels with shift and hyp', () => {
    const onCommand = vi.fn()
    const view = renderElement(
      <ScientificPad onCommand={onCommand} shift={false} hyp={false} onToggleShift={noop} onToggleHyp={noop} fToE={false} />,
    )
    expect(keyByLabel(view.container, t('tools.calculator.scientific.sin'))).toBeTruthy()
    view.rerender(<ScientificPad onCommand={onCommand} shift hyp={false} onToggleShift={noop} onToggleHyp={noop} fToE={false} />)
    const inverse = keyByLabel(view.container, t('tools.calculator.scientific.asin'))
    act(() => { inverse.click() })
    expect(onCommand).toHaveBeenCalledWith(CMD.asin)
    view.rerender(<ScientificPad onCommand={onCommand} shift={false} hyp onToggleShift={noop} onToggleHyp={noop} fToE={false} />)
    expect(keyByLabel(view.container, t('tools.calculator.scientific.sinh'))).toBeTruthy()
    view.rerender(<ScientificPad onCommand={onCommand} shift hyp onToggleShift={noop} onToggleHyp={noop} fToE={false} />)
    expect(keyByLabel(view.container, t('tools.calculator.scientific.asinh'))).toBeTruthy()
    view.unmount()
  })

  it('removes unsupported parenthesis and history controls from programmer view', () => {
    const view = renderElement(<ProgrammerView />)
    expect(() => keyByLabel(view.container, t('tools.calculator.scientific.open_paren'))).toThrow()
    expect(() => keyByLabel(view.container, t('tools.calculator.scientific.close_paren'))).toThrow()
    expect([...view.container.querySelectorAll('button')].some((node) => node.getAttribute('aria-label') === t('tools.calculator.common.history'))).toBe(false)
    view.unmount()
  })
})
