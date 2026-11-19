import { arcInfo, sampleEdge } from './arc'
import { buildRecipe, createDoc } from './doc'
import type { Compensation, Doc, EdgeId, KerfSettings, NodeId, Vec } from './types'

export type { Compensation, KerfSettings }

/**
 * Cutter compensation: the path the bit actually has to travel.
 *
 * The drawing is the line you want cut. A cutter of diameter D has its centre D/2
 * from that line, on the side that keeps the part the size you drew — outside a
 * part, inside a hole. This module turns a drawing into that centre path.
 *
 * The geometry follows the way the machine moves, not the way polygon offsetting
 * is usually described:
 *
 * - each edge is offset exactly — a line stays a line, an arc becomes a concentric
 *   arc — so a circle stays a circle;
 * - a corner the cutter turns *away* from the material is rounded by an arc of
 *   the cutter radius about the vertex, because that is literally the path the
 *   bit sweeps as it rolls around it;
 * - a corner it turns *into* the material is trimmed to where the two offset
 *   edges meet, which is the miter the bit takes.
 *
 * Stretches where the offset folds back on itself — a slot narrower than the
 * cutter — are removed, and contours no cutter of this size can follow are
 * reported rather than silently producing a fold in the export.
 */

export const KERF_OFF: KerfSettings = { diameter: 6, mode: 'off', relief: 'off' }

/**
 * A corner the bit could not clear, kept for corner relief.
 *
 * The offset builds a miter wherever the cutter turns into the material, because
 * that is the sharpest point its centre can reach. That is also exactly where a
 * round bit leaves a radius behind instead of a square corner, so the miters are
 * the list of places that need a relief hole.
 */
export interface CornerRelief {
  /** The corner of the drawing itself, where the relief is centred. */
  point: Vec
  /** Direction of travel leaving the corner, for a T-bone that follows an edge. */
  dir: Vec
  /** How sharply the path turns there, in radians. */
  turn: number
}

export interface CutContour {
  points: Vec[]
  edges: { a: number; b: number; bulge: number }[]
  /** +1 the path runs outside the drawn line, −1 inside it. */
  side: 1 | -1
  /** How many other contours enclose this one: even is a part, odd is a hole. */
  depth: number
  /** Corners on this contour that a round bit would leave rounded. */
  relief: CornerRelief[]
}

export interface CutResult {
  contours: CutContour[]
  /** Contours that do not close — left alone, since a cutter cannot follow them. */
  openChains: number
  /**
   * Closed contours marked as engraving, like the O of a word. They are left on
   * the line rather than offset: a letter has no inside to move the bit into.
   */
  engraveLoops: number
  /** Contours the cutter cannot fit at this diameter. */
  collapsed: number
  /** Relief holes added to the cut path, when relief is on. */
  relief: { x: number; y: number; radius: number }[]
}

const EPS = 1e-9

/* ------------------------------------------------------------------ *
 * Contours
 * ------------------------------------------------------------------ */

export interface Contour {
  /**
   * The walk: edge i runs from nodes[i] to nodes[i + 1].
   *
   * A closed ring repeats its first node, so it carries one node per edge and
   * wraps; an open chain carries the node it ends on as well, so it always has
   * one more node than edges. Open chains used to be stored without that last
   * node, which quietly shortened every engraving path by its final segment.
   */
  nodes: NodeId[]
  edges: EdgeId[]
  closed: boolean
}

const unit = (p: Vec): Vec => {
  const len = Math.hypot(p.x, p.y) || 1
  return { x: p.x / len, y: p.y / len }
}

/**
 * Walk the drawing into separate contours.
 *
 * A contour is a run of edges where every node carries exactly two of them — a
 * closed ring, or an open chain when the ends do not meet. Where three edges meet,
 * as at the middle joint of a Y, the fork is followed as far as it goes and the
 * other branches become chains of their own: every edge belongs to exactly one
 * contour, because a cutter that is told to engrave a letter still has to follow
 * all of it, lifting between strokes.
 */
