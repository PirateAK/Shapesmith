import { edgeBounds, sampleEdge } from './arc'
import type { Doc, Selection, Vec } from './types'

/**
 * The shape palette. Each stamp is drawn as real nodes and edges, so a stamp
 * dropped next to another piece welds to it like any hand-drawn segment.
 *
 * Points are relative to the drop point, in millimetres, sized by `s`.
 */

export type StampId =
  | 'triangle'
  | 'chevron'
  | 'caret'
  | 'wave'
  | 'quarterArc'
  | 'halfArc'
  | 'bracket'

export interface StampDef {
  id: StampId
  label: string
  hint: string
}

export const STAMPS: StampDef[] = [
  { id: 'triangle', label: 'Triangle', hint: 'Closed 3-sided shape' },
  { id: 'chevron', label: 'Chevron', hint: 'V pointing down' },
  { id: 'caret', label: 'Caret', hint: 'V pointing up' },
  { id: 'quarterArc', label: 'Quarter arc', hint: '90° arc' },
  { id: 'halfArc', label: 'Half arc', hint: '180° arc' },
  { id: 'bracket', label: 'Bracket', hint: '180° arc opened left' },
  { id: 'wave', label: 'S curve', hint: 'Two arcs sharing a node' },
]

const QUARTER = Math.tan(Math.PI / 8) // 90° sweep

export function stampRecipe(id: StampId, at: Vec, size: number): { points: Vec[]; edges: { a: number; b: number; bulge: number }[] } {
  const s = Math.max(4, size)
  const { x, y } = at
  switch (id) {
    case 'triangle':
      return {
        points: [
          { x: x - s / 2, y: y - s / 2 },
          { x: x + s / 2, y: y - s / 2 },
          { x, y: y + s / 2 },
        ],
        edges: [
          { a: 0, b: 1, bulge: 0 },
          { a: 1, b: 2, bulge: 0 },
          { a: 2, b: 0, bulge: 0 },
        ],
      }
    case 'chevron':
      return {
        points: [
          { x: x - s, y: y + s },
          { x, y },
          { x: x + s, y: y + s },
        ],
        edges: [
          { a: 0, b: 1, bulge: 0 },
          { a: 1, b: 2, bulge: 0 },
        ],
      }
    case 'caret':
      return {
        points: [
          { x: x - s, y },
          { x, y: y + s },
          { x: x + s, y },
        ],
        edges: [
          { a: 0, b: 1, bulge: 0 },
          { a: 1, b: 2, bulge: 0 },
        ],
      }
    case 'quarterArc':
      return {
        points: [
          { x: x - s / 2, y },
          { x: x + s / 2, y },
        ],
        edges: [{ a: 0, b: 1, bulge: QUARTER }],
      }
    case 'halfArc':
      return {
        points: [
          { x: x - s / 2, y },
          { x: x + s / 2, y },
        ],
        edges: [{ a: 0, b: 1, bulge: 1 }],
      }
    case 'bracket':
      return {
        points: [
          { x: x + s / 2, y: y - s / 2 },
          { x: x + s / 2, y: y + s / 2 },
        ],
        edges: [{ a: 0, b: 1, bulge: -1 }],
      }
    case 'wave':
      return {
        points: [
          { x: x - s / 2, y: y - s / 2 },
          { x, y },
          { x: x + s / 2, y: y + s / 2 },
        ],
        edges: [
          { a: 0, b: 1, bulge: 1 },
          { a: 1, b: 2, bulge: -1 },
        ],
      }
  }
}

/** Compact, weld-free copy of a selection, used for the clipboard. */
export function selectionToRecipe(doc: Doc, sel: Selection): {
  points: Vec[]
  edges: { a: number; b: number; bulge: number }[]
} | null {
  const ids: string[] = []
  const index = new Map<string, number>()

  const push = (id: string): number => {
    const existing = index.get(id)
    if (existing !== undefined) return existing
    const i = ids.length
    ids.push(id)
    index.set(id, i)
    return i
  }

  for (const id of sel.nodes) if (doc.nodes[id]) push(id)
  for (const id of sel.edges) {
    const e = doc.edges[id]
    if (!e) continue
    push(e.a)
    push(e.b)
  }

  const points = ids.map((id) => ({ x: doc.nodes[id].x, y: doc.nodes[id].y }))
  if (points.length === 0) return null

  const edges = [...sel.edges]
    .map((id) => doc.edges[id])
    .filter((e) => !!e)
    .map((e) => ({ a: index.get(e.a) as number, b: index.get(e.b) as number, bulge: e.bulge }))

  return { points, edges }
}

export function offsetRecipe(
  recipe: { points: Vec[]; edges: { a: number; b: number; bulge: number }[] },
  dx: number,
  dy: number,
) {
  return {
    points: recipe.points.map((p) => ({ x: p.x + dx, y: p.y + dy })),
    edges: recipe.edges.map((e) => ({ ...e })),
  }
}

export interface ShapeRecipe {
  points: Vec[]
  edges: { a: number; b: number; bulge: number }[]
}

/**
 * A small drawing of any recipe as inline SVG, sized to fit a square tile.
 *
 * The palette tiles and the restore preview both need this, and both need it to
 * look the same, so it lives here rather than in the page that happens to draw
 * it. Strokes inherit `currentColor` unless a colour is given, which is what lets
 * a tile pick up its button's colour and an `<img>` thumbnail be self-contained.
 */
