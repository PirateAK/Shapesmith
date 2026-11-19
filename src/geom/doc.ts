import {
  bulgeFrom3Points,
  dist,
  edgeBounds,
  edgePointAt,
} from './arc'
import type {
  Box,
  Doc,
  EdgeId,
  Frame,
  GEdge,
  GNode,
  NodeId,
  Selection,
  Underlay,
  Vec,
} from './types'
import { DEFAULT_CUT_LAYERS, DEFAULT_TABS, DEFAULT_THICKNESS, emptySelection } from './types'

/* ------------------------------------------------------------------ *
 * Document lifecycle
 * ------------------------------------------------------------------ */

export function createDoc(name = 'untitled'): Doc {
  return {
    version: 1,
    units: 'mm',
    name,
    nodes: {},
    edges: {},
    frame: null,
    image: null,
    kerf: null,
    layers: { ...DEFAULT_CUT_LAYERS },
    cutBits: {},
    thickness: DEFAULT_THICKNESS,
    tabs: { ...DEFAULT_TABS },
    nestMargin: 0,
    nextId: 0,
  }
}

function nextId(doc: Doc, prefix: string): string {
  doc.nextId += 1
  return `${prefix}${doc.nextId}`
}

export function nodeCount(doc: Doc): number {
  return Object.keys(doc.nodes).length
}

export function edgeCount(doc: Doc): number {
  return Object.keys(doc.edges).length
}

export function cloneDoc(doc: Doc): Doc {
  return structuredClone(doc)
}

/* ------------------------------------------------------------------ *
 * Nodes and edges
 * ------------------------------------------------------------------ */

export function addNode(doc: Doc, p: Vec): NodeId {
  const id = nextId(doc, 'n')
  doc.nodes[id] = { id, x: p.x, y: p.y }
  return id
}

/** Reuse an existing node (weld) or create a fresh one at that spot. */
export function nodeFor(doc: Doc, p: Vec, weldTol = 0.01): NodeId {
  if (weldTol > 0) {
    const existing = findNodeNear(doc, p, weldTol)
    if (existing) return existing
  }
  return addNode(doc, p)
}

export function addEdge(doc: Doc, a: NodeId, b: NodeId, bulge = 0): EdgeId {
  const id = nextId(doc, 'e')
  doc.edges[id] = { id, a, b, bulge }
  return id
}

/** Convenience: append a straight segment between two fresh/existing points. */
export function addSegment(doc: Doc, a: NodeId, b: NodeId, bulge = 0): EdgeId | null {
  if (a === b) return null
  return addEdge(doc, a, b, bulge)
}

/** Append a 3-point arc (falls back to a line when the points are collinear). */
export function addArc3(doc: Doc, pa: Vec, pt: Vec, pb: Vec): { a: NodeId; b: NodeId; id: EdgeId | null } {
  const bulge = bulgeFrom3Points(pa, pt, pb) ?? 0
  const a = nodeFor(doc, pa)
  const b = nodeFor(doc, pb)
  const id = addSegment(doc, a, b, bulge)
  return { a, b, id }
}

export function nodePos(doc: Doc, id: NodeId): Vec {
  const n = doc.nodes[id]
  return { x: n.x, y: n.y }
}

export function findNodeNear(doc: Doc, p: Vec, tol: number): NodeId | null {
  let best: NodeId | null = null
  let bestD = tol
  for (const n of Object.values(doc.nodes)) {
    const d = Math.hypot(n.x - p.x, n.y - p.y)
    if (d <= bestD) {
      best = n.id
      bestD = d
    }
  }
  return best
}

export function degree(doc: Doc, id: NodeId): number {
  let d = 0
  for (const e of Object.values(doc.edges)) if (e.a === id || e.b === id) d++
  return d
}

/* ------------------------------------------------------------------ *
 * Welding — the heart of the assembly model
 * ------------------------------------------------------------------ */

/**
 * Merge several nodes into one. All edges are rewired to the survivor and
 * edges that collapse (both ends on the same node) are dropped.
 * Returns the surviving node id.
 */
export function weld(doc: Doc, ids: NodeId[]): NodeId | null {
  const uniq = [...new Set(ids)].filter((id) => doc.nodes[id])
  if (uniq.length === 0) return null
  if (uniq.length === 1) return uniq[0]

  const keep = uniq[0]
  const merging = uniq.slice(1)

  // Survivor sits at the average so a weld never silently loses precision.
  let sx = 0
  let sy = 0
  for (const id of uniq) {
    sx += doc.nodes[id].x
    sy += doc.nodes[id].y
  }
  doc.nodes[keep].x = sx / uniq.length
  doc.nodes[keep].y = sy / uniq.length

  const dead = new Set(merging)
  for (const e of Object.values(doc.edges)) {
    if (dead.has(e.a)) e.a = keep
    if (dead.has(e.b)) e.b = keep
  }
  for (const id of merging) delete doc.nodes[id]

  for (const e of Object.values(doc.edges)) {
    if (e.a === e.b) delete doc.edges[e.id]
  }
  return keep
}

/** Weld every pair of nodes closer than `tol`. Fixes hairline gaps before export. */
export function weldCoincident(doc: Doc, tol: number): number {
  const ids = Object.keys(doc.nodes)
  const used = new Set<NodeId>()
  let welds = 0
  for (let i = 0; i < ids.length; i++) {
    if (used.has(ids[i])) continue
    const group = [ids[i]]
    for (let j = i + 1; j < ids.length; j++) {
      if (used.has(ids[j])) continue
      if (dist(doc.nodes[ids[i]], doc.nodes[ids[j]]) <= tol) {
        group.push(ids[j])
        used.add(ids[j])
      }
    }
    if (group.length > 1) {
      weld(doc, group)
      welds++
    }
  }
  return welds
}

/**
 * Detach edges from shared nodes: each selected edge gets its own private copies
 * of its endpoints. The inverse of welding, for undoing an accidental join.
 */
