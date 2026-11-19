/**
 * Holding tabs: the small bridges left along the outline so a finished part does
 * not come loose on the last pass.
 *
 * A 2-D cut file cannot say "cut this bit 1 mm shallower" — depth belongs to the
 * toolpath, not the drawing. What a file *can* say is where the outline stops, and
 * that is what a tab is: a gap in the profile, placed evenly by distance along the
 * contour so four tabs on a long side and four on a short one still look deliberate.
 *
 * Tabs can also be placed one at a time by clicking the outline, for the times the
 * even spacing lands somewhere useless — a corner a flush-trim bit cannot reach, or
 * a run of long grain worth supporting. A click is projected onto the nearest
 * outline contour, so a placed tab always sits on the line the bit follows.
 *
 * The gaps are cut out of the *outside* contours only. Holes and engraving are not
 * going to move anywhere, and gapping an engraved line would just look broken.
 *
 * Everything here works in fractions along one edge, so arcs stay exact: a tab in
 * the middle of an arc leaves two shorter arcs, not a polyline.
 */

import { arcInfo, dist, edgePointAt } from './arc'
import { layeredContours } from './layers'
import type { Contour } from './offset'
import {
  DEFAULT_CUT_LAYERS,
  DEFAULT_TABS,
  type CutLayers,
  type Doc,
  type EdgeId,
  type TabSettings,
  type Vec,
} from './types'

export { DEFAULT_TABS, type TabSettings }

/** Read tab settings from a project file, keeping anything sensible. */
export function readTabs(raw: unknown): TabSettings {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_TABS }
  const value = raw as Partial<TabSettings>
  const count = Number(value.count)
  const width = Number(value.width)
  const points = Array.isArray(value.points)
    ? value.points
        .map((p) => {
          const x = Number((p as Vec)?.x)
          const y = Number((p as Vec)?.y)
          return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null
        })
        .filter((p): p is Vec => p !== null)
        .slice(0, 200)
    : []
  return {
    count: Number.isFinite(count) ? Math.min(40, Math.max(0, Math.round(count))) : DEFAULT_TABS.count,
    width: Number.isFinite(width) ? Math.min(200, Math.max(0, width)) : DEFAULT_TABS.width,
    ...(points.length > 0 ? { points } : {}),
  }
}

/** Tabs placed by hand, or an empty list for a drawing that has none. */
export function placedTabs(tabs: TabSettings): Vec[] {
  return Array.isArray(tabs.points)
    ? tabs.points.filter((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y))
    : []
}

/** A stretch of one edge that survives, as fractions of that edge, 0…1. */
export type EdgeSpan = [number, number]

export interface CutSegment {
  a: Vec
  b: Vec
  bulge: number
}

/* ------------------------------------------------------------------ *
 * Lengths along a contour
 * ------------------------------------------------------------------ */

/** One edge as the contour walks it: the travel direction, not the stored one. */
interface WalkEdge {
  id: EdgeId
  from: Vec
  to: Vec
  bulge: number
  length: number
}

function walkEdge(doc: Doc, edgeId: EdgeId, fromId: string, toId: string): WalkEdge | null {
  const edge = doc.edges[edgeId]
  const from = doc.nodes[fromId]
  const to = doc.nodes[toId]
  if (!edge || !from || !to) return null

  // An edge stored against the walk has the opposite sweep.
  const bulge = edge.a === fromId ? edge.bulge : -edge.bulge
  const arc = arcInfo(from, to, bulge)
  const length = arc ? arc.radius * Math.abs(arc.sweep) : dist(from, to)
  return { id: edgeId, from, to, bulge, length }
}

/** The contour's edges in travel order, with their lengths. */
function walk(doc: Doc, contour: Contour): WalkEdge[] {
  const out: WalkEdge[] = []
  for (let i = 0; i < contour.edges.length; i++) {
    const fromId = contour.nodes[i]
    const toId = contour.nodes[i + 1] ?? contour.nodes[0]
    const entry = walkEdge(doc, contour.edges[i], fromId, toId)
    if (entry) out.push(entry)
  }
  return out
}

