import { describe, expect, it } from 'vitest'
import { importDXF, importGeometry, importSVG } from './import'

const near = (a: number, b: number, tol = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(tol)

/** Points of the only shape in a result, so a test reads as the geometry it expects. */
const only = (shapes: { points: { x: number; y: number }[] }[]) => {
  expect(shapes.length).toBe(1)
  return shapes[0].points
}

describe('SVG import', () => {
  it('keeps a rectangle exact: four corners, four lines', () => {
    const result = importSVG(
      '<svg xmlns="http://www.w3.org/2000/svg" width="80mm" height="40mm" viewBox="0 0 80 40">' +
        '<rect x="10" y="5" width="40" height="20"/></svg>',
    )
    expect(result.shapes.length).toBe(1)
    const shape = result.shapes[0]
    expect(shape.closed).toBe(true)
    expect(shape.points.length).toBe(4)
    expect(shape.edges.length).toBe(4)
    near(result.width, 40)
    near(result.height, 20)
  })

  it('turns a circle into two arcs, not a polygon', () => {
    const result = importSVG(
      '<svg width="60mm" height="60mm" viewBox="0 0 60 60"><circle cx="30" cy="30" r="10"/></svg>',
    )
    const shape = result.shapes[0]
    expect(shape.points.length).toBe(2)
    expect(shape.edges.length).toBe(2)
    for (const edge of shape.edges) near(Math.abs(edge.bulge), 1)
    near(result.width, 20, 1e-9)
    near(result.height, 20, 1e-9)
  })

  it('closes a polygon ring', () => {
    const result = importSVG(
      '<svg width="10mm" height="10mm" viewBox="0 0 10 10"><polygon points="0,0 10,0 10,5 0,5"/></svg>',
    )
    const shape = result.shapes[0]
    expect(shape.closed).toBe(true)
    expect(shape.points.length).toBe(4)
    expect(shape.edges.length).toBe(4)
    // The last edge is the return to the first point.
    expect(shape.edges[3].b).toBe(0)
  })

  it('scales a drawing declared in inches to millimetres', () => {
    const result = importSVG(
      '<svg width="2in" height="1in" viewBox="0 0 100 50"><rect width="100" height="50"/></svg>',
    )
    near(result.width, 50.8)
    near(result.height, 25.4)
  })

  it('honours the viewBox scale', () => {
    const result = importSVG(
      '<svg width="50mm" height="50mm" viewBox="0 0 100 100"><rect width="100" height="100"/></svg>',
    )
    near(result.width, 50)
    near(result.height, 50)
  })

  it('applies nested group transforms to points', () => {
    const result = importSVG(
      '<svg width="100mm" height="100mm" viewBox="0 0 100 100">' +
        '<g transform="translate(10 20)"><g transform="scale(2)">' +
        '<rect x="5" y="5" width="10" height="10"/></g></g></svg>',
    )
    // 5..15 scaled by 2 and moved to 20..40, then normalised to the origin.
    near(result.width, 20)
    near(result.height, 20)
    const points = only(result.shapes)
    near(Math.min(...points.map((p) => p.x)), 0)
    near(Math.max(...points.map((p) => p.x)), 20)
  })

  it('fits a curved path into arcs rather than thousands of points', () => {
    // A half-circle path of radius 20 from (0,0) to (40,0).
    const result = importSVG(
      '<svg width="100mm" height="100mm" viewBox="0 0 100 100">' +
        '<path d="M 0 50 A 20 20 0 0 1 40 50"/></svg>',
    )
    const shape = result.shapes[0]
    expect(shape.edges.length).toBeLessThan(4)
    // Fitted from samples, so within the fitter's tolerance rather than exact.
    near(result.width, 40, 0.01)
    near(result.height, 20, 0.01)
    expect(shape.edges.some((edge) => Math.abs(edge.bulge) > 0.2)).toBe(true)
  })

  it('reads relative curve commands', () => {
    const result = importSVG(
      '<svg width="100mm" height="100mm" viewBox="0 0 100 100">' +
        '<path d="M 10 50 c 10 -30 30 -30 40 0" fill="none"/></svg>',
    )
    expect(result.shapes.length).toBe(1)
    near(result.width, 40, 0.5)
  })

  it('reports text it cannot yet draw', () => {
    const result = importSVG(
      '<svg width="100mm" height="100mm" viewBox="0 0 100 100">' +
        '<text x="10" y="10">A</text><rect width="10" height="10"/></svg>',
    )
    expect(result.skipped).toContain('text')
    expect(result.shapes.length).toBe(1)
  })
})

describe('DXF import', () => {
  const dxf = (body: string, header = ''): string =>
    ['0', 'SECTION', '2', 'ENTITIES', ...body.split('\n'), '0', 'ENDSEC', '0', 'EOF'].join('\n') +
    header

  it('reads lines, circles and arcs', () => {
    const text = dxf(
      [
        '0',
        'LINE',
        '8',
        '0',
        '10',
        '0',
        '20',
        '0',
        '11',
        '20',
        '21',
        '0',
        '0',
        'CIRCLE',
        '8',
        '0',
        '10',
        '50',
        '20',
        '50',
        '40',
        '5',
        '0',
        'ARC',
        '8',
        '0',
        '10',
        '50',
        '20',
        '50',
        '40',
        '10',
        '50',
        '0',
        '51',
        '90',
      ].join('\n'),
    )
    const result = importDXF(text)
    expect(result.shapes.length).toBe(3)

    const circle = result.shapes.find((shape) => shape.edges.length === 2)
    expect(circle).toBeDefined()
    expect(circle!.closed).toBe(true)

    const arc = result.shapes.find((shape) => shape.edges.length === 1 && Math.abs(shape.edges[0].bulge) > 0.01)
    expect(arc).toBeDefined()
    // A quarter turn from (10, 0) to (0, 10) about the same centre → bulge tan(45°).
    near(arc!.edges[0].bulge, Math.tan(Math.PI / 8), 1e-9)
  })

  it('reads a closed light polyline with a bulge', () => {
    const text = dxf(
      [
        '0',
        'LWPOLYLINE',
        '8',
        '0',
        '90',
        '4',
        '70',
        '1',
        '10',
        '0',
        '20',
        '0',
        '42',
        '1',
        '10',
        '20',
        '20',
        '0',
        '10',
        '20',
        '20',
        '20',
        '10',
        '0',
        '20',
        '20',
      ].join('\n'),
    )
    const result = importDXF(text)
    const shape = result.shapes[0]
    expect(shape.closed).toBe(true)
    expect(shape.points.length).toBe(4)
    expect(shape.edges.length).toBe(4)
    near(shape.edges[0].bulge, 1)
    near(result.width, 20)
    // A bulge of 1 on a 20 mm chord is a semicircle that reaches 10 mm out, so the
    // part is 20 tall plus that 10 mm again: 30.
    near(result.height, 30)
  })

  it('reads an old-style polyline whose points live in VERTEX entities', () => {
    const text = dxf(
      [
        '0',
        'POLYLINE',
        '8',
        '0',
        '70',
        '1',
        '0',
        'VERTEX',
        '8',
        '0',
        '10',
        '0',
        '20',
        '0',
        '0',
        'VERTEX',
        '8',
        '0',
        '10',
        '30',
        '20',
        '0',
        '0',
        'VERTEX',
        '8',
        '0',
        '10',
        '30',
        '20',
        '10',
        '0',
        'SEQEND',
        '8',
        '0',
      ].join('\n'),
    )
    const result = importDXF(text)
    const shape = result.shapes[0]
    expect(shape.points.length).toBe(3)
    expect(shape.closed).toBe(true)
    near(result.width, 30)
  })

  it('scales a drawing marked in inches', () => {
    const text =
      '0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n1\n0\nENDSEC\n' +
      '0\nSECTION\n2\nENTITIES\n0\nLINE\n10\n0\n20\n0\n11\n2\n21\n0\n0\nENDSEC\n0\nEOF\n'
    const result = importDXF(text)
    near(result.width, 50.8)
  })

  it('reports entities it cannot draw', () => {
    const text = dxf(['0', 'SPLINE', '8', '0', '10', '0', '20', '0', '0', 'TEXT', '8', '0', '1', 'hello'].join('\n'))
    const result = importDXF(text)
    expect(result.skipped).toContain('spline')
    expect(result.skipped).toContain('text')
    expect(result.shapes.length).toBe(0)
  })
})

describe('import sniffing', () => {
  it('picks the reader from the file itself', () => {
    expect(importGeometry('<svg width="10mm" height="10mm"></svg>')?.shapes.length).toBe(0)
    expect(importGeometry('0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n')?.shapes.length).toBe(0)
    expect(importGeometry('{"nodes":{},"edges":{}}')).toBeNull()
    expect(importGeometry('hello')).toBeNull()
  })
})

describe('SVG arc direction', () => {
  it('sweeps the way the file says, through the correct side of the chord', () => {
    // In SVG y runs down, so sweep-flag 1 from (0,0) to (20,0) bulges downward on
    // screen; after the y-flip that is the lower side of the world too.
    const result = importSVG(
      '<svg width="100mm" height="100mm" viewBox="0 0 100 100"><path d="M 40 50 A 10 10 0 0 1 60 50"/></svg>',
    )
    const shape = result.shapes[0]
    // Rebuild in world coordinates: 50 in the file becomes 50 on the canvas.
    const edge = shape.edges[0]
    const from = shape.points[edge.a]
    const to = shape.points[edge.b]
    const sweep = 4 * Math.atan(edge.bulge)
    // Positive bulge arcs CCW; a downward-on-screen sweep is a negative y bulge.
    expect(sweep < 0).toBe(true)
    // Normalised to the origin, so the shared chord sits at y = 0.
    expect(from.y).toBeCloseTo(0, 6)
    expect(to.y).toBeCloseTo(0, 6)
    expect(to.x - from.x).toBeCloseTo(20, 6)
  })
})

describe('imported outlines keep their corners', () => {
  it('brings circular arcs in exactly, with four corners and no doubled node', () => {
    // A supplier's rounded panel: straight sides joined by half-circle ends.
    const result = importSVG(
      '<svg width="100mm" height="100mm" viewBox="0 0 100 100">' +
        '<path d="M 20 20 L 80 20 A 10 10 0 0 1 80 40 L 20 40 A 10 10 0 0 1 20 20 Z"/></svg>',
    )
    const shape = result.shapes[0]
    expect(shape.closed).toBe(true)
    expect(shape.points.length).toBe(4)
    expect(shape.edges.length).toBe(4)
    // 60 of straight side plus a 10 mm bulge at each end.
    near(result.width, 80)
    near(result.height, 20)
    for (const edge of shape.edges) {
      const a = shape.points[edge.a]
      const b = shape.points[edge.b]
      expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(1)
    }
    near(Math.abs(shape.edges[1].bulge), 1)
  })
})
