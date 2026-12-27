// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  extractTags,
  extractWikiLinks,
  parseFrontMatter,
  summarizeNoteText,
} from '../src/shared/markdown-utils'
import { indexNoteProperties } from '../src/shared/note-properties'
import { noteTaskReminderRows } from '../src/worker/db/note-task-reminders'

function mixedNote(lines: number): string {
  const head = ['---', 'title: 性能基线', 'tags: [perf, benchmark]', 'created: 2026-12-25', '---']
  const body: string[] = []
  for (let index = 0; index < lines; index++) {
    switch (index % 8) {
      case 0: body.push(`## 小节 ${index} #topic-${index % 120}`); break
      case 1: body.push(`这是一段用于基准测试的中文段落，包含 [[目标笔记-${index % 200}]] 与 #tag-${index % 90}。`); break
      case 2: body.push(`- [ ] 任务 ${index} [due:: 2026-12-${String((index % 28) + 1).padStart(2, '0')}]`); break
      case 3: body.push(`- 普通列表项 ${index} with some **bold** and _italic_ text`); break
      case 4: body.push('```ts'); body.push(`const value = ${index}`); body.push('```'); break
      case 5: body.push(`> 引用段落 ${index} 链接 [label](https://example.com/${index})`); break
      case 6: body.push(`| 列一 | 列二 |`); body.push(`| --- | --- |`); body.push(`| ${index} | 值 |`); break
      default: body.push(`普通正文 ${index} with #daily and [[Link-${index % 50}]]`); break
    }
  }
  return [...head, ...body].join('\n')
}

function deriveAll(content: string): void {
  const summary = summarizeNoteText(content)
  if (!summary.excerpt || summary.words < 1 || summary.chars < 1) throw new Error('bad summary')
  extractTags(content)
  extractWikiLinks(content)
  indexNoteProperties(content)
  noteTaskReminderRows(content, 'perf-note')
}

function median(values: number[]): number {
  const sorted = [...values].sort((left, right) => left - right)
  return sorted[Math.floor(sorted.length / 2)]!
}

function cpuMillis(since: NodeJS.CpuUsage): number {
  const used = process.cpuUsage(since)
  return (used.user + used.system) / 1000
}

describe('note derivation performance', () => {
  it('derives a 20k-line mixed note within the save budget', () => {
    const content = mixedNote(20_000)
    expect(content.length).toBeGreaterThan(500_000)
    deriveAll(content)
    deriveAll(content)
    // CPU time instead of wall clock: parallel test workers stretch wall-clock samples several times
    // over, while the optimized derivation stays around 280ms of CPU; 1000ms catches loss of the fast
    // paths (the unoptimized path was roughly 1.3s) without failing merely because the suite is busy.
    const timings = Array.from({ length: 5 }, () => {
      const started = process.cpuUsage()
      deriveAll(content)
      return cpuMillis(started)
    })
    const measured = median(timings)
    expect(measured, `20k-line derivation median ${measured.toFixed(1)}ms CPU`).toBeLessThan(1000)
  })

  it('keeps front matter parsing bounded by the header rather than the body', () => {
    const small = parseFrontMatter(mixedNote(2_000))
    const largeContent = mixedNote(20_000)
    const large = parseFrontMatter(largeContent)
    expect(small.data.title).toBe('性能基线')
    expect(large.data.title).toBe('性能基线')
    const started = performance.now()
    for (let index = 0; index < 20; index++) parseFrontMatter(largeContent)
    const elapsed = (performance.now() - started) / 20
    expect(elapsed, `front matter parse ${elapsed.toFixed(2)}ms`).toBeLessThan(5)
  })
})