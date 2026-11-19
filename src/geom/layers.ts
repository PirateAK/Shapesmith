/**
 * Cut layers: which operation each contour belongs to, and how deep it goes.
 *
 * A DXF is one file but usually three jobs: the outline that frees the part, the
 * holes inside it, and the engraving that never goes through. CAM software works
 * by layer, so the file says which is which and every contour arrives with the
 * operation it needs. The nesting rule is the same one the compensation uses:
 * a closed contour inside an even number of others is a part outline, inside an
 * odd number it is a hole, and anything that does not close cannot be a profile
 * at all — it is engraved as drawn.
 *
 * Layers are ordered engrave → inside → outside, because that is the order that
 * leaves the part attached to the stock for as long as possible: engrave the
 * detail, cut the holes, and free the outline last.
 */

import { sampleEdge } from './arc'
import { contoursOf, pointInPolygon, type Contour } from './offset'
import { DEFAULT_CUT_LAYERS, type CutBits, type CutLayers, type Doc, type Vec } from './types'

export { DEFAULT_CUT_LAYERS }
export type { CutLayers }

export type CutOperation = 'outside' | 'inside' | 'engrave'

/** The order the file is written in, and the order the machine should cut in. */
export const OPERATION_ORDER: CutOperation[] = ['engrave', 'inside', 'outside']

/** Read layer depths out of a project file, ignoring anything nonsensical. */
export function readCutLayers(raw: unknown): CutLayers {
  const layers = { ...DEFAULT_CUT_LAYERS }
  if (!raw || typeof raw !== 'object') return layers
  for (const operation of OPERATION_ORDER) {
    const value = Number((raw as Record<string, unknown>)[operation])
    if (Number.isFinite(value) && value >= 0) layers[operation] = value
  }
  return layers
}

/**
 * What a pass will actually reach, given the stock.
 *
 * A depth deeper than the board is a cut into the spoilboard: the machine keeps
 * going down after the part is free. The drawing keeps the commanded number — it
 * is what the file says — but the picture and the warning use this.
 */
export function effectiveCutDepth(commanded: number, stock: number): number {
  const depth = Math.max(0, Number.isFinite(commanded) ? commanded : 0)
  return stock > 0 ? Math.min(depth, stock) : depth
}

export interface StockCheck {
  /** Passes commanded deeper than the board would allow. */
  tooDeep: CutOperation[]
  /** How far the outline stops short of the bottom, 0 when it goes through. */
  shortBy: number
}

/** Compare the cut layers with the stock: what goes too deep, what stays held. */
export function checkAgainstStock(layers: CutLayers, stock: number): StockCheck {
  if (!(stock > 0)) return { tooDeep: [], shortBy: 0 }

  const tooDeep = OPERATION_ORDER.filter(
    (operation) => (layers[operation] ?? 0) > stock + 1e-9,
  )
  const shortBy = layers.outside > 0 ? Math.max(0, stock - layers.outside) : 0
  return { tooDeep, shortBy }
}

/** Read the bit assigned to each operation, keeping only usable names. */
export function readCutBits(raw: unknown): CutBits {
  const bits: CutBits = {}
  if (!raw || typeof raw !== 'object') return bits
  for (const operation of OPERATION_ORDER) {
    const value = (raw as Record<string, unknown>)[operation]
    if (typeof value === 'string' && value !== '') bits[operation] = value
  }
  return bits
}

export interface LayeredContour {
  contour: Contour
  operation: CutOperation
  /** Depth this contour is cut to, in millimetres. */
  depth: number
}

/* ------------------------------------------------------------------ *
 * Geometry of a ring
 * ------------------------------------------------------------------ */

/** A closed contour as a polygon, for containment tests. */
function ringPolygon(doc: Doc, contour: Contour): Vec[] {
  const points: Vec[] = []
  const count = contour.edges.length

  for (let i = 0; i < count; i++) {
    const edge = doc.edges[contour.edges[i]]
    const from = doc.nodes[contour.nodes[i]]
    const to = doc.nodes[contour.nodes[(i + 1) % count]]
    if (!edge || !from || !to) continue
    // Follow the walk: an edge traversed backwards has the opposite bulge.
    const bulge = edge.a === from.id ? edge.bulge : -edge.bulge
    const run = sampleEdge(from, to, bulge, 16)
    points.push(...(points.length === 0 ? run : run.slice(1)))
  }

  return points
}

/**
 * A point inside a ring, and as close to its outline as is safe.
 *
 * Deliberately *not* the centroid: a circle drawn inside a square shares its
 * centre with it, so a centroid probe would be inside the hole and count the
 * square as being inside its own hole. Just below the highest point of the ring
 * the interior is by definition just the ring's own material, which is the only
 * thing the parity test should see.
 *
 * The centroid is the fallback for a ring whose top is too thin to hold a probe,
 * and the walk towards it the fallback after that.
 */
