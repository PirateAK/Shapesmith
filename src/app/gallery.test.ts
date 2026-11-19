import { describe, expect, it } from 'vitest'
import * as D from '../geom/doc'
import { toJSON } from '../geom/export'
import type { Doc } from '../geom/types'
import { shapeFromRecipe } from '../geom/library'
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  backupText,
  pickRestored,
  readBackup,
  restoreKey,
  shapeThumbUrl,
  thumbnailUrl,
  type GalleryItem,
  type RestoredGallery,
} from './gallery'
import type { SavedShape } from './shapes'

function item(id: string, name: string, savedAt: number, doc = D.createDoc(name)): GalleryItem {
  return { id, name, savedAt, json: toJSON(doc), thumb: thumbnailUrl(doc) }
}

function plaque(name: string): Doc {
  const doc = D.createDoc(name)
  D.buildRecipe(doc, D.rectRecipe(0, 0, 120, 60))
  D.buildRecipe(doc, D.circleRecipe(60, 30, 15))
  doc.kerf = { diameter: 6.35, mode: 'auto', relief: 'dogbone' }
  doc.layers = { outside: 12, inside: 8, engrave: 2 }
  return doc
}

const bracket: SavedShape = {
  ...shapeFromRecipe(D.rectRecipe(3, 7, 43, 27))!,
  id: 'shape-1',
  name: 'bracket',
  savedAt: 1_700_000_000_000,
}

describe('gallery backup', () => {
  it('writes every drawing with its own file format header', () => {
    const file = JSON.parse(backupText([item('a', 'plate', 2), item('b', 'box', 1)], [], 1_700_000_000_000))

    expect(file.format).toBe(BACKUP_FORMAT)
    expect(file.version).toBe(BACKUP_VERSION)
    expect(file.exportedAt).toBe(new Date(1_700_000_000_000).toISOString())
    expect(file.drawings.map((entry: { name: string }) => entry.name)).toEqual(['plate', 'box'])
  })

  it('keeps the newest drawing first, whatever order it was handed', () => {
    const file = JSON.parse(backupText([item('old', 'old', 10), item('new', 'new', 30), item('mid', 'mid', 20)]))

    expect(file.drawings.map((entry: { name: string }) => entry.name)).toEqual(['new', 'mid', 'old'])
  })

  it('leaves thumbnails out of the file', () => {
    const file = JSON.parse(backupText([item('a', 'plate', 1)]))
    expect(file.drawings[0].thumb).toBeUndefined()
  })

  it('restores drawings with their geometry, kerf and layer depths intact', () => {
    const doc = plaque('shield')
    const backup = backupText([item('a', 'shield', 1_700_000_000_000, doc)])
    const result = readBackup(backup, {}, 1_700_000_100_000)

    expect(result.entries).toHaveLength(1)
    expect(result.drawings).toEqual({ restored: 1, already: 0, damaged: 0 })

    const entry = result.entries[0]
    expect(entry.id).toBe('a')
    expect(entry.name).toBe('shield')
    expect(entry.savedAt).toBe(1_700_000_000_000)

    // The JSON is carried through untouched, so every setting survives the trip.
    const restored = JSON.parse(entry.json)
    expect(restored.name).toBe('shield')
    expect(Object.keys(restored.nodes)).toHaveLength(6)
    expect(restored.kerf).toEqual(doc.kerf)
    expect(restored.layers).toEqual({ outside: 12, inside: 8, engrave: 2 })
  })

  it('draws a thumbnail for each restored drawing', () => {
    const result = readBackup(backupText([item('a', 'plate', 1)]))
    expect(result.entries[0].thumb.startsWith('data:image/svg+xml')).toBe(true)
    expect(result.entries[0].thumb.length).toBeGreaterThan(20)
  })

  it('skips drawings that are already in the gallery', () => {
    const backup = backupText([item('a', 'plate', 2), item('b', 'box', 1)])
    const result = readBackup(backup, { drawings: ['a'] })

    expect(result.entries.map((entry) => entry.id)).toEqual(['b'])
    expect(result.drawings.already).toBe(1)
  })

  it('is a no-op when the same backup is restored twice', () => {
    const backup = backupText([item('a', 'plate', 1)])
    expect(readBackup(backup, { drawings: ['a'] }).entries).toHaveLength(0)
  })

  it('keeps the rest of the file when one record is damaged', () => {
    const good = item('a', 'plate', 1)
    const raw = {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: new Date().toISOString(),
      drawings: [
        { id: 'bad', name: 'broken', savedAt: 2, json: '{ not a drawing' },
        { id: 'not-json', name: 'missing' },
        { ...good, id: 'good' },
      ],
    }

    const result = readBackup(JSON.stringify(raw))
    expect(result.entries.map((entry) => entry.id)).toEqual(['good'])
    expect(result.drawings.damaged).toBe(2)
  })

  it('gives an entry without an id a fresh one', () => {
    const raw = {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      drawings: [{ name: '', savedAt: 'yesterday', json: toJSON(D.createDoc('')) }],
    }

    const result = readBackup(JSON.stringify(raw), {}, 1_700_000_000_000)
    expect(result.entries).toHaveLength(1)
    expect(result.entries[0].id).toBeTruthy()
    expect(result.entries[0].name).toBe('untitled')
    expect(result.entries[0].savedAt).toBe(1_700_000_000_000)
  })

  it('does not restore the same drawing twice from one file', () => {
    const entry = item('a', 'plate', 1)
    const raw = { format: BACKUP_FORMAT, version: BACKUP_VERSION, drawings: [entry, entry] }

    const result = readBackup(JSON.stringify(raw))
    expect(result.entries).toHaveLength(1)
    expect(result.drawings.already).toBe(1)
  })

  it('refuses a file that is not a backup', () => {
    expect(() => readBackup('nonsense')).toThrow(/not a Shapesmith gallery backup/)
    expect(() => readBackup('{"nodes":{},"edges":{}}')).toThrow(/not a Shapesmith gallery backup/)
    expect(() => readBackup('null')).toThrow(/not a Shapesmith gallery backup/)
  })

  it('refuses a backup with nothing in it, or one from a newer version', () => {
    expect(() => readBackup(JSON.stringify({ format: BACKUP_FORMAT, version: 1 }))).toThrow(
      /nothing in it/,
    )
    expect(() =>
      readBackup(
        JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_VERSION + 1, drawings: [] }),
      ),
    ).toThrow(/newer version/)
  })

  it('accepts an older backup version', () => {
    const raw = { format: BACKUP_FORMAT, version: 0, drawings: [item('a', 'plate', 1)] }
    expect(readBackup(JSON.stringify(raw)).entries).toHaveLength(1)
  })

  it('reads an empty gallery as a backup with nothing in it', () => {
    const file = JSON.parse(backupText([]))
    expect(file.drawings).toEqual([])
    expect(readBackup(backupText([])).entries).toEqual([])
  })
})

