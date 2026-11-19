import { bulgeFrom3Points, dist, sampleEdge } from '../geom/arc'
import { hitTest, snap, type Anchor } from '../geom/anchors'
import * as D from '../geom/doc'
import {
  offsetRecipe,
  scaleRecipeToWidth,
  selectionToRecipe,
  shapeRecipe,
  stampRecipe,
  type LibraryShape,
  type ShapeRecipe,
  type StampId,
} from '../geom/library'
import { isUserStamp, shapeIdOf } from './shapes'
import { KERF_OFF, type CutResult } from '../geom/offset'
import { cutWithRelief } from '../geom/relief'
import { checkDrawing, collisionMoves, describeCheck, type PathCheck } from '../geom/validate'
import type { KerfSettings } from '../geom/types'
import { fitPath, luminance, traceImage, type TraceMode } from '../geom/trace'
import { readSketch, type SketchReading } from '../geom/sketch'
import type { ImportResult } from '../geom/import'
import { textBlock, type TextShape } from '../geom/font'
import {
  checkAgainstStock,
  layerCounts as countLayers,
  layeredContours,
  type CutOperation,
} from '../geom/layers'
import type { Box, Doc, EdgeId, NodeId, Selection, Underlay, Vec } from '../geom/types'
import { DEFAULT_TABS, DEFAULT_THICKNESS, emptySelection, type TabSettings } from '../geom/types'
import { draw, gridStepFor, screenToWorld, TURN_CUE_MS, worldToScreen, type View } from './render'
import { formatLength, formatLengthWithUnit, type Unit } from './units'
import { placedTabs, projectOntoOutline } from '../geom/tabs'

const ALIGN_LABELS: Record<D.AlignMode, string> = {
  left: 'left edge',
  right: 'right edge',
  top: 'top edge',
  bottom: 'bottom edge',
  centreX: 'centre line',
  centreY: 'centre line',
}

/** Why a typed size was not applied, said the way the shop-floor version of it reads. */
const SIZE_MESSAGES: Record<D.SizeRefusal, string> = {
  empty: 'select a shape first — there is no size to set',
  nothing: 'type a width or a height',
  flat: 'that side is flat, so there is nothing to scale there — try the other side',
  arcs: 'this piece has curves, so both sides have to scale together — tick even and type one side',
  zero: 'a size has to be more than nothing',
}

export type Tool =
  | 'select'
  | 'point'
  | 'line'
  | 'arc'
  | 'rect'
  | 'circle'
  | 'rotate'
  | 'stamp'
  | 'text'
  | 'sketch'
  | 'measure'
  | 'tab'

/**
 * How far the view may zoom, in pixels per millimetre.
 *
 * The floor is low enough to frame a whole sheet with a piece that was dropped
 * well off the board, which is the case that used to leave the drawing out of
 * reach; the ceiling is close enough to see a single node. Both the wheel and
 * **Fit** use this, so a fit is never a zoom the next scroll jumps out of.
 */
const MIN_ZOOM = 0.05
const MAX_ZOOM = 200

const clampZoom = (zoom: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom))

type Drag =
  | { kind: 'pan'; startScreen: Vec; startCam: Vec }
  | { kind: 'move'; start: Vec; grab: Vec; origin: Map<NodeId, Vec>; moved: boolean }
  | { kind: 'band'; startScreen: Vec; cursorScreen: Vec }
  /** Dragging the rotate pivot about; it snaps as it goes. */
  | { kind: 'pivot'; grabScreen: Vec; origin: Vec | null; moved: boolean }
  /** A freehand stroke, in document coordinates, as the pointer walks it. */
  | { kind: 'stroke'; points: Vec[] }
  /** A placed holding tab being slid along the outline it sits on. */
  | { kind: 'tab'; index: number; startScreen: Vec; moved: boolean }
  /** A corner handle being dragged: the selection scales about the opposite corner. */
  | {
      kind: 'resize'
      corner: ResizeCorner
      /** The corner that stays put. */
      anchor: Vec
      /** Where the dragged corner started. */
      from: Vec
      /**
       * From the pointer to that corner at press time. The handle hangs outside
       * the corner, so without this the first move would jump the piece by the
       * handle's own offset.
       */
      offset: Vec
      /** Node positions when the drag began, so the scale is never compounded. */
      origin: Map<NodeId, Vec>
      moved: boolean
      /** Proportions held, because the piece holds arcs that cannot be squashed. */
      even: boolean
    }

/** Which corner of the selection box a handle belongs to. */
export type ResizeCorner = 'sw' | 'se' | 'ne' | 'nw'

interface Pending {
  pts: Vec[]
  nodes: (NodeId | null)[]
  dragging: boolean
}

/** Undo entry: geometry as JSON, reference image shared by reference. */
interface Snapshot {
  json: string
  image: Underlay | null
}

const TOOL_HINTS: Record<Tool, string> = {
  select:
    'Click or drag to select · drag to move · drag a corner to resize · shift to add · double-click empty space to deselect',
  point: 'Click to drop a marker point that other shapes can snap and weld to',
  line: 'Click start, click end — or press and drag. Release on a joint to weld',
  arc:
    'Click the two ends, then move to bow the arc out and click again — either side, any depth',
  rect: 'Drag a corner to corner, or click twice',
  circle: 'Drag from centre to radius, or click twice',
  rotate:
    'Click, or press Tab, to turn the selection · drag the pivot to move it, or Alt-click to put it on a joint · Esc releases it',
  stamp: 'Click to place at 40 mm, or drag to size',
  text:
    'Type the letters in the Text panel, then click to place them — the click is the left end of the baseline',
  sketch: 'Drag a rough circle, rectangle or line · anything else comes back as smooth arcs',
  measure: 'Click two points to measure between them — joints snap · Esc clears the measurement',
  tab: 'Click the outline to leave a holding tab there · drag a tab to slide it along the line · click one to take it away',
}

export class Editor {
  readonly canvas: HTMLCanvasElement
  private readonly ctx: CanvasRenderingContext2D
  view: View = { w: 1, h: 1 }

  doc: Doc = D.createDoc('plate')
  sel: Selection = emptySelection()
  cam = { x: 0, y: 0, zoom: 4 }

  tool: Tool = 'select'
  /** A built-in stamp id, or `user:<id>` for a shape from the library. */
  stampId: string = 'chevron'
  /** Shown in the status bar when a shape is dropped. */
  stampLabel = ''
  /**
   * Width a stamp is dropped at, or null for the tool's own default.
   *
   * A drag on the canvas still sizes by distance — that gesture is the size
   * decision — so this only governs a click.
   */
  stampWidth: number | null = null
  /** How the editor finds a saved shape; set by the palette. */
  shapeLookup: (id: string) => LibraryShape | null = () => null

  /** The last measurement, a working aid rather than part of the drawing. */
  measurement: { a: Vec; b: Vec } | null = null

  /** Lettering: the word to place, the cap height to draw it at, and the gap. */
  textValue = ''
  textSize = 20
  /** Extra space between letters in millimetres; null is the font's own. */
  textSpacing: number | null = null
  private letterCache: {
    value: string
    size: number
    spacing: number | null
    shapes: TextShape[]
    missing: string[]
  } | null = null

  /** Cutter compensation; the drawing stores it, so it survives a reload. */
  kerf: KerfSettings = { ...KERF_OFF }
  private cutCache: { revision: number; doc: Doc | null; result: CutResult | null } | null = null
  /** The same path without relief holes, for the crossing check. */
  private checkPathCache: { revision: number; doc: Doc | null } | null = null
  private cutRevision = 0
  private checkCache: { revision: number; check: PathCheck } | null = null
  /** Contours per cut layer, cached with the cut path it describes. */
  private layerCache: { revision: number; counts: Record<CutOperation, number> } | null = null
  gridSnap = true
  mirrorGap = 0
  /** Degrees turned by each click of the rotate tool, or each press of Tab. */
  rotateAngle = 90
  /** Where the rotate tool turns about; null means the selection's own centre. */
  rotatePivot: Vec | null = null
  /** Alt is held: the rotate tool is aiming, so its snap ring is worth showing. */
  aiming = false
  /** The last turn, drawn as an arc for a moment so the step is visible. */
  turnCue: { pivot: Vec; from: Vec; to: Vec; degrees: number; at: number } | null = null
  private cueFrame = 0
  /** Display unit. Geometry stays in millimetres; this only shapes the grid. */
  unit: Unit = 'mm'

  snapAnchor: Anchor | null = null
  hover: { node?: NodeId; edge?: EdgeId } = {}
  mouse: Vec = { x: 0, y: 0 }
  mouseScreen: Vec = { x: 0, y: 0 }
  pending: Pending | null = null
  drag: Drag | null = null
  clipboard: ReturnType<typeof selectionToRecipe> = null
  statusMessage = ''

  /** Decoded reference image, kept in sync with doc.image.dataUrl. */
  imageElement: HTMLImageElement | null = null
  private imageSrc: string | null = null

  private degrees = new Map<NodeId, number>()
  private undoStack: Snapshot[] = []
  private redoStack: Snapshot[] = []
  private frame = 0
  private spaceDown = false
  private dragStartScreen: Vec = { x: 0, y: 0 }

  onChange: () => void = () => {}

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas 2D is unavailable')
    this.ctx = ctx

    canvas.addEventListener('pointerdown', this.onPointerDown)
    canvas.addEventListener('pointermove', this.onPointerMove)
    canvas.addEventListener('pointerup', this.onPointerUp)
    canvas.addEventListener('pointercancel', this.onPointerUp)
    canvas.addEventListener('wheel', this.onWheel, { passive: false })
    canvas.addEventListener('contextmenu', (e) => e.preventDefault())
    canvas.addEventListener('dblclick', this.onDoubleClick)
    window.addEventListener('keydown', this.onKeyDown)
    window.addEventListener('keyup', this.onKeyUp)
    window.addEventListener('resize', this.resize)

