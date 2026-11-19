import { describe, expect, it } from 'vitest'
import { buildHeightField, mergeHeightFields } from './heightfield'
import type { BitProfile } from './bit'
import type { Box, Vec } from './types'

const flat = (diameter = 6): BitProfile => ({ id: 'f', name: 'flat', kind: 'flat', diameter })
const sharpV = (angle = 90, diameter = 40): BitProfile => ({
  id: 'v',
  name: 'v',
  kind: 'v',
  diameter,
  angle,
})

const bounds: Box = { minX: 0, minY: 0, maxX: 40, maxY: 20 }

/** The carved depth at a world point, read through the same mapping the builder uses. */
function depthAt(
  field: ReturnType<typeof buildHeightField>,
  x: number,
  y: number,
): number {
  const col = Math.round((x - field.minX) / field.scale)
  const row = Math.round((field.maxY - y) / field.scale)
  const c = Math.min(field.width - 1, Math.max(0, col))
  const r = Math.min(field.height - 1, Math.max(0, row))
  // `-0` is not `0` to Object.is, and untouched stock is exactly zero.
  return -field.heightMm[r * field.width + c] || 0
}

const line: Vec[] = [
  { x: 2, y: 10 },
  { x: 38, y: 10 },
]

describe('heightfield', () => {
  it('carves to the commanded depth along the path', () => {
    const field = buildHeightField({ polylines: [line], bounds, bit: flat(6), depth: 2 })

    expect(depthAt(field, 20, 10)).toBeCloseTo(2, 1)
    expect(depthAt(field, 20, 8.5)).toBeCloseTo(2, 1)
    expect(depthAt(field, 20, 5)).toBe(0)
  })

  it('leaves an endmill a channel of its own width', () => {
    const field = buildHeightField({ polylines: [line], bounds, bit: flat(6), depth: 2 })

    expect(depthAt(field, 20, 10 + 2.6)).toBeCloseTo(2, 1)
    expect(depthAt(field, 20, 10 + 3.6)).toBe(0)
  })

  it('gives a V-bit a groove that narrows with depth', () => {
    const field = buildHeightField({ polylines: [line], bounds, bit: sharpV(90), depth: 2 })

    expect(depthAt(field, 20, 10)).toBeCloseTo(2, 1)
    // A 90° cone is as wide as it is deep: halfway out is half as deep.
    expect(depthAt(field, 20, 11)).toBeCloseTo(1, 1)
    expect(depthAt(field, 20, 13)).toBe(0)
  })

  it('leaves the stock flat where nothing is cut', () => {
    const field = buildHeightField({ polylines: [line], bounds, bit: sharpV(90), depth: 2 })
    for (let i = 0; i < field.heightMm.length; i++) expect(field.heightMm[i]).toBeLessThanOrEqual(0)
    expect(depthAt(field, 20, 1)).toBe(0)
    expect(depthAt(field, 1, 1)).toBe(0)
  })

  it('carves a corner where two paths meet', () => {
    const corner: Vec[] = [
      { x: 5, y: 5 },
      { x: 20, y: 5 },
      { x: 20, y: 15 },
    ]
    const field = buildHeightField({ polylines: [corner], bounds, bit: flat(6), depth: 1 })

    expect(depthAt(field, 20, 5)).toBeCloseTo(1, 1)
    expect(depthAt(field, 10, 5)).toBeCloseTo(1, 1)
    expect(depthAt(field, 10, 12)).toBe(0)
  })

  it('cuts nothing at zero depth, and copes with no paths at all', () => {
    const zero = buildHeightField({ polylines: [line], bounds, bit: flat(6), depth: 0 })
    expect(depthAt(zero, 20, 10)).toBe(0)

    const empty = buildHeightField({ polylines: [], bounds, bit: flat(6), depth: 3 })
    expect(empty.heightMm.every((h) => h === 0)).toBe(true)
  })

  it('keeps the drawing’s aspect ratio in the grid', () => {
    const field = buildHeightField({ polylines: [line], bounds, bit: flat(6), depth: 1, padding: 0 })
    expect(field.width / field.height).toBeCloseTo(2, 1)
    expect(field.scale).toBeGreaterThan(0)
    expect(field.maxY - field.minY).toBeCloseTo(field.height * field.scale, 6)
  })

  it('puts the geometry inside the grid it reports', () => {
    const field = buildHeightField({ polylines: [line], bounds, bit: flat(6), depth: 1, padding: 2 })
    for (const point of line) {
      expect(point.x).toBeGreaterThanOrEqual(field.minX)
      expect(point.y).toBeGreaterThanOrEqual(field.minY)
      expect(point.y).toBeLessThanOrEqual(field.maxY)
    }
  })

  it('draws a single-point path as a plunge', () => {
    const field = buildHeightField({
      polylines: [[{ x: 20, y: 10 }]],
      bounds,
      bit: flat(4),
      depth: 1.5,
    })
    expect(depthAt(field, 20, 10)).toBeCloseTo(1.5, 1)
  })
})

describe('merging passes into one surface', () => {
  const grid = { bounds, resolution: 120, padding: 0 }

  it('takes the deeper of two cuts where they share a cell', () => {
    const engrave = buildHeightField({ ...grid, polylines: [line], bit: sharpV(90), depth: 0.4 })
    const profile = buildHeightField({ ...grid, polylines: [line], bit: flat(6), depth: 6 })

    const job = mergeHeightFields([engrave, profile])!
    expect(depthAt(job, 20, 10)).toBeCloseTo(6, 1)
  })

  it('keeps each pass where the other never reaches', () => {
    const engrave = buildHeightField({
      ...grid,
      polylines: [[{ x: 2, y: 4 }, { x: 38, y: 4 }]],
      bit: flat(3),
      depth: 1,
    })
    const outside = buildHeightField({
      ...grid,
      polylines: [[{ x: 2, y: 16 }, { x: 38, y: 16 }]],
      bit: flat(6),
      depth: 6,
    })

    const job = mergeHeightFields([engrave, outside])!
    expect(depthAt(job, 20, 4)).toBeCloseTo(1, 1)
    expect(depthAt(job, 20, 16)).toBeCloseTo(6, 1)
    expect(depthAt(job, 20, 10)).toBe(0)
  })

  it('is just the pass itself when there is only one', () => {
    const only = buildHeightField({ ...grid, polylines: [line], bit: flat(6), depth: 3 })
    expect(mergeHeightFields([only])).toBe(only)
    expect(mergeHeightFields([])).toBeNull()
  })

  it('refuses fields that were not built on the same grid', () => {
    const a = buildHeightField({ ...grid, polylines: [line], bit: flat(6), depth: 3 })
    const b = buildHeightField({ ...grid, resolution: 200, polylines: [line], bit: flat(6), depth: 3 })
    expect(() => mergeHeightFields([a, b])).toThrow()
  })
})
