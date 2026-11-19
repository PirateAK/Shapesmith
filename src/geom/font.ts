import { fitPolyline } from './fit'
import type { Vec } from './types'

/**
 * A single-stroke lettering font, drawn here rather than loaded from a file.
 *
 * Plaque work wants two different things from text: letters cut out as outlines,
 * and letters engraved as a centre line. This is the second — every glyph is the
 * path the bit follows, one stroke wide, so a 3 mm end mill engraves a 3 mm line
 * and the letters are ready for the machine with no offsetting and no filling.
 *
 * Glyphs are drawn in a 100-unit cap height with the baseline at y = 0, then
 * scaled, so a 20 mm size means 20 mm capitals. Curves are written as quadratic
 * curves and sampled here, then fitted back into arcs by the tracer's fitter —
 * an O comes out of the font as four arcs, not a forty-sided polygon, which is
 * what makes the letters worth cutting rather than merely legible.
 *
 * Capitals only: a plaque name in mixed case would need a proper lowercase set,
 * and a lowercase letter drawn as a shrunken capital reads worse than a capital.
 */

export interface Glyph {
  /** Space to the next letter, in font units. */
  advance: number
  /** Stroke centrelines, each a run of points. */
  strokes: Vec[][]
}

const P = (x: number, y: number): Vec => ({ x, y })

/** A run of points straight through the given corners. */
const line = (...pairs: [number, number][]): Vec[] => pairs.map(([x, y]) => P(x, y))

/** Quadratic curve, both ends included. */
function quad(
  x0: number,
  y0: number,
  cx: number,
  cy: number,
  x1: number,
  y1: number,
  steps = 10,
): Vec[] {
  const points: Vec[] = []
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const u = 1 - t
    points.push(P(u * u * x0 + 2 * u * t * cx + t * t * x1, u * u * y0 + 2 * u * t * cy + t * t * y1))
  }
  return points
}

/** Elliptical arc, both ends included; angles in degrees, counter-clockwise. */
function ellipse(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  from = 0,
  to = 360,
): Vec[] {
  const sweep = ((to - from) * Math.PI) / 180
  const steps = Math.max(6, Math.ceil(Math.abs(sweep) / 0.18))
  const points: Vec[] = []
  for (let i = 0; i <= steps; i++) {
    const angle = (from * Math.PI) / 180 + (sweep * i) / steps
    points.push(P(cx + Math.cos(angle) * rx, cy + Math.sin(angle) * ry))
  }
  return points
}

/** Join runs end to end, dropping the repeated point where two of them meet. */
function join(...parts: Vec[][]): Vec[] {
  const out: Vec[] = []
  for (const part of parts) {
    for (let i = 0; i < part.length; i++) {
      if (i === 0 && out.length > 0) {
        const last = out[out.length - 1]
        const first = part[0]
        if (Math.hypot(last.x - first.x, last.y - first.y) < 1e-6) continue
      }
      out.push(part[i])
    }
  }
  return out
}

const glyph = (advance: number, ...strokes: Vec[][]): Glyph => ({ advance, strokes })

