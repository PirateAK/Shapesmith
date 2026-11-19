import { arcInfo, sampleEdge } from './arc'
import { docBounds } from './doc'
import { DEFAULT_CUT_LAYERS, layeredContours, readCutBits, readCutLayers, type CutOperation } from './layers'
import {
  DEFAULT_TABS,
  DEFAULT_THICKNESS,
  type Box,
  type CutLayers,
  type Doc,
  type GEdge,
  type KerfSettings,
  type Underlay,
  type Vec,
} from './types'
import { contourSegments, readTabs, tabSpans } from './tabs'

/* ------------------------------------------------------------------ *
 * Number formatting
 * ------------------------------------------------------------------ */

/** Fixed-point number without exponent notation or trailing zeros. */
export function fmt(n: number, decimals = 4): string {
  if (!Number.isFinite(n)) return '0'
  const s = n.toFixed(decimals)
  return s.replace(/\.?0+$/, '') || '0'
}

/* ------------------------------------------------------------------ *
 * SVG
 * ------------------------------------------------------------------ */

export interface SvgOptions {
  padding?: number
  strokeWidth?: number
  name?: string
}

/**
 * Plain-path SVG in millimetres: width/height in mm, viewBox in the same units,
 * so 1 document unit is 1 mm and a 1:1 print is a real template.
 */
export function toSVG(doc: Doc, opts: SvgOptions = {}): string {
  const pad = opts.padding ?? 2
  const stroke = opts.strokeWidth ?? 0.3
  const box: Box = docBounds(doc) ?? { minX: 0, minY: 0, maxX: 10, maxY: 10 }
  const w = box.maxX - box.minX + pad * 2
  const h = box.maxY - box.minY + pad * 2

  const fx = (x: number) => x - box.minX + pad
  const fy = (y: number) => box.maxY - y + pad

  const paths: string[] = []

  const pathOf = (a: Vec, b: Vec, bulge: number): string => {
    const start = `M ${fmt(fx(a.x))} ${fmt(fy(a.y))}`
    const info = arcInfo(a, b, bulge)
    if (!info) return `${start} L ${fmt(fx(b.x))} ${fmt(fy(b.y))}`
    // SVG y is flipped relative to the document, so a document CCW arc runs
    // clockwise on screen — the opposite sweep-flag. Getting this backwards
    // turns every round end inside out, which is exactly what a router would
    // cut, so sweep-flag 0 means positive sweep here.
    const large = Math.abs(info.sweep) > Math.PI ? 1 : 0
    const sweepFlag = info.sweep > 0 ? 0 : 1
    return `${start} A ${fmt(info.radius)} ${fmt(info.radius)} 0 ${large} ${sweepFlag} ${fmt(fx(b.x))} ${fmt(fy(b.y))}`
  }

  // Contours in order, with the tab gaps cut out of the outline. An edge the walk
  // never placed is drawn as it was drawn, which is the old behaviour.
  const layers = doc.layers ?? DEFAULT_CUT_LAYERS
  const spans = tabSpans(doc, doc.tabs ?? DEFAULT_TABS, layers)
  const written = new Set<string>()
  for (const entry of layeredContours(doc, layers)) {
    if (entry.contour.edges.some((id) => written.has(id))) continue
    for (const id of entry.contour.edges) written.add(id)
    for (const piece of contourSegments(doc, entry.contour, spans)) {
      paths.push(pathOf(piece.a, piece.b, piece.bulge))
    }
  }

  for (const e of Object.values(doc.edges)) {
    if (written.has(e.id)) continue
    const a = doc.nodes[e.a]
    const b = doc.nodes[e.b]
    if (!a || !b) continue
    paths.push(pathOf(a, b, e.bulge))
  }

  // Marker points become tiny crosses so they survive a round trip.
  const markers: string[] = []
  for (const n of Object.values(doc.nodes)) {
    if (degreeInDoc(doc, n.id) !== 0) continue
    const x = fx(n.x)
    const y = fy(n.y)
    markers.push(`<path d="M ${fmt(x - 1)} ${fmt(y)} L ${fmt(x + 1)} ${fmt(y)}" />`)
    markers.push(`<path d="M ${fmt(x)} ${fmt(y - 1)} L ${fmt(x)} ${fmt(y + 1)}" />`)
  }

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${fmt(w)}mm" height="${fmt(h)}mm" viewBox="0 0 ${fmt(w)} ${fmt(h)}">`,
    `  <title>${escapeXml(opts.name ?? doc.name)}</title>`,
    `  <g fill="none" stroke="#000000" stroke-width="${fmt(stroke, 3)}" stroke-linecap="round">`,
    ...paths.map((d) => `    <path d="${d}" />`),
    ...markers.map((m) => `    ${m}`),
    '  </g>',
    '</svg>',
    '',
  ].join('\n')
}

