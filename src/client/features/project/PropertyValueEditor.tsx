import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import type { ProjectBoardMember, ProjectCard, ProjectPeople, ProjectProperty } from '@shared/project/model'
import { projectMultiValueIds, projectPersonLabel } from '@shared/project/model'
import { moveProjectDateValue, parseProjectDateValue, projectInputToStamp, projectStampToInput, projectTimeZoneName } from '@shared/project/date'
import { projectPropertyDisplayText } from '@shared/project/view-eval'
import type { ProjectRelationOption } from '@shared/project/relation'
import { parseProjectRelationIds, serializeProjectRelationIds } from '@shared/project/relation'
import { t, useLocale } from '../../lib/i18n'
import { Avatar, Button } from '../../components/primitives'
import { Checkbox, commitOnEnter, Input } from '../../components/form'
import { isImeComposing } from '../../lib/ime'
import { SelectMenu } from '../../components/select-menu'
import { useSession } from '../../store/session'
import { optionDot } from './CardBadges'
import { DatePicker } from '../../components/date-picker'
import { fetchRelationCards } from './api'

interface PropertyValueEditorProps {
  property: ProjectProperty
  value: string
  members: ProjectBoardMember[]
  disabled: boolean
  onChange: (value: string | null) => void
  /** The four server-stamped types live on the card, not in `values`, so they need the card to read. */
  card?: ProjectCard
  /** Called when the reader is finished, whether or not the value changed, so an editor can close. */
  onDone?: () => void
  people?: ProjectPeople
}

function readDateFrom(value: string): string {
  const parsed = parseProjectDateValue(value)
  if (parsed?.from === undefined) return ''
  return projectStampToInput(parsed.from, parsed.includeTime === true, parsed.timeZone)
}

function RelationPicker({ targetBoardId, multiple, selected, disabled, label, onChange }: {
  targetBoardId: string
  multiple: boolean
  selected: string[]
  disabled: boolean
  label: string
  onChange: (ids: string[]) => void
}): ReactElement {
  const [options, setOptions] = useState<ProjectRelationOption[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let alive = true
    setLoading(true)
    setError(false)
    fetchRelationCards(targetBoardId)
      .then((cards) => { if (alive) setOptions(cards) })
      .catch(() => { if (alive) setError(true) })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [targetBoardId, attempt])
  if (loading) return <span role="status" className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('project.relation.loading')}</span>
  if (error) return (
    <span role="alert" className="flex flex-wrap items-center gap-2 text-[length:var(--text-12)] text-[var(--danger)]">
      {t('project.common.load_failed')}
      <Button size="sm" variant="ghost" onClick={() => setAttempt((current) => current + 1)}>{t('project.common.retry')}</Button>
    </span>
  )
  if (options === null) return <span className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('project.relation.no_access')}</span>
  if (!options.length) return <span className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('project.relation.empty')}</span>
  if (multiple) {
    return (
      <div className="flex flex-wrap gap-2">
        {options.map((option) => (
          <Checkbox
            key={option.id}
            label={option.title}
            checked={selected.includes(option.id)}
            disabled={disabled}
            onChange={(checked) => {
              const next = checked ? [...selected, option.id] : selected.filter((id) => id !== option.id)
              onChange(next)
            }}
          />
        ))}
      </div>
    )
  }
  return (
    <SelectMenu
      className="w-full"
      value={selected[0] ?? ''}
      disabled={disabled}
      label={label}
      onChange={(next) => onChange(next ? [next] : [])}
      options={[{ value: '', label: t('project.value.empty') }, ...options.map((option) => ({ value: option.id, label: option.title }))]}
    />
  )
}