    this.recomputeDegrees()
    this.syncImageElement()
    this.resize()
    this.centerOrigin()
  }

  /* ---------------------------------------------------------------- *
   * Plumbing
   * ---------------------------------------------------------------- */

  resize = (): void => {
    const rect = this.canvas.getBoundingClientRect()
    const dpr = window.devicePixelRatio || 1
    this.view = { w: Math.max(1, rect.width), h: Math.max(1, rect.height) }
    this.canvas.width = Math.round(this.view.w * dpr)
    this.canvas.height = Math.round(this.view.h * dpr)
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    this.invalidate()
  }

  private invalidate(): void {
    if (this.frame) return
    this.frame = requestAnimationFrame(() => {
      this.frame = 0
      draw(this.ctx, this, this.view)
    })
  }

  private recomputeDegrees(): void {
    this.degrees.clear()
    for (const e of Object.values(this.doc.edges)) {
      this.degrees.set(e.a, (this.degrees.get(e.a) ?? 0) + 1)
      this.degrees.set(e.b, (this.degrees.get(e.b) ?? 0) + 1)
    }
  }

  degreeOf(id: NodeId): number {
    return this.degrees.get(id) ?? 0
  }

  emit(): void {
    this.recomputeDegrees()
    this.cutRevision += 1
    this.onChange()
    this.invalidate()
  }

  /** The compensated cut path, or null when compensation is off. */
  cutPath(): Doc | null {
    return this.cutGeometry()?.doc ?? null
  }

  /** What the compensation produced, for the status bar and the panel. */
  cutResult(): CutResult | null {
    return this.cutGeometry()?.result ?? null
  }

  private cutGeometry(): { doc: Doc; result: CutResult } | null {
    if (this.kerf.mode === 'off' || this.kerf.diameter <= 0) return null
    if (this.cutCache && this.cutCache.revision === this.cutRevision) return this.cutCache.doc ? { doc: this.cutCache.doc, result: this.cutCache.result as CutResult } : null

    const cut = cutWithRelief(this.doc, this.kerf)
    this.cutCache = { revision: this.cutRevision, doc: cut?.doc ?? null, result: cut?.result ?? null }
    return cut
  }

  /**
   * The path the crossing check looks at: the cut path without relief holes.
   *
   * A relief hole is tangent to the contour it clears by design, so including it
   * would report every relieved corner as a collision.
   */
  private checkPath(): Doc | null {
    if (this.kerf.mode === 'off' || this.kerf.diameter <= 0) return null
    if (this.checkPathCache && this.checkPathCache.revision === this.cutRevision) {
      return this.checkPathCache.doc
    }
    const cut = cutWithRelief(this.doc, this.kerf, { relief: false })
    this.checkPathCache = { revision: this.cutRevision, doc: cut?.doc ?? null }
    return this.checkPathCache.doc
  }

  /**
   * Crossings in the path that will be exported.
   *
   * Compensation changes the path, so it is the cut path that gets checked when
   * it is on — the drawing itself when it is off.
   */
  pathCheck(): PathCheck {
    if (this.checkCache && this.checkCache.revision === this.cutRevision) return this.checkCache.check
    const check = checkDrawing(this.checkPath() ?? this.doc)
    this.checkCache = { revision: this.cutRevision, check }
    return check
  }

  /**
   * The cutter a pass uses, by bit id. Kept in the document because a job's
   * pictures depend on it: the same outline is a different cut with a V-bit.
   */
  cutBit(operation: CutOperation): string | null {
    return this.doc.cutBits?.[operation] ?? null
  }

  setCutBit(operation: CutOperation, id: string | null): void {
    const next = { ...(this.doc.cutBits ?? {}) }
    if (id) next[operation] = id
    else delete next[operation]
    this.doc.cutBits = next
    this.emit()
  }

  setKerf(next: Partial<KerfSettings>): void {
    const diameter = Math.max(0.5, next.diameter ?? this.kerf.diameter)
    const mode = next.mode ?? this.kerf.mode
    const relief = next.relief ?? this.kerf.relief ?? 'off'
    this.kerf = { diameter, mode, relief }
    this.doc.kerf = { ...this.kerf }
    this.cutCache = null
    this.checkPathCache = null
    this.cutRevision += 1
    this.statusMessage = this.kerfSummary()
    this.emit()
  }

  /** One line describing what the cut path is doing right now. */
  kerfSummary(): string {
    if (this.kerf.mode === 'off') {
      return this.kerf.relief && this.kerf.relief !== 'off'
        ? 'compensation off — corner relief needs the cut path on'
        : 'compensation off'
    }
    const radius = this.kerf.diameter / 2
    const result = this.cutResult()
    if (!result) return `cut path ${formatLength(radius, this.unit)} ${this.unit} from the line`

    const mode =
      this.kerf.mode === 'auto' ? 'parts out, holes in' : this.kerf.mode === 'outside' ? 'outside' : 'inside'
    const contours = `${result.contours.length} contour${result.contours.length === 1 ? '' : 's'}`
    const notes: string[] = []
    if (result.openChains > 0) {
      notes.push(`${result.openChains} open, engraved as drawn`)
    }
    if (result.engraveLoops > 0) {
      notes.push(`${result.engraveLoops} closed letter${result.engraveLoops === 1 ? '' : 's'}, engraved as drawn`)
    }
    if (result.collapsed > 0) {
      notes.push(`${result.collapsed} too tight for this bit`)
    }
    if (result.relief.length > 0) {
      notes.push(`${result.relief.length} corner${result.relief.length === 1 ? '' : 's'} relieved`)
    }
    return `cut path ${formatLength(radius, this.unit)} ${this.unit} ${mode} · ${contours}${notes.length ? ` · ${notes.join(', ')}` : ''}`
  }

  /* ---------------------------------------------------------------- *
   * Cut layers
   * ---------------------------------------------------------------- */

  /**
   * Contours per operation in the geometry that will be exported.
   *
   * Counted from the cut path when compensation is on, because that is the file
   * the layers describe; cached against the same revision the cut path uses, so
   * the panel does not re-walk a big drawing on every status update.
   */
  layerCounts(): Record<CutOperation, number> {
    if (this.layerCache && this.layerCache.revision === this.cutRevision) return this.layerCache.counts
    const geometry = this.cutPath() ?? this.doc
    const counts = countLayers(layeredContours(geometry, this.doc.layers))
    this.layerCache = { revision: this.cutRevision, counts }
    return counts
  }

  /** What the DXF will contain, for the panel. */
  layersSummary(): string {
    const counts = this.layerCounts()
    const total = counts.outside + counts.inside + counts.engrave
    if (total === 0) return 'dxf layers: nothing to cut yet'
    const tabParts: string[] = []
    if (this.doc.tabs.count > 0) {
      tabParts.push(`${this.doc.tabs.count} tab${this.doc.tabs.count === 1 ? '' : 's'} of ${formatLength(this.doc.tabs.width, this.unit)} ${this.unit}`)
    }
    const placed = placedTabs(this.doc.tabs).length
    if (placed > 0) tabParts.push(`${placed} placed`)
    const tabs = tabParts.length > 0 ? ` · ${tabParts.join(' + ')}` : ''
    return `dxf layers: ${counts.outside} outside, ${counts.inside} inside, ${counts.engrave} engrave${tabs} — written engrave first, outline last`
  }

  /**
   * Holding tabs: how many gaps to leave in each outline contour, and how wide.
   *
   * They live in the drawing because they change the exported path — a file with
   * tabs is a different file, not a different way of looking at it.
   */
  setTabs(next: Partial<TabSettings>): void {
    const count = Math.min(40, Math.max(0, Math.round(next.count ?? this.doc.tabs.count)))
    const width = Math.min(200, Math.max(0, next.width ?? this.doc.tabs.width))
    if (count === this.doc.tabs.count && width === this.doc.tabs.width) return
    // The placed tabs are part of the same setting and must survive an edit to the
    // count or width — otherwise typing a width would throw away the clicks.
    this.doc.tabs = { ...this.doc.tabs, count, width }
    const placed = placedTabs(this.doc.tabs).length
    this.statusMessage = count > 0
      ? `${count} holding tab${count === 1 ? '' : 's'} of ${formatLength(width, this.unit)} ${this.unit} on the outline${placed > 0 ? `, plus ${placed} placed` : ''}`
      : placed > 0
        ? `${placed} placed holding tab${placed === 1 ? '' : 's'} of ${formatLength(width, this.unit)} ${this.unit}`
        : 'no holding tabs — the outline is cut through'
    this.emit()
  }

  /* ---------------------------------------------------------------- *
   * Placed tabs
   * ---------------------------------------------------------------- */

  /**
   * Put a holding tab where the pointer is, or take one away again.
   *
   * The click is projected onto the nearest outside contour, so the tab is on the
   * line the bit follows rather than beside it, and clicking a tab that is already
   * there removes it — one tool, one gesture, and no separate eraser to find.
   */
  placeTab(): void {
    // The raw pointer, not the snapped one: the click is pulled onto the outline
    // anyway, and a grid snap would pull it somewhere the hand did not aim.
    const hit = projectOntoOutline(this.doc, this.mouse, this.doc.layers)
    if (!hit) {
      this.statusMessage = 'no closed outline to put a tab on yet'
      this.emit()
      return
    }

    const width = Math.max(1, this.doc.tabs.width)
    // Further from the line than a tab is wide and the click was aimed elsewhere;
    // dragging the tab to the far side of the board would be a surprise.
    if (hit.distance > Math.max(width, 10)) {
      this.statusMessage = 'click nearer the outline to place a tab'
      this.emit()
      return
    }

    const points = [...placedTabs(this.doc.tabs)]
    const existing = points.findIndex((p) => dist(p, hit.point) <= Math.max(0.5, this.doc.tabs.width / 2))
    this.pushUndo()
    if (existing >= 0) points.splice(existing, 1)
    else points.push({ x: hit.point.x, y: hit.point.y })

    this.doc.tabs = { ...this.doc.tabs, points }
    this.statusMessage = existing >= 0
      ? points.length > 0
        ? `tab removed — ${points.length} left`
        : 'last placed tab removed — the outline is cut through'
      : `${points.length} holding tab${points.length === 1 ? '' : 's'} placed, ${formatLength(this.doc.tabs.width, this.unit)} ${this.unit} wide`
    this.emit()
  }

  /**
   * The placed tab under the pointer, or -1.
   *
   * The grab zone is the tab's own half width, but never smaller than a few screen
   * pixels — a tab that is only a mark on the line should still be grabbable
   * without zooming in on it.
   */
  private tabAt(point: Vec): number {
    const points = placedTabs(this.doc.tabs)
    let reach = Math.max(this.doc.tabs.width / 2, 8 / this.cam.zoom)
    let best = -1
    points.forEach((p, index) => {
      const distance = dist(p, point)
      if (distance <= reach) {
        best = index
        reach = distance
      }
    })
    return best
  }

  /**
   * Slide one placed tab to the spot on the outline nearest the pointer.
   *
   * The tab stays on the line it was on: the pointer is projected onto the nearest
   * outside contour, so dragging round a corner follows the profile instead of
   * cutting across the shape. A pointer that wanders right off the drawing leaves
   * the tab where it last was, rather than teleporting it to the far side.
   */
  private slideTab(index: number, point: Vec): void {
    const points = [...placedTabs(this.doc.tabs)]
    if (!points[index]) return

    const hit = projectOntoOutline(this.doc, point, this.doc.layers)
    if (!hit) return
    const reach = Math.max(20, this.doc.tabs.width * 2)
    if (hit.distance > reach) return

    points[index] = { x: hit.point.x, y: hit.point.y }
    this.doc.tabs = { ...this.doc.tabs, points }
  }

  private tabMarkCache: { key: string; marks: { point: Vec; tangent: Vec }[] } | null = null

  /**
   * Where the placed tabs are and which way the outline runs under each.
   *
   * The direction comes from the drawing, not from the click, so the bridge drawn
   * on the canvas lies along the line even when the click was a few degrees off it.
   * Cached against the revision, because the canvas asks every frame.
   */
  tabMarks(): { point: Vec; tangent: Vec }[] {
    const points = placedTabs(this.doc.tabs)
    if (points.length === 0) return []
    const key = `${this.cutRevision}|${points.map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`).join(';')}`
    if (this.tabMarkCache?.key === key) return this.tabMarkCache.marks

    const marks = points.map((point) => {
      const hit = projectOntoOutline(this.doc, point, this.doc.layers)
      return { point, tangent: hit?.tangent ?? { x: 1, y: 0 } }
    })
    this.tabMarkCache = { key, marks }
    return marks
  }

  /** The stock, and what the depths do to it. */
  setThickness(next: number): void {
    const clamped = Math.min(300, Math.max(0, Number.isFinite(next) ? next : 0))
    if (this.doc.thickness === clamped) return
    this.doc.thickness = clamped
    this.statusMessage = clamped > 0
      ? `stock ${formatLength(clamped, this.unit)} ${this.unit} thick${this.stockWarning()}`
      : 'stock thickness off — depths are taken as commanded'
    this.emit()
  }

  /**
   * One sentence about whether the depths fit the board.
   *
   * Two mistakes are worth catching before a cut: a pass deeper than the stock,
   * which puts the bit into the table, and an outline that stops short of the
   * bottom, which leaves the part attached when it was meant to come free.
   */
  stockWarning(): string {
    const stock = this.doc.thickness
    if (!(stock > 0)) return ''
    const check = checkAgainstStock(this.doc.layers, stock)
    const u = this.unit

    if (check.tooDeep.length > 0) {
      const names = check.tooDeep
        .map((operation) => `${operation} ${formatLength(this.doc.layers[operation], u)} ${u}`)
        .join(', ')
      return ` — ${names} is deeper than the ${formatLength(stock, u)} ${u} stock, so it would cut into the table`
    }
    if (check.shortBy > 0) {
      return ` — the outline stops ${formatLength(check.shortBy, u)} ${u} short of the bottom, so the part stays held`
    }
    return ''
  }

  /** Set the depth of one operation. Stored with the drawing, like the bit. */
  setLayerDepth(operation: CutOperation, depth: number): void {
    const clamped = Math.min(200, Math.max(0, Number.isFinite(depth) ? depth : 0))
    if (this.doc.layers[operation] === clamped) return
    this.doc.layers = { ...this.doc.layers, [operation]: clamped }
    const layers = this.doc.layers
    const u = this.unit
    this.statusMessage = `cut depths: outside ${formatLength(layers.outside, u)} ${u}, inside ${formatLength(layers.inside, u)} ${u}, engrave ${formatLength(layers.engrave, u)} ${u}`
    this.emit()
  }

  hint(): string {
    // The stamp hint names the number the click will actually use, so the field
    // can be checked against the sentence rather than guessed at.
    if (this.tool === 'stamp' && this.stampWidth !== null) {
      return `Click to place ${formatLength(this.stampWidth, this.unit)} ${this.unit} wide, or drag to size it`
    }
    return TOOL_HINTS[this.tool]
  }

  /* ---------------------------------------------------------------- *
   * Camera
   * ---------------------------------------------------------------- */

  private updateMouse(ev: PointerEvent): void {
    const rect = this.canvas.getBoundingClientRect()
    this.mouseScreen = { x: ev.clientX - rect.left, y: ev.clientY - rect.top }
    this.mouse = screenToWorld(this, this.mouseScreen, this.view)
  }

  private snapTolerance(): number {
    return 9 / this.cam.zoom
  }

  /**
   * Is the next click the point that bows a half-drawn arc?
   *
   * It is not a node and never will be, so it must not snap: pulling it onto the
   * grid would bow the arc by whatever the grid said instead of by your hand.
   */
  private bowingArc(): boolean {
    return this.tool === 'arc' && this.pending !== null && this.pending.pts.length >= 2
  }

  private computeSnap(): void {
    if (this.tool === 'select' && this.drag?.kind !== 'move') {
      this.snapAnchor = null
      return
    }
    if (this.bowingArc()) {
      this.snapAnchor = null
      return
    }
    const grid = this.gridSnap ? gridStepFor(this.cam.zoom, this.unit) : null
    this.snapAnchor = snap(this.doc, this.mouse, this.snapTolerance(), grid)
  }

  centerOrigin(): void {
    const box = D.viewBounds(this.doc)
    if (box) {
      this.cam.x = (box.minX + box.maxX) / 2
      this.cam.y = (box.minY + box.maxY) / 2
    } else {
      this.cam = { x: 0, y: 0, zoom: 4 }
    }
    this.invalidate()
  }

  zoomToFit(): void {
    const box = D.viewBounds(this.doc)
    if (!box) {
      this.cam = { x: 0, y: 0, zoom: 4 }
      this.invalidate()
      return
    }
    const pad = 1.15
    const w = Math.max(box.maxX - box.minX, 1)
    const h = Math.max(box.maxY - box.minY, 1)
    // Clamped like the wheel, so fitting a stray piece a long way off does not
    // leave the view at a zoom the next scroll would jump out of.
    this.cam.zoom = clampZoom(Math.min(this.view.w / (w * pad), this.view.h / (h * pad)))
    this.cam.x = (box.minX + box.maxX) / 2
    this.cam.y = (box.minY + box.maxY) / 2
    this.emit()
  }

  /* ---------------------------------------------------------------- *
   * Undo
   * ---------------------------------------------------------------- */

  /**
   * Undo snapshots keep the reference image out of the JSON and share the data
   * URL by reference, so a 400 kB photo is not copied into 150 snapshots.
   */
  private snapshot(): Snapshot {
    const { image, ...rest } = this.doc
    return { json: JSON.stringify(rest), image: image ? { ...image } : null }
  }

  private pushUndo(): void {
    this.undoStack.push(this.snapshot())
    if (this.undoStack.length > 150) this.undoStack.shift()
    this.redoStack.length = 0
  }

  private restore(snap: Snapshot): void {
    this.doc = { ...(JSON.parse(snap.json) as Omit<Doc, 'image'>), image: snap.image }
    this.syncImageElement()
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0
  }

  undo(): void {
    const prev = this.undoStack.pop()
    if (!prev) return
    this.redoStack.push(this.snapshot())
    this.restore(prev)
    D.pruneSelection(this.doc, this.sel)
    this.pending = null
    this.statusMessage = 'undo'
    this.emit()
  }

  redo(): void {
    const next = this.redoStack.pop()
    if (!next) return
    this.undoStack.push(this.snapshot())
    this.restore(next)
    D.pruneSelection(this.doc, this.sel)
    this.pending = null
    this.statusMessage = 'redo'
    this.emit()
  }

  /* ---------------------------------------------------------------- *
   * Pointer
   * ---------------------------------------------------------------- */

  private capture(ev: PointerEvent): void {
    try {
      this.canvas.setPointerCapture(ev.pointerId)
    } catch {
      // Synthetic or already-released pointers cannot be captured; not fatal.
    }
  }

  private onPointerDown = (ev: PointerEvent): void => {
    if (ev.button === 1 || this.spaceDown) {
      this.capture(ev)
      this.drag = { kind: 'pan', startScreen: { ...this.mouseScreen }, startCam: { x: this.cam.x, y: this.cam.y } }
      return
    }
    if (ev.button !== 0) return
    this.capture(ev)
    this.updateMouse(ev)
    this.dragStartScreen = { ...this.mouseScreen }
    // Freehand does not snap: a stroke with corners pulled onto the grid is not
    // what the hand drew, and the reading would be of the grid instead.
    if (this.tool !== 'sketch') this.computeSnap()

    if (this.tool === 'sketch') {
      this.drag = { kind: 'stroke', points: [{ ...this.mouse }] }
      // Said once, at the start: the status line is not refreshed per point, and a
      // stroke that inherits the last tool's message reads as a failure.
      this.statusMessage = 'drawing — release and the stroke is read'
      this.onChange()
    } else if (this.tool === 'select') this.selectDown(ev)
    else if (this.tool === 'tab') {
      // Taking hold of a tab slides it; a press that goes nowhere is the old
      // one-click removal, so the tool does not gain a second gesture to learn.
      const index = this.tabAt(this.mouse)
      if (index >= 0) {
        this.pushUndo()
        this.drag = { kind: 'tab', index, startScreen: { ...this.mouseScreen }, moved: false }
        this.canvas.style.cursor = 'grabbing'
      } else this.placeTab()
    }
    else if (this.tool === 'rotate') {
      // Taking hold of the pivot marker moves it; Alt aims the tool at a joint; any
      // other click turns the selection a step.
      if (this.hitsPivot()) {
        this.drag = {
          kind: 'pivot',
          grabScreen: { ...this.mouseScreen },
          origin: this.rotatePivot ? { ...this.rotatePivot } : null,
          moved: false,
        }
        this.updatePivotDrag()
      } else if (ev.altKey) this.setRotatePivot(this.snapAnchor ?? this.mouse)
      else this.rotateSelected()
    } else this.drawDown()
    this.invalidate()
  }

  private onPointerMove = (ev: PointerEvent): void => {
    this.updateMouse(ev)
    // Aiming is a modifier state, and only the rotate tool uses it.
    if (this.tool === 'rotate') this.aiming = ev.altKey

    if (this.drag?.kind === 'pan') {
      const dx = (this.mouseScreen.x - this.drag.startScreen.x) / this.cam.zoom
      const dy = (this.mouseScreen.y - this.drag.startScreen.y) / this.cam.zoom
      this.cam.x = this.drag.startCam.x - dx
      this.cam.y = this.drag.startCam.y + dy
      this.invalidate()
      return
    }

    if (this.drag?.kind === 'band') {
      this.drag.cursorScreen = { ...this.mouseScreen }
      this.updateBand()
      this.invalidate()
      return
    }

    // Before the snap: a stroke is followed, not snapped.
    if (this.drag?.kind === 'stroke') {
      this.extendStroke()
      this.invalidate()
      return
    }

    this.computeSnap()

    if (this.drag?.kind === 'pivot') {
      const travel = Math.hypot(
        this.mouseScreen.x - this.drag.grabScreen.x,
        this.mouseScreen.y - this.drag.grabScreen.y,
      )
      if (travel > 2) this.drag.moved = true
      this.canvas.style.cursor = 'grabbing'
      this.updatePivotDrag()
      this.invalidate()
      return
    }

    if (this.drag?.kind === 'tab') {
      const travel = Math.hypot(
        this.mouseScreen.x - this.drag.startScreen.x,
        this.mouseScreen.y - this.drag.startScreen.y,
      )
      if (travel > 2) this.drag.moved = true
      this.slideTab(this.drag.index, this.mouse)
      this.canvas.style.cursor = 'grabbing'
      this.invalidate()
      return
    }

    if (this.drag?.kind === 'move') {
      this.moveSelection()
      this.invalidate()
      return
    }

    if (this.drag?.kind === 'resize') {
      this.resizeSelectionDrag()
      this.canvas.style.cursor = this.resizeCursor(this.drag.corner)
      this.invalidate()
      return
    }

    if (this.pending && this.pending.pts.length >= 1) {
      const d = Math.hypot(
        this.mouseScreen.x - this.dragStartScreen.x,
        this.mouseScreen.y - this.dragStartScreen.y,
      )
      if (d > 6) this.pending.dragging = true
    }

    if (this.tool === 'select') {
      const hit = hitTest(this.doc, this.mouse, 8 / this.cam.zoom)
      if (hit.node !== this.hover.node || hit.edge !== this.hover.edge) {
        this.hover = hit
      }
      // The cursor is the only thing that tells you a handle is there before you
      // press it, so it follows the handle rather than the tool.
      const handle = this.handleAt(this.mouseScreen)
      this.canvas.style.cursor = handle ? this.resizeCursor(handle) : 'default'
    } else if (this.tool === 'tab') {
      this.canvas.style.cursor = this.tabAt(this.mouse) >= 0 ? 'grab' : 'crosshair'
    } else this.refreshRotateCursor()

    this.invalidate()
  }

  private onPointerUp = (): void => {
    if (this.drag?.kind === 'pan') {
      this.drag = null
      return
    }
    if (this.drag?.kind === 'stroke') {
      const stroke = this.drag.points
      this.drag = null
      this.commitStroke(stroke)
      return
    }
    if (this.drag?.kind === 'band') {
      this.drag = null
      this.emit()
      return
    }
    if (this.drag?.kind === 'move') {
      const moved = this.drag.moved
      this.drag = null
      if (moved) this.emit()
      return
    }
    if (this.drag?.kind === 'resize') {
      const moved = this.drag.moved
      this.drag = null
      this.updateCursor()
      if (moved) this.emit()
      else this.invalidate()
      return
    }
    if (this.drag?.kind === 'tab') {
      const { index, moved } = this.drag
      this.drag = null
      this.canvas.style.cursor = 'grab'
      const points = [...placedTabs(this.doc.tabs)]
      if (!moved) {
        // Pressing a tab and letting go without moving still removes it, and the
        // undo taken when it was grabbed puts it back.
        points.splice(index, 1)
        this.doc.tabs = { ...this.doc.tabs, points }
        this.statusMessage = points.length > 0
          ? `tab removed — ${points.length} left`
          : 'last placed tab removed — the outline is cut through'
      } else {
        this.statusMessage = `${points.length} holding tab${points.length === 1 ? '' : 's'} placed, ${formatLength(this.doc.tabs.width, this.unit)} ${this.unit} wide`
      }
      this.emit()
      return
    }
    if (this.drag?.kind === 'pivot') {
      const { moved, origin } = this.drag
      this.drag = null
      this.refreshRotateCursor()
      if (!moved) {
        // A press on the handle without a drag puts the pivot back where it was,
        // so a grab that goes nowhere changes nothing.
        this.rotatePivot = origin ? { ...origin } : null
        this.invalidate()
        return
      }
      this.setRotatePivot(this.snapAnchor ?? this.mouse)
      return
    }

    const p = this.pending
    if (p && p.pts.length === 1) {
      if (p.dragging) {
        p.pts.push({ ...this.mouse })
        p.nodes.push(this.snapAnchor?.nodeId ?? null)
        if (this.requiredPoints() === 2) this.commitPending()
      } else if (this.tool === 'stamp' || this.tool === 'text') {
        // One click drops a stamp at its default size; dragging is only how you
        // choose a size. Two clicks to place one would be a needless extra click
        // when a border wants a dozen copies. Letters work the same way.
        this.commitPending()
      }
    }
    this.invalidate()
  }

  private onDoubleClick = (): void => {
    if (this.tool === 'select') {
      this.sel = emptySelection()
      this.emit()
    }
  }

  private onWheel = (ev: WheelEvent): void => {
    ev.preventDefault()
    this.updateMouse(ev as unknown as PointerEvent)

    // Sideways wheel, or a two-finger swipe on a laptop trackpad, scrolls the
    // drawing instead of zooming it: a piece dropped past the right edge is then
    // reachable by pushing the view, rather than only by a space-drag that
    // nobody discovers. Shift+wheel does the same from a plain mouse wheel.
    const sideways = ev.deltaX !== 0
    if (sideways || ev.shiftKey) {
      const dx = sideways ? ev.deltaX : ev.deltaY
      const dy = sideways ? ev.deltaY : 0
      this.cam.x += dx / this.cam.zoom
      this.cam.y += dy / this.cam.zoom
      this.invalidate()
      return
    }

    const before = screenToWorld(this, this.mouseScreen, this.view)
    const factor = Math.exp(-ev.deltaY * 0.0015)
    this.cam.zoom = clampZoom(this.cam.zoom * factor)
    const after = screenToWorld(this, this.mouseScreen, this.view)
    this.cam.x += before.x - after.x
    this.cam.y += before.y - after.y
    this.invalidate()
  }

  /* ---------------------------------------------------------------- *
   * Selection
   * ---------------------------------------------------------------- */

  private selectDown(ev: PointerEvent): void {
    // A handle wins over whatever is under it. The handles sit just outside the
    // box for exactly this reason: the joint at a corner is still grabbable.
    const handle = this.handleAt(this.mouseScreen)
    if (handle) {
      this.startResize(handle)
      return
    }

    const hit = hitTest(this.doc, this.mouse, 8 / this.cam.zoom)
    this.hover = hit
    const additive = ev.shiftKey

    if (hit.node) {
      if (additive) {
        if (this.sel.nodes.has(hit.node)) this.sel.nodes.delete(hit.node)
        else this.sel.nodes.add(hit.node)
        this.emit()
        return
      }
      if (!this.sel.nodes.has(hit.node)) {
        // Keep the edge selection if this node is part of it; otherwise reselect.
        if (!this.nodeBelongsToSelection(hit.node)) this.sel = emptySelection()
        this.sel.nodes.add(hit.node)
      }
      // Say the selection changed before the drag starts. Without this the panels
      // kept the numbers from whatever was selected last, and the size, length and
      // `at` fields only caught up when something else forced a redraw.
      this.emit()
      this.startMove(this.doc.nodes[hit.node])
      return
    }

    if (hit.edge) {
      if (additive) {
        if (this.sel.edges.has(hit.edge)) this.sel.edges.delete(hit.edge)
        else this.sel.edges.add(hit.edge)
        this.emit()
        return
      }
      if (!this.sel.edges.has(hit.edge)) {
        this.sel = emptySelection()
        this.sel.edges.add(hit.edge)
      }
      this.emit()
      const e = this.doc.edges[hit.edge]
      this.startMove(this.doc.nodes[e.a])
      return
    }

    if (!additive) this.sel = emptySelection()
    this.drag = {
      kind: 'band',
      startScreen: { ...this.mouseScreen },
      cursorScreen: { ...this.mouseScreen },
    }
    this.emit()
  }

  private nodeBelongsToSelection(id: NodeId): boolean {
    for (const edgeId of this.sel.edges) {
      const e = this.doc.edges[edgeId]
      if (e && (e.a === id || e.b === id)) return true
    }
    return false
  }

  private startMove(grabNode: { x: number; y: number }): void {
    const ids = D.nodesOfSelection(this.doc, this.sel)
    const origin = new Map<NodeId, Vec>()
    for (const id of ids) {
      const n = this.doc.nodes[id]
      origin.set(id, { x: n.x, y: n.y })
    }
    this.drag = {
      kind: 'move',
      start: { ...this.mouse },
      grab: { x: grabNode.x, y: grabNode.y },
      origin,
      moved: false,
    }
  }

  private moveSelection(): void {
    const drag = this.drag
    if (!drag || drag.kind !== 'move') return
    let dx = this.mouse.x - drag.start.x
    let dy = this.mouse.y - drag.start.y

    if (this.gridSnap) {
      const step = gridStepFor(this.cam.zoom, this.unit)
      const tx = Math.round((drag.grab.x + dx) / step) * step
      const ty = Math.round((drag.grab.y + dy) / step) * step
      dx = tx - drag.grab.x
      dy = ty - drag.grab.y
    }

    if (!drag.moved) {
      if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) return
      this.pushUndo()
      drag.moved = true
    }

    for (const [id, p] of drag.origin) {
      const n = this.doc.nodes[id]
      if (!n) continue
      n.x = p.x + dx
      n.y = p.y + dy
    }
    this.statusMessage = `moved ${dx.toFixed(2)}, ${dy.toFixed(2)} mm`
  }

  /**
   * The four corner handles, in screen coordinates, just outside the box.
   *
   * Outside rather than on the corners: a handle sitting on a joint would steal
   * the press that was meant to drag the joint, and welding is most of the work.
   */
  resizeHandles(): { corner: ResizeCorner; screen: Vec }[] {
    if (!this.handlesLive()) return []
    const box = this.selectionBounds()
    if (!box) return []
    if (box.maxX - box.minX < 1e-9 && box.maxY - box.minY < 1e-9) return []

    const bl = worldToScreen(this, { x: box.minX, y: box.minY }, this.view)
    const tr = worldToScreen(this, { x: box.maxX, y: box.maxY }, this.view)
    const x0 = Math.min(bl.x, tr.x)
    const x1 = Math.max(bl.x, tr.x)
    const y0 = Math.min(bl.y, tr.y)
    const y1 = Math.max(bl.y, tr.y)
    const out = 9

    return [
      { corner: 'sw', screen: { x: x0 - out, y: y1 + out } },
      { corner: 'se', screen: { x: x1 + out, y: y1 + out } },
      { corner: 'ne', screen: { x: x1 + out, y: y0 - out } },
      { corner: 'nw', screen: { x: x0 - out, y: y0 - out } },
    ]
  }

  /** Handles belong to the select tool, and step aside while a band is drawn. */
  private handlesLive(): boolean {
    if (this.tool !== 'select') return false
    if (this.drag?.kind === 'band') return false
    return !D.selectionIsEmpty(this.sel)
  }

  private handleAt(screen: Vec): ResizeCorner | null {
    for (const handle of this.resizeHandles()) {
      if (Math.abs(handle.screen.x - screen.x) <= 7 && Math.abs(handle.screen.y - screen.y) <= 7) {
        return handle.corner
      }
    }
    return null
  }

  /** Cursor that matches the corner being taken hold of. */
  private resizeCursor(corner: ResizeCorner): string {
    return corner === 'nw' || corner === 'se' ? 'nwse-resize' : 'nesw-resize'
  }

  private startResize(corner: ResizeCorner): void {
    const box = this.selectionBounds()
    if (!box) return

    const from: Vec =
      corner === 'sw'
        ? { x: box.minX, y: box.minY }
        : corner === 'se'
          ? { x: box.maxX, y: box.minY }
          : corner === 'ne'
            ? { x: box.maxX, y: box.maxY }
            : { x: box.minX, y: box.maxY }

    const anchor: Vec =
      corner === 'sw'
        ? { x: box.maxX, y: box.maxY }
        : corner === 'se'
          ? { x: box.minX, y: box.maxY }
          : corner === 'ne'
            ? { x: box.minX, y: box.minY }
            : { x: box.maxX, y: box.minY }

    const origin = new Map<NodeId, Vec>()
    for (const id of D.nodesOfSelection(this.doc, this.sel)) {
      const n = this.doc.nodes[id]
      origin.set(id, { x: n.x, y: n.y })
    }

    this.drag = {
      kind: 'resize',
      corner,
      anchor,
      from,
      offset: { x: from.x - this.mouse.x, y: from.y - this.mouse.y },
      origin,
      moved: false,
      even: D.selectionHasArcs(this.doc, this.sel),
    }
    this.canvas.style.cursor = this.resizeCursor(corner)
  }

  /**
   * Scale the selection to the corner under the pointer.
   *
   * The corner snaps to the grid when grid snap is on, which is the whole point
   * of a handle: drag until the readout says 120 and it is 120. Arcs are the
   * exception the geometry core already knows about — a bulge is a fraction of a
   * circle, so a piece containing one scales evenly, taking whichever axis the
   * pointer has moved furthest.
   */
  private resizeSelectionDrag(): void {
    const drag = this.drag
    if (!drag || drag.kind !== 'resize') return

    let target = { x: this.mouse.x + drag.offset.x, y: this.mouse.y + drag.offset.y }
    if (this.gridSnap) {
      const step = gridStepFor(this.cam.zoom, this.unit)
      target = { x: Math.round(target.x / step) * step, y: Math.round(target.y / step) * step }
    }

    const { sx, sy } = D.cornerScale(drag.from, drag.anchor, target, drag.even)
    const spanX = Math.abs(drag.from.x - drag.anchor.x)
    const spanY = Math.abs(drag.from.y - drag.anchor.y)

    if (!drag.moved) {
      if (Math.abs(sx - 1) < 1e-9 && Math.abs(sy - 1) < 1e-9) return
      this.pushUndo()
      drag.moved = true
    }

    for (const [id, p] of drag.origin) {
      const n = this.doc.nodes[id]
      if (!n) continue
      n.x = drag.anchor.x + (p.x - drag.anchor.x) * sx
      n.y = drag.anchor.y + (p.y - drag.anchor.y) * sy
    }

    const w = spanX * sx
    const h = spanY * sy
    this.statusMessage = `size ${formatLength(w, this.unit)} × ${formatLength(h, this.unit)} ${this.unit}${
      drag.even ? ' — even, the piece has curves' : ''
    }`
  }

  private updateBand(): void {
    const drag = this.drag
    if (!drag || drag.kind !== 'band') return
    const a = screenToWorld(this, drag.startScreen, this.view)
    const b = screenToWorld(this, drag.cursorScreen, this.view)
    const box: Box = {
      minX: Math.min(a.x, b.x),
      minY: Math.min(a.y, b.y),
      maxX: Math.max(a.x, b.x),
      maxY: Math.max(a.y, b.y),
    }
    const sel = emptySelection()
    for (const n of Object.values(this.doc.nodes)) {
      if (n.x >= box.minX && n.x <= box.maxX && n.y >= box.minY && n.y <= box.maxY) {
        sel.nodes.add(n.id)
      }
    }
    for (const e of Object.values(this.doc.edges)) {
      const na = this.doc.nodes[e.a]
      const nb = this.doc.nodes[e.b]
      if (!na || !nb) continue
      const inA = na.x >= box.minX && na.x <= box.maxX && na.y >= box.minY && na.y <= box.maxY
      const inB = nb.x >= box.minX && nb.x <= box.maxX && nb.y >= box.minY && nb.y <= box.maxY
      if (inA && inB) sel.edges.add(e.id)
    }
    this.sel = sel
  }

  selectAll(): void {
    this.sel = D.selectAll(this.doc)
    this.emit()
  }

  clearSelection(): void {
    this.sel = emptySelection()
    this.emit()
  }

  /* ---------------------------------------------------------------- *
   * Drawing
   * ---------------------------------------------------------------- */

  private requiredPoints(): number {
    if (this.tool === 'arc') return 3
    if (this.tool === 'point' || this.tool === 'text') return 1
    if (this.tool === 'select') return 0
    return 2
  }

  /** The distance and the two components, in the display unit and then the other. */
  measureText(a: Vec, b: Vec): string {
    const dx = Math.abs(b.x - a.x)
    const dy = Math.abs(b.y - a.y)
    const other: Unit = this.unit === 'mm' ? 'in' : 'mm'
    const length = Math.hypot(dx, dy)
    return `distance ${formatLength(length, this.unit)} ${this.unit} (${formatLength(length, other)} ${other}) · across ${formatLength(dx, this.unit)}, up ${formatLength(dy, this.unit)}`
  }

  private nodeForPoint(p: Vec, snapped: NodeId | null): NodeId {
    if (snapped && this.doc.nodes[snapped]) return snapped
    return D.addNode(this.doc, p)
  }

  private drawDown(): void {
    const anchor = this.snapAnchor
    const p: Vec = anchor ? { x: anchor.x, y: anchor.y } : { ...this.mouse }

    if (this.tool === 'point') {
      if (anchor?.nodeId) {
        this.sel = { nodes: new Set([anchor.nodeId]), edges: new Set() }
        this.emit()
        return
      }
      this.pushUndo()
      const id = D.addNode(this.doc, p)
      this.sel = { nodes: new Set([id]), edges: new Set() }
      this.statusMessage = 'marker point placed'
      this.emit()
      return
    }

    if (!this.pending) {
      this.pending = { pts: [p], nodes: [anchor?.nodeId ?? null], dragging: false }
      this.emit()
      return
    }

    this.pending.pts.push(p)
    this.pending.nodes.push(anchor?.nodeId ?? null)
    if (this.pending.pts.length >= this.requiredPoints()) this.commitPending()
    this.emit()
  }

  /* ---------------------------------------------------------------- *
   * Freehand
   * ---------------------------------------------------------------- */

  /** Collect the pointer's path, leaving out points too close to matter. */
  private extendStroke(): void {
    const drag = this.drag
    if (!drag || drag.kind !== 'stroke') return
    const last = drag.points[drag.points.length - 1]
    // Two screen pixels is under the accuracy of a hand, and every extra point
    // slows the fits without telling them anything new.
    if (Math.hypot(this.mouse.x - last.x, this.mouse.y - last.y) * this.cam.zoom < 2) return
    drag.points.push({ ...this.mouse })
  }

  /**
   * Read a finished stroke and put the clean shape in its place.
   *
   * The stroke is only a drawing of the shape: what lands on the canvas is the
   * shape itself — nodes, lines and arcs — so it welds, mirrors, offsets and
   * exports like anything else. The status line says how far the hand strayed, so
   * a shape that was read wrongly is obvious rather than mysterious.
   */
  commitStroke(stroke: Vec[]): void {
    const read = readSketch(stroke)
    if (!read) {
      this.statusMessage = 'that stroke was too short to read — drag further next time'
      this.emit()
      return
    }

    this.pushUndo()
    this.sel = D.buildRecipe(this.doc, read.recipe)
    this.statusMessage = `${this.describeReading(read)} · within ${formatLength(read.deviation, this.unit)} ${this.unit} of your stroke`
    this.emit()
  }

  private describeReading(read: SketchReading): string {
    const u = this.unit
    if (read.kind === 'circle') return `circle ${formatLength(read.measure * 2, u)} ${u} across`
    if (read.kind === 'rectangle') {
      return `rectangle ${formatLength(read.width, u)} × ${formatLength(read.height, u)} ${u}`
    }
    if (read.kind === 'line') return `line ${formatLength(read.measure, u)} ${u}`
    const edges = read.recipe.edges.length
    return read.closed
      ? `closed ${edges}-segment outline`
      : `${edges}-segment path`
  }

  private commitPending(): void {
    const pending = this.pending
    if (!pending) return
    const { pts, nodes } = pending
    this.pending = null

    if (this.tool === 'line' || this.tool === 'arc') {
      const pa = pts[0]
      // An arc is clicked ends-first: the second point is the far end and the
      // third only says how far the arc bows out from the chord between them, so
      // it never becomes a node. That is the order the hand expects — put the two
      // ends where they belong, then bend the arc between them.
      const isArc = this.tool === 'arc' && pts.length >= 3
      const pb = pts[isArc ? 1 : pts.length - 1]
      if (dist(pa, pb) < 0.05) return
      const bulge = isArc ? (bulgeFrom3Points(pa, pts[2], pb) ?? 0) : 0
      this.pushUndo()
      const a = this.nodeForPoint(pa, nodes[0])
      const b = this.nodeForPoint(pb, nodes[isArc ? 1 : nodes.length - 1])
      const id = D.addSegment(this.doc, a, b, bulge)
      this.sel = id ? { nodes: new Set(), edges: new Set([id]) } : emptySelection()
      this.statusMessage = this.tool === 'arc' ? 'arc added' : 'line added'
      this.emit()
      return
    }

    if (this.tool === 'rect') {
      const [p0, p1] = pts
      if (Math.abs(p1.x - p0.x) < 0.05 && Math.abs(p1.y - p0.y) < 0.05) return
      this.pushUndo()
      this.sel = D.buildRecipe(this.doc, D.rectRecipe(p0.x, p0.y, p1.x, p1.y))
      this.statusMessage = 'rectangle added'
      this.emit()
      return
    }

    if (this.tool === 'circle') {
      const [c, edge] = pts
      const r = dist(c, edge)
      if (r < 0.5) return
      this.pushUndo()
      this.sel = D.buildRecipe(this.doc, D.circleRecipe(c.x, c.y, r))
      this.statusMessage = `circle r ${r.toFixed(2)} mm`
      this.emit()
      return
    }

    if (this.tool === 'text') {
      this.placeText(pts[0])
      return
    }

    if (this.tool === 'measure') {
      const [a, b] = pts
      if (dist(a, b) < 1e-9) return
      // A measurement is a reading, not geometry: no undo step, nothing to export.
      this.measurement = { a: { ...a }, b: { ...b } }
      this.statusMessage = this.measureText(a, b)
      this.emit()
      return
    }

    if (this.tool === 'stamp') {
      const [origin, edge] = pts
      const dragged = pts.length > 1 && dist(origin, edge) > 4
      const recipe = this.stampFor(origin, dragged ? dist(origin, edge) : null)
      if (!recipe) {
        this.statusMessage = 'that shape is no longer in the library'
        this.emit()
        return
      }
      this.pushUndo()
      this.sel = D.buildRecipe(this.doc, recipe)
      const label = this.stampLabel || 'stamp'
      this.statusMessage =
        dragged || this.stampWidth === null
          ? `${label} @ ${(dragged ? dist(origin, edge) : 40).toFixed(0)} mm`
          : `${label} — ${formatLength(this.stampWidth, this.unit)} ${this.unit} wide`
      this.emit()
    }
  }

  /** Preview polylines for the tool in progress. */
  previewPolylines(): Vec[][] {
    const pending = this.pending
    if (!pending || pending.pts.length === 0) return []
    const cursor = this.snapAnchor
      ? { x: this.snapAnchor.x, y: this.snapAnchor.y }
      : { ...this.mouse }
    const pts = [...pending.pts]
    if (pts.length < this.requiredPoints()) pts.push(cursor)

    if (this.tool === 'line') return [[pts[0], pts[1]]]
    if (this.tool === 'arc') {
      // One point down: the chord follows the pointer. Both ends down: the ends
      // stay put and the pointer bows the arc out from the chord between them —
      // which is the arc the next click commits.
      if (pts.length < 3) return [[pts[0], pts[1]]]
      const bulge = bulgeFrom3Points(pts[0], pts[2], pts[1]) ?? 0
      return [sampleEdge(pts[0], pts[1], bulge, 48)]
    }
    if (this.tool === 'rect') {
      const [p0, p1] = pts
      return [
        [
          { x: p0.x, y: p0.y },
          { x: p1.x, y: p0.y },
          { x: p1.x, y: p1.y },
          { x: p0.x, y: p1.y },
          { x: p0.x, y: p0.y },
        ],
      ]
    }
    if (this.tool === 'circle') {
      const [c, e] = pts
      return [sampleEdge({ x: c.x - dist(c, e), y: c.y }, { x: c.x + dist(c, e), y: c.y }, 1, 60)]
    }
    // Measure draws itself in render: the line, the legs and both readouts, so
    // nothing is previewed here.
    if (this.tool === 'measure') return []

    if (this.tool === 'text') {
      // The letters themselves, at the point the click would land, so the size and
      // the spelling can be judged before committing.
      const at = this.snapAnchor ?? this.mouse
      return this.letters().shapes.map((shape) =>
        shape.edges.flatMap((edge) =>
          sampleEdge(shape.points[edge.a], shape.points[edge.b], edge.bulge, 24).map((point) => ({
            x: point.x + at.x,
            y: point.y + at.y,
          })),
        ),
      )
    }
    if (this.tool === 'stamp') {
      const [origin, e] = pts
      const dragged = pts.length > 1 && dist(origin, e) > 4
      // The ghost is the real size, so a typed width can be judged before the
      // click rather than after it.
      const recipe = this.stampFor(origin, dragged ? dist(origin, e) : null)
      return recipe ? recipePolylines(recipe) : []
    }
    return []
  }

  cancel(): void {
    this.pending = null
    this.drag = null
    this.snapAnchor = null
    this.statusMessage = 'cancelled'
    this.emit()
  }

  setTool(tool: Tool): void {
    this.tool = tool
    this.pending = null
    this.snapAnchor = null
    // A pivot belongs to one turn of the tool; coming back starts from the centre.
    if (tool !== 'rotate') this.rotatePivot = null
    // A measurement belongs to the measure tool, like the pivot to rotate.
    if (tool !== 'measure') this.measurement = null
    this.updateCursor()
    this.emit()
  }

  /* ---------------------------------------------------------------- *
   * Lettering
   * ---------------------------------------------------------------- */

  setText(value: string): void {
    this.textValue = value
    this.letterCache = null
    this.emit()
  }

  setTextSize(size: number): void {
    this.textSize = Math.min(500, Math.max(2, Number.isFinite(size) ? size : this.textSize))
    this.letterCache = null
    this.emit()
  }

  /**
   * Gap left between letters, in millimetres. Null is the font's own spacing,
   * which grows with the letter height; a number is exact, so a word can be
   * opened out to fill a line or closed up to look tight.
   */
  setTextSpacing(spacing: number | null): void {
    const next =
      spacing !== null && Number.isFinite(spacing) && spacing >= 0
        ? Math.min(200, spacing)
        : null
    this.textSpacing = next
    this.letterCache = null
    this.statusMessage =
      next === null
        ? 'letter spacing back to the font\u2019s own'
        : `letters ${formatLength(next, this.unit)} ${this.unit} apart`
    this.emit()
  }

  /** The word, laid out and fitted, cached until the word or the size changes. */
  private letters(): { shapes: TextShape[]; missing: string[] } {
    if (
      this.letterCache &&
      this.letterCache.value === this.textValue &&
      this.letterCache.size === this.textSize &&
      this.letterCache.spacing === this.textSpacing
    ) {
      return this.letterCache
    }
    const block = textBlock(this.textValue, {
      size: this.textSize,
      spacing: this.textSpacing ?? undefined,
      align: 'left',
    })
    this.letterCache = {
      value: this.textValue,
      size: this.textSize,
      spacing: this.textSpacing,
      shapes: block.shapes,
      missing: block.missing,
    }
    return this.letterCache
  }

  /**
   * Put the word on the drawing with its left edge and baseline at `at`.
   *
   * The letters arrive as ordinary geometry, selected, so everything else applies
   * to them: moving, mirroring, the typed position boxes, the kerf, the check.
   */
  placeText(at: Vec): void {
    const value = this.textValue.trim()
    if (!value) {
      this.statusMessage = 'type the letters in the Text panel first'
      this.emit()
      return
    }

    const { shapes, missing } = this.letters()
    if (shapes.length === 0) {
      this.statusMessage = `no letter shapes for "${value}"`
      this.emit()
      return
    }

    this.pushUndo()
    const created = emptySelection()
    for (const shape of shapes) {
      const points = shape.points.map((point) => ({ x: point.x + at.x, y: point.y + at.y }))
      // Every stroke of a letter is engraving, closed or not: an O that was
      // treated as a profile would be cut straight through the board.
      const edges = shape.edges.map((edge) => ({ ...edge, engrave: true as const }))
      const built = D.buildRecipe(this.doc, { points, edges }, 0.02)
      for (const id of built.nodes) created.nodes.add(id)
      for (const id of built.edges) created.edges.add(id)
    }
    this.sel = created

    const gaps = missing.length > 0 ? ` — no letter for ${missing.join(' ')}` : ''
    this.statusMessage = `"${value}" at ${formatLength(this.textSize, this.unit)} ${this.unit}${gaps}`
    this.emit()
  }

  /** Built-in stamp or a saved shape, laid out with its corner at `at`. */
  private stampGeometry(at: Vec, size: number): ShapeRecipe | null {
    if (isUserStamp(this.stampId)) {
      const shape = this.shapeLookup(shapeIdOf(this.stampId))
      return shape ? shapeRecipe(shape, at, size) : null
    }
    return stampRecipe(this.stampId as StampId, at, size)
  }

  /**
   * A stamp as it will be dropped: `dragSize` when the pointer chose the size,
   * otherwise the typed width, otherwise the tool's own 40 mm.
   */
  private stampFor(at: Vec, dragSize: number | null): ShapeRecipe | null {
    const recipe = this.stampGeometry(at, dragSize ?? 40)
    if (!recipe) return null
    if (dragSize !== null || this.stampWidth === null) return recipe
    return scaleRecipeToWidth(recipe, at, this.stampWidth)
  }

  /** The width a click drops a stamp at, or null for the default. */
  setStampWidth(width: number | null): void {
    const next = width !== null && Number.isFinite(width) && width > 0 ? width : null
    this.stampWidth = next
    this.statusMessage =
      next === null
        ? 'stamps drop at their own size — drag on the canvas to choose one'
        : `stamps drop ${formatLength(next, this.unit)} ${this.unit} wide`
    this.emit()
  }

  setStamp(id: string, label = ''): void {
    this.stampId = id
    this.stampLabel = label
    this.tool = 'stamp'
    this.pending = null
    this.updateCursor()
    this.emit()
  }

  private updateCursor(): void {
    this.canvas.style.cursor = this.tool === 'select' ? 'default' : 'crosshair'
  }

  /**
   * Turn the selection one step about its own centre.
   *
   * The selection stays selected afterwards on purpose: the tool is a handle you
   * keep using — another click, another Tab, another step — until you deselect or
   * pick a different tool.
   */
  rotateSelected(): void {
    if (D.selectionIsEmpty(this.sel)) {
      this.statusMessage = 'select something to turn, then click again'
      this.onChange()
      return
    }
    if (!Number.isFinite(this.rotateAngle) || this.rotateAngle === 0) {
      this.statusMessage = 'set a turn angle first — the box is under the tools'
      this.onChange()
      return
    }

    // Follow the point that travels furthest, so the arc drawn afterwards is the
    // widest readable sweep rather than a dot next to the pivot.
    const pivot = this.rotationPivot()
    let tracked: NodeId | null = null
    let reach = 0
    if (pivot) {
      for (const id of D.nodesOfSelection(this.doc, this.sel)) {
        const node = this.doc.nodes[id]
        if (!node) continue
        const distance = Math.hypot(node.x - pivot.x, node.y - pivot.y)
        if (distance > reach) {
          reach = distance
          tracked = id
        }
      }
    }
    const from = tracked ? { ...this.doc.nodes[tracked] } : null

    this.pushUndo()
    const count = D.rotateSelection(this.doc, this.sel, this.rotateAngle, this.rotatePivot ?? undefined)
    const degrees = Number(this.rotateAngle.toFixed(3))

    if (pivot && tracked && from && reach > 1e-9) {
      this.playTurnCue({ pivot, from, to: { ...this.doc.nodes[tracked] }, degrees, at: performance.now() })
    }
    const where = this.rotatePivot ? 'the pivot' : 'the selection centre'
    this.statusMessage = `turned ${count} point${count === 1 ? '' : 's'} ${degrees}° about ${where}`
    this.emit()
  }

  /** Grab cursor over the handle, crosshair elsewhere; only with the rotate tool. */
  private refreshRotateCursor(): void {
    if (this.tool !== 'rotate' || this.spaceDown) return
    this.canvas.style.cursor = this.hitsPivot() ? 'grab' : 'crosshair'
  }

  /**
   * Is the pointer on the pivot handle, close enough to take hold of it?
   *
   * Only an aimed pivot is grabbable. The marker on the selection centre is a
   * readout, not a handle: the middle of a shape is exactly where a click to turn
   * it would be aimed, and stealing that click to start a drag would be a trap.
   */
  private hitsPivot(): boolean {
    if (!this.rotatePivot) return false
    const pivot = this.rotatePivot
    const screen = worldToScreen(this, pivot, this.view)
    return Math.hypot(this.mouseScreen.x - screen.x, this.mouseScreen.y - screen.y) <= 11
  }

  /**
   * Follow the cursor while the pivot is being dragged.
   *
   * The snap anchor is already up to date, so a dragged pivot clicks onto joints
   * and grid spots the same way a placed one does. No status message during the
   * drag: the coordinates would flicker; the release reports where it landed.
   */
  private updatePivotDrag(): void {
    const point = this.snapAnchor ?? this.mouse
    this.rotatePivot = { x: point.x, y: point.y }
    this.invalidate()
  }

  /** The point the rotate tool turns about right now, for the canvas marker. */
  rotationPivot(): Vec | null {
    if (this.rotatePivot) return this.rotatePivot
    const box = this.selectionBounds()
    return box ? { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 } : null
  }

  /**
   * Put the pivot on a point — a joint, the corner of a piece, or a grid spot.
   *
   * Nothing rotates here: this is aiming the tool. `null` puts it back on the
   * selection's own centre.
   */
  setRotatePivot(point: Vec | null): void {
    this.rotatePivot = point ? { x: point.x, y: point.y } : null
    this.statusMessage = point
      ? `pivot at ${formatLength(point.x, this.unit)}, ${formatLength(point.y, this.unit)} ${this.unit} — click to turn about it`
      : 'pivot back on the selection centre'
    this.emit()
  }

  /**
   * Show a turn for a moment: an arc from where the point was to where it went.
   *
   * The geometry jumps instantly, which is easy to miss on a busy drawing, so the
   * sweep and its angle are drawn over the result and fade out.
   */
  private playTurnCue(cue: { pivot: Vec; from: Vec; to: Vec; degrees: number; at: number }): void {
    this.turnCue = cue
    cancelAnimationFrame(this.cueFrame)
    const frame = (): void => {
      this.invalidate()
      if (this.turnCue !== cue) return
      if (performance.now() - cue.at < TURN_CUE_MS) {
        this.cueFrame = requestAnimationFrame(frame)
        return
      }
      // Done: drop it, so a PNG taken afterwards cannot contain a turn from a
      // minute ago.
      this.turnCue = null
      this.invalidate()
    }
    this.cueFrame = requestAnimationFrame(frame)
  }

  /** The angle each rotate step turns, in degrees, positive anticlockwise. */
  setRotateAngle(degrees: number): void {
    const next = Number.isFinite(degrees) ? degrees : 0
    if (next === this.rotateAngle) return
    this.rotateAngle = next
    this.statusMessage = next === 0 ? 'turn angle 0° — nothing would move' : `turn angle ${next}°`
    this.emit()
  }

  /* ---------------------------------------------------------------- *
   * Edit commands
   * ---------------------------------------------------------------- */

  deleteSelection(): void {
    if (D.selectionIsEmpty(this.sel)) return
    this.pushUndo()
    const n = D.deleteSelection(this.doc, this.sel)
    this.statusMessage = `deleted ${n} item${n === 1 ? '' : 's'}`
    this.emit()
  }

  copy(): void {
    this.clipboard = selectionToRecipe(this.doc, this.sel)
    this.statusMessage = this.clipboard ? `copied ${this.clipboard.edges.length} edges` : 'nothing to copy'
    this.onChange()
  }

  paste(): void {
    if (!this.clipboard) return
    this.pushUndo()
    const recipe = offsetRecipe(this.clipboard, 10, 10)
    this.sel = D.buildRecipe(this.doc, recipe, 0)
    this.statusMessage = 'pasted'
    this.emit()
  }

  duplicate(): void {
    if (D.selectionIsEmpty(this.sel)) return
    this.pushUndo()
    this.sel = D.copySelection(this.doc, this.sel, 10, 10)
    this.statusMessage = 'duplicated'
    this.emit()
  }

  flip(axis: 'h' | 'v'): void {
    if (D.selectionIsEmpty(this.sel)) return
    this.pushUndo()
    D.flipSelection(this.doc, this.sel, axis)
    this.statusMessage = axis === 'h' ? 'flipped horizontally' : 'flipped vertically'
    this.emit()
  }

  /**
   * Mirror a copy of the selection.
   *
   * On a board, the axis is the board's centre line, so building one side and
   * mirroring fills the other side at exactly the right distance with no
   * arithmetic. Without a board it mirrors about the selection's own edge.
   */
  mirror(axis: 'h' | 'v', side: 'max' | 'min' = 'max'): void {
    if (D.selectionIsEmpty(this.sel)) return
    this.pushUndo()

    const frame = this.doc.frame
    if (frame) {
      const axisPos = axis === 'h' ? frame.x + frame.width / 2 : frame.y + frame.height / 2
      this.sel = D.mirrorCopyAbout(this.doc, this.sel, axis, axisPos, this.mirrorGap)
      this.statusMessage =
        this.mirrorGap === 0
          ? 'mirrored about the board centre and welded at the seam'
          : `mirrored about the board centre with a ${this.mirrorGap} mm gap`
    } else {
      this.sel = D.mirrorCopy(this.doc, this.sel, axis, this.mirrorGap, side)
      this.statusMessage =
        this.mirrorGap === 0 ? 'mirrored and welded at the seam' : `mirrored with ${this.mirrorGap} mm gap`
    }
    this.emit()
  }

  /* ---------------------------------------------------------------- *
   * Board
   * ---------------------------------------------------------------- */

  setFrameSize(width: number, height: number): void {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      this.statusMessage = 'board size needs a positive width and height'
      this.onChange()
      return
    }
    this.pushUndo()
    const frame = D.setFrame(this.doc, width, height)
    const w = formatLength(frame.width, this.unit)
    const h = formatLength(frame.height, this.unit)
    this.statusMessage = `board ${w} × ${h} ${this.unit} — mirror H/V builds the other half`
    this.zoomToFit()
  }

  clearFrame(): void {
    if (!this.doc.frame) return
    this.pushUndo()
    this.doc.frame = null
    this.statusMessage = 'board outline removed'
    this.emit()
  }

  weldSelected(): void {
    const ids = [...this.sel.nodes]
    if (ids.length < 2) {
      this.statusMessage = 'select two or more points to weld'
      this.onChange()
      return
    }
    this.pushUndo()
    const kept = D.weld(this.doc, ids)
    this.sel = kept ? { nodes: new Set([kept]), edges: new Set() } : emptySelection()
    this.statusMessage = `welded ${ids.length} points`
    this.emit()
  }

  /**
   * Nudge the colliding pieces apart by the bit diameter.
   *
   * Each round moves every colliding piece once and then looks again, because one
   * move can push a piece into a third one. A few rounds is enough for an assembly
   * and stops a knot of overlapping pieces from shuffling forever.
   */
  fixCollisions(): void {
    const gap = Math.max(0.5, this.kerf.diameter)
    let moved = 0

    for (let round = 0; round < 4; round++) {
      const batch = collisionMoves(this.doc, gap)
      if (batch.length === 0) break
      // The snapshot goes in before the first node moves, so one undo takes the
      // whole fix back.
      if (moved === 0) this.pushUndo()
      for (const move of batch) {
        for (const id of move.nodes) {
          const node = this.doc.nodes[id]
          if (!node) continue
          node.x += move.dx
          node.y += move.dy
        }
      }
      moved += batch.length
    }

    // The caches were built before these moves, so they have to go.
    this.cutCache = null
    this.checkCache = null
    this.cutRevision += 1

    if (moved === 0) {
      const check = this.pathCheck()
      this.statusMessage =
        check.issues.length > 0
          ? 'a self-crossing has to be edited by hand — moving a piece cannot fix one'
          : 'nothing is crossing'
      this.onChange()
      return
    }

    const left = describeCheck(this.pathCheck())
    const pieces = `${moved} piece${moved === 1 ? '' : 's'}`
    this.statusMessage = `nudged ${pieces} apart by ${formatLength(gap, this.unit)} ${this.unit}${
      left ? ` · ${left} left` : ''
    }`
    this.emit()
  }

  healGaps(): void {
    this.pushUndo()
    const n = D.weldCoincident(this.doc, 0.5)
    this.statusMessage = n > 0 ? `closed ${n} gap${n === 1 ? '' : 's'} under 0.5 mm` : 'no gaps found'
    this.emit()
  }

  detach(): void {
    const edges = [...this.sel.edges]
    if (edges.length === 0) {
      this.statusMessage = 'select an edge to detach'
      this.onChange()
      return
    }
    this.pushUndo()
    const n = D.detachEdges(this.doc, edges)
    this.statusMessage = `detached ${n} edge${n === 1 ? '' : 's'}`
    this.emit()
  }

  offsetSelection(dx: number, dy: number): void {
    if (D.selectionIsEmpty(this.sel)) return
    if (dx === 0 && dy === 0) return
    this.pushUndo()
    D.translateSelection(this.doc, this.sel, dx, dy)
    const fx = formatLength(dx, this.unit)
    const fy = formatLength(dy, this.unit)
    this.statusMessage = `offset ${fx}, ${fy} ${this.unit}`
    this.emit()
  }

  /**
   * Line up the separate pieces of the selection on one edge or centre line.
   *
   * Needs two pieces to mean anything: one shape is already aligned with itself.
   */
  alignSelection(mode: D.AlignMode): void {
    if (D.selectionIsEmpty(this.sel)) return

    const parts = D.selectionParts(this.doc, this.sel)
    if (parts.length < 2) {
      this.statusMessage = 'select two or more separate shapes to align them'
      this.onChange()
      return
    }

    const moves = D.alignmentMoves(this.doc, this.sel, mode)
    const active = moves.filter((m) => Math.abs(m.dx) > 1e-9 || Math.abs(m.dy) > 1e-9)
    if (active.length === 0) {
      this.statusMessage = `already aligned on the ${ALIGN_LABELS[mode]}`
      this.onChange()
      return
    }

    this.pushUndo()
    D.alignSelection(this.doc, this.sel, mode)
    const shapes = `${parts.length} shape${parts.length === 1 ? '' : 's'}`
    this.statusMessage = `aligned ${shapes} on the ${ALIGN_LABELS[mode]}`
    this.emit()
  }

  /**
   * Space three or more pieces along a line.
   *
   * With `exactGap` the first piece stays put and the row is laid out at that
   * spacing; without it the two ends stay put and the gaps between them are
   * evened out.
   */
  spreadEvenly(exactGap?: number | null): void {
    if (D.selectionIsEmpty(this.sel)) return

    const parts = D.selectionParts(this.doc, this.sel).length
    if (parts < 3) {
      this.statusMessage = 'select three or more separate shapes to spread them out'
      this.onChange()
      return
    }

    const plan = D.spreadPlan(this.doc, this.sel, exactGap)
    if (!plan) {
      this.statusMessage = 'nothing to spread — the pieces have no gaps left to even out'
      this.onChange()
      return
    }

    const across = plan.axis === 'x' ? 'across' : 'up the page'
    const size = formatLength(Math.abs(plan.gap), this.unit)
    if (plan.moves.length === 0) {
      this.statusMessage = plan.typed
        ? `already spaced at ${size} ${this.unit}`
        : `already evenly spread ${across}, ${size} ${this.unit} gaps`
      this.onChange()
      return
    }

    this.pushUndo()
    D.spreadEvenly(this.doc, this.sel, exactGap)
    this.statusMessage = plan.typed
      ? plan.gap >= 0
        ? `spread ${plan.parts} pieces at ${size} ${this.unit} gaps`
        : `spread ${plan.parts} pieces, overlapping by ${size} ${this.unit}`
      : plan.gap >= 0
        ? `spread ${plan.parts} pieces ${across}, ${size} ${this.unit} gaps`
        : `spread ${plan.parts} pieces ${across} — they overlap by ${size} ${this.unit}`
    this.emit()
  }

  /**
   * Lay the selection out at exactly one gap apart.
   *
   * Two pieces are enough — packing sets a spacing rather than evening out gaps
   * that already exist. The first piece stays where it is and the rest follow, so
   * the row tightens towards its first part instead of drifting across the stock.
   */
  packSelection(gap: number): void {
    if (D.selectionIsEmpty(this.sel)) return

    const parts = D.selectionParts(this.doc, this.sel).length
    if (parts < 2) {
      this.statusMessage = 'select two or more separate shapes to pack them'
      this.onChange()
      return
    }

    const plan = D.packPlan(this.doc, this.sel, gap)
    if (!plan) {
      this.statusMessage = 'that gap is not a useable distance'
      this.onChange()
      return
    }

    const across = plan.axis === 'x' ? 'across' : 'up the page'
    const size = formatLength(plan.gap, this.unit)
    if (plan.moves.length === 0) {
      this.statusMessage = `already packed at ${size} ${this.unit} gaps`
      this.onChange()
      return
    }

    this.pushUndo()
    D.packSelection(this.doc, this.sel, gap)
    this.statusMessage = `packed ${plan.parts} pieces ${across} at ${size} ${this.unit} gaps`
    this.emit()
  }

  /**
   * Fill the board with copies of the selection, one gap apart.
   *
   * The selection is the tile — pack a row first if the tile is a row — and the
   * gap is the space the machine needs between parts: the bit diameter unless a
   * spacing is typed. The tile moves to the board's lower-left corner, which is
   * how the most parts fit on the stock, and the copies grow from there.
   */
  nestOnBoard(gap: number): void {
    if (D.selectionIsEmpty(this.sel)) return
    if (!this.doc.frame) {
      this.statusMessage = 'set a board size first, then fill it'
      this.onChange()
      return
    }

    const plan = D.nestPlan(this.doc, this.sel, gap)
    if (!plan) {
      this.statusMessage = 'no room for a second copy — the selection has to fit on the board with the gap between'
      this.onChange()
      return
    }

    this.pushUndo()
    D.nestOnBoard(this.doc, this.sel, gap)
    const size = formatLength(gap, this.unit)
    const edge = plan.margin > 0 ? `, ${formatLength(plan.margin, this.unit)} ${this.unit} off the edge` : ''
    this.statusMessage = `filled the board from its lower-left corner with ${plan.copies} cop${plan.copies === 1 ? 'y' : 'ies'} — ${plan.columns} × ${plan.rows} at ${size} ${this.unit} gaps${edge}`
    this.emit()
  }

  /**
   * The strip kept clear along the board edge when filling it.
   *
   * Kept with the drawing like the bit, because it belongs to the job: a board
   * clamped at the perimeter needs a margin, a board cut right to its edge does
   * not.
   */
  setNestMargin(mm: number): void {
    const next = Math.max(0, Number.isFinite(mm) ? mm : 0)
    if (next === (this.doc.nestMargin ?? 0)) return
    this.doc.nestMargin = next
    this.statusMessage = next > 0
      ? `nesting margin ${formatLength(next, this.unit)} ${this.unit} off the edge`
      : 'nesting margin off — parts fill to the board edge'
    this.emit()
  }

  /** Centre the selection on the board — the middle of the piece you are making. */
  centreOnBoard(): void {
    if (D.selectionIsEmpty(this.sel)) return
    if (!this.doc.frame) {
      this.statusMessage = 'set a board size first, then centre on it'
      this.onChange()
      return
    }

    const box = this.selectionBounds()
    if (!box) return
    const frame = this.doc.frame
    const dx = frame.x + frame.width / 2 - (box.minX + box.maxX) / 2
    const dy = frame.y + frame.height / 2 - (box.minY + box.maxY) / 2
    if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) {
      this.statusMessage = 'already centred on the board'
      this.onChange()
      return
    }

    this.pushUndo()
    D.centreSelectionOnFrame(this.doc, this.sel)
    this.statusMessage = 'centred on the board'
    this.emit()
  }

  /** Put the selection's lower-left corner on an exact coordinate. */
  placeSelection(x: number, y: number): void {
    if (D.selectionIsEmpty(this.sel)) return
    const box = this.selectionBounds()
    if (!box) return
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    if (Math.abs(x - box.minX) < 1e-9 && Math.abs(y - box.minY) < 1e-9) return

    this.pushUndo()
    D.placeSelection(this.doc, this.sel, x, y)
    const fx = formatLength(x, this.unit)
    const fy = formatLength(y, this.unit)
    this.statusMessage = `placed at ${fx}, ${fy} ${this.unit}`
    this.emit()
  }

  /** Exact width and height of the selection, for the size fields. */
  selectionSize(): { width: number; height: number } | null {
    const box = this.selectionBounds()
    return box ? { width: box.maxX - box.minX, height: box.maxY - box.minY } : null
  }

  /** The line the line fields are describing, when one straight edge is selected. */
  selectedLine(): D.LineShape | null {
    const edge = D.selectedLine(this.doc, this.sel)
    return edge ? D.describeLine(this.doc, edge) : null
  }

  /**
   * Scale the selection to an exact size, growing from its lower-left corner.
   *
   * `even` makes one typed side drive both, so the piece keeps its proportions.
   * It is also the only way to resize a selection that has arcs: a bulge is a
   * fraction of a circle, and a circle squashed one way is an ellipse this model
   * cannot hold. Nothing is scaled when the plan says no.
   */
  resizeSelection(width: number | null, height: number | null, even: boolean): void {
    if (D.selectionIsEmpty(this.sel)) return
    const u = this.unit

    const result = D.sizePlan(this.doc, this.sel, { width, height, even })
    if (!result.ok) {
      this.statusMessage = SIZE_MESSAGES[result.reason]
      this.emit()
      return
    }

    const plan = result.plan
    if (Math.abs(plan.sx - 1) < 1e-9 && Math.abs(plan.sy - 1) < 1e-9) {
      this.statusMessage = `already ${formatLength(plan.width, u)} × ${formatLength(plan.height, u)} ${u}`
      this.emit()
      return
    }

    this.pushUndo()
    D.applySize(this.doc, this.sel, plan)
    this.statusMessage = `size ${formatLength(plan.width, u)} × ${formatLength(plan.height, u)} ${u}${
      plan.uniform ? '' : ' — stretched sideways'
    }`
    this.emit()
  }

  /** Set the selected line's length. The end away from a joint does the moving. */
  resizeLine(length: number): void {
    const line = this.selectedLine()
    if (!line) {
      this.statusMessage = 'select one straight line to set its length'
      this.emit()
      return
    }
    if (!(length > 0)) {
      this.statusMessage = 'a line has to be longer than nothing'
      this.emit()
      return
    }
    if (Math.abs(line.length - length) < 1e-9) return

    this.pushUndo()
    D.setLineLength(this.doc, line, length)
    this.statusMessage = `line ${formatLength(length, this.unit)} ${this.unit} at ${Math.round(line.angle)}°`
    this.emit()
  }

  /** Turn the selected line to an exact angle about the end that stays put. */
  turnLine(degrees: number): void {
    const line = this.selectedLine()
    if (!line) {
      this.statusMessage = 'select one straight line to set its angle'
      this.emit()
      return
    }
    if (!Number.isFinite(degrees)) return

    const wrapped = ((degrees % 360) + 360) % 360
    if (Math.abs(line.angle - wrapped) < 1e-9) return

    this.pushUndo()
    D.setLineAngle(this.doc, line, wrapped)
    this.statusMessage = `line at ${Math.round(wrapped)}°`
    this.emit()
  }

  setMirrorGap(gap: number): void {
    this.mirrorGap = Number.isFinite(gap) ? gap : 0
    this.onChange()
  }

  newDoc(): void {
    this.pushUndo()
    this.doc = D.createDoc('untitled')
    this.kerf = { ...KERF_OFF }
    this.cutCache = null
    this.sel = emptySelection()
    this.syncImageElement()
    this.centerOrigin()
    this.statusMessage = 'new document'
    this.emit()
  }

  loadDoc(doc: Doc): void {
    this.pushUndo()
    this.restoreDoc(doc, `opened ${doc.name}`)
  }

  /**
   * Put a drawing on the canvas as the starting point rather than as an edit.
   *
   * Autosave uses this: the drawing you were working on is where you begin, not
   * something to undo past into an empty page.
   */
  restoreDoc(doc: Doc, message: string): void {
    // A drawing stored before a setting existed arrives without it, so the
    // document is brought up to date here rather than in every reader.
    if (!Number.isFinite(doc.thickness)) doc.thickness = DEFAULT_THICKNESS
    if (!doc.cutBits) doc.cutBits = {}
    if (!doc.tabs) doc.tabs = { ...DEFAULT_TABS }
    this.doc = doc
    this.kerf = doc.kerf ? { ...doc.kerf } : { ...KERF_OFF }
    this.cutCache = null
    this.sel = emptySelection()
    this.syncImageElement()
    this.zoomToFit()
    this.statusMessage = message
    this.emit()
  }

  /* ---------------------------------------------------------------- *
   * Reference image
   * ---------------------------------------------------------------- */

  private syncImageElement(): void {
    const image = this.doc.image
    if (!image) {
      this.imageElement = null
      this.imageSrc = null
      return
    }
    if (image.dataUrl === this.imageSrc) return
    this.imageSrc = image.dataUrl
    const element = new Image()
    element.onload = () => {
      this.imageElement = element
      this.invalidate()
    }
    element.src = image.dataUrl
  }

  setImage(dataUrl: string, aspect: number): void {
    this.pushUndo()
    D.placeImage(this.doc, dataUrl, aspect)
    this.syncImageElement()
    this.statusMessage = 'reference loaded — set its real width in mm, then trace it'
    this.zoomToFit()
  }

  /**
   * Scale the reference to a real-world size, about its centre.
   *
   * `keepAspect` is the lock in the panel: on, the other side follows, so the
   * picture keeps its shape and a trace of it comes out undistorted.
   */
  setImageWidth(mm: number, keepAspect = true): void {
    this.resizeImage({ width: mm }, keepAspect)
  }

  setImageHeight(mm: number, keepAspect = true): void {
    this.resizeImage({ height: mm }, keepAspect)
  }

  private resizeImage(size: { width?: number; height?: number }, keepAspect: boolean): void {
    const img = this.doc.image
    if (!img) return
    const value = size.width ?? size.height ?? 0
    if (!Number.isFinite(value) || value <= 0) return
    this.pushUndo()
    D.scaleImage(this.doc, size, keepAspect)
    this.statusMessage = `reference is now ${formatLength(this.doc.image!.width, this.unit)} × ${formatLengthWithUnit(this.doc.image!.height, this.unit)}`
    this.emit()
  }

  setImageOpacity(value: number): void {
    const img = this.doc.image
    if (!img) return
    img.opacity = Math.min(1, Math.max(0, value))
    this.emit()
  }

  setImageVisible(visible: boolean): void {
    const img = this.doc.image
    if (!img) return
    img.visible = visible
    this.emit()
  }

  centreImage(): void {
    const img = this.doc.image
    if (!img) return
    this.pushUndo()
    const f = this.doc.frame
    const cx = f ? f.x + f.width / 2 : 0
    const cy = f ? f.y + f.height / 2 : 0
    img.x = cx - img.width / 2
    img.y = cy - img.height / 2
    this.statusMessage = 'reference centred'
    this.emit()
  }

  clearImage(): void {
    if (!this.doc.image) return
    this.pushUndo()
    this.doc.image = null
    this.syncImageElement()
    this.statusMessage = 'reference removed'
    this.emit()
  }

  /**
   * Trace the reference image into editable lines and arcs.
   *
   * The picture is re-rasterised at a working resolution, thresholded, turned
   * into contours or a skeleton, then fitted to primitives and scaled through the
   * reference's millimetre rectangle — so a picture given its real width produces
   * geometry at real size.
   */
  traceReference(options: {
    mode: TraceMode
    detailMm: number
    useArcs: boolean
    invert: boolean
  }): void {
    const image = this.doc.image
    const element = this.imageElement
    if (!image || !element) {
      this.statusMessage = 'load a reference image first'
      this.onChange()
      return
    }

    const srcW = element.naturalWidth || 1
    const srcH = element.naturalHeight || 1
    const MAX = 900
    const W = Math.max(8, Math.round(srcW * Math.min(1, MAX / Math.max(srcW, srcH))))
    const H = Math.max(8, Math.round((W * srcH) / srcW))

    const off = document.createElement('canvas')
    off.width = W
    off.height = H
    const ctx = off.getContext('2d', { willReadFrequently: true })
    if (!ctx) return
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, W, H)
    ctx.drawImage(element, 0, 0, W, H)

    const lum = luminance(ctx.getImageData(0, 0, W, H).data, W * H)
    const mmPerPx = image.width / W
    // Never below a pixel: quantisation noise is about that size, and asking for
    // less than the raster can hold just splits every smooth curve into chords.
    const tolerancePx = Math.min(8, Math.max(1, options.detailMm / mmPerPx))
    const minAreaPx = Math.max(12, (0.7 / mmPerPx) ** 2)

    const paths = traceImage(lum, W, H, {
      mode: options.mode,
      tolerance: tolerancePx,
      minArea: minAreaPx,
      useArcs: options.useArcs,
      invert: options.invert,
    })

    if (paths.length === 0) {
      this.statusMessage = 'nothing found — try the other trace mode or invert'
      this.onChange()
      return
    }

    this.pushUndo()
    const created = emptySelection()
    let edgeTotal = 0
    let shapes = 0

    for (const path of paths) {
      const recipe = fitPath(path, tolerancePx, options.useArcs)
      if (recipe.edges.length === 0) continue

      // Tracing works in pixel space, where y runs down; the drawing is y-up, so
      // the flip mirrors the arcs and their bulges have to change sign with them.
      const points = recipe.points.map((p) => ({
        x: image.x + ((p.x + 0.5) / W) * image.width,
        y: image.y + (1 - (p.y + 0.5) / H) * image.height,
      }))
      const edges = recipe.edges.map((e) => ({ ...e, bulge: -e.bulge }))

      const built = D.buildRecipe(this.doc, { points, edges }, 0.05)
      for (const id of built.nodes) created.nodes.add(id)
      for (const id of built.edges) created.edges.add(id)
      edgeTotal += recipe.edges.length
      shapes++
    }

    // Two traced paths can weld onto the same pair of nodes. A doubled edge is
    // the same cut made twice on the machine, so keep one of each.
    const seen = new Set<string>()
    const doubled = new Set<EdgeId>()
    for (const id of created.edges) {
      const edge = this.doc.edges[id]
      if (!edge) continue
      const ends = edge.a < edge.b ? `${edge.a}|${edge.b}` : `${edge.b}|${edge.a}`
      const key = `${ends}|${edge.bulge.toFixed(5)}`
      if (seen.has(key)) doubled.add(id)
      else seen.add(key)
    }
    if (doubled.size > 0) {
      D.deleteSelection(this.doc, { nodes: new Set(), edges: doubled })
      for (const id of doubled) created.edges.delete(id)
      edgeTotal -= doubled.size
    }

    if (shapes === 0) {
      this.statusMessage = 'nothing traced into shapes — try a finer detail setting'
      this.emit()
      return
    }

    this.sel = created
    this.statusMessage = `traced ${shapes} path${shapes === 1 ? '' : 's'} into ${created.edges.size} edges`
    this.emit()
  }

  /**
   * Bring an SVG or DXF file in as editable geometry.
   *
   * The file's own coordinates mean nothing on this board, so the import is
   * placed in the middle of the board (or on the origin without one) and left
   * selected, ready to be moved, scaled by the board, mirrored or lettered over.
   */
  importShapes(result: ImportResult, fileName: string): void {
    const skipped = [...new Set(result.skipped)]
    const leftOut = skipped.length > 0 ? ` — ${skipped.join(', ')} left out` : ''

    if (result.shapes.length === 0) {
      this.statusMessage = `${fileName}: nothing in it I can draw${leftOut}`
      this.emit()
      return
    }

    this.pushUndo()
    const created = emptySelection()
    for (const shape of result.shapes) {
      const built = D.buildRecipe(this.doc, { points: shape.points, edges: shape.edges }, 0.02)
      for (const id of built.nodes) created.nodes.add(id)
      for (const id of built.edges) created.edges.add(id)
    }

    this.sel = created
    const box = this.selectionBounds()
    if (box) {
      const frame = this.doc.frame
      const dx = frame ? frame.x + frame.width / 2 - (box.minX + box.maxX) / 2 : -box.minX
      const dy = frame ? frame.y + frame.height / 2 - (box.minY + box.maxY) / 2 : -box.minY
      if (Math.abs(dx) > 1e-9 || Math.abs(dy) > 1e-9) {
        D.translateSelection(this.doc, created, dx, dy)
      }
    }

    this.cutCache = null
    this.statusMessage = `imported ${created.edges.size} edge${created.edges.size === 1 ? '' : 's'} from ${fileName}${leftOut}`
    this.emit()
  }

  /** Bounds of the drawn outline, so the readout matches where placement puts it. */
  selectionBounds(): Box | null {
    return D.outlineBoundsOfSelection(this.doc, this.sel)
  }

  /**
   * A worked example of the plaque workflow: one side of the outline, built from
   * a line and an arc, both ending on the seam — then mirrored into a closed shape.
   */
  loadExample(): void {
    this.pushUndo()
    this.doc = D.createDoc('plaque-example')
    const doc = this.doc

    // 1. Set the board: 110 × 35 mm, corner at the origin.
    D.setFrame(doc, 110, 35)

    // 2. Build the left half on the board centre line (x = 55): a top edge, a
    //    semicircular end that reaches the board edge, and a bottom edge.
    const top = D.addNode(doc, { x: 55, y: 35 })
    const shoulder = D.addNode(doc, { x: 17.5, y: 35 })
    const belly = D.addNode(doc, { x: 17.5, y: 0 })
    const bottom = D.addNode(doc, { x: 55, y: 0 })
    D.addEdge(doc, top, shoulder, 0)
    D.addEdge(doc, shoulder, belly, 1) // semicircle bulging out to the board edge
    D.addEdge(doc, belly, bottom, 0)

    // 3. Mirror to the right side: welded at the centre line, exactly 110 wide.
    this.sel = {
      nodes: new Set([top, shoulder, belly, bottom]),
      edges: new Set(Object.keys(doc.edges)),
    }
    this.mirrorGap = 0
    this.mirror('h')

    this.sel = emptySelection()
    this.zoomToFit()
    this.statusMessage = 'example: left half built on the board, mirrored to the right — closed 110 × 35 mm'
    this.emit()
  }

  /* ---------------------------------------------------------------- *
   * Keyboard
   * ---------------------------------------------------------------- */

  private onKeyDown = (ev: KeyboardEvent): void => {
    const target = ev.target as HTMLElement | null
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
      return
    }

    const mod = ev.ctrlKey || ev.metaKey

    if (ev.key === ' ' && !mod) {
      this.spaceDown = true
      this.canvas.style.cursor = 'grab'
      ev.preventDefault()
      return
    }
    if (ev.key === 'Escape') {
      // Esc is the way out of a selection: release it, so the next click can pick
      // something else instead of adding to what was already chosen.
      const selected = !D.selectionIsEmpty(this.sel)
      const measured = this.measurement !== null
      this.cancel()
      this.measurement = null
      if (selected) {
        this.sel = emptySelection()
        this.rotatePivot = null
        this.statusMessage = 'selection released'
        this.emit()
      } else if (measured) {
        this.statusMessage = 'measurement cleared'
        this.emit()
      }
      return
    }

    // Tab turns the selection another step while the rotate tool is live; the
    // browser's own Tab (moving focus) is not wanted in the middle of a turn.
    if (ev.key === 'Tab' && this.tool === 'rotate') {
      ev.preventDefault()
      this.rotateSelected()
      return
    }

    if (mod) {
      switch (ev.key.toLowerCase()) {
        case 'z':
          ev.preventDefault()
          if (ev.shiftKey) this.redo()
          else this.undo()
          return
        case 'y':
          ev.preventDefault()
          this.redo()
          return
        case 'a':
          ev.preventDefault()
          this.selectAll()
          return
        case 'c':
          ev.preventDefault()
          this.copy()
          return
        case 'v':
          ev.preventDefault()
          this.paste()
          return
        case 'd':
          ev.preventDefault()
          this.duplicate()
          return
        default:
          return
      }
    }

    switch (ev.key) {
      case 'Delete':
      case 'Backspace':
        ev.preventDefault()
        this.deleteSelection()
        return
      case 'v':
        this.setTool('select')
        return
      case 'p':
        this.setTool('point')
        return
      case 'l':
        this.setTool('line')
        return
      case 'a':
        this.setTool('arc')
        return
      case 'r':
        this.setTool('rect')
        return
      case 'c':
        this.setTool('circle')
        return
      case 't':
        this.setTool('rotate')
        return
      case 'T':
        this.setTool('text')
        return
      case 's':
        this.setTool('sketch')
        return
      case 'd':
        this.setTool('measure')
        return
      case 'h':
        this.setTool('tab')
        return
      case 'w':
        this.weldSelected()
        return
      case 'g':
        this.healGaps()
        return
      case 'x':
        this.detach()
        return
      case 'f':
        this.flip('h')
        return
      case 'F':
        this.flip('v')
        return
      case 'm':
        this.mirror('h')
        return
      case 'M':
        this.mirror('v')
        return
      case '0':
        this.zoomToFit()
        return
      default:
        return
    }
  }

  private onKeyUp = (ev: KeyboardEvent): void => {
    if (ev.key === ' ') {
      this.spaceDown = false
      this.updateCursor()
    }
  }
}

/** Turn a recipe into sampled polylines for preview drawing. */
function recipePolylines(recipe: {
  points: Vec[]
  edges: { a: number; b: number; bulge: number }[]
}): Vec[][] {
  return recipe.edges.map((e) => {
    const a = recipe.points[e.a]
    const b = recipe.points[e.b]
    return sampleEdge(a, b, e.bulge, 32)
  })
}