export function contoursOf(doc: Doc): Contour[] {
  const byNode = new Map<NodeId, EdgeId[]>()
  const link = (node: NodeId, edge: EdgeId): void => {
    const list = byNode.get(node)
    if (list) list.push(edge)
    else byNode.set(node, [edge])
  }
  for (const edge of Object.values(doc.edges)) {
    link(edge.a, edge.id)
    link(edge.b, edge.id)
  }

  const seen = new Set<EdgeId>()
  const contours: Contour[] = []

  for (const first of Object.values(doc.edges)) {
    if (seen.has(first.id)) continue

    // Collect the whole connected component first, so a branch is counted once.
    const component: EdgeId[] = []
    const queue: EdgeId[] = [first.id]
    seen.add(first.id)
    while (queue.length > 0) {
      const id = queue.pop() as EdgeId
      component.push(id)
      const edge = doc.edges[id]
      if (!edge) continue
      for (const node of [edge.a, edge.b]) {
        for (const next of byNode.get(node) ?? []) {
          if (seen.has(next)) continue
          seen.add(next)
          queue.push(next)
        }
      }
    }

    const used = new Set<EdgeId>()
    const pending = (): EdgeId[] => component.filter((id) => !used.has(id) && doc.edges[id])
    // A chain reads best from a free end; a ring has none and starts anywhere.
    const looseEnd = (id: EdgeId): boolean => {
      const edge = doc.edges[id]
      if (!edge) return false
      return (byNode.get(edge.a)?.length ?? 0) === 1 || (byNode.get(edge.b)?.length ?? 0) === 1
    }

    while (pending().length > 0) {
      const start = pending().find(looseEnd) ?? pending()[0]
      const nodes: NodeId[] = []
      const edges: EdgeId[] = []
      let closed = false
      let current: NodeId = doc.edges[start].a
      let edgeId: EdgeId | null = start

      while (edgeId) {
        const edge = doc.edges[edgeId]
        if (!edge) break
        used.add(edgeId)
        nodes.push(current)
        edges.push(edgeId)
        current = edge.a === current ? edge.b : edge.a

        if (current === nodes[0] && pending().length === 0) {
          closed = true
          break
        }
        const options = (byNode.get(current) ?? []).filter((id) => !used.has(id))
        edgeId = options.length === 1 ? options[0] : null
      }

      // An open chain ends on a node no edge leaves from; it is part of the walk.
      if (!closed) nodes.push(current)

      contours.push({ nodes, edges, closed: closed && nodes.length === edges.length })
    }
  }

  return contours
}

function signedArea(points: Vec[]): number {
  let sum = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i]
    const b = points[(i + 1) % points.length]
    sum += a.x * b.y - b.x * a.y
  }
  return sum / 2
}

export function pointInPolygon(p: Vec, poly: Vec[]): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]
    const b = poly[j]
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y + EPS) + a.x) {
      inside = !inside
    }
  }
  return inside
}

/* ------------------------------------------------------------------ *
 * One edge, sampled with its inward normal
 * ------------------------------------------------------------------ */

interface Run {
  points: Vec[]
  /** Left-of-travel unit normal at each point. */
  normals: Vec[]
  tangentStart: Vec
  tangentEnd: Vec
}

function sampleRun(from: Vec, to: Vec, bulge: number, step: number): Run {
  const info = arcInfo(from, to, bulge)

  if (!info) {
    const length = Math.hypot(to.x - from.x, to.y - from.y)
    const count = Math.max(1, Math.ceil(length / step))
    const tangent = unit({ x: to.x - from.x, y: to.y - from.y })
    const normal = { x: -tangent.y, y: tangent.x }
    const points: Vec[] = []
    const normals: Vec[] = []
    for (let i = 0; i <= count; i++) {
      const t = i / count
      points.push({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t })
      normals.push(normal)
    }
    return { points, normals, tangentStart: tangent, tangentEnd: tangent }
  }

  const count = Math.max(2, Math.ceil((Math.abs(info.sweep) * info.radius) / step))
  const direction = Math.sign(info.sweep) || 1
  const points: Vec[] = []
  const normals: Vec[] = []

  for (let i = 0; i <= count; i++) {
    const angle = info.startAngle + info.sweep * (i / count)
    const radial = { x: Math.cos(angle), y: Math.sin(angle) }
    points.push({ x: info.center.x + radial.x * info.radius, y: info.center.y + radial.y * info.radius })
    // Left of travel points at the centre on a CCW arc, away from it on a CW one.
    normals.push({ x: -radial.x * direction, y: -radial.y * direction })
  }

  const tangentAt = (angle: number): Vec => ({
    x: -Math.sin(angle) * direction,
    y: Math.cos(angle) * direction,
  })

  return {
    points,
    normals,
    tangentStart: tangentAt(info.startAngle),
    tangentEnd: tangentAt(info.startAngle + info.sweep),
  }
}

