/**
 * Board activity trail (X-7) and card dependencies (X-3). Activity rows are append-only facts about
 * who changed what; the dependency graph is a set of directed 'blocks' edges with cycle detection so
 * a board can never deadlock itself. Both reuse tables created with the core schema.
 */
export type { ProjectActivityEntry, ProjectCardLink } from '@shared/project/model'
export { createCardFromTemplate, saveCardAsTemplate } from './card-templates'
export { listProjectActivity, recordProjectActivity } from './card-activity'
export { addCardLink, getCardTodoLink, linkCardTodo, listBoardLinks, listCardLinks, removeCardLink, unlinkCardTodo } from './card-links'
export { applyCardValueEffects, newlyAssignedPeople, readCardTodoLinks, syncCardCompletionToTodo, syncTodoCompletionToCard, type CardValueEffectContext } from './card-effects'