function interiorPoint(poly: Vec[]): Vec {
  let cx = 0
  let cy = 0
  for (const p of poly) {
    cx += p.x
    cy += p.y
  }
  const centroid = { x: cx / poly.length, y: cy / poly.length }

  let top = poly[0]
  for (const p of poly) if (p.y > top.y) top = p

  // Just inside the top, along the line towards the centre: a nudge straight
  // down can land exactly on a vertical edge when the highest point is a corner,
  // and a point on the boundary is not reliably in or out.
  const dx = centroid.x - top.x
  const dy = centroid.y - top.y
  const length = Math.hypot(dx, dy) || 1
  const below = { x: top.x + (dx / length) * 0.05, y: top.y + (dy / length) * 0.05 }
  if (pointInPolygon(below, poly)) return below

  if (pointInPolygon(centroid, poly)) return centroid

  for (let f = 0.1; f < 1; f += 0.1) {
    const p = { x: top.x + (centroid.x - top.x) * f, y: top.y + (centroid.y - top.y) * f }
    if (pointInPolygon(p, poly)) return p
  }
  return below
}

/* ------------------------------------------------------------------ *
 * Classification
 * ------------------------------------------------------------------ */

/**
 * Every contour of the drawing with the operation it belongs to.
 *
 * Returns them in cut order. An empty contour, or an edge that a contour walk
 * could not place (a branch is not something a cutter can follow), is engraved:
 * it is never a profile, so it least wants to be mistaken for one.
 */
export function layeredContours(doc: Doc, layers: CutLayers = DEFAULT_CUT_LAYERS): LayeredContour[] {
  const contours = contoursOf(doc)
  // A letter is engraving whether or not its stroke closes, and an O must not
  // count as material for the nesting test either — it would turn the plaque
  // around it into a hole.
  const isEngraved = (contour: Contour): boolean =>
    contour.edges.some((id) => doc.edges[id]?.engrave === true)
  const rings = contours.filter(
    (contour) => contour.closed && contour.edges.length > 0 && !isEngraved(contour),
  )
  const polygons = rings.map((contour) => ringPolygon(doc, contour))
  const probes = polygons.map((poly) => interiorPoint(poly))

  const out: LayeredContour[] = []
  for (const contour of contours) {
    if (contour.edges.length === 0) continue

    if (!contour.closed || isEngraved(contour)) {
      out.push({ contour, operation: 'engrave', depth: layers.engrave })
      continue
    }

    const index = rings.indexOf(contour)
    const probe = probes[index]
    let depth = 0
    for (let i = 0; i < polygons.length; i++) {
      if (i !== index && pointInPolygon(probe, polygons[i])) depth++
    }
    const operation: CutOperation = depth % 2 === 0 ? 'outside' : 'inside'
    out.push({ contour, operation, depth: layers[operation] })
  }

  const rank = (operation: CutOperation): number => OPERATION_ORDER.indexOf(operation)
  return out.sort((a, b) => rank(a.operation) - rank(b.operation))
}

/**
 * A contour as one polyline in millimetres, with its arcs sampled.
 *
 * The walk is the authority on direction: an edge traversed backwards runs with
 * the opposite bulge, which is what keeps a mirrored piece's arcs facing the way
 * they are drawn. A closed ring comes back closed (its last point is its first).
 */
export function contourPolyline(doc: Doc, contour: Contour, arcSegments = 14): Vec[] {
  const points: Vec[] = []
  const count = contour.edges.length

  for (let i = 0; i < count; i++) {
    const edge = doc.edges[contour.edges[i]]
    const fromId = contour.nodes[i]
    // A closed ring wraps to its first node; an open chain carries its end.
    const toId = contour.nodes[i + 1] ?? contour.nodes[0]
    const from = doc.nodes[fromId]
    const to = doc.nodes[toId]
    if (!edge || !from || !to) continue

    const bulge = edge.a === fromId ? edge.bulge : -edge.bulge
    const run = bulge === 0 ? [from, to] : sampleEdge(from, to, bulge, arcSegments)
    points.push(...(points.length === 0 ? run : run.slice(1)))
  }

  return points
}

/** How many contours each operation has, for the panel. */
export function layerCounts(
  layers: LayeredContour[],
): Record<CutOperation, number> {
  const counts: Record<CutOperation, number> = { outside: 0, inside: 0, engrave: 0 }
  for (const entry of layers) counts[entry.operation]++
  return counts
}
