import { sampleEdge } from './arc'
import type { Vec } from './types'

/**
 * Fit a polyline into the fewest lines and arcs that stay within a tolerance.
 *
 * The tracer's fitter is built for raster contours: it simplifies a dense pixel
 * walk and tolerates a lot of segments. Lettering needs the opposite — a clean,
 * sparsely sampled curve that should come out as two arcs for a circle rather
 * than seventeen — so this walks the points and takes the longest run that fits
 * a line or a circular arc, which is also what makes an imported or hand-drawn
 * stroke come back as honest geometry.
 */

export interface FittedEdge {
  a: number
  b: number
  bulge: number
}

export interface FittedPath {
  points: Vec[]
  edges: FittedEdge[]
  closed: boolean
}

interface Circle {
  x: number
  y: number
  radius: number
}

const dist = (a: Vec, b: Vec): number => Math.hypot(b.x - a.x, b.y - a.y)

/** Circle through three points, or null when they are (nearly) in a line. */
function circumcircle(a: Vec, b: Vec, c: Vec): Circle | null {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y))
  if (Math.abs(d) < 1e-9) return null
  const aa = a.x * a.x + a.y * a.y
  const bb = b.x * b.x + b.y * b.y
  const cc = c.x * c.x + c.y * c.y
  const x = (aa * (b.y - c.y) + bb * (c.y - a.y) + cc * (a.y - b.y)) / d
  const y = (aa * (c.x - b.x) + bb * (a.x - c.x) + cc * (b.x - a.x)) / d
  const radius = Math.hypot(a.x - x, a.y - y)
  return Number.isFinite(radius) ? { x, y, radius } : null
}

function lineDeviation(points: Vec[], from: number, to: number): number {
  const a = points[from]
  const b = points[to]
  const dx = b.x - a.x
  const dy = b.y - a.y
  const length = Math.hypot(dx, dy) || 1
  let worst = 0
  for (let i = from + 1; i < to; i++) {
    const p = points[i]
    const d = Math.abs(dx * (p.y - a.y) - dy * (p.x - a.x)) / length
    if (d > worst) worst = d
  }
  return worst
}

/**
 * How far the run strays from the circle.
 *
 * Measured between the samples as well as on them: three points always sit
 * exactly on their own circle, so on vertices alone a right-angled corner would
 * pass as an arc. Along the chords, that corner shows up as a wide gap.
 */