function degreeInDoc(doc: Doc, id: string): number {
  let d = 0
  for (const e of Object.values(doc.edges)) if (e.a === id || e.b === id) d++
  return d
}

function escapeXml(s: string): string {
  return s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c] as string)
}

/* ------------------------------------------------------------------ *
 * DXF (R12 / AC1009)
 * ------------------------------------------------------------------ */

type Pair = [number, string | number]

function emit(pairs: Pair[]): string[] {
  const out: string[] = []
  for (const [code, value] of pairs) {
    out.push(String(code))
    out.push(typeof value === 'number' ? fmt(value) : value)
  }
  return out
}

const deg = (rad: number): number => {
  const d = (rad * 180) / Math.PI
  const n = ((d % 360) + 360) % 360
  return Math.round(n * 1e6) / 1e6
}

/** One edge as a LINE or an ARC on the given layer. */
function edgeEntity(doc: Doc, e: GEdge, layer: string, t: Xform): string[] {
  const a = doc.nodes[e.a]
  const b = doc.nodes[e.b]
  if (!a || !b) return []
  return segmentEntity(a, b, e.bulge, layer, t)
}

/**
 * How document millimetres become file units: shifted, then scaled.
 *
 * The shift puts the drawing's own lower-left corner at the origin, so every
 * coordinate in the file is positive. A CAM that asks where to place the drawing
 * — centre, or one of four corners — then has a box it can drop anywhere, and a
 * corner choice cannot leave half the part in negative space.
 */
interface Xform {
  k: number
  ox: number
  oy: number
}

const tx = (x: number, t: Xform): number => (x + t.ox) * t.k
const ty = (y: number, t: Xform): number => (y + t.oy) * t.k

/** A piece of an edge as a LINE or an ARC — the unit a tab works in. */
function segmentEntity(a: Vec, b: Vec, bulge: number, layer: string, t: Xform): string[] {
  const info = arcInfo(a, b, bulge)
  if (!info) {
    return emit([
      [0, 'LINE'],
      [8, layer],
      [10, tx(a.x, t)],
      [20, ty(a.y, t)],
      [30, 0],
      [11, tx(b.x, t)],
      [21, ty(b.y, t)],
      [31, 0],
    ])
  }

  // An arc's centre moves and scales with the drawing; its angles do not.
  const startAngle = Math.atan2(a.y - info.center.y, a.x - info.center.x)
  const endAngle = Math.atan2(b.y - info.center.y, b.x - info.center.x)
  const ccw = info.sweep > 0
  return emit([
    [0, 'ARC'],
    [8, layer],
    [10, tx(info.center.x, t)],
    [20, ty(info.center.y, t)],
    [30, 0],
    [40, info.radius * t.k],
    [50, deg(ccw ? startAngle : endAngle)],
    [51, deg(ccw ? endAngle : startAngle)],
  ])
}

/** Colour index per layer, so the parts read apart in any viewer. */
const LAYER_COLOURS: Record<CutOperation, number> = { outside: 1, inside: 3, engrave: 5 }

