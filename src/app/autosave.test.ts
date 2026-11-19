import { describe, expect, it } from 'vitest'
import * as D from '../geom/doc'
import { toJSON } from '../geom/export'
import { decodeAutosave, describeAge, hasContent } from './autosave'

describe('autosave', () => {
  it('reads a saved drawing back as it was', () => {
    const doc = D.createDoc('plaque')
    D.buildRecipe(doc, D.rectRecipe(0, 0, 120, 60))
    D.buildRecipe(doc, D.circleRecipe(60, 30, 15))
    doc.kerf = { diameter: 6.35, mode: 'auto', relief: 'dogbone' }
    doc.layers = { outside: 12, inside: 8, engrave: 2 }

    const saved = decodeAutosave({ json: toJSON(doc), at: 1_700_000_000_000 })
    expect(saved).not.toBeNull()
    expect(saved!.doc.name).toBe('plaque')
    expect(Object.keys(saved!.doc.nodes)).toHaveLength(6)
    expect(saved!.doc.kerf).toEqual(doc.kerf)
    expect(saved!.doc.layers).toEqual({ outside: 12, inside: 8, engrave: 2 })
    expect(saved!.at).toBe(1_700_000_000_000)
  })

  it('treats an unreadable record as nothing saved', () => {
    expect(decodeAutosave(null)).toBeNull()
    expect(decodeAutosave('nonsense')).toBeNull()
    expect(decodeAutosave({})).toBeNull()
    expect(decodeAutosave({ json: '{ not json' })).toBeNull()
    // Valid JSON that is not a drawing, e.g. a hand-edited or half-written record.
    expect(decodeAutosave({ json: '{"hello":"world"}' })).toBeNull()
  })

  it('substitutes the current time when the record has none', () => {
    const doc = D.createDoc('timeless')
    const before = Date.now()
    const saved = decodeAutosave({ json: toJSON(doc), at: 'yesterday' })
    expect(saved).not.toBeNull()
    expect(saved!.at).toBeGreaterThanOrEqual(before)
    expect(saved!.at).toBeLessThanOrEqual(Date.now())
  })

  it('only offers to restore something that was drawn', () => {
    const empty = D.createDoc()
    expect(hasContent(empty)).toBe(false)

    const shape = D.createDoc()
    D.buildRecipe(shape, D.rectRecipe(0, 0, 10, 10))
    expect(hasContent(shape)).toBe(true)

    const boardOnly = D.createDoc()
    D.setFrame(boardOnly, 200, 120)
    expect(hasContent(boardOnly)).toBe(true)

    const referenced = D.createDoc()
    referenced.image = {
      dataUrl: 'data:image/png;base64,',
      x: 0,
      y: 0,
      width: 10,
      height: 10,
      opacity: 0.5,
      visible: true,
    }
    expect(hasContent(referenced)).toBe(true)
  })

  it('puts the age of a drawing into words', () => {
    expect(describeAge(4_000)).toBe('a moment ago')
    expect(describeAge(60_000)).toBe('1 minute ago')
    expect(describeAge(5 * 60_000)).toBe('5 minutes ago')
    expect(describeAge(90 * 60_000)).toBe('1 hour ago')
    expect(describeAge(26 * 3_600_000)).toBe('1 day ago')
    expect(describeAge(-10)).toBe('just now')
    expect(describeAge(Number.NaN)).toBe('just now')
  })
})
