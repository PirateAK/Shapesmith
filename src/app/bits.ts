/**
 * The bit library: cutter profiles you have set up, kept beside the drawings.
 *
 * A profile is four numbers and a name, so this is a plain object store — but a
 * shop settles on a handful of bits and expects them to be there tomorrow, which
 * is exactly what the drawing's own kerf diameter is not: that is one number for
 * compensation, not a shape for a preview.
 *
 * Which bit cuts which pass is the drawing's business, not this library's, so it
 * lives in the document (`cutBits`) and travels with the file.
 */

import { BUILT_IN_BITS, readBit, type BitProfile } from '../geom/bit'
import { BITS, request, store } from './db'

export const isBuiltInBit = (id: string): boolean => BUILT_IN_BITS.some((bit) => bit.id === id)

/** Bits you saved, newest name order aside — sorted by name, like shapes. */
export async function listBits(): Promise<BitProfile[]> {
  const bits = await store(BITS, 'readonly')
  const items = await request(bits.getAll() as IDBRequest<BitProfile[]>)
  return items
    .map((raw) => readBit(raw, 'bit'))
    .filter((bit): bit is BitProfile => bit !== null)
    .sort((a, b) => a.name.localeCompare(b.name))
}

export async function saveBit(bit: BitProfile): Promise<void> {
  const bits = await store(BITS, 'readwrite')
  await request(bits.put(bit))
}

export async function removeBit(id: string): Promise<void> {
  const bits = await store(BITS, 'readwrite')
  await request(bits.delete(id))
}

