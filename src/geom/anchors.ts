import { dist, distToEdge, edgePointAt, arcInfo } from './arc'
import type { Doc, EdgeId, NodeId, Vec } from './types'
import { degree } from './doc'

export type AnchorKind = 'joint' | 'endpoint' | 'marker' | 'midpoint' | 'center' | 'frame' | 'grid'

export interface Anchor {
  kind: AnchorKind
  x: number
  y: number
  nodeId?: NodeId
  edgeId?: EdgeId
}

const PRIORITY: Record<AnchorKind, number> = {
  joint: 0,
  endpoint: 0,
  marker: 0,
  midpoint: 1,
  center: 2,
  frame: 2,
  grid: 3,
}

export const anchorLabel = (kind: AnchorKind): string => {
  switch (kind) {
    case 'joint':
      return 'joint'
    case 'endpoint':
      return 'endpoint'
    case 'marker':
      return 'point'
    case 'midpoint':
      return 'midpoint'
    case 'center':
      return 'centre'
    case 'frame':
      return 'board'
    case 'grid':
      return 'grid'
  }
}

export interface HitResult {
  node?: NodeId
  edge?: EdgeId
}

/** Nearest node first, then nearest edge, within `tol` millimetres. */
export function hitTest(doc: Doc, p: Vec, tol: number): HitResult {
  let bestNode: NodeId | undefined
  let bestNodeD = tol
  for (const n of Object.values(doc.nodes)) {
    const d = Math.hypot(n.x - p.x, n.y - p.y)
    if (d <= bestNodeD) {
      bestNode = n.id
      bestNodeD = d
    }
  }
  if (bestNode) return { node: bestNode }

  let bestEdge: EdgeId | undefined
  let bestEdgeD = tol
  for (const e of Object.values(doc.edges)) {
    const a = doc.nodes[e.a]
    const b = doc.nodes[e.b]
    if (!a || !b) continue
    const d = distToEdge(p, a, b, e.bulge)
    if (d <= bestEdgeD) {
      bestEdge = e.id
      bestEdgeD = d
    }
  }
  return { edge: bestEdge }
}

/**
 * Snap a world point to the most meaningful nearby feature.
 * Node identity is returned so the caller can weld instead of stacking points.
 */
export function snap(doc: Doc, p: Vec, tolWorld: number, gridStep: number | null): Anchor {
  const candidates: Anchor[] = []

  for (const n of Object.values(doc.nodes)) {
    const d = Math.hypot(n.x - p.x, n.y - p.y)
    if (d > tolWorld) continue
    const deg = degree(doc, n.id)
    candidates.push({
      kind: deg === 0 ? 'marker' : deg === 1 ? 'endpoint' : 'joint',
      x: n.x,
      y: n.y,
      nodeId: n.id,
    })
  }

  if (candidates.length === 0) {
    for (const e of Object.values(doc.edges)) {
      const a = doc.nodes[e.a]
      const b = doc.nodes[e.b]
      if (!a || !b) continue
      const mid = edgePointAt(a, b, e.bulge, 0.5)
      if (dist(mid, p) <= tolWorld) {
        candidates.push({ kind: 'midpoint', x: mid.x, y: mid.y, edgeId: e.id })
        continue
      }
      const info = arcInfo(a, b, e.bulge)
      if (info && Math.hypot(info.center.x - p.x, info.center.y - p.y) <= tolWorld) {
        candidates.push({ kind: 'center', x: info.center.x, y: info.center.y, edgeId: e.id })
      }
    }
  }

  // Board corners, edge midpoints and centre — the points you actually want
  // when laying a shape out on the board.
  const f = doc.frame
  if (f) {
    const x0 = f.x
    const y0 = f.y
    const x1 = f.x + f.width
    const y1 = f.y + f.height
    const mx = (x0 + x1) / 2
    const my = (y0 + y1) / 2
    const targets: [number, number][] = [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
      [mx, y0],
      [x1, my],
      [mx, y1],
      [x0, my],
      [mx, my],
    ]
    for (const [bx, by] of targets) {
      if (Math.hypot(bx - p.x, by - p.y) <= tolWorld) {
        candidates.push({ kind: 'frame', x: bx, y: by })
      }
    }
  }

  candidates.sort((u, v) => {
    const pr = PRIORITY[u.kind] - PRIORITY[v.kind]
    if (pr !== 0) return pr
    return dist(u, p) - dist(v, p)
  })

  const best = candidates[0]
  if (best) return best

  if (gridStep) {
    return {
      kind: 'grid',
      x: Math.round(p.x / gridStep) * gridStep,
      y: Math.round(p.y / gridStep) * gridStep,
    }
  }

  return { kind: 'grid', x: p.x, y: p.y }
}
