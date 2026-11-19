import { arcInfo, mod2pi } from './arc'
import { fitPath } from './trace'
import type { Vec } from './types'

/**
 * Reading other people's geometry: SVG and DXF.
 *
 * A plaque needs letters, and a CNC user has files — lettering drawn in Inkscape,
 * a motif from a supplier, an old design from another program. This turns those
 * into the same node-and-edge geometry everything else works on, so the kerf, the
 * crossing check, the mirror and the exports all apply without a second code path.
 *
 * Straight lines, rectangles and circles come in exactly. Curves and ellipses are
 * sampled and then fitted back into lines and arcs with the tracer's own fitter,
 * so what arrives is editable geometry rather than a cloud of points.
 */

export interface ImportShape {
  points: Vec[]
  edges: { a: number; b: number; bulge: number }[]
  closed: boolean
}

export interface ImportResult {
  shapes: ImportShape[]
  /** Kinds of thing that were not understood, for the status bar. */
  skipped: string[]
  /** Outline size of what came in, in millimetres. */
  width: number
  height: number
}

const empty = (): ImportResult => ({ shapes: [], skipped: [], width: 0, height: 0 })

const MM_PER_INCH = 25.4
const MM_PER_POINT = MM_PER_INCH / 72
const MM_PER_PX = MM_PER_INCH / 96

/** Fit tolerance for sampled curves, in millimetres. */
const FIT_TOLERANCE = 0.15

/* ------------------------------------------------------------------ *
 * Matrices
 * ------------------------------------------------------------------ */

/** x' = a·x + c·y + e, y' = b·x + d·y + f — the SVG convention. */
export type Matrix = [number, number, number, number, number, number]

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0]

export function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ]
}

const apply = (m: Matrix, p: Vec): Vec => ({
  x: m[0] * p.x + m[2] * p.y + m[4],
  y: m[1] * p.x + m[3] * p.y + m[5],
})

/** Does this matrix keep circles round? Uniform scale and rotation only. */
function isSimilarity(m: Matrix): boolean {
  const sx = m[0] * m[0] + m[1] * m[1]
  const sy = m[2] * m[2] + m[3] * m[3]
  const skew = m[0] * m[2] + m[1] * m[3]
  const scale = Math.max(sx, sy)
  if (scale < 1e-12) return false
  return Math.abs(sx - sy) / scale < 1e-6 && Math.abs(skew) / scale < 1e-6
}

const determinant = (m: Matrix): number => m[0] * m[3] - m[1] * m[2]

function parseTransform(text: string): Matrix {
  let out: Matrix = IDENTITY
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g
  let match: RegExpExecArray | null
  while ((match = re.exec(text))) {
    const nums = numbersOf(match[2])
    const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = nums
    let step: Matrix = IDENTITY
    switch (match[1]) {
      case 'matrix':
        step = [a, b, c, d, e, f]
        break
      case 'translate':
        step = [1, 0, 0, 1, a, b]
        break
      case 'scale':
        step = [a, 0, 0, nums.length > 1 ? b : a, 0, 0]
        break
      case 'rotate': {
        const rad = (a * Math.PI) / 180
        const cos = Math.cos(rad)
        const sin = Math.sin(rad)
        const spin: Matrix = [cos, sin, -sin, cos, 0, 0]
        step =
          nums.length >= 3
            ? multiply(multiply([1, 0, 0, 1, b, c], spin), [1, 0, 0, 1, -b, -c])
            : spin
        break
      }
      case 'skewX':
        step = [1, 0, Math.tan((a * Math.PI) / 180), 1, 0, 0]
        break
      case 'skewY':
        step = [1, Math.tan((a * Math.PI) / 180), 0, 1, 0, 0]
        break
    }
    out = multiply(out, step)
  }
  return out
}

