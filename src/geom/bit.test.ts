import { describe, expect, it } from 'vitest'
import {
  BUILT_IN_BITS,
  bitSectionSvg,
  carveDepth,
  describeBit,
  readBit,
  widthAtDepth,
  type BitProfile,
} from './bit'

const flat = (diameter = 6): BitProfile => ({ id: 'f', name: 'flat', kind: 'flat', diameter })
const v = (angle = 90, diameter = 12.7): BitProfile => ({
  id: 'v',
  name: 'v',
  kind: 'v',
  diameter,
  angle,
})
const ball = (diameter = 6): BitProfile => ({ id: 'b', name: 'ball', kind: 'ball', diameter })
const bull = (diameter = 12, radius = 3): BitProfile => ({
  id: 'u',
  name: 'bull',
  kind: 'bull',
  diameter,
  radius,
})

describe('bit profiles', () => {
  it('cuts a flat channel of its own width at any depth', () => {
    expect(widthAtDepth(flat(6), 0.1)).toBeCloseTo(6, 9)
    expect(widthAtDepth(flat(6), 12)).toBeCloseTo(6, 9)
    expect(widthAtDepth(flat(6), 0)).toBe(0)
  })

  it('widens a V-bit in proportion to depth', () => {
    // A 90° bit is a square corner: 1 mm deep is 2 mm wide.
    expect(widthAtDepth(v(90), 1)).toBeCloseTo(2, 9)
    expect(widthAtDepth(v(90), 3)).toBeCloseTo(6, 9)
    // A 60° bit is narrower for the same depth.
    expect(widthAtDepth(v(60), 1)).toBeCloseTo(2 * Math.tan(Math.PI / 6), 9)
  })

  it('stops a V-bit at its own diameter', () => {
    expect(widthAtDepth(v(90, 12.7), 100)).toBeCloseTo(12.7, 9)
  })

  it('gives a ball nose its full width once it is half its diameter deep', () => {
    expect(widthAtDepth(ball(6), 3)).toBeCloseTo(6, 9)
    expect(widthAtDepth(ball(6), 1)).toBeCloseTo(2 * Math.sqrt(5), 9)
    expect(widthAtDepth(ball(6), 6)).toBeCloseTo(6, 9)
  })

  it('gives a bull nose its flat plus its corners', () => {
    expect(widthAtDepth(bull(12, 3), 0.5)).toBeCloseTo(2 * (3 + Math.sqrt(2.75)), 9)
    expect(widthAtDepth(bull(12, 3), 3)).toBeCloseTo(12, 9)
    expect(widthAtDepth(bull(12, 3), 20)).toBeCloseTo(12, 9)
  })

  it('agrees with itself: the width is where the cut reaches nothing', () => {
    const cases: [BitProfile, number][] = [
      [v(90), 2],
      [v(60), 1.5],
      [ball(6), 1],
      [ball(6), 2.5],
      [bull(12, 3), 0.4],
      [bull(12, 3), 2],
      [flat(6), 4],
    ]

    for (const [bit, depth] of cases) {
      const half = widthAtDepth(bit, depth) / 2
      expect(carveDepth(bit, half * 0.98, depth)).toBeGreaterThan(0)
      expect(carveDepth(bit, half * 1.02, depth)).toBe(0)
    }
  })

  it('measures the depth on the centreline as the commanded depth', () => {
    for (const bit of [flat(6), v(90), v(60), ball(6), bull(12, 3)]) {
      expect(carveDepth(bit, 0, 2)).toBeCloseTo(2, 9)
    }
  })

  it('cuts nothing outside the bit, nor at zero depth', () => {
    for (const bit of [flat(6), v(90), ball(6), bull(12, 3)]) {
      expect(carveDepth(bit, 50, 2)).toBe(0)
      expect(carveDepth(bit, 0, 0)).toBe(0)
      expect(widthAtDepth(bit, 0)).toBe(0)
    }
  })

  it('treats a negative distance as the same side, and a negative depth as no cut', () => {
    expect(carveDepth(ball(6), -1, 2)).toBeCloseTo(carveDepth(ball(6), 1, 2), 9)
    expect(carveDepth(v(90), 0.5, -3)).toBe(0)
  })

  it('describes each kind in a machinist’s words', () => {
    expect(describeBit(flat(6))).toBe('Endmill · 6 mm')
    expect(describeBit(v(90, 12.7))).toBe('90° V-bit · 12.7 mm')
    expect(describeBit(ball(6))).toBe('Ball nose · 6 mm')
    expect(describeBit(bull(12, 3))).toBe('Bull nose · 12 mm, 3 mm corners')
  })

  it('ships a set of built-in bits with usable numbers', () => {
    expect(BUILT_IN_BITS.length).toBeGreaterThan(3)
    for (const bit of BUILT_IN_BITS) {
      expect(bit.diameter).toBeGreaterThan(0)
      expect(widthAtDepth(bit, 1)).toBeGreaterThan(0)
      if (bit.kind === 'v') expect(bit.angle).toBeGreaterThan(0)
      if (bit.kind === 'bull') expect(bit.radius).toBeLessThan(bit.diameter / 2)
    }
  })
})

describe('bit profiles from storage', () => {
  it('reads a profile back', () => {
    const bit = readBit({ id: 'x', name: 'my V', kind: 'v', diameter: 9, angle: 45 })
    expect(bit).toEqual({ id: 'x', name: 'my V', kind: 'v', diameter: 9, angle: 45 })
  })

  it('clamps impossible numbers rather than refusing the bit', () => {
    const bit = readBit({ id: 'x', name: '', kind: 'v', diameter: 9, angle: 500 })
    expect(bit?.angle).toBe(179)
    expect(bit?.name).toBe('bit')

    const corner = readBit({ id: 'y', name: 'bull', kind: 'bull', diameter: 10, radius: 99 })
    expect(corner?.radius).toBe(5)
  })

  it('refuses a record that is not a bit', () => {
    expect(readBit(null)).toBeNull()
    expect(readBit({ kind: 'laser', diameter: 6 })).toBeNull()
    expect(readBit({ kind: 'flat', diameter: 0 })).toBeNull()
    expect(readBit({ kind: 'flat', diameter: 'wide' })).toBeNull()
  })

  it('fills in an id when the record has none', () => {
    expect(readBit({ kind: 'flat', diameter: 3 }, 'fallback')?.id).toBe('fallback')
  })
})

describe('bit section drawing', () => {
  it('draws each kind as its own shape, ready for an img', () => {
    for (const bit of [flat(6), v(90), ball(6), bull(12, 3)]) {
      const svg = bitSectionSvg(bit)
      expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"')
      expect(svg).toContain('viewBox="0 0 40 40"')
      expect(svg).toContain('<path d="M ')
    }
  })

  it('draws a V and a flat bit differently', () => {
    expect(bitSectionSvg(v(90))).not.toBe(bitSectionSvg(flat(6)))
    expect(bitSectionSvg(ball(6))).not.toBe(bitSectionSvg(flat(6)))
  })

  it('takes a colour for use inside an img', () => {
    expect(bitSectionSvg(flat(6), { stroke: '#123456' })).toContain('stroke="#123456"')
  })
})
