import { describe, expect, it } from 'vitest'
import * as D from './doc'
import {
  checkAgainstStock,
  DEFAULT_CUT_LAYERS,
  effectiveCutDepth,
  layerCounts,
  layeredContours,
  readCutLayers,
} from './layers'
import { parseJSON, toDXF, toJSON } from './export'
import { cutDocument } from './offset'
import { cutWithRelief } from './relief'
import { importGeometry } from './import'
import { DEFAULT_THICKNESS, type Doc } from './types'

function withRect(x0: number, y0: number, x1: number, y1: number): Doc {
  const doc = D.createDoc('layers')
  D.buildRecipe(doc, D.rectRecipe(x0, y0, x1, y1))
  return doc
}

function addCircle(doc: Doc, cx: number, cy: number, r: number): void {
  D.buildRecipe(doc, D.circleRecipe(cx, cy, r))
}

describe('cut layers', () => {
  it('puts a single outline on the outside', () => {
    const doc = withRect(0, 0, 120, 60)
    const layered = layeredContours(doc, DEFAULT_CUT_LAYERS)
    expect(layered).toHaveLength(1)
    expect(layered[0].operation).toBe('outside')
    expect(layered[0].depth).toBe(DEFAULT_CUT_LAYERS.outside)
  })

  it('reads a shape inside a shape as a hole', () => {
    const doc = withRect(0, 0, 120, 60)
    addCircle(doc, 60, 30, 15)

    const counts = layerCounts(layeredContours(doc, DEFAULT_CUT_LAYERS))
    expect(counts).toEqual({ outside: 1, inside: 1, engrave: 0 })
  })

  it('alternates outside and inside all the way down', () => {
    const doc = withRect(0, 0, 200, 200)
    D.buildRecipe(doc, D.rectRecipe(20, 20, 180, 180))
    D.buildRecipe(doc, D.rectRecipe(60, 60, 140, 140))

    const counts = layerCounts(layeredContours(doc, DEFAULT_CUT_LAYERS))
    expect(counts).toEqual({ outside: 2, inside: 1, engrave: 0 })
  })

  it('keeps separate parts separate', () => {
    const doc = withRect(0, 0, 40, 20)
    D.buildRecipe(doc, D.rectRecipe(60, 0, 100, 20))
    const counts = layerCounts(layeredContours(doc, DEFAULT_CUT_LAYERS))
    expect(counts).toEqual({ outside: 2, inside: 0, engrave: 0 })
  })

  it('treats an open stroke as engraving, never as a profile', () => {
    const doc = D.createDoc('engrave')
    const a = D.addNode(doc, { x: 0, y: 0 })
    const b = D.addNode(doc, { x: 50, y: 0 })
    const c = D.addNode(doc, { x: 50, y: 30 })
    D.addSegment(doc, a, b)
    D.addSegment(doc, b, c)

    const layered = layeredContours(doc, DEFAULT_CUT_LAYERS)
    expect(layered).toHaveLength(1)
    expect(layered[0].operation).toBe('engrave')
    expect(layered[0].depth).toBe(DEFAULT_CUT_LAYERS.engrave)
  })

  it('puts engraving first and the outline last', () => {
    const doc = withRect(0, 0, 120, 60)
    addCircle(doc, 60, 30, 15)
    const a = D.addNode(doc, { x: 5, y: 5 })
    const b = D.addNode(doc, { x: 25, y: 5 })
    D.addSegment(doc, a, b)

    const order = layeredContours(doc, DEFAULT_CUT_LAYERS).map((entry) => entry.operation)
    expect(order).toEqual(['engrave', 'inside', 'outside'])
  })

  it('carries the depths that were set', () => {
    const doc = withRect(0, 0, 120, 60)
    addCircle(doc, 60, 30, 15)
    const a = D.addNode(doc, { x: 5, y: 5 })
    const b = D.addNode(doc, { x: 25, y: 5 })
    D.addSegment(doc, a, b)
    const layers = { outside: 18, inside: 9, engrave: 2.5 }
    const byOperation = Object.fromEntries(
      layeredContours(doc, layers).map((entry) => [entry.operation, entry.depth]),
    )
    expect(byOperation).toEqual({ outside: 18, inside: 9, engrave: 2.5 })
  })

  it('reads depths from a file, ignoring nonsense', () => {
    expect(readCutLayers({ outside: 12, inside: '8', engrave: -4 })).toEqual({
      outside: 12,
      inside: 8,
      engrave: DEFAULT_CUT_LAYERS.engrave,
    })
    expect(readCutLayers(null)).toEqual(DEFAULT_CUT_LAYERS)
    expect(readCutLayers({ outside: 'tall' })).toEqual(DEFAULT_CUT_LAYERS)
  })
})