export function detachEdges(doc: Doc, edges: EdgeId[]): number {
  let detached = 0
  for (const id of edges) {
    const e = doc.edges[id]
    if (!e) continue
    if (degree(doc, e.a) > 1 || degree(doc, e.b) > 1) {
      if (degree(doc, e.a) > 1) {
        const p = nodePos(doc, e.a)
        e.a = addNode(doc, p)
      }
      if (degree(doc, e.b) > 1) {
        const p = nodePos(doc, e.b)
        e.b = addNode(doc, p)
      }
      detached++
    }
  }
  return detached
}

/* ------------------------------------------------------------------ *
 * Selection helpers
 * ------------------------------------------------------------------ */

export function nodesOfSelection(doc: Doc, sel: Selection): Set<NodeId> {
  const out = new Set<NodeId>()
  for (const id of sel.nodes) if (doc.nodes[id]) out.add(id)
  for (const id of sel.edges) {
    const e = doc.edges[id]
    if (!e) continue
    if (doc.nodes[e.a]) out.add(e.a)
    if (doc.nodes[e.b]) out.add(e.b)
  }
  return out
}

export function selectionIsEmpty(sel: Selection): boolean {
  return sel.nodes.size === 0 && sel.edges.size === 0
}

export function selectAll(doc: Doc): Selection {
  return {
    nodes: new Set(Object.keys(doc.nodes)),
    edges: new Set(Object.keys(doc.edges)),
  }
}

export function pruneSelection(doc: Doc, sel: Selection): void {
  for (const id of [...sel.nodes]) if (!doc.nodes[id]) sel.nodes.delete(id)
  for (const id of [...sel.edges]) if (!doc.edges[id]) sel.edges.delete(id)
}

export function deleteSelection(doc: Doc, sel: Selection): number {
  const hadEdges = new Set<NodeId>()
  for (const e of Object.values(doc.edges)) {
    hadEdges.add(e.a)
    hadEdges.add(e.b)
  }

  let removed = 0
  for (const id of sel.edges) {
    if (doc.edges[id]) {
      delete doc.edges[id]
      removed++
    }
  }
  for (const id of sel.nodes) {
    if (doc.nodes[id]) {
      delete doc.nodes[id]
      removed++
    }
  }

  // Drop edges left hanging off deleted nodes.
  for (const e of Object.values(doc.edges)) {
    if (!doc.nodes[e.a] || !doc.nodes[e.b]) {
      delete doc.edges[e.id]
      removed++
    }
  }

  // Drop nodes that just lost their last edge (marker points are untouched:
  // they never had edges, so they were never endpoints of a removed edge).
  const stillUsed = new Set<NodeId>()
  for (const e of Object.values(doc.edges)) {
    stillUsed.add(e.a)
    stillUsed.add(e.b)
  }
  for (const id of hadEdges) {
    if (!stillUsed.has(id) && doc.nodes[id] && !sel.nodes.has(id)) {
      delete doc.nodes[id]
      removed++
    }
  }

  sel.nodes.clear()
  sel.edges.clear()
  return removed
}

/* ------------------------------------------------------------------ *
 * Transforms
 * ------------------------------------------------------------------ */

/**
 * Turn the selection about a pivot — its own centre unless one is given.
 *
 * Arcs need no special handling: a bulge is the sweep of the arc and turning the
 * arc does not change how much of a circle it covers, so the bulges simply come
 * along. A right angle leaves only the rounding of cos 90° behind — a node moves
 * by about 1e-15 mm per quarter turn — so four turns come back to the start.
 */
export function rotateSelection(doc: Doc, sel: Selection, degrees: number, pivot?: Vec): number {
  if (!Number.isFinite(degrees) || degrees === 0) return 0

  const nodes = nodesOfSelection(doc, sel)
  if (nodes.size === 0) return 0

  const box = outlineBoundsOfSelection(doc, sel)
  const centre = pivot ?? (box ? { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 } : null)
  if (!centre) return 0

  const angle = (degrees * Math.PI) / 180
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)

  for (const id of nodes) {
    const node = doc.nodes[id]
    if (!node) continue
    const dx = node.x - centre.x
    const dy = node.y - centre.y
    node.x = centre.x + dx * cos - dy * sin
    node.y = centre.y + dx * sin + dy * cos
  }

  return nodes.size
}

export function translateSelection(doc: Doc, sel: Selection, dx: number, dy: number): void {
  for (const id of nodesOfSelection(doc, sel)) {
    doc.nodes[id].x += dx
    doc.nodes[id].y += dy
  }
}

/** Does the selection hold an arc? A bulge is a fraction of a circle, not a spline. */
export function selectionHasArcs(doc: Doc, sel: Selection): boolean {
  for (const id of sel.edges) {
    const edge = doc.edges[id]
    if (edge && Math.abs(edge.bulge) > 1e-9) return true
  }
  return false
}

/** Why a size could not be applied, so the caller can say which one it was. */
export type SizeRefusal = 'empty' | 'nothing' | 'flat' | 'arcs' | 'zero'

export interface SizePlan {
  /** Factors applied to x and y about the anchor. */
  sx: number
  sy: number
  /** Size the selection ends up, in millimetres. */
  width: number
  height: number
  /** True when one typed side drove both factors. */
  uniform: boolean
  /** The corner that stays put: the selection's lower-left. */
  anchor: Vec
}

export type SizePlanResult = { ok: true; plan: SizePlan } | { ok: false; reason: SizeRefusal }

/**
 * Work out an exact size for the selection, growing from its lower-left corner.
 *
 * The corner is the anchor for the same reason `placeSelection` uses it: stock
 * is zeroed at a corner, so "300 mm wide" should push the piece out to the
 * right and not shuffle it across the board.
 *
 * With `even` on, whichever side was typed drives both, so the piece keeps its
 * proportions. With it off each side moves alone — except on a selection that
 * holds arcs. An arc here is stored as a bulge, a fraction of a circle, and a
 * circle squashed on one axis is an ellipse this drawing cannot hold. Rather
 * than silently rebuilding every curve as a string of straight lines, that one
 * combination is refused and the caller explains it.
 */
