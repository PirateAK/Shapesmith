import { describe, expect, it } from 'vitest'
import { arcInfo, bulgeFrom3Points, dist, edgePointAt, sampleEdge, sweepFromBulge } from './arc'
import * as D from './doc'
import { toDXF, toSVG, parseJSON, toJSON } from './export'
import { importGeometry } from './import'
import { selectionToRecipe, shapeFromRecipe, shapeRecipe } from './library'
import { cutDocument, offsetContours } from './offset'
import { checkDrawing, collisionMoves } from './validate'
import { nestPlan, packPlan } from './doc'
import type { Doc, Vec } from './types'
import { snap } from './anchors'

const near = (a: number, b: number, tol = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(tol)
const circleRecipe = D.circleRecipe

describe('bulge arc math', () => {
  it('describes a semicircle', () => {
    const info = arcInfo({ x: 0, y: 0 }, { x: 10, y: 0 }, 1)
    expect(info).not.toBeNull()
    near(info!.radius, 5)
    near(info!.center.x, 5)
    near(info!.center.y, 0)
    near(info!.sweep, Math.PI)
  })

  it('sign of the bulge sets the sweep direction', () => {
    near(sweepFromBulge(1), Math.PI)
    near(sweepFromBulge(-1), -Math.PI)
    near(sweepFromBulge(0.41421356237309503), Math.PI / 2)
  })

  it('puts the arc midpoint on the correct side for a positive bulge', () => {
    // CCW from (0,0) to (10,0) sags below the chord.
    const mid = edgePointAt({ x: 0, y: 0 }, { x: 10, y: 0 }, 1, 0.5)
    near(mid.x, 5)
    near(mid.y, -5)
  })

  it('recovers a quarter arc from three points', () => {
    const a = { x: 10, y: 0 }
    const through = { x: 7.0710678, y: 7.0710678 }
    const b = { x: 0, y: 10 }
    const bulge = bulgeFrom3Points(a, through, b)
    expect(bulge).not.toBeNull()
    near(bulge!, Math.tan(Math.PI / 8), 1e-5)

    const info = arcInfo(a, b, bulge!)
    near(info!.radius, 10, 1e-4)
    near(info!.center.x, 0, 1e-4)
    near(info!.center.y, 0, 1e-4)
  })

  it('recovers a major arc that wraps past the start angle', () => {
    const a = { x: 10, y: 0 }
    const b = { x: 0, y: -10 }
    const through = { x: -10, y: 0 } // 270° of travel CCW
    const bulge = bulgeFrom3Points(a, through, b)
    const info = arcInfo(a, b, bulge!)
    near(Math.abs(info!.sweep), (Math.PI * 3) / 2, 1e-6)
  })

  it('treats collinear input as a straight line', () => {
    expect(bulgeFrom3Points({ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 })).toBeNull()
  })
})

describe('welding', () => {
  it('merges nodes and rewires their edges', () => {
    const doc = D.createDoc()
    const a = D.addNode(doc, { x: 0, y: 0 })
    const b = D.addNode(doc, { x: 10, y: 0 })
    const c = D.addNode(doc, { x: 10.3, y: 0 })
    D.addEdge(doc, a, b, 0)
    D.addEdge(doc, b, c, 0)

    const kept = D.weld(doc, [b, c])
    expect(Object.keys(doc.nodes)).toHaveLength(2)
    // The b→c edge collapses onto one node and is dropped; a→b survives.
    expect(Object.keys(doc.edges)).toHaveLength(1)
    for (const e of Object.values(doc.edges)) {
      expect(e.a === kept || e.b === kept).toBe(true)
    }
  })

  it('drops an edge whose ends collapse onto one node', () => {
    const doc = D.createDoc()
    const a = D.addNode(doc, { x: 0, y: 0 })
    const b = D.addNode(doc, { x: 10, y: 0 })
    D.addEdge(doc, a, b, 0)
    D.weld(doc, [a, b])
    expect(Object.keys(doc.edges)).toHaveLength(0)
  })

  it('heals hairline gaps', () => {
    const doc = D.createDoc()
    const a = D.addNode(doc, { x: 0, y: 0 })
    const b = D.addNode(doc, { x: 10, y: 0 })
    const c = D.addNode(doc, { x: 10.04, y: 0 })
    const d = D.addNode(doc, { x: 20, y: 0 })
    D.addEdge(doc, a, b, 0)
    D.addEdge(doc, c, d, 0)
    expect(D.weldCoincident(doc, 0.5)).toBe(1)
    expect(Object.keys(doc.nodes)).toHaveLength(3)
  })
})

describe('mirror workflow', () => {
  const build = () => {
    const doc = D.createDoc()
    const n0 = D.addNode(doc, { x: 0, y: 0 })
    const n1 = D.addNode(doc, { x: 10, y: 0 })
    const n2 = D.addNode(doc, { x: 10, y: 10 })
    D.addEdge(doc, n0, n1, 0)
    D.addEdge(doc, n1, n2, 0)
    const sel = {
      nodes: new Set([n0, n1, n2]),
      edges: new Set(Object.keys(doc.edges)),
    }
    return { doc, sel }
  }

  it('welds the copy onto the seam when the gap is zero', () => {
    const { doc, sel } = build()
    D.mirrorCopy(doc, sel, 'h', 0)

    // 3 originals + 1 new corner at x = 20 (the seam nodes are shared).
    expect(Object.keys(doc.nodes)).toHaveLength(4)
    expect(Object.keys(doc.edges)).toHaveLength(4)
    const atSeam = Object.values(doc.nodes).filter((n) => Math.abs(n.x - 10) < 1e-6)
    expect(atSeam).toHaveLength(2) // exactly two distinct seam nodes, no duplicates
    expect(Object.values(doc.nodes).some((n) => Math.abs(n.x - 20) < 1e-6)).toBe(true)
  })

  it('leaves a measurable gap when one is requested', () => {
    const { doc, sel } = build()
    D.mirrorCopy(doc, sel, 'h', 20)
    expect(Object.keys(doc.nodes)).toHaveLength(6)
    expect(Object.keys(doc.edges)).toHaveLength(4)
    const box = D.boundsOfNodes(doc, Object.keys(doc.nodes))!
    near(box.minX, 0)
    near(box.maxX, 40)
    const xs = Object.values(doc.nodes).map((n) => n.x).sort((a, b) => a - b)
    near(xs[2], 10)
    near(xs[3], 30) // 20 mm of clear space between the halves
  })

  it('can build the copy on the left of the seam', () => {
    const { doc, sel } = build()
    D.mirrorCopy(doc, sel, 'h', 0, 'min')
    const box = D.boundsOfNodes(doc, Object.keys(doc.nodes))!
    near(box.minX, -10)
    near(box.maxX, 10)
    // Still welded at x = 0, so no duplicate seam nodes.
    expect(Object.values(doc.nodes).filter((n) => Math.abs(n.x) < 1e-6)).toHaveLength(1)
  })

  it('flips arc direction when mirroring', () => {
    const doc = D.createDoc()
    const a = D.addNode(doc, { x: 0, y: 0 })
    const b = D.addNode(doc, { x: 10, y: 0 })
    const id = D.addEdge(doc, a, b, 0.5)
    const sel = { nodes: new Set([a, b]), edges: new Set([id]) }
    D.flipSelection(doc, sel, 'v')
    expect(doc.edges[id].bulge).toBeCloseTo(-0.5, 12)
  })
})

describe('placing a selection', () => {
  const square = (doc: ReturnType<typeof D.createDoc>, x: number, y: number, side: number) => {
    const a = D.addNode(doc, { x, y })
    const b = D.addNode(doc, { x: x + side, y })
    const c = D.addNode(doc, { x: x + side, y: y + side })
    const d = D.addNode(doc, { x, y: y + side })
    const edges = [
      D.addEdge(doc, a, b, 0),
      D.addEdge(doc, b, c, 0),
      D.addEdge(doc, c, d, 0),
      D.addEdge(doc, d, a, 0),
    ]
    return { nodes: new Set([a, b, c, d]), edges: new Set(edges) }
  }

  it('puts the lower-left corner on the coordinate, keeping the size', () => {
    const doc = D.createDoc()
    const sel = square(doc, 10, 20, 30)
    expect(D.placeSelection(doc, sel, 100, 50)).toBe(true)

    const box = D.boundsOfSelection(doc, sel)!
    near(box.minX, 100)
    near(box.minY, 50)
    near(box.maxX - box.minX, 30)
    near(box.maxY - box.minY, 30)
  })

  it('places by the corner, not the centre', () => {
    const doc = D.createDoc()
    const sel = square(doc, 0, 0, 40)
    D.placeSelection(doc, sel, 0, 0)
    const box = D.boundsOfSelection(doc, sel)!
    near(box.minX, 0)
    near(box.maxX, 40)
    // Placing at the origin leaves a part that already starts at the origin alone.
    expect(box.minY).toBe(0)
  })

  it('moves a lone marker point', () => {
    const doc = D.createDoc()
    const point = D.addNode(doc, { x: 5, y: 5 })
    D.placeSelection(doc, { nodes: new Set([point]), edges: new Set() }, 2.5, -1)
    near(doc.nodes[point].x, 2.5)
    near(doc.nodes[point].y, -1)
  })

  it('leaves everything alone with nothing selected', () => {
    const doc = D.createDoc()
    const point = D.addNode(doc, { x: 5, y: 5 })
    expect(D.placeSelection(doc, { nodes: new Set(), edges: new Set() }, 100, 100)).toBe(false)
    near(doc.nodes[point].x, 5)
    near(doc.nodes[point].y, 5)
  })

  it('ignores nodes that are not part of the selection', () => {
    const doc = D.createDoc()
    const sel = square(doc, 0, 0, 10)
    const bystander = D.addNode(doc, { x: 500, y: 500 })
    D.placeSelection(doc, sel, 0, 0)
    near(doc.nodes[bystander].x, 500)
    near(doc.nodes[bystander].y, 500)
  })
})

describe('aligning and centring', () => {
  const square = (doc: ReturnType<typeof D.createDoc>, x: number, y: number, side: number) => {
    const a = D.addNode(doc, { x, y })
    const b = D.addNode(doc, { x: x + side, y })
    const c = D.addNode(doc, { x: x + side, y: y + side })
    const d = D.addNode(doc, { x, y: y + side })
    const edges = [
      D.addEdge(doc, a, b, 0),
      D.addEdge(doc, b, c, 0),
      D.addEdge(doc, c, d, 0),
      D.addEdge(doc, d, a, 0),
    ]
    return { nodes: new Set([a, b, c, d]), edges: new Set(edges) }
  }

  const twoSquares = () => {
    const doc = D.createDoc()
    const one = square(doc, 0, 0, 10)
    const two = square(doc, 30, 20, 10)
    const sel = {
      nodes: new Set([...one.nodes, ...two.nodes]),
      edges: new Set([...one.edges, ...two.edges]),
    }
    return { doc, one, two, sel }
  }

  it('finds the separate pieces in a selection', () => {
    const { doc, sel } = twoSquares()
    expect(D.selectionParts(doc, sel)).toHaveLength(2)

    // Welded together, the same nodes are one piece.
    const single = D.createDoc()
    const only = square(single, 0, 0, 10)
    expect(D.selectionParts(single, only)).toHaveLength(1)
  })

  it('lines up left edges, leaving the other axis alone', () => {
    const { doc, sel, two } = twoSquares()
    expect(D.alignSelection(doc, sel, 'left')).toBe(1)

    const all = D.boundsOfSelection(doc, sel)!
    const second = D.boundsOfNodes(doc, two.nodes)!
    near(second.minX, all.minX)
    near(all.minX, 0)
    // Only the second square moved, and only sideways.
    near(second.minY, 20)
  })

  it('lines up top edges in y-up terms', () => {
    const { doc, sel, two } = twoSquares()
    D.alignSelection(doc, sel, 'top')
    const all = D.boundsOfSelection(doc, sel)!
    const second = D.boundsOfNodes(doc, two.nodes)!
    near(second.maxY, all.maxY)
    near(all.maxY, 30)
  })

  it('aligns centres rather than edges', () => {
    const { doc, sel, one, two } = twoSquares()
    D.alignSelection(doc, sel, 'centreY')
    const a = D.boundsOfNodes(doc, one.nodes)!
    const b = D.boundsOfNodes(doc, two.nodes)!
    near((a.minY + a.maxY) / 2, (b.minY + b.maxY) / 2)
  })

  it('moves nothing when it is already aligned', () => {
    const { doc, sel } = twoSquares()
    D.alignSelection(doc, sel, 'left')
    expect(D.alignSelection(doc, sel, 'left')).toBe(0)
  })

  it('evens the gaps in a row, keeping the two ends put', () => {
    const doc = D.createDoc()
    const a = square(doc, 0, 0, 10)
    const b = square(doc, 15, 0, 30)
    const c = square(doc, 60, 0, 8)
    const sel = {
      nodes: new Set([...a.nodes, ...b.nodes, ...c.nodes]),
      edges: new Set([...a.edges, ...b.edges, ...c.edges]),
    }

    const plan = D.spreadPlan(doc, sel)!
    expect(plan.axis).toBe('x')
    expect(plan.parts).toBe(3)
    // Span 0..68, pieces 10 + 30 + 8 = 48, so 20 mm of air split two ways.
    near(plan.gap, 10)

    D.spreadEvenly(doc, sel)
    const ba = D.boundsOfNodes(doc, a.nodes)!
    const bb = D.boundsOfNodes(doc, b.nodes)!
    const bc = D.boundsOfNodes(doc, c.nodes)!

    near(ba.minX, 0) // the first end stays
    near(bc.maxX, 68) // the last end stays
    near(bb.minX, 20)
    near(ba.maxX + 10, bb.minX)
    near(bb.maxX + 10, bc.minX)
    // Nothing moves vertically.
    near(bb.minY, 0)
  })

  it('spreads a column up the page when the pieces are stacked', () => {
    const doc = D.createDoc()
    const a = square(doc, 0, 0, 10)
    const b = square(doc, 0, 12, 10)
    const c = square(doc, 0, 40, 10)
    const sel = {
      nodes: new Set([...a.nodes, ...b.nodes, ...c.nodes]),
      edges: new Set([...a.edges, ...b.edges, ...c.edges]),
    }

    const plan = D.spreadPlan(doc, sel)!
    expect(plan.axis).toBe('y')
    near(plan.gap, 10)

    D.spreadEvenly(doc, sel)
    near(D.boundsOfNodes(doc, b.nodes)!.minY, 20)
    near(D.boundsOfNodes(doc, c.nodes)!.minY, 40)
    near(D.boundsOfNodes(doc, b.nodes)!.minX, 0)
  })

  it('reports a negative gap when the pieces cannot fit the span', () => {
    // Three 30 mm squares overlapping within a 50 mm span: 90 mm of piece in
    // 50 mm of room leaves -20 mm gaps, which is a real answer, not an error.
    const doc = D.createDoc()
    const a = square(doc, 0, 0, 30)
    const b = square(doc, 10, 0, 30)
    const c = square(doc, 20, 0, 30)
    const sel = {
      nodes: new Set([...a.nodes, ...b.nodes, ...c.nodes]),
      edges: new Set([...a.edges, ...b.edges, ...c.edges]),
    }

    const plan = D.spreadPlan(doc, sel)!
    near(plan.gap, -20)

    D.spreadEvenly(doc, sel)
    // They end up evenly overlapped: each piece 30 wide, pitched 10 apart.
    near(D.boundsOfNodes(doc, a.nodes)!.minX, 0)
    near(D.boundsOfNodes(doc, b.nodes)!.minX, 10)
    near(D.boundsOfNodes(doc, c.nodes)!.minX, 20)
  })

  it('lays a row out at a typed gap, leaving the first piece put', () => {
    const doc = D.createDoc()
    const a = square(doc, 0, 0, 10)
    const b = square(doc, 40, 0, 20)
    const c = square(doc, 100, 0, 10)
    const sel = {
      nodes: new Set([...a.nodes, ...b.nodes, ...c.nodes]),
      edges: new Set([...a.edges, ...b.edges, ...c.edges]),
    }

    const plan = D.spreadPlan(doc, sel, 5)!
    expect(plan.typed).toBe(true)
    near(plan.gap, 5)

    D.spreadEvenly(doc, sel, 5)
    const ba = D.boundsOfNodes(doc, a.nodes)!
    const bb = D.boundsOfNodes(doc, b.nodes)!
    const bc = D.boundsOfNodes(doc, c.nodes)!

    near(ba.minX, 0) // the first piece stays where it was put
    near(bb.minX, 15) // 10 wide + 5 gap
    near(bb.maxX, 35)
    near(bc.minX, 40) // 20 wide + 5 gap
  })

  it('accepts a zero gap, which butts the pieces together', () => {
    const doc = D.createDoc()
    const a = square(doc, 0, 0, 10)
    const b = square(doc, 50, 0, 10)
    const c = square(doc, 90, 0, 10)
    const sel = {
      nodes: new Set([...a.nodes, ...b.nodes, ...c.nodes]),
      edges: new Set([...a.edges, ...b.edges, ...c.edges]),
    }

    D.spreadEvenly(doc, sel, 0)
    near(D.boundsOfNodes(doc, b.nodes)!.minX, 10)
    near(D.boundsOfNodes(doc, c.nodes)!.minX, 20)
  })

  it('grows the row past its old extent when the typed gap is bigger', () => {
    const doc = D.createDoc()
    const a = square(doc, 0, 0, 10)
    const b = square(doc, 20, 0, 10)
    const c = square(doc, 40, 0, 10)
    const sel = {
      nodes: new Set([...a.nodes, ...b.nodes, ...c.nodes]),
      edges: new Set([...a.edges, ...b.edges, ...c.edges]),
    }

    // The row as it stands spans 0..50 with 10 mm gaps; ask for 25 instead.
    // 30 mm of pieces plus two 25 mm gaps makes the row 80 mm long.
    D.spreadEvenly(doc, sel, 25)
    const all = D.boundsOfSelection(doc, sel)!
    near(all.minX, 0)
    near(all.maxX, 80)
  })

  it('measures a typed gap on the drawn outline, not on the node box', () => {
    const doc = D.createDoc()
    // One bulged edge bows 5 mm past the line its two nodes sit on: the plain
    // node box has no width at all, the outline has 5 mm.
    const bow = (x: number) => {
      const a = D.addNode(doc, { x, y: 0 })
      const b = D.addNode(doc, { x, y: 10 })
      const id = D.addEdge(doc, a, b, 1)
      return { nodes: new Set([a, b]), edges: new Set([id]) }
    }
    const p = bow(0)
    const q = bow(40)
    const r = bow(80)
    const sel = {
      nodes: new Set([...p.nodes, ...q.nodes, ...r.nodes]),
      edges: new Set([...p.edges, ...q.edges, ...r.edges]),
    }

    near(D.outlineBounds(doc, p.nodes)!.maxX, 5)
    near(D.boundsOfNodes(doc, p.nodes)!.minX, D.boundsOfNodes(doc, p.nodes)!.maxX)

    D.spreadEvenly(doc, sel, 5)
    const boxes = [p, q, r].map((part) => D.outlineBounds(doc, part.nodes)!)
    near(boxes[1].minX - boxes[0].maxX, 5)
    near(boxes[2].minX - boxes[1].maxX, 5)
    // The chords follow the arcs, so the nodes end up 10 mm apart, not 5.
    near(D.boundsOfNodes(doc, q.nodes)!.minX - D.boundsOfNodes(doc, p.nodes)!.minX, 10)
  })

  it('places a bulged piece by the corner of its arc', () => {
    const doc = D.createDoc()
    const a = D.addNode(doc, { x: 0, y: 0 })
    const b = D.addNode(doc, { x: 0, y: 10 })
    const id = D.addEdge(doc, a, b, -1)
    const part = { nodes: new Set([a, b]), edges: new Set([id]) }

    near(D.outlineBounds(doc, part.nodes)!.minX, -5)
    expect(D.placeSelection(doc, part, 0, 0)).toBe(true)
    near(D.outlineBounds(doc, part.nodes)!.minX, 0)
    near(doc.nodes[a].x, 5)
  })

  it('needs three pieces to spread, and does nothing when already even', () => {
    const doc = D.createDoc()
    const a = square(doc, 0, 0, 10)
    const b = square(doc, 20, 0, 10)
    const two = {
      nodes: new Set([...a.nodes, ...b.nodes]),
      edges: new Set([...a.edges, ...b.edges]),
    }
    expect(D.spreadPlan(doc, two)).toBeNull()

    const c = square(doc, 40, 0, 10)
    const three = {
      nodes: new Set([...a.nodes, ...b.nodes, ...c.nodes]),
      edges: new Set([...a.edges, ...b.edges, ...c.edges]),
    }
    const plan = D.spreadPlan(doc, three)!
    near(plan.gap, 10)
    expect(plan.moves).toHaveLength(0)
    expect(D.spreadEvenly(doc, three)).toBe(0)
  })

  it('centres the selection on the board, not on the paper', () => {
    const doc = D.createDoc()
    D.setFrame(doc, 100, 60)
    const part = square(doc, 0, 0, 20)
    expect(D.centreSelectionOnFrame(doc, part)).toBe(true)

    const box = D.boundsOfSelection(doc, part)!
    near((box.minX + box.maxX) / 2, 50)
    near((box.minY + box.maxY) / 2, 30)
    // Centring twice is a no-op.
    expect(D.centreSelectionOnFrame(doc, part)).toBe(false)
  })

  it('has nothing to centre on without a board', () => {
    const doc = D.createDoc()
    const part = square(doc, 0, 0, 20)
    expect(D.centreSelectionOnFrame(doc, part)).toBe(false)
    near(D.boundsOfNodes(doc, part.nodes)!.minX, 0)
  })
})

describe('copy and clipboard', () => {
  it('duplicates without touching the original', () => {
    const doc = D.createDoc()
    const a = D.addNode(doc, { x: 0, y: 0 })
    const b = D.addNode(doc, { x: 10, y: 0 })
    const id = D.addEdge(doc, a, b, 0)
    const sel = { nodes: new Set([a, b]), edges: new Set([id]) }
    D.copySelection(doc, sel, 5, 5)
    expect(Object.keys(doc.nodes)).toHaveLength(4)
    expect(Object.keys(doc.edges)).toHaveLength(2)
  })

  it('round-trips a selection through the clipboard recipe', () => {
    const doc = D.createDoc()
    D.buildRecipe(doc, circleRecipe(0, 0, 5))
    const sel = {
      nodes: new Set(Object.keys(doc.nodes)),
      edges: new Set(Object.keys(doc.edges)),
    }
    const recipe = selectionToRecipe(doc, sel)
    expect(recipe).not.toBeNull()
    expect(recipe!.edges).toHaveLength(2)

    const target = D.createDoc()
    D.buildRecipe(target, recipe!, 0)
    expect(Object.keys(target.nodes)).toHaveLength(2)
    expect(Object.keys(target.edges)).toHaveLength(2)
    const radius = arcInfo(
      target.nodes[Object.keys(target.nodes)[0]],
      target.nodes[Object.keys(target.nodes)[1]],
      Object.values(target.edges)[0].bulge,
    )!.radius
    near(radius, 5)
  })

  it('deletes orphaned nodes but keeps marker points', () => {
    const doc = D.createDoc()
    const a = D.addNode(doc, { x: 0, y: 0 })
    const b = D.addNode(doc, { x: 10, y: 0 })
    const id = D.addEdge(doc, a, b, 0)
    const marker = D.addNode(doc, { x: 50, y: 50 })
    const sel = { nodes: new Set<string>(), edges: new Set([id]) }
    D.deleteSelection(doc, sel)
    expect(doc.nodes[marker]).toBeDefined()
    expect(Object.keys(doc.nodes)).toHaveLength(1)
  })
})

describe('board frame', () => {
  it('starts with its corner at the origin on an empty drawing', () => {
    const doc = D.createDoc()
    const frame = D.setFrame(doc, 110, 35)
    expect(frame).toEqual({ x: 0, y: 0, width: 110, height: 35 })
  })

  it('centres on existing geometry, and keeps its centre when resized', () => {
    const doc = D.createDoc()
    D.buildRecipe(doc, D.rectRecipe(100, 100, 200, 140))
    const frame = D.setFrame(doc, 200, 100)
    near(frame.x + frame.width / 2, 150)
    near(frame.y + frame.height / 2, 120)

    const resized = D.setFrame(doc, 300, 120)
    near(resized.x + resized.width / 2, 150)
    near(resized.y + resized.height / 2, 120)
    near(resized.width, 300)
  })

  it('mirrors a half about the board centre line into a closed outline', () => {
    const doc = D.createDoc()
    D.setFrame(doc, 110, 35)
    // Left half of the plaque, built up to the centre line at x = 55.
    const top = D.addNode(doc, { x: 55, y: 35 })
    const shoulder = D.addNode(doc, { x: 17.5, y: 35 })
    const belly = D.addNode(doc, { x: 17.5, y: 0 })
    const bottom = D.addNode(doc, { x: 55, y: 0 })
    D.addEdge(doc, top, shoulder, 0)
    D.addEdge(doc, shoulder, belly, 1)
    D.addEdge(doc, belly, bottom, 0)

    const sel = {
      nodes: new Set([top, shoulder, belly, bottom]),
      edges: new Set(Object.keys(doc.edges)),
    }
    D.mirrorCopyAbout(doc, sel, 'h', 55, 0)

    expect(Object.keys(doc.nodes)).toHaveLength(6)
    expect(Object.keys(doc.edges)).toHaveLength(6)
    // Only the two centre-line nodes exist at x = 55: the seam is welded.
    expect(Object.values(doc.nodes).filter((n) => Math.abs(n.x - 55) < 1e-9)).toHaveLength(2)

    const deg = new Map<string, number>()
    for (const e of Object.values(doc.edges)) {
      deg.set(e.a, (deg.get(e.a) ?? 0) + 1)
      deg.set(e.b, (deg.get(e.b) ?? 0) + 1)
    }
    expect([...deg.values()].every((d) => d === 2)).toBe(true) // closed loop

    // The semicircular ends reach the board edges, so the finished part is
    // exactly the board's 110 mm width.
    const b = D.docBounds(doc)!
    near(b.minX, 0, 1e-6)
    near(b.maxX, 110, 1e-6)
    near(b.minY, 0, 1e-6)
    near(b.maxY, 35, 1e-6)
  })

  it('pushes the mirrored copy away from the centre when a gap is set', () => {
    const doc = D.createDoc()
    D.setFrame(doc, 110, 35)
    const a = D.addNode(doc, { x: 55, y: 0 })
    const b = D.addNode(doc, { x: 20, y: 0 })
    D.addEdge(doc, a, b, 0)
    const sel = { nodes: new Set([a, b]), edges: new Set(Object.keys(doc.edges)) }

    D.mirrorCopyAbout(doc, sel, 'h', 55, 10)
    expect(Object.keys(doc.nodes)).toHaveLength(4) // nothing welded
    const xs = Object.values(doc.nodes).map((n) => n.x).sort((p, q) => p - q)
    near(xs[0], 20)
    near(xs[1], 55)
    near(xs[2], 65) // 55 mirrored to 55, plus the 10 mm gap
    near(xs[3], 100) // 20 mirrored to 90, plus the gap
  })

  it('mirrors a right-hand half to the left', () => {
    const doc = D.createDoc()
    const axis = 55
    const a = D.addNode(doc, { x: 55, y: 0 })
    const b = D.addNode(doc, { x: 90, y: 0 })
    D.addEdge(doc, a, b, 0)
    const sel = { nodes: new Set([a, b]), edges: new Set(Object.keys(doc.edges)) }
    D.mirrorCopyAbout(doc, sel, 'h', axis, 0)

    const xs = Object.values(doc.nodes).map((n) => n.x).sort((p, q) => p - q)
    expect(Object.keys(doc.nodes)).toHaveLength(3)
    near(xs[0], 20) // 90 mirrored about 55
  })

  it('snaps to board corners and the board centre', () => {
    const doc = D.createDoc()
    D.setFrame(doc, 100, 50)

    const corner = snap(doc, { x: 0.2, y: -0.1 }, 1, 5)
    expect(corner.kind).toBe('frame')
    near(corner.x, 0)
    near(corner.y, 0)

    const centre = snap(doc, { x: 50.3, y: 25.2 }, 1, null)
    expect(centre.kind).toBe('frame')
    near(centre.x, 50)
    near(centre.y, 25)
  })

  it('keeps the board out of SVG and DXF exports', () => {
    const doc = D.createDoc()
    D.setFrame(doc, 500, 400)
    const a = D.addNode(doc, { x: 0, y: 0 })
    const b = D.addNode(doc, { x: 1, y: 0 })
    D.addEdge(doc, a, b, 0)

    const svg = toSVG(doc, { padding: 2 })
    expect(svg).toContain('width="5mm"') // 1 mm of geometry + 2 mm padding each side
    expect(toDXF(doc)).not.toContain('500')
  })

  it('keeps the cutter settings in the project file', () => {
    const doc = D.createDoc('kerfed')
    doc.kerf = { diameter: 6.35, mode: 'auto', relief: 'dogbone' }
    const back = parseJSON(toJSON(doc))
    expect(back.kerf).toEqual({ diameter: 6.35, mode: 'auto', relief: 'dogbone' })

    // Nonsense in the file must not produce a broken cut path.
    const bad = parseJSON(JSON.stringify({ ...doc, kerf: { diameter: -1, mode: 'sideways' } }))
    expect(bad.kerf).toBeNull()
  })

  it('round-trips the board through the project file', () => {
    const doc = D.createDoc('boarded')
    D.setFrame(doc, 300, 200)
    const back = parseJSON(toJSON(doc))
    expect(back.frame).not.toBeNull()
    expect(back.frame!.width).toBe(300)
    expect(back.frame!.height).toBe(200)
  })
})

describe('cutter compensation', () => {
  const outlineOf = (contour: { points: Vec[]; edges: { a: number; b: number; bulge: number }[] }): Vec[] =>
    contour.edges.flatMap((e) => sampleEdge(contour.points[e.a], contour.points[e.b], e.bulge, 16))

  const rectangle = (doc: ReturnType<typeof D.createDoc>, w: number, h: number) => {
    const a = D.addNode(doc, { x: 0, y: 0 })
    const b = D.addNode(doc, { x: w, y: 0 })
    const c = D.addNode(doc, { x: w, y: h })
    const d = D.addNode(doc, { x: 0, y: h })
    D.addEdge(doc, a, b, 0)
    D.addEdge(doc, b, c, 0)
    D.addEdge(doc, c, d, 0)
    D.addEdge(doc, d, a, 0)
  }

  it('runs the cutter outside a part at half its diameter', () => {
    const doc = D.createDoc()
    rectangle(doc, 100, 50)
    const result = offsetContours(doc, { diameter: 6, mode: 'outside' })

    expect(result.contours).toHaveLength(1)
    expect(result.openChains).toBe(0)

    // Every point of the cut path must sit a radius away from the drawn outline,
    // corners included — that is the definition of the path the bit travels.
    const corners = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 50 },
      { x: 0, y: 50 },
    ]
    const wall = (p: Vec): number => {
      let best = Infinity
      for (let i = 0; i < corners.length; i++) {
        const a = corners[i]
        const b = corners[(i + 1) % corners.length]
        const dx = b.x - a.x
        const dy = b.y - a.y
        const lenSq = dx * dx + dy * dy
        const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq))
        best = Math.min(best, Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t)))
      }
      return best
    }

    const pts = outlineOf(result.contours[0])
    expect(pts.every((p) => Math.abs(wall(p) - 3) < 0.03)).toBe(true)

    const xs = pts.map((p) => p.x)
    const ys = pts.map((p) => p.y)
    expect(Math.min(...xs)).toBeCloseTo(-3, 1)
    expect(Math.max(...xs)).toBeCloseTo(103, 1)
    expect(Math.min(...ys)).toBeCloseTo(-3, 1)
    expect(Math.max(...ys)).toBeCloseTo(53, 1)
  })

  it('keeps a circle a circle', () => {
    const doc = D.createDoc()
    D.buildRecipe(doc, circleRecipe(0, 0, 20))
    const result = offsetContours(doc, { diameter: 4, mode: 'outside' })

    expect(result.contours).toHaveLength(1)
    const pts = outlineOf(result.contours[0])
    for (const p of pts) expect(Math.hypot(p.x, p.y)).toBeCloseTo(22, 1)
  })

  it('cuts inside the drawn line when asked', () => {
    const doc = D.createDoc()
    rectangle(doc, 100, 50)
    const result = offsetContours(doc, { diameter: 6, mode: 'inside' })

    const pts = outlineOf(result.contours[0])
    const xs = pts.map((p) => p.x)
    expect(Math.min(...xs)).toBeCloseTo(3, 1)
    expect(Math.max(...xs)).toBeCloseTo(97, 1)
  })

  it('puts a hole on the other side of the line in automatic mode', () => {
    const doc = D.createDoc()
    rectangle(doc, 100, 100)
    D.buildRecipe(doc, circleRecipe(50, 50, 10))
    const result = offsetContours(doc, { diameter: 6, mode: 'auto' })

    expect(result.contours).toHaveLength(2)
    const hole = result.contours.find((c) => c.depth === 1)!
    expect(hole.side).toBe(-1)
    for (const p of outlineOf(hole)) expect(Math.hypot(p.x - 50, p.y - 50)).toBeCloseTo(7, 1)
  })

  it('follows a capsule whose round ends bulge past its nodes', () => {
    // The worked example: two semicircular ends, and the walk crosses each arc
    // in a different direction relative to how it was drawn.
    const doc = D.createDoc()
    const topLeft = D.addNode(doc, { x: 55, y: 35 })
    const corner = D.addNode(doc, { x: 17.5, y: 35 })
    const lowCorner = D.addNode(doc, { x: 17.5, y: 0 })
    const middle = D.addNode(doc, { x: 55, y: 0 })
    const rightLow = D.addNode(doc, { x: 92.5, y: 0 })
    const rightTop = D.addNode(doc, { x: 92.5, y: 35 })

    D.addEdge(doc, topLeft, corner, 0)
    D.addEdge(doc, corner, lowCorner, 1)
    D.addEdge(doc, lowCorner, middle, 0)
    D.addEdge(doc, topLeft, rightTop, 0)
    D.addEdge(doc, rightTop, rightLow, -1)
    D.addEdge(doc, rightLow, middle, 0)

    const result = offsetContours(doc, { diameter: 6, mode: 'outside' })
    expect(result.contours).toHaveLength(1)
    expect(result.collapsed).toBe(0)

    const pts = outlineOf(result.contours[0])
    const xs = pts.map((p) => p.x)
    const ys = pts.map((p) => p.y)
    // 110 wide × 35 tall out to 116 × 41: half a bit all the way round.
    expect(Math.min(...xs)).toBeCloseTo(-3, 1)
    expect(Math.max(...xs)).toBeCloseTo(113, 1)
    expect(Math.min(...ys)).toBeCloseTo(-3, 1)
    expect(Math.max(...ys)).toBeCloseTo(38, 1)
  })

  it('reports a shape too small for the cutter instead of folding it', () => {
    const doc = D.createDoc()
    rectangle(doc, 10, 10)
    const result = offsetContours(doc, { diameter: 30, mode: 'inside' })

    expect(result.contours).toHaveLength(0)
    expect(result.collapsed).toBe(1)
  })

  it('leaves open contours alone and says how many', () => {
    const doc = D.createDoc()
    const a = D.addNode(doc, { x: 0, y: 0 })
    const b = D.addNode(doc, { x: 50, y: 0 })
    D.addEdge(doc, a, b, 0)

    const result = offsetContours(doc, { diameter: 6, mode: 'outside' })
    expect(result.contours).toHaveLength(0)
    expect(result.openChains).toBe(1)
  })
})

