import { sampleEdge, sweepFromBulge } from './arc'
import { outlineBounds } from './doc'
import { contoursOf, pointInPolygon } from './offset'
import type { Doc, NodeId, Vec } from './types'

/**
 * Does the path you are about to cut actually make sense?
 *
 * A contour that crosses itself, or one contour that runs into another, will cut
 * material the design says should stay — and CAM software mostly accepts it and
 * machines it anyway. So the check happens here, before export: sample every
 * contour into a polyline, look for crossings, and report where they are so the
 * canvas can point at them.
 *
 * Touching at a shared point is not a crossing: welded shapes meet at a node by
 * design, and a contour always meets itself where it closes.
 */

export interface PathIssue {
  kind: 'self' | 'collision'
  point: Vec
  /** Which two pieces meet here; equal when one piece crosses itself. */
  a: number
  b: number
}

export interface PathCheck {
  issues: PathIssue[]
  contours: number
  /** Length of the sampled path in millimetres, for reporting. */
  length: number
}

const EPS = 1e-6
const MAX_ISSUES = 200

const samePoint = (p: Vec, q: Vec): boolean => Math.hypot(p.x - q.x, p.y - q.y) < EPS

/**
 * Where two segments cross.
 *
 * The ends are inclusive, because a crossing often lands exactly on a sample
 * point — the two diagonals of a bow-tie meet at a round coordinate — and
 * excluding the ends would lose it. Touching at an end point is filtered by the
 * caller, which knows whether that touch is a weld or a defect.
 */
function crossing(a: Vec, b: Vec, c: Vec, d: Vec): Vec | null {
  const rx = b.x - a.x
  const ry = b.y - a.y
  const sx = d.x - c.x
  const sy = d.y - c.y
  const denom = rx * sy - ry * sx
  // Parallel includes collinear: two shapes sharing a whole wall are welded,
  // not crossing.
  if (Math.abs(denom) < 1e-12) return null

  const t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / denom
  const u = ((c.x - a.x) * ry - (c.y - a.y) * rx) / denom
  if (t < -EPS || t > 1 + EPS || u < -EPS || u > 1 + EPS) return null

  const at = Math.min(1, Math.max(0, t))
  return { x: a.x + rx * at, y: a.y + ry * at }
}

/** Dense polyline for one contour, arcs included. */
export function sampleContourPoints(
  doc: Doc,
  nodes: string[],
  edges: string[],
  step: number,
  closed = true,
): Vec[] {
  const out: Vec[] = []
  const count = edges.length
  for (let i = 0; i < count; i++) {
    const edge = doc.edges[edges[i]]
    const from = doc.nodes[nodes[i]]
    // A ring wraps; an open chain carries its final node after the last edge.
    const to = doc.nodes[closed ? nodes[(i + 1) % count] : nodes[i + 1]]
    if (!edge || !from || !to) continue
    // The ring can traverse an edge backwards; a reversed arc has the opposite
    // bulge.
    const bulge = edge.a === nodes[i] ? edge.bulge : -edge.bulge
    const sweep = Math.abs(sweepFromBulge(bulge))
    const chord = Math.hypot(to.x - from.x, to.y - from.y)
    const length = Math.abs(bulge) > 1e-9 ? (sweep * chord) / (2 * Math.abs(Math.sin(sweep / 2)) || 1) : chord
    const pieces = Math.max(2, Math.ceil(length / step))
    const run = sampleEdge(from, to, bulge, pieces)
    out.push(...(out.length === 0 ? run : run.slice(1)))
  }

  // A closed ring's last sample is its first; keeping it would add a zero-length
  // segment that hides the real closing one.
  if (closed && out.length > 1 && samePoint(out[0], out[out.length - 1])) out.pop()
  return out
}

/**
 * Sample the drawing's contours and look for crossings.
 *
 * `step` is the sampling interval: fine enough that a crossing cannot slip
 * between two samples, coarse enough that a big plaque stays quick.
 */
