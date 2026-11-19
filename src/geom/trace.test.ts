import { describe, expect, it } from 'vitest'
import { arcInfo } from './arc'
import {
  buildMask,
  fitPath,
  otsu,
  simplifyOpen,
  thin,
  traceOutlines,
  traceSkeleton,
  trimEndStubs,
} from './trace'
import type { Vec } from './types'

const near = (a: number, b: number, tol = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(tol)

const makeMask = (w: number, h: number, inside: (x: number, y: number) => boolean): Uint8Array => {
  const mask = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) if (inside(x, y)) mask[y * w + x] = 1
  }
  return mask
}

const countOn = (arr: Uint8Array): number => arr.reduce((sum, v) => sum + v, 0)

describe('thresholding', () => {
  it('splits a two-tone image with Otsu', () => {
    const lum = new Uint8Array(200).fill(240)
    for (let i = 0; i < 20; i++) lum[i] = 20
    const t = otsu(lum)
    expect(t).toBeGreaterThan(19)
    expect(t).toBeLessThan(240)
  })

  it('treats the border class as background, either way round', () => {
    const w = 10
    const h = 10

    const darkOnLight = new Uint8Array(w * h).fill(240)
    for (let y = 4; y < 7; y++) for (let x = 4; x < 7; x++) darkOnLight[y * w + x] = 20
    expect(countOn(buildMask(darkOnLight, w, h, otsu(darkOnLight), false))).toBe(9)

    // Light object on a dark table: still finds the object.
    const lightOnDark = new Uint8Array(w * h).fill(20)
    for (let y = 4; y < 7; y++) for (let x = 4; x < 7; x++) lightOnDark[y * w + x] = 240
    expect(countOn(buildMask(lightOnDark, w, h, otsu(lightOnDark), false))).toBe(9)

    // Invert flips the reading to the background.
    expect(countOn(buildMask(lightOnDark, w, h, otsu(lightOnDark), true))).toBe(100 - 9)
  })
})

describe('outline tracing', () => {
  it('traces a filled square to four corners and four lines', () => {
    const mask = makeMask(20, 20, (x, y) => x >= 5 && x <= 10 && y >= 5 && y <= 10)
    const loops = traceOutlines(mask, 20, 20)
    expect(loops).toHaveLength(1)

    const recipe = fitPath({ points: loops[0], closed: true }, 0.4, true)
    expect(recipe.points).toHaveLength(4)
    expect(recipe.edges).toHaveLength(4)
    for (const edge of recipe.edges) expect(edge.bulge).toBe(0)

    const xs = recipe.points.map((p) => p.x)
    near(Math.min(...xs), 4.5, 1e-6)
    near(Math.max(...xs), 10.5, 1e-6)
  })

  it('traces a hole as its own loop', () => {
    const mask = makeMask(
      20,
      20,
      (x, y) => x >= 3 && x <= 16 && y >= 3 && y <= 16 && !(x >= 8 && x <= 11 && y >= 8 && y <= 11),
    )
    expect(traceOutlines(mask, 20, 20)).toHaveLength(2)
  })

  it('drops contours below the minimum area', () => {
    const mask = makeMask(
      24,
      24,
      (x, y) =>
        (x >= 4 && x <= 9 && y >= 4 && y <= 9) || (x >= 18 && x === 18 && y >= 18 && y === 18),
    )
    expect(traceOutlines(mask, 24, 24).length).toBe(2)
    expect(traceOutlines(mask, 24, 24, 20).length).toBe(1)
  })

  it('fits a quarter circle to one arc, not a pile of segments', () => {
    const points: Vec[] = []
    for (let i = 0; i <= 40; i++) {
      const a = (Math.PI / 2) * (i / 40)
      points.push({ x: 100 + 50 * Math.cos(a), y: 100 + 50 * Math.sin(a) })
    }

    const recipe = fitPath({ points, closed: false }, 0.3, true)
    expect(recipe.edges).toHaveLength(1)
    expect(recipe.points).toHaveLength(2)
    near(recipe.edges[0].bulge, Math.tan(Math.PI / 8), 0.02)

    const info = arcInfo(recipe.points[0], recipe.points[1], recipe.edges[0].bulge)
    near(info!.radius, 50, 0.5)
  })

  it('keeps a corner as a corner when arcs are allowed', () => {
    // An L: three corners of an imaginary square. Fitting must not swallow the
    // corner into an arc, which is only avoidable by checking the dense points.
    const points: Vec[] = []
    for (let x = 0; x <= 40; x++) points.push({ x, y: 0 })
    for (let y = 1; y <= 40; y++) points.push({ x: 40, y })

    const recipe = fitPath({ points, closed: false }, 0.4, true)
    expect(recipe.points).toHaveLength(3)
    expect(recipe.edges).toHaveLength(2)
    for (const edge of recipe.edges) expect(edge.bulge).toBe(0)
  })

  it('simplifies a noisy straight run to its ends', () => {
    const points: Vec[] = []
    for (let x = 0; x <= 50; x++) points.push({ x, y: Math.sin(x) * 0.3 })
    expect(simplifyOpen(points, 1).length).toBeLessThan(10)
  })
})