describe('saved shapes', () => {
  it('normalises a piece to its own corner and measures the drawn outline', () => {
    const doc = D.createDoc()
    const a = D.addNode(doc, { x: 10, y: 5 })
    const b = D.addNode(doc, { x: 110, y: 5 })
    const bottom = D.addEdge(doc, a, b, 0)
    const c = D.addNode(doc, { x: 110, y: 25 })
    const side = D.addEdge(doc, b, c, 1) // bows 10 mm past the chord
    const sel = { nodes: new Set([a, b, c]), edges: new Set([bottom, side]) }

    const shape = shapeFromRecipe(selectionToRecipe(doc, sel)!)!
    near(shape.points[0].x, 0)
    near(shape.points[0].y, 0)
    near(shape.width, 110) // 100 mm of nodes plus the 10 mm bulge
    near(shape.height, 20)
  })

  it('drops at the requested longest side, corner on the point you clicked', () => {
    const shape = {
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 20 },
      ],
      edges: [
        { a: 0, b: 1, bulge: 0 },
        { a: 1, b: 2, bulge: -0.5 },
      ],
      width: 100,
      height: 20,
    }

    const recipe = shapeRecipe(shape, { x: 50, y: 10 }, 25)
    near(recipe.points[0].x, 50)
    near(recipe.points[0].y, 10)
    near(recipe.points[1].x, 75) // 25 mm long
    near(recipe.points[2].y, 15) // 5 mm tall, same proportions
    near(recipe.edges[1].bulge, -0.5)
  })

  it('keeps a shape usable when it measures nothing', () => {
    const shape = { points: [{ x: 0, y: 0 }], edges: [], width: 0, height: 0 }
    const recipe = shapeRecipe(shape, { x: 7, y: 9 }, 40)
    expect(recipe.points).toHaveLength(1)
    near(recipe.points[0].x, 7)
    near(recipe.points[0].y, 9)
  })
})

