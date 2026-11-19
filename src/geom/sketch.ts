/**
 * Reading a rough stroke.
 *
 * A hand-drawn shape is a wobbly sample of an idea: a circle drawn by hand is a
 * circle with a 2 mm tremor, a rectangle has corners that overshoot, a line bends
 * a little. This module decides which idea the stroke was, and returns the clean
 * version of it — the geometry the rest of the tool already understands, so a
 * recognised shape is ordinary nodes and edges that weld, mirror and export.
 *
 * The test is two-way. Measuring only how far the stroke strays from the clean
 * shape would accept an L drawn inside a rectangle (every stroke point is on or
 * near the rectangle). So the clean shape is sampled back against the stroke too:
 * a shape has to be covered by the stroke as well as fit it. That one rule is
 * what separates a circle from a half-drawn circle, and a rectangle from an L.
 */

import { dist, distToEdge, sampleEdge } from './arc'
import { circleRecipe, type Recipe } from './doc'
import { fitPolyline } from './fit'
import type { Vec } from './types'

export type SketchKind = 'circle' | 'rectangle' | 'line' | 'path'

export interface SketchReading {
  kind: SketchKind
  /** The clean geometry, ready for `buildRecipe`. */
  recipe: Recipe
  /** Worst gap between the stroke and the clean shape, in mm. */
  deviation: number
  /** The clean shape's own width and height, in mm — a rectangle's sides. */
  width: number
  height: number
  /** Radius of a circle, length of a line; zero otherwise. */
  measure: number
  /** Whether the clean shape closes on itself. */
  closed: boolean
}

/** Strokes shorter than this are a slip of the hand, not a shape. */
const MIN_LENGTH = 5

/**
 * How far the stroke may stray before it is a different shape.
 *
 * Proportional to the size of what was drawn, because a hand wobbles by an amount
 * that does not come from the drawing: 2 mm of tremor on a 200 mm plaque is a
 * clean edge, and the same 2 mm on a 15 mm letter is a different shape. Clamped
 * so a huge drawing is not read as a circle just for being large.
 */
export function sketchTolerance(points: Vec[]): number {
  const box = boundsOf(points)
  const diagonal = Math.hypot(box.maxX - box.minX, box.maxY - box.minY)
  return Math.min(6, Math.max(1.5, diagonal * 0.03))
}

/* ------------------------------------------------------------------ *
 * Small measurements
 * ------------------------------------------------------------------ */

function boundsOf(points: Vec[]): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const p of points) {
    if (p.x < minX) minX = p.x
    if (p.y < minY) minY = p.y
    if (p.x > maxX) maxX = p.x
    if (p.y > maxY) maxY = p.y
  }
  return { minX, minY, maxX, maxY }
}

function strokeLength(points: Vec[]): number {
  let total = 0
  for (let i = 1; i < points.length; i++) total += dist(points[i - 1], points[i])
  return total
}

/** Distance from a point to the stroke, treating the stroke as its chords. */
function distanceToStroke(p: Vec, stroke: Vec[]): number {
  let best = Infinity
  for (let i = 1; i < stroke.length; i++) {
    const a = stroke[i - 1]
    const b = stroke[i]
    const dx = b.x - a.x
    const dy = b.y - a.y
    const len2 = dx * dx + dy * dy
    let t = len2 < 1e-12 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2
    t = Math.max(0, Math.min(1, t))
    const d = Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t))
    if (d < best) best = d
  }
  return best
}

/** Worst distance from the stroke to the clean shape. */
function strokeToShape(stroke: Vec[], recipe: Recipe): number {
  let worst = 0
  for (const p of stroke) {
    let best = Infinity
    for (const edge of recipe.edges) {
      const a = recipe.points[edge.a]
      const b = recipe.points[edge.b]
      const d = distToEdge(p, a, b, edge.bulge)
      if (d < best) best = d
    }
    if (best > worst) worst = best
  }
  return worst
}

/** Worst distance from the clean shape to the stroke. */
function shapeToStroke(recipe: Recipe, stroke: Vec[]): number {
  let worst = 0
  for (const edge of recipe.edges) {
    const a = recipe.points[edge.a]
    const b = recipe.points[edge.b]
    for (const p of sampleEdge(a, b, edge.bulge, 16)) {
      const d = distanceToStroke(p, stroke)
      if (d > worst) worst = d
    }
  }
  return worst
}

/* ------------------------------------------------------------------ *
 * Fits
 * ------------------------------------------------------------------ */

/**
 * Least-squares circle through a set of points.
 *
 * Solving for the centre directly, rather than through three chosen corners, is
 * what makes a hand-drawn circle read as one circle: every sample has a vote, so
 * a wobble at the start of the stroke does not tilt the whole fit.
 */
function fitCircle(points: Vec[]): { x: number; y: number; radius: number } | null {
  const n = points.length
  if (n < 3) return null

  let mx = 0
  let my = 0
  for (const p of points) {
    mx += p.x
    my += p.y
  }
  mx /= n
  my /= n

  let suu = 0
  let svv = 0
  let suv = 0
  let suuu = 0
  let svvv = 0
  let suvv = 0
  let svuu = 0
  for (const p of points) {
    const u = p.x - mx
    const v = p.y - my
    suu += u * u
    svv += v * v
    suv += u * v
    suuu += u * u * u
    svvv += v * v * v
    suvv += u * v * v
    svuu += v * u * u
  }

  const det = suu * svv - suv * suv
  if (Math.abs(det) < 1e-9) return null

  const b1 = 0.5 * (suuu + suvv)
  const b2 = 0.5 * (svvv + svuu)
  const uc = (b1 * svv - b2 * suv) / det
  const vc = (b2 * suu - b1 * suv) / det
  const radius = Math.sqrt(uc * uc + vc * vc + (suu + svv) / n)
  if (!Number.isFinite(radius) || radius <= 0) return null
  return { x: mx + uc, y: my + vc, radius }
}

