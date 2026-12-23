import { describe, expect, it } from 'vitest'
import type { FlowEdgeDef, FlowNodeLayout } from './flow-layout'
import { focusNeighborhood, orthogonalGeometry } from './erd-enhancements'

const nodes: FlowNodeLayout[] = ['a', 'b', 'c', 'd'].map((id, index) => ({ id, x: index * 300, y: 0, width: 200, height: 100 }))
const edges: FlowEdgeDef[] = [
  { id: 'e1', source: 'a', target: 'b' },
  { id: 'e2', source: 'b', target: 'c' },
  { id: 'e3', source: 'd', target: 'd' },
]

describe('ERD enhancements', () => {
  it('keeps the focused table and its direct neighbors', () => {
    const slice = focusNeighborhood(nodes, edges, 'b', 1)
    expect(slice.nodes.map((node) => node.id)).toEqual(['a', 'b', 'c'])
    expect(slice.edges.map((edge) => edge.id)).toEqual(['e1', 'e2'])
    expect(focusNeighborhood(nodes, edges, 'missing')).toEqual({ nodes, edges })
  })

  it('routes orthogonal connectors between horizontal and stacked tables', () => {
    const horizontal = orthogonalGeometry(nodes[0]!, nodes[1]!)
    expect(horizontal.d).toBe('M 200 50 L 250 50 L 250 50 L 300 50')
    const lower = { id: 'x', x: 0, y: 300, width: 200, height: 100 }
    const vertical = orthogonalGeometry(nodes[0]!, lower)
    expect(vertical.d).toBe('M 100 100 L 100 200 L 100 200 L 100 300')
  })
})