describe('reference image', () => {
  const DATA_URL = 'data:image/jpeg;base64,AAAA'

  it('fits inside the board, centred, keeping its aspect', () => {
    const doc = D.createDoc()
    D.setFrame(doc, 300, 200)
    const img = D.placeImage(doc, DATA_URL, 2) // 2:1 landscape

    near(img.width, 270) // 90% of the board width is the limit
    near(img.height, 135)
    near(img.x + img.width / 2, 150)
    near(img.y + img.height / 2, 100)
  })

  it('fits a tall image by height instead', () => {
    const doc = D.createDoc()
    D.setFrame(doc, 300, 200)
    const img = D.placeImage(doc, DATA_URL, 0.5)
    near(img.height, 180)
    near(img.width, 90)
    near(img.y + img.height / 2, 100)
  })

  it('scales to a typed real-world width around its own centre', () => {
    const doc = D.createDoc()
    D.setFrame(doc, 300, 200)
    const img = D.placeImage(doc, DATA_URL, 2)
    const cx = img.x + img.width / 2
    const cy = img.y + img.height / 2

    D.scaleImageToWidth(doc, 100)
    near(doc.image!.width, 100)
    near(doc.image!.height, 50)
    near(doc.image!.x + doc.image!.width / 2, cx)
    near(doc.image!.y + doc.image!.height / 2, cy)
  })

  it('sizes by height, locked, and stretches when the lock is off', () => {
    const doc = D.createDoc()
    D.setFrame(doc, 300, 200)
    D.placeImage(doc, DATA_URL, 2) // 2:1 landscape

    // Locked: a typed height carries the width with it.
    D.scaleImage(doc, { height: 120 }, true)
    near(doc.image!.height, 120)
    near(doc.image!.width, 240)

    // Unlocked: one side moves, the other stays, and the picture stretches.
    D.scaleImage(doc, { height: 60 }, false)
    near(doc.image!.height, 60)
    near(doc.image!.width, 240)
    D.scaleImage(doc, { width: 300 }, false)
    near(doc.image!.width, 300)
    near(doc.image!.height, 60)
  })

  it('frames the view on the image when there is no board or geometry', () => {
    const doc = D.createDoc()
    D.placeImage(doc, DATA_URL, 1)
    const b = D.viewBounds(doc)!
    near(b.maxX - b.minX, 200)
    near(b.maxY - b.minY, 200)
  })

  it('round-trips through the project file', () => {
    const doc = D.createDoc('traced')
    D.placeImage(doc, DATA_URL, 1.5)
    doc.image!.opacity = 0.3
    const back = parseJSON(toJSON(doc))
    expect(back.image).not.toBeNull()
    expect(back.image!.dataUrl).toBe(DATA_URL)
    expect(back.image!.opacity).toBeCloseTo(0.3, 6)
    expect(back.image!.visible).toBe(true)
  })

  it('stays out of SVG and DXF output', () => {
    const doc = D.createDoc()
    D.placeImage(doc, DATA_URL, 1)
    const a = D.addNode(doc, { x: 0, y: 0 })
    const b = D.addNode(doc, { x: 10, y: 0 })
    D.addEdge(doc, a, b, 0)

    expect(toSVG(doc, { padding: 2 })).toContain('width="14mm"')
    expect(toDXF(doc)).not.toContain('data:image')
  })
})

