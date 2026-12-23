import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import { t } from '../../../lib/i18n'
import { Button, IconButton } from '../../../components/primitives'
import { Input } from '../../../components/form'
import { MASK_TEXT, readMaskRules, writeMaskRules, type MaskRule } from './sensitive-columns'

export function MaskRulesSection() {
  const [rules, setRules] = useState<MaskRule[]>(() => readMaskRules())
  const [pattern, setPattern] = useState('')
  const [replacement, setReplacement] = useState(MASK_TEXT)
  const [error, setError] = useState<string | null>(null)

  const add = () => {
    const trimmed = pattern.trim()
    if (!trimmed) return
    try {
      new RegExp(trimmed, 'i')
    } catch {
      setError(t('development.database.mask.invalid_pattern'))
      return
    }
    const next = [...rules, { pattern: trimmed, replacement: replacement.trim() || MASK_TEXT }]
    writeMaskRules(next)
    setRules(readMaskRules())
    setPattern('')
    setError(null)
  }

  const remove = (index: number) => {
    const next = rules.filter((_, current) => current !== index)
    writeMaskRules(next)
    setRules(readMaskRules())
  }

  return (
    <section aria-label={t('development.database.mask.rules_title')} className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
      <h3 className="font-semibold text-[var(--text-primary)]">{t('development.database.mask.rules_title')}</h3>
      <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.mask.rules_hint')}</p>
      {rules.length > 0 && (
        <ul className="space-y-1">
          {rules.map((rule, index) => (
            <li key={`${rule.pattern}:${index}`} className="flex items-center gap-2 text-[length:var(--text-11)]">
              <code className="min-w-0 flex-1 truncate text-[var(--text-secondary)]">{rule.pattern}</code>
              <span className="text-[var(--text-tertiary)]">→ {rule.replacement}</span>
              <IconButton label={t('development.database.editor.delete')} size="xs" onClick={() => remove(index)}>
                <Trash2 size={12} />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); add() }}>
        <Input
          aria-label={t('development.database.mask.pattern')}
          placeholder={t('development.database.mask.pattern')}
          value={pattern}
          onChange={(event) => setPattern(event.target.value)}
          className="h-8 min-w-40 flex-1 text-[length:var(--text-11)]"
        />
        <Input
          aria-label={t('development.database.mask.replacement')}
          value={replacement}
          onChange={(event) => setReplacement(event.target.value)}
          className="h-8 w-24 text-[length:var(--text-11)]"
        />
        <Button type="submit" variant="secondary" size="sm">{t('development.database.mask.add_rule')}</Button>
      </form>
      {error && <p role="alert" className="text-[length:var(--text-11)] text-[var(--danger)]">{error}</p>}
    </section>
  )
}