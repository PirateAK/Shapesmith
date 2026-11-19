/**
 * The carved surface, seen from an angle you choose.
 *
 * The relief is a height field, not a mesh, and that makes a tilted view cheaper
 * than it sounds: an orthographic camera looking at a height field is a shear of
 * it. Rotate the board by `yaw` in plan, then each point moves up the screen by
 * its own height times sin(pitch) — so the view is a per-column walk along the
 * board with the surface profile drawn as a silhouette.
 *
 * That walk is why grooves can be looked into: from the near edge outwards, each
 * sample is drawn only where it rises above what has already been drawn nearer to
 * you, so a wall in front hides the floor behind it and a tilted board reads as a
 * solid rather than as a picture of one.
 *
 * Everything here is millimetres in, pixels out; no DOM, no canvas.
 */

import type { HeightField } from './heightfield'

export interface ReliefView {
  /** Rotation in plan, radians. 0 looks straight up the board's y axis. */
  yaw: number
  /** Elevation above the board, radians. 0 is straight down, π/2 is level with it. */
  pitch: number
}

export const DEFAULT_VIEW: ReliefView = { yaw: 0, pitch: 0 }

/**
 * How far a point `heightMm` above the stock moves towards the top of the screen
 * before the view is scaled to pixels. A cut has a negative height, so it moves
 * towards the viewer; exaggeration multiplies this and nothing else.
 */
export function tiltLift(heightMm: number, pitch: number, zScale = 1): number {
  const p = Math.min(Math.PI / 2 - 0.02, Math.max(0, pitch))
  return heightMm * readZScale(zScale) * Math.sin(p)
}

export interface ReliefOptions {
  view: ReliefView
  width: number
  height: number
  /** Deepest cut, for the colour ramp. */
  maxDepth: number
  /** Space around the board, in pixels. */
  margin?: number
  /**
   * Vertical exaggeration: heights are drawn this many times taller than they
   * are. A woodworker calls it a "×4" profile; a 0.3 mm engraving on a 19 mm
   * board is invisible at true scale and obvious at eight. The colours still
   * follow the real depth, so the exaggeration changes how much you can see, not
   * how deep the cut is claimed to be.
   */
  zScale?: number
  /**
   * Stock thickness in millimetres, for the board's near side face. Without it a
   * deep cut ends in mid-air where the board should have an edge; with it the
   * picture shows a slab, and a cut to full depth reads as coming out the other
   * side. Zero or absent draws the old flat plate.
   */
  thickness?: number
}

/** Exaggeration is for seeing, not for stretching: 1× up to 20×. */
export function readZScale(value: number | undefined): number {
  const z = Number(value)
  if (!Number.isFinite(z)) return 1
  return Math.min(20, Math.max(1, z))
}

export interface ReliefImage {
  width: number
  height: number
  /** RGBA, row-major, ready for `putImageData`. */
  pixels: Uint8ClampedArray<ArrayBuffer>
}

/** Paper behind the board, matching the drawing canvas. */
const PAPER: [number, number, number] = [251, 251, 248]

/** Light from the upper left, a little in front: enough to read a V-groove. */
const LIGHT = { x: -0.5, y: 0.55, z: 0.72 }

/**
 * Colour for every cell of the field: wood on the surface, darker with depth and
 * shaded by the surface's own slope.
 */
export function shadeField(field: HeightField, maxDepth: number, zScale = 1): Uint8ClampedArray<ArrayBuffer> {
  const { width, height, heightMm: h, scale } = field
  // The walls of a groove are drawn taller when exaggerated, so the light must
  // see the same exaggerated slope or the shading and the silhouette disagree.
  const z = readZScale(zScale)
  const out = new Uint8ClampedArray(width * height * 3)
  const depth = Math.max(1e-6, maxDepth)
  const llen = Math.hypot(LIGHT.x, LIGHT.y, LIGHT.z)

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x
      const left = h[y * width + Math.max(0, x - 1)]
      const right = h[y * width + Math.min(width - 1, x + 1)]
      const up = h[Math.max(0, y - 1) * width + x]
      const down = h[Math.min(height - 1, y + 1) * width + x]

      // Row up is +y in the document, so the vertical slope is (down - up).
      const slopeX = ((right - left) / (2 * scale)) * z
      const slopeY = ((down - up) / (2 * scale)) * z
      const nx = -slopeX
      const ny = -slopeY
      const nz = 1
      const nlen = Math.hypot(nx, ny, nz)
      const lambert = Math.max(0, (nx * LIGHT.x + ny * LIGHT.y + nz * LIGHT.z) / (nlen * llen))

      const cut = Math.min(1, -h[i] / depth)
      const wood = 1 - cut
      const shade = 0.6 + 0.4 * lambert
      const p = i * 3
      out[p] = Math.min(255, (226 * wood + 118 * cut) * shade)
      out[p + 1] = Math.min(255, (203 * wood + 84 * cut) * shade)
      out[p + 2] = Math.min(255, (168 * wood + 50 * cut) * shade)
    }
  }

  return out
}