export function PropertyValueEditor({ property, value, members, disabled, onChange, card, onDone, people }: PropertyValueEditorProps): ReactElement {
  const [draft, setDraft] = useState(value)
  const draftRevision = useRef(0)
  useEffect(() => {
    if (value === draft) draftRevision.current = 0
    else if (draftRevision.current === 0) setDraft(value)
  }, [value, draft])
  const self = useSession((state) => state.user)
  const locale = useLocale()

  /** The roster plus the reader: an open board lets an editor assign themselves before they join. */
  const directory = useMemo<ProjectPeople>(() => {
    if (!self || people?.[self.id]) return people ?? {}
    return { ...people, [self.id]: { id: self.id, name: self.name, avatarUrl: self.avatarUrl } }
  }, [people, self])
  const candidates = useMemo(() => {
    const ids = members.map((member) => member.userId)
    if (self && !ids.includes(self.id)) ids.push(self.id)
    return ids
  }, [members, self])

  const personFace = (userId: string): ReactElement => (
    <span className="flex min-w-0 items-center gap-1.5">
      <Avatar src={directory[userId]?.avatarUrl} name={projectPersonLabel(directory, userId)} size={18} />
      <span className="truncate">{projectPersonLabel(directory, userId)}</span>
    </span>
  )

  // An unchanged value still ends the edit: without this, Enter and blur on a cell the reader only
  // looked at left the editor open with no way out.
  const commitText = () => {
    if (draft !== value) onChange(draft === '' ? null : draft)
    else onDone?.()
  }

  switch (property.type) {
    case 'select':
      return (
        <SelectMenu className="w-full" value={value} disabled={disabled} label={property.name} onChange={(next) => onChange(next === '' ? null : next)} options={[{ value: '', label: t('project.value.empty') }, ...property.options.map((option) => ({ value: option.id, label: option.value, icon: optionDot(option.color) }))]} />
      )
    case 'multiSelect': {
      const selected = projectMultiValueIds(value)
      return (
        <div className="flex flex-wrap gap-2">
          {property.options.map((option) => (
            <Checkbox
              key={option.id}
              label={option.value}
              checked={selected.includes(option.id)}
              disabled={disabled}
              onChange={(checked) => {
                const next = checked ? [...selected, option.id] : selected.filter((id) => id !== option.id)
                onChange(next.length ? JSON.stringify(next) : null)
              }}
            />
          ))}
        </div>
      )
    }
    case 'multiPerson': {
      const selected = projectMultiValueIds(value)
      return (
        <div className="flex flex-wrap gap-2">
          {candidates.length === 0 && <span className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('project.value.empty')}</span>}
          {candidates.map((userId) => (
            <Checkbox
              key={userId}
              label={personFace(userId)}
              checked={selected.includes(userId)}
              disabled={disabled}
              onChange={(checked) => {
                const next = checked ? [...selected, userId] : selected.filter((id) => id !== userId)
                onChange(next.length ? JSON.stringify(next) : null)
              }}
            />
          ))}
        </div>
      )
    }
    case 'checkbox':
      return <Checkbox ariaLabel={property.name} checked={value === 'true'} disabled={disabled} onChange={(checked) => onChange(checked ? 'true' : 'false')} />
    case 'date':
      return (
        <DatePicker
          className="w-full"
          label={property.name}
          value={readDateFrom(value)}
          onChange={(raw) => {
            const current = parseProjectDateValue(value)
            const timeZone = current?.timeZone ?? projectTimeZoneName()
            const from = raw ? projectInputToStamp(raw, current?.includeTime === true, timeZone) : null
            if (from === null) { onChange(null); return }
            const next = moveProjectDateValue(current ?? {}, from)
            next.timeZone ??= timeZone
            onChange(JSON.stringify(next))
          }}
        />
      )
    case 'person':
      return (
        <SelectMenu className="w-full" value={value} disabled={disabled} label={property.name} onChange={(next) => onChange(next === '' ? null : next)} options={[{ value: '', label: t('project.value.empty') }, ...candidates.map((userId) => ({ value: userId, label: projectPersonLabel(directory, userId), icon: <Avatar src={directory[userId]?.avatarUrl} name={projectPersonLabel(directory, userId)} size={18} /> }))]} />
      )
    case 'relation':
      return (
        <RelationPicker
          targetBoardId={property.config?.targetBoardId ?? ''}
          multiple={property.config?.multiple === true}
          selected={parseProjectRelationIds(value)}
          disabled={disabled}
          label={property.name}
          onChange={(ids) => onChange(serializeProjectRelationIds(ids))}
        />
      )
    case 'formula':
    case 'rollup': {
      const error = card?.valueErrors?.[property.id]
      return <span role={error ? 'alert' : undefined} className="text-[length:var(--text-12)] text-[var(--text-secondary)] tabular">{error ? `#${error}` : value || t('project.value.empty')}</span>
    }
    case 'createdBy':
    case 'updatedBy':
    case 'createdTime':
    case 'updatedTime':
      return <span className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{(card ? projectPropertyDisplayText(card, property, directory, locale) : value) || t('project.value.empty')}</span>
    default:
      return (
        <Input
          className="w-full"
          value={draft}
          disabled={disabled}
          aria-label={property.name}
          inputMode={property.type === 'number' || property.type === 'estimate' ? 'decimal' : undefined}
          onChange={(event) => { draftRevision.current += 1; setDraft(event.target.value) }}
          onBlur={commitText}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && !isImeComposing(event)) { event.preventDefault(); onDone?.(); return }
            commitOnEnter(event, commitText)
          }}
        />
      )
  }
}
