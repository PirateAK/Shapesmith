import { describe, expect, it } from 'vitest'
import * as D from './doc'
import { cutWithRelief } from './relief'
import type { Doc } from './types'

const near = (a: number, b: number, tol = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(tol)

/** A plaque with a rectangular hole in it — the case that needs dogbones. */
function plaqueWithHole(): Doc {
  const doc = D.createDoc()
  D.buildRecipe(doc, D.rectRecipe(0, 0, 100, 60))
  D.buildRecipe(doc, D.rectRecipe(30, 20, 70, 40))
  return doc
}

/** An L-shaped part: one reflex corner on the outside profile. */
function ell(): Doc {
  const doc = D.createDoc()
  const corners = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 40 },
    { x: 40, y: 40 },
    { x: 40, y: 80 },
    { x: 0, y: 80 },
  ]
  const ids = corners.map((point) => D.addNode(doc, point))
  for (let i = 0; i < ids.length; i++) D.addEdge(doc, ids[i], ids[(i + 1) % ids.length], 0)
  return doc
}

const key = (hole: { x: number; y: number }): string => `${hole.x.toFixed(2)},${hole.y.toFixed(2)}`

describe('corner relief', () => {
  it('relieves the four corners of a hole and none of the part', () => {
    const cut = cutWithRelief(plaqueWithHole(), { diameter: 6, mode: 'auto', relief: 'dogbone' })
    expect(cut).not.toBeNull()
    const holes = cut!.result.relief
    expect(holes.length).toBe(4)
    expect(holes.map(key).sort()).toEqual(['30.00,20.00', '30.00,40.00', '70.00,20.00', '70.00,40.00'])
    for (const hole of holes) near(hole.radius, 3)
  })

  it('leaves a plain outer rectangle alone: those corners round off outside the part', () => {
    const doc = D.createDoc()
    D.buildRecipe(doc, D.rectRecipe(0, 0, 100, 60))
    const cut = cutWithRelief(doc, { diameter: 6, mode: 'auto', relief: 'dogbone' })
    expect(cut!.result.relief.length).toBe(0)
  })

  it('relieves the reflex corner of an L-shaped part', () => {
    const cut = cutWithRelief(ell(), { diameter: 6, mode: 'auto', relief: 'dogbone' })
    const holes = cut!.result.relief
    expect(holes.length).toBe(1)
    near(holes[0].x, 40)
    near(holes[0].y, 40)
    near(holes[0].radius, 3)
  })

  it('a T-bone sits one radius along an edge from the corner', () => {
    const cut = cutWithRelief(plaqueWithHole(), { diameter: 6, mode: 'auto', relief: 'tbone' })
    const holes = cut!.result.relief
    expect(holes.length).toBe(4)
    for (const hole of holes) {
      // Either along the edge, but always a whole radius from the corner.
      const corner = [
        { x: 30, y: 20 },
        { x: 70, y: 20 },
        { x: 70, y: 40 },
        { x: 30, y: 40 },
      ].reduce((best, candidate) =>
        Math.hypot(candidate.x - hole.x, candidate.y - hole.y) < Math.hypot(best.x - hole.x, best.y - hole.y)
          ? candidate
          : best,
      )
      near(Math.hypot(hole.x - corner.x, hole.y - corner.y), 3, 1e-6)
    }
  })

  it('cuts the holes as closed contours in the cut path', () => {
    const doc = plaqueWithHole()
    const without = cutWithRelief(doc, { diameter: 6, mode: 'auto', relief: 'dogbone' }, { relief: false })
    const with_ = cutWithRelief(doc, { diameter: 6, mode: 'auto', relief: 'dogbone' })
    expect(with_!.result.contours.length).toBe(without!.result.contours.length)
    near(with_!.result.relief.length, 4)
    // Four extra closed rings: two arcs each, the way a circle is drawn here.
    expect(Object.keys(with_!.doc.edges).length - Object.keys(without!.doc.edges).length).toBe(8)
  })

  it('does nothing when relief is off', () => {
    const cut = cutWithRelief(plaqueWithHole(), { diameter: 6, mode: 'auto', relief: 'off' })
    expect(cut!.result.relief.length).toBe(0)
  })

  it('ignores gentle bends from traced or imported curves', () => {
    // A many-sided polygon approximating a circle: every join is a few degrees.
    const doc = D.createDoc()
    const ids: string[] = []
    const count = 36
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2
      ids.push(D.addNode(doc, { x: 50 * Math.cos(angle), y: 50 * Math.sin(angle) }))
    }
    for (let i = 0; i < count; i++) D.addEdge(doc, ids[i], ids[(i + 1) % count], 0)
    const cut = cutWithRelief(doc, { diameter: 6, mode: 'auto', relief: 'dogbone' })
    expect(cut!.result.relief.length).toBe(0)
  })
})