function sampleContour(doc: Doc, contour: Contour, step: number): Vec[] {
  const points: Vec[] = []
  const count = contour.edges.length

  for (let i = 0; i < count; i++) {
    const edge = doc.edges[contour.edges[i]]
    if (!edge) continue
    const fromNode = doc.nodes[contour.nodes[i]]
    const toNode = doc.nodes[contour.nodes[(i + 1) % count]]
    if (!fromNode || !toNode) continue
    // Follow the walk, not the edge's own a→b: a ring can traverse an edge
    // backwards, and an arc read backwards swaps the sign of its bulge.
    const bulge = edge.a === contour.nodes[i] ? edge.bulge : -edge.bulge
    const run = sampleRun(fromNode, toNode, bulge, step)
    points.push(...(points.length === 0 ? run.points : run.points.slice(1)))
  }

  return points
}

/* ------------------------------------------------------------------ *
 * Offsetting one ring
 * ------------------------------------------------------------------ */

function miterPoint(e1: Vec, t1: Vec, e2: Vec, t2: Vec): Vec | null {
  const cross = t1.x * t2.y - t1.y * t2.x
  if (Math.abs(cross) < 1e-6) return null
  const a = ((e2.x - e1.x) * t2.y - (e2.y - e1.y) * t2.x) / cross
  return { x: e1.x + t1.x * a, y: e1.y + t1.y * a }
}

interface Recipe {
  points: Vec[]
  edges: { a: number; b: number; bulge: number }[]
  relief: CornerRelief[]
}

/**
 * Offset one closed ring into a recipe of exact lines and arcs.
 *
 * Each edge is offset on its own — a line stays a line, an arc becomes a
 * concentric arc with the same sweep, so a circle stays one circle — and the
 * corners are joined the way the cutter meets them.
 */
