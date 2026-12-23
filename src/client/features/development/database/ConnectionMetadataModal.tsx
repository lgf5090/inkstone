import type { Dispatch, SetStateAction } from 'react'
import type { DatabaseConnectionView } from '@shared/development/database/types'
import { cn } from '../../../lib/cn'
import { t } from '../../../lib/i18n'
import { Button } from '../../../components/primitives'
import { Field, Input } from '../../../components/form'
import { Modal } from '../../../components/overlay'
import { CONNECTION_COLORS, CONNECTION_ENVIRONMENT_MAX_CHARS, CONNECTION_GROUP_MAX_CHARS, metadataFor, readConnectionMetadata, type ConnectionMetadataMap } from './connection-metadata'
import { CONNECTION_COLOR_LABEL, type ConnectionMetadataDraft } from './studio-sidebar-support'

export function metadataDraftFor(connection: DatabaseConnectionView, map: ConnectionMetadataMap): ConnectionMetadataDraft {
  const metadata = metadataFor(connection, map)
  return { connection, group: metadata.group, color: metadata.color, environment: metadata.environment }
}

export function ConnectionMetadataModal({ draft, onChange, onClose, onSave }: {
  draft: ConnectionMetadataDraft | null
  onChange: Dispatch<SetStateAction<ConnectionMetadataDraft | null>>
  onClose: () => void
  onSave: () => void
}) {
  const health = draft ? readConnectionMetadata()[draft.connection.id]?.health ?? null : null
  const history = health?.history ?? []
  return (
    <Modal
      open={draft !== null}
      onClose={onClose}
      title={`${t('common.settings')} · ${draft?.connection.name ?? ''}`}
      width={420}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>{t('common.cancel')}</Button>
          <Button size="sm" onClick={onSave}>{t('common.save')}</Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label={t('development.database.connection.group')} hint={t('development.database.connection.group_placeholder')}>
          <Input
            aria-label={t('development.database.connection.group')}
            value={draft?.group ?? ''}
            onChange={(event) => onChange((current) => current ? { ...current, group: event.target.value } : current)}
            maxLength={CONNECTION_GROUP_MAX_CHARS}
            placeholder={t('development.database.connection.group_placeholder')}
          />
        </Field>
        <Field label={t('development.database.connection.environment')} hint={t('development.database.connection.environment_placeholder')}>
          <Input
            aria-label={t('development.database.connection.environment')}
            value={draft?.environment ?? ''}
            onChange={(event) => onChange((current) => current ? { ...current, environment: event.target.value } : current)}
            maxLength={CONNECTION_ENVIRONMENT_MAX_CHARS}
            placeholder={t('development.database.connection.environment_placeholder')}
          />
        </Field>
        <div role="group" aria-label={t('development.database.connection.color')} className="flex items-center gap-2">
          {CONNECTION_COLORS.map((color) => (
            <button
              key={color}
              type="button"
              aria-label={t(CONNECTION_COLOR_LABEL[color])}
              aria-pressed={draft?.color === color}
              title={t(CONNECTION_COLOR_LABEL[color])}
              onClick={() => onChange((current) => current ? { ...current, color } : current)}
              className={cn(
                'size-8 rounded-full border-2 border-[var(--bg-overlay)] ring-1 ring-[var(--border-default)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]',
                draft?.color === color && 'ring-2 ring-[var(--accent)]',
              )}
              style={{ backgroundColor: `var(--${color})` }}
            />
          ))}
        </div>
        {history.length > 0 && (
          <div aria-label={t('development.database.connection.health_history')} className="border-t border-[var(--border-subtle)] pt-3">
            <p className="mb-1.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {t('development.database.connection.health_history')} · {Math.round((history.filter((point) => point.ok).length / history.length) * 100)}%
            </p>
            <div className="flex items-end gap-0.5">
              {history.map((point) => (
                <span
                  key={point.at}
                  title={`${new Date(point.at).toLocaleTimeString()}${point.latencyMs === null ? '' : ` · ${point.latencyMs}${t('development.database.query.ms')}`}`}
                  className="h-4 min-w-1 flex-1 rounded-[var(--r-xs)]"
                  style={{ backgroundColor: point.ok ? 'var(--success)' : 'var(--danger)', opacity: point.ok ? 0.75 : 0.9 }}
                />
              ))}
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}
