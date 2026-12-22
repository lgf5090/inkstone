/**
 * The finished page's single toolbar: the order, the year and the collection.
 *
 * A finished row is read as a completion day and a collection, so the due window the open listing
 * carries would ask about a deadline that has already stopped mattering. The year menu is filled from
 * the years the server says the account holds, not from the rows of one page, so an earlier year is
 * reachable without loading every page before it.
 */
import { useMemo } from 'react'
import { SelectMenu } from '../../components/select-menu'
import { t } from '../../lib/i18n'
import { SortSelect } from './TodoFilters'
import { useTodos } from './store'

export function CompletedFilters() {
  const lists = useTodos((state) => state.lists)
  const listId = useTodos((state) => state.listId)
  const completedFrom = useTodos((state) => state.completedFrom)
  const completedYears = useTodos((state) => state.completedYears)
  const setCompletedRange = useTodos((state) => state.setCompletedRange)
  const setView = useTodos((state) => state.setView)
  const activeYear = completedFrom ? completedFrom.slice(0, 4) : 'all'
  // A year named by a shared address stays visible even when the account holds no row in it, so the
  // menu can show what is chosen and still let the reader leave it.
  const years = useMemo(() => {
    const seen = new Set(completedYears)
    if (activeYear !== 'all') seen.add(activeYear)
    return Array.from(seen).sort((a, b) => (a < b ? 1 : -1))
  }, [activeYear, completedYears])

  return (
    <div data-todo-filters="" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] px-3 py-1.5 md:px-5">
      <SortSelect />
      <SelectMenu
        size="sm"
        className="w-auto min-w-[112px]"
        label={t('todo.view.completed')}
        value={activeYear}
        onChange={(year) => {
          // A year is the half-open window 1 January → next 1 January on the day the task was
          // finished, which is what the route bounds; it is asked again rather than filtered here.
          setCompletedRange(year === 'all'
            ? { from: null, to: null }
            : { from: `${year}-01-01`, to: `${Number(year) + 1}-01-01` })
        }}
        options={[
          { value: 'all', label: t('todo.completed.year_all') },
          ...years.map((entry) => ({ value: entry, label: entry })),
        ]}
      />
      {/* The collection is part of the question, so it is asked again rather than filtered here:
          a page of finished work cannot be narrowed to a list it never received the rows of. */}
      <SelectMenu
        size="sm"
        className="w-auto min-w-[132px]"
        label={t('todo.task.list_label')}
        value={listId ?? 'all'}
        onChange={(next) => {
          // Moving to another collection starts over at all years; `setView` clears the window.
          setView('completed', { listId: next === 'all' ? undefined : next })
        }}
        options={[
          { value: 'all', label: t('todo.filter.all_lists') },
          { value: 'inbox', label: t('todo.smart.inbox') },
          ...lists.map((list) => ({ value: list.id, label: list.name })),
        ]}
      />
    </div>
  )
}