describe('export', () => {
  it('writes DXF lines and ARCs, never splines', () => {
    const doc = D.createDoc()
    const a = D.addNode(doc, { x: 0, y: 0 })
    const b = D.addNode(doc, { x: 10, y: 0 })
    D.addEdge(doc, a, b, 0)
    D.buildRecipe(doc, circleRecipe(30, 0, 5))

    const dxf = toDXF(doc)
    expect(dxf).toContain('AC1009')
    expect(dxf).toContain('LINE')
    expect(dxf.match(/^ARC$/gm)).toHaveLength(2)
    expect(dxf).not.toContain('SPLINE')
    expect(dxf.trimEnd().endsWith('EOF')).toBe(true)
    expect(dxf).toContain('POINTS') // layer table declares the marker layer
  })

  it('writes an inch file in inches, declared and in the coordinates', () => {
    const doc = D.createDoc()
    D.buildRecipe(doc, D.rectRecipe(0, 0, 100, 50))

    const mm = toDXF(doc)
    expect(mm).toContain('$INSUNITS')
    expect(mm.split('\n')[mm.split('\n').indexOf('$INSUNITS') + 2]).toBe('4')

    const inch = toDXF(doc, { units: 'in' })
    const lines = inch.split('\n')
    // Declared as inches...
    expect(lines[lines.indexOf('$INSUNITS') + 2]).toBe('1')
    expect(lines[lines.indexOf('$MEASUREMENT') + 2]).toBe('0')
    // ...and 100 mm written as 3.937 in, so a reader that assumes inches agrees.
    expect(inch).toContain('3.937')
    expect(inch).not.toContain('\n100\n')
    // The layer names carry the depth in the same unit.
    expect(inch).toContain('OUTSIDE 0.2362in')
  })

  it('puts the drawing’s lower-left corner at 0,0, so nothing is negative', () => {
    const doc = D.createDoc()
    // Drawn around the origin, as a part on a centred board usually is.
    D.buildRecipe(doc, D.rectRecipe(-50, -25, 50, 25))

    const coords = (text: string): number[] => {
      const lines = text.split('\n')
      const found: number[] = []
      for (let i = 0; i + 1 < lines.length; i += 2) {
        const code = Number(lines[i])
        if (code === 10 || code === 20 || code === 11 || code === 21 || code === 40) {
          found.push(Number(lines[i + 1]))
        }
      }
      return found
    }

    const corner = coords(toDXF(doc))
    expect(corner.length).toBeGreaterThan(0)
    expect(Math.min(...corner)).toBe(0)
    expect(Math.max(...corner)).toBe(100)

    // The old behaviour is still available for a CAM being told exactly where to go.
    const drawn = coords(toDXF(doc, { origin: 'drawn' }))
    expect(Math.min(...drawn)).toBe(-50)
  })

  it('reads its own inch file back at the size it was drawn', () => {
    const doc = D.createDoc()
    D.buildRecipe(doc, D.rectRecipe(0, 0, 254, 127))
    const back = importGeometry(toDXF(doc, { units: 'in' }))
    expect(back).not.toBeNull()
    const xs: number[] = []
    const ys: number[] = []
    for (const shape of back!.shapes) {
      for (const p of shape.points) {
        xs.push(p.x)
        ys.push(p.y)
      }
    }
    // 254 mm is exactly 10 in, so the round trip has to land back on 254.
    near(Math.max(...xs) - Math.min(...xs), 254, 1e-6)
    near(Math.max(...ys) - Math.min(...ys), 127, 1e-6)
  })

  it('emits CCW angles for a mirrored arc', () => {
    const doc = D.createDoc()
    const a = D.addNode(doc, { x: 0, y: 0 })
    const b = D.addNode(doc, { x: 10, y: 0 })
    D.addEdge(doc, a, b, -1) // clockwise sweep: angles must be swapped

    const dxf = toDXF(doc)
    const lines = dxf.split('\n')
    const startIdx = lines.indexOf('50')
    const endIdx = lines.indexOf('51')
    expect(lines[startIdx + 1]).toBe('0')
    expect(lines[endIdx + 1]).toBe('180')
  })

  it('flips the SVG sweep flag so a round end stays outside the part', () => {
    const doc = D.createDoc()
    const a = D.addNode(doc, { x: 0, y: 0 })
    const b = D.addNode(doc, { x: 0, y: 10 })
    D.addEdge(doc, a, b, 1) // CCW, so the arc bows to +x, clear of the chord
    near(edgePointAt({ x: 0, y: 0 }, { x: 0, y: 10 }, 1, 0.5).x, 5)

    // SVG's y axis points down, so the same bow has to be drawn with the other
    // sweep flag; flag 1 turns a round end inside out.
    expect(toSVG(doc, { padding: 2 })).toContain('A 5 5 0 0 0')
  })

  it('sizes SVG in millimetres with a matching viewBox', () => {
    const doc = D.createDoc()
    D.buildRecipe(doc, circleRecipe(0, 0, 10))
    const svg = toSVG(doc, { padding: 2 })
    expect(svg).toContain('width="24mm"')
    expect(svg).toContain('height="24mm"')
    expect(svg).toContain('viewBox="0 0 24 24"')
    // Two half-circles: the y flip swaps the sweep flag, so both read 0.
    expect(svg.match(/A 10 10 0 0 0/g)).toHaveLength(2)
  })

  it('round-trips the native project format', () => {
    const doc = D.createDoc('test-plate')
    D.buildRecipe(doc, circleRecipe(1, 2, 3))
    const back = parseJSON(toJSON(doc))
    expect(back.name).toBe('test-plate')
    expect(Object.keys(back.nodes)).toHaveLength(2)
    expect(back.nextId).toBeGreaterThan(0)
    const [n0, n1] = Object.values(back.nodes)
    near(dist(n0, n1), 6)
  })
})

