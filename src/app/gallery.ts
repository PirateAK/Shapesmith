import { parseJSON, toDXF, toSVG } from '../geom/export'
import type { Doc } from '../geom/types'
import { DRAWINGS, newId, request, store } from './db'
import { cutWithRelief } from '../geom/relief'
import { recipeSvg, shapeFromRecipe } from '../geom/library'
import type { SavedShape } from './shapes'

/**
 * The gallery: drawings kept in the browser, not on disk.
 *
 * IndexedDB rather than localStorage because a drawing can carry a reference
 * image, and a traced photo is megabytes — far past what localStorage will hold.
 * What is stored is the project JSON (the same text the JSON export writes) plus
 * a small vector thumbnail, so opening an entry gives back the real drawing and
 * every other file type is generated from it on demand. That way an SVG sitting
 * in the gallery can never be stale next to a drawing edited since.
 */

export type GalleryFormat = 'svg' | 'dxf' | 'json' | 'png'

export interface GalleryItem {
  id: string
  name: string
  /** Milliseconds since the epoch. */
  savedAt: number
  /** Project JSON — the source of truth for every tab. */
  json: string
  /** `data:image/svg+xml,…` tile image, drawn from the same geometry. */
  thumb: string
}

/** Every saved drawing, newest first. */
export async function listDrawings(): Promise<GalleryItem[]> {
  const drawings = await store(DRAWINGS, 'readonly')
  const items = await request(drawings.getAll() as IDBRequest<GalleryItem[]>)
  return items.sort((a, b) => b.savedAt - a.savedAt)
}

/** Add or replace one entry. */
export async function saveDrawing(item: GalleryItem): Promise<void> {
  const drawings = await store(DRAWINGS, 'readwrite')
  await request(drawings.put(item))
}

export async function removeDrawing(id: string): Promise<void> {
  const drawings = await store(DRAWINGS, 'readwrite')
  await request(drawings.delete(id))
}

/**
 * The tile image, as an SVG data URL.
 *
 * Vector rather than a bitmap so a saved drawing looks sharp at any tile size and
 * costs a few hundred bytes. `padding` leaves the outline clear of the tile edge,
 * and the stroke is thickened because a 0.3 mm line vanishes when a whole plaque
 * is squeezed into 150 px.
 */