export function sizePlan(
  doc: Doc,
  sel: Selection,
  target: { width?: number | null; height?: number | null; even?: boolean },
): SizePlanResult {
  const box = outlineBoundsOfSelection(doc, sel)
  if (!box) return { ok: false, reason: 'empty' }

  const spanX = box.maxX - box.minX
  const spanY = box.maxY - box.minY
  const wantW = Number.isFinite(target.width) ? (target.width as number) : null
  const wantH = Number.isFinite(target.height) ? (target.height as number) : null
  if (wantW === null && wantH === null) return { ok: false, reason: 'nothing' }
  if ((wantW !== null && wantW <= 0) || (wantH !== null && wantH <= 0)) {
    return { ok: false, reason: 'zero' }
  }

  const even = target.even ?? true
  let sx = 1
  let sy = 1
  let uniform = false

  if (even) {
    // Width wins when both are given: it is the side a plaque is described by.
    const useWidth = wantW !== null || wantH === null
    const value = useWidth ? wantW : wantH
    const span = useWidth ? spanX : spanY
    if (value === null) return { ok: false, reason: 'nothing' }
    if (span <= 1e-9) return { ok: false, reason: 'flat' }
    sx = value / span
    sy = sx
    uniform = true
  } else {
    if (wantW !== null) {
      if (spanX <= 1e-9) return { ok: false, reason: 'flat' }
      sx = wantW / spanX
    }
    if (wantH !== null) {
      if (spanY <= 1e-9) return { ok: false, reason: 'flat' }
      sy = wantH / spanY
    }
    if (Math.abs(sx - sy) > 1e-9 && selectionHasArcs(doc, sel)) return { ok: false, reason: 'arcs' }
  }

  return {
    ok: true,
    plan: {
      sx,
      sy,
      width: spanX * sx,
      height: spanY * sy,
      uniform,
      anchor: { x: box.minX, y: box.minY },
    },
  }
}

/**
 * Apply a size plan. Bulges ride along untouched, which is exactly right for a
 * uniform scale: an arc scaled evenly is still the same fraction of a circle.
 */
export function applySize(doc: Doc, sel: Selection, plan: SizePlan): void {
  for (const id of nodesOfSelection(doc, sel)) {
    const node = doc.nodes[id]
    node.x = plan.anchor.x + (node.x - plan.anchor.x) * plan.sx
    node.y = plan.anchor.y + (node.y - plan.anchor.y) * plan.sy
  }
}

/** Smallest a piece may be dragged down to, in millimetres. */
const MIN_DRAG_SIZE = 0.5

/**
 * The scale factors a corner drag implies, about the corner that stays put.
 *
 * Never through the anchor and never down to nothing: a piece dragged past its
 * own far corner would turn inside out, and a collapsed one has to be rebuilt.
 * With `even` — a piece holding arcs — both factors come from whichever axis the
 * pointer moved furthest, because a bulge cannot be squashed one way.
 */
export function cornerScale(
  from: Vec,
  anchor: Vec,
  target: Vec,
  even: boolean,
): { sx: number; sy: number } {
  const spanX = Math.abs(from.x - anchor.x)
  const spanY = Math.abs(from.y - anchor.y)

  let sx = spanX > 1e-9 ? (target.x - anchor.x) / (from.x - anchor.x) : 1
  let sy = spanY > 1e-9 ? (target.y - anchor.y) / (from.y - anchor.y) : 1

  const floorFor = (span: number): number => (span > 1e-9 ? Math.min(1, MIN_DRAG_SIZE / span) : 1)
  sx = Math.max(sx, floorFor(spanX))
  sy = Math.max(sy, floorFor(spanY))

  if (even) {
    const s = Math.abs(sx - 1) >= Math.abs(sy - 1) ? sx : sy
    sx = s
    sy = s
  }

  return { sx, sy }
}

/**
 * The one straight edge of a selection, when a line is all that is selected.
 *
 * An arc is left out on purpose: its "length" would be a sweep, and the field is
 * asking for the distance between two points.
 */
export function selectedLine(doc: Doc, sel: Selection): GEdge | null {
  if (sel.edges.size !== 1) return null
  const edge = doc.edges[[...sel.edges][0]]
  if (!edge) return null
  if (Math.abs(edge.bulge) > 1e-9) return null

  // A point selected alongside the line would be left behind by a resize, so the
  // fields describe only a selection that holds nothing but this edge.
  for (const id of nodesOfSelection(doc, sel)) {
    if (id !== edge.a && id !== edge.b) return null
  }
  return edge
}

/** Degrees, wrapped to 0–360, counter-clockwise from +X. */
export function lineAngleOf(a: Vec, b: Vec): number {
  const degrees = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI
  const wrapped = degrees % 360
  return wrapped < 0 ? wrapped + 360 : wrapped
}

export interface LineShape {
  id: EdgeId
  /** Distance between the ends, in millimetres. */
  length: number
  /** Direction from the fixed end to the moving end, 0–360°. */
  angle: number
  fixed: NodeId
  moving: NodeId
}

/**
 * Describe a selected line: how long it is, which way it points, and which end
 * has to move when either is typed.
 *
 * The free end moves. On a line hung off a joint — the usual case when a piece is
 * being assembled — that means it grows away from the joint and leaves the weld
 * where it is, instead of tearing the joint open and leaving a hairline gap.
 */
export function describeLine(doc: Doc, edge: GEdge): LineShape | null {
  const a = doc.nodes[edge.a]
  const b = doc.nodes[edge.b]
  if (!a || !b) return null

  const movesA = degree(doc, edge.a) <= 1 && degree(doc, edge.b) > 1
  const fixed = movesA ? edge.b : edge.a
  const moving = movesA ? edge.a : edge.b
  const from = doc.nodes[fixed]
  const to = doc.nodes[moving]

  return {
    id: edge.id,
    length: Math.hypot(to.x - from.x, to.y - from.y),
    angle: lineAngleOf(from, to),
    fixed,
    moving,
  }
}

