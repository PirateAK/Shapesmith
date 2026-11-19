import { describe, expect, it } from 'vitest'
import { sampleEdge } from './arc'
import * as D from './doc'
import type { LineShape } from './doc'
import { scaleRecipeToWidth, shapeFromRecipe, shapeRecipe, stampRecipe } from './library'
import type { ShapeRecipe } from './library'
import { emptySelection, type Doc, type Selection, type Vec } from './types'

const near = (a: number, b: number, tol = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(tol)

/** Width of a recipe's outline, sampling arcs so a bulge counts. */
function widthOf(recipe: ShapeRecipe): number {
  let min = Infinity
  let max = -Infinity
  const look = (p: Vec) => {
    if (p.x < min) min = p.x
    if (p.x > max) max = p.x
  }
  for (const p of recipe.points) look(p)
  for (const e of recipe.edges) {
    for (const p of sampleEdge(recipe.points[e.a], recipe.points[e.b], e.bulge, 64)) look(p)
  }
  return max - min
}

/** A 100 × 50 rectangle with its lower-left corner at 10, 20. */
function plate(): { doc: Doc; sel: Selection } {
  const doc = D.createDoc('plate')
  const sel = D.buildRecipe(doc, D.rectRecipe(10, 20, 110, 70))
  return { doc, sel }
}

function plan(doc: Doc, sel: Selection, target: Parameters<typeof D.sizePlan>[2]) {
  const result = D.sizePlan(doc, sel, target)
  if (!result.ok) throw new Error(`expected a plan, got ${result.reason}`)
  return result.plan
}

describe('exact size', () => {
  it('scales both sides evenly from one typed side', () => {
    const { doc, sel } = plate()
    const p = plan(doc, sel, { width: 200, even: true })
    near(p.sx, 2)
    near(p.sy, 2)
    near(p.width, 200)
    near(p.height, 100)
    expect(p.uniform).toBe(true)
  })

  it('lets one side move alone when even is off', () => {
    const { doc, sel } = plate()
    const p = plan(doc, sel, { width: 300, even: false })
    near(p.sx, 3)
    near(p.sy, 1)
    near(p.height, 50)
  })

  it('grows from the lower-left corner, so the piece does not wander', () => {
    const { doc, sel } = plate()
    const p = plan(doc, sel, { width: 200, even: true })
    near(p.anchor.x, 10)
    near(p.anchor.y, 20)
    D.applySize(doc, sel, p)
    const box = D.outlineBoundsOfSelection(doc, sel)!
    near(box.minX, 10)
    near(box.minY, 20)
    near(box.maxX, 210)
    near(box.maxY, 120)
  })

  it('refuses to squash arcs on one axis, and allows it evenly', () => {
    const doc = D.createDoc('circle')
    const sel = D.buildRecipe(doc, D.circleRecipe(0, 0, 50))

    const refused = D.sizePlan(doc, sel, { width: 200, even: false })
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.reason).toBe('arcs')

    const allowed = plan(doc, sel, { width: 200, even: true })
    D.applySize(doc, sel, allowed)
    // Still a pair of semicircles: the bulges are untouched.
    for (const edge of Object.values(doc.edges)) expect(edge.bulge).toBe(1)
    const box = D.outlineBoundsOfSelection(doc, sel)!
    near(box.maxX - box.minX, 200)
    near(box.maxY - box.minY, 200)
  })

  it('says which side is flat rather than dividing by nothing', () => {
    const doc = D.createDoc('line')
    const sel = D.buildRecipe(doc, {
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      edges: [{ a: 0, b: 1, bulge: 0 }],
    })
    const result = D.sizePlan(doc, sel, { height: 40, even: true })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe('flat')

    // The side that does have a span still works.
    const p = plan(doc, sel, { width: 250, even: true })
    near(p.width, 250)
  })

  it('rejects a size of zero and an empty target', () => {
    const { doc, sel } = plate()
    const zero = D.sizePlan(doc, sel, { width: 0 })
    expect(zero.ok).toBe(false)
    if (!zero.ok) expect(zero.reason).toBe('zero')

    const nothing = D.sizePlan(doc, sel, {})
    expect(nothing.ok).toBe(false)
    if (!nothing.ok) expect(nothing.reason).toBe('nothing')
  })

  it('has nothing to size without a selection', () => {
    const doc = D.createDoc('empty')
    const result = D.sizePlan(doc, emptySelection(), { width: 100 })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe('empty')
  })
})

