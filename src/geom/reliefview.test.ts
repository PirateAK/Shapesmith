import { describe, expect, it } from 'vitest'
import { buildHeightField, type HeightField } from './heightfield'
import { readZScale, renderRelief, shadeField, tiltLift, type ReliefImage, type ReliefView } from './reliefview'
import type { BitProfile } from './bit'
import type { Box, Vec } from './types'

const flat = (diameter = 4): BitProfile => ({ id: 'f', name: 'flat', kind: 'flat', diameter })

const bounds: Box = { minX: 0, minY: 0, maxX: 40, maxY: 20 }
const line: Vec[] = [
  { x: 5, y: 10 },
  { x: 35, y: 10 },
]

function field(depth = 2): HeightField {
  return buildHeightField({ polylines: [line], bounds, bit: flat(4), depth, resolution: 120, padding: 0 })
}

function render(
  view: ReliefView,
  options: { depth?: number; width?: number; height?: number; zScale?: number; thickness?: number } = {},
): ReliefImage {
  const f = field(options.depth ?? 2)
  const zScale = options.zScale ?? 1
  return renderRelief(f, shadeField(f, options.depth ?? 2, zScale), {
    view,
    width: options.width ?? 200,
    height: options.height ?? 160,
    maxDepth: options.depth ?? 2,
    margin: 4,
    zScale,
    thickness: options.thickness,
  })
}


const isPaper = (image: ReliefImage, x: number, y: number): boolean => {
  const p = (y * image.width + x) * 4
  return image.pixels[p] === 251 && image.pixels[p + 1] === 251 && image.pixels[p + 2] === 248
}

/** Bounding box of everything that is not paper. */
function extent(image: ReliefImage): { width: number; height: number; top: number; bottom: number } {
  let top = -1
  let bottom = -1
  let left = -1
  let right = -1
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (isPaper(image, x, y)) continue
      if (top < 0) top = y
      bottom = y
      if (left < 0 || x < left) left = x
      if (x > right) right = x
    }
  }
  return { width: right - left + 1, height: bottom - top + 1, top, bottom }
}

const brightest = (image: ReliefImage): number => {
  let best = 0
  for (let i = 0; i < image.pixels.length; i += 4) best = Math.max(best, image.pixels[i])
  return best
}

const darkest = (image: ReliefImage): number => {
  let worst = 255
  for (let i = 0; i < image.pixels.length; i += 4) worst = Math.min(worst, image.pixels[i])
  return worst
}

describe('shading the field', () => {

  it('paints untouched stock one colour and the cut darker', () => {
    const f = field(2)
    const colours = shadeField(f, 2)
    const mid = Math.floor(f.width / 2)

    // A row well clear of the groove, and one on it.
    const stockRow = Math.floor(f.height * 0.1)
    const cutRow = Math.floor(f.height / 2)
    const stock = colours[(stockRow * f.width + mid) * 3]
    const cut = colours[(cutRow * f.width + mid) * 3]

    expect(stock).toBeGreaterThan(150)
    expect(cut).toBeLessThan(stock)
  })
})

