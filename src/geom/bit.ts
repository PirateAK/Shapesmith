/**
 * Router bit profiles, and what they leave behind.
 *
 * A bit is described the way a machinist describes it — a kind, a diameter, and
 * an angle or a corner radius — rather than as a mesh, because the two questions
 * a preview has to answer are both one-dimensional:
 *
 *   widthAtDepth(bit, t)     how wide is the cut where the bit is t deep
 *   carveDepth(bit, x, t)    how deep is the cut x away from the centreline
 *
 * They are inverses of each other, and the tests check that: the width at which
 * carveDepth reaches zero is the width widthAtDepth returns. Everything here is
 * millimetres and degrees; nothing knows about the screen.
 */

export type BitKind = 'flat' | 'v' | 'ball' | 'bull'

export interface BitProfile {
  id: string
  name: string
  kind: BitKind
  /** The widest part of the cutter, in millimetres. */
  diameter: number
  /** Included angle of a V-bit, in degrees. */
  angle?: number
  /** Corner radius of a bull-nose, in millimetres. */
  radius?: number
}

export const BIT_KINDS: { id: BitKind; label: string }[] = [
  { id: 'flat', label: 'Endmill (flat)' },
  { id: 'v', label: 'V-bit' },
  { id: 'ball', label: 'Ball nose' },
  { id: 'bull', label: 'Bull nose' },
]

/** A useful starting set: the bits a wood shop actually reaches for. */
export const BUILT_IN_BITS: BitProfile[] = [
  { id: 'builtin-flat-6', name: '6 mm endmill', kind: 'flat', diameter: 6 },
  { id: 'builtin-flat-3', name: '3 mm endmill', kind: 'flat', diameter: 3 },
  { id: 'builtin-v-90', name: '90° V-bit', kind: 'v', diameter: 12.7, angle: 90 },
  { id: 'builtin-v-60', name: '60° V-bit', kind: 'v', diameter: 12.7, angle: 60 },
  { id: 'builtin-ball-6', name: '6 mm ball nose', kind: 'ball', diameter: 6 },
  { id: 'builtin-bull-12-3', name: '12 mm bull, 3 mm corners', kind: 'bull', diameter: 12, radius: 3 },
]

export const radiusOf = (bit: BitProfile): number => Math.max(0, bit.diameter) / 2

/** tan of half the included angle — the V-bit's slope away from the tip. */
function tanHalf(bit: BitProfile): number {
  const angle = Math.min(179, Math.max(1, bit.angle ?? 90))
  return Math.tan((angle * Math.PI) / 360)
}

/** How much of the bottom is flat, and how much is corner radius. */
function nose(bit: BitProfile): { flat: number; corner: number } {
  const radius = radiusOf(bit)
  if (bit.kind === 'ball') return { flat: 0, corner: radius }
  if (bit.kind === 'bull') {
    const corner = Math.min(radius, Math.max(0, bit.radius ?? 0))
    return { flat: radius - corner, corner }
  }
  return { flat: radius, corner: 0 }
}

/** Half the width of a round nose at `t` deep from its tip. */
function roundHalfWidth(corner: number, t: number): number {
  if (corner <= 0 || t <= 0) return 0
  if (t >= corner) return corner
  return Math.sqrt(2 * corner * t - t * t)
}

/**
 * The width of the cut, where the bit is `depth` deep.
 *
 * A flat bit makes a channel of its own diameter at any depth; a V-bit widens in
 * proportion to depth (that is what makes it a lettering bit); a ball nose widens
 * quickly then flattens off as it reaches its equator.
 */
export function widthAtDepth(bit: BitProfile, depth: number): number {
  const t = Math.max(0, depth)
  const radius = radiusOf(bit)
  if (t <= 0 || radius <= 0) return 0

  if (bit.kind === 'v') return Math.min(2 * radius, 2 * t * tanHalf(bit))

  const { flat, corner } = nose(bit)
  const half = Math.min(radius, flat + (corner > 0 ? roundHalfWidth(corner, t) : 0))
  return 2 * half
}

/**
 * How deep the cut is at `distance` from the centreline, for a cut commanded
 * `maxDepth` deep. Zero beyond the cutter's diameter: the bit's body cannot reach
 * there, and neither can the material it removes.
 */