/**
 * A layer name that carries its own depth.
 *
 * DXF has no cut-depth property — depth is a CAM setting, not a drawing one — so
 * the only place to put it where the operator will see it is the name. `OUTSIDE
 * 6mm` lands in the layer list of VCarve, SheetCam or LightBurn as exactly that,
 * and the depth is copied into the toolpath instead of being worked out again.
 */
function layerName(operation: CutOperation, depth: number, units: DxfUnits): string {
  return `${operation.toUpperCase()} ${fmt(depth * units.k)}${units.suffix}`
}

/**
 * The unit a DXF is written in.
 *
 * A drawing is stored in millimetres, but a shop machine is set to one unit and a
 * CAM package that is told nothing assumes its own — usually inches, which makes
 * a 300 mm plaque arrive 300 *inches* long. Writing the file in the unit the CAM
 * expects is the only fix that does not depend on the reader honouring a header
 * variable, so the coordinates themselves are converted.
 */
interface DxfUnits {
  /** Multiply document millimetres by this to get file units. */
  k: number
  suffix: string
  /** DXF $INSUNITS code: 1 is inches, 4 is millimetres. */
  insunits: number
  /** DXF $MEASUREMENT: 0 imperial, 1 metric. */
  measurement: number
}

const DXF_UNITS: Record<'mm' | 'in', DxfUnits> = {
  mm: { k: 1, suffix: 'mm', insunits: 4, measurement: 1 },
  in: { k: 1 / 25.4, suffix: 'in', insunits: 1, measurement: 0 },
}

export interface DxfOptions {
  /** Overrides the drawing's own layer depths. */
  layers?: CutLayers
  /** Units to write the file in. Default millimetres. */
  units?: 'mm' | 'in'
  /**
   * Where the origin sits. `corner` (the default) puts the drawing's lower-left
   * at 0,0 so the file has no negative coordinates; `drawn` keeps the board
   * coordinates, for a CAM that is being told exactly where on the sheet to go.
   */
  origin?: 'corner' | 'drawn'
}

/**
 * Minimal ASCII DXF R12 — the format every router and plasma CAM package reads
 * (VCarve, Aspire, SheetCam, LightBurn, Mach, Fusion).
 *
 * Arcs are written as real ARC entities with CCW start/end angles; DXF arcs are
 * always counter-clockwise, so a negative sweep is emitted with its angles
 * swapped. Curves never become splines, so no importer has to approximate.
 *
 * Geometry is split onto `ENGRAVE`, `INSIDE` and `OUTSIDE` layers, in that order,
 * each named with its depth: engrave the detail, cut the holes, free the outline
 * last, so the part stays held by the stock until the very end. Marker points keep
 * their own `POINTS` layer.
 */
