import { describe, expect, it } from 'vitest'
import { prepareMemoFilter } from '@shared/memos/filter'
import { planMemoFilterSql, type MemoFilterSqlPlan } from './filter-sql'

function plan(expression: string): MemoFilterSqlPlan {
  const prepared = prepareMemoFilter(expression)
  if (!prepared.ok) throw new Error(`filter did not parse: ${prepared.error.message}`)
  return planMemoFilterSql(prepared.ast, 'user-1', 1_000)
}

describe('the memo filter SQL planner', () => {
  it('answers a sidebar tag chip from the tag index', () => {
    const result = plan('"work" in tags')
    expect(result.complete?.sql).toContain('FROM memos_tags t')
    expect(result.complete?.sql).toContain('t.tag = ?')
    expect(result.complete?.params).toEqual(['work'])
  })

  it('answers a tag list from the tag index with one bound JSON parameter', () => {
    const result = plan('tag in ["work", "home"]')
    expect(result.complete?.sql).toContain('json_each(?)')
    expect(result.complete?.params).toEqual(['["work","home"]'])
  })

  it('keeps unclassified memos in a not-equal space filter', () => {
    const result = plan('space != "spaces/work"')
    expect(result.complete?.sql).toContain('i.space_id IS NULL OR i.space_id <> ?')
    expect(result.complete?.params).toEqual(['work'])
  })

  it('pushes media quick filters to attachment existence checks', () => {
    expect(plan('has_image').complete?.sql).toContain("a.mime LIKE 'image/%'")
    expect(plan('has_image').complete?.sql).toContain("LOWER(a.filename) LIKE '%.heic'")
    expect(plan('has_audio').complete?.sql).toContain("a.mime LIKE 'audio/%'")
  })

  it('pushes substring search to trigram FTS and keeps short needles exact', () => {
    const result = plan('content.contains("coffee") && "work" in tags')
    expect(result.complete?.sql).toContain('memos_fts MATCH ?')
    expect(result.complete?.sql).toContain('memos_tags')
    expect(result.complete?.params).toEqual(['"coffee"', 'work'])
    const short = plan('content.contains("co")')
    expect(short.complete?.sql).toContain('instr(lower(i.content), ?)')
    expect(short.complete?.params).toEqual(['co'])
  })
})
