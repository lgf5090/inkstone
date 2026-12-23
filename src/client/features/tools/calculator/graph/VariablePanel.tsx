import { Slider } from '../../../../components/form'
import { NumericField } from '../components/NumericField'
import type { GraphVariable } from '@shared/tools/calculator/types'
import { calcT } from '../lib/calc-i18n'

export function VariablePanel({
  variables,
  onChange,
}: {
  variables: GraphVariable[]
  onChange: (name: string, patch: Partial<GraphVariable>) => void
}) {
  if (variables.length === 0) return null
  return (
    <section aria-label={calcT('tools.calculator.graph.variables')} className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
      <h2 className="mb-1.5 text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">{calcT('tools.calculator.graph.variables')}</h2>
      <div className="space-y-1.5">
        {variables.map((variable) => (
          <div key={variable.name} className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="w-5 shrink-0 font-mono text-[length:var(--text-13)] font-semibold text-[var(--accent-on-soft)]">{variable.name}</span>
              <Slider
                value={variable.value}
                min={variable.min}
                max={variable.max}
                step={variable.step}
                label={calcT('tools.calculator.graph.variable', { name: variable.name })}
                immediate
                onChange={(value) => onChange(variable.name, { value })}
                className="min-w-0 flex-1"
              />
              <NumericField
                value={variable.value}
                label={calcT('tools.calculator.graph.value')}
                validate={(value) => value >= variable.min && value <= variable.max}
                className="h-11 w-20 text-right text-[length:var(--text-12)] md:h-11"
                onCommit={(value) => onChange(variable.name, { value })}
              />
            </div>
            <details className="pl-7">
              <summary className="cursor-pointer text-[length:var(--text-11)] text-[var(--text-tertiary)]">{calcT('tools.calculator.graph.settings')}</summary>
              <div className="mt-1 grid grid-cols-3 gap-1.5">
                {(['min', 'max', 'step'] as const).map((key) => (
                  <label key={key} className="space-y-0.5">
                    <span className="block text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">{calcT(`tools.calculator.graph.${key}`)}</span>
                    <NumericField
                      value={variable[key]}
                      label={calcT(`tools.calculator.graph.${key}`)}
                      validate={(value) => {
                        if (!Number.isFinite(value)) return false
                        if (key === 'step') return value > 0
                        if (key === 'min') return value < variable.max
                        return value > variable.min
                      }}
                      className="h-11 text-[length:var(--text-12)] md:h-11"
                      onCommit={(value) => {
                        if (key === 'min') {
                          onChange(variable.name, {
                            min: value,
                            ...(variable.value < value ? { value } : {}),
                          })
                        } else if (key === 'max') {
                          onChange(variable.name, {
                            max: value,
                            ...(variable.value > value ? { value } : {}),
                          })
                        } else {
                          onChange(variable.name, { step: value })
                        }
                      }}
                    />
                  </label>
                ))}
              </div>
            </details>
          </div>
        ))}
      </div>
    </section>
  )
}