interface Frame {
  ux: Vec
  uy: Vec
  minU: number
  maxU: number
  minV: number
  maxV: number
  area: number
}

/**
 * The tightest rectangle round the stroke, at any angle.
 *
 * A plaque side can be drawn at a slant, and a hand-drawn rectangle is never
 * square to the screen; searching every orientation for the smallest box finds
 * the one the stroke was aiming at instead of forcing it upright. One-degree
 * steps are finer than a pen can wobble.
 */
function bestFrame(points: Vec[]): Frame | null {
  if (points.length < 3) return null
  let best: Frame | null = null

  for (let step = 0; step < 90; step++) {
    const angle = (step * Math.PI) / 180
    const ux = { x: Math.cos(angle), y: Math.sin(angle) }
    const uy = { x: -ux.y, y: ux.x }
    let minU = Infinity
    let maxU = -Infinity
    let minV = Infinity
    let maxV = -Infinity
    for (const p of points) {
      const u = p.x * ux.x + p.y * ux.y
      const v = p.x * uy.x + p.y * uy.y
      if (u < minU) minU = u
      if (u > maxU) maxU = u
      if (v < minV) minV = v
      if (v > maxV) maxV = v
    }
    const area = (maxU - minU) * (maxV - minV)
    if (!best || area < best.area) best = { ux, uy, minU, maxU, minV, maxV, area }
  }
  return best
}

function frameRecipe(frame: Frame): Recipe {
  const at = (u: number, v: number): Vec => ({
    x: frame.ux.x * u + frame.uy.x * v,
    y: frame.ux.y * u + frame.uy.y * v,
  })
  return {
    points: [
      at(frame.minU, frame.minV),
      at(frame.maxU, frame.minV),
      at(frame.maxU, frame.maxV),
      at(frame.minU, frame.maxV),
    ],
    edges: [
      { a: 0, b: 1, bulge: 0 },
      { a: 1, b: 2, bulge: 0 },
      { a: 2, b: 3, bulge: 0 },
      { a: 3, b: 0, bulge: 0 },
    ],
  }
}

/* ------------------------------------------------------------------ *
 * Reading
 * ------------------------------------------------------------------ */

function reading(
  kind: SketchKind,
  recipe: Recipe,
  stroke: Vec[],
  width: number,
  height: number,
  measure: number,
  closed: boolean,
): SketchReading {
  return {
    kind,
    recipe,
    deviation: Math.max(strokeToShape(stroke, recipe), shapeToStroke(recipe, stroke)),
    width,
    height,
    measure,
    closed,
  }
}

function circleReading(stroke: Vec[], tol: number): SketchReading | null {
  const fit = fitCircle(stroke)
  if (!fit || fit.radius < 2) return null
  const recipe = circleRecipe(fit.x, fit.y, fit.radius)
  const candidate = reading('circle', recipe, stroke, fit.radius * 2, fit.radius * 2, fit.radius, true)
  return candidate.deviation <= tol ? candidate : null
}

function rectangleReading(stroke: Vec[], tol: number): SketchReading | null {
  const frame = bestFrame(stroke)
  if (!frame) return null
  const width = frame.maxU - frame.minU
  const height = frame.maxV - frame.minV
  if (width < 2 || height < 2) return null
  const recipe = frameRecipe(frame)
  const candidate = reading('rectangle', recipe, stroke, width, height, 0, true)
  return candidate.deviation <= tol ? candidate : null
}

function lineReading(stroke: Vec[], tol: number): SketchReading | null {
  const a = stroke[0]
  const b = stroke[stroke.length - 1]
  const length = dist(a, b)
  if (length < 2) return null
  const recipe: Recipe = {
    points: [{ x: a.x, y: a.y }, { x: b.x, y: b.y }],
    edges: [{ a: 0, b: 1, bulge: 0 }],
  }
  const candidate = reading('line', recipe, stroke, Math.abs(b.x - a.x), Math.abs(b.y - a.y), length, false)
  return candidate.deviation <= tol ? candidate : null
}

/**
 * Read a rough stroke as a clean shape.
 *
 * Returns null when the stroke is too short to mean anything. Otherwise it is
 * always something: a stroke that matches none of the ideal shapes comes back as
 * a smoothed path, which is still tidier than the tremor that went in.
 */
export function readSketch(stroke: Vec[]): SketchReading | null {
  if (stroke.length < 3) return null
  if (strokeLength(stroke) < MIN_LENGTH) return null

  const tol = sketchTolerance(stroke)
  const gap = dist(stroke[0], stroke[stroke.length - 1])
  const box = boundsOf(stroke)
  const size = Math.max(box.maxX - box.minX, box.maxY - box.minY)
  const closed = gap <= Math.max(3, Math.min(tol * 2, size * 0.15))

  if (closed) {
    const circle = circleReading(stroke, tol)
    if (circle) return circle

    const rectangle = rectangleReading(stroke, tol)
    if (rectangle) return rectangle
  } else {
    const line = lineReading(stroke, tol)
    if (line) return line
  }

  const fitted = fitPolyline(stroke, tol, closed)
  if (fitted.points.length < 2) return null
  const recipe: Recipe = { points: fitted.points, edges: fitted.edges }
  const bounds = boundsOf(fitted.points)
  return reading(
    'path',
    recipe,
    stroke,
    bounds.maxX - bounds.minX,
    bounds.maxY - bounds.minY,
    0,
    fitted.closed,
  )
}
