import { type ReactElement } from 'react'
import { Archive, type LucideIcon } from 'lucide-react'
import type { ProjectBoardMember, ProjectCard, ProjectContent, ProjectPeople, ProjectProperty } from '@shared/project/model'

import { t } from '../../lib/i18n'

import type { UndoCommand } from './undo'

export interface CardDialogProps {
  card: ProjectCard
  properties: ProjectProperty[]
  members: ProjectBoardMember[]
  people: ProjectPeople
  contents: ProjectContent[]
  siblings: ProjectCard[]
  canEdit: boolean
  detailTruncated?: boolean
  onClose: () => void
  onUpdated: (card: ProjectCard) => void
  onRefresh: () => void
  onDelete: (id: string) => void
  onOpenCard?: (id: string) => void
  onPatchCard?: (id: string, patch: Record<string, unknown>) => Promise<ProjectCard | void>
  onCommand?: (command: UndoCommand) => void
}

export function SectionHeading({ icon: Icon, label }: { icon: LucideIcon, label: string }): ReactElement {
  return (
    <h3 className="flex items-center gap-1.5 text-[length:var(--text-12)] font-semibold text-[var(--text-secondary)]">
      <Icon size={13} aria-hidden="true" />{label}
    </h3>
  )
}

export function ArchivedFile(): ReactElement {
  return (
    <p className="flex items-center gap-1 rounded-[var(--r-sm)] bg-[var(--bg-sunken)] px-2 py-1 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
      <Archive size={13} aria-hidden="true" />{t('project.card.archived_file')}
    </p>
  )
}

