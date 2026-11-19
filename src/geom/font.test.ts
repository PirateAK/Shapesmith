import { describe, expect, it } from 'vitest'
import { sampleEdge } from './arc'
import { glyphFor, textBlock, type TextShape } from './font'

const near = (a: number, b: number, tol = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(tol)

/** Dense points along every edge, arcs sampled and all. */
const outline = (shapes: TextShape[]) => {
  const points: { x: number; y: number }[] = []
  for (const shape of shapes) {
    for (const edge of shape.edges) {
      points.push(...sampleEdge(shape.points[edge.a], shape.points[edge.b], edge.bulge, 96))
    }
  }
  return points
}

/** Outline bounds, arcs included — the nodes alone sit short of a curve's extremes. */
const bounds = (shapes: TextShape[]) => {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const shape of shapes) {
    for (const point of shape.points) {
      minX = Math.min(minX, point.x)
      minY = Math.min(minY, point.y)
      maxX = Math.max(maxX, point.x)
      maxY = Math.max(maxY, point.y)
    }
    for (const edge of shape.edges) {
      if (!edge.bulge) continue
      for (const point of sampleEdge(shape.points[edge.a], shape.points[edge.b], edge.bulge, 32)) {
        minX = Math.min(minX, point.x)
        minY = Math.min(minY, point.y)
        maxX = Math.max(maxX, point.x)
        maxY = Math.max(maxY, point.y)
      }
    }
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY }
}

describe('lettering', () => {
  it('sizes capitals to the size given', () => {
    const block = textBlock('H', { size: 20 })
    expect(block.shapes.length).toBeGreaterThan(0)
    const box = bounds(block.shapes)
    near(box.height, 20, 1e-6)
    near(block.height, 20)
    near(block.width, (62 / 100) * 20, 1e-6)
  })

  it('returns a round letter as arcs, accurate to the fit tolerance', () => {
    const block = textBlock('O', { size: 20 })
    expect(block.shapes.length).toBe(1)
    const shape = block.shapes[0]
    // A handful of arcs, not a forty-sided polygon.
    expect(shape.edges.length).toBeLessThanOrEqual(12)
    expect(shape.edges.filter((edge) => Math.abs(edge.bulge) > 0.05).length).toBeGreaterThan(
      shape.edges.length / 2,
    )

    // And the outline really is the ellipse the glyph asks for, whatever the
    // mixture of arcs and chords used to describe it.
    const cx = (33 / 100) * 20
    const cy = (50 / 100) * 20
    const rx = (33 / 100) * 20
    const ry = (50 / 100) * 20
    let worst = 0
    for (const point of outline(block.shapes)) {
      const radius = Math.hypot((point.x - cx) / rx, (point.y - cy) / ry)
      worst = Math.max(worst, Math.abs(radius - 1) * Math.min(rx, ry))
    }
    expect(worst).toBeLessThan(0.1)
  })

  it('draws a full stop round, not faceted', () => {
    const block = textBlock('.', { size: 20 })
    const points = outline(block.shapes)
    const cx = (11 / 100) * 20
    const cy = (6 / 100) * 20
    const radius = (4 / 100) * 20
    for (const point of points) {
      expect(Math.abs(Math.hypot(point.x - cx, point.y - cy) - radius)).toBeLessThan(0.05)
    }
  })

  it('spaces letters by their own widths', () => {
    const one = textBlock('H', { size: 20 }).width
    const two = textBlock('HH', { size: 20 }).width
    const spacing = 20 * 0.08
    near(two, one * 2 + spacing, 1e-6)
  })

  it('draws a lowercase letter as its capital', () => {
    const lower = textBlock('a', { size: 20 }).shapes
    const upper = textBlock('A', { size: 20 }).shapes
    expect(lower.length).toBe(upper.length)
    for (let i = 0; i < lower.length; i++) {
      expect(lower[i].points).toEqual(upper[i].points)
    }
  })

  it('places a word by its alignment', () => {
    const left = textBlock('KURT', { size: 20, align: 'left' })
    const centre = textBlock('KURT', { size: 20, align: 'centre' })
    near(bounds(left.shapes).minX, 0, 1e-6)
    near(bounds(centre.shapes).minX, -left.width / 2, 1e-6)
    near(bounds(centre.shapes).maxX, left.width / 2, 1e-6)
  })

  it('lets a descender reach below the baseline', () => {
    // Q's tail is drawn below the baseline.
    const block = textBlock('Q', { size: 30 })
    expect(block.descender).toBeLessThan(0)
  })

  it('reports characters it cannot draw', () => {
    const block = textBlock('K☃', { size: 20 })
    expect(block.missing).toEqual(['☃'])
    expect(block.shapes.length).toBeGreaterThan(0)
  })

  it('has a usable glyph for every letter, digit and punctuation mark it claims', () => {
    for (const character of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.,-\'"!?/():+=&#*°') {
      const glyph = glyphFor(character)
      expect(glyph, character).not.toBeNull()
      expect(glyph!.strokes.length, character).toBeGreaterThan(0)
      for (const stroke of glyph!.strokes) expect(stroke.length, character).toBeGreaterThan(1)
    }
    // Space is a gap, not a shape.
    expect(glyphFor(' ')!.strokes.length).toBe(0)
  })

  it('keeps every stroke inside the cap height, ignoring descenders', () => {
    for (const character of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789') {
      const block = textBlock(character, { size: 100 })
      const box = bounds(block.shapes)
      expect(box.maxY, character).toBeLessThanOrEqual(100.5)
      expect(box.minY, character).toBeGreaterThanOrEqual(-30)
    }
  })

  // The round letters are the ones that go wrong: drawn as a circle instead of
  // an ellipse, a C comes out two-thirds the height of the D beside it. Every
  // capital has to be the height it says it is.
  it('draws every capital at the full cap height', () => {
    for (const character of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
      const box = bounds(textBlock(character, { size: 100 }).shapes)
      near(box.maxY, 100, 0.5)
      // Q's tail is the one stroke allowed below the baseline.
      if (character === 'Q') expect(box.minY).toBeLessThan(0)
      else near(box.minY, 0, 0.5)
    }
  })

  it('takes an exact letter spacing, wider or narrower than the font’s own', () => {
    const natural = textBlock('HHH', { size: 20 }).width
    const wide = textBlock('HHH', { size: 20, spacing: 5 }).width
    const tight = textBlock('HHH', { size: 20, spacing: 0 }).width
    // Three letters, so two gaps between them change.
    near(wide, natural + 2 * (5 - 20 * 0.08), 1e-6)
    near(tight, natural - 2 * 20 * 0.08, 1e-6)
  })
})