function offsetRing(
  doc: Doc,
  contour: Contour,
  radius: number,
  side: 1 | -1,
  orientation: 1 | -1,
): Recipe | null {
  const count = contour.edges.length
  if (count < 2) return null

  const vertices: Vec[] = []
  const starts: Vec[] = []
  const ends: Vec[] = []
  const tangentStart: Vec[] = []
  const tangentEnd: Vec[] = []
  const arcs: Array<{ centre: Vec; radius: number; sweep: number } | null> = []

  // Interior sits left of travel on a CCW ring and right on a CW one.
  const along = -radius * side * orientation

  for (let i = 0; i < count; i++) {
    const edge = doc.edges[contour.edges[i]]
    const from = doc.nodes[contour.nodes[i]]
    const to = doc.nodes[contour.nodes[(i + 1) % count]]
    if (!edge || !from || !to) return null

    const bulge = edge.a === contour.nodes[i] ? edge.bulge : -edge.bulge
    const info = arcInfo(from, to, bulge)
    let start: Vec
    let end: Vec
    let t0: Vec
    let t1: Vec

    if (!info) {
      t0 = unit({ x: to.x - from.x, y: to.y - from.y })
      t1 = t0
      const normal = { x: -t0.y, y: t0.x }
      start = { x: from.x + normal.x * along, y: from.y + normal.y * along }
      end = { x: to.x + normal.x * along, y: to.y + normal.y * along }
      arcs.push(null)
    } else {
      const offsetRadius = info.radius - along * Math.sign(info.sweep)
      if (offsetRadius <= 1e-6) return null

      const at = (angle: number): Vec => ({
        x: info.center.x + Math.cos(angle) * offsetRadius,
        y: info.center.y + Math.sin(angle) * offsetRadius,
      })
      const direction = (Math.sign(info.sweep) || 1) as 1 | -1
      const angleStart = info.startAngle
      const angleEnd = info.startAngle + info.sweep

      start = at(angleStart)
      end = at(angleEnd)
      t0 = { x: -Math.sin(angleStart) * direction, y: Math.cos(angleStart) * direction }
      t1 = { x: -Math.sin(angleEnd) * direction, y: Math.cos(angleEnd) * direction }
      arcs.push({ centre: info.center, radius: offsetRadius, sweep: info.sweep })
    }

    vertices.push(to)
    starts.push(start)
    ends.push(end)
    tangentStart.push(t0)
    tangentEnd.push(t1)
  }

  // Decide every corner first: a miter pulls the two offset edges back to where
  // they meet, a round join leaves them and adds the arc between them.
  const joinBulge: Array<number | null> = []
  const relief: CornerRelief[] = []
  for (let k = 0; k < count; k++) {
    const next = (k + 1) % count
    const gap = Math.hypot(starts[next].x - ends[k].x, starts[next].y - ends[k].y)
    if (gap < 1e-6) {
      joinBulge.push(null)
      continue
    }

    const cross = tangentEnd[k].x * tangentStart[next].y - tangentEnd[k].y * tangentStart[next].x
    const rounds = Math.abs(cross) > 1e-9 && cross > 0 === side * orientation > 0

    if (rounds) {
      const vertex = vertices[k]
      const a0 = Math.atan2(ends[k].y - vertex.y, ends[k].x - vertex.x)
      const a1 = Math.atan2(starts[next].y - vertex.y, starts[next].x - vertex.x)
      let sweep = a1 - a0
      while (sweep > Math.PI) sweep -= Math.PI * 2
      while (sweep < -Math.PI) sweep += Math.PI * 2
      joinBulge.push(Math.tan(sweep / 4))
      continue
    }

    const meeting = miterPoint(ends[k], tangentEnd[k], starts[next], tangentStart[next])
    if (meeting && Math.hypot(meeting.x - ends[k].x, meeting.y - ends[k].y) < radius * 6) {
      ends[k] = meeting
      starts[next] = meeting
      joinBulge.push(null)
    } else {
      joinBulge.push(0)
    }

    // Either way the centre path turns a corner here, so a round bit leaves a
    // radius in the material. The corner of the drawing is where it gets cleared.
    const turn = Math.acos(
      Math.max(-1, Math.min(1, tangentEnd[k].x * tangentStart[next].x + tangentEnd[k].y * tangentStart[next].y)),
    )
    relief.push({ point: { ...vertices[k] }, dir: { ...tangentStart[next] }, turn })
  }

  const points: Vec[] = []
  const edges: { a: number; b: number; bulge: number }[] = []

  const add = (p: Vec): number => {
    const last = points[points.length - 1]
    if (last && Math.hypot(last.x - p.x, last.y - p.y) < 1e-9) return points.length - 1
    points.push({ x: p.x, y: p.y })
    return points.length - 1
  }

  const push = (from: Vec, to: Vec, bulge: number): void => {
    if (Math.hypot(to.x - from.x, to.y - from.y) < 1e-9) return
    const a = add(from)
    const b = add(to)
    if (a !== b) edges.push({ a, b, bulge })
  }

  for (let k = 0; k < count; k++) {
    const next = (k + 1) % count
    const arc = arcs[k]
    const bulge = arc ? arcBulge(arc.centre, starts[k], ends[k], arc.sweep) : 0
    if (bulge === null) return null
    push(starts[k], ends[k], bulge)

    const join = joinBulge[k]
    if (join !== null) push(ends[k], starts[next], join)
  }

  // Close the ring: the last point of the last join must be the first point.
  if (edges.length < count) return null
  const lastEdge = edges[edges.length - 1]
  if (lastEdge.b === 0) {
    // already closed
  } else if (Math.hypot(points[lastEdge.b].x - points[0].x, points[lastEdge.b].y - points[0].y) < 1e-6) {
    lastEdge.b = 0
  } else {
    edges.push({ a: lastEdge.b, b: 0, bulge: 0 })
  }

  return { points, edges, relief }
}

