import { describe, expect, it } from 'vitest'
import { BUILD_NOTES, notesFor } from './build-notes'

describe('build notes', () => {
  it('finds the notes for the running version', () => {
    const notes = notesFor('0.1.0')
    expect(notes).not.toBeNull()
    expect(notes!.version).toBe('0.1.0')
    expect(notes!.items.length).toBeGreaterThan(0)
  })

  it('tolerates a v prefix and stray spaces, as a stamp or a hand may write it', () => {
    expect(notesFor('v0.1.0')?.version).toBe('0.1.0')
    expect(notesFor(' 0.1.0 ')?.version).toBe('0.1.0')
    expect(notesFor('V0.1.0')?.version).toBe('0.1.0')
  })

  it('says nothing rather than guessing for a version it has no notes for', () => {
    expect(notesFor('9.9.9')).toBeNull()
    expect(notesFor('')).toBeNull()
  })

  it('keeps one entry per version, newest first', () => {
    const versions = BUILD_NOTES.map((entry) => entry.version)
    expect(new Set(versions).size).toBe(versions.length)
    const sorted = [...versions].sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    expect(versions).toEqual(sorted)
  })

  it('writes every entry so the panel has something to show', () => {
    for (const entry of BUILD_NOTES) {
      expect(entry.summary.trim().length).toBeGreaterThan(0)
      expect(entry.items.length).toBeGreaterThan(0)
      for (const item of entry.items) expect(item.trim().length).toBeGreaterThan(0)
    }
  })
})
