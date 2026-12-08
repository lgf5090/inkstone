import { Textarea } from '../../../../components/form'

/**
 * The script editor field behind the pre-request, tests and description tabs.
 *
 * Three tabs rendered the same hint-plus-textarea block with the same spell-check and font choices;
 * one component keeps them identical and gives the editor a single place to grow.
 */
export function ScriptField({
  value,
  onChange,
  hint,
  label,
  placeholder,
}: {
  value: string
  onChange: (value: string) => void
  hint: string
  label: string
  placeholder?: string
}) {
  return (
    <div className="space-y-2">
      <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{hint}</p>
      <Textarea
        value={value}
        placeholder={placeholder}
        aria-label={label}
        spellCheck={false}
        className="min-h-[220px] resize-y font-mono text-[length:var(--text-12)]"
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  )
}