export function carveDepth(bit: BitProfile, distance: number, maxDepth: number): number {
  const t = Math.max(0, maxDepth)
  const x = Math.abs(distance)
  const radius = radiusOf(bit)
  if (t <= 0 || radius <= 0 || x >= radius) return 0

  if (bit.kind === 'flat') return t

  if (bit.kind === 'v') {
    const height = x / tanHalf(bit)
    return Math.max(0, t - height)
  }

  const { flat, corner } = nose(bit)
  if (x <= flat) return t
  if (corner <= 0) return 0

  const reach = x - flat
  const height = corner - Math.sqrt(Math.max(0, corner * corner - reach * reach))
  return Math.max(0, t - height)
}

/** A short description for the panel, e.g. `90° V-bit · 12.7 mm`. */
export function describeBit(bit: BitProfile): string {
  const diameter = `${Number(bit.diameter.toFixed(2))} mm`
  switch (bit.kind) {
    case 'v':
      return `${Number((bit.angle ?? 90).toFixed(1))}° V-bit · ${diameter}`
    case 'ball':
      return `Ball nose · ${diameter}`
    case 'bull':
      return `Bull nose · ${diameter}, ${Number((bit.radius ?? 0).toFixed(2))} mm corners`
    default:
      return `Endmill · ${diameter}`
  }
}

/**
 * The cutter in cross-section, as inline SVG in a 40 × 40 tile.
 *
 * Side view, tip down: this is the shape that decides what the cut looks like, so
 * a 90° V and a ball nose should be told apart at a glance. Strokes follow
 * `currentColor` so a tile can take its button's colour.
 */
export function bitSectionSvg(bit: BitProfile, opts: { stroke?: string } = {}): string {
  const radius = radiusOf(bit) || 1
  const stroke = opts.stroke ?? 'currentColor'

  // Height of the cutting face above the tip, across the bottom.
  const profile: { x: number; y: number }[] = []
  const steps = 24
  for (let i = 0; i <= steps; i++) {
    const x = (i / steps) * radius
    let y = 0
    if (bit.kind === 'v') y = x / tanHalf(bit)
    else if (bit.kind !== 'flat') {
      const { flat, corner } = nose(bit)
      const reach = Math.max(0, x - flat)
      y = corner > 0 ? corner - Math.sqrt(Math.max(0, corner * corner - reach * reach)) : 0
    }
    profile.push({ x, y })
  }

  const top = Math.max(...profile.map((p) => p.y)) + radius * 0.6
  const points = [
    ...profile.map((p) => ({ x: -p.x, y: p.y })),
    { x: -radius, y: top },
    { x: radius, y: top },
    ...profile.slice().reverse().map((p) => ({ x: p.x, y: p.y })),
  ]

  const minX = -radius
  const maxX = radius
  const minY = 0
  const maxY = top
  const scale = 32 / Math.max(maxX - minX, maxY - minY || 1)
  const ox = 20 - ((minX + maxX) / 2) * scale
  const oy = 20 + ((minY + maxY) / 2) * scale
  const tx = (x: number) => ox + x * scale
  const ty = (y: number) => oy - y * scale

  const d = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${tx(p.x).toFixed(1)} ${ty(p.y).toFixed(1)}`)
    .join(' ')

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" aria-hidden="true"><path d="${d} Z" fill="none" stroke="${stroke}" stroke-width="1.4" stroke-linejoin="round"/></svg>`
}

/**
 * Read a bit profile back from a stored record or a hand-edited file.
 *
 * The numbers are clamped rather than refused: a bit with an impossible angle is
 * still recognisably a bit, and a preview that opens with a sane cutter beats one
 * that refuses to open at all.
 */
export function readBit(raw: unknown, fallbackId = ''): BitProfile | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Partial<BitProfile>

  const kinds: BitKind[] = ['flat', 'v', 'ball', 'bull']
  const kind = kinds.includes(value.kind as BitKind) ? (value.kind as BitKind) : null
  if (!kind) return null

  const diameter = Number(value.diameter)
  if (!Number.isFinite(diameter) || diameter <= 0) return null

  const bit: BitProfile = {
    id: typeof value.id === 'string' && value.id ? value.id : fallbackId,
    name: (typeof value.name === 'string' && value.name.trim()) || 'bit',
    kind,
    diameter: Math.min(200, Math.max(0.1, diameter)),
  }

  if (kind === 'v') {
    const angle = Number(value.angle)
    bit.angle = Number.isFinite(angle) ? Math.min(179, Math.max(1, angle)) : 90
  }
  if (kind === 'bull') {
    const corner = Number(value.radius)
    bit.radius = Number.isFinite(corner)
      ? Math.min(bit.diameter / 2, Math.max(0, corner))
      : bit.diameter / 4
  }

  return bit
}