/**
 * Bulge for the arc through two points on a known circle.
 *
 * The sweep is chosen as the turn nearest the original one, so a trimmed
 * semicircle stays a semicircle instead of flipping to the other side.
 */
function arcBulge(centre: Vec, from: Vec, to: Vec, originalSweep: number): number | null {
  const a0 = Math.atan2(from.y - centre.y, from.x - centre.x)
  const a1 = Math.atan2(to.y - centre.y, to.x - centre.x)
  let sweep = a1 - a0
  while (sweep - originalSweep > Math.PI) sweep -= Math.PI * 2
  while (sweep - originalSweep < -Math.PI) sweep += Math.PI * 2
  if (Math.abs(sweep) < 1e-9) return null
  return Math.tan(sweep / 4)
}

/* ------------------------------------------------------------------ *
 * Folds and fitting
 * ------------------------------------------------------------------ */

function distanceToPolyline(p: Vec, poly: Vec[]): number {
  let best = Infinity
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]
    const b = poly[(i + 1) % poly.length]
    const dx = b.x - a.x
    const dy = b.y - a.y
    const lenSq = dx * dx + dy * dy
    const t = lenSq > EPS ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq)) : 0
    const d = Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t))
    if (d < best) best = d
  }
  return best
}

/** Dense points along a recipe, for checking it against the drawing. */
function recipeOutline(recipe: Recipe): Vec[] {
  const out: Vec[] = []
  for (const edge of recipe.edges) {
    const a = recipe.points[edge.a]
    const b = recipe.points[edge.b]
    if (!a || !b) continue
    const run = sampleEdge(a, b, edge.bulge, 12)
    out.push(...(out.length === 0 ? run : run.slice(1)))
  }
  return out
}

/**
 * Does any part of the offset come closer to the drawing than the cutter radius?
 *
 * That means the offset folded back on itself — a slot narrower than the bit —
 * and no tool of this size can cut it without gouging.
 */
function foldsBack(recipe: Recipe, original: Vec[], radius: number): boolean {
  const limit = radius * 0.98
  return recipeOutline(recipe).some((p) => distanceToPolyline(p, original) < limit)
}

/* ------------------------------------------------------------------ *
 * Public API
 * ------------------------------------------------------------------ */

/** A point just inside a ring, safe for a containment test. */
function interiorProbe(points: Vec[], orientation: 1 | -1): Vec {
  let index = 0
  for (let i = 1; i < points.length; i++) if (points[i].y > points[index].y) index = i

  const prev = points[(index - 1 + points.length) % points.length]
  const next = points[(index + 1) % points.length]
  const tangent = unit({ x: next.x - prev.x, y: next.y - prev.y })
  const left = { x: -tangent.y, y: tangent.x }
  // Interior is left of travel when the ring is CCW, right when it is CW.
  return {
    x: points[index].x + left.x * 0.05 * orientation,
    y: points[index].y + left.y * 0.05 * orientation,
  }
}

