/**
 * The channel behind P-01: a fence body no longer rides inside the markup as a `data-*` attribute, so
 * the only thing connecting a block to its body is the index the renderer wrote and the set the host
 * registered. Both halves are one function each, and a wrong answer here is a board that reads as
 * empty on every surface at once — which is why this module, not just its consumers, is under test.
 */
import { describe, expect, it } from 'vitest'
import {
  assignFenceIdentity,
  cloneFenceBodies,
  createFenceBodies,
  fenceBody,
  findFenceBodies,
  registerFenceBodies,
  sameFenceBodies,
  takeFenceIndex,
} from './fence-bodies'

function nested(): { outer: HTMLElement, middle: HTMLElement, block: HTMLElement } {
  const outer = document.createElement('div')
  const middle = document.createElement('section')
  const block = document.createElement('div')
  middle.append(block)
  outer.append(middle)
  return { outer, middle, block }
}

describe('takeFenceIndex', () => {
  it('returns the position its body will be read back from', () => {
    const bodies = createFenceBodies()
    const first = takeFenceIndex(bodies, 'kanban', '{"title":"One"}')
    const second = takeFenceIndex(bodies, 'kanban', '{"title":"Two"}')
    expect([first, second]).toEqual([0, 1])
    expect(bodies.kanban[first]).toBe('{"title":"One"}')
    expect(bodies.kanban[second]).toBe('{"title":"Two"}')
  })
})

describe('fenceBody', () => {
  it('reads the body out of the nearest registered element above the block', () => {
    const { outer, middle, block } = nested()
    const bodies = createFenceBodies()
    const index = takeFenceIndex(bodies, 'kanban', 'the outer document')
    const inner = createFenceBodies()
    takeFenceIndex(inner, 'kanban', 'a subtree of its own')
    registerFenceBodies(outer, bodies)
    registerFenceBodies(middle, inner)
    // A nested render registers its own set, and the block under it reads that one: a set further up
    // would answer for a different numbering.
    expect(fenceBody(block, 'kanban', index)).toBe('a subtree of its own')
    expect(findFenceBodies(block)).toBe(inner)
  })

  it('reads a block nothing was registered for as an empty fence', () => {
    const { block } = nested()
    const bodies = createFenceBodies()
    const index = takeFenceIndex(bodies, 'kanban', 'a board its host never registered')
    expect(fenceBody(block, 'kanban', index)).toBe('')
    expect(findFenceBodies(block)).toBeNull()
  })

  it('reads an index the set does not hold as an empty fence, not as a neighbour body', () => {
    const { outer, block } = nested()
    const bodies = createFenceBodies()
    takeFenceIndex(bodies, 'kanban', 'the only board in this document')
    registerFenceBodies(outer, bodies)
    expect(fenceBody(block, 'kanban', 1)).toBe('')
  })
})

describe('sameFenceBodies', () => {
  it('holds two renders with the same bodies to be the same document', () => {
    const current = createFenceBodies()
    takeFenceIndex(current, 'kanban', '{"title":"Roadmap"}')
    const next = cloneFenceBodies(current)
    expect(current).not.toBe(next)
    expect(sameFenceBodies(current, next)).toBe(true)
  })

  it('sees a fence-body edit the markup never showed', () => {
    // With the bodies out of the attributes an edited board leaves the rendered string identical, so
    // a host that skips work on an unchanged string skips it on the strength of this compare alone.
    const current = createFenceBodies()
    takeFenceIndex(current, 'kanban', '{"title":"Roadmap"}')
    const next = createFenceBodies()
    takeFenceIndex(next, 'kanban', '{"title":"Backlog"}')
    expect(sameFenceBodies(current, next)).toBe(false)
  })

  it('sees a body added, moved, or dropped', () => {
    const current = createFenceBodies()
    takeFenceIndex(current, 'kanban', 'first')
    takeFenceIndex(current, 'kanban', 'second')
    const longer = cloneFenceBodies(current)
    takeFenceIndex(longer, 'kanban', 'third')
    const reordered = createFenceBodies()
    takeFenceIndex(reordered, 'kanban', 'second')
    takeFenceIndex(reordered, 'kanban', 'first')
    expect(sameFenceBodies(current, longer)).toBe(false)
    expect(sameFenceBodies(current, reordered)).toBe(false)
    expect(sameFenceBodies(longer, current)).toBe(false)
  })
})

describe('assignFenceIdentity', () => {
  it('gives two renders of the same boards one handle, and an edit a new one', () => {
    const first = createFenceBodies()
    takeFenceIndex(first, 'kanban', '{"title":"Roadmap"}')
    takeFenceIndex(first, 'excalidraw', '{"elements":[]}')
    const second = createFenceBodies()
    takeFenceIndex(second, 'kanban', '{"title":"Roadmap"}')
    takeFenceIndex(second, 'excalidraw', '{"elements":[]}')
    assignFenceIdentity(first)
    assignFenceIdentity(second)
    expect(first).not.toBe(second)
    expect(first.identity).toBe(second.identity)

    const edited = createFenceBodies()
    takeFenceIndex(edited, 'kanban', '{"title":"Backlog"}')
    takeFenceIndex(edited, 'excalidraw', '{"elements":[]}')
    assignFenceIdentity(edited)
    expect(edited.identity).not.toBe(first.identity)
  })

  it('keeps an empty set on a handle that can never match a board, and sees reordering', () => {
    const empty = assignFenceIdentity(createFenceBodies())
    expect(empty.identity).toBe('')

    const forward = createFenceBodies()
    takeFenceIndex(forward, 'kanban', 'first')
    takeFenceIndex(forward, 'kanban', 'second')
    const backward = createFenceBodies()
    takeFenceIndex(backward, 'kanban', 'second')
    takeFenceIndex(backward, 'kanban', 'first')
    assignFenceIdentity(forward)
    assignFenceIdentity(backward)
    expect(forward.identity).not.toBe(backward.identity)
  })
})

describe('cloneFenceBodies', () => {
  it('continues numbering on the copy without touching what it came from', () => {
    const original = createFenceBodies()
    takeFenceIndex(original, 'kanban', 'a board')
    const copy = cloneFenceBodies(original)
    takeFenceIndex(copy, 'kanban', 'an embed resolved into this document')
    expect(original.kanban).toEqual(['a board'])
    expect(copy.kanban).toEqual(['a board', 'an embed resolved into this document'])
  })
})