function numbersOf(text: string): number[] {
  return (text.match(/-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []).map(Number)
}

/* ------------------------------------------------------------------ *
 * Building shapes
 * ------------------------------------------------------------------ */

interface Piece {
  to: Vec
  /** 0 for a straight line; a bulge for an arc. */
  bulge: number
}

/**
 * Assemble one subpath from exact pieces, or flatten and fit when a curve got in.
 *
 * Exact when it can be: a rectangle stays four lines and a circle stays two arcs,
 * which is what makes an import worth having rather than tracing your own file.
 */
function shapeFrom(start: Vec, pieces: Piece[], closed: boolean, sampled: Vec[] | null): ImportShape {
  if (sampled) return sampledShape(sampled, closed)

  const points: Vec[] = [start]
  const edges: { a: number; b: number; bulge: number }[] = []
  for (const piece of pieces) {
    const last = points[points.length - 1]
    if (Math.hypot(last.x - piece.to.x, last.y - piece.to.y) < 1e-9) {
      // A zero-length piece still closes a ring cleanly; keep its arc if it has one.
      if (Math.abs(piece.bulge) > 1e-9 && edges.length > 0) edges[edges.length - 1].bulge = piece.bulge
      continue
    }
    points.push(piece.to)
    edges.push({ a: points.length - 2, b: points.length - 1, bulge: piece.bulge })
  }

  if (closed && points.length > 2) {
    const first = points[0]
    const last = points[points.length - 1]
    if (Math.hypot(first.x - last.x, first.y - last.y) < 1e-9) {
      // The last piece already landed on the start; drop the duplicate point.
      points.pop()
      const lastEdge = edges[edges.length - 1]
      if (lastEdge && lastEdge.b === points.length) lastEdge.b = 0
    } else {
      // A ring closing on itself: the return edge is part of the outline.
      edges.push({ a: points.length - 1, b: 0, bulge: 0 })
    }
  }

  return { points, edges, closed }
}

/**
 * Fit a sampled outline into lines and arcs.
 *
 * A ring is fitted as an open curve that happens to end where it started, then
 * closed by merging the two ends. Feeding a whole ring to the closed fitter
 * rotates the outline before splitting it, which rounds off the very corners an
 * import is supposed to keep exact.
 */
function sampledShape(samples: Vec[], closed: boolean): ImportShape {
  if (!closed) {
    const fitted = fitPath({ points: samples, closed: false }, FIT_TOLERANCE, true)
    return { points: fitted.points, edges: fitted.edges, closed: false }
  }

  const fitted = fitPath({ points: [...samples, samples[0]], closed: false }, FIT_TOLERANCE, true)
  const points = fitted.points.slice()
  const edges = fitted.edges.map((edge) => ({ ...edge }))
  const last = points.length - 1
  if (last > 0 && Math.hypot(points[0].x - points[last].x, points[0].y - points[last].y) < 1e-6) {
    points.pop()
    for (const edge of edges) {
      if (edge.a === last) edge.a = 0
      if (edge.b === last) edge.b = 0
    }
  }
  return { points, edges: edges.filter((edge) => edge.a !== edge.b), closed: true }
}

/** Sample points along a cubic or quadratic curve, for fitting later. */
function sampleCurve(
  p0: Vec,
  c1: Vec,
  c2: Vec,
  p1: Vec,
  into: Vec[],
  steps = 24,
): void {
  for (let i = 1; i <= steps; i++) {
    const t = i / steps
    const u = 1 - t
    into.push({
      x: u * u * u * p0.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * p1.x,
      y: u * u * u * p0.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * p1.y,
    })
  }
}

interface EllipseArc {
  cx: number
  cy: number
  rx: number
  ry: number
  cos: number
  sin: number
  startAngle: number
  /** Signed sweep, positive for increasing angles in the file's own coordinates. */
  delta: number
}

/**
 * Endpoint-to-centre conversion, straight out of the SVG arc specification.
 *
 * Done once and shared, so a circular arc can be described exactly as a bulge and
 * an elliptical one can be sampled from the same numbers.
 */
function ellipseArc(
  from: Vec,
  to: Vec,
  rx: number,
  ry: number,
  rotation: number,
  largeArc: boolean,
  sweep: boolean,
): EllipseArc | null {
  const phi = (rotation * Math.PI) / 180
  const cos = Math.cos(phi)
  const sin = Math.sin(phi)

  const dx = (from.x - to.x) / 2
  const dy = (from.y - to.y) / 2
  const x1 = cos * dx + sin * dy
  const y1 = -sin * dx + cos * dy

  let rxAbs = Math.abs(rx) || 1e-9
  let ryAbs = Math.abs(ry) || 1e-9
  const lambda = (x1 * x1) / (rxAbs * rxAbs) + (y1 * y1) / (ryAbs * ryAbs)
  if (lambda > 1) {
    const grow = Math.sqrt(lambda)
    rxAbs *= grow
    ryAbs *= grow
  }

  const sign = largeArc === sweep ? -1 : 1
  const numerator = rxAbs * rxAbs * ryAbs * ryAbs - rxAbs * rxAbs * y1 * y1 - ryAbs * ryAbs * x1 * x1
  const denominator = rxAbs * rxAbs * y1 * y1 + ryAbs * ryAbs * x1 * x1
  if (!(denominator > 0)) return null

  const factor = sign * Math.sqrt(Math.max(0, numerator / denominator))
  const cx1 = (factor * rxAbs * y1) / ryAbs
  const cy1 = (-factor * ryAbs * x1) / rxAbs
  const cx = cos * cx1 - sin * cy1 + (from.x + to.x) / 2
  const cy = sin * cx1 + cos * cy1 + (from.y + to.y) / 2

  const angleOf = (ux: number, uy: number): number =>
    Math.atan2((ux * sin - uy * cos) / ryAbs, (ux * cos + uy * sin) / rxAbs)

  const startAngle = angleOf(x1 - cx1, y1 - cy1)
  const endAngle = angleOf(-x1 - cx1, -y1 - cy1)
  let delta = endAngle - startAngle
  if (sweep && delta < 0) delta += Math.PI * 2
  if (!sweep && delta > 0) delta -= Math.PI * 2

  return { cx, cy, rx: rxAbs, ry: ryAbs, cos, sin, startAngle, delta }
}

/** Points along an SVG elliptical arc, for fitting later. */
function sampleEllipticalArc(
  from: Vec,
  to: Vec,
  rx: number,
  ry: number,
  rotation: number,
  largeArc: boolean,
  sweep: boolean,
  into: Vec[],
): void {
  const arc = ellipseArc(from, to, rx, ry, rotation, largeArc, sweep)
  if (!arc) {
    into.push(to)
    return
  }

  const steps = Math.max(12, Math.ceil(Math.abs(arc.delta) / 0.12))
  for (let i = 1; i <= steps; i++) {
    const angle = arc.startAngle + (arc.delta * i) / steps
    const ex = arc.rx * Math.cos(angle)
    const ey = arc.ry * Math.sin(angle)
    into.push({ x: arc.cos * ex - arc.sin * ey + arc.cx, y: arc.sin * ex + arc.cos * ey + arc.cy })
  }
}

/** A circular SVG arc as a bulge, or null when the radii are elliptical. */
function circularArcBulge(
  from: Vec,
  to: Vec,
  rx: number,
  ry: number,
  largeArc: boolean,
  sweep: boolean,
): number | null {
  if (Math.abs(rx - ry) > 1e-9) return null
  const arc = ellipseArc(from, to, rx, ry, 0, largeArc, sweep)
  if (!arc) return null
  return Math.tan(arc.delta / 4)
}

/* ------------------------------------------------------------------ *
 * A small XML reader
 * ------------------------------------------------------------------ */

interface Tag {
  name: string
  attrs: Record<string, string>
  closing: boolean
  selfClosing: boolean
}

function readTags(text: string): Tag[] {
  const tags: Tag[] = []
  let i = 0
  const n = text.length

  while (i < n) {
    const open = text.indexOf('<', i)
    if (open < 0) break

    if (text.startsWith('<!--', open)) {
      const end = text.indexOf('-->', open + 4)
      i = end < 0 ? n : end + 3
      continue
    }
    if (text.startsWith('<![CDATA[', open)) {
      const end = text.indexOf(']]>', open + 9)
      i = end < 0 ? n : end + 3
      continue
    }
    if (text.startsWith('<!', open) || text.startsWith('<?', open)) {
      const end = text.indexOf('>', open)
      i = end < 0 ? n : end + 1
      continue
    }

    const close = text.indexOf('>', open)
    if (close < 0) break
    let body = text.slice(open + 1, close).trim()
    i = close + 1
    if (body.endsWith('/')) {
      body = body.slice(0, -1).trim()
    }
    if (!body || body.startsWith('!')) continue

    const closing = body.startsWith('/')
    if (closing) body = body.slice(1).trim()

    const space = body.search(/\s/)
    const name = (space < 0 ? body : body.slice(0, space)).toLowerCase()
    const attrText = space < 0 ? '' : body.slice(space)
    const attrs: Record<string, string> = {}
    const re = /([\w:.-]+)\s*=\s*"([^"]*)"|([\w:.-]+)\s*=\s*'([^']*)'/g
    let m: RegExpExecArray | null
    while ((m = re.exec(attrText))) attrs[(m[1] ?? m[3]).toLowerCase()] = m[2] ?? m[4] ?? ''

    tags.push({ name, attrs, closing, selfClosing: text.slice(open, close).trimEnd().endsWith('/') })
  }

  return tags
}

