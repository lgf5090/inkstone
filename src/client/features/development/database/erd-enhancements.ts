import type { FlowEdgeDef, FlowNodeLayout } from './flow-layout'

export interface NeighborhoodSlice {
  nodes: FlowNodeLayout[]
  edges: FlowEdgeDef[]
}

export function focusNeighborhood(
  nodes: FlowNodeLayout[],
  edges: FlowEdgeDef[],
  centerId: string,
  depth = 1,
): NeighborhoodSlice {
  if (!nodes.some((node) => node.id === centerId)) return { nodes, edges }
  const adjacency = new Map<string, Set<string>>()
  for (const edge of edges) {
    if (!adjacency.has(edge.source)) adjacency.set(edge.source, new Set())
    if (!adjacency.has(edge.target)) adjacency.set(edge.target, new Set())
    adjacency.get(edge.source)!.add(edge.target)
    adjacency.get(edge.target)!.add(edge.source)
  }
  const visited = new Set<string>([centerId])
  let frontier = [centerId]
  for (let step = 0; step < Math.max(0, depth); step += 1) {
    const next: string[] = []
    for (const id of frontier) {
      for (const neighbor of adjacency.get(id) ?? []) {
        if (visited.has(neighbor)) continue
        visited.add(neighbor)
        next.push(neighbor)
      }
    }
    frontier = next
  }
  return {
    nodes: nodes.filter((node) => visited.has(node.id)),
    edges: edges.filter((edge) => visited.has(edge.source) && visited.has(edge.target)),
  }
}

export interface OrthogonalGeometry {
  d: string
  labelX: number
  labelY: number
}

export function orthogonalGeometry(source: FlowNodeLayout, target: FlowNodeLayout): OrthogonalGeometry {
  const sourceCenterX = source.x + source.width / 2
  const sourceCenterY = source.y + source.height / 2
  const targetCenterX = target.x + target.width / 2
  const targetCenterY = target.y + target.height / 2
  if (source.x + source.width <= target.x) {
    const x1 = source.x + source.width
    const x2 = target.x
    const midX = (x1 + x2) / 2
    return {
      d: `M ${x1} ${sourceCenterY} L ${midX} ${sourceCenterY} L ${midX} ${targetCenterY} L ${x2} ${targetCenterY}`,
      labelX: midX,
      labelY: (sourceCenterY + targetCenterY) / 2,
    }
  }
  if (target.x + target.width <= source.x) {
    const x1 = source.x
    const x2 = target.x + target.width
    const midX = (x1 + x2) / 2
    return {
      d: `M ${x1} ${sourceCenterY} L ${midX} ${sourceCenterY} L ${midX} ${targetCenterY} L ${x2} ${targetCenterY}`,
      labelX: midX,
      labelY: (sourceCenterY + targetCenterY) / 2,
    }
  }
  const downward = sourceCenterY <= targetCenterY
  const y1 = downward ? source.y + source.height : source.y
  const y2 = downward ? target.y : target.y + target.height
  const midY = (y1 + y2) / 2
  return {
    d: `M ${sourceCenterX} ${y1} L ${sourceCenterX} ${midY} L ${targetCenterX} ${midY} L ${targetCenterX} ${y2}`,
    labelX: (sourceCenterX + targetCenterX) / 2,
    labelY: midY,
  }
}