export function offsetContours(doc: Doc, kerf: KerfSettings): CutResult {
  const radius = Math.abs(kerf.diameter) / 2
  const result: CutResult = { contours: [], openChains: 0, engraveLoops: 0, collapsed: 0, relief: [] }
  if (kerf.mode === 'off' || radius <= 0) return result

  const step = Math.max(0.2, Math.min(1.2, radius / 3))

  const all = contoursOf(doc)
  const engraved = (contour: Contour): boolean =>
    contour.edges.some((id) => doc.edges[id]?.engrave === true)
  const rings = all.filter((contour) => contour.closed && !engraved(contour))
  const loops = all.filter((contour) => contour.closed && engraved(contour))
  result.openChains = all.length - rings.length - loops.length
  result.engraveLoops = loops.length

  const sampled = rings
    .map((contour) => {
      const points = sampleContour(doc, contour, step)
      if (points.length < 3) return null
      return { contour, points, orientation: (signedArea(points) > 0 ? 1 : -1) as 1 | -1 }
    })
    .filter((entry): entry is { contour: Contour; points: Vec[]; orientation: 1 | -1 } => entry !== null)

  for (const ring of sampled) {
    const probe = interiorProbe(ring.points, ring.orientation)
    let depth = 0
    for (const other of sampled) {
      if (other === ring) continue
      if (pointInPolygon(probe, other.points)) depth++
    }

    const side: 1 | -1 =
      kerf.mode === 'auto' ? (depth % 2 === 0 ? 1 : -1) : kerf.mode === 'outside' ? 1 : -1

    const recipe = offsetRing(doc, ring.contour, radius, side, ring.orientation)
    if (!recipe || foldsBack(recipe, ring.points, radius)) {
      result.collapsed++
      continue
    }

    result.contours.push({ ...recipe, side, depth })
  }

  return result
}

/**
 * The cut path as a drawing of its own, ready for the SVG and DXF writers.
 *
 * Marker points come across unchanged: they are drill marks, not cutting
 * geometry, so the cutter has no opinion about them.
 */
export function cutDocument(doc: Doc, kerf: KerfSettings): { doc: Doc; result: CutResult } | null {
  if (kerf.mode === 'off' || Math.abs(kerf.diameter) <= 0) return null

  const result = offsetContours(doc, kerf)
  const cut = createDoc(doc.name)
  cut.frame = doc.frame ? { ...doc.frame } : null
  // The DXF writer names its layers from these, and a cut file that lost them
  // would export at the default depths rather than the drawing's own.
  cut.layers = { ...doc.layers }
  // Holding tabs, the stock and the bits are properties of the job, not of the
  // geometry: a compensated path is the file that actually gets cut, so it keeps
  // them. Dropping the tabs here would quietly undo them on every offset export.
  cut.tabs = { ...doc.tabs }
  cut.thickness = doc.thickness
  cut.cutBits = { ...(doc.cutBits ?? {}) }
  cut.kerf = doc.kerf ? { ...doc.kerf } : null

  for (const contour of result.contours) {
    buildRecipe(cut, { points: contour.points, edges: contour.edges })
  }

  // An open path has no inside or outside to move to, and it is exactly what
  // lettering produces: the bit engraves along the line as drawn. Leaving them
  // out would mean letters silently missing from a compensated cut file.
  for (const contour of contoursOf(doc)) {
    const engraved = contour.edges.some((id) => doc.edges[id]?.engrave === true)
    if ((contour.closed && !engraved) || contour.edges.length === 0) continue

    const points: Vec[] = []
    const edges: { a: number; b: number; bulge: number }[] = []
    for (let i = 0; i < contour.edges.length; i++) {
      const edge = doc.edges[contour.edges[i]]
      const from = doc.nodes[contour.nodes[i]]
      const to = doc.nodes[contour.nodes[i + 1]]
      if (!edge || !from || !to) continue
      points.push({ x: from.x, y: from.y })
      edges.push({
        a: points.length - 1,
        b: points.length,
        bulge: edge.a === from.id ? edge.bulge : -edge.bulge,
        // The mark travels with the stroke, or the copy's own layering would
        // read a closed letter as a profile and export it as one.
        ...(engraved ? { engrave: true as const } : {}),
      })
    }
    // The walk carries the node the chain ends on after its last edge.
    const end = doc.nodes[contour.nodes[contour.nodes.length - 1]]
    if (points.length === 0 || !end) continue
    points.push({ x: end.x, y: end.y })
    buildRecipe(cut, { points, edges })
  }

  for (const node of Object.values(doc.nodes)) {
    const used = Object.values(doc.edges).some((edge) => edge.a === node.id || edge.b === node.id)
    if (!used) buildRecipe(cut, { points: [{ x: node.x, y: node.y }], edges: [] })
  }

  return { doc: cut, result }
}