function lengthToMm(value: string | undefined, fallback = 0): number {
  if (!value) return fallback
  const trimmed = value.trim()
  const num = Number.parseFloat(trimmed)
  if (!Number.isFinite(num)) return fallback
  if (trimmed.endsWith('mm')) return num
  if (trimmed.endsWith('cm')) return num * 10
  if (trimmed.endsWith('in')) return num * MM_PER_INCH
  if (trimmed.endsWith('pt')) return num * MM_PER_POINT
  if (trimmed.endsWith('pc')) return num * 12 * MM_PER_POINT
  if (trimmed.endsWith('px')) return num * MM_PER_PX
  return num // unitless: user units
}

/* ------------------------------------------------------------------ *
 * SVG
 * ------------------------------------------------------------------ */

const IGNORED_ELEMENTS = new Set([
  'defs',
  'style',
  'title',
  'desc',
  'metadata',
  'linearGradient',
  'radialGradient',
  'filter',
  'clippath',
  'mask',
  'pattern',
  'symbol',
])

export function importSVG(text: string): ImportResult {
  const result = empty()
  const tags = readTags(text)
  if (tags.length === 0) return result

  const root = tags.find((tag) => tag.name === 'svg')
  const widthMm = root?.attrs.width ? lengthToMm(root.attrs.width) : 0
  const heightMm = root?.attrs.height ? lengthToMm(root.attrs.height) : 0

  const viewBox = numbersOf(root?.attrs.viewbox ?? '')
  const hasViewBox = viewBox.length === 4 && viewBox[2] > 0 && viewBox[3] > 0
  const vbX = hasViewBox ? viewBox[0] : 0
  const vbY = hasViewBox ? viewBox[1] : 0
  const vbW = hasViewBox ? viewBox[2] : 0
  const vbH = hasViewBox ? viewBox[3] : 0

  // Scale: a declared width wins; without one, a viewBox means 1 unit = 1 mm, and
  // with neither, the SVG default of 96 px per inch.
  let scale = MM_PER_PX
  if (hasViewBox) scale = widthMm > 0 ? widthMm / vbW : 1
  const drawnW = hasViewBox ? vbW * scale : widthMm
  const drawnH = hasViewBox ? vbH * scale : heightMm

  // SVG's y runs down, the canvas's runs up: the root matrix flips it and shifts
  // the artwork to the origin so the import lands where the caller puts it.
  const offsetX = Math.max(0, widthMm - drawnW) / 2
  const offsetY = Math.max(0, heightMm - drawnH) / 2
  const rootMatrix: Matrix = [
    scale,
    0,
    0,
    -scale,
    -vbX * scale + offsetX,
    vbY * scale + drawnH + offsetY,
  ]

  let current: Matrix = rootMatrix
  const stack: Matrix[] = []
  let depth = 0
  let skipDepth = -1

  for (const tag of tags) {
    if (tag.closing) {
      if (skipDepth >= 0 && depth === skipDepth) skipDepth = -1
      if (stack.length > 0) {
        current = stack.pop() as Matrix
        depth -= 1
      }
      continue
    }

    if (skipDepth >= 0) {
      if (!tag.selfClosing) depth += 1
      continue
    }

    if (tag.name === 'g' || tag.name === 'svg' || tag.name === 'a') {
      const next = tag.attrs.transform ? multiply(current, parseTransform(tag.attrs.transform)) : current
      if (!tag.selfClosing) {
        stack.push(current)
        current = next
        depth += 1
      }
      continue
    }

    if (IGNORED_ELEMENTS.has(tag.name)) {
      if (!tag.selfClosing) skipDepth = depth + 1
      continue
    }

    const local = tag.attrs.transform ? multiply(current, parseTransform(tag.attrs.transform)) : current
    readSvgElement(tag, local, result)
  }

  finish(result)
  return result
}

