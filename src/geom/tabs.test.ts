import { describe, expect, it } from 'vitest'
import * as D from './doc'
import { layeredContours } from './layers'
import { toDXF, toSVG } from './export'
import {
  contourRuns,
  contourSegments,
  edgeSegments,
  projectOntoOutline,
  readTabs,
  tabSpans,
} from './tabs'
import { edgePointAt } from './arc'
import { cutDocument } from './offset'
import type { Doc, TabSettings } from './types'

/** A 100 × 60 plate: perimeter 320 mm, four straight edges. */
function plate(): Doc {
  const doc = D.createDoc('plate')
  D.buildRecipe(doc, D.rectRecipe(0, 0, 100, 60))
  return doc
}

function plateWithHole(): Doc {
  const doc = plate()
  D.buildRecipe(doc, D.circleRecipe(50, 30, 10))
  return doc
}

const outside = (doc: Doc) => layeredContours(doc).find((entry) => entry.operation === 'outside')!

/** Kept length of a contour, in millimetres. */
function keptLength(doc: Doc, tabs: { count: number; width: number }): number {
  const spans = tabSpans(doc, tabs)
  const entry = outside(doc)
  let total = 0
  for (const piece of contourSegments(doc, entry.contour, spans)) {
    total += Math.hypot(piece.b.x - piece.a.x, piece.b.y - piece.a.y)
  }
  return total
}