export function recipeSvg(
  recipe: ShapeRecipe,
  opts: { stroke?: string; strokeWidth?: number } = {},
): string {
  const lines: Vec[][] = recipe.edges.map((e) =>
    sampleEdge(recipe.points[e.a], recipe.points[e.b], e.bulge, 24),
  )
  const marks = recipe.points.map((p) => [p, p] as Vec[])
  const all = [...lines.flat(), ...recipe.points]
  if (all.length === 0) return ''

  const minX = Math.min(...all.map((p) => p.x))
  const maxX = Math.max(...all.map((p) => p.x))
  const minY = Math.min(...all.map((p) => p.y))
  const maxY = Math.max(...all.map((p) => p.y))
  const w = maxX - minX || 1
  const h = maxY - minY || 1
  const scale = 34 / Math.max(w, h)
  const ox = 3 + (34 - w * scale) / 2
  const oy = 3 + (34 - h * scale) / 2
  const tx = (p: Vec) => ox + (p.x - minX) * scale
  const ty = (p: Vec) => oy + (maxY - p.y) * scale

  const d = lines
    .map((l) => `M ${l.map((p) => `${tx(p).toFixed(1)} ${ty(p).toFixed(1)}`).join(' L ')}`)
    .join(' ')
  // A shape saved from a lone marker point still needs to show something.
  const dots = marks
    .map(([p]) => `<circle cx="${tx(p).toFixed(1)}" cy="${ty(p).toFixed(1)}" r="1.6" fill="${opts.stroke ?? 'currentColor'}"/>`)
    .join('')
  const stroke = opts.stroke ?? 'currentColor'
  const width = opts.strokeWidth ?? 1.5

  // The namespace is what lets the same markup be used as a standalone image
  // (a data-URL thumbnail) as well as inlined in a button.
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" aria-hidden="true"><path d="${d}" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>${dots}</svg>`
}

/** A shape of your own, stored so it can be dropped anywhere like a stamp. */
export interface LibraryShape extends ShapeRecipe {
  /** Size of the drawn outline in mm — arcs included, not just the nodes. */
  width: number
  height: number
}

/**
 * Turn a copy of a selection into a reusable shape.
 *
 * The points are moved so the outline's lower-left corner sits at 0, 0: a shape
 * is a recipe, not a place on the board. The measured size includes arc bulges,
 * so a round-ended piece measures what it actually cuts.
 */
export function shapeFromRecipe(recipe: ShapeRecipe): LibraryShape | null {
  if (recipe.points.length === 0) return null

  const box = outlineBox(recipe)
  if (!box) return null

  return {
    points: recipe.points.map((p) => ({ x: p.x - box.minX, y: p.y - box.minY })),
    edges: recipe.edges.map((e) => ({ ...e })),
    width: box.maxX - box.minX,
    height: box.maxY - box.minY,
  }
}

/**
 * Lay a saved shape down with its lower-left corner at `at`, scaled so its
 * longest side is `size` millimetres.
 *
 * Longest side, not width: a tall border motif dropped with the same drag should
 * come out the same sort of size as a wide one, which is how the built-in stamps
 * behave.
 */
export function shapeRecipe(shape: LibraryShape, at: Vec, size: number): ShapeRecipe {
  const longest = Math.max(shape.width, shape.height)
  const scale = longest > 1e-9 ? Math.max(0.5, size) / longest : 1

  return {
    points: shape.points.map((p) => ({ x: at.x + p.x * scale, y: at.y + p.y * scale })),
    edges: shape.edges.map((e) => ({ ...e })),
  }
}

/**
 * Scale a recipe about `at` until its outline is exactly `width` wide.
 *
 * `size` is a nominal number — a chevron spans twice its size, and a saved shape
 * is scaled by its longest side — so a width typed for a stamp cannot simply be
 * passed through as a size. This measures the built outline, bulges included, and
 * corrects it, which makes the number in the box the width the piece comes out.
 *
 * Scaling is even, so a bulge rides along unchanged: the arc is still the same
 * fraction of a circle, just a larger one.
 */
export function scaleRecipeToWidth(recipe: ShapeRecipe, at: Vec, width: number): ShapeRecipe {
  if (!Number.isFinite(width) || width <= 0) return recipe

  const box = outlineBox(recipe)
  if (!box) return recipe
  const span = box.maxX - box.minX
  if (span <= 1e-9) return recipe

  const scale = width / span
  return {
    points: recipe.points.map((p) => ({
      x: at.x + (p.x - at.x) * scale,
      y: at.y + (p.y - at.y) * scale,
    })),
    edges: recipe.edges.map((e) => ({ ...e })),
  }
}

/** Bounds of a recipe's drawn outline, bulges included. */
function outlineBox(recipe: ShapeRecipe): { minX: number; minY: number; maxX: number; maxY: number } | null {
  if (recipe.points.length === 0) return null

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  const grow = (box: { minX: number; minY: number; maxX: number; maxY: number }): void => {
    if (box.minX < minX) minX = box.minX
    if (box.minY < minY) minY = box.minY
    if (box.maxX > maxX) maxX = box.maxX
    if (box.maxY > maxY) maxY = box.maxY
  }

  for (const p of recipe.points) {
    grow({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y })
  }
  for (const e of recipe.edges) {
    const a = recipe.points[e.a]
    const b = recipe.points[e.b]
    if (!a || !b || Math.abs(e.bulge) < 1e-9) continue
    grow(edgeBounds(a, b, e.bulge))
  }

  return { minX, minY, maxX, maxY }
}