describe('primitive cleanup', () => {
  const circlePath = (cx: number, cy: number, r: number, a0: number, a1: number): Vec[] => {
    const steps = Math.max(8, Math.round((Math.abs(a1 - a0) * r) / 1))
    const out: Vec[] = []
    let last = ''
    for (let i = 0; i <= steps; i++) {
      const a = a0 + ((a1 - a0) * i) / steps
      // Whole pixels: the tracer only ever sees quantised contours.
      const p = { x: Math.round(cx + Math.cos(a) * r), y: Math.round(cy + Math.sin(a) * r) }
      const key = `${p.x},${p.y}`
      if (key !== last) out.push(p)
      last = key
    }
    return out
  }

  it('fits a quantised circle as two half turns, with no closing chord', () => {
    const points = circlePath(0, 0, 20, 0, Math.PI * 2).slice(0, -1)
    const recipe = fitPath({ points, closed: true }, 1, true)

    expect(recipe.points).toHaveLength(2)
    expect(recipe.edges).toHaveLength(2)
    for (const edge of recipe.edges) expect(Math.abs(edge.bulge)).toBeCloseTo(1, 6)
    // The two half turns meet, so the loop closes on itself.
    expect(recipe.edges[0].b).toBe(recipe.edges[1].a)
    expect(recipe.edges[1].b).toBe(recipe.edges[0].a)
  })

  it('fits a quantised quarter arc as one arc rather than a row of chords', () => {
    const points = circlePath(0, 0, 20, Math.PI, Math.PI * 1.5)
    const recipe = fitPath({ points, closed: false }, 1, true)

    expect(recipe.edges).toHaveLength(1)
    const info = arcInfo(
      recipe.points[recipe.edges[0].a],
      recipe.points[recipe.edges[0].b],
      recipe.edges[0].bulge,
    )
    near(info!.radius, 20, 1.5)
  })

  it('splits an arc wider than half a turn and never leaves a chord across it', () => {
    const points = circlePath(0, 0, 20, 0, Math.PI * 1.15)
    const recipe = fitPath({ points, closed: false }, 1, true)

    let sweep = 0
    for (const edge of recipe.edges) {
      expect(Math.abs(edge.bulge)).toBeLessThanOrEqual(1 + 1e-9)
      const info = arcInfo(recipe.points[edge.a], recipe.points[edge.b], edge.bulge)
      sweep += Math.abs(info?.sweep ?? 0)
    }
    near((sweep * 180) / Math.PI, 207, 10)
  })

  it('drops the stub a round pen cap leaves at the end of a stroke', () => {
    const graph = {
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10.4, y: 0.4 },
      ],
      edges: [
        { a: 0, b: 1, bulge: 0 },
        { a: 1, b: 2, bulge: 0 },
      ],
    }
    const trimmed = trimEndStubs(graph, 1)
    expect(trimmed.edges).toHaveLength(1)
    expect(trimmed.points).toHaveLength(2)
  })
})

describe('line-centre tracing', () => {
  it('thins a thick stroke to a single pixel wide', () => {
    const mask = makeMask(20, 20, (x, y) => x >= 2 && x <= 17 && y >= 8 && y <= 12)
    const skeleton = thin(mask, 20, 20)
    expect(countOn(skeleton)).toBeLessThan(countOn(mask) / 3)

    let thinColumnCount = 0
    for (let x = 5; x <= 14; x++) {
      let column = 0
      for (let y = 0; y < 20; y++) column += skeleton[y * 20 + x]
      if (column <= 2) thinColumnCount++
    }
    expect(thinColumnCount).toBe(10)
  })

  it('traces a thick stroke as one open path', () => {
    const mask = makeMask(20, 20, (x, y) => x >= 2 && x <= 17 && y >= 8 && y <= 12)
    const paths = traceSkeleton(thin(mask, 20, 20), 20, 20)
    expect(paths).toHaveLength(1)
    expect(paths[0].closed).toBe(false)
    expect(paths[0].points.length).toBeGreaterThan(8)
  })

  it('walks a closed one-pixel outline as a single closed path', () => {
    // A diamond of diagonal runs: every pixel has exactly two neighbours, so
    // there is no junction to split the loop and the cycle branch is exercised.
    const w = 12
    const h = 12
    const outline: Array<[number, number]> = [
      [5, 0], [6, 1], [7, 2], [8, 3], [9, 4], [8, 5], [7, 6], [6, 7],
      [5, 8], [4, 7], [3, 6], [2, 5], [1, 4], [2, 3], [3, 2], [4, 1],
    ]
    const skel = new Uint8Array(w * h)
    for (const [x, y] of outline) skel[y * w + x] = 1

    const paths = traceSkeleton(skel, w, h)
    expect(paths).toHaveLength(1)
    expect(paths[0].closed).toBe(true)
    expect(paths[0].points.length).toBeGreaterThan(12)
  })
})