describe('cut path check', () => {
  const crossed = (doc: Parameters<typeof checkDrawing>[0]) => checkDrawing(doc)

  it('passes a plain rectangle', () => {
    const doc = D.createDoc()
    D.buildRecipe(doc, D.rectRecipe(0, 0, 40, 20))
    const check = crossed(doc)
    expect(check.contours).toBe(1)
    expect(check.issues).toHaveLength(0)
  })

  it('samples arcs, so a circle is one clear contour', () => {
    const doc = D.createDoc()
    D.buildRecipe(doc, circleRecipe(0, 0, 15))
    const check = crossed(doc)
    expect(check.contours).toBe(1)
    expect(check.issues).toHaveLength(0)
    // A full circle: the sampled path is about its circumference.
    near(check.length, Math.PI * 30, 0.5)
  })

  it('finds a contour that crosses itself', () => {
    const doc = D.createDoc()
    const a = D.addNode(doc, { x: 0, y: 0 })
    const b = D.addNode(doc, { x: 10, y: 10 })
    const c = D.addNode(doc, { x: 10, y: 0 })
    const d = D.addNode(doc, { x: 0, y: 10 })
    D.addEdge(doc, a, b)
    D.addEdge(doc, b, c)
    D.addEdge(doc, c, d)
    D.addEdge(doc, d, a)

    const check = crossed(doc)
    const self = check.issues.filter((issue) => issue.kind === 'self')
    expect(self.length).toBeGreaterThan(0)
    // The two long edges cross at the middle of the square.
    near(self[0].point.x, 5, 0.1)
    near(self[0].point.y, 5, 0.1)
  })

  it('leaves a stroke that crosses itself alone, but not one over a profile', () => {
    // Lettering is open strokes, and a glyph like & or X crosses itself by design:
    // the bit follows the line twice and no material changes hands.
    const doc = D.createDoc()
    const a = D.addNode(doc, { x: 0, y: 0 })
    const b = D.addNode(doc, { x: 10, y: 10 })
    const c = D.addNode(doc, { x: 10, y: 0 })
    D.addEdge(doc, a, b)
    D.addEdge(doc, b, c)
    expect(crossed(doc).issues).toHaveLength(0)

    // The same stroke laid over a closed outline is a real problem: it engraves
    // through the edge of the part.
    D.buildRecipe(doc, D.rectRecipe(-5, 4, 5, 6))
    const check = crossed(doc)
    expect(check.issues.length).toBeGreaterThan(0)
    expect(check.issues.some((issue) => issue.kind === 'collision')).toBe(true)
  })

  it('reports one contour running into another', () => {
    const doc = D.createDoc()
    D.buildRecipe(doc, D.rectRecipe(0, 0, 10, 10))
    D.buildRecipe(doc, D.rectRecipe(5, 5, 15, 15))

    const check = crossed(doc)
    expect(check.contours).toBe(2)
    expect(check.issues.length).toBeGreaterThan(0)
    expect(check.issues.every((issue) => issue.kind === 'collision')).toBe(true)
    for (const issue of check.issues) {
      expect(issue.point.x).toBeGreaterThanOrEqual(5 - 0.2)
      expect(issue.point.x).toBeLessThanOrEqual(10 + 0.2)
      expect(issue.point.y).toBeGreaterThanOrEqual(5 - 0.2)
      expect(issue.point.y).toBeLessThanOrEqual(10 + 0.2)
    }
  })

  it('does not mistake shapes welded at a node for a crossing', () => {
    const doc = D.createDoc()
    D.buildRecipe(doc, D.rectRecipe(0, 0, 10, 10), 0.01)
    D.buildRecipe(doc, D.rectRecipe(10, 0, 20, 10), 0.01)
    // The two right/left edges coincide; a shared wall is not a crossing.
    expect(crossed(doc).issues).toHaveLength(0)
  })

  it('checks the compensated path, not just the drawing', () => {
    const doc = D.createDoc()
    D.buildRecipe(doc, D.rectRecipe(0, 0, 10, 10))
    D.buildRecipe(doc, D.rectRecipe(11, 0, 21, 10))
    expect(crossed(doc).issues).toHaveLength(0)

    // A 4 mm bit runs each edge 2 mm out, closing the 1 mm gap — the parts now
    // overlap even though the drawing does not.
    const cut = cutDocument(doc, { diameter: 4, mode: 'outside' })
    expect(cut).not.toBeNull()
    const check = crossed(cut!.doc)
    expect(check.contours).toBe(2)
    expect(check.issues.length).toBeGreaterThan(0)
  })
})

