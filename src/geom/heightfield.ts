/**
 * A surface carved by a bit, as a grid of heights.
 *
 * This is the honest way to preview a router cut without pretending to be a
 * simulator: every point of the stock is either untouched or has been reached by
 * the cutter's profile at some distance from the path. So the surface height is a
 * function of one number — the distance from that point to the nearest point of
 * the path — and that distance can be computed for the whole grid at once instead
 * of segment by segment.
 *
 * The distance comes from a chamfer transform over a rasterised copy of the paths:
 * two sweeps over the grid, which is linear and fast enough to redraw while you
 * drag a slider. It is accurate to about a pixel, which at preview resolution is a
 * fraction of a millimetre — far finer than the difference between a 60° and a 90°
 * V-bit.
 */

import { carveDepth, type BitProfile } from './bit'
import type { Box, Vec } from './types'

export interface HeightField {
  width: number
  height: number
  /** Millimetres per pixel. */
  scale: number
  minX: number
  /** World y of the bottom edge of the grid. */
  minY: number
  maxY: number
  /** Height relative to the untouched surface, in mm: 0 is stock, negative is cut. */
  heightMm: Float32Array
}

export interface HeightFieldOptions {
  /** Paths in millimetres, document coordinates. */
  polylines: Vec[][]
  bounds: Box
  bit: BitProfile
  /** How deep the paths are cut, in millimetres. */
  depth: number
  /** Pixels along the longer side of the grid. */
  resolution?: number
  /** Margin around the geometry, in millimetres. */
  padding?: number
}

const FAR = 1e6

/** Mark the cells a path passes through. */
function rasterise(polylines: Vec[][], grid: Float32Array, width: number, height: number, options: {
  minX: number
  maxY: number
  scale: number
}): void {
  const toCol = (x: number) => (x - options.minX) / options.scale
  const toRow = (y: number) => (options.maxY - y) / options.scale

  const stamp = (col: number, row: number): void => {
    const c = Math.round(col)
    const r = Math.round(row)
    if (c < 0 || r < 0 || c >= width || r >= height) return
    grid[r * width + c] = 0
  }

  for (const line of polylines) {
    if (line.length === 0) continue
    if (line.length === 1) {
      stamp(toCol(line[0].x), toRow(line[0].y))
      continue
    }

    for (let i = 0; i + 1 < line.length; i++) {
      const a = line[i]
      const b = line[i + 1]
      const ax = toCol(a.x)
      const ay = toRow(a.y)
      const bx = toCol(b.x)
      const by = toRow(b.y)
      const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 0.45))
      for (let s = 0; s <= steps; s++) {
        const f = s / steps
        stamp(ax + (bx - ax) * f, ay + (by - ay) * f)
      }
    }
  }
}

/** Two-pass chamfer distance transform, in pixels. */
function chamfer(grid: Float32Array, width: number, height: number): void {
  const diag = Math.SQRT2

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x
      let d = grid[i]
      if (d === 0) continue

      if (x > 0) d = Math.min(d, grid[i - 1] + 1)
      if (y > 0) {
        d = Math.min(d, grid[i - width] + 1)
        if (x > 0) d = Math.min(d, grid[i - width - 1] + diag)
        if (x + 1 < width) d = Math.min(d, grid[i - width + 1] + diag)
      }
      grid[i] = d
    }
  }

  for (let y = height - 1; y >= 0; y--) {
    for (let x = width - 1; x >= 0; x--) {
      const i = y * width + x
      let d = grid[i]
      if (d === 0) continue

      if (x + 1 < width) d = Math.min(d, grid[i + 1] + 1)
      if (y + 1 < height) {
        d = Math.min(d, grid[i + width] + 1)
        if (x + 1 < width) d = Math.min(d, grid[i + width + 1] + diag)
        if (x > 0) d = Math.min(d, grid[i + width - 1] + diag)
      }
      grid[i] = d
    }
  }
}

/**
 * Several passes carved into one surface.
 *
 * Each pass is built on its own because each has its own bit and depth, but the
 * grids line up when they come from the same bounds and resolution. Where two
 * passes reach the same cell the deeper cut is what the wood shows — the same
 * thing a second pass does on the machine.
 */
export function mergeHeightFields(fields: HeightField[]): HeightField | null {
  const [first, ...rest] = fields
  if (!first) return null
  if (rest.length === 0) return first

  const heightMm = Float32Array.from(first.heightMm)
  for (const field of rest) {
    const sameGrid =
      field.width === first.width &&
      field.height === first.height &&
      field.scale === first.scale &&
      field.minX === first.minX &&
      field.minY === first.minY
    if (!sameGrid) throw new Error('height fields must share one grid to be merged')
    for (let i = 0; i < heightMm.length; i++) {
      if (field.heightMm[i] < heightMm[i]) heightMm[i] = field.heightMm[i]
    }
  }

  return { ...first, heightMm }
}

export function buildHeightField(options: HeightFieldOptions): HeightField {
  const padding = options.padding ?? 2
  const bounds: Box = options.bounds
  const spanX = Math.max(1e-6, bounds.maxX - bounds.minX) + padding * 2
  const spanY = Math.max(1e-6, bounds.maxY - bounds.minY) + padding * 2

  const resolution = Math.min(900, Math.max(48, Math.round(options.resolution ?? 340)))
  const scale = Math.max(spanX, spanY) / resolution
  const width = Math.max(2, Math.ceil(spanX / scale))
  const height = Math.max(2, Math.ceil(spanY / scale))

  const minX = bounds.minX - padding
  const maxY = bounds.maxY + padding
  const minY = maxY - height * scale

  const grid = new Float32Array(width * height).fill(FAR)
  rasterise(options.polylines, grid, width, height, { minX, maxY, scale })
  chamfer(grid, width, height)

  const heightMm = new Float32Array(width * height)
  const depth = Math.max(0, options.depth)
  if (depth > 0) {
    for (let i = 0; i < grid.length; i++) {
      const distance = grid[i] * scale
      const cut = carveDepth(options.bit, distance, depth)
      heightMm[i] = cut > 0 ? -cut : 0
    }
  }

  return { width, height, scale, minX, minY, maxY, heightMm }
}
