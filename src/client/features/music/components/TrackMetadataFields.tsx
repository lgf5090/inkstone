/** Shared structured-tag inputs for the single-track and batch edit dialogs. */
import type { ReactElement } from 'react'
import { Input } from '../../../components/form'
import { musicText } from './labels'
import type { StructuredMetadataValues } from '../metadata-fields'

export function TrackMetadataFields({
  idPrefix,
  values,
  onChange,
  disabled,
  keepExisting = false,
}: {
  idPrefix: string
  values: StructuredMetadataValues
  onChange: (next: StructuredMetadataValues) => void
  disabled: boolean
  keepExisting?: boolean
}): ReactElement {
  const placeholder = keepExisting ? musicText('music.batch_edit.keep_value') : undefined
  const update = (field: keyof StructuredMetadataValues, value: string): void => {
    onChange({ ...values, [field]: value })
  }
  const textField = (
    field: keyof Pick<StructuredMetadataValues, 'albumArtist' | 'genre' | 'composer'>,
    labelKey: 'music.edit.album_artist_label' | 'music.edit.genre_label' | 'music.edit.composer_label',
    maxLength: number,
  ): ReactElement => (
    <div className="flex flex-col gap-[var(--sp-1)]">
      <label htmlFor={`${idPrefix}-${field}`} className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
        {musicText(labelKey)}
      </label>
      <Input
        id={`${idPrefix}-${field}`}
        value={values[field]}
        maxLength={maxLength}
        disabled={disabled}
        placeholder={placeholder}
        onChange={(event) => update(field, event.target.value)}
      />
    </div>
  )
  const numberField = (
    field: keyof Pick<StructuredMetadataValues, 'discNo' | 'trackNo' | 'year' | 'rating'>,
    labelKey: 'music.edit.disc_label' | 'music.edit.track_no_label' | 'music.edit.year_label' | 'music.edit.rating_label',
    max: number,
  ): ReactElement => (
    <div className="flex flex-col gap-[var(--sp-1)]">
      <label htmlFor={`${idPrefix}-${field}`} className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
        {musicText(labelKey)}
      </label>
      <Input
        id={`${idPrefix}-${field}`}
        type="number"
        min={0}
        max={max}
        step={1}
        value={values[field]}
        disabled={disabled}
        placeholder={placeholder}
        onChange={(event) => update(field, event.target.value)}
      />
    </div>
  )
  return (
    <div className="grid gap-[var(--sp-2)] sm:grid-cols-2">
      {textField('albumArtist', 'music.edit.album_artist_label', 300)}
      {textField('genre', 'music.edit.genre_label', 120)}
      {numberField('year', 'music.edit.year_label', 9999)}
      {numberField('rating', 'music.edit.rating_label', 5)}
      {numberField('discNo', 'music.edit.disc_label', 999)}
      {numberField('trackNo', 'music.edit.track_no_label', 999)}
      <div className="sm:col-span-2">{textField('composer', 'music.edit.composer_label', 300)}</div>
    </div>
  )
}