function readSvgElement(tag: Tag, m: Matrix, result: ImportResult): void {
  const exact = isSimilarity(m)
  const mirrored = determinant(m) < 0
  const near = (value: string | undefined, fallback = 0): number =>
    value === undefined ? fallback : Number.parseFloat(value) || 0

  const push = (shape: ImportShape): void => {
    if (shape.edges.length > 0) result.shapes.push(shape)
  }

  switch (tag.name) {
    case 'line': {
      const from = apply(m, { x: near(tag.attrs.x1), y: near(tag.attrs.y1) })
      const to = apply(m, { x: near(tag.attrs.x2), y: near(tag.attrs.y2) })
      push(shapeFrom(from, [{ to, bulge: 0 }], false, null))
      return
    }
    case 'rect': {
      const x = near(tag.attrs.x)
      const y = near(tag.attrs.y)
      const w = near(tag.attrs.width)
      const h = near(tag.attrs.height)
      if (w <= 0 || h <= 0) return
      const corners = [
        { x, y },
        { x: x + w, y },
        { x: x + w, y: y + h },
        { x, y: y + h },
      ].map((p) => apply(m, p))
      push(shapeFrom(corners[0], corners.slice(1).map((to) => ({ to, bulge: 0 })), true, null))
      return
    }
    case 'circle':
    case 'ellipse': {
      const cx = near(tag.attrs.cx)
      const cy = near(tag.attrs.cy)
      const rx = tag.name === 'circle' ? near(tag.attrs.r) : near(tag.attrs.rx)
      const ry = tag.name === 'circle' ? near(tag.attrs.r) : near(tag.attrs.ry)
      if (rx <= 0 || ry <= 0) return

      if (exact && Math.abs(rx - ry) < 1e-9) {
        const a = apply(m, { x: cx - rx, y: cy })
        const b = apply(m, { x: cx + rx, y: cy })
        const bulge = mirrored ? -1 : 1
        push({
          points: [a, b],
          edges: [
            { a: 0, b: 1, bulge },
            { a: 1, b: 0, bulge },
          ],
          closed: true,
        })
        return
      }

      const ring: Vec[] = []
      const steps = 64
      for (let i = 0; i <= steps; i++) {
        const angle = (i / steps) * Math.PI * 2
        ring.push(apply(m, { x: cx + rx * Math.cos(angle), y: cy + ry * Math.sin(angle) }))
      }
      push(shapeFrom(ring[0], [], true, ring))
      return
    }
    case 'polyline':
    case 'polygon': {
      const coords = numbersOf(tag.attrs.points ?? '')
      const points: Vec[] = []
      for (let i = 0; i + 1 < coords.length; i += 2) points.push(apply(m, { x: coords[i], y: coords[i + 1] }))
      if (points.length < 2) return
      const closed = tag.name === 'polygon'
      push(shapeFrom(points[0], points.slice(1).map((to) => ({ to, bulge: 0 })), closed, null))
      return
    }
    case 'path': {
      readPath(tag.attrs.d ?? '', m, exact, mirrored, result)
      return
    }
    case 'text':
    case 'tspan':
      result.skipped.push('text')
      return
    case 'image':
    case 'use':
      result.skipped.push(tag.name)
      return
  }
}

