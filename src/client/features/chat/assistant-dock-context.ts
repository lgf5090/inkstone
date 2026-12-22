

import type { MessageKey } from '@shared/locales/en-US'
import type { AssistantDockSurface, AssistantPageContext } from '@shared/assistant'
import type { TodoAssistantContext } from '@shared/todos/assistant-context'
import type { EmailAssistantContext } from '@shared/email/assistant-context'
import type { NavAssistantContext } from '@shared/nav/assistant-context'
import type { DatabaseAssistantContext } from '@shared/development/database/assistant-context'
import type { MusicAssistantContext } from '@shared/music/assistant-context'
import type { InknoteAssistantContext } from '@shared/inknote/assistant-context'

import { t } from '../../lib/i18n'

export function twoDigits(value: number): string {
  return value.toString().padStart(2, '0')
}

/** The calendar's own label, since the month is the thing the reader is actually looking at. */
export function calendarLabel(now = new Date()): string {
  return t('assistant.dock.page_calendar', {
    year: String(now.getFullYear()),
    month: twoDigits(now.getMonth() + 1),
  })
}

/**
 * The generic page a built-in surface is showing, derived from the props the page already handed over.
 *
 * This is the half that needs no integration: the calendar page, the mailbox and the Studio already say
 * enough for "what is this page" to have an answer. A page that wants to say more passes `pageContext`
 * itself, and a page this panel has never heard of gets the same seam with no type of its own.
 */
export function derivePageContext(input: {
  surface: AssistantDockSurface
  subscription: { id: string, name: string } | null
  todo: TodoAssistantContext | null
  email: EmailAssistantContext | null
  nav: NavAssistantContext | null
  database: DatabaseAssistantContext | null
  music: MusicAssistantContext | null
  inknote: InknoteAssistantContext | null
  project: AssistantPageContext | null
}): AssistantPageContext | null {
  const { surface } = input
  if (surface === 'notebook') return null
  if (surface === 'project') return input.project
  if (surface === 'subscriptions') {
    return {
      surface,
      label: input.subscription?.name?.trim() || 'subscriptions',
      facts: input.subscription?.id ? [`plan id: ${input.subscription.id}`] : [],
    }
  }
  if (surface === 'todos') {
    const todo = input.todo
    const now = new Date()
    const label = todo?.view === 'calendar' ? calendarLabel(now) : todo ? todoLabel(todo) : 'todos'
    const facts = [
      todo ? `view: ${todo.view}` : '',
      todo?.view === 'calendar' ? `month: ${now.getFullYear()}-${twoDigits(now.getMonth() + 1)}` : '',
      todo?.listName ? `list: ${todo.listName}` : '',
      todo?.tagName ? `tag: ${todo.tagName}` : '',
      todo?.query ? `search: ${todo.query}` : '',
      todo?.taskTitle ? `open task: ${todo.taskTitle}` : '',
    ].filter(Boolean)
    return { surface, label, facts }
  }
  if (surface === 'email') {
    const email = input.email
    const label = email?.subject?.trim() || email?.sender?.trim() || email?.address?.trim() || 'email'
    const facts = [
      email?.sender ? `from: ${email.sender}` : '',
      email?.accountId ? `account id: ${email.accountId}` : '',
      email?.folderId ? `folder id: ${email.folderId}` : '',
    ].filter(Boolean)
    return { surface, label, facts }
  }
  if (surface === 'nav') {
    const nav = input.nav
    const label = nav?.query
      ? t('nav.ai.dock.context_search', { query: nav.query })
      : nav?.subcategoryName?.trim() || nav?.categoryName?.trim() || 'navigation'
    const facts = [
      nav?.categoryName ? `category: ${nav.categoryName}` : '',
      nav?.subcategoryName ? `subcategory: ${nav.subcategoryName}` : '',
      nav?.query ? `search: ${nav.query}` : '',
      nav?.visibleLinks !== undefined ? `visible links: ${nav.visibleLinks}` : '',
      nav?.totalLinks !== undefined ? `total links: ${nav.totalLinks}` : '',
    ].filter(Boolean)
    return { surface, label, facts }
  }
  if (surface === 'database') {
    const database = input.database
    const label = database
      ? `${database.connectionName}${database.activeTable ? ` · ${database.activeTable}` : ''}`
      : 'database'
    const facts = [
      database?.connectionName ? `connection: ${database.connectionName}` : '',
      database?.activeTable ? `table: ${database.activeTable}` : '',
      database?.sql ? 'a query is in the editor' : '',
    ].filter(Boolean)
    return { surface, label, facts }
  }
  if (surface === 'music') {
    const music = input.music
    const label = music?.trackTitle?.trim() || music?.cloudPath?.trim() || music?.playlistId || music?.page || 'music'
    const facts = [
      music?.page ? `page: ${music.page}` : '',
      music?.trackTitle ? `track: ${music.trackTitle}` : '',
      music?.artists?.length ? `artists: ${music.artists.join(', ')}` : '',
      music?.queueLength !== undefined ? `queue: ${music.queueLength}` : '',
    ].filter(Boolean)
    return { surface, label, facts }
  }
  if (surface === 'inknote') {
    const inknote = input.inknote
    return {
      surface,
      label: inknote?.noteTitle?.trim() || 'inknote',
      facts: inknote ? [`page: ${inknote.pageIndex + 1} of ${inknote.pageCount}`] : [],
    }
  }
  return null
}

export const TODO_VIEW_LABELS: Record<string, MessageKey> = {
  board: 'todo.view.board',
  today: 'todo.view.today',
  plan: 'todo.view.plan',
  calendar: 'todo.view.calendar',
  starred: 'todo.view.starred',
  completed: 'todo.view.completed',
  list: 'todo.view.list',
  tag: 'todo.view.tag',
  stats: 'todo.view.stats',
}

export function todoLabel(context: TodoAssistantContext): string {
  if (context.taskTitle) return context.taskTitle
  if (context.listName) return context.listName
  if (context.tagName) return context.tagName
  const key = TODO_VIEW_LABELS[context.view]
  return key ? t(key) : t('todo.view.board')
}