describe('holding tabs', () => {
  it('cuts nothing away when tabs are off', () => {
    const doc = plate()
    expect(tabSpans(doc, { count: 0, width: 8 }).size).toBe(0)
    expect(contourSegments(doc, outside(doc).contour, new Map())).toHaveLength(4)
  })

  it('takes exactly count × width out of the outline', () => {
    const doc = plate()
    // 4 tabs of 8 mm off a 320 mm perimeter.
    expect(keptLength(doc, { count: 4, width: 8 })).toBeCloseTo(320 - 32, 6)
    expect(keptLength(doc, { count: 2, width: 20 })).toBeCloseTo(320 - 40, 6)
  })

  it('leaves the same number of pieces as there are tabs', () => {
    const doc = plate()
    const runs = contourRuns(doc, outside(doc).contour, tabSpans(doc, { count: 4, width: 8 }))
    // Four gaps around a closed loop: four runs between them.
    expect(runs).toHaveLength(4)

    const one = contourRuns(doc, outside(doc).contour, tabSpans(doc, { count: 1, width: 8 }))
    expect(one).toHaveLength(1)
  })

  it('spaces the tabs evenly around the contour', () => {
    const doc = plate()
    const runs = contourRuns(doc, outside(doc).contour, tabSpans(doc, { count: 4, width: 8 }))
    const lengths = runs.map((run) => {
      let total = 0
      for (let i = 1; i < run.length; i++) total += Math.hypot(run[i].x - run[i - 1].x, run[i].y - run[i - 1].y)
      return total
    })
    // Kept stretches are equal because the gaps are equal and evenly placed.
    for (const length of lengths) expect(length).toBeCloseTo(lengths[0], 6)
    expect(lengths.reduce((a, b) => a + b, 0)).toBeCloseTo(320 - 32, 6)
  })

  it('never gaps the holes or the engraving', () => {
    const doc = plateWithHole()
    doc.tabs = { count: 4, width: 8 }
    const dxf = toDXF(doc)
    // One layer declaration plus the circle's two arcs: still a closed hole.
    expect(dxf.match(/^INSIDE 6mm$/gm) ?? []).toHaveLength(3)
  })

  it('writes the outline as pieces, not one loop', () => {
    const doc = plate()
    // Four edges plus the layer declaration in the table.
    expect(toDXF(doc).match(/^OUTSIDE 6mm$/gm) ?? []).toHaveLength(5)

    doc.tabs = { count: 4, width: 8 }
    // Eight pieces plus the declaration.
    expect(toDXF(doc).match(/^OUTSIDE 6mm$/gm) ?? []).toHaveLength(9)

    // And the same in SVG: eight sub-paths instead of four.
    expect((toSVG(doc).match(/<path d="M /g) ?? []).length).toBe(8)
  })

  it('survives the compensated path, which is the file that gets cut', () => {
    const doc = plate()
    doc.tabs = { count: 4, width: 8 }
    const cut = cutDocument(doc, { diameter: 6, mode: 'outside' })
    expect(cut).not.toBeNull()
    expect(cut!.doc.tabs).toEqual({ count: 4, width: 8 })

    // The same path without tabs has fewer pieces on the outline.
    const plain = plate()
    plain.tabs = { count: 0, width: 8 }
    const plainCut = cutDocument(plain, { diameter: 6, mode: 'outside' })!
    const pieces = (doc: Doc): number => (toDXF(doc).match(/^OUTSIDE 6mm$/gm) ?? []).length
    expect(pieces(cut!.doc)).toBeGreaterThan(pieces(plainCut.doc))
  })

  it('splits an arc without turning it into straight lines', () => {
    const doc = D.createDoc('circle')
    D.buildRecipe(doc, D.circleRecipe(0, 0, 50))
    doc.tabs = { count: 4, width: 8 }
    const dxf = toDXF(doc)
    // Two arcs, four tabs: each arc is cut into three pieces, all still ARCs.
    expect((dxf.match(/^ARC$/gm) ?? []).length).toBe(6)
    expect(dxf).not.toContain('LINE')
  })

  it('will not take more out of a small contour than the tab can fit', () => {
    const doc = plate()
    // 40 tabs on a 320 mm perimeter is a 8 mm pitch, so each 8 mm tab fills its
    // whole share and the outline becomes 40 separate crumbs rather than nothing.
    const kept = keptLength(doc, { count: 40, width: 8 })
    expect(kept).toBeGreaterThanOrEqual(0)
    expect(kept).toBeLessThan(320)
  })

  it('puts a gap where the outline was clicked', () => {
    const doc = plate()
    // Clicked a couple of millimetres below the bottom edge, as a hand would.
    const tabs: TabSettings = { count: 0, width: 8, points: [{ x: 30, y: -2 }] }
    doc.tabs = tabs

    const entries = layeredContours(doc).filter((entry) => entry.operation === 'outside')
    expect(entries).toHaveLength(1)
    const pieces = contourSegments(doc, entries[0].contour, tabSpans(doc, tabs))
    // The click landed on the bottom edge, which starts at (0, 0): the gap is at
    // 26…34 mm along it, so the first piece ends exactly there.
    expect(pieces).toHaveLength(5)
    expect(pieces[0].a.x).toBeCloseTo(0, 6)
    expect(pieces[0].b.x).toBeCloseTo(26, 6)
    expect(pieces[1].a.x).toBeCloseTo(34, 6)
  })

  it('adds a placed tab to the evenly spaced ones', () => {
    const doc = plate()
    const spaced = { count: 4, width: 8 }
    const withPlaced: TabSettings = { ...spaced, points: [{ x: 30, y: -1 }] }

    const held = (tabs: TabSettings): number => {
      const entries = layeredContours(doc).filter((entry) => entry.operation === 'outside')
      let total = 0
      for (const piece of contourSegments(doc, entries[0].contour, tabSpans(doc, tabs))) {
        total += Math.hypot(piece.b.x - piece.a.x, piece.b.y - piece.a.y)
      }
      return total
    }

    expect(held(withPlaced)).toBeCloseTo(held(spaced) - 8, 6)
    expect(
      contourRuns(doc, outside(doc).contour, tabSpans(doc, withPlaced)),
    ).toHaveLength(5)
  })

  it('gaps the outline, not the hole, when the click is nearest the hole', () => {
    const doc = plateWithHole()
    // The hole is a circle of radius 10 at (50, 30): this click is 1 mm inside it,
    // and 21 mm from the bottom edge — the outline is still where the tab goes,
    // because nothing cut on the hole is going anywhere.
    const tabs: TabSettings = { count: 0, width: 8, points: [{ x: 50, y: 21 }] }
    doc.tabs = tabs

    const spans = tabSpans(doc, tabs)
    const byOperation = new Map(
      layeredContours(doc).map((entry) => [
        entry.operation,
        contourSegments(doc, entry.contour, spans).length,
      ]),
    )
    expect(byOperation.get('outside')).toBe(5)
    expect(byOperation.get('inside')).toBe(2)
  })

  it('projects a click onto an arc, with the direction the outline runs', () => {
    const doc = D.createDoc('circle')
    D.buildRecipe(doc, D.circleRecipe(0, 0, 50))

    const hit = projectOntoOutline(doc, { x: 60, y: 0 })
    expect(hit).not.toBeNull()
    expect(hit!.point.x).toBeCloseTo(50, 6)
    expect(hit!.point.y).toBeCloseTo(0, 6)
    expect(hit!.distance).toBeCloseTo(10, 6)
    // At the right-hand point of the circle the outline runs straight up or down.
    expect(Math.abs(hit!.tangent.x)).toBeLessThan(1e-6)
    expect(Math.abs(hit!.tangent.y)).toBeCloseTo(1, 6)
  })

  it('carries a placed tab through the export and the compensated path', () => {
    const doc = plate()
    doc.tabs = { count: 0, width: 8, points: [{ x: 30, y: -1 }] }
    const pieces = (d: Doc): number => (toDXF(d).match(/^OUTSIDE 6mm$/gm) ?? []).length
    const plain = plate()

    expect(pieces(doc)).toBe(6) // four edges, one of them split, plus the table
    const cut = cutDocument(doc, { diameter: 6, mode: 'outside' })
    expect(cut!.doc.tabs.points).toHaveLength(1)
    expect(pieces(cut!.doc)).toBeGreaterThan(pieces(cutDocument(plain, { diameter: 6, mode: 'outside' })!.doc))
  })

  it('reads placed tabs back from a file, dropping anything that is not a point', () => {
    const tabs = readTabs({
      count: 2,
      width: 9,
      points: [{ x: 10, y: 20 }, { x: 'no', y: 3 }, null, { x: 4, y: 5 }],
    })
    expect(tabs).toEqual({ count: 2, width: 9, points: [{ x: 10, y: 20 }, { x: 4, y: 5 }] })
    // A file from before placed tabs existed still reads clean.
    expect(readTabs({ count: 1, width: 8 })).toEqual({ count: 1, width: 8 })
  })

  it('keeps sub-arcs on the same circle', () => {
    const a = { x: 10, y: 0 }
    const b = { x: -10, y: 0 }
    const bulge = Math.tan(Math.PI / 4) // half circle, CCW, centre at the origin
    const pieces = edgeSegments(a, b, bulge, [
      [0, 0.25],
      [0.5, 0.75],
    ])
    expect(pieces).toHaveLength(2)
    for (const piece of pieces) {
      // The midpoint of a circular arc is on the circle: 10 mm from the centre.
      const mid = edgePointAt(piece.a, piece.b, piece.bulge, 0.5)
      expect(Math.hypot(mid.x, mid.y)).toBeCloseTo(10, 6)
    }
  })
})