/* ------------------------------------------------------------------ *
 * The DXF itself
 * ------------------------------------------------------------------ */

interface DxfEntity {
  type: string
  layer: string
}

/** Every `0`-led record with the layer it names, which is all these tests need. */
function dxfEntities(text: string): DxfEntity[] {
  const lines = text.split('\n').filter((line) => line !== '')
  const entities: DxfEntity[] = []
  let current: DxfEntity | null = null
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i])
    if (code === 0) {
      current = { type: lines[i + 1], layer: '' }
      entities.push(current)
    } else if (code === 8 && current) {
      current.layer = lines[i + 1]
    }
  }
  return entities
}

const onLayer = (text: string, layer: string): DxfEntity[] =>
  dxfEntities(text).filter((entity) => entity.layer === layer)

/** A part with a hole and a stroke of lettering: all three operations at once. */
function plaque(): Doc {
  const doc = withRect(0, 0, 120, 60)
  addCircle(doc, 60, 30, 15)
  const a = D.addNode(doc, { x: 10, y: 10 })
  const b = D.addNode(doc, { x: 40, y: 10 })
  D.addSegment(doc, a, b)
  return doc
}

describe('dxf cut layers', () => {
  it('declares a layer per operation, named with its depth', () => {
    const dxf = toDXF(plaque())
    expect(dxf).toContain('OUTSIDE 6mm')
    expect(dxf).toContain('INSIDE 6mm')
    expect(dxf).toContain('ENGRAVE 1mm')
    expect(dxf).toContain('POINTS')
  })

  it('writes each contour on the layer of its operation', () => {
    const dxf = toDXF(plaque())
    // The outline is four lines, the hole two arcs, the stroke one line.
    expect(onLayer(dxf, 'OUTSIDE 6mm').filter((e) => e.type === 'LINE')).toHaveLength(4)
    expect(onLayer(dxf, 'INSIDE 6mm').filter((e) => e.type === 'ARC')).toHaveLength(2)
    expect(onLayer(dxf, 'ENGRAVE 1mm').filter((e) => e.type === 'LINE')).toHaveLength(1)
    // Nothing is written on layer 0 any more.
    expect(onLayer(dxf, '0')).toHaveLength(0)
  })

  it('writes engraving first and the outline last', () => {
    const order = dxfEntities(toDXF(plaque()))
      .filter((entity) => entity.layer !== '' && entity.layer !== 'POINTS')
      .map((entity) => entity.layer)
    expect(order[0]).toBe('ENGRAVE 1mm')
    expect(order[order.length - 1]).toBe('OUTSIDE 6mm')
  })

  it('takes the depths from the drawing', () => {
    const doc = plaque()
    doc.layers = { outside: 12.5, inside: 9, engrave: 2 }
    const dxf = toDXF(doc)
    expect(dxf).toContain('OUTSIDE 12.5mm')
    expect(dxf).toContain('INSIDE 9mm')
    expect(dxf).toContain('ENGRAVE 2mm')
  })

  it('keeps the depths in the project file', () => {
    const doc = plaque()
    doc.layers = { outside: 18, inside: 18, engrave: 3.2 }
    expect(parseJSON(toJSON(doc)).layers).toEqual({ outside: 18, inside: 18, engrave: 3.2 })

    // A file from before layers existed still opens, at the defaults.
    const old = JSON.parse(toJSON(doc)) as Record<string, unknown>
    delete old.layers
    expect(parseJSON(JSON.stringify(old)).layers).toEqual(DEFAULT_CUT_LAYERS)
  })

  it('keeps the bit chosen for each pass, and ignores rubbish', () => {
    const doc = plaque()
    doc.cutBits = { engrave: 'builtin-v-90', outside: 'mine-1' }
    expect(parseJSON(toJSON(doc)).cutBits).toEqual({ engrave: 'builtin-v-90', outside: 'mine-1' })

    // A file from before bits existed opens with no assignments at all.
    const old = JSON.parse(toJSON(doc)) as Record<string, unknown>
    delete old.cutBits
    expect(parseJSON(JSON.stringify(old)).cutBits).toEqual({})

    // Numbers and blanks are not bit ids.
    old.cutBits = { engrave: 42, inside: '', outside: 'ok' }
    expect(parseJSON(JSON.stringify(old)).cutBits).toEqual({ outside: 'ok' })
  })

  it('never asks the bit to cut deeper than the stock', () => {
    expect(effectiveCutDepth(12, 19)).toBe(12)
    expect(effectiveCutDepth(25, 19)).toBe(19)
    // No stock set: the commanded depth is all there is to go on.
    expect(effectiveCutDepth(25, 0)).toBe(25)
    expect(effectiveCutDepth(-3, 19)).toBe(0)
    expect(effectiveCutDepth(Number.NaN, 19)).toBe(0)

    const over = checkAgainstStock({ outside: 25, inside: 19, engrave: 1 }, 19)
    expect(over.tooDeep).toEqual(['outside'])
    expect(over.shortBy).toBe(0)

    const held = checkAgainstStock({ outside: 12, inside: 6, engrave: 1 }, 19)
    expect(held.tooDeep).toEqual([])
    expect(held.shortBy).toBe(7)

    // A cut exactly to the thickness is a through cut, not an error.
    expect(checkAgainstStock({ outside: 19, inside: 19, engrave: 1 }, 19).tooDeep).toEqual([])
    // With no stock set there is nothing to compare against.
    expect(checkAgainstStock({ outside: 99, inside: 99, engrave: 9 }, 0)).toEqual({ tooDeep: [], shortBy: 0 })
  })

  it('keeps the stock thickness in the project file', () => {
    const doc = plaque()
    doc.thickness = 12.5
    expect(parseJSON(toJSON(doc)).thickness).toBe(12.5)

    const old = JSON.parse(toJSON(doc)) as Record<string, unknown>
    delete old.thickness
    expect(parseJSON(JSON.stringify(old)).thickness).toBe(DEFAULT_THICKNESS)

    old.thickness = -4
    expect(parseJSON(JSON.stringify(old)).thickness).toBe(0)
    old.thickness = 'thick'
    expect(parseJSON(JSON.stringify(old)).thickness).toBe(DEFAULT_THICKNESS)
  })

  it('carries the depths onto the compensated path', () => {
    const doc = plaque()
    doc.layers = { outside: 12, inside: 8, engrave: 2 }
    const cut = cutDocument(doc, { diameter: 6, mode: 'auto' })
    expect(cut).not.toBeNull()
    expect(cut!.doc.layers).toEqual({ outside: 12, inside: 8, engrave: 2 })

    const dxf = toDXF(cut!.doc)
    // The part moved outwards, the hole inwards, and the stroke was never offset.
    expect(onLayer(dxf, 'OUTSIDE 12mm').length).toBeGreaterThan(0)
    expect(onLayer(dxf, 'INSIDE 8mm').length).toBeGreaterThan(0)
    expect(onLayer(dxf, 'ENGRAVE 2mm').length).toBeGreaterThan(0)
  })

  it('cuts relief holes with the holes, not with the outline', () => {
    // The square hole's four inside corners are what a round bit cannot clear.
    const doc = withRect(0, 0, 100, 60)
    D.buildRecipe(doc, D.rectRecipe(30, 20, 70, 40))
    const cut = cutWithRelief(doc, { diameter: 6, mode: 'auto', relief: 'dogbone' })
    expect(cut).not.toBeNull()

    const dxf = toDXF(cut!.doc)
    const outside = onLayer(dxf, 'OUTSIDE 6mm')
    const inside = onLayer(dxf, 'INSIDE 6mm')
    expect(outside.length).toBeGreaterThan(0)
    // The hole itself, plus four relief circles of two arcs each.
    expect(inside.filter((entity) => entity.type === 'LINE')).toHaveLength(4)
    expect(inside.filter((entity) => entity.type === 'ARC')).toHaveLength(8)
  })

  it('keeps an engraving chain whole when compensating', () => {
    const doc = withRect(0, 0, 100, 60)
    const a = D.addNode(doc, { x: 10, y: 10 })
    const b = D.addNode(doc, { x: 40, y: 10 })
    const c = D.addNode(doc, { x: 40, y: 40 })
    D.addSegment(doc, a, b)
    D.addSegment(doc, b, c)

    const cut = cutDocument(doc, { diameter: 6, mode: 'auto' })
    const engraved = onLayer(toDXF(cut!.doc), 'ENGRAVE 1mm')
    // Both legs, not just the first and not a shortened second one.
    expect(engraved.filter((entity) => entity.type === 'LINE')).toHaveLength(2)
  })

  it('engraves a closed letter instead of cutting it out', () => {
    // An O is one closed stroke. Without the mark it would be a profile, and the
    // outline pass would run a 6 mm bit round a 2 mm letter stroke.
    const doc = withRect(0, 0, 200, 100)
    const letter = D.circleRecipe(100, 50, 15)
    const built = D.buildRecipe(doc, {
      points: letter.points,
      edges: letter.edges.map((edge) => ({ ...edge, engrave: true as const })),
    })
    expect(built.edges.size).toBeGreaterThan(0)

    const counts = layerCounts(layeredContours(doc, DEFAULT_CUT_LAYERS))
    expect(counts).toEqual({ outside: 1, inside: 0, engrave: 1 })

    // The plate is still the only thing cut free, and the letter is engraved.
    const dxf = toDXF(doc)
    expect(onLayer(dxf, 'OUTSIDE 6mm').length).toBeGreaterThan(0)
    expect(onLayer(dxf, 'ENGRAVE 1mm').length).toBeGreaterThan(0)
    expect(onLayer(dxf, 'INSIDE 6mm')).toHaveLength(0)

    // With compensation on the letter keeps its engrave layer: the bit follows
    // the line as drawn, and nothing is offset onto a letter stroke.
    const cut = cutDocument(doc, { diameter: 6, mode: 'auto' })
    expect(onLayer(toDXF(cut!.doc), 'ENGRAVE 1mm').length).toBeGreaterThan(0)
    expect(onLayer(toDXF(cut!.doc), 'INSIDE 6mm')).toHaveLength(0)
  })

  it('keeps every stroke of a letter that forks, like a Y', () => {
    // The stem meets the V in the middle: three edges at one node. The walk used
    // to follow one path through the fork and drop the rest, so the V vanished.
    const doc = D.createDoc('fork')
    const a = D.addNode(doc, { x: 0, y: 100 })
    const mid = D.addNode(doc, { x: 30, y: 52 })
    const b = D.addNode(doc, { x: 60, y: 100 })
    const foot = D.addNode(doc, { x: 30, y: 0 })
    D.addSegment(doc, a, mid)
    D.addSegment(doc, mid, b)
    D.addSegment(doc, mid, foot)

    const layered = layeredContours(doc, DEFAULT_CUT_LAYERS)
    const walked = layered.reduce((total, entry) => total + entry.contour.edges.length, 0)
    expect(walked).toBe(3)
    expect(layered.every((entry) => entry.operation === 'engrave')).toBe(true)
  })

  it('still reads back into editable geometry', () => {
    const imported = importGeometry(toDXF(plaque()))
    expect(imported).not.toBeNull()
    expect(imported!.shapes.length).toBeGreaterThan(0)
    // The outline, the hole and the stroke all survive.
    const edges = imported!.shapes.reduce((total, shape) => total + shape.edges.length, 0)
    expect(edges).toBe(7)
  })
})