describe('gallery backup: the shape library', () => {
  it('carries the saved shapes alongside the drawings', () => {
    const file = JSON.parse(backupText([item('a', 'plate', 1)], [bracket]))

    expect(file.shapes).toHaveLength(1)
    expect(file.shapes[0]).toEqual({
      id: 'shape-1',
      name: 'bracket',
      savedAt: 1_700_000_000_000,
      points: bracket.points,
      edges: bracket.edges,
      width: 40,
      height: 20,
    })
    expect(file.drawings).toHaveLength(1)
  })

  it('lists shapes by name so the file reads well', () => {
    const zed: SavedShape = { ...bracket, id: 'z', name: 'zed' }
    const file = JSON.parse(backupText([], [zed, bracket]))
    expect(file.shapes.map((shape: { name: string }) => shape.name)).toEqual(['bracket', 'zed'])
  })

  it('restores a shape ready to drop in the palette', () => {
    const result = readBackup(backupText([], [bracket]))

    expect(result.shapes).toHaveLength(1)
    expect(result.library).toEqual({ restored: 1, already: 0, damaged: 0 })

    const shape = result.shapes[0]
    expect(shape.id).toBe('shape-1')
    expect(shape.name).toBe('bracket')
    expect(shape.width).toBeCloseTo(40, 6)
    expect(shape.height).toBeCloseTo(20, 6)
    expect(shape.points).toHaveLength(bracket.points.length)
    expect(shape.edges).toHaveLength(bracket.edges.length)
  })

  it('measures the shape rather than trusting the stored size', () => {
    const raw = {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      drawings: [],
      // A width that does not match the geometry, as a hand edit might leave.
      shapes: [{ ...bracket, width: 9999, height: 9999 }],
    }

    const shape = readBackup(JSON.stringify(raw)).shapes[0]
    expect(shape.width).toBeCloseTo(40, 6)
    expect(shape.height).toBeCloseTo(20, 6)
  })

  it('skips shapes already in the library', () => {
    const other: SavedShape = { ...bracket, id: 'shape-2', name: 'other' }
    const result = readBackup(backupText([], [bracket, other]), { shapes: ['shape-1'] })

    expect(result.shapes.map((shape) => shape.id)).toEqual(['shape-2'])
    expect(result.library.already).toBe(1)
  })

  it('does not add the same shape twice from one file', () => {
    const result = readBackup(backupText([], [bracket, bracket]))
    expect(result.shapes).toHaveLength(1)
    expect(result.library.already).toBe(1)
  })

  it('drops shapes it cannot read, without losing the drawings', () => {
    const raw = {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      drawings: [item('a', 'plate', 1)],
      shapes: [
        { id: 'no-points', name: 'empty', points: [], edges: [] },
        { id: 'no-edges', name: 'no edges', points: [{ x: 0, y: 0 }] },
        { id: 'bad-point', name: 'bad', points: [{ x: 'left', y: 0 }], edges: [] },
        { id: 'stray-edge', name: 'stray', points: [{ x: 0, y: 0 }], edges: [{ a: 0, b: 4, bulge: 0 }] },
        'nonsense',
        { ...bracket, id: 'good' },
      ],
    }

    const result = readBackup(JSON.stringify(raw))
    expect(result.shapes.map((shape) => shape.id)).toEqual(['good'])
    expect(result.library.damaged).toBe(5)
    expect(result.entries).toHaveLength(1)
  })

  it('names and dates a shape that arrived without them', () => {
    const raw = {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      shapes: [{ points: bracket.points, edges: bracket.edges }],
    }

    const shape = readBackup(JSON.stringify(raw), {}, 1_700_000_000_000).shapes[0]
    expect(shape.id).toBeTruthy()
    expect(shape.name).toBe('shape')
    expect(shape.savedAt).toBe(1_700_000_000_000)
  })

  it('reads a backup taken before shapes were included', () => {
    const raw = { format: BACKUP_FORMAT, version: 1, drawings: [item('a', 'plate', 1)] }
    const result = readBackup(JSON.stringify(raw))

    expect(result.entries).toHaveLength(1)
    expect(result.shapes).toEqual([])
    expect(result.library).toEqual({ restored: 0, already: 0, damaged: 0 })
  })

  it('draws a thumbnail of each shape with its own colours', () => {
    const url = shapeThumbUrl(bracket)
    expect(url.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true)

    const svg = decodeURIComponent(url.slice(url.indexOf(',') + 1))
    expect(svg).toContain('viewBox="0 0 40 40"')
    expect(svg).toContain('stroke="#22242b"')
    expect(svg).toContain('M ')
    expect(svg).toContain('L ')
  })

  it('still shows a shape that is a single point', () => {
    const dot: SavedShape = {
      ...shapeFromRecipe({ points: [{ x: 0, y: 0 }], edges: [] })!,
      id: 'dot',
      name: 'dot',
      savedAt: 1,
    }

    const svg = decodeURIComponent(shapeThumbUrl(dot).split(',')[1])
    expect(svg).toContain('<circle')
  })

  it('accepts a backup holding shapes but no drawings', () => {
    const raw = { format: BACKUP_FORMAT, version: BACKUP_VERSION, shapes: [bracket] }
    const result = readBackup(JSON.stringify(raw))

    expect(result.entries).toEqual([])
    expect(result.shapes).toHaveLength(1)
  })
})