/** Set a line's length, keeping its direction. The free end does the moving. */
export function setLineLength(doc: Doc, line: LineShape, length: number): boolean {
  if (!Number.isFinite(length) || length <= 1e-9) return false
  const fixed = doc.nodes[line.fixed]
  const moving = doc.nodes[line.moving]
  if (!fixed || !moving) return false

  let dx = moving.x - fixed.x
  let dy = moving.y - fixed.y
  const current = Math.hypot(dx, dy)
  if (current <= 1e-9) {
    // A line collapsed to a point has no direction to keep: grow it along +X.
    dx = 1
    dy = 0
  } else {
    dx /= current
    dy /= current
  }

  moving.x = fixed.x + dx * length
  moving.y = fixed.y + dy * length
  return true
}

/** Set a line's direction, keeping its length. 0° is +X, 90° is up the board. */
export function setLineAngle(doc: Doc, line: LineShape, degrees: number): boolean {
  if (!Number.isFinite(degrees)) return false
  const fixed = doc.nodes[line.fixed]
  const moving = doc.nodes[line.moving]
  if (!fixed || !moving) return false

  const length = Math.hypot(moving.x - fixed.x, moving.y - fixed.y)
  if (length <= 1e-9) return false

  const radians = (degrees * Math.PI) / 180
  moving.x = fixed.x + Math.cos(radians) * length
  moving.y = fixed.y + Math.sin(radians) * length
  return true
}

/**
 * Split a selection into the separate pieces it contains.
 *
 * Pieces are found by walking the document's own edges, not the selected ones, so
 * a rubber-band selection behaves the way the drawing looks: two shapes that
 * touch are one piece, two that don't are two.
 */
export function selectionParts(doc: Doc, sel: Selection): Selection[] {
  const nodes = nodesOfSelection(doc, sel)
  if (nodes.size === 0) return []

  const adjacent = new Map<NodeId, NodeId[]>()
  const link = (a: NodeId, b: NodeId): void => {
    const list = adjacent.get(a)
    if (list) list.push(b)
    else adjacent.set(a, [b])
  }
  for (const edge of Object.values(doc.edges)) {
    if (!nodes.has(edge.a) || !nodes.has(edge.b)) continue
    link(edge.a, edge.b)
    link(edge.b, edge.a)
  }

  const seen = new Set<NodeId>()
  const parts: Selection[] = []

  for (const start of nodes) {
    if (seen.has(start)) continue
    const group = new Set<NodeId>([start])
    seen.add(start)
    const queue = [start]
    while (queue.length > 0) {
      const id = queue.pop() as NodeId
      for (const next of adjacent.get(id) ?? []) {
        if (seen.has(next)) continue
        seen.add(next)
        group.add(next)
        queue.push(next)
      }
    }

    const edges = new Set<EdgeId>()
    for (const id of sel.edges) {
      const edge = doc.edges[id]
      if (edge && group.has(edge.a) && group.has(edge.b)) edges.add(id)
    }
    parts.push({ nodes: group, edges })
  }

  return parts
}

/**
 * Bounds of the geometry these nodes actually draw, arcs included.
 *
 * A node box is what the pencil touched; the outline is what the cutter follows.
 * A bulged edge can stand well outside its own endpoints — the round end of a
 * capsule is 17.5 mm past the line its nodes sit on — so spacing and placing use
 * this instead, or "1/8 in gap" would be 1/8 in between node boxes and the parts
 * would overlap by the bulge.
 */
export function outlineBounds(doc: Doc, ids: Iterable<NodeId>): Box | null {
  const nodes = new Set(ids)
  const box = boundsOfNodes(doc, nodes)
  if (!box) return null

  for (const edge of Object.values(doc.edges)) {
    if (Math.abs(edge.bulge) < 1e-9) continue
    if (!nodes.has(edge.a) || !nodes.has(edge.b)) continue
    const a = doc.nodes[edge.a]
    const b = doc.nodes[edge.b]
    if (!a || !b) continue
    const arc = edgeBounds(a, b, edge.bulge)
    if (arc.minX < box.minX) box.minX = arc.minX
    if (arc.minY < box.minY) box.minY = arc.minY
    if (arc.maxX > box.maxX) box.maxX = arc.maxX
    if (arc.maxY > box.maxY) box.maxY = arc.maxY
  }

  return box
}

/** Outline bounds of a whole selection, for laying pieces out on stock. */
export function outlineBoundsOfSelection(doc: Doc, sel: Selection): Box | null {
  return outlineBounds(doc, nodesOfSelection(doc, sel))
}

export type AlignMode = 'left' | 'right' | 'top' | 'bottom' | 'centreX' | 'centreY'

/**
 * How far each separate piece has to move to line up.
 *
 * The reference is the bounding box of the whole selection, so "left edges" means
 * every piece moves to the leftmost edge among them.
 */
export function alignmentMoves(
  doc: Doc,
  sel: Selection,
  mode: AlignMode,
): Array<{ part: Selection; dx: number; dy: number }> {
  const parts = selectionParts(doc, sel)
  const all = outlineBoundsOfSelection(doc, sel)
  if (!all) return []

  const cx = (all.minX + all.maxX) / 2
  const cy = (all.minY + all.maxY) / 2
  const moves: Array<{ part: Selection; dx: number; dy: number }> = []

  for (const part of parts) {
    const box = outlineBounds(doc, part.nodes)
    if (!box) continue
    let dx = 0
    let dy = 0
    if (mode === 'left') dx = all.minX - box.minX
    else if (mode === 'right') dx = all.maxX - box.maxX
    else if (mode === 'top') dy = all.maxY - box.maxY
    else if (mode === 'bottom') dy = all.minY - box.minY
    else if (mode === 'centreX') dx = cx - (box.minX + box.maxX) / 2
    else dy = cy - (box.minY + box.maxY) / 2
    moves.push({ part, dx, dy })
  }

  return moves
}