describe('dragging a corner', () => {
  // The east-north corner moving from (100, 50) with the origin as the anchor.
  const anchor = { x: 0, y: 0 }
  const from = { x: 100, y: 50 }

  it('scales both sides when the corner is pulled out', () => {
    const { sx, sy } = D.cornerScale(from, anchor, { x: 200, y: 100 }, false)
    near(sx, 2)
    near(sy, 2)
  })

  it('lets one side move when the corner is pulled sideways', () => {
    const { sx, sy } = D.cornerScale(from, anchor, { x: 150, y: 50 }, false)
    near(sx, 1.5)
    near(sy, 1)
  })

  it('holds the proportions for a piece with curves, on the axis that moved', () => {
    // A wide, shallow drag: the width has moved furthest, so both follow it.
    const { sx, sy } = D.cornerScale(from, anchor, { x: 150, y: 55 }, true)
    near(sx, 1.5)
    near(sy, 1.5)

    // Mostly downwards this time: the height leads.
    const second = D.cornerScale(from, anchor, { x: 105, y: 75 }, true)
    near(second.sx, 1.5)
    near(second.sy, 1.5)
  })

  it('will not drag a piece through its own anchor', () => {
    const { sx, sy } = D.cornerScale(from, anchor, { x: -300, y: -300 }, false)
    expect(sx).toBeGreaterThan(0)
    expect(sy).toBeGreaterThan(0)
    // Half a millimetre is the floor, so a 100 mm side stops at 0.005.
    near(sx, 0.005)
    near(sy, 0.01)
  })

  it('leaves a flat side alone', () => {
    // A horizontal line: no height to scale, and no division by nothing.
    const { sx, sy } = D.cornerScale({ x: 100, y: 0 }, anchor, { x: 200, y: 80 }, false)
    near(sx, 2)
    near(sy, 1)
  })
})

describe('stamping at a width', () => {
  it('corrects the shape so the number is the width it comes out', () => {
    const at = { x: 100, y: 50 }
    // A chevron's size is its half-span, so 40 mm of size is 80 mm wide.
    const raw = stampRecipe('chevron', at, 40)
    near(widthOf(raw), 80)

    const placed = scaleRecipeToWidth(raw, at, 60)
    near(widthOf(placed), 60)
    // Still centred on the point that was clicked.
    near(Math.min(...placed.points.map((p) => p.x)), at.x - 30)
    near(Math.max(...placed.points.map((p) => p.x)), at.x + 30)
  })

  it('measures the arc, not only the nodes', () => {
    const at = { x: 0, y: 0 }
    // A bracket is a vertical chord with a semicircle bulging out to one side, so
    // its width lives entirely in the bulge.
    const raw = stampRecipe('bracket', at, 40)
    const placed = scaleRecipeToWidth(raw, at, 50)
    near(widthOf(placed), 50)
    expect(placed.edges[0].bulge).toBe(-1)
  })

  it('sizes a saved shape by the same width, whatever its proportions', () => {
    const saved = shapeFromRecipe({
      points: [
        { x: 0, y: 0 },
        { x: 20, y: 0 },
        { x: 20, y: 90 },
        { x: 0, y: 90 },
      ],
      edges: [
        { a: 0, b: 1, bulge: 0 },
        { a: 1, b: 2, bulge: 0 },
        { a: 2, b: 3, bulge: 0 },
        { a: 3, b: 0, bulge: 0 },
      ],
    })!
    const at = { x: 10, y: 10 }
    const dropped = shapeRecipe(saved, at, 90)
    // The longest side is the height, so the drop is a tall 20 × 90 shape.
    near(widthOf(dropped), 20)
    near(widthOf(scaleRecipeToWidth(dropped, at, 30)), 30)
  })

  it('leaves the recipe alone without a usable width', () => {
    const at = { x: 0, y: 0 }
    const raw = stampRecipe('triangle', at, 40)
    for (const bad of [0, -5, Number.NaN]) {
      const placed = scaleRecipeToWidth(raw, at, bad)
      near(widthOf(placed), widthOf(raw))
    }
  })
})

