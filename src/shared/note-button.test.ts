import { describe, expect, it } from 'vitest'
import { parseNoteButtonSpec, parseSerializedNoteButtonSpec } from './note-button'

describe('button fence parser', () => {
  it('accepts YAML and JSON declarations with whitelisted actions', () => {
    const yaml = parseNoteButtonSpec(`
label: Add daily note
icon: "+"
style: primary
actions:
  - type: appendTemplate
    templateId: daily
  - type: setProperty
    key: status
    value: active
`)
    expect(yaml).toEqual({
      label: 'Add daily note',
      icon: '+',
      style: 'primary',
      actions: [
        { type: 'appendTemplate', templateId: 'daily' },
        { type: 'setProperty', key: 'status', value: 'active' },
      ],
    })
    const json = parseNoteButtonSpec(JSON.stringify({ label: 'Open', actions: [{ type: 'openNote', title: 'Home' }] }))
    expect(json?.actions).toEqual([{ type: 'openNote', title: 'Home' }])
  })

  it('rejects scripts, unknown action types and malformed limits', () => {
    expect(parseNoteButtonSpec('label: Bad\nactions:\n  - type: runScript\n    script: tp.file.create()\n')).toBeNull()
    expect(parseNoteButtonSpec('label: ""\nactions: []\n')).toBeNull()
    expect(parseNoteButtonSpec('label: Too many\nactions:\n' + '  - type: openNote\n    title: A\n'.repeat(20))).toBeNull()
    expect(parseNoteButtonSpec('label: Open\nactions:\n  - type: openNote\n')).toBeNull()
  })

  it('revalidates a serialized spec from the DOM', () => {
    const serialized = JSON.stringify({ label: 'Open', style: 'default', actions: [{ type: 'openNote', title: 'Home' }] })
    expect(parseSerializedNoteButtonSpec(serialized)?.label).toBe('Open')
    expect(parseSerializedNoteButtonSpec('{"label":"x","actions":[{"type":"eval"}]}')).toBeNull()
    expect(parseSerializedNoteButtonSpec('not-json')).toBeNull()
  })
})