/** Line up the separate pieces in a selection. Returns how many moved. */
export function alignSelection(doc: Doc, sel: Selection, mode: AlignMode): number {
  let moved = 0
  for (const move of alignmentMoves(doc, sel, mode)) {
    if (Math.abs(move.dx) < 1e-9 && Math.abs(move.dy) < 1e-9) continue
    translateSelection(doc, move.part, move.dx, move.dy)
    moved++
  }
  return moved
}

export interface SpreadResult {
  axis: 'x' | 'y'
  /** Space left between neighbouring pieces; negative when they have to overlap. */
  gap: number
  parts: number
  moved: number
  /** Where each piece has to go. Empty when it is already evenly spread. */
  moves: Array<{ part: Selection; dx: number; dy: number }>
  /** True when the gap was typed rather than worked out from the row's extent. */
  typed: boolean
}

/**
 * Plan a spread of three or more pieces along the axis they lie on.
 *
 * With no `exactGap` the two end pieces stay where they are and everything
 * between them is respaced, which is what you want after dropping a rough row:
 * the row keeps its overall extent and you never have to work out where the ends
 * should be. With a typed gap the first piece stays put and the rest follow it at
 * that spacing, so the row is exactly as tight or as loose as the job needs.
 *
 * Gaps, not centres, either way: a border of different-sized motifs has to look
 * evenly spaced rather than evenly pitched.
 *
 * Returns null when there are fewer than three pieces — two pieces have no
 * in-between to space.
 */
export function spreadPlan(
  doc: Doc,
  sel: Selection,
  exactGap?: number | null,
): SpreadResult | null {
  const parts = selectionParts(doc, sel)
  if (parts.length < 3) return null

  const boxes = parts
    .map((part) => ({ part, box: outlineBounds(doc, part.nodes) }))
    .filter((entry): entry is { part: Selection; box: Box } => entry.box !== null)
  if (boxes.length < 3) return null

  const all = outlineBoundsOfSelection(doc, sel)
  if (!all) return null
  // The axis the pieces are actually laid out along: a row is wider than it is
  // tall, a column the other way round.
  const axis: 'x' | 'y' = all.maxX - all.minX >= all.maxY - all.minY ? 'x' : 'y'
  const min = (b: Box): number => (axis === 'x' ? b.minX : b.minY)
  const max = (b: Box): number => (axis === 'x' ? b.maxX : b.maxY)
  const size = (b: Box): number => max(b) - min(b)

  boxes.sort((a, b) => min(a.box) - min(b.box) || max(a.box) - max(b.box))

  const typed = typeof exactGap === 'number' && Number.isFinite(exactGap)
  const span = max(boxes[boxes.length - 1].box) - min(boxes[0].box)
  const used = boxes.reduce((sum, entry) => sum + size(entry.box), 0)
  const gap = typed ? (exactGap as number) : (span - used) / (boxes.length - 1)

  let cursor = min(boxes[0].box)
  const moves: Array<{ part: Selection; dx: number; dy: number }> = []

  for (const entry of boxes) {
    const delta = cursor - min(entry.box)
    cursor += size(entry.box) + gap
    if (Math.abs(delta) < 1e-9) continue
    moves.push({
      part: entry.part,
      dx: axis === 'x' ? delta : 0,
      dy: axis === 'x' ? 0 : delta,
    })
  }

  return { axis, gap, parts: boxes.length, moved: moves.length, moves, typed }
}

/** Apply a spread. Returns how many pieces moved. */
export function spreadEvenly(doc: Doc, sel: Selection, exactGap?: number | null): number {
  const plan = spreadPlan(doc, sel, exactGap)
  if (!plan) return 0
  for (const move of plan.moves) translateSelection(doc, move.part, move.dx, move.dy)
  return plan.moves.length
}

/* ------------------------------------------------------------------ *
 * Packing
 * ------------------------------------------------------------------ */

export interface PackResult {
  axis: 'x' | 'y'
  gap: number
  parts: number
  /** Where each piece has to go. Empty when it is already at that spacing. */
  moves: Array<{ part: Selection; dx: number; dy: number }>
}

/**
 * Plan a row of pieces at exactly one gap apart.
 *
 * A spread needs three pieces, because it evens out the gaps already inside a
 * row. Packing needs only two: there is a target spacing whether or not anything
 * sits in between. The first piece stays where it is and the rest follow it, so a
 * row tightens up towards the first piece rather than drifting — that means the
 * parts keep their place on the stock while the spacing between them is set.
 *
 * Spacing is between outlines, not centres, so a row of different-width parts ends
 * up with equal gaps the way the eye reads it.
 */
export function packPlan(doc: Doc, sel: Selection, gap: number): PackResult | null {
  if (!Number.isFinite(gap) || gap < 0) return null

  const parts = selectionParts(doc, sel)
  if (parts.length < 2) return null

  const boxes = parts
    .map((part) => ({ part, box: outlineBounds(doc, part.nodes) }))
    .filter((entry): entry is { part: Selection; box: Box } => entry.box !== null)
  if (boxes.length < 2) return null

  const all = outlineBoundsOfSelection(doc, sel)
  if (!all) return null
  const axis: 'x' | 'y' = all.maxX - all.minX >= all.maxY - all.minY ? 'x' : 'y'
  const min = (b: Box): number => (axis === 'x' ? b.minX : b.minY)
  const max = (b: Box): number => (axis === 'x' ? b.maxX : b.maxY)

  boxes.sort((a, b) => min(a.box) - min(b.box))

  let cursor = min(boxes[0].box)
  const moves: Array<{ part: Selection; dx: number; dy: number }> = []

  for (const entry of boxes) {
    const delta = cursor - min(entry.box)
    cursor = cursor + (max(entry.box) - min(entry.box)) + gap
    if (Math.abs(delta) < 1e-9) continue
    moves.push({
      part: entry.part,
      dx: axis === 'x' ? delta : 0,
      dy: axis === 'x' ? 0 : delta,
    })
  }

  return { axis, gap, parts: boxes.length, moves }
}