/** Where a point lands on an outline contour, and which way the contour runs. */
export interface OutlineHit {
  point: Vec
  /** Distance along the contour from where it starts, in millimetres. */
  position: number
  /** How far the point asked about was from the contour. */
  distance: number
  /** Unit direction of travel at the hit — the way a tab bridge lies. */
  tangent: Vec
}

/**
 * The nearest spot on one edge, as a fraction of that edge.
 *
 * A line is a plain projection; an arc measures the angle from its start and
 * clamps it to the sweep, so the answer is exact for both rather than sampled.
 */
function nearestOnEdge(
  edge: WalkEdge,
  p: Vec,
): { t: number; point: Vec; distance: number; tangent: Vec } | null {
  const arc = arcInfo(edge.from, edge.to, edge.bulge)
  let t: number

  if (!arc) {
    const dx = edge.to.x - edge.from.x
    const dy = edge.to.y - edge.from.y
    const lengthSq = dx * dx + dy * dy
    t = lengthSq > 0 ? ((p.x - edge.from.x) * dx + (p.y - edge.from.y) * dy) / lengthSq : 0
  } else {
    const twoPi = Math.PI * 2
    const start = Math.atan2(edge.from.y - arc.center.y, edge.from.x - arc.center.x)
    const at = Math.atan2(p.y - arc.center.y, p.x - arc.center.x)
    let delta = at - start
    delta = arc.sweep >= 0 ? ((delta % twoPi) + twoPi) % twoPi : -((((-delta % twoPi) + twoPi) % twoPi))
    t = delta / arc.sweep
  }

  if (!Number.isFinite(t)) return null
  t = Math.min(1, Math.max(0, t))

  const point = edgePointAt(edge.from, edge.to, edge.bulge, t)

  // The direction is worked out exactly rather than sampled: a chord a hair either
  // side of the hit is off the true tangent at the ends of an edge.
  let tangent: Vec
  if (arc) {
    const ang = arc.startAngle + arc.sweep * t
    const side = arc.sweep >= 0 ? 1 : -1
    tangent = { x: -Math.sin(ang) * side, y: Math.cos(ang) * side }
  } else {
    const len = Math.hypot(edge.to.x - edge.from.x, edge.to.y - edge.from.y)
    tangent = len > 1e-12
      ? { x: (edge.to.x - edge.from.x) / len, y: (edge.to.y - edge.from.y) / len }
      : { x: 1, y: 0 }
  }

  return { t, point, distance: dist(p, point), tangent }
}

/** The nearest spot on one contour, by distance walked along it. */
export function projectContour(doc: Doc, contour: Contour, p: Vec): OutlineHit | null {
  let best: OutlineHit | null = null
  let start = 0
  for (const edge of walk(doc, contour)) {
    const near = nearestOnEdge(edge, p)
    if (near && (!best || near.distance < best.distance)) {
      best = {
        point: near.point,
        position: start + near.t * edge.length,
        distance: near.distance,
        tangent: near.tangent,
      }
    }
    start += edge.length
  }
  return best
}

/**
 * The nearest spot on any outside outline of the drawing.
 *
 * This is what a click on a tab tool turns into: the point on the profile the bit
 * will travel, so a tab is never a millimetre off the line. Holes and engraving
 * are skipped because nothing there is ever cut free.
 */
export function projectOntoOutline(
  doc: Doc,
  p: Vec,
  layers: CutLayers = DEFAULT_CUT_LAYERS,
): OutlineHit | null {
  let best: OutlineHit | null = null
  for (const entry of layeredContours(doc, layers)) {
    if (entry.operation !== 'outside' || !entry.contour.closed) continue
    const hit = projectContour(doc, entry.contour, p)
    if (hit && (!best || hit.distance < best.distance)) best = hit
  }
  return best
}

