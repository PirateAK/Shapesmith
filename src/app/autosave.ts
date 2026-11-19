/**
 * Autosave: the drawing you have open, kept against a crash or a closed lid.
 *
 * One slot, not a gallery entry — this is the canvas you were working on, not a
 * version you meant to keep. It lives in the same IndexedDB database as the
 * gallery because a drawing can carry a reference photograph, and a traced photo
 * is megabytes past anything localStorage will hold.
 *
 * What is stored is the same project JSON the export writes, so a restored
 * drawing is the real thing: geometry, board, bit, layers, reference image.
 */

import { parseJSON, toJSON } from '../geom/export'
import type { Doc } from '../geom/types'
import { AUTOSAVE, request, store } from './db'

/** One record under one key: there is only ever one drawing being worked on. */
const CURRENT = 'current'

export interface Autosave {
  doc: Doc
  /** When it was written, in milliseconds since the epoch. */
  at: number
}

/** A drawing worth restoring: geometry, or at least a board or a reference. */
export function hasContent(doc: Doc): boolean {
  return Object.keys(doc.nodes).length > 0 || doc.frame !== null || doc.image !== null
}

/** A time gap as words, for the restored notice. */
export function describeAge(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return 'just now'
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return 'a moment ago'
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`
  const days = Math.floor(hours / 24)
  return `${days} day${days === 1 ? '' : 's'} ago`
}

/**
 * Read a stored record back into a document.
 *
 * Anything unreadable is treated as nothing saved: a half-written or
 * hand-edited record must not stop the app from starting.
 */
export function decodeAutosave(raw: unknown): Autosave | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as { json?: unknown; at?: unknown }
  if (typeof record.json !== 'string') return null

  let doc: Doc
  try {
    doc = parseJSON(record.json)
  } catch {
    return null
  }

  const at = Number(record.at)
  return { doc, at: Number.isFinite(at) && at > 0 ? at : Date.now() }
}

export async function readAutosave(): Promise<Autosave | null> {
  try {
    const saved = await store(AUTOSAVE, 'readonly')
    return decodeAutosave(await request(saved.get(CURRENT) as IDBRequest<unknown>))
  } catch {
    return null
  }
}

export async function writeAutosave(doc: Doc): Promise<void> {
  try {
    const saved = await store(AUTOSAVE, 'readwrite')
    await request(saved.put({ id: CURRENT, json: toJSON(doc), at: Date.now() }))
  } catch {
    // Storage being full or blocked is not a reason to interrupt the drawing.
  }
}