/** Apply a pack. Returns how many pieces moved. */
export function packSelection(doc: Doc, sel: Selection, gap: number): number {
  const plan = packPlan(doc, sel, gap)
  if (!plan) return 0
  for (const move of plan.moves) translateSelection(doc, move.part, move.dx, move.dy)
  return plan.moves.length
}

/* ------------------------------------------------------------------ *
 * Nesting
 * ------------------------------------------------------------------ */

export interface NestResult {
  columns: number
  rows: number
  /** Copies added, not counting the selection itself. */
  copies: number
  gap: number
  /** Board edge left clear, in millimetres. */
  margin: number
}

/**
 * Plan a fill of the board with copies of the selection.
 *
 * The selection is the tile: its outline box plus the gap is the pitch, which is
 * exactly the spacing the machine needs between two parts. The grid starts at the
 * board's lower-left corner, which is the arrangement that puts the most parts on
 * the stock — any other starting point leaves slack at both ends — so the tile
 * moves to the corner before it is repeated.
 */
export function nestPlan(
  doc: Doc,
  sel: Selection,
  gap: number,
  margin = doc.nestMargin ?? 0,
): NestResult | null {
  if (!Number.isFinite(gap) || gap < 0) return null
  const frame = doc.frame
  const box = outlineBoundsOfSelection(doc, sel)
  if (!frame || !box) return null

  const tileWidth = box.maxX - box.minX
  const tileHeight = box.maxY - box.minY
  if (tileWidth <= 1e-9 || tileHeight <= 1e-9) return null

  // The margin is a strip along every edge of the board, kept clear for clamps
  // and for the bit to leave the cut.
  const inset = Number.isFinite(margin) ? Math.max(0, margin) : 0
  const width = frame.width - inset * 2
  const height = frame.height - inset * 2
  if (width <= 1e-9 || height <= 1e-9) return null

  const tol = 1e-6
  // A tile bigger than the usable board is not a nesting problem, it is a job for
  // a bigger board.
  if (tileWidth > width + tol || tileHeight > height + tol) return null

  const pitchX = tileWidth + gap
  const pitchY = tileHeight + gap
  const columns = Math.floor((width + gap + tol) / pitchX)
  const rows = Math.floor((height + gap + tol) / pitchY)
  if (columns < 1 || rows < 1) return null

  const copies = columns * rows - 1
  if (copies < 1) return null
  return { columns, rows, copies, gap, margin: inset }
}

/** Apply a nesting. Null when nothing fits. */
export function nestOnBoard(doc: Doc, sel: Selection, gap: number): NestResult | null {
  const plan = nestPlan(doc, sel, gap)
  if (!plan) return null

  const frame = doc.frame
  const box = outlineBoundsOfSelection(doc, sel)
  if (!frame || !box) return null

  // Put the tile on the board's corner, inside the margin, so the block of parts
  // starts at the edge of the usable stock rather than wherever the row happened
  // to be dropped.
  translateSelection(doc, sel, frame.x + plan.margin - box.minX, frame.y + plan.margin - box.minY)

  const pitchX = box.maxX - box.minX + gap
  const pitchY = box.maxY - box.minY + gap

  // Every copy is its own geometry: parts are cut apart, so they are not welded
  // to each other or to the original.
  for (let row = 0; row < plan.rows; row++) {
    for (let col = 0; col < plan.columns; col++) {
      if (row === 0 && col === 0) continue
      copySelection(doc, sel, col * pitchX, row * pitchY)
    }
  }

  return plan
}

/** Centre the selection's bounds on the board. False when there is no board. */
export function centreSelectionOnFrame(doc: Doc, sel: Selection): boolean {
  const frame = doc.frame
  const box = outlineBoundsOfSelection(doc, sel)
  if (!frame || !box) return false

  const dx = frame.x + frame.width / 2 - (box.minX + box.maxX) / 2
  const dy = frame.y + frame.height / 2 - (box.minY + box.maxY) / 2
  if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) return false

  translateSelection(doc, sel, dx, dy)
  return true
}

/** Bounds of a set of nodes; falls back to every node in the document. */
export function boundsOfNodes(doc: Doc, ids: Iterable<NodeId>): Box | null {
  let box: Box | null = null
  for (const id of ids) {
    const n = doc.nodes[id]
    if (!n) continue
    if (!box) box = { minX: n.x, minY: n.y, maxX: n.x, maxY: n.y }
    else {
      if (n.x < box.minX) box.minX = n.x
      if (n.y < box.minY) box.minY = n.y
      if (n.x > box.maxX) box.maxX = n.x
      if (n.y > box.maxY) box.maxY = n.y
    }
  }
  return box
}

/** Bounds including arc bulges, for export framing. */
export function docBounds(doc: Doc): Box | null {
  const points = boundsOfNodes(doc, Object.keys(doc.nodes))
  if (!points) return null
  let box = points
  for (const e of Object.values(doc.edges)) {
    const a = doc.nodes[e.a]
    const b = doc.nodes[e.b]
    if (!a || !b) continue
    const eb = edgeBounds(a, b, e.bulge)
    box = {
      minX: Math.min(box.minX, eb.minX),
      minY: Math.min(box.minY, eb.minY),
      maxX: Math.max(box.maxX, eb.maxX),
      maxY: Math.max(box.maxY, eb.maxY),
    }
  }
  return box
}

export function boundsOfSelection(doc: Doc, sel: Selection): Box | null {
  return boundsOfNodes(doc, nodesOfSelection(doc, sel))
}

/**
 * Move the selection so its lower-left bounding corner sits at (x, y).
 *
 * The corner, not the centre: stock is zeroed at a corner, and the board starts
 * at the origin the same way, so "put this at 0, 0" means the part's corner goes
 * on the corner of the material. Returns false when there is nothing to place.
 */
export function placeSelection(doc: Doc, sel: Selection, x: number, y: number): boolean {
  const box = outlineBoundsOfSelection(doc, sel)
  if (!box) return false
  translateSelection(doc, sel, x - box.minX, y - box.minY)
  return true
}