export function checkDrawing(doc: Doc, step = 1.5): PathCheck {
  const contours = contoursOf(doc).filter((contour) => contour.edges.length > 0)
  const polygons = contours.map((contour) =>
    sampleContourPoints(doc, contour.nodes, contour.edges, step, contour.closed),
  )

  const segments: Array<{ a: Vec; b: Vec; contour: number; index: number }> = []
  let length = 0
  polygons.forEach((points, contourIndex) => {
    const ring = contours[contourIndex].closed
    const runs = ring ? points.length : points.length - 1
    for (let i = 0; i < runs; i++) {
      const a = points[i]
      const b = points[(i + 1) % points.length]
      if (!a || !b) continue
      length += Math.hypot(b.x - a.x, b.y - a.y)
      segments.push({ a, b, contour: contourIndex, index: i })
    }
  })

  // Broad phase: one bucket per few millimetres, so a plaque does not compare
  // every segment with every other one.
  const cell = Math.max(4, step * 3)
  const buckets = new Map<string, number[]>()

  segments.forEach((segment, index) => {
    const x0 = Math.floor(Math.min(segment.a.x, segment.b.x) / cell)
    const x1 = Math.floor(Math.max(segment.a.x, segment.b.x) / cell)
    const y0 = Math.floor(Math.min(segment.a.y, segment.b.y) / cell)
    const y1 = Math.floor(Math.max(segment.a.y, segment.b.y) / cell)
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const bucket = buckets.get(`${x}:${y}`)
        if (bucket) bucket.push(index)
        else buckets.set(`${x}:${y}`, [index])
      }
    }
  })

  const engraved = (index: number): boolean =>
    contours[index]?.edges.some((id) => doc.edges[id]?.engrave === true) === true

  const issues: PathIssue[] = []
  const seen = new Set<string>()

  const test = (i: number, j: number): void => {
    if (issues.length >= MAX_ISSUES) return
    const one = segments[i]
    const two = segments[j]
    if (!one || !two) return

    const same = one.contour === two.contour

    // Engraved strokes — letters — cross themselves and each other constantly:
    // the Q's tail runs through its own bowl and the bit simply follows the line
    // again, with no material changing hands. Only a profile can be cut through by
    // a crossing, so an engraved pair is left alone, while an engraved stroke
    // running over a profile that will be cut free is still reported. A stroke
    // counts as engraving whether it closes or not: the O and the Q's bowl are
    // closed, and were flagged the moment lettering started being marked.
    const softA = !contours[one.contour].closed || engraved(one.contour)
    const softB = !contours[two.contour].closed || engraved(two.contour)
    if (softA && softB) return

    const count = polygons[one.contour].length
    const gap = Math.abs(one.index - two.index)
    // Neighbours always meet: that is the contour following itself.
    if (same && (gap <= 1 || gap >= count - 1)) return

    const shares =
      samePoint(one.a, two.a) || samePoint(one.a, two.b) || samePoint(one.b, two.a) || samePoint(one.b, two.b)
    // Two different contours meeting at a welded node, or one contour passing
    // back through a node it already uses, without crossing through: the cutter
    // comes to a point and leaves again.
    if (shares && !same) return

    const point = crossing(one.a, one.b, two.a, two.b)
    if (!point) return

    const tag = `${Math.round(point.x * 100)}:${Math.round(point.y * 100)}`
    if (seen.has(tag)) return
    seen.add(tag)

    issues.push({ kind: same ? 'self' : 'collision', point, a: one.contour, b: two.contour })
  }

  for (const bucket of buckets.values()) {
    for (let i = 0; i < bucket.length; i++) {
      for (let j = i + 1; j < bucket.length; j++) test(bucket[i], bucket[j])
    }
  }

  return { issues, contours: contours.length, length }
}

/* ------------------------------------------------------------------ *
 * Clearing a collision
 * ------------------------------------------------------------------ */

export interface ClearanceMove {
  /** Every node of the piece that moves, so the whole piece goes together. */
  nodes: NodeId[]
  dx: number
  dy: number
}

