// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { readTaskTemplates, removeTaskTemplate, saveTaskTemplate } from './task-templates'

afterEach(() => {
  localStorage.clear()
})

describe('task templates', () => {
  it('persists, deduplicates and removes templates', () => {
    saveTaskTemplate('cleanup', 'DELETE FROM logs WHERE id < 10', 'c1')
    const saved = saveTaskTemplate('cleanup', 'DELETE FROM logs WHERE id < 10', 'c1')
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ name: 'cleanup', connectionId: 'c1' })
    expect(readTaskTemplates()).toHaveLength(1)
    expect(removeTaskTemplate(saved[0]!.id)).toEqual([])
    expect(saveTaskTemplate('', 'select 1', 'c1')).toEqual([])
  })
})