export function toDXF(doc: Doc, opts: DxfOptions = {}): string {
  const units = DXF_UNITS[opts.units ?? 'mm']
  const k = units.k
  const box: Box = docBounds(doc) ?? { minX: 0, minY: 0, maxX: 10, maxY: 10 }
  // Corner origin: the drawing's own lower-left becomes 0,0.
  const corner = (opts.origin ?? 'corner') === 'corner'
  const t: Xform = { k, ox: corner ? -box.minX : 0, oy: corner ? -box.minY : 0 }
  const layers = { ...(doc.layers ?? DEFAULT_CUT_LAYERS), ...(opts.layers ?? {}) }
  const names: Record<CutOperation, string> = {
    outside: layerName('outside', layers.outside, units),
    inside: layerName('inside', layers.inside, units),
    engrave: layerName('engrave', layers.engrave, units),
  }
  const out: string[] = []

  // Readable by a person opening the file, ignored by every CAM package.
  out.push(
    ...emit([
      [999, `Shapesmith cut layers — drawn in ${units.suffix === 'in' ? 'inches' : 'millimetres'}`],
      [999, `ENGRAVE ${fmt(layers.engrave * k)}${units.suffix} · INSIDE ${fmt(layers.inside * k)}${units.suffix} · OUTSIDE ${fmt(layers.outside * k)}${units.suffix}`],
      [999, 'Layers are in cutting order: engrave, holes, outline'],
    ]),
  )

  out.push(
    ...emit([
      [0, 'SECTION'],
      [2, 'HEADER'],
      [9, '$ACADVER'],
      [1, 'AC1009'],
      // The units are declared twice over: $INSUNITS and $MEASUREMENT for the
      // readers that look (they were added after R12, so some ignore them), and
      // in the coordinates themselves, which every reader has to believe.
      [9, '$INSUNITS'],
      [70, units.insunits],
      [9, '$MEASUREMENT'],
      [70, units.measurement],
      [9, '$LUNITS'],
      [70, 2],
      [9, '$INSBASE'],
      [10, 0],
      [20, 0],
      [30, 0],
      [9, '$EXTMIN'],
      [10, tx(box.minX, t)],
      [20, ty(box.minY, t)],
      [30, 0],
      [9, '$EXTMAX'],
      [10, tx(box.maxX, t)],
      [20, ty(box.maxY, t)],
      [30, 0],
      [0, 'ENDSEC'],
    ]),
  )

  const layerRecords: Pair[] = []
  const declare = (name: string, colour: number): void => {
    layerRecords.push([0, 'LAYER'], [2, name], [70, 0], [62, colour], [6, 'CONTINUOUS'])
  }
  // Layer 0 is required by the format; POINTS has always been for drill marks.
  declare('0', 7)
  declare(names.engrave, LAYER_COLOURS.engrave)
  declare(names.inside, LAYER_COLOURS.inside)
  declare(names.outside, LAYER_COLOURS.outside)
  declare('POINTS', 8)

  out.push(
    ...emit([
      [0, 'SECTION'],
      [2, 'TABLES'],
      [0, 'TABLE'],
      [2, 'LTYPE'],
      [70, 0],
      [0, 'ENDTAB'],
      [0, 'TABLE'],
      [2, 'LAYER'],
      [70, 5],
      ...layerRecords,
      [0, 'ENDTAB'],
      [0, 'ENDSEC'],
    ]),
  )

  out.push(...emit([[0, 'SECTION'], [2, 'ENTITIES']]))

  // Layer by layer, contour by contour: the file is already in cutting order.
  // Tabs only ever touch the outline, and they break it into pieces there — an
  // arc a tab lands on comes back as two shorter arcs, never as a polyline.
  const spans = tabSpans(doc, doc.tabs ?? DEFAULT_TABS, layers)
  const written = new Set<string>()
  for (const entry of layeredContours(doc, layers)) {
    if (entry.contour.edges.some((id) => written.has(id))) continue
    for (const id of entry.contour.edges) written.add(id)
    for (const piece of contourSegments(doc, entry.contour, spans)) {
      out.push(...segmentEntity(piece.a, piece.b, piece.bulge, names[entry.operation], t))
    }
  }

  // An edge no contour walk placed is not a closed profile; engrave it.
  for (const e of Object.values(doc.edges)) {
    if (written.has(e.id)) continue
    out.push(...edgeEntity(doc, e, names.engrave, t))
  }

  for (const n of Object.values(doc.nodes)) {
    if (degreeInDoc(doc, n.id) !== 0) continue
    out.push(
      ...emit([
        [0, 'POINT'],
        [8, 'POINTS'],
        [10, tx(n.x, t)],
        [20, ty(n.y, t)],
        [30, 0],
      ]),
    )
  }

  out.push(...emit([[0, 'ENDSEC'], [0, 'EOF']]))
  return `${out.join('\n')}\n`
}

/* ------------------------------------------------------------------ *
 * Native project file
 * ------------------------------------------------------------------ */

export function toJSON(doc: Doc): string {
  return `${JSON.stringify({ ...doc, savedAt: new Date().toISOString() }, null, 2)}\n`
}

