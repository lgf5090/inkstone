import { describe, expect, it } from 'vitest'
import {
  detectScriptImportSource,
  importTitleDecision,
  MAX_FILES_PER_ENTRY,
  MAX_IMPORT_CONTENT_CHARS,
  MAX_IMPORT_ENTRIES,
  parseScriptImport,
  serializeScriptExport,
} from '../src/shared/scriptshub/import'

describe('snippet import parsing', () => {
  it('reads a masscode export with several files and tags', () => {
    const entries = parseScriptImport('masscode', [{
      name: 'Flatpak setup',
      description: 'Installs flatpak',
      tags: ['linux', { name: 'system' }],
      content: [
        { language: 'shell', value: '#!/bin/sh\nflatpak --version' },
        { language: 'python', value: 'print("ok")' },
      ],
    }])
    expect(entries).toHaveLength(1)
    expect(entries[0]!.title).toBe('Flatpak setup')
    expect(entries[0]!.tags).toEqual(['linux', 'system'])
    expect(entries[0]!.files.map((file) => file.language)).toEqual(['shell', 'python'])
  })

  it('reads a VS Code object keyed by title', () => {
    const entries = parseScriptImport('vscode', {
      'Deploy': {
        scope: 'shell',
        body: ['echo deploying', 'make deploy'],
        description: 'Deploy the app',
      },
    })
    expect(entries).toHaveLength(1)
    expect(entries[0]!.title).toBe('Deploy')
    expect(entries[0]!.files[0]!.content).toBe('echo deploying\nmake deploy')
    expect(entries[0]!.files[0]!.language).toBe('shell')
  })

  it('reads the generic export this app writes', () => {
    const entries = parseScriptImport('generic', {
      snippets: [{ title: 'Backup', description: 'Nightly', files: [{ name: 'backup.sh', content: 'tar -czf x' }], tags: ['ops'] }],
    })
    expect(entries[0]!.files[0]!.name).toBe('backup.sh')
  })

  it('ignores entries with no title or no readable file', () => {
    const entries = parseScriptImport('generic', [
      { title: '', files: [{ name: 'x.sh', content: 'echo x' }] },
      { title: 'Empty', files: [{ name: 'x.sh', content: '   ' }] },
      { title: 'Good', files: [{ name: 'x.sh', content: 'echo x' }] },
    ])
    expect(entries.map((entry) => entry.title)).toEqual(['Good'])
  })

  it('detects the three formats from their shape', () => {
    expect(detectScriptImportSource([{ name: 'a', content: [] }])).toBe('masscode')
    expect(detectScriptImportSource({ snippets: [] })).toBe('masscode')
    expect(detectScriptImportSource({ A: { body: ['x'] } })).toBe('vscode')
    expect(detectScriptImportSource({ snippets: [{ title: 'a', files: [] }] })).toBe('generic')
    expect(detectScriptImportSource([{ title: 'a', files: [] }])).toBe('generic')
  })

  it('round-trips all 32 files allowed by the server', () => {
    const files = Array.from({ length: 32 }, (_, index) => ({
      name: `file-${index}.sh`,
      language: 'shell' as const,
      content: `echo ${index}\n`,
    }))
    const exported = serializeScriptExport([{ title: 'Many files', description: '', tags: [], files }])
    const parsed = parseScriptImport('generic', JSON.parse(exported))

    expect(MAX_FILES_PER_ENTRY).toBe(32)
    expect(parsed).toHaveLength(1)
    expect(parsed[0]!.files).toEqual(files)
  })

  it('rejects imports that exceed the file, content or entry ceilings', () => {
    const files = Array.from({ length: 33 }, (_, index) => ({
      name: `file-${index}.sh`, language: 'shell' as const, content: `echo ${index}`,
    }))
    expect(() => parseScriptImport('generic', [{ title: 'Too many', files }])).toThrow(/at most 32 files/i)
    expect(() => parseScriptImport('generic', [{
      title: 'Too long',
      files: [{ name: 'main.sh', language: 'shell', content: 'x'.repeat(MAX_IMPORT_CONTENT_CHARS + 1) }],
    }])).toThrow(/at most 512000 characters/i)
    expect(() => parseScriptImport('generic', Array.from({ length: MAX_IMPORT_ENTRIES + 1 }, (_, index) => ({
      title: `Snippet ${index}`,
      files: [{ name: 'main.sh', language: 'shell', content: 'echo ok' }],
    })))).toThrow(/at most 500 snippets/i)
  })

  it('exports libraries larger than the import ceilings without refusing', () => {
    const many = Array.from({ length: MAX_IMPORT_ENTRIES + 1 }, (_, index) => ({
      title: `Snippet ${index}`, description: '', tags: [], files: [{ name: 'main.sh', language: 'shell' as const, content: 'echo ok' }],
    }))
    expect(() => serializeScriptExport(many, 'generic')).not.toThrow()
    expect(() => serializeScriptExport(many, 'masscode')).not.toThrow()
    expect(() => serializeScriptExport(many, 'vscode')).not.toThrow()
    const long = [{
      title: 'Long', description: '', tags: [],
      files: [{ name: 'main.sh', language: 'shell' as const, content: 'x'.repeat(MAX_IMPORT_CONTENT_CHARS + 1) }],
    }]
    expect(() => serializeScriptExport(long, 'generic')).not.toThrow()
  })

  it('keeps generic metadata needed by an atomic restore', () => {
    const [entry] = parseScriptImport('generic', [{
      title: 'Backup',
      description: 'Nightly',
      folder: 'Ops/Production',
      sourceUrl: 'https://example.com/backup',
      notes: 'Restore only after verification',
      isFavorite: true,
      isPinned: true,
      isDeprecated: true,
      tags: ['ops'],
      files: [{ name: 'backup.sh', language: 'shell', content: 'tar -czf backup.tgz .' }],
    }])

    expect(entry).toMatchObject({
      folder: 'Ops/Production',
      sourceUrl: 'https://example.com/backup',
      notes: 'Restore only after verification',
      isFavorite: true,
      isPinned: true,
      isDeprecated: true,
    })
  })

  it('maps VS Code language scopes back to ScriptsHub languages', () => {
    const [entry] = parseScriptImport('vscode', {
      Deploy: { scope: 'shellscript', body: 'echo deploying' },
    })
    expect(entry!.files[0]!.language).toBe('shell')
  })
})

describe('import conflict decisions', () => {
  it('keeps a new title, skips, overwrites or renames an existing one', () => {
    expect(importTitleDecision('A', 'skip', false)).toEqual({ action: 'keep', title: 'A' })
    expect(importTitleDecision('A', 'skip', true)).toEqual({ action: 'skip' })
    expect(importTitleDecision('A', 'overwrite', true)).toEqual({ action: 'overwrite', title: 'A' })
    expect(importTitleDecision('A', 'rename', true)).toEqual({ action: 'rename', title: 'A' })
  })
})
