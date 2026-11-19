import { describe, expect, it } from 'vitest'
import { readSketch, sketchTolerance } from './sketch'
import type { Recipe } from './doc'
import type { Vec } from './types'

/* ------------------------------------------------------------------ *
 * Hand-drawn test strokes
 * ------------------------------------------------------------------ */

/** Deterministic pseudo-random numbers, so a wobble is repeatable. */
function random(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 4294967296
  }
}

/** Random offset in [-0.5, 0.5] mm. */
function tremor(seed: number): (amount: number) => Vec {
  const next = random(seed)
  return (amount: number) => ({ x: (next() - 0.5) * amount, y: (next() - 0.5) * amount })
}

function roughCircle(cx: number, cy: number, r: number, noise = 1, seed = 7, steps = 140): Vec[] {
  const shake = tremor(seed)
  const points: Vec[] = []
  for (let i = 0; i <= steps; i++) {
    // A hand does not close the loop exactly: stop a little short, with the last
    // point a few millimetres off the first.
    const angle = (i / steps) * Math.PI * 2 * 0.985
    const radius = r + (shake(noise).x)
    points.push({ x: cx + Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius })
  }
  return points
}

function roughRectangle(
  width: number,
  height: number,
  noise = 1,
  seed = 11,
  angleDeg = 0,
): Vec[] {
  const shake = tremor(seed)
  const a = (angleDeg * Math.PI) / 180
  const cos = Math.cos(a)
  const sin = Math.sin(a)
  const corners: Vec[] = [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height },
  ]
  const points: Vec[] = []
  for (let i = 0; i < 4; i++) {
    const from = corners[i]
    const to = corners[(i + 1) % 4]
    for (let step = 0; step < 24; step++) {
      const t = step / 24
      const j = shake(noise)
      const x = from.x + (to.x - from.x) * t + j.x
      const y = from.y + (to.y - from.y) * t + j.y
      points.push({ x: x * cos - y * sin, y: x * sin + y * cos })
    }
  }
  points.push({ ...points[0] })
  return points
}

function roughLine(a: Vec, b: Vec, noise = 0.8, seed = 5, steps = 40): Vec[] {
  const shake = tremor(seed)
  const points: Vec[] = []
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const j = shake(noise)
    points.push({
      x: a.x + (b.x - a.x) * t + j.x,
      y: a.y + (b.y - a.y) * t + j.y,
    })
  }
  return points
}

/** Corner angles of a recipe as the cosine between neighbouring edges. */
function cornerCosines(recipe: Recipe): number[] {
  const out: number[] = []
  const n = recipe.points.length
  for (let i = 0; i < n; i++) {
    const prev = recipe.points[(i + n - 1) % n]
    const here = recipe.points[i]
    const next = recipe.points[(i + 1) % n]
    const ax = here.x - prev.x
    const ay = here.y - prev.y
    const bx = next.x - here.x
    const by = next.y - here.y
    out.push((ax * bx + ay * by) / (Math.hypot(ax, ay) * Math.hypot(bx, by)))
  }
  return out
}

/* ------------------------------------------------------------------ *
 * Reading
 * ------------------------------------------------------------------ */