describe('nudging colliding pieces apart', () => {
  const apply = (doc: Parameters<typeof collisionMoves>[0], moves: ReturnType<typeof collisionMoves>) => {
    for (const move of moves) {
      for (const id of move.nodes) {
        doc.nodes[id].x += move.dx
        doc.nodes[id].y += move.dy
      }
    }
  }

  it('clears two overlapping rectangles by the requested gap', () => {
    const doc = D.createDoc()
    const left = D.buildRecipe(doc, D.rectRecipe(0, 0, 10, 10))
    D.buildRecipe(doc, D.rectRecipe(8, 2, 18, 8))
    expect(checkDrawing(doc).issues.length).toBeGreaterThan(0)

    const moves = collisionMoves(doc, 3)
    expect(moves).toHaveLength(1)
    apply(doc, moves)
    expect(checkDrawing(doc).issues).toHaveLength(0)

    const a = D.boundsOfNodes(doc, left.nodes)!
    const right = D.boundsOfNodes(doc, [...Object.keys(doc.nodes)].filter((id) => !left.nodes.has(id)))!
    // The short way out is horizontally 2 mm of overlap plus 3 mm of gap.
    near(right.minX - a.maxX, 3, 1e-6)
  })

  it('says nothing when nothing is crossing', () => {
    const doc = D.createDoc()
    D.buildRecipe(doc, D.rectRecipe(0, 0, 10, 10))
    D.buildRecipe(doc, D.rectRecipe(20, 0, 30, 10))
    expect(collisionMoves(doc, 6)).toHaveLength(0)
  })

  it('moves a piece out of a hole rather than pulling the hole out of its part', () => {
    const doc = D.createDoc()
    D.buildRecipe(doc, D.rectRecipe(0, 0, 40, 40))
    const hole = D.buildRecipe(doc, circleRecipe(20, 20, 6))
    // A small piece sitting inside the part's material, crossing the hole ring.
    const piece = D.buildRecipe(doc, D.rectRecipe(18, 17, 26, 23))

    const moves = collisionMoves(doc, 2)
    expect(moves.length).toBeGreaterThan(0)
    const holeIds = [...hole.nodes]
    const pieceIds = [...piece.nodes]
    for (const move of moves) {
      for (const id of move.nodes) {
        expect(holeIds).not.toContain(id)
        expect(pieceIds).toContain(id)
      }
    }
  })

  it('moves the whole piece, not one edge of it', () => {
    const doc = D.createDoc()
    const piece = D.buildRecipe(doc, D.rectRecipe(0, 0, 10, 10))
    D.buildRecipe(doc, D.rectRecipe(9, 0, 20, 10))

    const before = new Map([...piece.nodes].map((id) => [id, { ...doc.nodes[id] }]))
    const moves = collisionMoves(doc, 2)
    apply(doc, moves)
    const shifts = [...piece.nodes].map((id) => doc.nodes[id].x - before.get(id)!.x)
    // Either the first piece moved as a body or it stayed; never half of it.
    expect(new Set(shifts.map((s) => s.toFixed(6))).size).toBe(1)
  })
})