function arcDeviation(points: Vec[], from: number, to: number, circle: Circle): number {
  const away = (p: Vec): number => Math.abs(Math.hypot(p.x - circle.x, p.y - circle.y) - circle.radius)
  let worst = 0
  for (let i = from; i <= to; i++) {
    const d = away(points[i])
    if (d > worst) worst = d
  }
  for (let i = from; i < to; i++) {
    const a = points[i]
    const b = points[i + 1]
    for (const t of [0.25, 0.5, 0.75]) {
      const d = away({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
      if (d > worst) worst = d
    }
  }
  return worst
}

/** Signed sweep of the run about the circle, chosen by the way it travels. */
function sweepOf(points: Vec[], from: number, to: number, circle: Circle): number {
  const angle = (p: Vec): number => Math.atan2(p.y - circle.y, p.x - circle.x)
  const start = angle(points[from])
  const end = angle(points[to])

  // Which way round: the run's own turns decide, not the shorter way.
  let turn = 0
  for (let i = from; i < to; i++) {
    const a = points[i]
    const b = points[i + 1]
    const h0 = Math.atan2(a.y - circle.y, a.x - circle.x)
    const h1 = Math.atan2(b.y - circle.y, b.x - circle.x)
    let step = h1 - h0
    while (step > Math.PI) step -= Math.PI * 2
    while (step < -Math.PI) step += Math.PI * 2
    turn += step
  }

  let sweep = end - start
  if (turn >= 0) {
    while (sweep < 0) sweep += Math.PI * 2
  } else {
    while (sweep > 0) sweep -= Math.PI * 2
  }
  return sweep
}

/** Best run starting at `from`: the longest line or arc that stays in tolerance. */
function bestRun(
  points: Vec[],
  from: number,
  tolerance: number,
): { to: number; bulge: number } {
  const last = points.length - 1
  let best = { to: from + 1, bulge: 0 }

  for (let to = from + 2; to <= last; to++) {
    const line = lineDeviation(points, from, to) <= tolerance ? { to, bulge: 0 } : null

    let arc: { to: number; bulge: number } | null = null
    // A circle through the ends and the middle, then checked against the whole run,
    // including the straight chords between its samples.
    const middle = Math.floor((from + to) / 2)
    const circle = circumcircle(points[from], points[middle], points[to])
    if (circle && circle.radius > tolerance * 2) {
      const sweep = sweepOf(points, from, to, circle)
      if (Math.abs(sweep) <= Math.PI + 1e-9 && arcDeviation(points, from, to, circle) <= tolerance) {
        arc = { to, bulge: Math.tan(sweep / 4) }
      }
    }

    if (arc && (!line || arc.to > line.to)) best = arc
    else if (line) best = line
    else break
  }

  return best
}

/**
 * Join the last edge to the first where they meet smoothly.
 *
 * Walking a closed curve greedily leaves a short straight chord where the walk
 * ran out of points, which on a round letter is a visible flat. If one arc covers
 * both edges and the seam point within tolerance, take it.
 */
function mergeSeam(nodes: Vec[], edges: FittedEdge[], tolerance: number): void {
  if (nodes.length < 3 || edges.length < 2) return
  const first = edges[0]
  const last = edges[edges.length - 1]
  if (last.b !== 0 || last.a === 0 || first.b === 0) return

  const a = nodes[last.a]
  const seam = nodes[0]
  const b = nodes[first.b]
  const circle = circumcircle(a, seam, b)
  if (!circle) return

  const samples = [
    ...sampleEdge(a, seam, last.bulge, 12),
    ...sampleEdge(seam, b, first.bulge, 12),
  ]
  if (arcDeviation(samples, 0, samples.length - 1, circle) > tolerance) return

  const sweep = sweepOf(samples, 0, samples.length - 1, circle)
  if (Math.abs(sweep) > Math.PI + 1e-9) return

  // The seam node goes, the middle edges stay, and one arc replaces the two.
  const tail = edges[edges.length - 1]
  const middle = edges.slice(1, -1)
  nodes.shift()
  const down = (index: number): number => index - 1

  edges.length = 0
  edges.push({ a: down(tail.a), b: down(first.b), bulge: Math.tan(sweep / 4) })
  for (const edge of middle) edges.push({ a: down(edge.a), b: down(edge.b), bulge: edge.bulge })
}

function dedupe(points: Vec[]): Vec[] {
  const out: Vec[] = []
  for (const point of points) {
    const last = out[out.length - 1]
    if (last && dist(last, point) < 1e-9) continue
    out.push({ x: point.x, y: point.y })
  }
  return out
}

export function fitPolyline(points: Vec[], tolerance: number, closed = false): FittedPath {
  const unique = dedupe(points)
  if (unique.length < 2) return { points: unique, edges: [], closed: false }

  const ring = closed && dist(unique[0], unique[unique.length - 1]) < 1e-6
  const walk = [...unique]
  if (closed && !ring) walk.push({ ...unique[0] })
  if (!closed && walk.length < 2) return { points: walk, edges: [], closed: false }

  const nodes: Vec[] = [{ ...walk[0] }]
  const edges: FittedEdge[] = []

  let at = 0
  while (at < walk.length - 1) {
    const run = bestRun(walk, at, tolerance)
    const end = Math.max(at + 1, run.to)
    const target = walk[end]
    const lastIndex = nodes.length - 1

    if (dist(nodes[lastIndex], target) < 1e-9) {
      // Nothing to add: the run ended on the node it started from.
    } else if (closed && lastIndex > 0 && dist(target, nodes[0]) < 1e-9) {
      // The last run reaches the first node, so it is the closing edge.
      edges.push({ a: lastIndex, b: 0, bulge: run.bulge })
    } else {
      nodes.push({ ...target })
      edges.push({ a: nodes.length - 2, b: nodes.length - 1, bulge: run.bulge })
    }
    at = end
  }

  if (closed) mergeSeam(nodes, edges, tolerance)

  return { points: nodes, edges, closed: closed && edges.length > 1 }
}