const GLYPHS: Record<string, Glyph> = {
  A: glyph(64, line([0, 0], [32, 100], [64, 0]), line([11, 38], [53, 38])),
  B: glyph(
    60,
    line([0, 0], [0, 100]),
    join(quad(0, 100, 54, 100, 54, 78), quad(54, 78, 54, 56, 0, 56)),
    join(quad(0, 56, 58, 56, 58, 28), quad(58, 28, 58, 0, 0, 0)),
  ),
  // C and G are round letters, so their radius is half the cap height in both
  // directions: a circular bowl (31, 31) draws them two-thirds size next to the
  // O, which is the one thing that makes a word look wrong at a glance.
  C: glyph(62, ellipse(31, 50, 31, 50, 35, 325)),
  D: glyph(
    64,
    line([0, 0], [0, 100]),
    join(quad(0, 100, 62, 100, 62, 50), quad(62, 50, 62, 0, 0, 0)),
  ),
  E: glyph(56, line([56, 100], [0, 100], [0, 0], [56, 0]), line([0, 52], [46, 52])),
  F: glyph(54, line([0, 0], [0, 100], [54, 100]), line([0, 52], [44, 52])),
  // The bar meets the bowl where the bowl actually ends, so the two strokes join
  // instead of leaving a step: y = 38.5 on this ellipse is 346.7°, x = 65.
  G: glyph(66, ellipse(33, 50, 33, 50, 25, 346.7), line([46, 38.5], [65, 38.5])),
  H: glyph(62, line([0, 0], [0, 100]), line([62, 0], [62, 100]), line([0, 50], [62, 50])),
  I: glyph(34, line([17, 100], [17, 0])),
  J: glyph(
    52,
    join(line([46, 100], [46, 24]), quad(46, 24, 46, 0, 23, 0), quad(23, 0, 0, 0, 0, 22)),
  ),
  K: glyph(60, line([0, 0], [0, 100]), line([60, 100], [0, 40]), line([18, 54], [60, 0])),
  L: glyph(54, line([0, 100], [0, 0], [54, 0])),
  M: glyph(76, line([0, 0], [0, 100], [38, 36], [76, 100], [76, 0])),
  N: glyph(64, line([0, 0], [0, 100], [64, 0], [64, 100])),
  O: glyph(66, ellipse(33, 50, 33, 50)),
  P: glyph(
    58,
    line([0, 0], [0, 100]),
    join(quad(0, 100, 52, 100, 52, 75), quad(52, 75, 52, 50, 0, 50)),
  ),
  Q: glyph(66, ellipse(33, 50, 33, 50), line([40, 22], [64, -6])),
  R: glyph(
    60,
    line([0, 0], [0, 100]),
    join(quad(0, 100, 52, 100, 52, 74), quad(52, 74, 52, 48, 0, 48)),
    line([26, 48], [60, 0]),
  ),
  S: glyph(
    58,
    join(
      quad(57, 88, 57, 100, 28, 100),
      quad(28, 100, 0, 100, 0, 78),
      quad(0, 78, 0, 58, 29, 55),
      quad(29, 55, 58, 52, 58, 26),
      quad(58, 26, 58, 0, 28, 0),
      quad(28, 0, 0, 0, 0, 12),
    ),
  ),
  T: glyph(58, line([0, 100], [58, 100]), line([29, 100], [29, 0])),
  U: glyph(
    62,
    join(
      line([0, 100], [0, 26]),
      quad(0, 26, 0, 0, 31, 0),
      quad(31, 0, 62, 0, 62, 26),
      line([62, 26], [62, 100]),
    ),
  ),
  V: glyph(62, line([0, 100], [31, 0], [62, 100])),
  W: glyph(84, line([0, 100], [20, 0], [42, 64], [64, 0], [84, 100])),
  X: glyph(60, line([0, 100], [60, 0]), line([60, 100], [0, 0])),
  Y: glyph(60, line([0, 100], [30, 52], [60, 100]), line([30, 52], [30, 0])),
  Z: glyph(58, line([0, 100], [58, 100], [0, 0], [58, 0])),

  '0': glyph(60, ellipse(30, 50, 30, 50)),
  '1': glyph(34, line([6, 80], [22, 100], [22, 0])),
  '2': glyph(
    58,
    join(
      quad(0, 80, 0, 100, 29, 100),
      quad(29, 100, 58, 100, 58, 76),
      quad(58, 76, 58, 52, 24, 26),
      line([24, 26], [0, 0], [58, 0]),
    ),
  ),
  '3': glyph(
    58,
    join(
      quad(0, 100, 56, 100, 56, 78),
      quad(56, 78, 56, 56, 24, 56),
      quad(24, 56, 56, 56, 56, 28),
      quad(56, 28, 56, 0, 0, 0),
    ),
  ),
  '4': glyph(58, line([44, 0], [44, 100], [0, 34], [58, 34])),
  '5': glyph(
    58,
    line([56, 100], [6, 100], [4, 56]),
    join(quad(4, 58, 58, 64, 58, 30), quad(58, 30, 58, 0, 0, 0)),
  ),
  '6': glyph(
    58,
    join(
      quad(50, 100, 4, 84, 4, 40),
      quad(4, 40, 4, 0, 29, 0),
      quad(29, 0, 56, 0, 56, 26),
      quad(56, 26, 56, 52, 29, 52),
      quad(29, 52, 2, 52, 4, 34),
    ),
  ),
  '7': glyph(56, line([0, 100], [56, 100], [16, 0])),
  '8': glyph(58, ellipse(29, 76, 27, 24), ellipse(29, 25, 27, 25)),
  '9': glyph(58, ellipse(29, 74, 27, 26), line([56, 54], [56, 0])),

  ' ': glyph(30),
  '.': glyph(24, ellipse(11, 6, 4, 4)),
  ',': glyph(24, line([11, 10], [11, 2], [3, -12])),
  '-': glyph(40, line([4, 50], [36, 50])),
  "'": glyph(22, line([11, 100], [11, 76])),
  '"': glyph(30, line([8, 100], [8, 78]), line([22, 100], [22, 78])),
  '!': glyph(26, line([13, 100], [13, 34]), ellipse(13, 8, 3.5, 3.5)),
  '?': glyph(
    52,
    join(quad(0, 84, 0, 100, 24, 100), quad(24, 100, 48, 100, 48, 78), quad(48, 78, 48, 58, 24, 50), line([24, 50], [24, 34])),
    ellipse(24, 8, 3.5, 3.5),
  ),
  '/': glyph(46, line([0, 0], [46, 100])),
  '(': glyph(30, quad(26, 110, 0, 82, 0, 50)),
  ')': glyph(30, quad(4, 110, 30, 82, 30, 50)),
  ':': glyph(24, ellipse(11, 64, 3.5, 3.5), ellipse(11, 10, 3.5, 3.5)),
  '+': glyph(56, line([6, 50], [50, 50]), line([28, 72], [28, 28])),
  '=': glyph(56, line([6, 62], [50, 62]), line([6, 38], [50, 38])),
  // One continuous stroke: the arm up from the bottom right, round the top loop,
  // down into the lower bowl and out to the arm tip.
  '&': glyph(
    64,
    join(
      line([56, 0], [14, 48]),
      quad(14, 48, 2, 64, 12, 80),
      quad(12, 80, 24, 98, 38, 88),
      quad(38, 88, 50, 78, 36, 64),
      quad(36, 64, 22, 52, 12, 44),
      quad(12, 44, 0, 34, 2, 18),
      quad(2, 18, 4, 0, 22, 0),
      quad(22, 0, 40, 0, 54, 16),
    ),
  ),
  '#': glyph(
    62,
    line([8, 0], [20, 100]),
    line([32, 0], [44, 100]),
    line([0, 34], [52, 34]),
    line([0, 66], [52, 66]),
  ),
  '*': glyph(46, line([23, 96], [23, 56]), line([6, 86], [40, 66]), line([40, 86], [6, 66])),
  '°': glyph(30, ellipse(15, 86, 9, 9)),
}