/**
 * Render the shaded field from a given view.
 *
 * Columns of the output are walked along the board's rotated y axis; each column
 * is filled from the near edge outwards, so nearer surface hides farther surface.
 */
export function renderRelief(
  field: HeightField,
  colours: Uint8ClampedArray,
  options: ReliefOptions,
): ReliefImage {
  const { width, height } = options
  const pixels = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = PAPER[0]
    pixels[i + 1] = PAPER[1]
    pixels[i + 2] = PAPER[2]
    pixels[i + 3] = 255
  }

  const yaw = options.view.yaw
  const zScale = readZScale(options.zScale)
  const pitch = Math.min(Math.PI / 2 - 0.02, Math.max(0, options.view.pitch))
  const cosYaw = Math.cos(yaw)
  const sinYaw = Math.sin(yaw)
  const cosPitch = Math.cos(pitch)

  const boardW = field.width * field.scale
  const boardH = field.height * field.scale
  const halfW = boardW / 2
  const halfH = boardH / 2
  const centreX = field.minX + halfW
  const centreY = field.minY + halfH

  // Extent of the projection, so the board fills the view at any angle.
  const spanX = Math.abs(halfW * cosYaw) + Math.abs(halfH * sinYaw)
  const groundY = Math.abs(halfW * sinYaw) + Math.abs(halfH * cosYaw)
  const spanY = groundY * cosPitch

  // The near side face hangs below the board's own outline, so the fit has to
  // leave room for it — real geometry, unlike the headroom a cut never uses.
  const thickness = Math.max(0, options.thickness ?? 0)
  const sideMm = thickness * Math.sin(pitch)

  const margin = options.margin ?? 10
  const scale = Math.min(
    (width - margin * 2) / Math.max(1e-6, spanX * 2),
    (height - margin * 2) / Math.max(1e-6, spanY * 2 + sideMm),
  )
  const sideHeight = sideMm * scale

  // The board's own outline is the whole picture: nothing is raised above the
  // stock, and a cut projects towards the viewer rather than past the near edge,
  // so no headroom is reserved. That is also what keeps the board the same size
  // as the exaggeration goes up — the profile changes, the view does not.
  const originY = height / 2 + sideHeight / 2

  /**
   * Surface height and shaded colour at a board position, or null outside it.
   *
   * Both are interpolated from the same four cells. Reading the colour from the
   * nearest cell instead leaves a cliff flickering between stock and cut, column
   * by column, which is what a wall of vertical streaks is: the same geometry
   * sampled two different ways.
   */
  const sampleAt = (x: number, y: number): { h: number; r: number; g: number; b: number } | null => {
    const fx = (x - field.minX) / field.scale - 0.5
    const fy = (field.maxY - y) / field.scale - 0.5
    if (fx < -0.5 || fy < -0.5 || fx > field.width - 0.5 || fy > field.height - 0.5) return null

    const x0 = Math.max(0, Math.min(field.width - 1, Math.floor(fx)))
    const y0 = Math.max(0, Math.min(field.height - 1, Math.floor(fy)))
    const x1 = Math.min(field.width - 1, x0 + 1)
    const y1 = Math.min(field.height - 1, y0 + 1)
    const tx = Math.min(1, Math.max(0, fx - x0))
    const ty = Math.min(1, Math.max(0, fy - y0))
    const w00 = (1 - tx) * (1 - ty)
    const w10 = tx * (1 - ty)
    const w01 = (1 - tx) * ty
    const w11 = tx * ty

    const h = field.heightMm
    const i00 = y0 * field.width + x0
    const i10 = y0 * field.width + x1
    const i01 = y1 * field.width + x0
    const i11 = y1 * field.width + x1
    const c00 = i00 * 3
    const c10 = i10 * 3
    const c01 = i01 * 3
    const c11 = i11 * 3

    return {
      h: h[i00] * w00 + h[i10] * w10 + h[i01] * w01 + h[i11] * w11,
      r: colours[c00] * w00 + colours[c10] * w10 + colours[c01] * w01 + colours[c11] * w11,
      g: colours[c00 + 1] * w00 + colours[c10 + 1] * w10 + colours[c01 + 1] * w01 + colours[c11 + 1] * w11,
      b: colours[c00 + 2] * w00 + colours[c10 + 2] * w10 + colours[c01 + 2] * w01 + colours[c11 + 2] * w11,
    }
  }

  // Walk the board's own cells: fine enough that a groove is not stepped over,
  // coarse enough that a whole-board view is a few hundred samples per column.
  const step = Math.max(0.05, field.scale * 0.55)
  const spanGround = groundY
  const steps = Math.ceil((spanGround * 2) / step)

  for (let col = 0; col < width; col++) {
    const sx = (col + 0.5 - width / 2) / scale
    if (Math.abs(sx) > spanX) continue

    // Rows already filled for this column, from the board's near edge downwards.
    // The first sample only sets the edge: below it is paper, not stock.
    let bottom = height - 1
    let started = false
    // Colour of the last sample that was actually painted, which is the nearer
    // one at the bottom of the band about to be filled.
    let nearR = 0
    let nearG = 0
    let nearB = 0
    /** Where the board's near edge sits on the screen: the top of its side face. */
    let nearEdge = -1

    for (let s = 0; s <= steps; s++) {
      // From the near edge outwards: y' grows away from the viewer.
      const sy = -spanGround + (s / steps) * spanGround * 2
      // Undo the plan rotation to reach a board coordinate.
      const gx = centreX + sx * cosYaw - sy * sinYaw
      const gy = centreY + sx * sinYaw + sy * cosYaw

      const sample = sampleAt(gx, gy)
      if (!sample) continue
      const { h, r, g, b } = sample

      // Farther up the board is higher on the screen, and so is anything that
      // stands above the surface; a cut is below it, and hides behind the rim.
      const screenY = originY - (sy * cosPitch + tiltLift(h, pitch, zScale)) * scale
      const top = Math.max(0, Math.floor(screenY))

      if (!started) {
        started = true
        bottom = top
        nearEdge = top
        nearR = r
        nearG = g
        nearB = b
        continue
      }
      if (top >= bottom) {
        // This sample is hidden behind nearer material, which for a height field
        // means it is deeper than what is in front of it. Its colour is still the
        // colour of the wall that will be painted above it, so it is remembered:
        // that is what gives a cut face a gradient down into the floor instead of
        // a flat band of stock.
        nearR = r
        nearG = g
        nearB = b
        continue
      }

      // The band is a wall seen edge-on, so it runs from this sample's colour at
      // its top to the nearer sample's at its bottom. Painting it flat would make
      // a deep cut read as a shallow one, which is exactly what a preview must
      // not do.
      const span = bottom - top
      for (let y = top; y <= bottom; y++) {
        const f = (y - top) / span
        const p = (y * width + col) * 4
        pixels[p] = r + (nearR - r) * f
        pixels[p + 1] = g + (nearG - g) * f
        pixels[p + 2] = b + (nearB - b) * f
      }
      bottom = top
      nearR = r
      nearG = g
      nearB = b
      if (bottom <= 0) break
    }

    // The stock's near face, hanging from the edge of the board down to its
    // underside. Only the near one is drawn: the far side faces away, and the
    // underside is never in view from above.
    if (sideHeight >= 1 && nearEdge >= 0) {
      const end = Math.min(height - 1, Math.round(nearEdge + sideHeight))
      const span = Math.max(1, end - nearEdge)
      for (let y = nearEdge; y <= end; y++) {
        const f = (y - nearEdge) / span
        const p = (y * width + col) * 4
        pixels[p] = 178 - 44 * f
        pixels[p + 1] = 146 - 40 * f
        pixels[p + 2] = 106 - 32 * f
      }
    }
  }

  return { width, height, pixels }
}
