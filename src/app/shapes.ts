import { shapeFromRecipe, type LibraryShape } from '../geom/library'
import { request, store, SHAPES } from './db'
import type { Doc, Selection } from '../geom/types'
import { selectionToRecipe } from '../geom/library'

/**
 * Shapes you have made and kept, dropped into the palette alongside the built-in
 * stamps.
 *
 * A shape is stored as a recipe — relative geometry with its lower-left corner at
 * 0, 0 — not as a place on a drawing, so it can be dropped anywhere at any size.
 * The palette refers to one as `user:<id>` so a stamp id stays a plain string.
 */

export interface SavedShape extends LibraryShape {
  id: string
  name: string
  savedAt: number
}

export const USER_PREFIX = 'user:'

export const isUserStamp = (id: string): boolean => id.startsWith(USER_PREFIX)
export const shapeIdOf = (id: string): string => id.slice(USER_PREFIX.length)

export async function listShapes(): Promise<SavedShape[]> {
  const shapes = await store(SHAPES, 'readonly')
  const items = await request(shapes.getAll() as IDBRequest<SavedShape[]>)
  return items.sort((a, b) => a.name.localeCompare(b.name))
}

export async function saveShape(shape: SavedShape): Promise<void> {
  const shapes = await store(SHAPES, 'readwrite')
  await request(shapes.put(shape))
}

export async function removeShape(id: string): Promise<void> {
  const shapes = await store(SHAPES, 'readwrite')
  await request(shapes.delete(id))
}

/** Build a storable shape from what is selected on the board. */
export function shapeFromSelection(doc: Doc, sel: Selection, name: string, id: string): SavedShape | null {
  const recipe = selectionToRecipe(doc, sel)
  if (!recipe) return null

  const measured = shapeFromRecipe(recipe)
  if (!measured) return null

  return {
    ...measured,
    id,
    name: name.trim() || 'shape',
    savedAt: Date.now(),
  }
}