/** The glyph for a character: capitals only, so a lowercase letter uses its capital. */
export function glyphFor(character: string): Glyph | null {
  const upper = character.toUpperCase()
  return GLYPHS[upper] ?? null
}

export interface TextOptions {
  /** Cap height in millimetres. */
  size: number
  /** Extra space between letters, in millimetres. */
  spacing?: number
  /** Where x = 0 sits: the left edge, the middle, or the right edge. */
  align?: 'left' | 'centre' | 'right'
}

export interface TextShape {
  points: Vec[]
  edges: { a: number; b: number; bulge: number }[]
}

export interface TextBlock {
  shapes: TextShape[]
  /** Outline width of the whole word, before alignment offsets. */
  width: number
  /** Cap height, and how far below the baseline anything reaches. */
  height: number
  descender: number
  /** Characters the font has no glyph for, so the caller can say so. */
  missing: string[]
}

/**
 * Lay text out into lines and arcs, in millimetres.
 *
 * The baseline sits at y = 0 and the letters grow upwards and to the right, so
 * the caller places the word by choosing where that point goes.
 */
export function textBlock(text: string, options: TextOptions): TextBlock {
  const size = Math.max(1, options.size)
  const scale = size / 100
  const spacing = options.spacing ?? size * 0.08
  const tolerance = Math.min(0.12, Math.max(0.02, size / 400))

  const shapes: TextShape[] = []
  const missing: string[] = []
  let cursor = 0
  let descender = 0

  for (const character of text) {
    const glyph = glyphFor(character)
    if (!glyph) {
      if (character.trim() !== '') missing.push(character)
      cursor += size * 0.3
      continue
    }

    for (const stroke of glyph.strokes) {
      if (stroke.length < 2) continue
      const points = stroke.map((point) => ({
        x: cursor + point.x * scale,
        y: point.y * scale,
      }))
      for (const point of points) {
        if (point.y < descender) descender = point.y
      }
      const first = points[0]
      const last = points[points.length - 1]
      const closed = points.length > 3 && Math.hypot(first.x - last.x, first.y - last.y) < 1e-9
      const fitted = fitPolyline(points, tolerance, closed)
      if (fitted.edges.length > 0) shapes.push({ points: fitted.points, edges: fitted.edges })
    }

    cursor += glyph.advance * scale + spacing
  }

  const width = Math.max(0, cursor - spacing)
  const shift =
    options.align === 'centre' ? -width / 2 : options.align === 'right' ? -width : 0

  if (shift !== 0) {
    for (const shape of shapes) {
      for (const point of shape.points) point.x += shift
    }
  }

  return { shapes, width, height: size, descender, missing }
}

/** Width of a word in millimetres, for placing it without drawing it. */
export function textWidth(text: string, options: TextOptions): number {
  return textBlock(text, options).width
}