/* ------------------------------------------------------------------ *
 * Where the gaps go
 * ------------------------------------------------------------------ */

/**
 * The surviving fractions of each edge of the outline, after tabs are cut out.
 *
 * Only edges a tab actually touches appear in the map; everything else is left
 * exactly as drawn, which keeps the common case (no tabs, or tabs that miss an
 * edge) on the old code path.
 */
export function tabSpans(
  doc: Doc,
  tabs: TabSettings = DEFAULT_TABS,
  layers: CutLayers = DEFAULT_CUT_LAYERS,
): Map<EdgeId, EdgeSpan[]> {
  const out = new Map<EdgeId, EdgeSpan[]>()
  const count = Math.max(0, Math.round(tabs.count))
  const width = Math.max(0, tabs.width)
  const placed = placedTabs(tabs)
  if (width <= 0 || (count === 0 && placed.length === 0)) return out

  const outlines = layeredContours(doc, layers).filter(
    (entry) => entry.operation === 'outside' && entry.contour.closed,
  )
  if (outlines.length === 0) return out

  // A placed tab belongs to the contour it is nearest, so a click on the outline
  // cannot open a gap in a hole two millimetres away.
  const placedByContour: number[][] = outlines.map(() => [])
  for (const point of placed) {
    let bestIndex = -1
    let bestDistance = Infinity
    let bestPosition = 0
    outlines.forEach((entry, index) => {
      const hit = projectContour(doc, entry.contour, point)
      if (hit && hit.distance < bestDistance) {
        bestIndex = index
        bestDistance = hit.distance
        bestPosition = hit.position
      }
    })
    if (bestIndex >= 0) placedByContour[bestIndex].push(bestPosition)
  }

  outlines.forEach((entry, index) => {
    const edges = walk(doc, entry.contour)
    const total = edges.reduce((sum, edge) => sum + edge.length, 0)
    if (total <= 0) return

    // Evenly spaced tabs are centred in equal shares of the contour, so the first
    // one is not on the seam where the contour happens to start. Placed ones join
    // them, each at the spot it was clicked.
    const centres: number[] = []
    for (let k = 0; k < count; k++) centres.push(((k + 0.5) * total) / count)
    centres.push(...placedByContour[index])

    // No gap takes more than its share of the contour: a single tab on a small
    // circle is a bridge, not a cut in two.
    const half = Math.min(width, total / centres.length) / 2

    let start = 0
    for (const edge of edges) {
      if (edge.length <= 0) {
        start += edge.length
        continue
      }

      // Removed intervals as fractions of this edge.
      const removed: EdgeSpan[] = []
      for (const centre of centres) {
        // Overlap of [gapStart, gapEnd] with this edge's [start, start + length],
        // remembering that a gap may run off the end of the contour and come back.
        for (const [g0, g1] of wrap(centre - half, centre + half, total)) {
          const from = Math.max(start, g0)
          const to = Math.min(start + edge.length, g1)
          if (to <= from) continue
          removed.push([(from - start) / edge.length, (to - start) / edge.length])
        }
      }

      if (removed.length > 0) out.set(edge.id, keepIntervals(removed))
      start += edge.length
    }
  })

  return out
}

/** Split a gap that runs past the end of the contour into two. */
function wrap(from: number, to: number, total: number): [number, number][] {
  const clampFrom = Math.max(0, from)
  const clampTo = Math.min(total, to)
  if (clampFrom < clampTo) {
    const out: [number, number][] = [[clampFrom, clampTo]]
    if (from < 0) out.push([total + from, total])
    if (to > total) out.push([0, to - total])
    return out
  }
  return []
}