function readPath(d: string, m: Matrix, exact: boolean, mirrored: boolean, result: ImportResult): void {
  const tokens = d.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g)
  if (!tokens) return

  interface Seg {
    to: Vec
    bulge: number
    /** Sampled points for a curve, ending at `to`; null for a line or arc. */
    samples: Vec[] | null
  }

  let i = 0
  let command = ''
  let cursor: Vec = { x: 0, y: 0 }
  let subStart: Vec = { x: 0, y: 0 }
  let lastControl: Vec | null = null
  let lastKind = ''

  let segs: Seg[] = []

  const number = (): number => {
    const value = tokens[i]
    i += 1
    return Number.parseFloat(value ?? '0') || 0
  }

  const emit = (closed: boolean): void => {
    if (segs.length === 0) {
      segs = []
      return
    }

    // Every piece keeps its own nature: a straight line stays a line, an arc
    // stays an arc, and only a real curve is sampled and fitted — on its own,
    // between the corners either side, so no corner ever gets rounded off.
    const points: Vec[] = []
    const edges: { a: number; b: number; bulge: number }[] = []

    const pushPoint = (point: Vec): number => {
      const last = points[points.length - 1]
      if (last && Math.hypot(last.x - point.x, last.y - point.y) < 1e-9) return points.length - 1
      points.push(point)
      return points.length - 1
    }

    let cursorWorld = apply(m, subStart)
    let cursorIndex = pushPoint(cursorWorld)

    for (const seg of segs) {
      const to = apply(m, seg.to)

      if (seg.samples) {
        const chain = [cursorWorld, ...seg.samples.map((point) => apply(m, point))]
        const recipe = fitPath({ points: chain, closed: false }, FIT_TOLERANCE, true)
        if (recipe.edges.length === 0) {
          const index = pushPoint(to)
          if (index !== cursorIndex) edges.push({ a: cursorIndex, b: index, bulge: 0 })
          cursorIndex = index
        } else {
          const mapped = recipe.points.map((point, index) =>
            index === 0 ? cursorIndex : pushPoint(point),
          )
          for (const edge of recipe.edges) {
            const a = mapped[edge.a]
            const b = mapped[edge.b]
            if (a === b) continue
            edges.push({ a, b, bulge: edge.bulge })
          }
          cursorIndex = mapped[mapped.length - 1]
        }
      } else {
        const index = pushPoint(to)
        if (index !== cursorIndex) {
          edges.push({ a: cursorIndex, b: index, bulge: mirrored ? -seg.bulge : seg.bulge })
        }
        cursorIndex = index
      }

      cursorWorld = to
    }

    if (closed && edges.length > 0) {
      // A ring that came back to where it started has a duplicated node; merge it
      // into the first so the outline has exactly one node per corner.
      const last = points.length - 1
      if (last > 0 && Math.hypot(points[0].x - points[last].x, points[0].y - points[last].y) < 1e-9) {
        points.pop()
        for (const edge of edges) {
          if (edge.a === last) edge.a = 0
          if (edge.b === last) edge.b = 0
        }
      }
      for (let index = edges.length - 1; index >= 0; index--) {
        if (edges[index].a === edges[index].b) edges.splice(index, 1)
      }
      const first = points.length - 1
      const joined = edges.some(
        (edge) => (edge.a === first && edge.b === 0) || (edge.b === first && edge.a === 0),
      )
      if (first > 0 && !joined) edges.push({ a: first, b: 0, bulge: 0 })
    }

    if (edges.length > 0) result.shapes.push({ points, edges, closed })
    segs = []
  }

  while (i < tokens.length) {
    const token = tokens[i]
    if (/^[a-zA-Z]$/.test(token)) {
      command = token
      i += 1
      if (command === 'Z' || command === 'z') {
        if (Math.hypot(cursor.x - subStart.x, cursor.y - subStart.y) > 1e-9) {
          segs.push({ to: { ...subStart }, bulge: 0, samples: null })
        }
        emit(true)
        cursor = { ...subStart }
        lastControl = null
        lastKind = ''
        continue
      }
    } else if (command === 'M') {
      command = 'L'
    } else if (command === 'm') {
      command = 'l'
    }

    const relative = command === command.toLowerCase()
    const base = relative ? cursor : { x: 0, y: 0 }
    const at = (dx: number, dy: number): Vec => ({ x: base.x + dx, y: base.y + dy })

    switch (command.toUpperCase()) {
      case 'M': {
        emit(false)
        const to = at(number(), number())
        cursor = { ...to }
        subStart = { ...to }
        lastControl = null
        lastKind = 'M'
        break
      }
      case 'L': {
        const to = at(number(), number())
        segs.push({ to, bulge: 0, samples: null })
        cursor = { ...to }
        lastControl = null
        lastKind = 'L'
        break
      }
      case 'H': {
        const to = { x: base.x + number(), y: cursor.y }
        segs.push({ to, bulge: 0, samples: null })
        cursor = { ...to }
        lastControl = null
        lastKind = 'L'
        break
      }
      case 'V': {
        const to = { x: cursor.x, y: base.y + number() }
        segs.push({ to, bulge: 0, samples: null })
        cursor = { ...to }
        lastControl = null
        lastKind = 'L'
        break
      }
      case 'C':
      case 'S': {
        const smooth = command.toUpperCase() === 'S'
        const c1 =
          !smooth
            ? at(number(), number())
            : lastControl && (lastKind === 'C' || lastKind === 'S')
              ? { x: 2 * cursor.x - lastControl.x, y: 2 * cursor.y - lastControl.y }
              : { ...cursor }
        const c2 = at(number(), number())
        const to = at(number(), number())
        const samples: Vec[] = []
        sampleCurve(cursor, c1, c2, to, samples)
        segs.push({ to, bulge: 0, samples })
        cursor = { ...to }
        lastControl = c2
        lastKind = 'C'
        break
      }
      case 'Q':
      case 'T': {
        const smooth = command.toUpperCase() === 'T'
        const q: Vec =
          !smooth
            ? at(number(), number())
            : lastControl && (lastKind === 'Q' || lastKind === 'T')
              ? { x: 2 * cursor.x - lastControl.x, y: 2 * cursor.y - lastControl.y }
              : { ...cursor }
        const to = at(number(), number())
        // A quadratic is a cubic whose controls sit two thirds of the way in.
        const c1 = { x: cursor.x + (2 / 3) * (q.x - cursor.x), y: cursor.y + (2 / 3) * (q.y - cursor.y) }
        const c2 = { x: to.x + (2 / 3) * (q.x - to.x), y: to.y + (2 / 3) * (q.y - to.y) }
        const samples: Vec[] = []
        sampleCurve(cursor, c1, c2, to, samples)
        segs.push({ to, bulge: 0, samples })
        cursor = { ...to }
        lastControl = q
        lastKind = 'Q'
        break
      }
      case 'A': {
        const rx = number()
        const ry = number()
        const rotation = number()
        const largeArc = number() !== 0
        const sweep = number() !== 0
        const to = at(number(), number())

        // A circular arc survives a rotation and a uniform scale exactly, so it
        // comes in as one editable arc rather than a fitted approximation.
        const bulge = exact ? circularArcBulge(cursor, to, rx, ry, largeArc, sweep) : null
        if (bulge !== null) {
          segs.push({ to, bulge, samples: null })
        } else {
          const samples: Vec[] = []
          sampleEllipticalArc(cursor, to, rx, ry, rotation, largeArc, sweep, samples)
          segs.push({ to, bulge: 0, samples })
        }
        cursor = { ...to }
        lastControl = null
        lastKind = 'A'
        break
      }
      default:
        i += 1
        break
    }

    if (command === 'M') command = 'L'
    else if (command === 'm') command = 'l'
  }

  emit(false)
}