/* ------------------------------------------------------------------ *
 * Board frame
 * ------------------------------------------------------------------ */

/**
 * Set the working board size.
 *
 * A brand new frame on an empty drawing starts with its corner at the origin,
 * the way you would zero a router at the corner of the stock. On a drawing that
 * already has geometry the frame is centred on that geometry, so the mirror
 * axes pass through the middle of what you have drawn. Resizing an existing
 * frame keeps its centre, so the mirror axes stay put while the board grows.
 */
export function setFrame(doc: Doc, width: number, height: number): Frame {
  const w = Math.max(1, width)
  const h = Math.max(1, height)

  let cx: number
  let cy: number

  if (doc.frame) {
    cx = doc.frame.x + doc.frame.width / 2
    cy = doc.frame.y + doc.frame.height / 2
  } else {
    const b = docBounds(doc)
    if (b) {
      cx = (b.minX + b.maxX) / 2
      cy = (b.minY + b.maxY) / 2
    } else {
      cx = w / 2
      cy = h / 2
    }
  }

  doc.frame = { x: cx - w / 2, y: cy - h / 2, width: w, height: h }
  return doc.frame
}

/** Bounds including the board and the reference image, for framing the view. */
export function viewBounds(doc: Doc): Box | null {
  const boxes: Box[] = []
  const geometry = docBounds(doc)
  if (geometry) boxes.push(geometry)
  const f = doc.frame
  if (f) boxes.push({ minX: f.x, minY: f.y, maxX: f.x + f.width, maxY: f.y + f.height })
  const img = doc.image
  if (img) boxes.push(imageBox(img))
  if (boxes.length === 0) return null
  return boxes.reduce((acc, b) => ({
    minX: Math.min(acc.minX, b.minX),
    minY: Math.min(acc.minY, b.minY),
    maxX: Math.max(acc.maxX, b.maxX),
    maxY: Math.max(acc.maxY, b.maxY),
  }))
}

/* ------------------------------------------------------------------ *
 * Background reference image
 * ------------------------------------------------------------------ */

export function imageBox(img: Underlay): Box {
  return { minX: img.x, minY: img.y, maxX: img.x + img.width, maxY: img.y + img.height }
}

/**
 * Insert a reference image sized to fit comfortably on the board (or a 200 mm
 * default area when there is no board yet), centred and keeping its aspect.
 * The size is only a starting point: the width can be set in millimetres so a
 * photo can be scaled to the real size of the thing it shows.
 */
export function placeImage(doc: Doc, dataUrl: string, aspect: number): Underlay {
  const f = doc.frame
  const cx = f ? f.x + f.width / 2 : 0
  const cy = f ? f.y + f.height / 2 : 0
  const maxW = f ? f.width * 0.9 : 200
  const maxH = f ? f.height * 0.9 : 200

  let h = maxH
  let w = h * aspect
  if (w > maxW) {
    w = maxW
    h = w / aspect
  }

  doc.image = {
    dataUrl,
    x: cx - w / 2,
    y: cy - h / 2,
    width: w,
    height: h,
    opacity: 0.55,
    visible: true,
  }
  return doc.image
}

/** Scale the reference to a real-world width, keeping its centre and aspect. */
export function scaleImageToWidth(doc: Doc, width: number): void {
  scaleImage(doc, { width }, true)
}

/**
 * Size the reference, about its own centre.
 *
 * Locked, the two sides move together and the picture keeps its shape — which is
 * what a trace needs, since the traced geometry is the picture's own proportions
 * in millimetres. Unlocked, each side is set alone and the picture stretches; the
 * trace then stretches with it, which is sometimes exactly the point (a photo of
 * a sign taken from an angle).
 */
export function scaleImage(
  doc: Doc,
  size: { width?: number; height?: number },
  keepAspect = true,
): void {
  const img = doc.image
  if (!img) return
  const aspect = img.width / img.height
  const cx = img.x + img.width / 2
  const cy = img.y + img.height / 2

  if (size.width !== undefined && size.width > 0) {
    img.width = size.width
    if (keepAspect) img.height = size.width / aspect
  }
  if (size.height !== undefined && size.height > 0) {
    img.height = size.height
    if (keepAspect) img.width = size.height * aspect
  }

  img.x = cx - img.width / 2
  img.y = cy - img.height / 2
}

export type FlipAxis = 'h' | 'v'

/** Mirror selected geometry in place, about the centre of its own bounds. */
export function flipSelection(doc: Doc, sel: Selection, axis: FlipAxis): void {
  const box = boundsOfSelection(doc, sel)
  if (!box) return
  const cx = (box.minX + box.maxX) / 2
  const cy = (box.minY + box.maxY) / 2
  for (const id of nodesOfSelection(doc, sel)) {
    const n = doc.nodes[id]
    if (axis === 'h') n.x = 2 * cx - n.x
    else n.y = 2 * cy - n.y
  }
  // A mirror reverses arc direction, so the bulge sign has to flip too.
  for (const id of sel.edges) {
    const e = doc.edges[id]
    if (e) e.bulge = -e.bulge
  }
}

/* ------------------------------------------------------------------ *
 * Copy / duplicate / mirror
 * ------------------------------------------------------------------ */

/**
 * Copy the selection offset by (dx, dy). Returns the selection of the copies.
 */
export function copySelection(doc: Doc, sel: Selection, dx: number, dy: number): Selection {
  return buildCopy(doc, sel, (p) => ({ x: p.x + dx, y: p.y + dy }), false, -1)
}

/**
 * Mirror-copy the selection about its own max edge plus a gap.
 *
 * With gap = 0 the copy's seam nodes land exactly on the originals and are
 * welded to them, which is the plaque workflow: build one half, mirror it, and
 * the two halves are already one closed piece.
 *
 * `axis: 'h'` builds the other side (mirror about x), `axis: 'v'` the other edge
 * (mirror about y). `side` picks which bounding edge is the seam: 'max' puts the
 * copy to the right/above, 'min' to the left/below.
 */