export function thumbnailUrl(doc: Doc): string {
  const svg = toSVG(doc, { padding: 4, strokeWidth: 0.8 })
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

/**
 * The text shown in, and downloaded from, a format tab.
 *
 * SVG and DXF apply the drawing's own cutter compensation, so the file the
 * gallery hands you is the path the bit travels, not just the line drawn.
 */
/**
 * The geometry an export of this drawing contains: the compensated path when the
 * drawing stores a bit, otherwise the drawn line. Corner relief rides along with
 * the cut path, since it is part of what the machine has to do.
 */
export function exportGeometry(doc: Doc, options: { relief?: boolean } = {}): Doc {
  const cut = doc.kerf ? cutWithRelief(doc, doc.kerf, options) : null
  return cut?.doc ?? doc
}

export function drawingText(item: GalleryItem, format: Exclude<GalleryFormat, 'png'>): string {
  if (format === 'json') return item.json
  const doc = parseJSON(item.json)
  const out = exportGeometry(doc)
  return format === 'svg' ? toSVG(out, { name: doc.name }) : toDXF(out)
}

export function mimeFor(format: GalleryFormat): string {
  if (format === 'svg') return 'image/svg+xml'
  if (format === 'dxf') return 'application/dxf'
  if (format === 'json') return 'application/json'
  return 'image/png'
}

/** A file name that is safe on Windows, macOS and Linux alike. */
export function fileFor(name: string, format: GalleryFormat): string {
  const base =
    name
      .trim()
      .replace(/[\\/:*?"<>|]+/g, '-')
      .replace(/\s+/g, ' ')
      .replace(/^\.+/, '')
      .slice(0, 80) || 'drawing'
  return `${base}.${format}`
}

/**
 * Turn a drawing into a PNG at a readable size.
 *
 * The stored thumbnail is SVG, so this is how the PNG tab and its download are
 * produced: drawn into a canvas at up to `maxWidth` pixels, keeping the drawing's
 * own aspect ratio.
 */
export async function rasterise(
  url: string,
  maxWidth = 1600,
): Promise<{ dataUrl: string; width: number; height: number } | null> {
  if (typeof Image === 'undefined' || typeof document === 'undefined') return null

  const image = new Image()
  const loaded = new Promise<boolean>((resolve) => {
    image.onload = () => resolve(true)
    image.onerror = () => resolve(false)
  })
  image.src = url
  if (!(await loaded)) return null

  const naturalW = image.naturalWidth || image.width || 300
  const naturalH = image.naturalHeight || image.height || 200
  const scale = Math.min(1, maxWidth / naturalW)
  const width = Math.max(1, Math.round(naturalW * scale))
  const height = Math.max(1, Math.round(naturalH * scale))

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  // White paper, so a PNG dropped next to a photo does not look like a cutout.
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, width, height)
  ctx.drawImage(image, 0, 0, width, height)

  return { dataUrl: canvas.toDataURL('image/png'), width, height }
}

/* ------------------------------------------------------------------ *
 * Backup and restore
 * ------------------------------------------------------------------ */

/**
 * The whole gallery in one file.
 *
 * The gallery only lives in this browser, so a backup is the way to move it to
 * another machine, keep it beside the drawings' JSON exports, or get it back
 * after clearing site data. Each entry is stored as the project JSON it already
 * is; the thumbnail is left out because it is drawn from that JSON on the way
 * back in, so a restored tile can never disagree with its drawing.
 *
 * The shape library travels with it. A drawing full of a shape you invented is
 * no use on another machine without the shape, and both live in the same
 * database, so one file carries both.
 */
export const BACKUP_FORMAT = 'shapesmith-gallery-backup'
export const BACKUP_VERSION = 1

export interface BackupFile {
  format: string
  version: number
  exportedAt: string
  drawings: { id: string; name: string; savedAt: number; json: string }[]
  /** Saved shapes; missing from a backup taken before the library was included. */
  shapes?: SavedShape[]
}

export function backupText(items: GalleryItem[], shapes: SavedShape[] = [], now = Date.now()): string {
  const file: BackupFile = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date(now).toISOString(),
    drawings: items
      .slice()
      .sort((a, b) => b.savedAt - a.savedAt)
      .map((item) => ({ id: item.id, name: item.name, savedAt: item.savedAt, json: item.json })),
    shapes: shapes
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((shape) => ({
        id: shape.id,
        name: shape.name,
        savedAt: shape.savedAt,
        points: shape.points.map((p) => ({ x: p.x, y: p.y })),
        edges: shape.edges.map((e) => ({ a: e.a, b: e.b, bulge: e.bulge })),
        width: shape.width,
        height: shape.height,
      })),
  }
  return `${JSON.stringify(file, null, 2)}\n`
}

/** How one half of the backup — drawings, or shapes — came through. */
export interface RestoreCounts {
  restored: number
  /** Already stored, left alone. */
  already: number
  /** Unreadable, dropped. */
  damaged: number
}

export interface RestoredGallery {
  /** Drawings to write, thumbnails already rebuilt. */
  entries: GalleryItem[]
  /** Shapes to add to the library. */
  shapes: SavedShape[]
  drawings: RestoreCounts
  library: RestoreCounts
}

/**
 * Read a saved shape back, or reject it.
 *
 * The size is measured from the recipe rather than trusted: a hand-edited or
 * mismatched width cannot then make a shape drop at the wrong scale. A record
 * with a point or an edge index out of range is rejected whole, because a
 * repaired half-shape is worse than a missing one.
 */
function readShapeRecord(record: unknown, now: number): SavedShape | null {
  const raw = record as Partial<SavedShape> | null
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.points) || !Array.isArray(raw.edges)) {
    return null
  }

  const points: { x: number; y: number }[] = []
  for (const point of raw.points as unknown[]) {
    const p = point as { x?: unknown; y?: unknown } | null
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return null
    points.push({ x: Number(p.x), y: Number(p.y) })
  }

  const edges: { a: number; b: number; bulge: number }[] = []
  for (const edge of raw.edges as unknown[]) {
    const e = edge as { a?: unknown; b?: unknown; bulge?: unknown } | null
    if (!e) return null
    const a = Number(e.a)
    const b = Number(e.b)
    if (!Number.isInteger(a) || !Number.isInteger(b)) return null
    if (a < 0 || b < 0 || a >= points.length || b >= points.length) return null
    edges.push({ a, b, bulge: Number.isFinite(e.bulge) ? Number(e.bulge) : 0 })
  }

  const measured = shapeFromRecipe({ points, edges })
  if (!measured) return null

  return {
    ...measured,
    id: typeof raw.id === 'string' && raw.id ? raw.id : newId(),
    name: (typeof raw.name === 'string' && raw.name.trim()) || 'shape',
    savedAt: Number.isFinite(raw.savedAt) ? Number(raw.savedAt) : now,
  }
}