/** Drawing units to millimetres, from the header's $INSUNITS. */
const DXF_UNITS: Record<number, number> = {
  1: MM_PER_INCH,
  2: 12 * MM_PER_INCH,
  3: 1609344,
  4: 1,
  5: 10,
  6: 1000,
  7: 1000000,
  8: 0.0000254,
  9: 0.0254,
  10: 914.4,
  11: 1e-7,
  12: 1e-6,
  13: 1e-3,
  14: 100,
}

interface DxfPair {
  code: number
  value: string
}

export function importDXF(text: string): ImportResult {
  const result = empty()
  const lines = text.split(/\r\n|\r|\n/)
  const pairs: DxfPair[] = []

  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number.parseInt(lines[i].trim(), 10)
    if (!Number.isFinite(code)) continue
    pairs.push({ code, value: lines[i + 1] ?? '' })
  }

  /** Entities, split at each group code 0, so a polyline owns the vertices after it. */
  const blocks: { type: string; pairs: DxfPair[] }[] = []
  for (const pair of pairs) {
    if (pair.code === 0) blocks.push({ type: pair.value.trim().toUpperCase(), pairs: [] })
    else if (blocks.length > 0) blocks[blocks.length - 1].pairs.push(pair)
  }

  let unitScale = 1
  for (let i = 0; i < pairs.length - 1; i++) {
    if (pairs[i].code === 9 && pairs[i].value.trim() === '$INSUNITS') {
      const next = pairs[i + 1]
      if (next.code === 70) unitScale = DXF_UNITS[Number.parseInt(next.value, 10)] ?? 1
      break
    }
  }

  const num = (pairsIn: DxfPair[], code: number, fallback = 0): number => {
    const found = pairsIn.find((pair) => pair.code === code)
    const value = Number.parseFloat(found?.value ?? '')
    return Number.isFinite(value) ? value : fallback
  }

  const addPolyline = (points: Vec[], bulges: number[], closed: boolean): void => {
    if (points.length < 2) return
    const count = closed ? points.length : points.length - 1
    const edges: { a: number; b: number; bulge: number }[] = []
    for (let index = 0; index < count; index++) {
      edges.push({
        a: index,
        b: (index + 1) % points.length,
        bulge: bulges[index] ?? 0,
      })
    }
    result.shapes.push({ points, edges, closed })
  }

  /** Vertices of an LWPOLYLINE, read in order, with a bulge per vertex. */
  const lightVertices = (pairsIn: DxfPair[]): { points: Vec[]; bulges: number[] } => {
    const points: Vec[] = []
    const bulges: number[] = []
    let x: number | null = null
    for (const pair of pairsIn) {
      if (pair.code === 10) {
        x = num(pairsIn, 10, Number.NaN)
        const value = Number.parseFloat(pair.value)
        if (Number.isFinite(value)) x = value * unitScale
      } else if (pair.code === 20 && x !== null) {
        const y = Number.parseFloat(pair.value)
        if (Number.isFinite(y)) {
          points.push({ x, y: y * unitScale })
          bulges.push(0)
        }
        x = null
      } else if (pair.code === 42 && bulges.length > 0) {
        bulges[bulges.length - 1] = Number.parseFloat(pair.value) || 0
      }
    }
    return { points, bulges }
  }

  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index]

    switch (block.type) {
      case 'LINE': {
        const from = { x: num(block.pairs, 10) * unitScale, y: num(block.pairs, 20) * unitScale }
        const to = { x: num(block.pairs, 11) * unitScale, y: num(block.pairs, 21) * unitScale }
        if (Math.hypot(to.x - from.x, to.y - from.y) > 1e-9) {
          result.shapes.push({
            points: [from, to],
            edges: [{ a: 0, b: 1, bulge: 0 }],
            closed: false,
          })
        }
        break
      }
      case 'CIRCLE': {
        const cx = num(block.pairs, 10) * unitScale
        const cy = num(block.pairs, 20) * unitScale
        const radius = num(block.pairs, 40) * unitScale
        if (radius > 0) {
          result.shapes.push({
            points: [
              { x: cx - radius, y: cy },
              { x: cx + radius, y: cy },
            ],
            edges: [
              { a: 0, b: 1, bulge: 1 },
              { a: 1, b: 0, bulge: 1 },
            ],
            closed: true,
          })
        }
        break
      }
      case 'ARC': {
        const cx = num(block.pairs, 10) * unitScale
        const cy = num(block.pairs, 20) * unitScale
        const radius = num(block.pairs, 40) * unitScale
        const from = (num(block.pairs, 50) * Math.PI) / 180
        const toAngle = (num(block.pairs, 51) * Math.PI) / 180
        if (radius > 0) {
          let sweep = toAngle - from
          while (sweep <= 0) sweep += Math.PI * 2
          result.shapes.push({
            points: [
              { x: cx + radius * Math.cos(from), y: cy + radius * Math.sin(from) },
              { x: cx + radius * Math.cos(toAngle), y: cy + radius * Math.sin(toAngle) },
            ],
            edges: [{ a: 0, b: 1, bulge: Math.tan(sweep / 4) }],
            closed: false,
          })
        }
        break
      }
      case 'LWPOLYLINE': {
        const { points, bulges } = lightVertices(block.pairs)
        addPolyline(points, bulges, (num(block.pairs, 70) & 1) === 1)
        break
      }
      case 'POLYLINE': {
        const points: Vec[] = []
        const bulges: number[] = []
        // Old-style polylines carry their points in the VERTEX entities that follow.
        while (index + 1 < blocks.length && blocks[index + 1].type === 'VERTEX') {
          index += 1
          const vertex = blocks[index]
          points.push({ x: num(vertex.pairs, 10) * unitScale, y: num(vertex.pairs, 20) * unitScale })
          bulges.push(num(vertex.pairs, 42))
        }
        while (index + 1 < blocks.length && blocks[index + 1].type === 'SEQEND') index += 1
        addPolyline(points, bulges, (num(block.pairs, 70) & 1) === 1)
        break
      }
      case 'SPLINE':
      case 'ELLIPSE':
      case 'INSERT':
      case 'HATCH':
      case 'TEXT':
      case 'MTEXT':
      case 'DIMENSION':
        if (!result.skipped.includes(block.type.toLowerCase())) {
          result.skipped.push(block.type.toLowerCase())
        }
        break
    }
  }

  finish(result)
  return result
}

