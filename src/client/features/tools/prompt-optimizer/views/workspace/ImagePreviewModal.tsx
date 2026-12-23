/**
 * Preview dialog for prompts extracted from a reference image before they are applied.
 */
import { Badge, Button } from '../../../../../components/primitives'
import { Modal } from '../../../../../components/overlay'
import { t } from '../../../../../lib/i18n'
import type { ImagePromptPreview } from '../../store'
import { TemplateEditor } from '../../components/TemplateEditor'

export function ImagePreviewModal({ open, onClose, preview, draft, onDraftChange, onApply }: {
  open: boolean
  onClose: () => void
  preview: ImagePromptPreview | null
  draft: string
  onDraftChange: (value: string) => void
  onApply: () => void
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('tools.prompt_optimizer.image.preview_title')}
      width={780}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('tools.prompt_optimizer.common.cancel')}
          </Button>
          <Button variant="primary" disabled={!draft.trim()} onClick={onApply}>
            {t('tools.prompt_optimizer.image.apply')}
          </Button>
        </>
      )}
    >
      <div className="flex flex-col gap-2">
        <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
          {t('tools.prompt_optimizer.image.preview_hint')}
        </p>
        {preview && Object.keys(preview.variableDefaults).length > 0 && (
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {t('tools.prompt_optimizer.image.variable_defaults')}:
            </span>
            {Object.entries(preview.variableDefaults).map(([name, value]) => (
              <Badge key={name} tone="accent">{`{{${name}}} = ${value}`}</Badge>
            ))}
          </div>
        )}
        <TemplateEditor
          value={draft}
          onChange={onDraftChange}
          ariaLabel={t('tools.prompt_optimizer.image.preview_title')}
        />
      </div>
    </Modal>
  )
}