/**
 * How far to move each colliding piece to clear the piece it runs into by `gap`.
 *
 * The translation is the shortest axis-aligned way out of the overlap — whichever
 * of the two boxes overlaps less — plus the gap, so the two pieces end up apart by
 * at least the bit. Boxes are outline boxes, bulges included, so the round end of
 * a capsule counts for its full reach.
 *
 * Which piece moves: a piece that sits inside another one — a hole, or a motif
 * nested in a frame — stays where it is, because moving it out of its own part
 * would leave a hole floating in the air; the piece that ran into it gets out of
 * the way instead. Otherwise the smaller piece moves, which on a plaque is
 * usually the motif dropped onto the base.
 */
export function collisionMoves(doc: Doc, gap: number, step = 1.5): ClearanceMove[] {
  const contours = contoursOf(doc).filter((contour) => contour.edges.length > 0)
  const issues = checkDrawing(doc, step).issues.filter((issue) => issue.kind === 'collision')
  if (issues.length === 0 || gap <= 0) return []

  // Two overlapping pieces cross more than once; they only need one move.
  const pairs = new Map<string, { a: number; b: number }>()
  for (const issue of issues) {
    const key = `${Math.min(issue.a, issue.b)}:${Math.max(issue.a, issue.b)}`
    if (!pairs.has(key)) pairs.set(key, { a: Math.min(issue.a, issue.b), b: Math.max(issue.a, issue.b) })
  }

  const nodeList = contours.map((contour) => [...new Set(contour.nodes)])
  const boxes = nodeList.map((nodes) => outlineBounds(doc, nodes))
  const polygons = contours.map((contour) =>
    sampleContourPoints(doc, contour.nodes, contour.edges, step * 2, contour.closed),
  )

  const area = (i: number): number => {
    const box = boxes[i]
    return box ? (box.maxX - box.minX) * (box.maxY - box.minY) : 0
  }

  const nested = contours.map((_, i) =>
    nodeList[i].length > 0 &&
    contours.some(
      (__, j) =>
        j !== i &&
        polygons[j].length > 3 &&
        nodeList[i].every((id) => {
          const n = doc.nodes[id]
          return n ? pointInPolygon(n, polygons[j]) : false
        }),
    ),
  )

  const moves: ClearanceMove[] = []

  for (const pair of pairs.values()) {
    const { a, b } = pair
    const boxA = boxes[a]
    const boxB = boxes[b]
    if (!boxA || !boxB) continue

    let mover: number
    let other: number
    if (nested[a] !== nested[b]) {
      mover = nested[a] ? b : a
    } else if (area(a) !== area(b)) {
      mover = area(a) < area(b) ? a : b
    } else {
      mover = nodeList[a].length <= nodeList[b].length ? a : b
    }
    other = mover === a ? b : a

    const m = boxes[mover] as NonNullable<(typeof boxes)[number]>
    const o = boxes[other] as NonNullable<(typeof boxes)[number]>

    // How far the mover has to travel along one axis to slip past the other
    // piece and still leave the gap. Both directions, because the way out is
    // the shorter side, not the side the centres suggest.
    const out = (mLo: number, mHi: number, oLo: number, oHi: number): [number, number] => [
      oHi - mLo + gap, // forwards
      mHi - oLo + gap, // backwards
    ]

    const [xUp, xDown] = out(m.minX, m.maxX, o.minX, o.maxX)
    const [yUp, yDown] = out(m.minY, m.maxY, o.minY, o.maxY)
    const best = Math.min(xUp, xDown, yUp, yDown)

    if (best === xUp) moves.push({ nodes: nodeList[mover], dx: best, dy: 0 })
    else if (best === xDown) moves.push({ nodes: nodeList[mover], dx: -best, dy: 0 })
    else if (best === yUp) moves.push({ nodes: nodeList[mover], dx: 0, dy: best })
    else moves.push({ nodes: nodeList[mover], dx: 0, dy: -best })
  }

  return moves
}

/** One line describing the check, or null when the path is clear. */
export function describeCheck(check: PathCheck): string | null {
  if (check.issues.length === 0) return null
  const self = check.issues.filter((issue) => issue.kind === 'self').length
  const collisions = check.issues.length - self
  const parts: string[] = []
  if (self > 0) parts.push(`${self} self-crossing${self === 1 ? '' : 's'}`)
  if (collisions > 0) parts.push(`${collisions} contour collision${collisions === 1 ? '' : 's'}`)
  return parts.join(' · ')
}