describe('picking what to restore', () => {
  const backup = (): RestoredGallery =>
    readBackup(
      backupText([item('a', 'plate', 3), item('b', 'box', 2), item('c', 'sign', 1)], [bracket]),
    )

  it('keeps the id spaces apart, so a drawing and a shape can share a name', () => {
    expect(restoreKey('drawing', 'x')).not.toBe(restoreKey('shape', 'x'))
  })

  it('takes only the ticked entries, in the file\u2019s own order', () => {
    const result = backup()
    const picking = pickRestored(result, [restoreKey('drawing', 'c'), restoreKey('drawing', 'a')])

    expect(picking.entries.map((entry) => entry.id)).toEqual(['a', 'c'])
    expect(picking.shapes).toEqual([])
  })

  it('takes a shape without the drawings, and the drawings without the shape', () => {
    const result = backup()

    expect(pickRestored(result, [restoreKey('shape', 'shape-1')]).shapes).toHaveLength(1)
    expect(pickRestored(result, [restoreKey('shape', 'shape-1')]).entries).toEqual([])

    const drawingsOnly = pickRestored(result, ['drawing:a', 'drawing:b', 'drawing:c'])
    expect(drawingsOnly.entries).toHaveLength(3)
    expect(drawingsOnly.shapes).toEqual([])
  })

  it('takes nothing when nothing is ticked', () => {
    const picking = pickRestored(backup(), [])
    expect(picking.entries).toEqual([])
    expect(picking.shapes).toEqual([])
  })

  it('ignores ticks for things that are not in the file', () => {
    const picking = pickRestored(backup(), ['drawing:a', 'drawing:gone', 'shape:missing'])
    expect(picking.entries.map((entry) => entry.id)).toEqual(['a'])
    expect(picking.shapes).toEqual([])
  })

  it('takes everything when everything is ticked', () => {
    const result = backup()
    const all = [
      ...result.entries.map((entry) => restoreKey('drawing', entry.id)),
      ...result.shapes.map((shape) => restoreKey('shape', shape.id)),
    ]

    const picking = pickRestored(result, all)
    expect(picking.entries).toHaveLength(3)
    expect(picking.shapes).toHaveLength(1)
  })
})