/* ------------------------------------------------------------------ *
 * Entry points
 * ------------------------------------------------------------------ */

function finish(result: ImportResult): void {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  // Arcs bulge past their endpoints — a circle's own width lives on the arc, not
  // on the two nodes it starts from — so the outline is measured, not guessed.
  const include = (point: Vec): void => {
    if (point.x < minX) minX = point.x
    if (point.y < minY) minY = point.y
    if (point.x > maxX) maxX = point.x
    if (point.y > maxY) maxY = point.y
  }

  for (const shape of result.shapes) {
    for (const point of shape.points) include(point)
    for (const edge of shape.edges) {
      if (Math.abs(edge.bulge) < 1e-9) continue
      const info = arcInfo(shape.points[edge.a], shape.points[edge.b], edge.bulge)
      if (!info) continue
      // Where an arc crosses the vertical or horizontal through its centre, it is
      // at its widest or tallest: those four angles are exact, and sampling near
      // them would leave the box a hair short.
      for (let quarter = 0; quarter < 4; quarter++) {
        const angle = (quarter * Math.PI) / 2
        const travelled =
          info.sweep > 0
            ? mod2pi(angle - info.startAngle)
            : mod2pi(info.startAngle - angle)
        if (travelled <= Math.abs(info.sweep) + 1e-12) {
          include({
            x: info.center.x + Math.cos(angle) * info.radius,
            y: info.center.y + Math.sin(angle) * info.radius,
          })
        }
      }
    }
  }
  if (Number.isFinite(minX)) {
    // Normalise to the origin so the caller decides where it lands.
    for (const shape of result.shapes) {
      for (const point of shape.points) {
        point.x -= minX
        point.y -= minY
      }
    }
    result.width = maxX - minX
    result.height = maxY - minY
  }
}

/** Read a file as SVG or DXF, judging by what it starts with. */
export function importGeometry(text: string): ImportResult | null {
  const head = text.slice(0, 4000)
  if (/^\s*</.test(head)) {
    const lower = head.toLowerCase()
    if (lower.includes('<svg')) return importSVG(text)
    return null
  }
  if (/^\s*0\s*\r?\n\s*SECTION/m.test(text) || /\bENTITIES\b/.test(head)) {
    return importDXF(text)
  }
  return null
}