export function parseJSON(text: string): Doc {
  const raw = JSON.parse(text) as Partial<Doc>
  if (!raw || typeof raw !== 'object' || !raw.nodes || !raw.edges) {
    throw new Error('Not a Shapesmith file')
  }
  const frame = raw.frame
  const rawImage = raw.image
  const image: Underlay | null =
    rawImage &&
    typeof rawImage.dataUrl === 'string' &&
    Number.isFinite(rawImage.width) &&
    Number.isFinite(rawImage.height)
      ? {
          dataUrl: rawImage.dataUrl,
          x: Number(rawImage.x) || 0,
          y: Number(rawImage.y) || 0,
          width: Number(rawImage.width),
          height: Number(rawImage.height),
          opacity:
            typeof rawImage.opacity === 'number' ? Math.min(1, Math.max(0, rawImage.opacity)) : 0.55,
          visible: rawImage.visible !== false,
        }
      : null

  const doc: Doc = {
    version: 1,
    units: 'mm',
    name: typeof raw.name === 'string' ? raw.name : 'untitled',
    nodes: raw.nodes,
    edges: raw.edges,
    frame:
      frame && Number.isFinite(frame.width) && Number.isFinite(frame.height)
        ? {
            x: Number(frame.x) || 0,
            y: Number(frame.y) || 0,
            width: Number(frame.width),
            height: Number(frame.height),
          }
        : null,
    image,
    kerf: kerfOf(raw.kerf),
    layers: readCutLayers(raw.layers),
    cutBits: readCutBits(raw.cutBits),
    // A file from before stock thickness existed opens as a 3/4" board rather
    // than as a drawing that claims to be zero thick.
    thickness: Number.isFinite(raw.thickness)
      ? Math.min(300, Math.max(0, Number(raw.thickness)))
      : DEFAULT_THICKNESS,
    tabs: readTabs(raw.tabs),
    nestMargin: Number.isFinite(raw.nestMargin) ? Math.max(0, Number(raw.nestMargin)) : 0,
    nextId: typeof raw.nextId === 'number' ? raw.nextId : 0,
  }
  // Repair any missing ids and guarantee a usable counter.
  let maxId = 0
  for (const [id, n] of Object.entries(doc.nodes)) {
    n.id = id
    const num = Number(id.replace(/^\D+/, ''))
    if (Number.isFinite(num)) maxId = Math.max(maxId, num)
  }
  for (const [id, e] of Object.entries(doc.edges)) {
    e.id = id
    const num = Number(id.replace(/^\D+/, ''))
    if (Number.isFinite(num)) maxId = Math.max(maxId, num)
  }
  doc.nextId = Math.max(doc.nextId, maxId)
  return doc
}

/** Read the cutter settings out of a project file, ignoring nonsense. */
function kerfOf(raw: unknown): KerfSettings | null {
  if (!raw || typeof raw !== 'object') return null
  const candidate = raw as Partial<KerfSettings>
  const diameter = Number(candidate.diameter)
  if (!Number.isFinite(diameter) || diameter <= 0) return null
  const mode = candidate.mode
  if (mode !== 'auto' && mode !== 'outside' && mode !== 'inside' && mode !== 'off') return null
  const relief = candidate.relief === 'dogbone' || candidate.relief === 'tbone' ? candidate.relief : 'off'
  return { diameter, mode, relief }
}

/* ------------------------------------------------------------------ *
 * Browser download helper
 * ------------------------------------------------------------------ */

export function downloadText(filename: string, text: string, mime: string): void {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

export function downloadPNG(canvas: HTMLCanvasElement, filename: string): void {
  canvas.toBlob((blob) => {
    if (!blob) return
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 2000)
  }, 'image/png')
}

/** Debug/verification helper: full outline of an edge as sampled points. */
export function edgeOutline(doc: Doc, edgeId: string, segments = 32): Vec[] {
  const e = doc.edges[edgeId]
  if (!e) return []
  const a = doc.nodes[e.a]
  const b = doc.nodes[e.b]
  if (!a || !b) return []
  return sampleEdge(a, b, e.bulge, segments)
}
