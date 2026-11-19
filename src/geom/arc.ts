import type { Box, Vec } from './types'

const EPS = 1e-9

export const TAU = Math.PI * 2

/** Wrap an angle into [0, 2π). */
export function mod2pi(a: number): number {
  const r = a % TAU
  return r < 0 ? r + TAU : r
}

export function dist(a: Vec, b: Vec): number {
  return Math.hypot(b.x - a.x, b.y - a.y)
}

/** Bulge from an included sweep angle (radians). */
export function bulgeFromSweep(sweep: number): number {
  return Math.tan(sweep / 4)
}

/** Included sweep (signed, radians) from a bulge. */
export function sweepFromBulge(bulge: number): number {
  return 4 * Math.atan(bulge)
}

export interface ArcInfo {
  center: Vec
  radius: number
  /** Angle of the start point as seen from the centre. */
  startAngle: number
  /** Signed included angle; positive = CCW. */
  sweep: number
}

/**
 * Centre, radius and angular extent of an arc edge.
 * Returns null for straight (or degenerate) edges.
 */
export function arcInfo(a: Vec, b: Vec, bulge: number): ArcInfo | null {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const chord = Math.hypot(dx, dy)
  if (chord < EPS || Math.abs(bulge) < 1e-9) return null

  const sweep = sweepFromBulge(bulge)
  const radius = (chord * (1 + bulge * bulge)) / (4 * Math.abs(bulge))

  // Unit normal, 90° to the left of a→b.
  const nx = -dy / chord
  const ny = dx / chord
  // Signed distance from the chord midpoint to the centre.
  const offset = ((chord / 2) * (1 - bulge * bulge)) / (2 * bulge)

  const center = {
    x: a.x + dx / 2 + nx * offset,
    y: a.y + dy / 2 + ny * offset,
  }
  const startAngle = Math.atan2(a.y - center.y, a.x - center.x)
  return { center, radius, startAngle, sweep }
}

/** Point on an edge at parameter t in [0,1]. */
export function edgePointAt(a: Vec, b: Vec, bulge: number, t: number): Vec {
  const info = arcInfo(a, b, bulge)
  if (!info) {
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
  }
  const ang = info.startAngle + info.sweep * t
  return {
    x: info.center.x + Math.cos(ang) * info.radius,
    y: info.center.y + Math.sin(ang) * info.radius,
  }
}

/**
 * Bulge of the arc starting at `a`, passing through `through`, ending at `b`.
 * Returns null when the three points are collinear (treat as a straight line).
 */
export function bulgeFrom3Points(a: Vec, through: Vec, b: Vec): number | null {
  if (dist(a, b) < EPS) return null

  const d2 =
    2 * (a.x * (through.y - b.y) + through.x * (b.y - a.y) + b.x * (a.y - through.y))
  if (Math.abs(d2) < 1e-7) return null

  const ax2 = a.x * a.x + a.y * a.y
  const tx2 = through.x * through.x + through.y * through.y
  const bx2 = b.x * b.x + b.y * b.y

  const cx = (ax2 * (through.y - b.y) + tx2 * (b.y - a.y) + bx2 * (a.y - through.y)) / d2
  const cy = (ax2 * (b.x - through.x) + tx2 * (a.x - b.x) + bx2 * (through.x - a.x)) / d2

  const a0 = Math.atan2(a.y - cy, a.x - cx)
  const at = Math.atan2(through.y - cy, through.x - cx)
  const a1 = Math.atan2(b.y - cy, b.x - cx)

  const ccwTotal = mod2pi(a1 - a0)
  const ccwToThrough = mod2pi(at - a0)

  // If the via point is reached before the end going CCW, the arc is CCW.
  let sweep = ccwToThrough <= ccwTotal ? ccwTotal : ccwTotal - TAU
  if (Math.abs(sweep) < 1e-9) return null
  if (Math.abs(sweep) > TAU - 1e-6) return null // would be a full circle
  return bulgeFromSweep(sweep)
}

/** Is `angle` inside an arc starting at `start` with the given signed sweep? */
export function angleInSweep(angle: number, start: number, sweep: number): boolean {
  if (sweep >= 0) return mod2pi(angle - start) <= sweep + 1e-9
  return mod2pi(start - angle) <= -sweep + 1e-9
}

/** Shortest distance from a point to an edge, in millimetres. */
export function distToEdge(p: Vec, a: Vec, b: Vec, bulge: number): number {
  const info = arcInfo(a, b, bulge)
  if (!info) {
    const dx = b.x - a.x
    const dy = b.y - a.y
    const len2 = dx * dx + dy * dy
    if (len2 < EPS) return dist(p, a)
    let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2
    t = Math.max(0, Math.min(1, t))
    return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t))
  }
  const ang = Math.atan2(p.y - info.center.y, p.x - info.center.x)
  if (angleInSweep(ang, info.startAngle, info.sweep)) {
    return Math.abs(Math.hypot(p.x - info.center.x, p.y - info.center.y) - info.radius)
  }
  return Math.min(dist(p, a), dist(p, b))
}

/** Axis-aligned bounds of an edge, sampling the arc when needed. */
export function edgeBounds(a: Vec, b: Vec, bulge: number): Box {
  const pts = sampleEdge(a, b, bulge, 24)
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const p of pts) {
    if (p.x < minX) minX = p.x
    if (p.y < minY) minY = p.y
    if (p.x > maxX) maxX = p.x
    if (p.y > maxY) maxY = p.y
  }
  return { minX, minY, maxX, maxY }
}

/** Evenly spaced points along an edge, inclusive of both ends. */
export function sampleEdge(a: Vec, b: Vec, bulge: number, segments: number): Vec[] {
  const out: Vec[] = []
  for (let i = 0; i <= segments; i++) out.push(edgePointAt(a, b, bulge, i / segments))
  return out
}
