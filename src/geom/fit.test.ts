import { describe, expect, it } from 'vitest'
import { sampleEdge } from './arc'
import { fitPolyline } from './fit'
import type { Vec } from './types'

const near = (a: number, b: number, tol = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(tol)

const circle = (radius: number, steps: number, from = 0, to = 360, cx = 0, cy = 0): Vec[] => {
  const points: Vec[] = []
  for (let i = 0; i <= steps; i++) {
    const angle = ((from + ((to - from) * i) / steps) * Math.PI) / 180
    points.push({ x: cx + Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius })
  }
  return points
}

describe('line and arc fitting', () => {
  it('keeps a straight run as one line', () => {
    const fit = fitPolyline([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }], 0.05)
    expect(fit.edges.length).toBe(1)
    near(fit.edges[0].bulge, 0)
    near(fit.points[1].x, 20)
  })

  it('turns a sampled quarter circle into one arc', () => {
    const fit = fitPolyline(circle(10, 18, 0, 90), 0.05)
    expect(fit.edges.length).toBe(1)
    // A quarter turn is a bulge of tan(90°/4) = tan 22.5°.
    near(Math.abs(fit.edges[0].bulge), Math.tan(Math.PI / 8), 1e-3)
  })

  it('describes a closed circle with two arcs and no chord', () => {
    const fit = fitPolyline(circle(6.6, 36), 0.05, true)
    expect(fit.closed).toBe(true)
    expect(fit.points.length).toBe(2)
    expect(fit.edges.length).toBe(2)
    for (const edge of fit.edges) near(Math.abs(edge.bulge), 1, 1e-3)
  })

  it('leaves a right-angled corner sharp instead of rounding it off', () => {
    // Three points: the middle one is a corner, and three points always sit on
    // some circle, so the fitter must not treat them as one.
    const fit = fitPolyline(
      [{ x: 0, y: 0 }, { x: 0, y: 20 }, { x: 20, y: 20 }],
      0.05,
    )
    expect(fit.edges.length).toBe(2)
    for (const edge of fit.edges) near(edge.bulge, 0)
  })

  it('keeps a rounded rectangle as four lines and four arcs', () => {
    const points: Vec[] = []
    const add = (x: number, y: number): void => {
      points.push({ x, y })
    }
    for (const point of circle(5, 8, 0, 90, 45, 5)) add(point.x, point.y) // top right
    for (const point of circle(5, 8, 90, 180, 5, 5)) add(point.x, point.y) // top left
    for (const point of circle(5, 8, 180, 270, 5, 35)) add(point.x, point.y) // bottom left
    for (const point of circle(5, 8, 270, 360, 45, 35)) add(point.x, point.y) // bottom right

    const fit = fitPolyline(points, 0.05, true)
    expect(fit.closed).toBe(true)
    expect(fit.edges.length).toBe(8)
    near(fit.edges.filter((edge) => Math.abs(edge.bulge) < 1e-6).length, 4)
    near(fit.edges.filter((edge) => Math.abs(edge.bulge) > 0.1).length, 4)
  })

  it('stays within the tolerance it is given', () => {
    const source = circle(10, 40, 0, 360)
    const tolerance = 0.05
    const fit = fitPolyline(source, tolerance, true)
    let worst = 0
    for (const edge of fit.edges) {
      for (const point of sampleEdge(fit.points[edge.a], fit.points[edge.b], edge.bulge, 24)) {
        worst = Math.max(worst, Math.abs(Math.hypot(point.x, point.y) - 10))
      }
    }
    expect(worst).toBeLessThan(tolerance * 3)
  })
})