describe('nudge clearance', () => {
  it('measures the way out from the far side when one span sits inside the other', () => {
    const doc = D.createDoc()
    D.buildRecipe(doc, D.rectRecipe(0, 0, 40, 20))
    const piece = D.buildRecipe(doc, D.rectRecipe(-2, 5, 6, 15))

    const moves = collisionMoves(doc, 4)
    for (const move of moves) {
      for (const id of move.nodes) {
        doc.nodes[id].x += move.dx
        doc.nodes[id].y += move.dy
      }
    }

    expect(checkDrawing(doc).issues).toHaveLength(0)
    const box = D.boundsOfNodes(doc, piece.nodes)!
    // The piece's own box was inside the base's vertical span, so the shallow
    // overlap reading would have left it only 2 mm clear; it leaves 4.
    near(box.maxX, -4, 1e-6)
  })
})

describe('engraving and the crossing check', () => {
  const stamped = (doc: Doc, recipe: ReturnType<typeof D.rectRecipe>) =>
    D.buildRecipe(doc, {
      points: recipe.points,
      edges: recipe.edges.map((edge) => ({ ...edge, engrave: true as const })),
    })

  it('leaves a letter alone when its own stroke runs through it', () => {
    // The Q's tail crosses the bowl it hangs from, and the O is a closed stroke.
    // Nothing is cut through, so nothing is reported.
    const doc = D.createDoc()
    stamped(doc, D.rectRecipe(0, 0, 10, 10))
    const a = D.addNode(doc, { x: -2, y: -2 })
    const b = D.addNode(doc, { x: 12, y: 12 })
    const tail = D.addSegment(doc, a, b)!
    doc.edges[tail].engrave = true

    expect(checkDrawing(doc).issues).toHaveLength(0)
  })

  it('still reports a letter engraved across a part that will be cut free', () => {
    const doc = D.createDoc()
    D.buildRecipe(doc, D.rectRecipe(0, 0, 100, 60))
    const a = D.addNode(doc, { x: -5, y: 30 })
    const b = D.addNode(doc, { x: 105, y: 30 })
    const stroke = D.addSegment(doc, a, b)!
    doc.edges[stroke].engrave = true

    expect(checkDrawing(doc).issues.length).toBeGreaterThan(0)
  })
})

describe('packing a row at an exact gap', () => {
  it('packs two pieces, which a spread cannot do', () => {
    const doc = D.createDoc()
    D.buildRecipe(doc, D.rectRecipe(0, 0, 10, 10))
    const second = D.buildRecipe(doc, D.rectRecipe(30, 0, 40, 10))

    const plan = packPlan(doc, { nodes: new Set(Object.keys(doc.nodes)), edges: new Set(Object.keys(doc.edges)) }, 5)
    expect(plan).not.toBeNull()
    expect(plan!.moves).toHaveLength(1)
    D.packSelection(doc, { nodes: new Set(Object.keys(doc.nodes)), edges: new Set(Object.keys(doc.edges)) }, 5)

    const box = D.boundsOfNodes(doc, second.nodes)!
    near(box.minX, 15)
  })

  it('lays a ragged row out at one spacing, anchored on the first piece', () => {
    const doc = D.createDoc()
    const parts = [
      D.buildRecipe(doc, D.rectRecipe(0, 0, 10, 10)),
      D.buildRecipe(doc, D.rectRecipe(30, 20, 34, 26)),
      D.buildRecipe(doc, D.rectRecipe(60, -5, 68, 3)),
    ]
    const sel = { nodes: new Set(Object.keys(doc.nodes)), edges: new Set(Object.keys(doc.edges)) }

    D.packSelection(doc, sel, 3)
    const boxes = parts.map((part) => D.outlineBounds(doc, part.nodes)!).sort((a, b) => a.minX - b.minX)
    near(boxes[0].minX, 0)
    near(boxes[1].minX - boxes[0].maxX, 3)
    near(boxes[2].minX - boxes[1].maxX, 3)
    // The middle piece keeps its place up the page: packing only sets the spacing.
    near(boxes[1].minY, 20)
  })

  it('packs a column up the page', () => {
    const doc = D.createDoc()
    D.buildRecipe(doc, D.rectRecipe(0, 0, 10, 10))
    const top = D.buildRecipe(doc, D.rectRecipe(0, 40, 10, 50))
    const sel = { nodes: new Set(Object.keys(doc.nodes)), edges: new Set(Object.keys(doc.edges)) }

    expect(packPlan(doc, sel, 2)!.axis).toBe('y')
    D.packSelection(doc, sel, 2)
    const box = D.boundsOfNodes(doc, top.nodes)!
    near(box.minY, 12)
  })

  it('says nothing when the row is already packed', () => {
    const doc = D.createDoc()
    D.buildRecipe(doc, D.rectRecipe(0, 0, 10, 10))
    D.buildRecipe(doc, D.rectRecipe(16, 0, 26, 10))
    const sel = { nodes: new Set(Object.keys(doc.nodes)), edges: new Set(Object.keys(doc.edges)) }
    expect(packPlan(doc, sel, 6)!.moves).toHaveLength(0)
  })

  it('needs two pieces', () => {
    const doc = D.createDoc()
    D.buildRecipe(doc, D.rectRecipe(0, 0, 10, 10))
    const sel = { nodes: new Set(Object.keys(doc.nodes)), edges: new Set(Object.keys(doc.edges)) }
    expect(packPlan(doc, sel, 6)).toBeNull()
  })

  it('rejects a gap that is not a distance', () => {
    const doc = D.createDoc()
    D.buildRecipe(doc, D.rectRecipe(0, 0, 10, 10))
    D.buildRecipe(doc, D.rectRecipe(30, 0, 40, 10))
    const sel = { nodes: new Set(Object.keys(doc.nodes)), edges: new Set(Object.keys(doc.edges)) }
    expect(packPlan(doc, sel, -2)).toBeNull()
    expect(packPlan(doc, sel, Number.NaN)).toBeNull()
  })
})

describe('filling the board with copies', () => {
  const board = (doc: Parameters<typeof nestPlan>[0], w = 100, h = 100) => {
    doc.frame = { x: 0, y: 0, width: w, height: h }
  }
  const all = (doc: Parameters<typeof nestPlan>[0]) => ({
    nodes: new Set(Object.keys(doc.nodes)),
    edges: new Set(Object.keys(doc.edges)),
  })

  it('counts the copies that fit on the board', () => {
    const doc = D.createDoc()
    board(doc)
    D.buildRecipe(doc, D.rectRecipe(10, 10, 50, 50))

    const plan = nestPlan(doc, all(doc), 6)
    expect(plan).toEqual({ columns: 2, rows: 2, copies: 3, gap: 6, margin: 0 })
  })

  it('adds the copies as separate parts, one gap apart', () => {
    const doc = D.createDoc()
    board(doc)
    const tile = D.buildRecipe(doc, D.rectRecipe(10, 10, 50, 50))
    const before = Object.keys(doc.nodes).length

    const plan = D.nestOnBoard(doc, all(doc), 6)!
    expect(plan.copies).toBe(3)
    // Four separate copies: nothing welded to anything, since parts are cut apart.
    expect(Object.keys(doc.nodes)).toHaveLength(before * 4)
    expect(checkDrawing(doc).issues).toHaveLength(0)

    const neighbours = Object.entries(doc.nodes)
      .map(([id, n]) => ({ id, x: n.x, y: n.y }))
      .filter((n) => !tile.nodes.has(n.id) && n.y === 0)
      .map((n) => n.x)
      .sort((a, b) => a - b)
    // The next copy's left edge is a full gap past the tile's right edge.
    near(Math.min(...neighbours), 46)
  })

  it('needs a board', () => {
    const doc = D.createDoc()
    D.buildRecipe(doc, D.rectRecipe(10, 10, 50, 50))
    expect(nestPlan(doc, all(doc), 6)).toBeNull()
  })

  it('brings a tile that hangs off the board back onto it', () => {
    const doc = D.createDoc()
    board(doc)
    const tile = D.buildRecipe(doc, D.rectRecipe(80, 10, 120, 50))

    // 40 wide + 6 gap twice fits the 100 board, so it nests instead of refusing;
    // the row is brought back to the corner first.
    const plan = D.nestOnBoard(doc, all(doc), 6)!
    expect(plan.copies).toBeGreaterThan(0)
    const box = D.outlineBounds(doc, tile.nodes)!
    near(box.minX, 0)
    near(box.minY, 0)
  })

  it('refuses when a second copy cannot fit', () => {
    const doc = D.createDoc()
    board(doc)
    D.buildRecipe(doc, D.rectRecipe(0, 0, 60, 60))
    expect(nestPlan(doc, all(doc), 6)).toBeNull()
  })

  it('starts the block at the board corner, where the most parts fit', () => {
    const doc = D.createDoc()
    board(doc, 200, 100)
    const tile = D.buildRecipe(doc, D.rectRecipe(70, 40, 110, 80))

    const plan = D.nestOnBoard(doc, all(doc), 6)!
    // 100 wide board, 40 wide tile: four columns at a 6 gap, two rows over 100.
    expect(plan.columns).toBe(4)
    expect(plan.rows).toBe(2)
    const after = D.outlineBounds(doc, tile.nodes)!
    near(after.minX, 0)
    near(after.minY, 0)
  })
})