/**
 * Read a backup into gallery entries and library shapes.
 *
 * An id that is already stored is skipped rather than overwritten: a backup
 * restored twice must not pile up copies, and an older backup must not replace a
 * drawing or shape changed since it was taken. Anything unreadable is counted
 * and dropped, so one bad record cannot lose the rest of the file.
 */
export function readBackup(
  text: string,
  existing: { drawings?: Iterable<string>; shapes?: Iterable<string> } = {},
  now = Date.now(),
): RestoredGallery {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('that file is not a Shapesmith gallery backup')
  }

  const file = raw as Partial<BackupFile> | null
  if (!file || typeof file !== 'object' || file.format !== BACKUP_FORMAT) {
    throw new Error('that file is not a Shapesmith gallery backup')
  }
  if (!Array.isArray(file.drawings) && !Array.isArray(file.shapes)) {
    throw new Error('that backup has nothing in it')
  }
  if (typeof file.version === 'number' && file.version > BACKUP_VERSION) {
    throw new Error('that backup was made by a newer version of Shapesmith')
  }

  const knownDrawings = new Set(existing.drawings ?? [])
  const entries: GalleryItem[] = []
  const drawings: RestoreCounts = { restored: 0, already: 0, damaged: 0 }

  for (const record of (file.drawings ?? []) as unknown[]) {
    const entry = record as Partial<GalleryItem> | null
    if (!entry || typeof entry !== 'object' || typeof entry.json !== 'string') {
      drawings.damaged++
      continue
    }

    const id = typeof entry.id === 'string' && entry.id ? entry.id : newId()
    if (knownDrawings.has(id)) {
      drawings.already++
      continue
    }

    let doc: Doc
    try {
      doc = parseJSON(entry.json)
    } catch {
      drawings.damaged++
      continue
    }

    knownDrawings.add(id)
    entries.push({
      id,
      name: (typeof entry.name === 'string' && entry.name.trim()) || doc.name || 'untitled',
      savedAt: Number.isFinite(entry.savedAt) ? Number(entry.savedAt) : now,
      json: entry.json,
      thumb: thumbnailUrl(doc),
    })
  }
  drawings.restored = entries.length

  const knownShapes = new Set(existing.shapes ?? [])
  const shapes: SavedShape[] = []
  const library: RestoreCounts = { restored: 0, already: 0, damaged: 0 }

  for (const record of (file.shapes ?? []) as unknown[]) {
    const id = (record as Partial<SavedShape> | null)?.id
    if (typeof id === 'string' && id && knownShapes.has(id)) {
      library.already++
      continue
    }

    const shape = readShapeRecord(record, now)
    if (!shape) {
      library.damaged++
      continue
    }
    if (knownShapes.has(shape.id)) {
      library.already++
      continue
    }

    knownShapes.add(shape.id)
    shapes.push(shape)
  }
  library.restored = shapes.length

  return { entries, shapes, drawings, library }
}

/**
 * What a restored entry is called while it is being ticked off.
 *
 * Drawings and shapes keep separate id spaces, so an id alone is not enough to
 * say which list a tick belongs to.
 */
export type RestoreKind = 'drawing' | 'shape'

export const restoreKey = (kind: RestoreKind, id: string): string => `${kind}:${id}`

/**
 * The part of a backup the user ticked in the preview.
 *
 * Restoring a whole file is only one answer; a backup from an old project is
 * usually a few drawings and none of the shapes, or vice versa. Anything not
 * ticked stays out of storage altogether — it is never written, so a drawing
 * you skip does not so much as replace one already on the shelf.
 */
export function pickRestored(
  result: RestoredGallery,
  chosen: Iterable<string>,
): { entries: GalleryItem[]; shapes: SavedShape[] } {
  const keys = new Set(chosen)
  return {
    entries: result.entries.filter((entry) => keys.has(restoreKey('drawing', entry.id))),
    shapes: result.shapes.filter((shape) => keys.has(restoreKey('shape', shape.id))),
  }
}

/**
 * A saved shape as a data-URL image, for the restore preview.
 *
 * Same drawing the palette tile shows, with the colours spelled out: an `<img>`
 * cannot inherit `currentColor`, so the stroke is set here rather than left to
 * the page.
 */
export function shapeThumbUrl(shape: SavedShape): string {
  const svg = recipeSvg(shape, { stroke: '#22242b', strokeWidth: 1.6 })
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

/** Save a data URL as a file through the browser's download path. */
export function downloadDataUrl(dataUrl: string, filename: string): void {
  const link = document.createElement('a')
  link.href = dataUrl
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
}
