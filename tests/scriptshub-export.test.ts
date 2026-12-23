// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  serializeMasscodeExport,
  serializeScriptExport,
  serializeVsCodeExport,
} from '../src/shared/scriptshub/import'

const entries = [{
  title: 'Deploy',
  description: 'Deploy the app',
  tags: ['ops'],
  files: [
    { name: 'deploy.sh', language: 'shell' as const, content: 'echo deploying\n' },
    { name: 'verify.py', language: 'python' as const, content: 'print("ok")\n' },
  ],
}]

describe('ScriptsHub export serializers', () => {
  it('writes masscode fragments with their original file names', () => {
    const value = JSON.parse(serializeMasscodeExport(entries))
    expect(value).toEqual([{
      name: 'Deploy',
      description: 'Deploy the app',
      tags: ['ops'],
      content: [
        { name: 'deploy.sh', language: 'shell', value: 'echo deploying\n' },
        { name: 'verify.py', language: 'python', value: 'print("ok")\n' },
      ],
    }])
  })

  it('uses VS Code language scopes rather than ScriptsHub ids', () => {
    const value = JSON.parse(serializeVsCodeExport([{
      ...entries[0]!,
      files: [
        { name: 'deploy.sh', language: 'shell', content: 'echo deploying\n' },
        { name: 'verify.py', language: 'python', content: 'print("ok")\n' },
        { name: 'run.bat', language: 'batch', content: 'echo ok\r\n' },
        { name: 'Dockerfile', language: 'dockerfile', content: 'FROM scratch\n' },
        { name: 'notes.txt', language: 'text', content: 'plain text\n' },
      ],
    }]))
    expect(value.Deploy.scope).toBe('shellscript')
    expect(value.verify.scope).toBe('python')
    expect(value.run.scope).toBe('bat')
    expect(value.Dockerfile.scope).toBe('dockerfile')
    expect(value.notes.scope).toBe('plaintext')
  })

  it('keeps every file from a multi-file VS Code export', () => {
    const value = JSON.parse(serializeVsCodeExport(entries))
    expect(Object.keys(value)).toEqual(['Deploy', 'verify'])
    expect(value.Deploy.body.join('\n')).toBe('echo deploying\n')
    expect(value.verify.body.join('\n')).toBe('print("ok")\n')
  })

  it('keeps same-title snippets as distinct VS Code keys', () => {
    const value = JSON.parse(serializeVsCodeExport([
      { title: 'Duplicate', description: '', tags: [], files: [{ name: 'one.sh', language: 'shell', content: 'echo one' }] },
      { title: 'Duplicate', description: '', tags: [], files: [{ name: 'two.sh', language: 'shell', content: 'echo two' }] },
    ]))
    expect(Object.keys(value)).toEqual(['Duplicate', 'Duplicate (2)'])
    expect(value.Duplicate.body.join('\n')).toBe('echo one')
    expect(value['Duplicate (2)'].body.join('\n')).toBe('echo two')
  })

  it('dispatches the shared serializer to the requested format', () => {
    expect(JSON.parse(serializeScriptExport(entries, 'masscode'))).toEqual(JSON.parse(serializeMasscodeExport(entries)))
    expect(JSON.parse(serializeScriptExport(entries, 'vscode'))).toEqual(JSON.parse(serializeVsCodeExport(entries)))
    expect(JSON.parse(serializeScriptExport(entries, 'generic'))).toMatchObject({ format: 'inkstone-scriptshub', version: 1 })
  })

  it('passes the chosen single-item format to the shared serializer', () => {
    const source = readFileSync(new URL('../src/client/features/scriptshub/snippet-list-rows.tsx', import.meta.url), 'utf8')
    const exportOne = source.slice(source.indexOf('const exportOne'), source.indexOf('const copyAllFiles'))
    expect(exportOne).toContain('serializeScriptExport(')
    expect(exportOne).toMatch(/\]\s*,\s*format\s*\)/)
  })
})