/** The complement of the removed spans, in order, with tiny slivers dropped. */
function keepIntervals(removed: EdgeSpan[]): EdgeSpan[] {
  const sorted = [...removed].sort((a, b) => a[0] - b[0])
  const out: EdgeSpan[] = []
  let cursor = 0

  for (const [from, to] of sorted) {
    if (from > cursor + 1e-9) out.push([cursor, Math.min(1, from)])
    cursor = Math.max(cursor, to)
  }
  if (cursor < 1 - 1e-9) out.push([cursor, 1])

  // A bridge a thousandth of an edge long is a modelling artefact, not a tab.
  return out.filter(([from, to]) => to - from > 1e-6)
}

/* ------------------------------------------------------------------ *
 * From spans back to geometry
 * ------------------------------------------------------------------ */

/**
 * The pieces of one edge that survive its tab spans, as exact lines and arcs.
 *
 * An arc keeps its bulge, scaled to the fraction kept: the sweep of a sub-arc is
 * the same fraction of the whole, so the curve is the same curve, only shorter.
 */
export function edgeSegments(a: Vec, b: Vec, bulge: number, spans?: EdgeSpan[]): CutSegment[] {
  // `undefined` means the edge has no tabs on it; an empty list means the edge is
  // entirely inside one, which is a different thing.
  const whole: EdgeSpan[] = spans ?? [[0, 1]]
  const sweep = 4 * Math.atan(bulge)

  const out: CutSegment[] = []
  for (const [from, to] of whole) {
    if (to - from <= 1e-9) continue
    if (from <= 1e-9 && to >= 1 - 1e-9) {
      out.push({ a, b, bulge })
      continue
    }
    const start = edgePointAt(a, b, bulge, from)
    const end = edgePointAt(a, b, bulge, to)
    out.push({ a: start, b: end, bulge: Math.tan((sweep * (to - from)) / 4) })
  }
  return out
}

/** Every surviving piece of a contour, in walk order: what DXF and SVG write. */
export function contourSegments(
  doc: Doc,
  contour: Contour,
  spans: Map<EdgeId, EdgeSpan[]>,
): CutSegment[] {
  const out: CutSegment[] = []
  for (const edge of walk(doc, contour)) {
    out.push(...edgeSegments(edge.from, edge.to, edge.bulge, spans.get(edge.id)))
  }
  return out
}

/** The contour as polylines that stop at each tab, for the preview. */
export function contourRuns(doc: Doc, contour: Contour, spans: Map<EdgeId, EdgeSpan[]>): Vec[][] {
  const runs: Vec[][] = []
  let current: Vec[] = []

  for (const edge of walk(doc, contour)) {
    const pieces = edgeSegments(edge.from, edge.to, edge.bulge, spans.get(edge.id))
    if (pieces.length === 0) {
      // A tab covering a whole edge: whatever was being drawn stops here.
      if (current.length > 1) runs.push(current)
      current = []
      continue
    }

    for (let index = 0; index < pieces.length; index++) {
      // A gap inside one edge ends the run and starts another.
      if (index > 0) {
        if (current.length > 1) runs.push(current)
        current = []
      }
      const piece = pieces[index]
      const arc = arcInfo(piece.a, piece.b, piece.bulge)
      const points = arc ? 14 : 1
      for (let i = 0; i <= points; i++) {
        const p = arc ? edgePointAt(piece.a, piece.b, piece.bulge, i / points) : i === 0 ? piece.a : piece.b
        const last = current[current.length - 1]
        if (!last) current.push(p)
        else if (Math.hypot(p.x - last.x, p.y - last.y) > 1e-9) current.push(p)
      }
    }
  }

  if (current.length > 1) runs.push(current)

  // A run that was cut by the seam where the contour starts is one run, not two.
  if (contour.closed && runs.length > 1) {
    const first = runs[0]
    const last = runs[runs.length - 1]
    const end = last[last.length - 1]
    if (Math.hypot(end.x - first[0].x, end.y - first[0].y) < 1e-6) {
      runs[0] = [...last, ...first.slice(1)]
      runs.pop()
    }
  }
  return runs
}