describe('rendering the relief', () => {
  it('draws the board straight down by default, with paper around it', () => {
    const image = render({ yaw: 0, pitch: 0 })
    const box = extent(image)

    expect(box.width).toBeGreaterThan(box.height)
    expect(isPaper(image, 0, 0)).toBe(true)
    expect(isPaper(image, image.width - 1, image.height - 1)).toBe(true)
  })

  it('keeps the board’s aspect ratio straight down', () => {
    const image = render({ yaw: 0, pitch: 0 })
    const box = extent(image)
    // The field covers 40 × 20 mm.
    expect(box.width / box.height).toBeCloseTo(2, 0)
  })

  it('foreshortens the board as it tips up', () => {
    const flatImage = render({ yaw: 0, pitch: 0 })
    const tilted = render({ yaw: 0, pitch: Math.PI / 3 })

    const flatHeight = extent(flatImage).height
    const tiltedHeight = extent(tilted).height

    // cos(60°) of the ground height, plus the bit of height the cut adds.
    expect(tiltedHeight / flatHeight).toBeCloseTo(0.5, 1)
  })

  it('turns the board when yawed a quarter turn', () => {
    const straight = extent(render({ yaw: 0, pitch: 0 }))
    const turned = extent(render({ yaw: Math.PI / 2, pitch: 0 }))

    expect(turned.width / turned.height).toBeCloseTo(straight.height / straight.width, 1)
  })

  it('still shows the cut when the board is tipped', () => {
    const tipped = render({ yaw: 0.4, pitch: 1.1 })
    expect(brightest(tipped)).toBeGreaterThan(0)
    expect(darkest(tipped)).toBeLessThan(200)
  })

  it('draws an uncut board as plain stock', () => {
    const smooth = field(0)
    const image = renderRelief(smooth, shadeField(smooth, 2), {
      view: { yaw: 0, pitch: 0 },
      width: 120,
      height: 90,
      maxDepth: 2,
      margin: 4,
    })

    const box = extent(image)
    expect(box.width).toBeGreaterThan(10)
    // One shade across the whole surface: no gradient where there is no cut.
    const shades = new Set<number>()
    for (let y = box.top; y < box.top + box.height; y++) {
      for (let x = 0; x < image.width; x++) {
        if (isPaper(image, x, y)) continue
        shades.add(image.pixels[(y * image.width + x) * 4])
      }
    }
    expect(shades.size).toBe(1)
  })

  it('draws the same board whatever the exaggeration when nothing is cut', () => {
    const f = field(0)
    const straight = renderRelief(f, shadeField(f, 1, 8), {
      view: { yaw: 0.3, pitch: 0.9 },
      width: 120,
      height: 90,
      maxDepth: 2,
      margin: 4,
      zScale: 8,
    })
    const plain = renderRelief(f, shadeField(f, 1), {
      view: { yaw: 0.3, pitch: 0.9 },
      width: 120,
      height: 90,
      maxDepth: 2,
      margin: 4,
    })

    expect([...straight.pixels]).toEqual([...plain.pixels])
  })

  it('hangs the stock’s near face below the board when a thickness is given', () => {
    const view: ReliefView = { yaw: 0, pitch: 0.9 }
    const thin = extent(render(view, { depth: 2, thickness: 0 }))
    const thick = extent(render(view, { depth: 2, thickness: 19 }))

    // The board itself is unchanged; the extra rows are the side face.
    expect(thick.width).toBe(thin.width)
    expect(thick.height).toBeGreaterThan(thin.height)
    expect(thick.bottom).toBeGreaterThan(thin.bottom)

    // Straight down there is no side face to see.
    const flatThin = extent(render({ yaw: 0, pitch: 0 }, { depth: 2, thickness: 0 }))
    const flatThick = extent(render({ yaw: 0, pitch: 0 }, { depth: 2, thickness: 19 }))
    expect(flatThick).toEqual(flatThin)
  })

  it('lifts a height by height × sin(pitch) × exaggeration, exactly', () => {
    // Two millimetres below the surface, on a board tipped 60°.
    expect(tiltLift(-2, Math.PI / 3)).toBeCloseTo(-2 * Math.sin(Math.PI / 3), 6)
    expect(tiltLift(-2, Math.PI / 3, 4)).toBeCloseTo(-8 * Math.sin(Math.PI / 3), 6)
    // Straight down there is no height on the screen at all.
    expect(tiltLift(-2, 0, 8)).toBeCloseTo(0, 6)
    // Nonsense exaggeration is true scale, and level never goes past the board.
    expect(tiltLift(-1, Math.PI / 2, Number.NaN)).toBeCloseTo(-1, 2)
  })

  it('leaves the board the same size and place at any exaggeration', () => {
    const view: ReliefView = { yaw: 0.5, pitch: 0.9 }
    const plain = extent(render(view, { depth: 2, zScale: 1 }))
    const tall = extent(render(view, { depth: 2, zScale: 5 }))

    // Exaggeration bends the profile; the plan it sits on must not move, or the
    // cut would appear to shift across the board as you turn the slider.
    expect(tall).toEqual(plain)
  })

  it('makes the walls of a V-groove read harder as it is exaggerated', () => {
    const vBit: BitProfile = { id: 'v', name: 'v', kind: 'v', diameter: 12, angle: 90 }
    const f = buildHeightField({
      polylines: [line],
      bounds,
      bit: vBit,
      depth: 1,
      resolution: 160,
      padding: 0,
    })

    const plain = shadeField(f, 1)
    const tall = shadeField(f, 1, 5)
    const spread = (colours: Uint8ClampedArray): number => {
      let lo = 255
      let hi = 0
      for (let i = 0; i < colours.length; i += 3) {
        lo = Math.min(lo, colours[i])
        hi = Math.max(hi, colours[i])
      }
      return hi - lo
    }

    expect(spread(tall)).toBeGreaterThan(spread(plain))
  })

  it('treats a nonsense exaggeration as true scale', () => {
    expect(readZScale(0)).toBe(1)
    expect(readZScale(-4)).toBe(1)
    expect(readZScale(Number.NaN)).toBe(1)
    expect(readZScale(undefined)).toBe(1)
    expect(readZScale(4.5)).toBe(4.5)
    expect(readZScale(1000)).toBe(20)
  })

  it('fills the requested size', () => {
    const image = render({ yaw: 0, pitch: 0 }, { width: 90, height: 70 })
    expect([image.width, image.height]).toEqual([90, 70])
    expect(image.pixels.length).toBe(90 * 70 * 4)
  })
})