describe('sketch reading', () => {
  it('reads a wobbly circle as one circle', () => {
    const stroke = roughCircle(100, 50, 40, 1.2)
    const read = readSketch(stroke)
    expect(read?.kind).toBe('circle')
    expect(read?.closed).toBe(true)
    // Radius within a millimetre and a half of what was drawn.
    expect(Math.abs((read?.measure ?? 0) - 40)).toBeLessThan(1.5)
    expect(read?.deviation).toBeLessThanOrEqual(sketchTolerance(stroke))
    // A circle is two arcs sharing two nodes, so it stays a graph.
    expect(read?.recipe.points).toHaveLength(2)
    expect(read?.recipe.edges).toHaveLength(2)
  })

  it('reads a small circle too, where the tolerance is tighter', () => {
    const stroke = roughCircle(0, 0, 7, 0.4, 3, 70)
    const read = readSketch(stroke)
    expect(read?.kind).toBe('circle')
    expect(Math.abs((read?.measure ?? 0) - 7)).toBeLessThan(0.6)
  })

  it('reads a rectangle at its own size', () => {
    const stroke = roughRectangle(120, 60, 1.5)
    const read = readSketch(stroke)
    expect(read?.kind).toBe('rectangle')
    expect(read?.closed).toBe(true)
    const sides = [read?.width ?? 0, read?.height ?? 0].sort((a, b) => a - b)
    expect(Math.abs(sides[0] - 60)).toBeLessThan(2.5)
    expect(Math.abs(sides[1] - 120)).toBeLessThan(2.5)
  })

  it('returns square corners, whatever the stroke did', () => {
    const stroke = roughRectangle(80, 40, 2, 13, 20)
    const read = readSketch(stroke)
    expect(read?.kind).toBe('rectangle')
    for (const cosine of cornerCosines(read!.recipe)) {
      expect(Math.abs(cosine)).toBeLessThan(1e-6)
    }
  })

  it('reads a slanted rectangle as a rectangle, not a diamond', () => {
    const stroke = roughRectangle(90, 50, 1.2, 21, 33)
    const read = readSketch(stroke)
    expect(read?.kind).toBe('rectangle')
    const sides = [read?.width ?? 0, read?.height ?? 0].sort((a, b) => a - b)
    expect(Math.abs(sides[0] - 50)).toBeLessThan(2.5)
    expect(Math.abs(sides[1] - 90)).toBeLessThan(2.5)
    // It kept the slant rather than snapping upright: the first side runs in both
    // x and y, which an axis-aligned box never does.
    const [p0, p1] = read!.recipe.points
    expect(Math.abs(p1.x - p0.x)).toBeGreaterThan(5)
    expect(Math.abs(p1.y - p0.y)).toBeGreaterThan(5)
  })

  it('reads a wobbly line as a straight line, end to end', () => {
    const stroke = roughLine({ x: 0, y: 0 }, { x: 80, y: 0 })
    const read = readSketch(stroke)
    expect(read?.kind).toBe('line')
    expect(read?.measure).toBeGreaterThan(78)
    expect(read?.measure).toBeLessThan(82)
    expect(read?.recipe.edges).toHaveLength(1)
  })

  it('reads a diagonal rough line', () => {
    const stroke = roughLine({ x: -30, y: -20 }, { x: 25, y: 30 }, 1)
    const read = readSketch(stroke)
    expect(read?.kind).toBe('line')
    expect(read?.measure).toBeGreaterThan(70)
  })

  it('keeps a half-drawn circle as a path, not a circle', () => {
    // 200 of 360 degrees: a circle would leave 160 degrees uncovered.
    const full = roughCircle(0, 0, 50, 0.8, 9, 120)
    const arc = full.slice(0, Math.floor(full.length * 0.55))
    const read = readSketch(arc)
    expect(read?.kind).not.toBe('circle')
  })

  it('keeps an L as a path, not a line', () => {
    const stroke = [
      ...roughLine({ x: 0, y: 0 }, { x: 50, y: 0 }, 0.4, 5),
      ...roughLine({ x: 50, y: 0 }, { x: 50, y: 40 }, 0.4, 6),
    ]
    const read = readSketch(stroke)
    expect(read?.kind).toBe('path')
    expect(read?.recipe.edges.length).toBeGreaterThan(1)
  })

  it('keeps an open square as a path, not a rectangle', () => {
    const stroke = roughRectangle(60, 60, 1, 17).slice(0, 70)
    const read = readSketch(stroke)
    expect(read?.kind).not.toBe('rectangle')
  })

  it('keeps a squashed blob as a path', () => {
    const stroke: Vec[] = []
    for (let i = 0; i <= 120; i++) {
      const angle = (i / 120) * Math.PI * 2
      stroke.push({ x: Math.cos(angle) * 60, y: Math.sin(angle) * 18 })
    }
    const read = readSketch(stroke)
    expect(read?.kind).toBe('path')
    // Closed, because the ends meet.
    expect(read?.closed).toBe(true)
  })

  it('smooths a freeform stroke into arcs and lines, within tolerance', () => {
    const stroke = roughCircle(0, 0, 25, 2, 31)
    // Push the ends apart so it cannot be closed: a C.
    const open = stroke.slice(0, 90)
    const read = readSketch(open)
    expect(read?.kind).toBe('path')
    expect(read!.deviation).toBeLessThanOrEqual(sketchTolerance(open))
    // Fewer edges than the stroke had samples: it was simplified.
    expect(read!.recipe.edges.length).toBeLessThan(open.length)
  })

  it('refuses a stroke too short to be a shape', () => {
    expect(readSketch([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }])).toBeNull()
    expect(readSketch([])).toBeNull()
  })

  it('scales its tolerance with the drawing', () => {
    const small = roughCircle(0, 0, 8, 0, 1, 40)
    const large = roughCircle(0, 0, 400, 0, 1, 40)
    expect(sketchTolerance(large)).toBeGreaterThan(sketchTolerance(small))
    expect(sketchTolerance(large)).toBeLessThanOrEqual(6)
    expect(sketchTolerance(small)).toBeGreaterThanOrEqual(1.5)
  })
})