describe('nesting margin', () => {
  const board = (doc: Parameters<typeof nestPlan>[0], w = 100, h = 100) => {
    doc.frame = { x: 0, y: 0, width: w, height: h }
  }
  const all = (doc: Parameters<typeof nestPlan>[0]) => ({
    nodes: new Set(Object.keys(doc.nodes)),
    edges: new Set(Object.keys(doc.edges)),
  })

  it('starts the block inside the margin', () => {
    const doc = D.createDoc()
    board(doc)
    const tile = D.buildRecipe(doc, D.rectRecipe(0, 0, 40, 40))
    doc.nestMargin = 5

    const plan = D.nestOnBoard(doc, all(doc), 6)!
    // 90 mm of usable board takes two 40 mm parts at a 6 gap.
    expect(plan.margin).toBe(5)
    expect(plan.columns).toBe(2)
    const box = D.outlineBounds(doc, tile.nodes)!
    near(box.minX, 5)
    near(box.minY, 5)
  })

  it('keeps every copy off the edge, not just the first', () => {
    const doc = D.createDoc()
    board(doc)
    D.buildRecipe(doc, D.rectRecipe(0, 0, 40, 40))
    doc.nestMargin = 5

    const plan = D.nestOnBoard(doc, all(doc), 6)!
    expect(plan.copies).toBeGreaterThan(0)

    // Every part, original and copy, sits inside the inset area.
    const parts = D.selectionParts(doc, all(doc))
    expect(parts).toHaveLength(4)
    for (const part of parts) {
      const box = D.outlineBounds(doc, part.nodes)!
      expect(box.minX).toBeGreaterThanOrEqual(5 - 1e-9)
      expect(box.minY).toBeGreaterThanOrEqual(5 - 1e-9)
      expect(box.maxX).toBeLessThanOrEqual(95 + 1e-9)
      expect(box.maxY).toBeLessThanOrEqual(95 + 1e-9)
    }
  })

  it('refuses when the margin leaves no room', () => {
    const doc = D.createDoc()
    board(doc)
    D.buildRecipe(doc, D.rectRecipe(0, 0, 40, 40))
    doc.nestMargin = 50
    // 100 - 100 leaves nothing at all.
    expect(nestPlan(doc, all(doc), 6)).toBeNull()

    doc.nestMargin = 20
    // 60 mm usable still takes one 40 mm part, but not a second.
    expect(nestPlan(doc, all(doc), 6)).toBeNull()
  })

  it('takes a margin passed in over the one stored on the drawing', () => {
    const doc = D.createDoc()
    board(doc)
    D.buildRecipe(doc, D.rectRecipe(0, 0, 40, 40))
    doc.nestMargin = 5
    expect(nestPlan(doc, all(doc), 6, 0)!.margin).toBe(0)
  })

  it('survives the project file, and old files read as no margin', () => {
    const doc = D.createDoc('margin-test')
    D.buildRecipe(doc, D.rectRecipe(0, 0, 10, 10))
    doc.nestMargin = 12.5
    expect(parseJSON(toJSON(doc)).nestMargin).toBe(12.5)

    const old = JSON.parse(toJSON(doc))
    delete old.nestMargin
    expect(parseJSON(JSON.stringify(old)).nestMargin).toBe(0)
  })
})

describe('rotating a selection', () => {
  it('turns a rectangle a quarter turn about its centre', () => {
    const doc = D.createDoc()
    const rect = D.buildRecipe(doc, D.rectRecipe(0, 0, 40, 20))
    const sel = { nodes: new Set([...rect.nodes]), edges: new Set([...rect.edges]) }

    D.rotateSelection(doc, sel, 90)
    const box = D.boundsOfNodes(doc, rect.nodes)!
    near(box.minX, 10)
    near(box.maxX, 30)
    near(box.minY, -10)
    near(box.maxY, 30)
  })

  it('keeps arcs as arcs — a bulge is a sweep, and a turn does not change it', () => {
    const doc = D.createDoc()
    const circle = D.buildRecipe(doc, circleRecipe(0, 0, 10))
    const before = Object.values(doc.edges).map((e) => e.bulge)
    const sel = { nodes: new Set([...circle.nodes]), edges: new Set([...circle.edges]) }

    D.rotateSelection(doc, sel, 37)
    expect(Object.values(doc.edges).map((e) => e.bulge)).toEqual(before)
    // Still a 10 mm circle: both endpoints stay exactly on the circle.
    for (const id of circle.nodes) near(Math.hypot(doc.nodes[id].x, doc.nodes[id].y), 10, 1e-9)
  })

  it('turns about a pivot you give it', () => {
    const doc = D.createDoc()
    const rect = D.buildRecipe(doc, D.rectRecipe(10, 0, 20, 10))
    const sel = { nodes: new Set([...rect.nodes]), edges: new Set([...rect.edges]) }

    D.rotateSelection(doc, sel, 180, { x: 0, y: 0 })
    const box = D.boundsOfNodes(doc, rect.nodes)!
    near(box.minX, -20)
    near(box.maxX, -10)
    near(box.minY, -10)
    near(box.maxY, 0)
  })

  it('leaves everything outside the selection alone', () => {
    const doc = D.createDoc()
    const turning = D.buildRecipe(doc, D.rectRecipe(0, 0, 10, 10))
    const fixed = D.buildRecipe(doc, D.rectRecipe(50, 0, 60, 10))
    const parked = new Map([...fixed.nodes].map((id) => [id, { ...doc.nodes[id] }]))

    D.rotateSelection(doc, { nodes: new Set([...turning.nodes]), edges: new Set([...turning.edges]) }, 45)
    for (const id of fixed.nodes) {
      near(doc.nodes[id].x, parked.get(id)!.x)
      near(doc.nodes[id].y, parked.get(id)!.y)
    }
  })

  it('comes back to where it started after four quarter turns', () => {
    const doc = D.createDoc()
    const rect = D.buildRecipe(doc, D.rectRecipe(3, 7, 43, 27))
    const start = [...rect.nodes].map((id) => ({ ...doc.nodes[id] }))
    const sel = { nodes: new Set([...rect.nodes]), edges: new Set([...rect.edges]) }

    for (let i = 0; i < 4; i++) D.rotateSelection(doc, sel, 90)
    ;[...rect.nodes].forEach((id, i) => {
      near(doc.nodes[id].x, start[i].x, 1e-9)
      near(doc.nodes[id].y, start[i].y, 1e-9)
    })
  })

  it('does nothing for no angle or an empty selection', () => {
    const doc = D.createDoc()
    const rect = D.buildRecipe(doc, D.rectRecipe(0, 0, 10, 10))
    const sel = { nodes: new Set([...rect.nodes]), edges: new Set([...rect.edges]) }
    expect(D.rotateSelection(doc, sel, 0)).toBe(0)
    expect(D.rotateSelection(doc, sel, Number.NaN)).toBe(0)
    expect(D.rotateSelection(doc, D.selectAll(doc), 0)).toBe(0)
  })
})

describe('pivot on a corner', () => {
  it('turns a piece about one of its own corners, leaving that corner put', () => {
    const doc = D.createDoc()
    const rect = D.buildRecipe(doc, D.rectRecipe(0, 0, 40, 20))
    const ids = [...rect.nodes]
    const corner = { x: doc.nodes[ids[0]].x, y: doc.nodes[ids[0]].y }
    const sel = { nodes: new Set(ids), edges: new Set([...rect.edges]) }

    // 90° anticlockwise about the (0, 0) corner.
    D.rotateSelection(doc, sel, 90, corner)

    // The pivot itself does not move: the joint it was aimed at stays welded.
    near(doc.nodes[ids[0]].x, 0, 1e-9)
    near(doc.nodes[ids[0]].y, 0, 1e-9)

    const at = (id: string) => ({ x: doc.nodes[id].x, y: doc.nodes[id].y })
    // (40, 0) goes to (0, 40); (40, 20) to (-20, 40); (0, 20) to (-20, 0).
    near(at(ids[1]).x, 0, 1e-9)
    near(at(ids[1]).y, 40, 1e-9)
    near(at(ids[2]).x, -20, 1e-9)
    near(at(ids[2]).y, 40, 1e-9)
    near(at(ids[3]).x, -20, 1e-9)
    near(at(ids[3]).y, 0, 1e-9)
  })
})