export function mirrorCopy(
  doc: Doc,
  sel: Selection,
  axis: FlipAxis,
  gap = 0,
  side: 'max' | 'min' = 'max',
  weldTol = 0.02,
): Selection {
  const box = boundsOfSelection(doc, sel)
  if (!box) return emptySelection()

  const sign = side === 'max' ? 1 : -1
  const axisPos = axis === 'h' ? (side === 'max' ? box.maxX : box.minX) : side === 'max' ? box.maxY : box.minY

  const transform = (p: Vec): Vec => {
    if (axis === 'h') return { x: 2 * axisPos - p.x + gap * sign, y: p.y }
    return { x: p.x, y: 2 * axisPos - p.y + gap * sign }
  }

  return buildCopy(doc, sel, transform, true, gap === 0 ? weldTol : 0)
}

/**
 * Mirror-copy about an explicit axis — used for the board centre lines, so the
 * copy lands on the opposite side at exactly the mirrored distance instead of
 * needing a hand-calculated gap. A positive gap pushes the copy further away
 * from the axis, growing the part beyond the half you built.
 */
export function mirrorCopyAbout(
  doc: Doc,
  sel: Selection,
  axis: FlipAxis,
  axisPos: number,
  gap = 0,
  weldTol = 0.02,
): Selection {
  const bounds = boundsOfSelection(doc, sel)
  if (!bounds) return emptySelection()

  const selCentre = axis === 'h' ? (bounds.minX + bounds.maxX) / 2 : (bounds.minY + bounds.maxY) / 2
  const dir = selCentre < axisPos ? 1 : -1

  const transform = (p: Vec): Vec => {
    if (axis === 'h') return { x: 2 * axisPos - p.x + gap * dir, y: p.y }
    return { x: p.x, y: 2 * axisPos - p.y + gap * dir }
  }

  return buildCopy(doc, sel, transform, true, gap === 0 ? weldTol : 0)
}

function buildCopy(
  doc: Doc,
  sel: Selection,
  transform: (p: Vec) => Vec,
  mirrorBulge: boolean,
  weldTol: number,
): Selection {
  const srcNodes = nodesOfSelection(doc, sel)
  const created = emptySelection()
  const map = new Map<NodeId, NodeId>()

  for (const id of srcNodes) {
    const p = transform(doc.nodes[id])

    // Weld onto an original only. After a mirror about the max edge, that can
    // only ever be a node sitting on the mirror seam, which is exactly what we
    // want: the copied half joins the original half.
    let target: NodeId | null = null
    if (weldTol > 0) {
      for (const orig of srcNodes) {
        if (dist(doc.nodes[orig], p) <= weldTol) {
          target = orig
          break
        }
      }
    }

    const newId = target ?? addNode(doc, p)
    map.set(id, newId)
    created.nodes.add(newId)
  }

  for (const id of sel.edges) {
    const e = doc.edges[id]
    if (!e) continue
    const a = map.get(e.a)
    const b = map.get(e.b)
    if (!a || !b || a === b) continue
    const bulge = mirrorBulge ? -e.bulge : e.bulge
    const copy = addEdge(doc, a, b, bulge)
    // A mirrored or duplicated letter is still a letter.
    if (e.engrave) doc.edges[copy].engrave = true
    created.edges.add(copy)
  }

  return created
}

/* ------------------------------------------------------------------ *
 * Geometry recipes (rect / circle / palette stamps)
 * ------------------------------------------------------------------ */

export interface RecipeEdge {
  a: number
  b: number
  bulge: number
  /** Carried onto the edge: lettering stays engraving through the build. */
  engrave?: true
}

export interface Recipe {
  points: Vec[]
  edges: RecipeEdge[]
}

/** Build a recipe into the document, welding any point that lands on a node. */
export function buildRecipe(
  doc: Doc,
  recipe: Recipe,
  weldTol = 0.01,
): Selection {
  const ids = recipe.points.map((p) => nodeFor(doc, p, weldTol))
  const sel = emptySelection()
  for (const id of ids) sel.nodes.add(id)
  for (const e of recipe.edges) {
    const a = ids[e.a]
    const b = ids[e.b]
    if (!a || !b || a === b) continue
    const id = addEdge(doc, a, b, e.bulge)
    if (e.engrave) doc.edges[id].engrave = true
    sel.edges.add(id)
  }
  return sel
}

export function rectRecipe(x0: number, y0: number, x1: number, y1: number): Recipe {
  const minX = Math.min(x0, x1)
  const maxX = Math.max(x0, x1)
  const minY = Math.min(y0, y1)
  const maxY = Math.max(y0, y1)
  return {
    points: [
      { x: minX, y: minY },
      { x: maxX, y: minY },
      { x: maxX, y: maxY },
      { x: minX, y: maxY },
    ],
    edges: [
      { a: 0, b: 1, bulge: 0 },
      { a: 1, b: 2, bulge: 0 },
      { a: 2, b: 3, bulge: 0 },
      { a: 3, b: 0, bulge: 0 },
    ],
  }
}

/** A circle as two semicircular arcs sharing two nodes — so it stays a graph. */
export function circleRecipe(cx: number, cy: number, r: number): Recipe {
  return {
    points: [
      { x: cx - r, y: cy },
      { x: cx + r, y: cy },
    ],
    edges: [
      { a: 0, b: 1, bulge: 1 },
      { a: 1, b: 0, bulge: 1 },
    ],
  }
}

/** Middle sample of an edge, used for snap targets and labels. */
export function edgeMidpoint(doc: Doc, e: GEdge): Vec {
  const a = doc.nodes[e.a]
  const b = doc.nodes[e.b]
  return edgePointAt(a, b, e.bulge, 0.5)
}

export function nodeList(doc: Doc): GNode[] {
  return Object.values(doc.nodes)
}

export function edgeList(doc: Doc): GEdge[] {
  return Object.values(doc.edges)
}
