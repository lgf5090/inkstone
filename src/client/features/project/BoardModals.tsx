
import type { ProjectActivityEntry, ProjectCard } from '@shared/project/model'
import type { SkinTone } from '@shared/types'
import { t } from '../../lib/i18n'
import { Button } from '../../components/primitives'
import { Modal } from '../../components/overlay'
import { LoadingBlock } from '../../components/feedback'
import { EmojiPicker } from "@/features/emoji/EmojiPicker"
import { randomProjectIcon } from './project-icon'
import { ACTIVITY_VERB, formatActivityValue } from './board-page-helpers'

export function BoardIconModal({ tone, onTone, onClose, onPick }: {
  tone: SkinTone
  onTone: (tone: SkinTone) => void
  onClose: () => void
  onPick: (glyph: string) => void
}) {
  return (
        <Modal open onClose={onClose} title={t('project.board.change_icon')} width={420}>
          <div className="space-y-2">
            <EmojiPicker tone={tone} onTone={onTone} onInsert={(glyph) => onPick(glyph)} />
            <div className="flex gap-2">
              <Button size="sm" onClick={() => { void randomProjectIcon().then((glyph) => onPick(glyph)) }}>{t('project.board.random_icon')}</Button>
              <Button size="sm" variant="ghost" onClick={() => { onPick('') }}>{t('project.board.remove_icon')}</Button>
            </div>
          </div>
        </Modal>
  )
}

export function BoardActivityModal({ status, activity, cards, locale, onClose, onRetry }: {
  status: 'idle' | 'loading' | 'ready' | 'error'
  activity: ProjectActivityEntry[]
  cards: ProjectCard[]
  locale: string
  onClose: () => void
  onRetry: () => void
}) {
  return (
        <Modal open onClose={onClose} title={t('project.board.activity')} width={480}>
          {status === 'loading'
            ? <LoadingBlock />
            : status === 'error'
              ? (
                  <div role="alert" className="flex flex-wrap items-center gap-2 text-[length:var(--text-12)] text-[var(--danger)]">
                    {t('project.boards.load_failed')}
                    <Button size="sm" variant="ghost" onClick={onRetry}>{t('project.common.retry')}</Button>
                  </div>
                )
              : (
                <ul className="space-y-2">
                  {activity.map((entry) => {
                    const verb = ACTIVITY_VERB[entry.type]
                    const target = cards.find((card) => card.id === entry.targetId)
                    return (
                      <li key={entry.id} className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
                        <span className="text-[var(--text-tertiary)]">{new Date(entry.createdAt).toLocaleString(locale)}</span> — {verb
                          ? `${t(verb)}${target ? ` ${target.title || t('project.board.untitled_card')}` : ''}`
                          : entry.summary}
                        {entry.changes?.map((change, index) => (
                          <p key={`${change.entity}:${change.entityId}:${change.field}:${index}`} className="mt-1 break-words pl-3 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                            <code>{change.field}</code>: {formatActivityValue(change.oldValue)} → {formatActivityValue(change.newValue)}
                          </p>
                        ))}
                      </li>
                    )
                  })}
                  {activity.length === 0 && <li className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('project.value.empty')}</li>}
                </ul>
              )}
        </Modal>
  )
}