describe('line size', () => {
  /** A 100 mm line hanging off the corner of a square, welded at the joint. */
  function hanging(): { doc: Doc; sel: Selection; line: LineShape } {
    const doc = D.createDoc('hanging')
    D.buildRecipe(doc, D.rectRecipe(0, 0, 100, 100))
    const joint = D.findNodeNear(doc, { x: 100, y: 0 }, 0.01)!
    const far = D.addNode(doc, { x: 200, y: 0 })
    const id = D.addEdge(doc, joint, far, 0)!
    const sel = emptySelection()
    sel.nodes.add(joint)
    sel.nodes.add(far)
    sel.edges.add(id)
    const edge = D.selectedLine(doc, sel)!
    const line = D.describeLine(doc, edge)!
    return { doc, sel, line }
  }

  it('reads the length and the angle of one straight edge', () => {
    const { line } = hanging()
    near(line.length, 100)
    near(line.angle, 0)
  })

  it('moves the free end, so the welded joint stays put', () => {
    const { doc, line } = hanging()
    expect(doc.nodes[line.fixed]).toBeDefined()
    near(doc.nodes[line.fixed].x, 100)
    near(doc.nodes[line.fixed].y, 0)

    expect(D.setLineLength(doc, line, 150)).toBe(true)
    near(doc.nodes[line.fixed].x, 100)
    near(doc.nodes[line.moving].x, 250)
  })

  it('keeps the length when the angle is typed', () => {
    const { doc, sel, line } = hanging()
    expect(D.setLineAngle(doc, line, 90)).toBe(true)
    near(doc.nodes[line.moving].x, 100)
    near(doc.nodes[line.moving].y, 100)

    const after = D.describeLine(doc, D.selectedLine(doc, sel)!)!
    near(after.length, 100)
    near(after.angle, 90)
  })

  it('keeps the direction when the length is typed', () => {
    const doc = D.createDoc('diagonal')
    const a = D.addNode(doc, { x: 0, y: 0 })
    const b = D.addNode(doc, { x: 30, y: 40 })
    const id = D.addEdge(doc, a, b, 0)!
    const line = D.describeLine(doc, doc.edges[id])!
    near(line.length, 50)

    D.setLineLength(doc, line, 100)
    near(doc.nodes[b].x, 60)
    near(doc.nodes[b].y, 80)
  })

  it('only describes a selection that is one straight line', () => {
    const doc = D.createDoc('mixed')
    const rect = D.buildRecipe(doc, D.rectRecipe(0, 0, 100, 50))
    expect(D.selectedLine(doc, rect)).toBeNull()

    const circle = D.buildRecipe(doc, D.circleRecipe(0, 0, 20))
    expect(D.selectedLine(doc, circle)).toBeNull()

    // An edge plus a stray point would leave the point behind.
    const sel = emptySelection()
    const id = [...rect.edges][0]
    const edge = doc.edges[id]
    sel.edges.add(id)
    sel.nodes.add(edge.a)
    sel.nodes.add(edge.b)
    sel.nodes.add(D.addNode(doc, { x: 400, y: 400 }))
    expect(D.selectedLine(doc, sel)).toBeNull()
  })

  it('will not give a zero length line an angle', () => {
    const doc = D.createDoc('dot')
    const a = D.addNode(doc, { x: 5, y: 5 })
    const b = D.addNode(doc, { x: 5, y: 5 })
    const id = D.addEdge(doc, a, b, 0)!
    const line = D.describeLine(doc, doc.edges[id])!
    expect(D.setLineAngle(doc, line, 45)).toBe(false)
  })
})
