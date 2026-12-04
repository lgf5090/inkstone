import { useEffect, useState } from 'react'
import type { AddressRecord } from '@shared/tools/address/types'
import {
  ADDRESS_FIELD_DEFINITIONS,
  ADDRESS_FIELD_GROUP_LABELS,
} from '@shared/tools/address/fields'
import { ADDRESS_FIELD_GROUPS } from '@shared/tools/address/constants'
import { Button } from '../../../../components/primitives'
import { Input } from '../../../../components/form'
import { Modal } from '../../../../components/overlay'
import { t } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { addressApi } from '../api'
import { FieldRow } from './FieldRow'

export function AddressDetailModal({
  open,
  record,
  onClose,
  onUpdated,
  onShare,
}: {
  open: boolean
  record: AddressRecord | null
  onClose: () => void
  onUpdated: (record: AddressRecord) => void
  onShare: (record: AddressRecord) => void
}) {
  const [label, setLabel] = useState('')
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)

  useEffect(() => {
    if (!record) return
    setLabel(record.label)
    setNote(record.note)
    setError(false)
  }, [record])

  if (!record) return null

  const save = async () => {
    setSaving(true)
    setError(false)
    try {
      const updated = await addressApi.updateRecord(record.id, { label, note })
      onUpdated(updated)
      useUi.getState().toast({ title: t('tools.address.toast.record_saved'), tone: 'success' })
      onClose()
    } catch {
      setError(true)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('tools.address.record.detail_title')}
      width={680}
      footer={
        <>
          <Button variant="secondary" onClick={() => onShare(record)}>
            {t('tools.address.generator.share')}
          </Button>
          <Button variant="secondary" onClick={onClose}>
            {t('tools.address.record.cancel')}
          </Button>
          <Button variant="primary" onClick={() => void save()} loading={saving}>
            {t('tools.address.record.confirm')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <span className="mb-1 block text-[length:var(--text-12)] text-[var(--text-secondary)]">
              {t('tools.address.record.label')}
            </span>
            <Input value={label} onChange={(event) => setLabel(event.target.value)} maxLength={80} />
          </div>
          <div>
            <span className="mb-1 block text-[length:var(--text-12)] text-[var(--text-secondary)]">
              {t('tools.address.record.note')}
            </span>
            <Input
              value={note}
              onChange={(event) => setNote(event.target.value)}
              maxLength={500}
              placeholder={t('tools.address.record.note_placeholder')}
            />
          </div>
        </div>

        {error && (
          <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">
            {t('tools.address.errors.save_failed')}
          </p>
        )}

        <div className="max-h-[55vh] space-y-4 overflow-y-auto pr-1">
          {ADDRESS_FIELD_GROUPS.map((group) => {
            const fields = ADDRESS_FIELD_DEFINITIONS.filter((field) => field.group === group)
            if (fields.length === 0) return null
            return (
              <section key={group}>
                <h3 className="mb-1 text-[length:var(--text-11)] font-semibold tracking-[0.06em] text-[var(--text-quaternary)]">
                  {t(ADDRESS_FIELD_GROUP_LABELS[group])}
                </h3>
                <dl className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3">
                  {fields.map((field) => {
                    const raw = String(record.data[field.key] ?? '')
                    const value =
                      field.key === 'gender'
                        ? raw === 'male'
                          ? t('tools.address.gender.male')
                          : t('tools.address.gender.female')
                        : raw
                    return (
                      <FieldRow
                        key={field.key}
                        label={t(field.labelKey)}
                        value={value}
                        sensitive={field.sensitive}
                        multiline={field.key === 'fullAddress'}
                        compact
                      />
                    )
                  })}
                </dl>
              </section>
            )
          })}
        </div>
      </div>
    </Modal>
  )
}
